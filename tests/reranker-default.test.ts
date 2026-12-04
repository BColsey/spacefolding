import { afterEach, describe, expect, it, vi } from 'vitest';
import { SQLiteRepository } from '../src/storage/repository.js';
import { PipelineOrchestrator } from '../src/pipeline/orchestrator.js';
import { ContextScorer } from '../src/core/scorer.js';
import { ContextRouter, DEFAULT_ROUTING_CONFIG } from '../src/core/router.js';
import { ContextIngester } from '../src/core/ingester.js';
import { estimateTokens } from '../src/providers/token-estimator.js';
import { DeterministicEmbeddingProvider } from '../src/providers/deterministic-embedding.js';
import { DeterministicCompressionProvider } from '../src/providers/deterministic-compression.js';
import { SimpleDependencyAnalyzer } from '../src/providers/dependency-analyzer.js';
import { DeterministicRerankerProvider } from '../src/providers/deterministic-reranker.js';
import { getRerankerProviderName } from '../src/cli/index.js';
import type { RerankerProvider } from '../src/types/index.js';

function build(reranker?: RerankerProvider | null) {
  const storage = new SQLiteRepository(':memory:');
  const embeddingProvider = new DeterministicEmbeddingProvider();
  const pipeline = new PipelineOrchestrator(
    storage,
    new ContextScorer(DEFAULT_ROUTING_CONFIG, embeddingProvider),
    new ContextRouter(DEFAULT_ROUTING_CONFIG),
    new DeterministicCompressionProvider(),
    new SimpleDependencyAnalyzer(),
    new ContextIngester(estimateTokens),
    embeddingProvider,
    undefined,
    reranker,
  );
  return { storage, pipeline };
}

// The keyword-overlap reranker degrades ranking wherever it runs (local regime:
// structural Hits@1 0.053 -> 0.316 without it), so the default must stay off and a
// revert to "deterministic by default" has to fail here.
describe('reranker is opt-in', () => {
  it('installs no reranker when the constructor argument is omitted', () => {
    const { storage, pipeline } = build();
    try {
      const installed = (pipeline as any).retriever.reranker;
      expect(installed).toBeNull();
      expect(installed).not.toBeInstanceOf(DeterministicRerankerProvider);
    } finally {
      pipeline.close();
      storage.close();
    }
  });

  it('installs an explicitly provided reranker', () => {
    const reranker = new DeterministicRerankerProvider();
    const { storage, pipeline } = build(reranker);
    try {
      expect((pipeline as any).retriever.reranker).toBe(reranker);
    } finally {
      pipeline.close();
      storage.close();
    }
  });
});

describe('RERANKER_PROVIDER wiring', () => {
  const saved = process.env.RERANKER_PROVIDER;
  afterEach(() => {
    if (saved === undefined) delete process.env.RERANKER_PROVIDER;
    else process.env.RERANKER_PROVIDER = saved;
  });

  it.each([
    [undefined, 'none', false],
    ['', 'none', false],
    ['deterministic', 'deterministic', false],
    ['cross-encoder', 'cross-encoder', false],
    ['Deterministic', 'none', true],
    ['crossencoder', 'none', true],
  ] as Array<[string | undefined, string, boolean]>)('maps %j to %s (warns: %s)', (value, expected, warns) => {
    if (value === undefined) delete process.env.RERANKER_PROVIDER;
    else process.env.RERANKER_PROVIDER = value;
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(getRerankerProviderName()).toBe(expected);
      expect(stderr.mock.calls.length).toBe(warns ? 1 : 0);
    } finally {
      stderr.mockRestore();
    }
  });
});
