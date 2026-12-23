import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseArgs, type E2ETask } from '../benchmarks/e2e-benchmark.ts';
import { freezeE2EInputs } from '../benchmarks/e2e-inputs.ts';
import { canonicalJson, observeEmbeddingProvider, readBenchmarkInput, sha256 } from '../benchmarks/input-identity.ts';

let root: string;
const path = 'src/example.ts';
const tasks: E2ETask[] = [{ id: 'id', name: 'example', description: 'find code', expectedFiles: [path], expectedChanges: '' }];
const snapshot = parseArgs(['--corpus-snapshot', 'snapshot.json', '--strategy', 'structural', '--json']);
const fixture = JSON.stringify({ files: [{ path, content: 'stored input' }] });
const write = (name: string, content: string) => writeFileSync(join(root, name), content);
const active: Array<Awaited<ReturnType<typeof freezeE2EInputs>>> = [];

async function load(options = snapshot, dataset?: ReturnType<typeof readBenchmarkInput>) {
  const result = await freezeE2EInputs(root, options, tasks, dataset);
  active.push(result);
  return result;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sf-e2e-inputs-'));
  for (const dir of ['src', 'benchmarks', 'dist', 'scripts']) mkdirSync(join(root, dir));
  write('package-lock.json', '{}');
  write('snapshot.json', fixture);
  write('dist/example.js', 'compiled implementation');
  write(path, 'live implementation');
  vi.stubEnv('SPACEFOLDING_DISABLE_AST_SUBPROCESS', '1');
  vi.stubEnv('BENCH_EMBEDDING', 'gpu');
  vi.stubEnv('EMBEDDING_PROVIDER', 'deterministic');
});

afterEach(() => {
  for (const input of active.splice(0)) input.cleanup();
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe('end-to-end benchmark inputs', () => {
  it('uses one immutable payload for the baseline and both retrieval arms', async () => {
    expect(snapshot.corpusSnapshot).toBe('snapshot.json');
    expect(() => parseArgs(['--corpus-snapshot', '--json'])).toThrow(/requires a value/);
    const frozen = await load();
    const live = await load(parseArgs([]));
    expect(frozen.sources[0].getContent()).toBe('stored input');
    expect(live.sources[0].getContent()).toBe('live implementation');
    expect(frozen.identity.indexing.embedding).toMatchObject({ regime: 'deterministic', providerEnv: 'EMBEDDING_PROVIDER' });
    expect(frozen.identity.datasetSha256).toBe(sha256(canonicalJson(tasks)));
    expect(frozen.identity.snapshotSha256).toBe(sha256(fixture));
    expect(live.identity.snapshotSha256).toBeNull();
    expect(live.identity.corpus.sha256).not.toBe(frozen.identity.corpus.sha256);
    expect(frozen.identity.corpus).toMatchObject({ fileCount: 1, bytes: 12 });
    await frozen.assertUnchanged();
    await live.assertUnchanged();
    write('snapshot.json', fixture + '\n');
    expect(frozen.sources[0].getContent()).toBe('stored input');
    await expect(frozen.assertUnchanged()).rejects.toThrow(/mutated/);
    await live.assertUnchanged();
  });

  it('separates the searched source from the implementation under test', async () => {
    const first = await load();
    write(path, 'changed');
    const second = await load();
    expect(second.identity.corpus).toEqual(first.identity.corpus);
    expect(second.identity.implementation).not.toEqual(first.identity.implementation);
    await expect(first.assertUnchanged()).rejects.toThrow(/changed/);
  });

  it('binds a supplied dataset to the bytes read and detects later rewrites', async () => {
    write('tasks.json', JSON.stringify({ tasks }));
    const dataset = readBenchmarkInput(join(root, 'tasks.json'));
    const inputs = await load({ ...snapshot, dataset: 'tasks.json' }, dataset);
    expect(inputs.identity.datasetSha256).toBe(dataset.sha256);
    write('tasks.json', '{}');
    await expect(inputs.assertUnchanged()).rejects.toThrow(/mutated/);
  });

  it('rejects a changed implementation, source membership or provider configuration', async () => {
    const inputs = await load(parseArgs([]));
    write('src/another.ts', 'a new member');
    await expect(inputs.assertUnchanged()).rejects.toThrow(/changed/);
    const compiled = await load();
    write('dist/example.js', 'changed runtime');
    await expect(compiled.assertUnchanged()).rejects.toThrow(/changed/);
    const configured = await load();
    vi.stubEnv('CHUNK_MAX_TOKENS', '3333');
    await expect(configured.assertUnchanged()).rejects.toThrow(/changed/);
  });

  it.each(['gpu', 'misspelled'])('rejects unsupported provider %s before emitting a misleading manifest', async provider => {
    vi.stubEnv('EMBEDDING_PROVIDER', provider);
    await expect(load()).rejects.toThrow(/EMBEDDING_PROVIDER/);
  });

  it.each(['/root/file.ts', 'C:/file.ts', '../escape.ts', 'src/../example.ts', 'src\\example.ts', '', './bad.ts'])(
    'rejects a noncanonical snapshot path %j', async name => {
      write('snapshot.json', JSON.stringify([{ path: name, content: 'invalid' }]));
      await expect(load()).rejects.toThrow(/repository-relative/);
    },
  );

  it('rejects a missing target, duplicate path or empty corpus', async () => {
    write('snapshot.json', '[]');
    await expect(load()).rejects.toThrow(/empty/i);
    write('snapshot.json', JSON.stringify([{ path: 'elsewhere.ts', content: 'bad' }]));
    await expect(load()).rejects.toThrow(/missing.*example\.ts/);
    write('snapshot.json', JSON.stringify([{ path, content: 'first' }, { path, content: 'second' }]));
    await expect(load()).rejects.toThrow(/duplicate corpus path/i);
  });

  it('records nonfinite vectors and failed calls even when a caller catches the failures', async () => {
    const close = vi.fn();
    const { embeddingProvider, embeddingObservation } = observeEmbeddingProvider({
      close, quality: 'local', embedBatch: async () => [],
      embed: vi.fn().mockResolvedValueOnce([1, 0]).mockResolvedValueOnce([Infinity]).mockRejectedValueOnce(new Error('offline')),
    });
    await Promise.allSettled([embeddingProvider.embed('a'), embeddingProvider.embed('b'), embeddingProvider.embed('c')]);
    expect(embeddingObservation).toEqual({ attempts: 3, successes: 1, failures: 2, dimensions: [2] });
    embeddingProvider.close?.();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
