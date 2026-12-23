import { resolve } from 'node:path';
import type { RerankerProvider } from '../types/index.js';
import { DeterministicRerankerProvider } from './deterministic-reranker.js';
import { loadLocalTransformers } from './model-cache.js';
import { ModelSession } from './model-session.js';

const LEGACY_MODEL = 'Xenova/bge-reranker-v2-m3';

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
  private readonly modelId: string | undefined;
  private readonly topK: number;
  private readonly maxDocChars: number;
  private readonly fallback: DeterministicRerankerProvider;
  /** Permanently use fallback after a load/inference failure or explicit opt-in. */
  private modelFailed = false;
  private readonly session = new ModelSession(() => this.loadEncoder(), encoder => encoder.model.dispose());

  constructor(opts: CrossEncoderRerankerOptions = {}) {
    this.modelId = opts.modelId?.trim() || undefined;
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
      return await this.session.run(encoder => this.score(encoder, query, documents));
    } catch {
      if (!this.modelFailed) {
        process.stderr?.write?.('Cross-encoder unavailable. Check RERANKER_MODEL. Using deterministic reranking.\n');
      }
      this.close();
      return this.fallback.rerank(query, documents).then((r) => r.slice(0, this.topK));
    }
  }

  /** @internal */
  close(): void {
    this.modelFailed = true;
    this.session.close();
  }

  private async score({ tokenizer, model }: CrossEncoder, query: string, documents: string[]) {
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
          this.modelFailed = true;
          process.stderr?.write?.(`Cross-encoder ${this.modelId ?? LEGACY_MODEL} requires one finite relevance logit ([1,1]); falling back to deterministic reranking.\n`);
        }
        throw new Error('Expected a single finite relevance logit from the cross-encoder');
      }
      const prob = 1 / (1 + Math.exp(-Number(logits.data[0])));
      scored.push({ index: i, score: prob, reason: 'cross-encoder relevance' });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, this.topK);
  }

  private async loadEncoder(): Promise<CrossEncoder> {
    const { AutoTokenizer, AutoModelForSequenceClassification, env } = await loadLocalTransformers();
    // Transformers.js 4.3.2 probes tokenizer metadata without forwarding
    // local_files_only. An absolute path also keeps that probe offline.
    // Leave the shared environment alone for concurrent embedding requests.
    const modelId = this.modelId ?? resolve(env.localModelPath, LEGACY_MODEL);
    const options = { local_files_only: !this.modelId };
    const tokenizer = await AutoTokenizer.from_pretrained(modelId, options);
    const model = await AutoModelForSequenceClassification.from_pretrained(modelId, {
      ...options,
      dtype: 'fp32',
      progress_callback: (p: { status: string; progress?: number; file?: string }) => {
        if (p.status === 'progress' && p.progress !== undefined) {
          process.stderr?.write?.(`\rLoading reranker ${this.modelId ?? LEGACY_MODEL}: ${p.file ?? ''} ${Math.round(p.progress)}%`);
        } else if (p.status === 'done') {
          process.stderr?.write?.('\n');
        }
      },
    });
    return { tokenizer, model };
  }
}
