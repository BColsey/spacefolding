/** Paired reranking can only change the order of a fixed prefix of the same chunks. */
import assert from 'node:assert/strict';
import { isDeepStrictEqual as equal } from 'node:util';
import { isRecord } from './dataset-loaders.js';
import type { BenchmarkRankedChunk } from './evaluate.js';
import { sha256 } from './input-identity.js';
import type { BenchmarkIndexingConfiguration, StrategyMetadata } from './manifest.js';
import { computeTokenCost, scorePaths, type Metrics } from './ranking-metrics.js';
import {
  compatibleVectorParticipation, nonEmptyString, validateReportEnvelope, verifiedRuntimeArtifacts,
  type ReportEnvelope,
} from './report-integrity.js';

export interface RerankTrace {
  candidates: { path: string; sha256: string; tokens: number }[];
  order: number[];
}

/** Ignore random storage IDs. Record the whole order so replay also checks the untouched tail. */
export function rerankTrace(before: BenchmarkRankedChunk[], after: BenchmarkRankedChunk[]): RerankTrace {
  const indices = new Map(before.map((chunk, i) => [chunk, i]));
  return {
    candidates: before.map(({ path, text, tokens }) => ({ path: path ?? '', sha256: sha256(text), tokens })),
    order: after.map(chunk => indices.get(chunk) ?? -1),
  };
}

export function isPermutation(order: number[], length: number): boolean {
  return order.length === length && new Set(order).size === length
    && order.every(i => Number.isSafeInteger(i) && i >= 0 && i < length);
}

// The historical summary reader also accepts bare metric and token rows.
export interface EvalResult {
  taskId: string;
  task?: string;
  intent?: string;
  metrics: Pick<Metrics, 'hitsAt1' | 'recallAt10' | 'ndcgAt10' | 'mrr'>;
  details: {
    tokenCost?: { tokensToFirstHit: number | null };
    relevantPaths?: string[];
    vectorExecution?: unknown;
    rerankTrace?: RerankTrace;
  };
}

export interface StrategySummary {
  strategy: string;
  metadata?: { rerankerMode?: string; fallbackDetected?: boolean };
  results: EvalResult[];
}

export interface EvaluationReport extends ReportEnvelope {
  requestedStrategies?: string[];
  strategies: StrategySummary[];
}

function sharedRuntime(indexing: BenchmarkIndexingConfiguration, config: StrategyMetadata, label: string) {
  const { regime, deterministic } = indexing.embedding;
  const required = deterministic ? [] : ['model', regime === 'local' ? 'nodeRuntime' : 'python'];
  if (!indexing.structural.disableAstSubprocess) required.push('structuralPython');
  if (config.rerankerMode === 'cross-encoder') {
    assert(config.provider === 'CrossEncoderRerankerProvider' && config.fallbackDetected === false
      && config.maxDocChars && config.maxDocChars > 0, 'cross-encoder requires explicit model execution');
    required.push('reranker', 'nodeRuntime');
  } else if (config.rerankerMode === 'deterministic') {
    assert(config.provider === 'DeterministicRerankerProvider', 'unexpected deterministic provider');
  }
  const runtime = indexing.runtimeArtifacts;
  const parts = ['model', 'nodeRuntime', 'structuralPython', 'python', 'reranker'];
  assert(runtime && verifiedRuntimeArtifacts(runtime, required)
    && parts.every(key => required.includes(key) || runtime.artifacts[key]?.status === 'not-applicable'),
    `${label} missing or unverified runtime artifact`);
  // The local embedding model shares the ONNX runtime with a cross-encoder.
  const shared = { ...runtime.artifacts };
  delete shared.reranker;
  if (regime !== 'local') delete shared.nodeRuntime;
  return shared;
}

function checkArm(report: EvaluationReport, arm: StrategySummary, label: 'baseline' | 'candidate') {
  const problems = validateReportEnvelope(report, label);
  assert(!problems.length, problems.join(', '));
  const { manifest, provenance } = report;
  assert(manifest?.identity && manifest.cli && provenance, `${label} missing manifest or provenance`);
  const { identity, cli, embeddingCompleteness, runtime, dataset, corpus, cache } = manifest;
  const { indexing, retrieval } = identity;
  const { strategy, results } = arm;
  const config = retrieval.strategies[strategy];
  const mode = config?.rerankerMode;
  assert(label === 'baseline' ? strategy === 'structural-plain' && mode === 'none'
    : ['oracle', 'deterministic', 'cross-encoder'].includes(mode) && strategy === `structural-rerank-${mode}`,
    `${label} requires a matching structural reranking strategy`);
  assert(config.baseStrategy === 'structural' && !config.productionReranker
    && equal(report.requestedStrategies, [strategy]) && equal(Object.keys(retrieval.strategies), [strategy])
    && equal(cli.requestedStrategies, [strategy]) && cli.strategy === strategy && report.strategies.length === 1,
    `${label} strategy selection is inconsistent`);
  assert(!arm.metadata?.fallbackDetected && !config.fallbackDetected, `${label} ran with fallback`);
  assert(equal(arm.metadata, config), `${label} observed strategy metadata differs from the manifest`);
  const candidateWindow = config.candidateWindow;
  assert(candidateWindow && Number.isSafeInteger(candidateWindow) && candidateWindow > 0 && candidateWindow <= retrieval.depth,
    `${label} invalid reranker window`);

  const { nodeVersion, platform, arch, gitCommit, gitBranch } = provenance;
  assert(equal(runtime, { nodeVersion, platform, arch }) && manifest.generatedAt === provenance.generatedAt,
    `${label} inconsistent run time or runtime`);
  assert(isRecord(dataset?.metadata) && dataset.metadata.taskCount === results.length, `${label} task count differs from dataset`);
  assert(cli.dataset === report.dataset && cli.corpus === report.corpus && typeof cli.symbolRemoved === 'boolean'
    && typeof cli.includeTests === 'boolean' && Number.isSafeInteger(cli.workers) && Number(cli.workers) > 0
    && isRecord(corpus?.snapshot) && cli.corpusSnapshot === corpus.snapshot.path
    && cli.compressCorpus === null && corpus?.compression?.enabled === false, `${label} requires uncompressed inputs and explicit query settings`);

  const { regime, provider, requestedProvider, deterministic, modelId, source } = indexing.embedding;
  assert(source === 'benchmark' && provider === regime && requestedProvider === regime
    && deterministic === (regime === 'deterministic') && deterministic === (modelId === 'deterministic-hash')
    && embeddingCompleteness?.complete === true, `${label} incomplete or inconsistent embeddings`);

  // A model-specific cache key and the cache hit flag can differ between arms.
  const sharedArtifacts = sharedRuntime(indexing, config, label);
  const sharedCli = { ...cli };
  delete sharedCli.strategy;
  delete sharedCli.requestedStrategies;
  const shared = {
    gitCommit, gitBranch, runtime, dataset, corpus, cli: sharedCli, embeddingCompleteness, candidateWindow,
    cache: { enabled: cache?.enabled, dir: cache?.dir },
    identity: { ...identity, indexing: { ...indexing, runtimeArtifacts: sharedArtifacts }, retrieval: { ...retrieval, strategies: undefined } },
  };
  return { shared, mode, config, deterministic, dimensions: embeddingCompleteness.dimensions, depth: retrieval.depth, candidateWindow };
}

function replay(row: EvalResult, arm: ReturnType<typeof checkArm>, relevant: Set<string>) {
  const { taskId, details } = row;
  const { rerankTrace: trace, vectorExecution, tokenCost, ...observedPaths } = details;
  assert(arm.deterministic
    ? equal(vectorExecution, { requested: true, attempts: 0, successes: 0, failures: 0, dimensions: [], participated: false })
    : compatibleVectorParticipation(vectorExecution, arm.dimensions), `${taskId} invalid vector execution`);
  assert(trace && Array.isArray(trace.candidates) && Array.isArray(trace.order), `${taskId} missing rerank trace`);
  const { candidates, order } = trace;
  assert(candidates.length <= arm.depth && candidates.every(c => c && nonEmptyString(c.path)
    && Number.isSafeInteger(c.tokens) && c.tokens > 0 && typeof c.sha256 === 'string' && /^[a-f0-9]{64}$/.test(c.sha256)),
    `${taskId} invalid candidates`);
  assert(isPermutation(order, candidates.length) && order.every((i, pos) => pos < arm.candidateWindow || i === pos),
    `${taskId} invalid window permutation`);
  if (arm.mode === 'none') assert(order.every((i, pos) => i === pos), `${taskId} baseline changed order`);
  if (arm.mode === 'oracle') {
    const expected = candidates.slice(0, arm.candidateWindow).map((_, i) => i);
    expected.sort((a, b) => Number(relevant.has(candidates[b].path)) - Number(relevant.has(candidates[a].path)));
    assert(equal(expected, order.slice(0, arm.candidateWindow)), `${taskId} incorrect oracle order`);
  }
  const ranked = order.map(i => candidates[i]);
  const { metrics, details: paths } = scorePaths(ranked.map(c => c.path), [...relevant], relevant);
  assert(equal(metrics, row.metrics), `${taskId} metrics disagree with replay`);
  assert(equal(paths, observedPaths), `${taskId} paths disagree with replay`);
  const cost = computeTokenCost(ranked, relevant);
  assert(Number.isSafeInteger(cost.totalTokens) && equal(cost, tokenCost), `${taskId} token cost disagrees with replay`);
}

export function checkRerankerEvidence(
  baselineReport: EvaluationReport, candidateReport: EvaluationReport,
  baseline: StrategySummary, candidate: StrategySummary,
  pairs: { baseline: EvalResult; candidate: EvalResult }[],
) {
  if (baselineReport.manifest === undefined && candidateReport.manifest === undefined) return null;
  const a = checkArm(baselineReport, baseline, 'baseline');
  const b = checkArm(candidateReport, candidate, 'candidate');
  assert(equal(a.shared, b.shared), 'incompatible baseline and candidate inputs or settings');
  let windowHitTasks = 0;
  for (const { baseline: left, candidate: right } of pairs) {
    const { taskId, task, intent, details: { relevantPaths, rerankTrace } } = left;
    assert(nonEmptyString(task) && nonEmptyString(intent) && task === right.task && intent === right.intent, `${taskId} query mismatch`);
    assert(Array.isArray(relevantPaths) && relevantPaths.length && relevantPaths.every(nonEmptyString)
      && new Set(relevantPaths).size === relevantPaths.length && equal(relevantPaths, right.details.relevantPaths),
      `${taskId} missing or inconsistent labels`);
    assert(rerankTrace && right.details.rerankTrace, `${taskId} missing rerank trace`);
    assert(equal(rerankTrace.candidates, right.details.rerankTrace.candidates), `${taskId} different ordered candidates`);
    const relevant = new Set(relevantPaths);
    replay(left, a, relevant);
    replay(right, b, relevant);
    if (rerankTrace.candidates.slice(0, a.candidateWindow).some(c => relevant.has(c.path))) windowHitTasks++;
  }
  return {
    mode: b.mode, modelId: b.config.modelId ?? null, candidateWindow: a.candidateWindow,
    windowHitTasks, oracleHitsAt1: windowHitTasks / pairs.length,
  };
}
