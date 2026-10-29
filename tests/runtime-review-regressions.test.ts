import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { buildCLI } from '../src/cli/index.js';
import { runReindex, type HookDeps } from '../src/cli/commands/hooks.js';
import { createProjectIgnore } from '../src/core/watch-paths.js';
import { PipelineOrchestrator } from '../src/pipeline/orchestrator.js';
import { SQLiteRepository } from '../src/storage/repository.js';
import { ContextScorer } from '../src/core/scorer.js';
import { ContextRouter, DEFAULT_ROUTING_CONFIG } from '../src/core/router.js';
import { ContextIngester } from '../src/core/ingester.js';
import { DeterministicEmbeddingProvider } from '../src/providers/deterministic-embedding.js';
import { DeterministicCompressionProvider } from '../src/providers/deterministic-compression.js';
import { SimpleDependencyAnalyzer } from '../src/providers/dependency-analyzer.js';
import { estimateTokens } from '../src/providers/token-estimator.js';
import type { EmbeddingProvider } from '../src/types/index.js';

const roots: string[] = [];
const opened: PipelineOrchestrator[] = [];
function connect(dbPath: string, embedding: EmbeddingProvider = new DeterministicEmbeddingProvider()) {
  const storage = new SQLiteRepository(dbPath);
  const pipeline = new PipelineOrchestrator(storage, new ContextScorer(DEFAULT_ROUTING_CONFIG, embedding),
    new ContextRouter(DEFAULT_ROUTING_CONFIG), new DeterministicCompressionProvider(),
    new SimpleDependencyAnalyzer(), new ContextIngester(estimateTokens), embedding);
  return { storage, pipeline };
}
function fixture(embedding?: EmbeddingProvider) {
  const root = mkdtempSync(join(tmpdir(), 'sf-runtime-review-'));
  roots.push(root);
  const project = join(root, 'project');
  mkdirSync(project);
  const dbPath = join(root, 'index.db');
  const connected = connect(dbPath, embedding);
  opened.push(connected.pipeline);
  return { root, project, dbPath, ...connected };
}
function put(root: string, path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
afterEach(() => {
  for (const pipeline of opened.splice(0)) pipeline.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe('independent runtime review regressions', () => {
  it('does not let a directory-only whitelist unignore private files', async () => {
    const { project, pipeline } = fixture();
    put(project, '.gitignore', '*\n!*/\n!public.ts\n');
    for (const path of ['public.ts', 'secret.ts', 'nested/public.ts', 'nested/secret.ts']) {
      put(project, path, 'export const value = true;');
    }
    const ignored = createProjectIgnore(project);
    expect(ignored(join(project, 'secret.ts'))).toBe(true);
    expect(ignored(join(project, 'nested/secret.ts'))).toBe(true);
    await pipeline.ingestProject(project);
    expect(pipeline.getAllChunks().map(chunk => chunk.path).sort()).toEqual(['nested/public.ts', 'public.ts']);
  });

  it('composes filesystem ingest, project ingest, and a later scoped update without adoption', async () => {
    const { project, pipeline, dbPath, storage } = fixture();
    const file = join(project, 'app.ts');
    put(project, 'app.ts', 'export const initialValue = true;');
    vi.stubEnv('EMBEDDING_PROVIDER', 'deterministic');
    vi.stubEnv('SF_INGEST_ROOTS', project);
    await buildCLI().parseAsync(['node', 'spacefolding', '--db', dbPath, 'ingest', relative(process.cwd(), file)]);
    await expect(pipeline.ingestProject(project)).resolves.toMatchObject({ files: 1 });
    await pipeline.reingestFile('app.ts', 'export const currentValue = true;', undefined, undefined, project);
    expect(storage.queryChunks({ path: 'app.ts' })).toMatchObject([
      { text: 'export const currentValue = true;', metadata: { projectRoot: project } },
    ]);
  });

  it('preserves intentional inline file snapshots without treating them as legacy projects', async () => {
    const { project, pipeline } = fixture();
    const snapshot = await pipeline.ingest('inline', 'Historical snapshot', 'reference', 'app.ts');
    put(project, 'app.ts', 'export const currentValue = true;');
    await expect(pipeline.ingestProject(project)).resolves.toMatchObject({ files: 1 });
    expect(pipeline.getAllChunks()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: snapshot.id, metadata: expect.objectContaining({ fileSnapshot: true }) }),
    ]));
  });

  it.each([false, true])('refreshes persisted vectors after a separate backfill connection (batch=%s)', batch => {
    const { dbPath, storage } = fixture();
    for (const id of ['a', 'b']) storage.storeChunk({ id, source: 'file', type: 'code', text: id,
      timestamp: 1, tokensEstimate: 1, childrenIds: [], metadata: {} });
    storage.storeEmbedding('a', [1, 0], 'A');
    storage.storeEmbedding('b', [0, 1], 'A');
    expect(storage.searchByVector([1, 0], 2, 'A')[0].chunkId).toBe('a');
    const writer = new SQLiteRepository(dbPath);
    try {
      if (batch) writer.storeEmbeddingsMany([{ chunkId: 'a', embedding: [0, 1] }, { chunkId: 'b', embedding: [1, 0] }], 'B');
      else { writer.storeEmbedding('a', [0, 1], 'B'); writer.storeEmbedding('b', [1, 0], 'B'); }
    } finally { writer.close(); }
    const reader = new SQLiteRepository(dbPath);
    try { expect(reader.searchByVector([1, 0], 2, 'B')[0].chunkId).toBe('b'); }
    finally { reader.close(); }
    expect(storage.searchByVector([1, 0], 2, 'B')[0].chunkId).toBe('b');
  });

  it('does not prune a file indexed after an older project scan began', async () => {
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const deterministic = new DeterministicEmbeddingProvider();
    const slow: EmbeddingProvider = { quality: 'deterministic', embedBatch: texts => deterministic.embedBatch(texts),
      embed: async text => { entered(); await gate; return deterministic.embed(text); } };
    const { project, pipeline, dbPath, storage } = fixture(slow);
    put(project, 'slow.ts', 'export const slowValue = true;');
    const scan = pipeline.ingestProject(project);
    await started;
    const other = connect(dbPath);
    try {
      put(project, 'new.ts', 'export const concurrentValue = true;');
      await other.pipeline.reingestFile('new.ts', 'export const concurrentValue = true;', undefined, undefined, project);
    } finally { other.pipeline.close(); release(); }
    await scan;
    expect(storage.queryChunks({ path: 'new.ts' })).toHaveLength(1);
  });

  it('uses persisted project selection overrides in edit hooks', async () => {
    const { project, pipeline, storage, dbPath } = fixture();
    put(project, 'tests/app.test.ts', 'export const oldTest = true;');
    put(project, 'README.md', '# Excluded documentation');
    await pipeline.ingestProject(project, { includeTests: true, includeDocs: false });
    put(project, 'tests/app.test.ts', 'export const currentTest = true;');
    const deps = { openPipeline: async () => connect(dbPath).pipeline,
      resolveDbPath: () => dbPath, exists: existsSync, readFileText: (path: string) => readFileSync(path, 'utf8'),
      logError: () => {} } as unknown as HookDeps;
    const result = await runReindex({ cwd: project, tool_input: { file_path: join(project, 'tests/app.test.ts') } }, deps);
    expect(result.action).toBe('reindexed');
    expect(storage.queryChunks({ path: 'tests/app.test.ts' })[0].text).toContain('currentTest');
    const docs = await runReindex({ cwd: project, tool_input: { file_path: join(project, 'README.md') } }, deps);
    expect(docs.action).toBe('ignored');
    expect(storage.queryChunks({ path: 'README.md' })).toEqual([]);
  });
});
