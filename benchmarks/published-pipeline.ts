/** Run a historical retrieval probe with the providers used for its original comparison. */
import { ContextIngester } from '../src/core/ingester.js';
import { ContextRouter, DEFAULT_ROUTING_CONFIG } from '../src/core/router.js';
import { ContextScorer } from '../src/core/scorer.js';
import { PipelineOrchestrator } from '../src/pipeline/orchestrator.js';
import { SimpleDependencyAnalyzer } from '../src/providers/dependency-analyzer.js';
import { DeterministicCompressionProvider } from '../src/providers/deterministic-compression.js';
import { DeterministicEmbeddingProvider } from '../src/providers/deterministic-embedding.js';
import { estimateTokens } from '../src/providers/token-estimator.js';
import { SQLiteRepository } from '../src/storage/repository.js';
import { publishedReranker } from './published-config.js';
import { createBenchmarkSqliteArtifact } from './temp-artifacts.js';

export async function runPublishedExperiment(
  label: string,
  run: (pipeline: PipelineOrchestrator, storage: SQLiteRepository) => Promise<void>,
): Promise<void> {
  const db = createBenchmarkSqliteArtifact(label);
  try {
    const storage = new SQLiteRepository(db.path);
    let pipeline: PipelineOrchestrator | undefined;
    try {
      const embedding = new DeterministicEmbeddingProvider();
      pipeline = new PipelineOrchestrator(
        storage, new ContextScorer(DEFAULT_ROUTING_CONFIG, embedding),
        new ContextRouter(DEFAULT_ROUTING_CONFIG), new DeterministicCompressionProvider(),
        new SimpleDependencyAnalyzer(), new ContextIngester(estimateTokens),
        embedding, undefined, publishedReranker(),
      );
      await run(pipeline, storage);
    } finally {
      if (pipeline) pipeline.close();
      else storage.close();
    }
  } finally {
    db.cleanup();
  }
}
