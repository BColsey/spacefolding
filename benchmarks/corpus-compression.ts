/**
 * Question-agnostic corpus compression for the compression-losslessness claim
 * (Paper #2). Compresses indexed source text at a keep-rate BEFORE ingest, so the
 * retriever (vector + FTS5 + structural) runs over compressed text and Recall@10 /
 * tokensToFirstHit genuinely reflect whether compression stripped the matching
 * signal. This is corpus-side, orthogonal to the query-side --symbol-removed
 * ablation (both together = the ablation cell).
 *
 * `rate` = fraction of tokens KEPT (matches LLMLingua's native `rate` and the
 * LLMLINGUA_RATE env var): 2x ≈ 0.5, 5x ≈ 0.2, 10x ≈ 0.1.
 *
 * Providers:
 *  - `deterministic`: offline, seeded positional token dropout. CI-portable wiring
 *    proxy ONLY — not a realism compressor (it is not LLMLingua). Use `llmlingua`
 *    for the realism run (Task 5).
 *  - `llmlingua`: LLMLingua token compression via the Python provider
 *    (local GPU/Python; not CI-portable). Defaults to LLMLingua-2; set
 *    LLMLINGUA_USE_V2=false for v1 replication (model defaults to a v1 causal-LM;
 *    override via LLMLINGUA_MODEL).
 */
import type { ContextChunk, TaskDescription } from '../src/types/index.js';
import {
  parseLlmLinguaUseV2,
  resolveLlmLinguaModel,
} from '../src/providers/llmlingua-compression.js';

export type CorpusCompressionProvider = 'deterministic' | 'llmlingua';

export interface CorpusCompressionConfig {
  /** Fraction of tokens kept, in (0, 1]. 0.5 = 2x, 0.2 = 5x, 0.1 = 10x. */
  rate: number;
  provider: CorpusCompressionProvider;
}

export interface CorpusCompressionManifestDetails {
  enabled: boolean;
  rate: number | null;
  provider: CorpusCompressionProvider | null;
  modelId: string | null;
  useLlmLingua2: boolean | null;
}

/** Empty task: corpus compression is question-agnostic (LLMLingua ignores `_task`). */
const NEUTRAL_TASK: TaskDescription = { text: '' };

/** Parse + validate the --compress-corpus keep-rate. Throws on anything outside (0, 1]. */
export function parseCorpusCompressionRate(raw: string): number {
  const rate = Number(raw);
  if (!Number.isFinite(rate) || rate <= 0 || rate > 1) {
    throw new Error(
      `--compress-corpus rate must be a number in (0, 1] (token keep-fraction; 0.5=2x, 0.2=5x, 0.1=10x). Got: ${raw}`
    );
  }
  return rate;
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Deterministic, offline, question-agnostic token dropout. Walks whitespace-split
 * tokens in order, keeping token i when hash(content+position)/max < rate.
 * // ponytail: positional seed preserves token order + full determinism (cache-safe);
 * expected keep ≈ rate with per-file variance. Wiring/CI proxy — realism uses llmlingua.
 */
export function deterministicCorpusCompress(text: string, rate: number): string {
  return text
    .split(/(\s+)/) // capture group keeps whitespace as tokens (preserves spacing)
    .filter((tok, i) => /^\s*$/.test(tok) || hashString(`${tok}:${i}`) / 0xffffffff < rate)
    .join('');
}

/** Compress one source-text blob question-agnostically under the given config. */
export async function compressCorpusText(
  text: string,
  config: CorpusCompressionConfig
): Promise<string> {
  if (config.rate >= 1) return text; // no compression — pass through (guards callers + cache identity)
  if (config.provider === 'deterministic') {
    return deterministicCorpusCompress(text, config.rate);
  }
  // llmlingua: per-text via the Python provider at the configured keep-rate.
  const { LlmLinguaCompressionProvider } = await import('../dist/providers/llmlingua-compression.js');
  const provider = new LlmLinguaCompressionProvider(undefined, undefined, config.rate);
  const chunk: ContextChunk = {
    id: 'corpus',
    source: 'file',
    type: 'code',
    text,
    timestamp: 0,
    tokensEstimate: 0,
    childrenIds: [],
    metadata: {},
  };
  try {
    const result = await provider.compress(NEUTRAL_TASK, [chunk]);
    return result.summary;
  } finally {
    provider.close();
  }
}

/**
 * Stable token folded into the indexed-DB cache key so a compressed run never
 * reuses an uncompressed cached index — and different rates/providers diverge.
 */
export function corpusCompressionCacheToken(config: CorpusCompressionConfig | null): string {
  if (!config) return '';
  if (config.provider !== 'llmlingua') return `compress:${config.provider}:${config.rate}`;

  const useV2 = parseLlmLinguaUseV2();
  const model = resolveLlmLinguaModel(undefined, useV2);
  return `compress:${config.provider}:${useV2 ? 'v2' : 'v1'}:${model}:${config.rate}`;
}

export function corpusCompressionManifestDetails(
  config: CorpusCompressionConfig | null
): CorpusCompressionManifestDetails {
  if (!config) {
    return {
      enabled: false,
      rate: null,
      provider: null,
      modelId: null,
      useLlmLingua2: null,
    };
  }

  if (config.provider !== 'llmlingua') {
    return {
      enabled: true,
      rate: config.rate,
      provider: config.provider,
      modelId: null,
      useLlmLingua2: null,
    };
  }

  return {
    enabled: true,
    rate: config.rate,
    provider: config.provider,
    modelId: resolveLlmLinguaModel(),
    useLlmLingua2: parseLlmLinguaUseV2(),
  };
}

/**
 * Stateful corpus compressor: create ONE, compress every source file through it,
 * then close(). For `llmlingua` this loads the model exactly once and reuses the
 * Python process across all files — a fresh provider per file would reload the
 * model N times (unusable on a real corpus). For `deterministic` it is stateless.
 */
export interface CorpusCompressor {
  compress(text: string): Promise<string>;
  close(): void;
}

export function createCorpusCompressor(config: CorpusCompressionConfig): CorpusCompressor {
  if (config.rate >= 1) return { compress: async (text) => text, close: () => {} };
  if (config.provider === 'deterministic') {
    return { compress: async (text) => deterministicCorpusCompress(text, config.rate), close: () => {} };
  }
  // llmlingua: lazily create ONE provider on first use, reuse for every file.
  let provider: {
    compress: (task: TaskDescription, chunks: ContextChunk[]) => Promise<{ summary: string }>;
    close: () => void;
  } | null = null;
  let ensuring: Promise<void> | null = null;
  const ensure = (): Promise<void> =>
    (ensuring ??= (async () => {
      const { LlmLinguaCompressionProvider } = await import('../dist/providers/llmlingua-compression.js');
      provider = new LlmLinguaCompressionProvider(undefined, undefined, config.rate);
    })());
  return {
    compress: async (text) => {
      if (!provider) await ensure();
      // Segment large files so each LLMLingua RPC stays fast: xlm-roberta-large
      // processes 512-token windows, so one giant file as a single RPC can exceed the
      // timeout. Per-segment compression is also closer to how a real pipeline
      // compresses chunks rather than whole files.
      const SEG = 4000; // whitespace-split units per segment (~8k BPE tokens)
      const units = text.split(/(\s+)/);
      const out: string[] = [];
      for (let i = 0; i < units.length; i += SEG) {
        const seg = units.slice(i, i + SEG).join('');
        if (!seg) continue;
        const chunk: ContextChunk = {
          id: 'corpus',
          source: 'file',
          type: 'code',
          text: seg,
          timestamp: 0,
          tokensEstimate: 0,
          childrenIds: [],
          metadata: {},
        };
        const result = await provider!.compress(NEUTRAL_TASK, [chunk]);
        out.push(result.summary);
      }
      return out.join('\n');
    },
    close: () => {
      provider?.close();
      provider = null;
      ensuring = null;
    },
  };
}
