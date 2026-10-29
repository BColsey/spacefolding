import type { RerankerProvider } from '../types/index.js';
import { DeterministicRerankerProvider } from './deterministic-reranker.js';

type CrossEncoder = {
  tokenizer: Awaited<ReturnType<typeof import('@huggingface/transformers').AutoTokenizer.from_pretrained>>;
  model: Awaited<ReturnType<typeof import('@huggingface/transformers').AutoModelForSequenceClassification.from_pretrained>>;
};

export interface CrossEncoderRerankerOptions {
  /** HuggingFace single-logit relevance checkpoint (ONNX, transformers.js). */
  modelId?: string;
  /** When true (or when the model cannot load), fall back to the deterministic
   * jaccard reranker — keeps tests/CI offline and deterministic. */
  useDeterministicFallback?: boolean;
  /** Max candidates to return after scoring. */
  topK?: number;
  /** Truncate each document to roughly this many characters before scoring
   * (token-budget guard; cross-encoders are length-sensitive and slow). */
  maxDocChars?: number;
}

export class CrossEncoderRerankerProvider implements RerankerProvider {
  private readonly modelId: string;
  private readonly topK: number;
  private readonly maxDocChars: number;
  private readonly fallback: DeterministicRerankerProvider;
  /** Permanently use fallback after a load/inference failure or explicit opt-in. */
  private modelFailed = false;
  private encoder: CrossEncoder | null = null;
  private loading: Promise<CrossEncoder> | null = null;

  constructor(opts: CrossEncoderRerankerOptions = {}) {
    this.modelId = opts.modelId ?? 'Xenova/bge-reranker-v2-m3';
    this.topK = opts.topK ?? 20;
    this.maxDocChars = opts.maxDocChars ?? 2048;
    this.fallback = new DeterministicRerankerProvider();
    if (opts.useDeterministicFallback) this.modelFailed = true;
  }

  async rerank(
    query: string,
    documents: string[]
  ): Promise<{ index: number; score: number; reason: string }[]> {
    if (this.modelFailed) {
      return this.fallback.rerank(query, documents).then((r) => r.slice(0, this.topK));
    }
    if (documents.length === 0) return [];
    try {
      const { tokenizer, model } = await this.getEncoder();
      const pairs = documents.map((doc) => [query, doc.slice(0, this.maxDocChars)] as [string, string]);
      const scored: { index: number; score: number; reason: string }[] = [];
      for (let i = 0; i < pairs.length; i++) {
        const inputs = tokenizer(pairs[i][0], {
          text_pair: pairs[i][1],
          truncation: true,
          padding: true,
        });
        const output = await model(inputs);
        const logits = output?.logits;
        // BGE rerankers emit one relevance logit per pair. A classification
        // pipeline softmaxes that single logit to 1, losing all ranking signal.
        // Other checkpoint label conventions are intentionally unsupported.
        if (!logits || !Array.isArray(logits.dims) || logits.dims.length !== 2 ||
            logits.dims[0] !== 1 || logits.dims[1] !== 1 || logits.data?.length !== 1 ||
            !Number.isFinite(Number(logits.data[0]))) {
          if (!this.modelFailed) {
            process.stderr?.write?.(`Cross-encoder ${this.modelId} requires one finite relevance logit ([1,1]); falling back to deterministic reranking.\n`);
          }
          throw new Error('Expected a single finite relevance logit from the cross-encoder');
        }
        const prob = 1 / (1 + Math.exp(-Number(logits.data[0])));
        scored.push({ index: i, score: prob, reason: 'cross-encoder relevance' });
      }
      scored.sort((a, b) => b.score - a.score);
      return scored.slice(0, this.topK);
    } catch (err) {
      // Model unavailable (no network / not cached) — permanently fall back so
      // subsequent calls stay cheap and offline-safe.
      this.modelFailed = true;
      return this.fallback.rerank(query, documents).then((r) => r.slice(0, this.topK));
    }
  }

  private getEncoder(): Promise<CrossEncoder> {
    if (this.encoder) return Promise.resolve(this.encoder);
    // Assign before the dynamic import so simultaneous first requests share it.
    if (!this.loading) this.loading = this.loadEncoder();
    return this.loading;
  }

  private async loadEncoder(): Promise<CrossEncoder> {
    const { AutoTokenizer, AutoModelForSequenceClassification, env } = await import('@huggingface/transformers');
    const { configureModelCache } = await import('./model-cache.js');
    configureModelCache(env);
    const tokenizer = await AutoTokenizer.from_pretrained(this.modelId);
    const model = await AutoModelForSequenceClassification.from_pretrained(this.modelId, {
      dtype: 'fp32',
      progress_callback: (p: { status: string; progress?: number; file?: string }) => {
        if (p.status === 'progress' && p.progress !== undefined) {
          process.stderr?.write?.(`\rDownloading reranker ${this.modelId}: ${p.file ?? ''} ${Math.round(p.progress)}%`);
        } else if (p.status === 'done') {
          process.stderr?.write?.('\n');
        }
      },
    });
    this.encoder = { tokenizer, model };
    return this.encoder;
  }
}
