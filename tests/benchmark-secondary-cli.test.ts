import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runPublishedExperiment } from '../benchmarks/published-pipeline.ts';
import {
  loadAblationDataset,
  parseAblationDataset,
  parseArgs as parseAblationArgs,
} from '../benchmarks/ablation.ts';
import {
  loadCompressionDataset,
  parseArgs as parseCompressionArgs,
  parseCompressionDataset,
} from '../benchmarks/compression-comparison.ts';
import {
  benchmarkSqlitePath,
  createBenchmarkSqliteArtifact,
  removeSqliteArtifacts,
} from '../benchmarks/temp-artifacts.ts';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

describe('secondary benchmark CLI parsing', () => {
  it('runs simultaneous historical probes without sharing chunks and closes both on failure', async () => {
    const listeners = process.listenerCount('exit');
    const closed: (() => number)[] = [];
    await expect(runPublishedExperiment('same', async (outer, first) => {
      closed.push(() => first.getChunkCount());
      await outer.ingest('conversation', 'private to the outer probe');
      await runPublishedExperiment('same', async (_, second) => {
        closed.push(() => second.getChunkCount());
        expect(first.getChunkCount()).toBe(1);
        expect(second.getChunkCount()).toBe(0);
        throw new Error('interrupted benchmark');
      });
    })).rejects.toThrow('interrupted benchmark');
    expect(closed).toHaveLength(2);
    for (const read of closed) expect(read).toThrow(/not open|closed/i);
    expect(process.listenerCount('exit')).toBe(listeners);
  });

  it('reopens a bounded scale index, skips linked sources and leaves no database behind', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sf-scale-cli-'));
    const corpus = join(dir, 'corpus');
    const run = (...args: string[]) => spawnSync(process.execPath,
      ['--import', 'tsx', 'benchmarks/scale-benchmark.ts', '--corpus', corpus, ...args], {
        encoding: 'utf8', env: { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir }, timeout: 15000,
      });
    try {
      mkdirSync(corpus);
      writeFileSync(join(dir, 'outside.ts'), 'external');
      if (process.platform !== 'win32') symlinkSync(join(dir, 'outside.ts'), join(corpus, 'link.ts'));
      for (const name of ['a.ts', 'b.ts']) writeFileSync(join(corpus, name), 'export const file = "' + name + '";');
      const all = run();
      expect(all.status, all.stderr).toBe(0);
      expect(JSON.parse(all.stdout)).toMatchObject({ files: 2, chunks: 2, vectorSearch20Hits: 2 });
      const one = run('--max-files', '1');
      expect(one.status, one.stderr).toBe(0);
      expect(JSON.parse(one.stdout)).toMatchObject({ files: 1, chunks: 1, vectorSearch20Hits: 1 });
      const invalid = run('--max-files', 'bad');
      expect(invalid.status).toBe(1);
      expect(invalid.stderr).toContain('positive integer');
      expect(readdirSync(dir).filter(name => name.startsWith('spacefolding-scale-'))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);

  it('parses ablation benchmark options without executing on import', () => {
    const benchDir = '/tmp/spacefolding-benchmarks';

    expect(parseAblationArgs([], benchDir)).toEqual({
      dataset: join(benchDir, 'dataset.json'),
      localEmbeddings: false,
      gpu: false,
    });

    expect(parseAblationArgs([
      '--dataset',
      'fixtures/dataset.json',
      '--local-embeddings',
      '--gpu',
    ], benchDir)).toEqual({
      dataset: join(benchDir, 'fixtures', 'dataset.json'),
      localEmbeddings: true,
      gpu: true,
    });

    expect(parseAblationArgs(['--dataset', '/tmp/tasks.json'], benchDir).dataset).toBe(
      '/tmp/tasks.json'
    );
  });

  it('rejects malformed ablation benchmark options directly', () => {
    expect(() => parseAblationArgs(['dataset.json'], '/tmp/bench')).toThrow(
      'Unknown argument: dataset.json'
    );
    expect(() => parseAblationArgs(['--dataset'], '/tmp/bench')).toThrow(
      '--dataset requires a value'
    );
    expect(() => parseAblationArgs(['--dataset', '--gpu'], '/tmp/bench')).toThrow(
      '--dataset requires a value'
    );
    expect(() => parseAblationArgs(['--unknown'], '/tmp/bench')).toThrow(
      'Unknown argument: --unknown'
    );
  });

  it('rejects malformed ablation datasets with direct messages', () => {
    expect(() => parseAblationDataset({ notTasks: [] }, '/tmp/ablation.json')).toThrow(
      'Ablation dataset must contain a tasks array: /tmp/ablation.json'
    );
    expect(() => parseAblationDataset({ tasks: [] }, '/tmp/ablation.json')).toThrow(
      'Ablation dataset has no tasks: /tmp/ablation.json'
    );
    expect(() => parseAblationDataset({
      tasks: [{
        id: 'T1',
        task: 'find auth controller',
        intent: 'code_search',
        relevant_files: 'src/auth.ts',
      }],
    }, '/tmp/ablation.json')).toThrow(
      'Ablation dataset task 1 field relevant_files must be an array of strings: /tmp/ablation.json'
    );
  });

  it('reports ablation dataset file failures with the dataset path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spacefolding-ablation-dataset-'));
    try {
      const malformed = join(dir, 'malformed.json');
      writeFileSync(malformed, '{ malformed');
      expect(() => loadAblationDataset(malformed)).toThrow(
        new RegExp(`Malformed ablation dataset JSON at ${escapeRegExp(malformed)}`)
      );

      const missing = join(dir, 'missing.json');
      expect(() => loadAblationDataset(missing)).toThrow(
        new RegExp(`Unable to read ablation dataset JSON at ${escapeRegExp(missing)}`)
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses compression benchmark options without executing on import', () => {
    expect(parseCompressionArgs([])).toEqual({ withLlmLingua: false });
    expect(parseCompressionArgs(['--with-llmlingua'])).toEqual({ withLlmLingua: true });
  });

  it('rejects unsupported compression benchmark options directly', () => {
    expect(() => parseCompressionArgs(['--dataset', '/tmp/tasks.json'])).toThrow(
      'Unknown argument: --dataset'
    );
    expect(() => parseCompressionArgs(['tasks.json'])).toThrow(
      'Unknown argument: tasks.json'
    );
  });

  it('rejects malformed compression datasets with direct messages', () => {
    expect(() => parseCompressionDataset(null, '/tmp/compression.json')).toThrow(
      'Compression dataset must contain a tasks array: /tmp/compression.json'
    );
    expect(() => parseCompressionDataset({ tasks: [] }, '/tmp/compression.json')).toThrow(
      'Compression dataset has no tasks: /tmp/compression.json'
    );
    expect(() => parseCompressionDataset({
      tasks: [{
        id: 'T1',
        task: 'compress retrieved context',
        intent: 'explain',
        relevant_files: [123],
      }],
    }, '/tmp/compression.json')).toThrow(
      'Compression dataset task 1 field relevant_files must be an array of strings: /tmp/compression.json'
    );
  });

  it('reports compression dataset file failures with the dataset path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spacefolding-compression-dataset-'));
    try {
      const malformed = join(dir, 'malformed.json');
      writeFileSync(malformed, '{ malformed');
      expect(() => loadCompressionDataset(malformed)).toThrow(
        new RegExp(`Malformed compression dataset JSON at ${escapeRegExp(malformed)}`)
      );

      const missing = join(dir, 'missing.json');
      expect(() => loadCompressionDataset(missing)).toThrow(
        new RegExp(`Unable to read compression dataset JSON at ${escapeRegExp(missing)}`)
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps benchmark SQLite scratch files under /tmp and removes sidecars', () => {
    const dbPath = benchmarkSqlitePath('secondary-cli-test');
    expect(dbPath.startsWith(tmpdir())).toBe(true);

    try {
      writeFileSync(dbPath, '');
      writeFileSync(`${dbPath}-wal`, '');
      writeFileSync(`${dbPath}-shm`, '');

      removeSqliteArtifacts(dbPath);

      expect(existsSync(dbPath)).toBe(false);
      expect(existsSync(`${dbPath}-wal`)).toBe(false);
      expect(existsSync(`${dbPath}-shm`)).toBe(false);
    } finally {
      removeSqliteArtifacts(dbPath);
    }
  });

  it('registers cleanup for benchmark SQLite artifacts', () => {
    const exitListeners = process.listenerCount('exit');
    const artifact = createBenchmarkSqliteArtifact('secondary-cli-cleanup-test');

    try {
      expect(process.listenerCount('exit')).toBe(exitListeners + 1);

      writeFileSync(artifact.path, '');
      writeFileSync(`${artifact.path}-wal`, '');
      writeFileSync(`${artifact.path}-shm`, '');

      artifact.cleanup();

      expect(process.listenerCount('exit')).toBe(exitListeners);
      expect(existsSync(artifact.path)).toBe(false);
      expect(existsSync(`${artifact.path}-wal`)).toBe(false);
      expect(existsSync(`${artifact.path}-shm`)).toBe(false);
    } finally {
      artifact.cleanup();
      removeSqliteArtifacts(artifact.path);
    }
  });

  it('isolates concurrent SQLite runs even with identical labels and leaves existing files untouched', () => {
    const label = 'test-concurrent-' + Date.now();
    const prior = benchmarkSqlitePath(label);
    writeFileSync(prior, 'unrelated', { flag: 'wx' });
    const first = createBenchmarkSqliteArtifact(label);
    const second = createBenchmarkSqliteArtifact(label);
    try {
      expect(dirname(first.path)).not.toBe(dirname(second.path));
      if (process.platform !== 'win32') expect(statSync(dirname(first.path)).mode & 0o077).toBe(0);
      writeFileSync(first.path + '-journal', 'journal');
      writeFileSync(second.path, 'active');
      first.cleanup();
      expect(existsSync(dirname(first.path))).toBe(false);
      expect(readFileSync(second.path, 'utf8')).toBe('active');
      expect(readFileSync(prior, 'utf8')).toBe('unrelated');
    } finally {
      first.cleanup();
      second.cleanup();
      rmSync(prior, { force: true });
    }
  });
});
