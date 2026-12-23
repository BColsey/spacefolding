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
import { CrossEncoderRerankerProvider } from '../src/providers/cross-encoder-reranker.js';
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

function fixtureChunk(id: string) {
  return { id, text: 'content ' + id, timestamp: 1, source: 'test', type: 'fact' as const,
    tokensEstimate: 3, childrenIds: [], metadata: {} };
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
    const scan = vi.spyOn(SQLiteRepository.prototype, 'getAllChunks');
    const method = vi.spyOn(SQLiteRepository.prototype, 'getChunkCount');
    if (fails) method.mockImplementation(() => { throw new Error('fixture failure'); });
    else method.mockReturnValue(37);
    const result = buildCLI().parseAsync(['--db', db, 'health'], { from: 'user' });
    if (fails) {
      await expect(result).rejects.toThrow('exit');
      expect(console.log).toHaveBeenCalledWith(JSON.stringify({ status: 'error', message: 'Error: fixture failure' }));
    } else {
      await result;
      expect(console.log).toHaveBeenCalledWith(JSON.stringify({ status: 'ok', chunks: 37 }));
    }
    expect(scan).not.toHaveBeenCalled();
    expectClosed();
  });

  it('retrieve pack early return also closes providers exactly once', async () => {
    vi.spyOn(PipelineOrchestrator.prototype, 'retrieve').mockResolvedValue(cases[3].result as never);
    await buildCLI().parseAsync(['--db', db, 'retrieve', '--query', 'task', '--format', 'pack'], { from: 'user' });
    expectClosed();
  });

  it.each([false, true])('backfill disposes its standalone embedder and storage (failure=%s)', async (fails) => {
    const storage = new SQLiteRepository(db);
    storage.storeChunk(fixtureChunk('chunk'));
    storage.close();
    storageClose.mockClear();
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

describe('embedding backfill integrity', () => {
  const run = (size = '50') => buildCLI().parseAsync(['--db', db, 'backfill-embeddings', '--batch-size', size], { from: 'user' });

  it('skips split parents, clears previously embedded previews and retains the tree', async () => {
    const storage = new SQLiteRepository(db);
    try {
      storage.storeChunk({ ...fixtureChunk('parent'), metadata: { split: true, childCount: 1 } });
      storage.storeChunk({ ...fixtureChunk('leaf'), parentId: 'parent' });
      storage.storeEmbedding('parent', [1, 0, 0], 'legacy');
      const embed = vi.spyOn(GpuEmbeddingProvider.prototype, 'embedBatch').mockResolvedValue([[1, 0]]);
      await run();
      expect(embed).toHaveBeenCalledExactlyOnceWith(['content leaf']);
      expect(storage.getEmbedding('parent')).toBeNull();
      expect(storage.getChunk('parent')?.metadata.split).toBe(true);
      const model = storage.getEmbedding('leaf')!.model;
      expect(storage.searchByVector([1, 0], 10, model).map(r => r.chunkId)).toEqual(['leaf']);
      storage.storeEmbedding('parent', [1, 0, 0], 'legacy');
      await run();
      expect(embed).toHaveBeenCalledTimes(1);
      expect(storage.getEmbedding('parent')).toBeNull();
    } finally { storage.close(); }
  });

  it.each(['edit', 'delete', 'insert'])('detects a concurrent %s while embedding', async change => {
    const writer = new SQLiteRepository(db);
    try {
      writer.storeChunk(fixtureChunk('a'));
      writer.storeChunk(fixtureChunk('b'));
      vi.spyOn(GpuEmbeddingProvider.prototype, 'embedBatch').mockImplementationOnce(async () => {
        if (change === 'edit') writer.storeChunk({ ...fixtureChunk('b'), text: 'new version' });
        if (change === 'delete') writer.deleteChunk('b');
        if (change === 'insert') writer.storeChunk(fixtureChunk('c'));
        return [[1, 0], [0, 1]];
      });
      await expect(run()).rejects.toThrow('changed during backfill');
      if (change === 'insert') {
        expect(writer.getEmbedding('c')).toBeNull();
        expect(writer.getEmbedding('a')).toBeTruthy();
      } else {
        expect(writer.getEmbedding('a')).toBeNull();
        expect(writer.getEmbedding('b')).toBeNull();
      }
    } finally { writer.close(); }
  });

  it.each([
    { values: [] }, { values: [[1]] }, { values: [[1], [1], [1]] }, { values: [[], []] },
    { values: [[1], [1, 1]] }, { values: [[1], [NaN]] }, { values: [[0], [Number.MAX_VALUE]] },
  ])('does not store a partial or malformed response (%#)', async ({ values }) => {
    const storage = new SQLiteRepository(db);
    try {
      storage.storeChunk(fixtureChunk('a'));
      storage.storeChunk(fixtureChunk('b'));
      vi.spyOn(GpuEmbeddingProvider.prototype, 'embedBatch').mockResolvedValue(values);
      await expect(run()).rejects.toThrow(/vector/);
      expect(storage.hasEmbeddings()).toBe(false);
    } finally { storage.close(); }
  });

  it('stops at a dimension change and resumes at the first missing batch', async () => {
    const storage = new SQLiteRepository(db);
    try {
      storage.storeChunk(fixtureChunk('a'));
      storage.storeChunk(fixtureChunk('b'));
      const embed = vi.spyOn(GpuEmbeddingProvider.prototype, 'embedBatch')
        .mockResolvedValueOnce([[1, 0]]).mockResolvedValueOnce([[1]])
        .mockResolvedValueOnce([[1]]).mockResolvedValueOnce([[0, 1]]);
      await expect(run('1')).rejects.toThrow(/consistent dimensions/);
      await expect(run('1')).rejects.toThrow(/dimensions changed/);
      await run('1');
      expect(embed.mock.calls[2][0]).toEqual(embed.mock.calls[1][0]);
      expect(embed.mock.calls[3][0]).toEqual(embed.mock.calls[1][0]);
      expect(storage.getEmbedding('a')?.embedding).toHaveLength(2);
      expect(storage.getEmbedding('b')?.embedding).toHaveLength(2);
    } finally { storage.close(); }
  });

  it.each(['3x', '1.5', '0', '-1', '9007199254740992'])('rejects an invalid batch size %s before opening the index', async size => {
    await expect(run(size)).rejects.toThrow('exit');
    expect(storageClose).not.toHaveBeenCalled();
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
      // This provider never needs a local model cache. A directory below the DB file is unusable.
      env: { ...process.env, PYTHON_PATH: sidecar, COMPRESSION_PROVIDER: 'deterministic', MODEL_PATH: join(db, 'unused') },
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

  it.each(['embedding', 'compression', 'reranker'] as const)('closes remaining resources even when %s disposal throws', (failing) => {
    vi.stubEnv('RERANKER_PROVIDER', 'cross-encoder');
    const rerankerClose = vi.spyOn(CrossEncoderRerankerProvider.prototype, 'close');
    const pipeline = createPipeline(db);
    const close = { embedding: embeddingClose, compression: compressionClose, reranker: rerankerClose }[failing];
    close.mockImplementation(() => { throw new Error('disposal failure'); });
    expect(() => pipeline.close()).toThrow('disposal failure');
    expect(rerankerClose).toHaveBeenCalledTimes(1);
    expectClosed();
  });
});
