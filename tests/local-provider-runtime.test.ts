import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const transformers = vi.hoisted(() => {
  const dispose = vi.fn(async () => {});
  const pipe = Object.assign(vi.fn(async () => ({ dims: [1, 3] })), { dispose });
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
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('local provider cache configuration and finite download cleanup', () => {
  it.each(['local-embedding', 'local-compression'])('%s configures lookup and download directories together', async (name) => {
    if (name === 'local-embedding') await import('../src/providers/local-embedding.js');
    else await import('../src/providers/local-compression.js');
    expect(transformers.env).toMatchObject({
      localModelPath: join(dir, 'models'), cacheDir: join(dir, 'models'),
      allowLocalModels: true, useBrowserCache: false,
    });
  });

  it.each([false, true])('downloadModel disposes its verification pipeline (failure=%s)', async (fails) => {
    const { downloadModel } = await import('../src/providers/local-embedding.js');
    if (fails) transformers.pipe.mockRejectedValueOnce(new Error('verification failed'));
    const result = downloadModel('fixture/model');
    if (fails) await expect(result).rejects.toThrow('verification failed');
    else await result;
    expect(transformers.dispose).toHaveBeenCalledTimes(1);
    expect(transformers.pipe).toHaveBeenCalledWith('test', { pooling: 'mean', normalize: true });
  });
});
