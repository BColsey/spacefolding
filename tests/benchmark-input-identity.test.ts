import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import {
  benchmarkCacheKey, freezeBenchmarkInputs, hashFile, measureEmbeddingCompleteness,
  publishBenchmarkCache, readBenchmarkInput, readImplementationIdentity, sha256,
} from '../benchmarks/input-identity.js';
import { benchmarkEmbeddingStorageIdentity, resolveIndexingConfiguration } from '../benchmarks/manifest.js';
import { fingerprintArtifactFiles, knownArtifactsUnchanged, readRuntimeArtifacts } from '../benchmarks/runtime-artifacts.js';
import { materializeBenchmarkCorpus } from '../benchmarks/temp-artifacts.js';

const dirs: string[] = [];
const dir = () => { const p = mkdtempSync(join(tmpdir(), 'sf-identity-test-')); dirs.push(p); return p; };
afterEach(() => { for (const p of dirs.splice(0)) rmSync(p, { recursive: true, force: true }); });
const implementation = { sourceSha256: 'a'.repeat(64), runtimeSha256: 'b'.repeat(64), lockfileSha256: 'c'.repeat(64) };

describe('benchmark input identity', () => {
  it('uses the same strict capacity setting in the manifest and the index', () => {
    expect(resolveIndexingConfiguration({}).maxChunks).toBe(100_000);
    expect(resolveIndexingConfiguration({ MAX_CHUNKS: ' 123 ' }).maxChunks).toBe(123);
    expect(() => resolveIndexingConfiguration({ MAX_CHUNKS: '1e6' })).toThrow('MAX_CHUNKS');
  });

  it('hashes file bytes with streaming SHA-256 and preserves exact bytes for both arms', async () => {
    const path = join(dir(), 'input.ts');
    const bytes = Buffer.from([0x61, 0xff, 0x00, 0x0a]);
    writeFileSync(path, bytes);
    expect(await hashFile(path)).toBe(sha256(bytes));
    const frozen = await freezeBenchmarkInputs([{ path: 'src/a.ts', filePath: path, getContent: () => { throw new Error('must stream'); } }]);
    try {
      const oldText = frozen.sources[0].getContent();
      writeFileSync(path, 'new text');
      expect(frozen.sources[0].getContent()).toBe(oldText);
      const grep = await materializeBenchmarkCorpus(frozen.sources, (text) => text.length);
      try { expect(readFileSync(join(grep.path, 'src/a.ts'), 'utf-8')).toBe(oldText); }
      finally { grep.cleanup(); }
      await expect(frozen.assertUnchanged()).rejects.toThrow(/mutated/);
    } finally { frozen.cleanup(); }
  });

  it('preserves ingestion order and rejects duplicate paths rather than silently comparing different inputs', async () => {
    const sources = ['z.ts', 'a.ts'].map((path) => ({ path, getContent: () => path }));
    const frozen = await freezeBenchmarkInputs(sources);
    try { expect(frozen.sources.map((s) => s.path)).toEqual(['z.ts', 'a.ts']); }
    finally { frozen.cleanup(); }
    await expect(freezeBenchmarkInputs([sources[0], sources[0]])).rejects.toThrow(/Duplicate/);
  });

  it('unchanged cache key hits; content and effective local model/chunking/seed/source changes miss', async () => {
    const source = { path: 'src/a.ts', getContent: () => 'before' };
    const first = await freezeBenchmarkInputs([source]);
    const unchanged = await freezeBenchmarkInputs([source]);
    const changed = await freezeBenchmarkInputs([{ ...source, getContent: () => 'after' }]);
    try {
      const cfg = resolveIndexingConfiguration({ BENCH_EMBEDDING: 'local', EMBEDDING_MODEL: 'model-a' });
      const key = benchmarkCacheKey(first.identity, cfg, null, implementation);
      expect(key).toMatch(/^[a-f0-9]{64}$/);
      expect(benchmarkCacheKey(unchanged.identity, cfg, null, implementation)).toBe(key);
      expect(benchmarkCacheKey(changed.identity, cfg, null, implementation)).not.toBe(key);
      for (const env of [
        { BENCH_EMBEDDING: 'local', EMBEDDING_MODEL: 'model-b' },
        { BENCH_EMBEDDING: 'local', EMBEDDING_MODEL: 'model-a', CHUNK_MAX_TOKENS: '500' },
      ]) expect(benchmarkCacheKey(first.identity, resolveIndexingConfiguration(env), null, implementation)).not.toBe(key);
      const gpu = resolveIndexingConfiguration({ BENCH_EMBEDDING: 'gpu', GPU_EMBEDDING_SEED: '1' });
      const gpu2 = resolveIndexingConfiguration({ BENCH_EMBEDDING: 'gpu', GPU_EMBEDDING_SEED: '2' });
      expect(benchmarkCacheKey(first.identity, gpu, null, implementation)).not.toBe(benchmarkCacheKey(first.identity, gpu2, null, implementation));
      expect(benchmarkCacheKey(first.identity, cfg, null, { ...implementation, sourceSha256: 'd'.repeat(64) })).not.toBe(key);
    } finally { first.cleanup(); unchanged.cleanup(); changed.cleanup(); }
  });

  it('hashes dirty source, actual compiled runtime, and lockfile bytes rather than git/path metadata', async () => {
    const root = dir();
    for (const name of ['src', 'dist', 'scripts', 'benchmarks']) mkdirSync(join(root, name));
    writeFileSync(join(root, 'src', 'test.ts'), 'source-a');
    writeFileSync(join(root, 'dist', 'test.js'), 'runtime-a');
    writeFileSync(join(root, 'package-lock.json'), '{}');
    const original = await readImplementationIdentity(root);
    expect(await readImplementationIdentity(root)).toEqual(original);
    writeFileSync(join(root, 'src', 'test.ts'), 'source-b');
    const sourceEdit = await readImplementationIdentity(root);
    expect(sourceEdit.sourceSha256).not.toBe(original.sourceSha256);
    expect(sourceEdit.runtimeSha256).toBe(original.runtimeSha256);
    writeFileSync(join(root, 'dist', 'test.js'), 'runtime-b');
    expect((await readImplementationIdentity(root)).runtimeSha256).not.toBe(original.runtimeSha256);
    writeFileSync(join(root, 'package-lock.json'), '{"changed":true}');
    expect((await readImplementationIdentity(root)).lockfileSha256).not.toBe(original.lockfileSha256);
  });

  it('does not publish a cache when input mutates during build, including edits restored to identical bytes', async () => {
    const root = dir();
    const source = join(root, 'input.ts');
    writeFileSync(source, 'before');
    const frozen = await freezeBenchmarkInputs([{ path: 'src/a.ts', filePath: source, getContent: () => readFileSync(source, 'utf-8') }]);
    const dbPath = join(root, 'index.db');
    const cache = join(root, 'cache.db');
    const db = new Database(dbPath);
    db.exec('CREATE TABLE test (value TEXT)');
    db.close();
    try {
      writeFileSync(source, 'during build');
      writeFileSync(source, 'before');
      await expect(publishBenchmarkCache(dbPath, cache, frozen.assertUnchanged)).rejects.toThrow(/mutated/);
      expect(existsSync(cache)).toBe(false);
      expect(readdirSync(root).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    } finally { frozen.cleanup(); }
  });

  it('binds dataset/snapshot identity to exact loaded bytes and rejects same-path mutation', async () => {
    const path = join(dir(), 'dataset.json');
    const text = '{ "tasks": [] }';
    writeFileSync(path, text);
    const input = readBenchmarkInput(path);
    expect(input.sha256).toBe(sha256(text));
    await expect(input.assertUnchanged()).resolves.toBeUndefined();
    writeFileSync(path, '{"tasks":[]}'); // same parsed JSON, different actual input bytes
    expect(input.bytes.toString()).toBe(text);
    await expect(input.assertUnchanged()).rejects.toThrow(/mutated/);
  });

  it('rechecks mutations after backup, removing the unpublished temporary cache', async () => {
    const root = dir();
    const path = join(root, 'live.db');
    const cache = join(root, 'cache.db');
    const db = new Database(path);
    db.exec('CREATE TABLE test (value TEXT)');
    db.close();
    let checks = 0;
    await expect(publishBenchmarkCache(path, cache, async () => {
      if (++checks === 2) throw new Error('mutated during backup');
    })).rejects.toThrow(/mutated/);
    expect(existsSync(cache)).toBe(false);
    expect(readdirSync(root).some((file) => file.endsWith('.tmp'))).toBe(false);
  });

  it('publishes a complete standalone SQLite cache with no WAL dependency', async () => {
    const root = dir();
    const path = join(root, 'live.db');
    const cache = join(root, 'cache.db');
    const db = new Database(path);
    db.pragma('journal_mode = WAL');
    db.exec("CREATE TABLE test (value TEXT); INSERT INTO test VALUES ('ok')");
    try {
      await publishBenchmarkCache(path, cache, async () => {});
      const cached = new Database(cache, { readonly: true });
      try { expect(cached.prepare('SELECT value FROM test').get()).toEqual({ value: 'ok' }); }
      finally { cached.close(); }
    } finally { db.close(); }
  });

  it('counts eligible non-parent vectors, including absent, partial, and incompatible embeddings', () => {
    const chunks = [{ id: 'parent', childrenIds: ['a', 'b'] }, { id: 'a' }, { id: 'b' }];
    const expected = benchmarkEmbeddingStorageIdentity(resolveIndexingConfiguration({}).embedding);
    expect(measureEmbeddingCompleteness(chunks, () => null, expected)).toEqual({ dimensions: null, eligibleChunks: 2, storedVectors: 0, missingVectors: 2, incompatibleVectors: 0, complete: false });
    expect(measureEmbeddingCompleteness(chunks, (id) => id === 'a' ? { model: expected, embedding: [1, 2] } : null, expected))
      .toMatchObject({ storedVectors: 1, missingVectors: 1, complete: false });
    expect(measureEmbeddingCompleteness(chunks, () => ({ model: 'old-model', embedding: [1] }), expected))
      .toMatchObject({ storedVectors: 2, missingVectors: 0, incompatibleVectors: 2, complete: false });
    expect(measureEmbeddingCompleteness(chunks, () => ({ model: expected, embedding: [1] }), expected).complete).toBe(true);
    expect(measureEmbeddingCompleteness([], () => null, expected).complete).toBe(false);
    expect(measureEmbeddingCompleteness(chunks, () => ({ model: expected, embedding: [NaN] }), expected))
      .toMatchObject({ storedVectors: 2, missingVectors: 0, incompatibleVectors: 2, complete: false });
    expect(measureEmbeddingCompleteness([{ id: 'parent', metadata: { split: true } }], () => null, expected).eligibleChunks).toBe(0);
  });

  it.runIf(process.platform !== 'win32' && spawnSync('python3', ['-S', '-c', 'import importlib.metadata']).status === 0)(
    'tracks grammar bytes stored outside the installed Python packages', async () => {
      const root = dir();
      const scripts = join(root, 'scripts');
      const info = join(scripts, 'tree_sitter_language_pack-2.2.0.dist-info');
      const libs = join(root, 'v2.2.0', 'libs');
      mkdirSync(info, { recursive: true });
      mkdirSync(libs, { recursive: true });
      // Keep the fixture independent of any user-installed Python packages.
      const python = join(root, 'python');
      writeFileSync(python, '#!/bin/sh\nexec python3 -S "$@"\n', { mode: 0o700 });
      writeFileSync(join(info, 'METADATA'), 'Name: tree-sitter-language-pack\nVersion: 2.2.0\n');
      writeFileSync(join(info, 'RECORD'), 'tree_sitter_language_pack.py,,\n');
      writeFileSync(join(scripts, 'tree_sitter_language_pack.py'), `
class Pack:
    @staticmethod
    def default(): return Pack()
    def cache_dir(self): return ${JSON.stringify(libs)}
`);
      const file = join(libs, 'grammar.so');
      const env = { PYTHON: python, PATH: process.env.PATH, BENCH_EMBEDDING: 'deterministic' };
      const compression = { enabled: false, rate: null, provider: null, modelId: null, useLlmLingua2: null };
      const read = async () => (await readRuntimeArtifacts(root, resolveIndexingConfiguration(env), compression, {}, env)).indexing;
      writeFileSync(file, 'grammar A');
      const first = await read();
      expect(first.complete).toBe(true);
      writeFileSync(file, 'grammar B');
      const second = await read();
      expect(second.complete).toBe(true);
      expect(knownArtifactsUnchanged(first, second)).toBe(false);
      rmSync(libs, { recursive: true });
      expect((await read()).complete).toBe(false);
    }, 30_000,
  );

  it('detects model/runtime replacement at unchanged paths and mixed vector dimensions', async () => {
    const root = dir();
    const model = join(root, 'model.onnx');
    const runtime = join(root, 'runtime.py');
    writeFileSync(model, 'weights-A'); writeFileSync(runtime, 'runtime-A');
    const first = await fingerprintArtifactFiles([model, runtime]);
    expect(first.status).toBe('verified');
    expect(await fingerprintArtifactFiles([model, runtime])).toEqual(first);
    writeFileSync(model, 'weights-B');
    expect((await fingerprintArtifactFiles([model, runtime])).sha256).not.toBe(first.sha256);
    const second = await fingerprintArtifactFiles([model, runtime]);
    writeFileSync(runtime, 'runtime-B');
    expect((await fingerprintArtifactFiles([model, runtime])).sha256).not.toBe(second.sha256);
    expect((await fingerprintArtifactFiles([join(root, 'absent')])).status).toBe('unknown');
    const chunks = [{ id: 'a' }, { id: 'b' }];
    expect(measureEmbeddingCompleteness(chunks, id => ({ model:'test', embedding:id === 'a' ? [1] : [1,2] }), 'test'))
      .toMatchObject({ dimensions:1, incompatibleVectors:1, complete:false });
    for (const key of ['LLMLINGUA_CUDA_VISIBLE_DEVICES', 'CUDA_VISIBLE_DEVICES']) {
      expect(resolveIndexingConfiguration({ [key]:'2' }).compressorRuntime)
        .not.toEqual(resolveIndexingConfiguration({ [key]:'1' }).compressorRuntime);
    }
  });

  it('pins local model and installed runtime bytes, and leaves missing artifacts unknown', async () => {
    const root = dir();
    const paths = ['models/fixture/model.onnx', 'node_modules/@huggingface/transformers/dist/index.mjs',
      'node_modules/@huggingface/tokenizers/index.mjs', 'node_modules/onnxruntime-node/runtime.node'];
    for (const path of paths) {
      const full = join(root, path); mkdirSync(dirname(full), {recursive:true}); writeFileSync(full, 'original');
    }
    const env = {BENCH_EMBEDDING:'local',EMBEDDING_MODEL:'fixture',MODEL_PATH:join(root,'models'),SPACEFOLDING_DISABLE_AST_SUBPROCESS:'1'};
    const compression = {enabled:false,rate:null,provider:null,modelId:null,useLlmLingua2:null};
    const read = () => readRuntimeArtifacts(root, resolveIndexingConfiguration(env), compression, {}, env);
    const first = await read(); expect(first.indexing.complete).toBe(true);
    expect(knownArtifactsUnchanged(first.indexing, (await read()).indexing)).toBe(true);
    writeFileSync(join(root,paths[0]), 'new-weights');
    const second = await read(); expect(second.indexing.artifacts.model.sha256).not.toBe(first.indexing.artifacts.model.sha256);
    expect(knownArtifactsUnchanged(first.indexing,second.indexing)).toBe(false);
    writeFileSync(join(root,paths[3]), 'new-runtime');
    expect((await read()).indexing.artifacts.nodeRuntime.sha256).not.toBe(second.indexing.artifacts.nodeRuntime.sha256);
    unlinkSync(join(root,paths[0]));
    const missing = await read(); expect(missing.indexing.complete).toBe(false);
    expect(missing.indexing.artifacts.model).toEqual({status:'unknown',sha256:null});
    expect(knownArtifactsUnchanged(first.indexing,missing.indexing)).toBe(false);
    expect(knownArtifactsUnchanged(missing.indexing,missing.indexing)).toBe(true);
  });

  it('runner cache hits unchanged fixture bytes and misses a same-path edit, emitting v2 provenance', () => {
    const root = dir();
    const file = join(root, 'input.ts');
    const dataset = join(root, 'dataset.json');
    const cache = join(root, 'cache');
    writeFileSync(file, 'export function alpha() { return 1; }');
    writeFileSync(dataset, JSON.stringify({ tasks: [{ id: 'fixture', task: 'alpha', intent: 'search', relevant_files: ['input.ts'] }] }));
    const run = () => JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', 'benchmarks/evaluate.ts', '--dataset', dataset, '--corpus', root, '--strategy', 'structural', '--json'], {
      encoding: 'utf-8', env: { ...process.env, BENCH_EMBEDDING: 'deterministic', SF_BENCH_CACHE_DIR: cache, SPACEFOLDING_DISABLE_AST_SUBPROCESS: '1' },
    }));
    const first = run();
    const second = run();
    expect(first.manifest.cache.hit).toBe(false);
    expect(second.manifest.cache.hit).toBe(true);
    expect(second.manifest.identity).toEqual(first.manifest.identity);
    writeFileSync(file, 'export function beta() { return 2; }');
    const edited = run();
    expect(edited.manifest.cache.hit).toBe(false);
    expect(second.manifest.schemaVersion).toBe(2);
    expect(second.manifest.embeddingCompleteness).toMatchObject({ eligibleChunks: 1, storedVectors: 1, missingVectors: 0, complete: true });
    expect(edited.manifest.identity.corpus.sha256).not.toBe(first.manifest.identity.corpus.sha256);
  }, 30_000);
});
