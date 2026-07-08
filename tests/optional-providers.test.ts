import { afterEach, describe, expect, it, vi } from 'vitest';
import { GpuEmbeddingProvider } from '../src/providers/gpu-embedding.js';
import {
  buildLlmLinguaCompressorArgs,
  DEFAULT_LLMLINGUA_MODEL,
  DEFAULT_LLMLINGUA_V1_MODEL,
  LlmLinguaCompressionProvider,
  parseLlmLinguaUseV2,
  resolveLlmLinguaModel,
} from '../src/providers/llmlingua-compression.js';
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
  it('defaults to LLMLingua v2 and accepts explicit v1 opt-out values', () => {
    expect(parseLlmLinguaUseV2(undefined)).toBe(true);
    expect(parseLlmLinguaUseV2('true')).toBe(true);
    expect(parseLlmLinguaUseV2('1')).toBe(true);
    expect(parseLlmLinguaUseV2('false')).toBe(false);
    expect(parseLlmLinguaUseV2('0')).toBe(false);
    expect(() => parseLlmLinguaUseV2('maybe')).toThrow(/LLMLINGUA_USE_V2/);
  });

  it('threads the v1/v2 family flag into Python subprocess args', () => {
    expect(buildLlmLinguaCompressorArgs('/tmp/llmlingua.py', 'model-id', true)).toEqual([
      '/tmp/llmlingua.py',
      '--model', 'model-id',
      '--use-v2', 'true',
    ]);
    expect(buildLlmLinguaCompressorArgs('/tmp/llmlingua.py', 'model-id', false)).toContain('false');
  });

  it('resolveLlmLinguaModel picks a family-aware default so --use-v2 false no longer routes the v2 token-classifier into the v1 perplexity path', () => {
    // explicit model always wins — provenance must reflect what the operator pinned
    expect(resolveLlmLinguaModel('operator/pinned', true)).toBe('operator/pinned');
    expect(resolveLlmLinguaModel('operator/pinned', false)).toBe('operator/pinned');
    // unset → family-aware default (the bug: v1 mode used to inherit the v2 classifier)
    expect(resolveLlmLinguaModel(undefined, true)).toBe(DEFAULT_LLMLINGUA_MODEL);
    expect(resolveLlmLinguaModel(undefined, false)).toBe(DEFAULT_LLMLINGUA_V1_MODEL);
    // empty/whitespace env counts as unset
    expect(resolveLlmLinguaModel('', false)).toBe(DEFAULT_LLMLINGUA_V1_MODEL);
    expect(resolveLlmLinguaModel('   ', false)).toBe(DEFAULT_LLMLINGUA_V1_MODEL);
  });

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
