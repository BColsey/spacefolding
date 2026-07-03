import { afterEach, describe, expect, it, vi } from 'vitest';
import { GpuEmbeddingProvider } from '../src/providers/gpu-embedding.js';
import { LlmLinguaCompressionProvider } from '../src/providers/llmlingua-compression.js';
import { CrossEncoderRerankerProvider } from '../src/providers/cross-encoder-reranker.js';
import type { ContextChunk, TaskDescription } from '../src/types/index.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('GpuEmbeddingProvider (optional runtime smoke)', () => {
  it('reports the gpu quality tier without spawning', () => {
    // Construction is lazy: the Python sidecar is only spawned on embed().
    expect(new GpuEmbeddingProvider().quality).toBe('gpu');
  });

  it('rejects embed when the Python sidecar cannot reach ready', async () => {
    // `true` exists, exits 0 immediately, and never emits the ready signal — a
    // deterministic stand-in for "the Python runtime is absent / wrong binary".
    vi.stubEnv('PYTHON_PATH', 'true');
    const provider = new GpuEmbeddingProvider();
    await expect(provider.embed('hello')).rejects.toThrow(/GPU embedder/);
    provider.close();
  });

  it('rejects embed with a spawn-failed error when the python binary is missing', async () => {
    // Unlike llmlingua-compression, gpu-embedding registers a child 'error'
    // handler, so a non-existent binary rejects cleanly (ENOENT) instead of
    // crashing the worker.
    vi.stubEnv('PYTHON_PATH', '/definitely/not/a/real/python-binary-xyz');
    const provider = new GpuEmbeddingProvider();
    await expect(provider.embed('hello')).rejects.toThrow(/GPU embedder/);
    provider.close();
  });
});

describe('LlmLinguaCompressionProvider (optional runtime smoke)', () => {
  it('rejects compress when the Python sidecar cannot reach ready', async () => {
    vi.stubEnv('PYTHON_PATH', 'true');
    const provider = new LlmLinguaCompressionProvider();
    const chunks = [{ id: 'c1', text: 'some context to compress' }] as unknown as ContextChunk[];
    await expect(provider.compress({} as TaskDescription, chunks))
      .rejects.toThrow(/exited before ready|timed out/);
    provider.close();
  });

  it('rejects compress with a spawn-failed error when the python binary is missing', async () => {
    // The compressor registers a child 'error' handler, so a missing binary
    // rejects cleanly instead of crashing the worker with an unhandled 'error'.
    vi.stubEnv('PYTHON_PATH', '/definitely/not/a/real/python-binary-xyz');
    const provider = new LlmLinguaCompressionProvider();
    const chunks = [{ id: 'c1', text: 'ctx' }] as unknown as ContextChunk[];
    await expect(provider.compress({} as TaskDescription, chunks))
      .rejects.toThrow(/LLMLingua compressor/);
    provider.close();
  });
});

describe('CrossEncoderRerankerProvider (offline regime)', () => {
  it('falls back to deterministic ranking and caps at the default topK (20)', async () => {
    // No network / no model download: useDeterministicFallback exercises the
    // offline path the reranker permanently adopts once a model load fails.
    const reranker = new CrossEncoderRerankerProvider({ useDeterministicFallback: true });
    const docs = Array.from({ length: 25 }, (_, i) => `document number ${i}`);
    const out = await reranker.rerank('document', docs);
    expect(out.length).toBeLessThanOrEqual(20);
    expect(out.every((r) => Number.isFinite(r.score))).toBe(true);
  });
});
