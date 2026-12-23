import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CrossEncoderRerankerProvider } from '../src/providers/cross-encoder-reranker.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const transformers = vi.hoisted(() => {
  const tokenizer = vi.fn((query: string, options: { text_pair: string }) => ({ query, document: options.text_pair }));
  const model = vi.fn(async (inputs: { query: string; document: string }) => ({
    logits: { dims: [1, 1], data: new Float32Array([inputs.document === inputs.query ? 2 : -2]) },
  }));
  const dispose = vi.fn(async () => {});
  Object.assign(model, { dispose });
  return {
    tokenizer,
    model,
    dispose,
    loadTokenizer: vi.fn(async () => tokenizer),
    loadModel: vi.fn(async () => model),
    env: {},
  };
});

vi.mock('@huggingface/transformers', () => ({
  AutoTokenizer: { from_pretrained: transformers.loadTokenizer },
  AutoModelForSequenceClassification: { from_pretrained: transformers.loadModel },
  env: transformers.env,
}));

let dir: string;
beforeEach(() => {
  vi.clearAllMocks();
  dir = mkdtempSync(join(tmpdir(), 'sf-reranker-'));
  vi.stubEnv('MODEL_PATH', join(dir, 'models'));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('CrossEncoderRerankerProvider', () => {
  it.each([
    [undefined, 'Xenova/bge-reranker-v2-m3', true],
    ['   ', 'Xenova/bge-reranker-v2-m3', true],
    ['Xenova/ms-marco-MiniLM-L-6-v2', 'Xenova/ms-marco-MiniLM-L-6-v2', false],
  ] as const)('requires an explicit CLI checkpoint for remote lookup (%j)', async (selected, modelId, localOnly) => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'deterministic');
    vi.stubEnv('COMPRESSION_PROVIDER', 'deterministic');
    vi.stubEnv('RERANKER_PROVIDER', 'cross-encoder');
    vi.stubEnv('RERANKER_MODEL', selected);
    const { createPipeline } = await import('../src/cli/index.js');
    const pipeline = createPipeline(join(dir, 'test.db'));
    try {
      await pipeline.ingest('file', 'function match() { return true; }', undefined, 'match.ts');
      const result = await pipeline.retrieve('match', 1000, { strategy: 'text' });
      expect(result.chunks).toHaveLength(1);
      for (const load of [transformers.loadTokenizer, transformers.loadModel]) {
        const target = localOnly ? join(dir, 'models', modelId) : modelId;
        expect(load).toHaveBeenCalledWith(target, expect.objectContaining({ local_files_only: localOnly }));
      }
      expect(transformers.env).not.toHaveProperty('allowRemoteModels');
    } finally {
      pipeline.close();
    }
  });

  it('scores each query-document pair using the single-logit BGE checkpoint, not a classification batch', async () => {
    const reranker = new CrossEncoderRerankerProvider({ topK: 2, maxDocChars: 5 });
    const out = await reranker.rerank('match', ['other document', 'matching document', 'third']);
    expect(transformers.tokenizer.mock.calls).toEqual([
      ['match', { text_pair: 'other', truncation: true, padding: true }],
      ['match', { text_pair: 'match', truncation: true, padding: true }],
      ['match', { text_pair: 'third', truncation: true, padding: true }],
    ]);
    expect(transformers.model).toHaveBeenCalledWith({ query: 'match', document: 'match' });
    expect(out.map((result) => result.index)).toEqual([1, 0]);
    expect(out[0].score).toBeCloseTo(1 / (1 + Math.exp(-2)));
    expect(out[1].score).toBeCloseTo(1 / (1 + Math.exp(2)));
    expect(out.every((result) => result.reason === 'cross-encoder relevance')).toBe(true);
    // Both query and document affect the score; changing the query changes order.
    expect((await reranker.rerank('other', ['other document', 'matching document']))[0].index).toBe(0);
    expect(transformers.loadModel).toHaveBeenCalledTimes(1);
    expect(transformers.loadTokenizer).toHaveBeenCalledTimes(1);
    expect(transformers.env).toMatchObject({
      localModelPath: join(dir, 'models'), cacheDir: join(dir, 'models'),
    });
  });

  it('synchronizes concurrent loading and permanently falls back on load failure', async () => {
    const warning = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    transformers.loadModel.mockRejectedValueOnce(new Error('not cached'));
    const reranker = new CrossEncoderRerankerProvider();
    const documents = ['unrelated', 'query'];
    const results = await Promise.all([reranker.rerank('query', documents), reranker.rerank('query', documents)]);
    expect(results.every((result) => result[0].index === 1)).toBe(true);
    await reranker.rerank('query', documents);
    expect(transformers.loadModel).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning.mock.calls[0][0]).toContain('RERANKER_MODEL');
    expect(transformers.dispose).not.toHaveBeenCalled();
  });

  it('disposes a successfully loaded encoder once and never reloads it after close', async () => {
    const reranker = new CrossEncoderRerankerProvider();
    await reranker.rerank('query', ['query']);
    reranker.close();
    reranker.close();
    const result = await reranker.rerank('query', ['query']);
    expect(result[0].reason).not.toBe('cross-encoder relevance');
    expect(transformers.dispose).toHaveBeenCalledTimes(1);
    expect(transformers.loadModel).toHaveBeenCalledTimes(1);
  });

  it('does not load the model for an empty candidate list', async () => {
    expect(await new CrossEncoderRerankerProvider().rerank('query', [])).toEqual([]);
    expect(transformers.loadModel).not.toHaveBeenCalled();
  });

  it.each([
    { dims: [1, 1], data: new Float32Array([NaN]) },
    { dims: [1, 1], data: new Float32Array([Infinity]) },
    { dims: [1, 2], data: new Float32Array([1, 2]) },
    null,
  ])('warns once and permanently falls back for invalid logits (%j)', async (logits) => {
    const warning = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    transformers.model.mockResolvedValueOnce({ logits } as never).mockResolvedValueOnce({ logits } as never);
    const reranker = new CrossEncoderRerankerProvider();
    const documents = ['unrelated', 'query'];
    const results = await Promise.all([
      reranker.rerank('query', documents), reranker.rerank('query', documents),
    ]);
    expect(results.every((out) => out[0].index === 1 && out[0].reason !== 'cross-encoder relevance')).toBe(true);
    await reranker.rerank('query', documents);
    expect(transformers.model).toHaveBeenCalledTimes(2);
    expect(transformers.dispose).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning.mock.calls[0][0]).toContain('requires one finite relevance logit ([1,1]); falling back to deterministic reranking');
  });

  it('offline fallback reranks by jaccard overlap and matches RerankerProvider shape', async () => {
    const reranker = new CrossEncoderRerankerProvider({ useDeterministicFallback: true });
    const out = await reranker.rerank('authentication middleware', [
      'nothing relevant here',
      'authentication middleware checks tokens',
    ]);
    expect(out).toHaveLength(2);
    for (const r of out) {
      expect(typeof r.index).toBe('number');
      expect(typeof r.score).toBe('number');
      expect(typeof r.reason).toBe('string');
      expect(Number.isFinite(r.score)).toBe(true);
    }
    // sorted desc by score
    expect(out[0].score).toBeGreaterThanOrEqual(out[1].score);
    // the doc with both query words wins
    expect(out[0].index).toBe(1);
  });

  it('caps returned candidates at topK', async () => {
    const reranker = new CrossEncoderRerankerProvider({ useDeterministicFallback: true, topK: 1 });
    const out = await reranker.rerank('alpha', ['alpha beta', 'gamma delta', 'alpha gamma']);
    expect(out).toHaveLength(1);
  });
});
