import { describe, expect, it } from 'vitest';
import { resolveIndexingConfiguration } from '../benchmarks/manifest.ts';
import { computeTokenCost, scorePaths } from '../benchmarks/ranking-metrics.ts';
import { buildRerankerClaimReport, reportExitCode } from '../benchmarks/reranker-claim-report.ts';
import { rerankTrace } from '../benchmarks/reranker-evidence.ts';

const digest = 'a'.repeat(64);
const absent = { status: 'not-applicable' as const, sha256: null };
const verified = { status: 'verified' as const, sha256: digest };

// Two chunks of the same file precede a hit. A second relevant file is
// missing, so recall@20 and the oracle ceiling differ.
function arm(mode: 'none' | 'oracle' | 'cross-encoder', learned = false) {
  const strategy = mode === 'none' ? 'structural-plain' : `structural-rerank-${mode}`;
  const cross = mode === 'cross-encoder';
  const metadata = {
    baseStrategy: 'structural', rerankerMode: mode, candidateWindow: 3,
    ...(cross && { provider: 'CrossEncoderRerankerProvider', modelId: 'fixture', maxDocChars: 2048, fallbackDetected: false }),
  };
  const candidates = ['a', 'a', 'b', 'c'].map((path, i) => ({ path, tokens: i + 1, sha256: String(i).repeat(64) }));
  const order = mode === 'none' ? [0, 1, 2, 3] : [2, 0, 1, 3];
  const ranked = order.map(i => candidates[i]);
  const { metrics, details } = scorePaths(ranked.map(c => c.path), ['b', 'missing']);
  const vectorExecution = {
    requested: true, attempts: learned ? 1 : 0, successes: learned ? 1 : 0, failures: 0,
    dimensions: learned ? [384] : [], participated: learned,
  };
  const result = {
    taskId: 't', task: 'find b', intent: 'explain', metrics,
    details: { ...details, tokenCost: computeTokenCost(ranked, new Set(details.relevantPaths)), vectorExecution,
      rerankTrace: { candidates, order } },
  };
  const indexing = resolveIndexingConfiguration({
    SPACEFOLDING_DISABLE_AST_SUBPROCESS: '1', BENCH_EMBEDDING: learned ? 'local' : 'deterministic',
  });
  const runtime = { nodeVersion: 'v22', platform: 'linux', arch: 'x64' };
  const generatedAt = '2026-12-22T12:00:00Z';
  const corpus = '/code', dataset = '/tasks.json';
  return structuredClone({
    dataset, corpus, requestedStrategies: [strategy],
    strategies: [{ strategy, metadata, results: [result] }],
    provenance: { ...runtime, gitCommit: 'test', gitBranch: 'main', generatedAt },
    manifest: {
      schemaVersion: 2, provenanceStatus: 'verified-inputs', generatedAt, runtime,
      dataset: { path: dataset, metadata: { taskCount: 1 } },
      corpus: { path: corpus, git: { available: false }, snapshot: { enabled: false, path: null },
        compression: { enabled: false, runtimeArtifacts: { complete: true, artifacts: { model: absent, python: absent } } } },
      cache: { enabled: false, dir: null, hit: null, key: digest },
      cli: { dataset, corpus, includeTests: false, workers: 1, strategy, requestedStrategies: [strategy],
        symbolRemoved: false, compressCorpus: null, corpusSnapshot: null },
      embedding: indexing.embedding,
      embeddingCompleteness: { complete: true, dimensions: 384, eligibleChunks: 4, storedVectors: 4,
        missingVectors: 0, incompatibleVectors: 0 },
      identity: {
        formatVersion: 2 as const, datasetSha256: digest, snapshotSha256: null, corpus: { sha256: digest, fileCount: 4, bytes: 20 },
        implementation: { sourceSha256: digest, runtimeSha256: digest, lockfileSha256: digest },
        indexing: { ...indexing, runtimeArtifacts: { complete: true, artifacts: {
          model: learned ? verified : absent, nodeRuntime: learned || cross ? verified : absent, reranker: cross ? verified : absent,
          structuralPython: absent, python: absent,
        } } },
        retrieval: { depth: 200, strategies: { [strategy]: { ...metadata } }, rerankerMaxWorkers: 2, grepBudget: 8000, grepRounds: 3 },
      },
    },
  });
}

function compare(candidate = arm('oracle'), baseline = arm('none')) {
  return buildRerankerClaimReport({ baseline, candidate, nBoot: 100 });
}

describe('replaying a paired rerank benchmark', () => {
  it('records positions without leaking source text or using random IDs for equality', () => {
    const chunks = ['unique1', 'unique2'].map(id => ({ id, path: 'a', tokens: 1, text: 'private' }));
    const trace = rerankTrace(chunks, [...chunks].reverse());
    expect(trace.order).toEqual([1, 0]);
    expect(trace.candidates[0]).toEqual(trace.candidates[1]);
    expect(JSON.stringify(trace)).not.toMatch(/private|unique/);
  });

  it('checks all chunks, charges duplicates, and distinguishes oracle coverage from file recall', () => {
    const report = compare();
    expect(report.evidence).toMatchObject({ mode: 'oracle', candidateWindow: 3, windowHitTasks: 1, oracleHitsAt1: 1 });
    expect(report.tokenSummary).toMatchObject({ baselineMeanTokensToFirstHit: 6, candidateMeanTokensToFirstHit: 3 });
    expect(reportExitCode(report, { requireConfirm: true })).toBe(0);
  });

  it('permits extra model artifacts only on the learned arm and preserves the common embedding runtime', () => {
    expect(compare(arm('cross-encoder')).evidence?.mode).toBe('cross-encoder');
    const candidate = arm('cross-encoder', true), baseline = arm('none', true);
    expect(compare(candidate, baseline).valid).toBe(true);
    candidate.manifest.identity.indexing.runtimeArtifacts.artifacts.nodeRuntime = { ...verified, sha256: 'b'.repeat(64) };
    expect(() => compare(candidate, baseline)).toThrow(/incompatible/);
  });

  it('requires successful vector execution in every learned query', () => {
    const candidate = arm('cross-encoder', true);
    candidate.strategies[0].results[0].details.vectorExecution.dimensions = [768];
    expect(() => compare(candidate, arm('none', true))).toThrow(/vector/);
  });

  it('does not allow a fallback or an unknown checkpoint to confirm', () => {
    const candidate = arm('cross-encoder');
    candidate.strategies[0].metadata.fallbackDetected = true;
    expect(() => compare(candidate)).toThrow(/fallback/);
    const other = arm('cross-encoder');
    other.manifest.identity.indexing.runtimeArtifacts.artifacts.reranker = absent;
    expect(() => compare(other)).toThrow(/artifact/);
  });

  type Arm = ReturnType<typeof arm>;
  const edits: Array<[string, (a: Arm) => void, RegExp]> = [
    ['a missing manifest', a => Reflect.deleteProperty(a, 'manifest'), /manifest/],
    ['an obsolete schema', a => a.manifest.schemaVersion = 1, /schemaVersion/],
    ['a changed corpus at the same path', a => a.manifest.identity.corpus.sha256 = '9'.repeat(64), /incompatible/],
    ['a changed dataset', a => a.manifest.identity.datasetSha256 = '9'.repeat(64), /incompatible/],
    ['a stale build', a => a.manifest.identity.implementation.runtimeSha256 = '9'.repeat(64), /incompatible/],
    ['an inconsistent runtime', a => a.provenance.nodeVersion = 'v27', /runtime/],
    ['a different query treatment', a => a.manifest.cli.symbolRemoved = true, /incompatible/],
    ['a missing task', a => a.manifest.dataset.metadata.taskCount++, /task count/],
    ['a different query', a => a.strategies[0].results[0].task = 'find c', /query/],
    ['a different label', a => a.strategies[0].results[0].details.relevantPaths[0] = 'd', /label/],
    ['a mismatched window', a => a.strategies[0].metadata.candidateWindow++, /metadata/],
    ['a zero window', a => {
      a.strategies[0].metadata.candidateWindow = 0;
      a.manifest.identity.retrieval.strategies['structural-rerank-oracle'].candidateWindow = 0;
    }, /window/],
    ['an absent trace', a => Reflect.deleteProperty(a.strategies[0].results[0].details, 'rerankTrace'), /trace/],
    ['a changed chunk', a => a.strategies[0].results[0].details.rerankTrace.candidates[0].sha256 = digest, /candidates/],
    ['a changed candidate order', a => a.strategies[0].results[0].details.rerankTrace.candidates.reverse(), /candidates/],
    ['a changed token estimate', a => a.strategies[0].results[0].details.rerankTrace.candidates[0].tokens++, /candidates/],
    ['a repeated position', a => a.strategies[0].results[0].details.rerankTrace.order[1] = 2, /permutation/],
    ['a moved tail', a => a.strategies[0].results[0].details.rerankTrace.order = [2, 3, 1, 0], /permutation/],
    ['an unstable oracle', a => a.strategies[0].results[0].details.rerankTrace.order = [2, 1, 0, 3], /oracle/],
    ['a changed score', a => a.strategies[0].results[0].metrics.mrr = 0.8, /metrics/],
    ['a stale path list', a => a.strategies[0].results[0].details.retrievedPaths.reverse(), /paths/],
    ['fabricated token savings', a => a.strategies[0].results[0].details.tokenCost.tokensToFirstHit = 1, /token/],
    ['an invalid cost', a => a.strategies[0].results[0].details.tokenCost.tokensToFirstHit = -1, /token/],
  ];
  it.each(edits)('rejects %s', (_name, mutate, message) => {
    const candidate = arm('oracle');
    mutate(candidate);
    expect(() => compare(candidate)).toThrow(message);
  });

  it('rejects a permuted baseline before comparing results', () => {
    const baseline = arm('none');
    baseline.strategies[0].results[0].details.rerankTrace.order = [1, 0, 2, 3];
    expect(() => compare(arm('oracle'), baseline)).toThrow(/baseline/);
  });
});
