import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { buildCLI, createPipeline } from '../src/cli/index.js';
import { PipelineOrchestrator } from '../src/pipeline/orchestrator.js';
import { SQLiteRepository } from '../src/storage/repository.js';
import { GpuEmbeddingProvider } from '../src/providers/gpu-embedding.js';
import { LlmLinguaCompressionProvider } from '../src/providers/llmlingua-compression.js';

let dir: string;
let db: string;
let embeddingClose: ReturnType<typeof vi.spyOn>;
let compressionClose: ReturnType<typeof vi.spyOn>;
let storageClose: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sf-provider-cleanup-'));
  db = join(dir, 'test.db');
  vi.stubEnv('EMBEDDING_PROVIDER', 'gpu');
  vi.stubEnv('COMPRESSION_PROVIDER', 'llmlingua');
  vi.stubEnv('SF_INGEST_ROOTS', dir);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
  embeddingClose = vi.spyOn(GpuEmbeddingProvider.prototype, 'close');
  compressionClose = vi.spyOn(LlmLinguaCompressionProvider.prototype, 'close');
  storageClose = vi.spyOn(SQLiteRepository.prototype, 'close');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function expectClosed() {
  expect(embeddingClose).toHaveBeenCalledTimes(1);
  expect(compressionClose).toHaveBeenCalledTimes(1);
  expect(storageClose).toHaveBeenCalledTimes(1);
}

const cases = [
  { args: ['ingest-project', '.'], method: 'ingestProject', result: { files: 0, chunks: [], codeFiles: 0, projectContextFiles: 0, skipped: 0 } },
  { args: ['score', '--task', 'task'], method: 'processContext', result: { hot: [], warm: [], cold: [], scores: {} } },
  { args: ['explain', '--task', 'task'], method: 'explainRouting', result: { routing: [], summary: 'summary' } },
  { args: ['retrieve', '--query', 'task'], method: 'retrieve', result: {
    chunks: [], tiers: new Map(), retrieval: [], omitted: [], dropped: [], totalTokens: 0,
    budget: 10, targetBudget: 10, hardBudget: 10, utilization: 0,
    plan: { intent: 'lookup', strategy: 'hybrid' }, selectionPolicy: { mode: 'focused' },
  } },
] as const;

describe('finite CLI provider cleanup', () => {
  for (const testCase of cases) {
    for (const fails of [false, true]) {
      it(`${testCase.args[0]} closes providers and storage on ${fails ? 'failure' : 'success'}`, async () => {
        const method = vi.spyOn(PipelineOrchestrator.prototype, testCase.method);
        if (fails) method.mockRejectedValue(new Error('fixture failure'));
        else method.mockResolvedValue(testCase.result as never);
        const result = buildCLI().parseAsync(['--db', db, ...testCase.args], { from: 'user' });
        if (fails) await expect(result).rejects.toThrow('fixture failure');
        else await result;
        expectClosed();
      });
    }
  }

  it.each([[[]], [['--chunk', 'chunk']]])('graph closes providers on early return (%j)', async (args) => {
    vi.spyOn(PipelineOrchestrator.prototype, 'getDependencies').mockReturnValue([]);
    await buildCLI().parseAsync(['--db', db, 'graph', ...args], { from: 'user' });
    expectClosed();
  });

  it.each([false, true])('health closes providers before returning or exiting (failure=%s)', async (fails) => {
    const method = vi.spyOn(PipelineOrchestrator.prototype, 'getAllChunks');
    if (fails) method.mockImplementation(() => { throw new Error('fixture failure'); });
    else method.mockReturnValue([]);
    const result = buildCLI().parseAsync(['--db', db, 'health'], { from: 'user' });
    if (fails) await expect(result).rejects.toThrow('exit');
    else await result;
    expectClosed();
  });

  it('retrieve pack early return also closes providers exactly once', async () => {
    vi.spyOn(PipelineOrchestrator.prototype, 'retrieve').mockResolvedValue(cases[3].result as never);
    await buildCLI().parseAsync(['--db', db, 'retrieve', '--query', 'task', '--format', 'pack'], { from: 'user' });
    expectClosed();
  });

  it.each([false, true])('backfill disposes its standalone embedder and storage (failure=%s)', async (fails) => {
    vi.spyOn(SQLiteRepository.prototype, 'getChunksWithoutEmbeddings').mockReturnValue(['chunk']);
    vi.spyOn(SQLiteRepository.prototype, 'getChunk').mockReturnValue({ id: 'chunk', text: 'context', tokensEstimate: 1 } as never);
    vi.spyOn(SQLiteRepository.prototype, 'storeEmbedding').mockImplementation(() => {});
    const embed = vi.spyOn(GpuEmbeddingProvider.prototype, 'embedBatch');
    if (fails) embed.mockRejectedValue(new Error('fixture failure'));
    else embed.mockResolvedValue([[1, 0]]);
    const result = buildCLI().parseAsync(['--db', db, 'backfill-embeddings'], { from: 'user' });
    if (fails) await expect(result).rejects.toThrow('fixture failure');
    else await result;
    expect(embeddingClose).toHaveBeenCalledTimes(1);
    expect(storageClose).toHaveBeenCalledTimes(1);
  });

  it('backfill disposes its unused embedder on the empty-index early return', async () => {
    await buildCLI().parseAsync(['--db', db, 'backfill-embeddings'], { from: 'user' });
    expect(embeddingClose).toHaveBeenCalledTimes(1);
    expect(storageClose).toHaveBeenCalledTimes(1);
  });
});

describe('real finite backfill process', () => {
  it('exits after embedding a batch with a ready fake sidecar', async () => {
    const storage = new SQLiteRepository(db);
    storage.storeChunk({
      id: 'chunk', source: 'test', type: 'fact', text: 'context', timestamp: 1,
      tokensEstimate: 1, childrenIds: [], metadata: {},
    });
    storage.close();
    const main = fileURLToPath(new URL('../src/main.ts', import.meta.url));
    const sidecar = fileURLToPath(new URL('./fixtures/provider-sidecar.mjs', import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--import', 'tsx', main, '--db', db, 'backfill-embeddings',
    ], {
      timeout: 3_000,
      env: { ...process.env, PYTHON_PATH: sidecar, COMPRESSION_PROVIDER: 'deterministic' },
    });
    expect(stdout).toContain('Done: 1 chunks embedded');
  });
});

describe('PipelineOrchestrator.close provider disposal', () => {
  it('closes the database if provider configuration fails before returning a pipeline', () => {
    vi.stubEnv('LLMLINGUA_USE_V2', 'invalid');
    expect(() => createPipeline(db)).toThrow(/LLMLINGUA_USE_V2/);
    expect(storageClose).toHaveBeenCalledTimes(1);
  });

  it.each(['embedding', 'compression'])('closes remaining resources even when %s disposal throws', (failing) => {
    const pipeline = createPipeline(db);
    const close = failing === 'embedding' ? embeddingClose : compressionClose;
    close.mockImplementation(() => { throw new Error('disposal failure'); });
    expect(() => pipeline.close()).toThrow('disposal failure');
    expectClosed();
  });
});
