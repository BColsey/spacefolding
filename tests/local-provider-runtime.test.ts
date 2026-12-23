import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setImmediate } from 'node:timers/promises';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const transformers = vi.hoisted(() => {
  const dispose = vi.fn(async () => {});
  const pipe = Object.assign(vi.fn(async () => ({ dims: [1, 3], data: new Float32Array([1, 2, 3]) })), { dispose });
  return { env: {}, pipe, dispose, pipeline: vi.fn(async () => pipe) };
});
vi.mock('@huggingface/transformers', () => transformers);
let dir: string;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  dir = mkdtempSync(join(tmpdir(), 'sf-local-runtime-'));
  vi.stubEnv('MODEL_PATH', join(dir, 'models'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('local model lifecycle', () => {
  it('shares a failed load and permits another attempt after a cooldown', async () => {
    const { LocalEmbeddingProvider } = await import('../src/providers/local-embedding.js');
    vi.useFakeTimers();
    const embedder = new LocalEmbeddingProvider();
    transformers.pipeline.mockRejectedValueOnce(new Error('temporary failure'));
    const first = await Promise.allSettled([embedder.embed('a'), embedder.embed('b')]);
    expect(first.map(r => r.status)).toEqual(['rejected', 'rejected']);
    await expect(embedder.embed('c')).rejects.toThrow('temporary failure');
    expect(transformers.pipeline).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_000);
    await expect(embedder.embed('d')).resolves.toEqual([1, 2, 3]);
    expect(transformers.pipeline).toHaveBeenCalledTimes(2);
    embedder.close();
  });

  it('disposes a model that finishes loading after shutdown without starting inference', async () => {
    const { LocalEmbeddingProvider } = await import('../src/providers/local-embedding.js');
    let loaded!: (pipe: typeof transformers.pipe) => void;
    transformers.pipeline.mockReturnValueOnce(new Promise(resolve => { loaded = resolve; }));
    const embedder = new LocalEmbeddingProvider();
    const result = embedder.embed('test');
    embedder.close();
    loaded(transformers.pipe);
    await expect(result).rejects.toThrow('closed');
    expect(transformers.pipe).not.toHaveBeenCalled();
    expect(transformers.dispose).toHaveBeenCalledTimes(1);
  });

  it('waits for all active users before releasing a shared session, even after an error', async () => {
    const { LocalEmbeddingProvider } = await import('../src/providers/local-embedding.js');
    const embedder = new LocalEmbeddingProvider();
    let finish!: (value: Awaited<ReturnType<typeof transformers.pipe>>) => void;
    transformers.pipe.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockRejectedValueOnce(new Error('inference failed'));
    const pending = embedder.embed('a');
    await expect(embedder.embed('b')).rejects.toThrow('inference failed');
    embedder.close();
    embedder.close();
    expect(transformers.dispose).not.toHaveBeenCalled();
    await expect(embedder.embed('c')).rejects.toThrow('closed');
    finish({ dims: [1, 2], data: new Float32Array([3, 4]) });
    await expect(pending).resolves.toEqual([3, 4]);
    expect(transformers.pipeline).toHaveBeenCalledTimes(1);
    expect(transformers.dispose).toHaveBeenCalledTimes(1);
  });

  it('handles asynchronous disposal errors and never loads an unused provider on close', async () => {
    const { LocalEmbeddingProvider } = await import('../src/providers/local-embedding.js');
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    new LocalEmbeddingProvider().close();
    expect(transformers.pipeline).not.toHaveBeenCalled();
    const embedder = new LocalEmbeddingProvider();
    await embedder.embed('a');
    transformers.dispose.mockRejectedValueOnce(new Error('private detail'));
    embedder.close();
    await setImmediate();
    expect(warn).toHaveBeenCalledExactlyOnceWith('Failed to release a local model session.\n');
  });

  const task = { text: 'summarize' };
  const chunks = [{ id: 'one', text: 'A fact.', type: 'fact' as const,
    source: 'test', timestamp: 1, tokensEstimate: 3, childrenIds: [], metadata: {} }];

  it('warns only once for a feature extractor and never downloads it for generation', async () => {
    vi.stubEnv('COMPRESSION_PROVIDER', 'local');
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const { LocalCompressionProvider } = await import('../src/providers/local-compression.js');
    const compressor = new LocalCompressionProvider('Xenova/bge-small-en-v1.5');
    expect((await compressor.compress(task, chunks)).summary).toContain('A fact.');
    await compressor.compress(task, chunks);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('COMPRESSION_MODEL');
    expect(transformers.pipeline).not.toHaveBeenCalled();
  });

  it('recovers after failed loading, inference errors and empty generation with one warning', async () => {
    vi.stubEnv('COMPRESSION_PROVIDER', 'local');
    const { LocalCompressionProvider } = await import('../src/providers/local-compression.js');
    vi.useFakeTimers();
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const compressor = new LocalCompressionProvider('fixture/generator');
    transformers.pipeline.mockRejectedValueOnce(new Error('download failed'));
    transformers.pipe.mockRejectedValueOnce(new Error('private detail'))
      .mockResolvedValueOnce([{ generated_text: '   ' }] as never)
      .mockResolvedValueOnce([{ generated_text: 'Recovered.' }] as never);
    const fallback = await compressor.compress(task, chunks);
    expect(fallback.retainedFacts).toEqual(['A fact.']);
    await expect(compressor.compress(task, chunks)).resolves.toEqual(fallback);
    expect(transformers.pipeline).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_000);
    await expect(compressor.compress(task, chunks)).resolves.toEqual(fallback);
    await expect(compressor.compress(task, chunks)).resolves.toEqual(fallback);
    expect((await compressor.compress(task, chunks)).summary).toBe(`Recovered.\n\n${fallback.summary}`);
    expect(transformers.pipeline).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).not.toContain('private detail');
    compressor.close();
  });

  it('keeps the extractive facts, uses the explicit generator and releases it on close', async () => {
    vi.stubEnv('COMPRESSION_PROVIDER', 'local');
    const { LocalCompressionProvider } = await import('../src/providers/local-compression.js');
    const compressor = new LocalCompressionProvider('fixture/generator');
    transformers.pipe.mockResolvedValueOnce([{ generated_text: 'The summary' }] as never);
    const result = await compressor.compress(task, chunks);
    expect(result.summary).toMatch(/^The summary\n\n/);
    expect(result.retainedFacts).toEqual(['A fact.']);
    expect(transformers.pipeline).toHaveBeenCalledWith('text2text-generation', 'fixture/generator', { dtype: 'fp32' });
    compressor.close();
    await setImmediate();
    expect(transformers.dispose).toHaveBeenCalledTimes(1);
  });
});

describe('local provider cache configuration and finite download cleanup', () => {
  it.each(['embedding', 'compression'])('configures both cache directories on first %s use', async (name) => {
    vi.stubEnv('COMPRESSION_PROVIDER', 'local');
    const { LocalEmbeddingProvider } = await import('../src/providers/local-embedding.js');
    const { LocalCompressionProvider } = await import('../src/providers/local-compression.js');
    const embedder = new LocalEmbeddingProvider();
    const compressor = new LocalCompressionProvider('fixture/generator');
    expect(existsSync(join(dir, 'models'))).toBe(false);
    if (name === 'embedding') await embedder.embed('test');
    else {
      transformers.pipe.mockResolvedValueOnce([{ generated_text: 'A summary.' }] as never);
      await compressor.compress({ text: 'summarize' }, [{
        id: 'one', text: 'A fact.', type: 'fact', source: 'test', timestamp: 1,
        tokensEstimate: 3, childrenIds: [], metadata: {},
      }]);
    }
    embedder.close();
    compressor.close();
    expect(transformers.env).toMatchObject({
      localModelPath: join(dir, 'models'), cacheDir: join(dir, 'models'),
      allowLocalModels: true, useBrowserCache: false,
    });
    expect(existsSync(join(dir, 'models'))).toBe(true);
  });

  it.each([false, true])('downloadModel disposes its verification pipeline (failure=%s)', async (fails) => {
    const { downloadModel } = await import('../src/providers/local-embedding.js');
    if (fails) transformers.pipe.mockRejectedValueOnce(new Error('verification failed'));
    const result = downloadModel('fixture/model');
    if (fails) await expect(result).rejects.toThrow('verification failed');
    else await result;
    expect(transformers.env).toMatchObject({ localModelPath: join(dir, 'models'), cacheDir: join(dir, 'models') });
    expect(transformers.dispose).toHaveBeenCalledTimes(1);
    expect(transformers.pipe).toHaveBeenCalledWith('test', { pooling: 'mean', normalize: true });
  });
});
