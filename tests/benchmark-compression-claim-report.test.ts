import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { resolveIndexingConfiguration } from '../benchmarks/manifest.js';
import {
  aggregateExitCode,
  buildCompressionAggregateReport,
  buildCompressionCellReport,
  buildCompressionDecisionReport,
  classifyCompressionCI,
  decisionExitCode,
  parseCompressionDecisionSpec,
  cellExitCode,
  evaluateKillCondition,
  parseCompressionAggregateSpec,
  type MetricCI,
} from '../benchmarks/compression-claim-report.js';

interface CompressionManifest {
  enabled?: boolean;
  rate?: number | null;
  provider?: string | null;
  modelId?: string | null;
  useLlmLingua2?: boolean | null;
}

interface EvalReport {
  dataset: string;
  corpus: string;
  strategies: Array<{ strategy: string; metadata?: unknown; results: Array<{ taskId: string; metrics: Record<string, number>; details?: {vectorExecution?: any} }> }>;
  provenance: Record<string, unknown>;
  manifest?: Record<string, unknown>;
}

/** Build a synthetic structural-arm report with the given per-task recall values. */
function report(
  recalls: number[],
  compressionRate: number | null = null,
  options: {
    taskIds?: string[];
    compression?: CompressionManifest;
    omitManifest?: boolean;
    dataset?: string;
    corpus?: string;
    symbolRemoved?: boolean;
  } = {},
): EvalReport {
  const datasetPath = options.dataset ?? 'benchmarks/fixture-dataset.json';
  const corpusPath = options.corpus ?? '/tmp/fixture-corpus';
  const compression = options.compression ?? (compressionRate === null
    ? {
      enabled: false,
      rate: null,
      provider: null,
      modelId: null,
      useLlmLingua2: null,
    }
    : {
      enabled: true,
      rate: compressionRate,
      provider: 'llmlingua',
      modelId: 'microsoft/llmlingua-2-xlm-roberta-large-meetingbank',
      useLlmLingua2: true,
    });
  return {
    dataset: datasetPath,
    corpus: corpusPath,
    strategies: [
      {
        strategy: 'structural',
        results: recalls.map((r, i) => ({
          taskId: options.taskIds?.[i] ?? `T${i}`,
          metrics: { recallAt10: r, ndcgAt10: r, mrr: r, hitsAt1: r },
        })),
      },
    ],
    provenance: {
      gitCommit: 'a'.repeat(40),
      gitBranch: 'fixture',
      nodeVersion: 'v22.17.0',
      platform: process.platform,
      arch: process.arch,
      generatedAt: '2026-07-11T00:00:00.000Z',
    },
    ...(!options.omitManifest
      ? {
        manifest: {
          schemaVersion: 1,
          generatedAt: '2026-07-11T00:00:00.000Z',
          runtime: { nodeVersion: 'v22.17.0', platform: process.platform, arch: process.arch },
          cli: {
            dataset: datasetPath,
            corpus: corpusPath,
            strategy: 'structural',
            requestedStrategies: ['structural'],
            symbolRemoved: options.symbolRemoved ?? false,
            compressCorpus: compressionRate === null ? null : {
              rate: compressionRate,
              provider: compression.provider,
            },
          },
          dataset: { path: datasetPath, metadata: { taskCount: recalls.length } },
          corpus: {
            path: corpusPath,
            git: { available: true, root: corpusPath, commit: 'b'.repeat(40), branch: 'fixture', dirty: false },
            snapshot: { enabled: false, path: null },
            compression,
          },
          embedding: {
            source: 'benchmark',
            providerEnv: 'BENCH_EMBEDDING',
            requestedProvider: 'deterministic',
            regime: 'deterministic',
            provider: 'deterministic',
            modelId: 'deterministic-hash',
            device: null,
            deterministic: true,
          },
          cache: { enabled: false, dir: null, key: null, hit: null },
        },
      }
      : {}),
  };
}

const N = 20;
const baseline = report(Array(N).fill(0.8));

describe('compression-claim-report kill criterion (Paper #2)', () => {
  it('retains a complete frozen 15-cell claim-level aggregate specification', () => {
    const spec = JSON.parse(readFileSync(
      'benchmarks/compression-losslessness-aggregate.json',
      'utf-8',
    )) as unknown;

    const parsed = parseCompressionAggregateSpec(spec);
    expect(parsed.cells).toHaveLength(15);
    expect(parsed.cells.map((cell) => cell.id)).toEqual(
      [...parsed.cells.map((cell) => cell.id)]
        .sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right))),
    );
    const missing = structuredClone(spec) as { cells: unknown[] };
    missing.cells.pop();
    expect(() => parseCompressionAggregateSpec(missing)).toThrow(/complete 15-cell frozen grid/);

    const resigned = structuredClone(spec) as { expectedOutcome: string };
    resigned.expectedOutcome = 'confirm';
    expect(() => parseCompressionAggregateSpec(resigned)).toThrow(/preserve the frozen debunk result/);

    const forgedWitnesses = structuredClone(spec) as { expectedKilledCells: string[] };
    forgedWitnesses.expectedKilledCells = ['django-real-2x'];
    expect(() => parseCompressionAggregateSpec(forgedWitnesses)).toThrow(/four frozen kill witnesses/);
  });

  it('recomputes every frozen cell before applying the claim-level any-cell kill rule', () => {
    const spec = JSON.parse(readFileSync(
      'benchmarks/compression-losslessness-aggregate.json',
      'utf-8',
    )) as { cells: Array<{
      id: string;
      repository: string;
      rate: number;
      baselinePath: string;
      candidatePath: string;
    }> };
    const reports = new Map<string, EvalReport>();
    const killed = new Set([
      'rust-real-10x',
      'rust-real-2x',
      'rust-real-5x',
      'typescript-real-10x',
    ]);
    for (const cell of spec.cells) {
      const corpus = `/tmp/${cell.repository}`;
      const symbolRemoved = cell.id.includes('-ablation-');
      reports.set(cell.baselinePath, report(Array(N).fill(0.8), null, { corpus, symbolRemoved }));
      const recalls = killed.has(cell.id) ? Array(N).fill(0.7) : Array(N).fill(0.8);
      reports.set(cell.candidatePath, report(recalls, cell.rate, { corpus, symbolRemoved }));
    }

    const aggregate = buildCompressionAggregateReport(
      spec,
      (path) => {
        const loaded = reports.get(path);
        if (!loaded) throw new Error(`missing fixture report: ${path}`);
        return loaded;
      },
      { historicalReplay: true },
    );

    expect(aggregate.cellCount).toBe(15);
    expect(aggregate.provenanceStatus).toBe('historical-unverified');
    expect([...aggregate.killedCells].sort()).toEqual([...killed].sort());
    expect(aggregate.invalidCells).toEqual([]);
    expect(aggregate.verdict).toBe('debunk');
    expect(aggregate.expectationMatched).toBe(true);
    expect(aggregateExitCode(aggregate)).toBe(0);

    const rust5x = spec.cells.find((cell) => cell.id === 'rust-real-5x')!;
    reports.set(
      rust5x.candidatePath,
      report(Array(N).fill(0.8), rust5x.rate, { corpus: '/tmp/rust', symbolRemoved: false }),
    );
    const nonReproducing = buildCompressionAggregateReport(spec, (path) => reports.get(path)!, { historicalReplay: true });
    expect(nonReproducing.verdict).toBe('debunk');
    expect(nonReproducing.expectationMatched).toBe(false);
    expect(aggregateExitCode(nonReproducing)).toBe(2);
  });

  it('condition 3: at 2x real, a mean Recall@10 drop < -0.05 kills', () => {
    const candidate = report(Array(N).fill(0.74), 0.5); // mean drop -0.06
    const r = buildCompressionCellReport({ historicalReplay: true, baseline, candidate, rate: 0.5, regime: 'real' });
    expect(r.killCondition.condition).toBe(3);
    expect(r.killCondition.fired).toBe(true);
    expect(r.verdict).toBe('killed');
    expect(r.compressionConfirmed).toBe(true);
  });

  it('condition 1: at 5x real, a paired CI that excludes zero (adverse) kills', () => {
    const candidate = report(Array(N).fill(0.7), 0.2); // every task drops 0.10 → CI excludes zero
    const r = buildCompressionCellReport({ historicalReplay: true, baseline, candidate, rate: 0.2, regime: 'real' });
    expect(r.killCondition.condition).toBe(1);
    expect(r.recallAt10.excludesZero).toBe(true);
    expect(r.killCondition.fired).toBe(true);
    expect(r.verdict).toBe('killed');
  });

  it('condition 1 NOT fired: at 5x real, a CI that spans zero survives', () => {
    const upDown = Array.from({ length: N }, (_, i) => (i % 2 === 0 ? 0.85 : 0.75)); // diffs +0.05 / -0.05
    const candidate = report(upDown, 0.2);
    const r = buildCompressionCellReport({ historicalReplay: true, baseline, candidate, rate: 0.2, regime: 'real' });
    expect(r.killCondition.condition).toBe(1);
    expect(r.killCondition.fired).toBe(false);
    expect(r.verdict).toBe('survives');
  });

  it('condition 2: on ablation, a mean Recall@10 drop <= -0.10 kills', () => {
    const ablatedBaseline = report(Array(N).fill(0.8), null, { symbolRemoved: true });
    const candidate = report(Array(N).fill(0.7), 0.2, { symbolRemoved: true }); // mean drop -0.10
    const r = buildCompressionCellReport({ historicalReplay: true, baseline: ablatedBaseline, candidate, rate: 0.2, regime: 'ablation' });
    expect(r.killCondition.condition).toBe(2);
    expect(r.killCondition.fired).toBe(true);
    expect(r.verdict).toBe('killed');
  });

  it('condition 2 NOT fired: ablation drop just above -0.10 survives', () => {
    const ablatedBaseline = report(Array(N).fill(0.8), null, { symbolRemoved: true });
    const candidate = report(Array(N).fill(0.71), 0.2, { symbolRemoved: true }); // mean drop -0.09
    const r = buildCompressionCellReport({ historicalReplay: true, baseline: ablatedBaseline, candidate, rate: 0.2, regime: 'ablation' });
    expect(r.killCondition.fired).toBe(false);
    expect(r.verdict).toBe('survives');
  });

  it('candidate with no compression manifest is invalid and exits nonzero (not arm B)', () => {
    const candidate = report(Array(N).fill(0.8), 0.5, { omitManifest: true });
    const r = buildCompressionCellReport({ historicalReplay: true, baseline, candidate, rate: 0.5, regime: 'real' });
    expect(r.compressionConfirmed).toBe(false);
    expect(r.valid).toBe(false);
    expect(r.verdict).toBe('invalid');
    expect(cellExitCode(r)).toBe(2);
    expect(r.warnings.join(' ')).toMatch(/candidate manifest/);
  });

  it('candidate with incomplete llmlingua provenance is invalid and exits nonzero', () => {
    const candidate = report(Array(N).fill(0.8), 0.5, {
      compression: {
        enabled: true,
        rate: 0.5,
        provider: 'llmlingua',
      },
    });
    const r = buildCompressionCellReport({ historicalReplay: true, baseline, candidate, rate: 0.5, regime: 'real' });

    expect(r.valid).toBe(false);
    expect(r.verdict).toBe('invalid');
    expect(cellExitCode(r)).toBe(2);
    expect(r.invalidReasons.join(' ')).toMatch(/modelId/);
    expect(r.invalidReasons.join(' ')).toMatch(/useLlmLingua2/);
  });

  it('never accepts deterministic compression as Paper #2 realism evidence', () => {
    const candidate = report(Array(N).fill(0.8), 0.5, {
      compression: {
        enabled: true,
        rate: 0.5,
        provider: 'deterministic',
        modelId: null,
        useLlmLingua2: null,
      },
    });
    const r = buildCompressionCellReport({ historicalReplay: true, baseline, candidate, rate: 0.5, regime: 'real' });

    expect(r.compressionConfirmed).toBe(false);
    expect(r.valid).toBe(false);
    expect(r.verdict).toBe('invalid');
    expect(r.invalidReasons.join(' ')).toMatch(/LLMLingua-2 realism/i);
  });

  it('binds real versus ablation labels to manifest cli.symbolRemoved provenance', () => {
    const realCandidate = report(Array(N).fill(0.8), 0.2);
    const mislabeledAblation = buildCompressionCellReport({ historicalReplay: true,
      baseline,
      candidate: realCandidate,
      rate: 0.2,
      regime: 'ablation',
    });
    expect(mislabeledAblation.verdict).toBe('invalid');
    expect(mislabeledAblation.invalidReasons.join(' ')).toMatch(/symbolRemoved must be true for ablation/);

    const ablatedBaseline = report(Array(N).fill(0.8), null, { symbolRemoved: true });
    const ablatedCandidate = report(Array(N).fill(0.8), 0.2, { symbolRemoved: true });
    const mislabeledReal = buildCompressionCellReport({ historicalReplay: true,
      baseline: ablatedBaseline,
      candidate: ablatedCandidate,
      rate: 0.2,
      regime: 'real',
    });
    expect(mislabeledReal.verdict).toBe('invalid');
    expect(mislabeledReal.invalidReasons.join(' ')).toMatch(/symbolRemoved must be false for real/);
  });

  it('requires the frozen LLMLingua-2 model and v2 execution path', () => {
    for (const compression of [
      {
        enabled: true,
        rate: 0.5,
        provider: 'llmlingua',
        modelId: 'gpt2',
        useLlmLingua2: true,
      },
      {
        enabled: true,
        rate: 0.5,
        provider: 'llmlingua',
        modelId: 'microsoft/llmlingua-2-xlm-roberta-large-meetingbank',
        useLlmLingua2: false,
      },
    ]) {
      const candidate = report(Array(N).fill(0.8), 0.5, { compression });
      const r = buildCompressionCellReport({ historicalReplay: true, baseline, candidate, rate: 0.5, regime: 'real' });

      expect(r.compressionConfirmed).toBe(false);
      expect(r.valid).toBe(false);
      expect(r.invalidReasons.join(' ')).toMatch(/LLMLingua-2 realism/i);
    }
  });

  it('rejects duplicate compression task ids before pairing', () => {
    const duplicateBaseline = report(Array(N).fill(0.8), null, {
      taskIds: ['T0', 'T0', ...Array.from({ length: N - 2 }, (_, i) => `T${i + 2}`)],
    });
    const candidate = report(Array(N).fill(0.8), 0.5);

    expect(() => buildCompressionCellReport({ historicalReplay: true,
      baseline: duplicateBaseline,
      candidate,
      rate: 0.5,
      regime: 'real',
    })).toThrow(/duplicate taskId\(s\): T0/);
  });

  it('rejects non-identical compression task-id sets before pairing', () => {
    const candidate = report(Array(N).fill(0.8), 0.5, {
      taskIds: [...Array.from({ length: N - 1 }, (_, i) => `T${i}`), 'extra-task'],
    });

    expect(() => buildCompressionCellReport({ historicalReplay: true,
      baseline,
      candidate,
      rate: 0.5,
      regime: 'real',
    })).toThrow(/task-id sets must be identical/);
  });

  it('invalidates compressed baselines and incompatible cross-arm provenance', () => {
    const compressedBaseline = report(Array(N).fill(0.8), 0.5);
    const validCandidate = report(Array(N).fill(0.8), 0.5);
    const compressed = buildCompressionCellReport({ historicalReplay: true,
      baseline: compressedBaseline,
      candidate: validCandidate,
      rate: 0.5,
      regime: 'real',
    });
    expect(compressed.verdict).toBe('invalid');
    expect(compressed.invalidReasons.join(' ')).toMatch(/baseline.*uncompressed/i);

    const mismatchedCandidate = report(Array(N).fill(0.8), 0.5, {
      dataset: 'benchmarks/other-dataset.json',
    });
    const mismatched = buildCompressionCellReport({ historicalReplay: true,
      baseline,
      candidate: mismatchedCandidate,
      rate: 0.5,
      regime: 'real',
    });
    expect(mismatched.verdict).toBe('invalid');
    expect(mismatched.invalidReasons.join(' ')).toMatch(/dataset/i);
    expect(cellExitCode(mismatched)).toBe(2);

    const forgedCliCandidate = report(Array(N).fill(0.8), 0.5);
    const forgedManifest = forgedCliCandidate.manifest as {
      cli: { compressCorpus: { rate: number; provider: string } };
    };
    forgedManifest.cli.compressCorpus.rate = 0.2;
    const forgedCli = buildCompressionCellReport({ historicalReplay: true,
      baseline,
      candidate: forgedCliCandidate,
      rate: 0.5,
      regime: 'real',
    });
    expect(forgedCli.verdict).toBe('invalid');
    expect(forgedCli.invalidReasons.join(' ')).toMatch(/CLI compression config/);
  });

  it('rejects missing, non-finite, or out-of-range paired metrics', () => {
    const candidate = report(Array(N).fill(0.8), 0.5);
    delete candidate.strategies[0].results[0].metrics.recallAt10;
    expect(() => buildCompressionCellReport({ historicalReplay: true,
      baseline,
      candidate,
      rate: 0.5,
      regime: 'real',
    })).toThrow(/recallAt10.*finite number in \[0,1\]/);

    for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, -0.01, 1.01]) {
      const malformed = report(Array(N).fill(0.8), 0.5);
      malformed.strategies[0].results[0].metrics.hitsAt1 = invalid;
      expect(() => buildCompressionCellReport({ historicalReplay: true,
        baseline,
        candidate: malformed,
        rate: 0.5,
        regime: 'real',
      })).toThrow(/hitsAt1.*finite number in \[0,1\]/);
    }
  });

  it('requires exactly one explicit structural arm and a bounded positive bootstrap count', () => {
    const renamed = report(Array(N).fill(0.8), 0.5);
    renamed.strategies[0].strategy = 'grep';
    expect(() => buildCompressionCellReport({ historicalReplay: true,
      baseline,
      candidate: renamed,
      rate: 0.5,
      regime: 'real',
    })).toThrow(/exactly one 'structural' strategy/);

    for (const nBoot of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 100_001]) {
      expect(() => buildCompressionCellReport({ historicalReplay: true,
        baseline,
        candidate: report(Array(N).fill(0.8), 0.5),
        rate: 0.5,
        regime: 'real',
        nBoot,
      })).toThrow(/nBoot must be an integer in \[1,100000\]/);
    }
  });

  it('evaluateKillCondition routes by rate x regime', () => {
    const ci = (mean: number, low: number, high: number): MetricCI => ({ mean, low, high, excludesZero: low > 0 || high < 0 });
    expect(evaluateKillCondition(0.1, 'real', ci(-0.2, -0.25, -0.15)).condition).toBe(1);
    expect(evaluateKillCondition(0.5, 'real', ci(-0.06, -0.1, -0.02)).condition).toBe(3);
    expect(evaluateKillCondition(0.2, 'ablation', ci(-0.1, -0.15, -0.05)).condition).toBe(2);
    // 10x uses the rate<=0.11 label branch
    expect(evaluateKillCondition(0.1, 'real', ci(-0.2, -0.25, -0.15)).fired).toBe(true);
  });
});


function v2Report(compressionRate: number | null = null) {
  const fixture = report(Array(N).fill(0.8), compressionRate);
  const indexing = resolveIndexingConfiguration({});
  fixture.manifest = {
    ...fixture.manifest,
    schemaVersion: 2,
    provenanceStatus: 'verified-inputs',
    embedding: indexing.embedding,
    identity: {
      formatVersion: 2,
      datasetSha256: 'a'.repeat(64), snapshotSha256: null,
      corpus: { sha256: 'b'.repeat(64), fileCount: 2, bytes: 200 },
      implementation: { sourceSha256: 'c'.repeat(64), runtimeSha256: 'd'.repeat(64), lockfileSha256: 'e'.repeat(64) },
      indexing,
      retrieval: { depth: 200, strategies: { structural: { baseStrategy: 'structural', rerankerMode: 'production-default' } }, rerankerMaxWorkers: 2, grepBudget: 10000, grepRounds: 3 },
    },
    embeddingCompleteness: { dimensions: 2, eligibleChunks: 2, storedVectors: 2, missingVectors: 0, incompatibleVectors: 0, complete: true },
  };
  return fixture;
}

describe('compression cross-arm v2 input identity', () => {
  const cell = (baseline = v2Report(), candidate = v2Report(0.2), historicalReplay = false) =>
    buildCompressionCellReport({ baseline, candidate, rate: 0.2, regime: 'real', historicalReplay, nBoot: 20 });

  it('accepts identical v2 inputs, independently of cache key/hit and compressed chunk counts', () => {
    const candidate = v2Report(0.2);
    candidate.manifest!.cache = { enabled: false, dir: null, key: 'different-cache-key', hit: false };
    candidate.manifest!.embeddingCompleteness = { dimensions: 2, eligibleChunks: 1, storedVectors: 1, missingVectors: 0, incompatibleVectors: 0, complete: true };
    expect(cell(v2Report(), candidate)).toMatchObject({ valid: true, provenanceStatus: 'verified-inputs' });
  });

  it('rejects v1 by default, but preserves explicit historical/unverified kill replay', () => {
    const baseline = report(Array(N).fill(0.8));
    const candidate = report(Array(N).fill(0.6), 0.2);
    expect(cell(baseline, candidate)).toMatchObject({ valid: false, verdict: 'invalid', provenanceStatus: 'invalid' });
    const replay = cell(baseline, candidate, true);
    expect(replay).toMatchObject({ valid: true, verdict: 'killed', provenanceStatus: 'historical-unverified' });
    expect(replay.warnings.join(' ')).toMatch(/not new empirical evidence/);
    expect(cell(v2Report(), candidate, true).valid).toBe(false);
  });

  it('CLI requires the explicit historical replay flag and labels its diagnostics', () => {
    const root = mkdtempSync(join(tmpdir(), 'sf-historical-cli-'));
    try {
      const baselinePath = join(root, 'baseline.json');
      const candidatePath = join(root, 'candidate.json');
      writeFileSync(baselinePath, JSON.stringify(report(Array(N).fill(0.8))));
      writeFileSync(candidatePath, JSON.stringify(report(Array(N).fill(0.6), 0.2)));
      const args = ['--import', 'tsx', 'benchmarks/compression-claim-report.ts', '--baseline', baselinePath,
        '--candidate', candidatePath, '--rate', '0.2', '--regime', 'real', '--json'];
      const strict = spawnSync(process.execPath, args, { encoding: 'utf-8' });
      expect(strict.status).toBe(2);
      expect(JSON.parse(strict.stdout)).toMatchObject({ verdict: 'invalid', provenanceStatus: 'invalid' });
      const replay = spawnSync(process.execPath, [...args, '--historical-replay'], { encoding: 'utf-8' });
      expect(replay.status).toBe(1);
      expect(JSON.parse(replay.stdout)).toMatchObject({ verdict: 'killed', provenanceStatus: 'historical-unverified' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('rejects missing or malformed v2 identities, including missing seed and vector coverage', () => {
    for (const mutate of [
      (m: any) => { delete m.identity; },
      (m: any) => { delete m.identity.datasetSha256; },
      (m: any) => { delete m.identity.indexing.embedding.seed; },
      (m: any) => { m.identity.retrieval.strategies.structural = {}; },
      (m: any) => { delete m.embeddingCompleteness; },
      (m: any) => { m.embeddingCompleteness.missingVectors = 1; },
    ]) {
      const candidate = v2Report(0.2);
      mutate(candidate.manifest);
      const r = cell(v2Report(), candidate);
      expect(r.valid).toBe(false);
      expect(r.invalidReasons.join(' ')).toMatch(/v2/);
    }
  });

  it.each([
    ['dataset', (m: any) => { m.identity.datasetSha256 = 'f'.repeat(64); }],
    ['corpus bytes at same paths', (m: any) => { m.identity.corpus.sha256 = 'f'.repeat(64); }],
    ['depth', (m: any) => { m.identity.retrieval.depth = 500; }],
    ['seed', (m: any) => { m.identity.indexing.embedding.seed = '123'; m.embedding.seed = '123'; }],
    ['chunking', (m: any) => { m.identity.indexing.chunking.maxTokens = 500; }],
    ['reranker', (m: any) => { m.identity.retrieval.strategies.structural.rerankerMode = 'none'; }],
    ['source implementation', (m: any) => { m.identity.implementation.sourceSha256 = 'f'.repeat(64); }],
    ['compiled runtime', (m: any) => { m.identity.implementation.runtimeSha256 = 'f'.repeat(64); }],
    ['lockfile', (m: any) => { m.identity.implementation.lockfileSha256 = 'f'.repeat(64); }],
  ])('rejects changed %s with unchanged paths', (_name, mutate) => {
    const candidate = v2Report(0.2);
    mutate(candidate.manifest);
    expect(cell(v2Report(), candidate).invalidReasons.join(' ')).toMatch(/incompatible/);
  });

  it('rejects a same-path changed snapshot, and does not accept a snapshot missing its digest', () => {
    const baseline = v2Report();
    const candidate = v2Report(0.2);
    for (const r of [baseline, candidate]) {
      const m = r.manifest as any;
      m.corpus.snapshot = { enabled: true, path: '/tmp/snapshot.json' };
      m.identity.snapshotSha256 = 'a'.repeat(64);
    }
    expect(cell(baseline, candidate).valid).toBe(true);
    (candidate.manifest as any).identity.snapshotSha256 = 'b'.repeat(64);
    expect(cell(baseline, candidate).invalidReasons.join(' ')).toMatch(/incompatible/);
    delete (candidate.manifest as any).identity.snapshotSha256;
    expect(cell(baseline, candidate).invalidReasons.join(' ')).toMatch(/snapshotSha256/);
  });

  it('retains actual absent/partial embedding coverage instead of inferring it from requested GPU', () => {
    const baseline = v2Report();
    const candidate = v2Report(0.2);
    for (const r of [baseline, candidate]) {
      const m = r.manifest as any;
      m.embedding = resolveIndexingConfiguration({ BENCH_EMBEDDING: 'gpu', GPU_EMBEDDING_SEED: '42' }).embedding;
      m.identity.indexing.embedding = m.embedding;
      m.embeddingCompleteness = { dimensions: 2, eligibleChunks: 2, storedVectors: 0, missingVectors: 2, incompatibleVectors: 0, complete: false };
    }
    // Input provenance is comparable; coverage remains false for downstream realism eligibility.
    expect(cell(baseline, candidate).valid).toBe(true);
    expect((candidate.manifest as any).embeddingCompleteness.complete).toBe(false);
  });
});

// Synthetic plumbing only: these observations/identities are not empirical evidence
// and this caller-supplied spec is not an actual preregistration.
function decisionFixture() {
  const baseline = v2Report();
  const candidate = v2Report(0.2);
  for (const arm of [baseline, candidate]) {
    const m = arm.manifest as any;
    const embedding = resolveIndexingConfiguration({ BENCH_EMBEDDING: 'gpu', GPU_EMBEDDING_SEED: '42' }).embedding;
    m.embedding = embedding;
    m.identity.indexing.embedding = embedding;
    m.identity.retrieval.strategies.fts = { baseStrategy: 'fts', rerankerMode: 'not-applicable' };
    const verified = { status:'verified', sha256:'a'.repeat(64) };
    m.identity.indexing.runtimeArtifacts = { complete:true, artifacts:{ model:verified, python:verified, nodeRuntime:verified, structuralPython:verified, reranker:verified } };
    m.corpus.compression.runtimeArtifacts = { complete:true, artifacts:{model:verified, python:verified} };
    arm.strategies.push({ strategy: 'fts', results: arm.strategies[0].results.map((r) => ({
      taskId: r.taskId, metrics: { recallAt10: 0.1, ndcgAt10: 0.1, mrr: 0.1, hitsAt1: 0.1 },
    })) });
  }
  for (const arm of [baseline, candidate]) {
    const m = arm.manifest as any;
    for (const summary of arm.strategies) {
      summary.metadata = structuredClone(m.identity.retrieval.strategies[summary.strategy]);
      if (summary.strategy === 'structural') for (const result of summary.results) result.details = {
        vectorExecution: { requested:true, attempts:1, successes:1, failures:0, dimensions:[2], participated:true },
      };
    }
  }
  const spec = {
    schemaVersion: 2, kind: 'compression-non-inferiority',
    baselinePath: '/tmp/synthetic-baseline.json', candidatePath: '/tmp/synthetic-candidate.json',
    rate: 0.2, regime: 'real', embeddingRegime: 'gpu',
    expectedIdentity: structuredClone((baseline.manifest as any).identity),
    taskIds: baseline.strategies[0].results.map((r) => r.taskId),
    nonInferiorityMargin: 0.05, minimumPairedTasks: N,
    ci: { method: 'paired-percentile-bootstrap', confidenceLevel: 0.95, resamples: 2000,
      seedRule: 'paired-diff-values-6dp-v1' },
    positiveControls: [{ id: 'baseline-sensitivity', referenceStrategy: 'structural', degradedStrategy: 'fts', minimumDrop: 0.1 }],
  };
  const run = () => buildCompressionDecisionReport(spec, (path) => {
    if (path === spec.baselinePath) return baseline;
    if (path === spec.candidatePath) return candidate;
    throw new Error(`unknown fixture path ${path}`);
  });
  return { baseline, candidate, spec, run };
}

function setRecalls(arm: EvalReport, values: number[], strategy = 'structural') {
  arm.strategies.find((s) => s.strategy === strategy)!.results.forEach((r, i) => { r.metrics.recallAt10 = values[i]; });
}

describe('compression non-inferiority decision protocol v2', () => {
  it('returns acceptable NI for a valid no-op, without asserting custody/preregistration or making an empirical claim', () => {
    const result = decisionFixture().run();
    expect(result).toMatchObject({ schemaVersion: 2, valid: true, decision: 'acceptably-non-inferior',
      empiricalClaimMade: false, artifactCustody: 'unverified', protocolPreregistration: 'caller-supplied-unverified',
      pairedTasks: N, positiveControls: [{ id: 'baseline-sensitivity', passed: true }] });
    expect(result.recallAt10).toMatchObject({ mean: 0, low: 0, high: 0 });
    expect(decisionExitCode(result)).toBe(0);
  });

  it('returns inconclusive for a wide zero-spanning CI permitting more than the margin of loss', () => {
    const f = decisionFixture();
    setRecalls(f.baseline, Array(N).fill(0.5));
    setRecalls(f.candidate, Array.from({ length: N }, (_, i) => i % 2 ? 0.1 : 0.9));
    const result = f.run();
    expect(result.recallAt10!.low).toBeLessThan(-f.spec.nonInferiorityMargin);
    expect(result.recallAt10!.high).toBeGreaterThan(0);
    expect(result).toMatchObject({ valid: true, decision: 'inconclusive' });
    expect(decisionExitCode(result)).toBe(2);
  });

  it('returns harmful even when compression destroys the treated arm control advantage', () => {
    const f = decisionFixture();
    setRecalls(f.candidate, Array(N).fill(0));
    const result = f.run();
    expect(result).toMatchObject({ valid: true, decision: 'harmful', positiveControls: [{ passed: true }] });
    expect(decisionExitCode(result)).toBe(1);
  });

  it('treats exact margin equality as inconclusive, with strict disjoint boundaries', () => {
    const ci = (low: number, high: number): MetricCI => ({ mean: (low + high) / 2, low, high, excludesZero: high < 0 });
    expect(classifyCompressionCI(ci(-0.05, -0.05), 0.05)).toBe('inconclusive');
    expect(classifyCompressionCI(ci(-0.1, -0.05), 0.05)).toBe('inconclusive');
    expect(classifyCompressionCI(ci(-0.05, 0), 0.05)).toBe('inconclusive');
    expect(classifyCompressionCI(ci(-0.051, -0.051), 0.05)).toBe('harmful');
    expect(classifyCompressionCI(ci(-0.049, -0.049), 0.05)).toBe('acceptably-non-inferior');
    expect(() => classifyCompressionCI(ci(1, 0), 0.05)).toThrow(/invalid/);
  });

  it('evaluates supplied baseline control observations, rejecting failure and exact control-threshold equality', () => {
    const f = decisionFixture();
    setRecalls(f.baseline, Array(N).fill(0.8), 'fts');
    expect(f.run()).toMatchObject({ valid: false, decision: 'invalid', positiveControls: [{ passed: false }] });
    expect(f.run().invalidReasons.join(' ')).toMatch(/positive control.*failed/);
    // Binary-exact values make equality unambiguous, without rounding tolerances.
    setRecalls(f.baseline, Array(N).fill(0.5));
    setRecalls(f.baseline, Array(N).fill(0.25), 'fts');
    f.spec.positiveControls[0].minimumDrop = 0.25;
    expect(f.run().decision).toBe('invalid');
  });

  it('rejects missing controls and boolean-only or forged passed controls', () => {
    const f = decisionFixture();
    for (const positiveControls of [[], [{ id: 'fake', passed: true }],
      [{ ...f.spec.positiveControls[0], passed: true }]]) {
      const result = buildCompressionDecisionReport({ ...f.spec, positiveControls });
      expect(result).toMatchObject({ valid: false, decision: 'invalid' });
      expect(result.invalidReasons.join(' ')).toMatch(/positive control/);
    }
  });

  it.each([
    ['deterministic', (m: any) => { m.embedding.regime = 'deterministic'; m.identity.indexing.embedding.regime = 'deterministic'; }],
    ['unknown', (m: any) => { m.embedding.regime = 'unknown'; m.identity.indexing.embedding.regime = 'unknown'; }],
    ['wrong', (m: any) => { m.embedding.regime = 'local'; m.identity.indexing.embedding.regime = 'local'; }],
    ['partial', (m: any) => { m.embeddingCompleteness = { dimensions: 2, eligibleChunks: 2, storedVectors: 1, missingVectors: 1, incompatibleVectors: 0, complete: false }; }],
    ['incompatible', (m: any) => { m.embeddingCompleteness.incompatibleVectors = 1; m.embeddingCompleteness.complete = false; }],
    ['absent', (m: any) => { delete m.embeddingCompleteness; }],
    ['content identity', (m: any) => { delete m.identity.corpus; }],
    ['source identity', (m: any) => { delete m.identity.implementation.sourceSha256; }],
    ['configuration identity', (m: any) => { delete m.identity.retrieval; }],
  ])('fails closed on %s embeddings/identity', (_label, mutate) => {
    const f = decisionFixture();
    mutate(f.candidate.manifest);
    expect(f.run()).toMatchObject({ valid: false, decision: 'invalid' });
    expect(f.run().invalidReasons.length).toBeGreaterThan(0);
  });

  it('rejects observed fallback, query failure, dimensional mismatch and unverified runtime artifacts/status', () => {
    for (const mutate of [
      (f: ReturnType<typeof decisionFixture>) => { f.candidate.strategies[0].metadata = {...(f.candidate.strategies[0].metadata as object), fallbackDetected:true}; },
      (f: ReturnType<typeof decisionFixture>) => { f.candidate.strategies[0].results[0].details!.vectorExecution.failures = 1; },
      (f: ReturnType<typeof decisionFixture>) => { f.candidate.strategies[0].results[0].details!.vectorExecution.participated = false; },
      (f: ReturnType<typeof decisionFixture>) => { f.candidate.strategies[0].results[0].details!.vectorExecution.dimensions = [3]; },
      (f: ReturnType<typeof decisionFixture>) => { delete f.candidate.strategies[0].results[0].details; },
      (f: ReturnType<typeof decisionFixture>) => { (f.candidate.manifest as any).identity.indexing.runtimeArtifacts.artifacts.model = {status:'unknown',sha256:null}; },
      (f: ReturnType<typeof decisionFixture>) => { (f.candidate.manifest as any).corpus.compression.runtimeArtifacts.complete = false; },
      ...['historical-unverified','invalid','unknown',undefined].map(status => (f: ReturnType<typeof decisionFixture>) => { f.candidate.manifest!.provenanceStatus = status; }),
    ]) {
      const f = decisionFixture(); mutate(f);
      expect(f.run()).toMatchObject({valid:false,decision:'invalid'});
    }
  });

  it('rejects a lexical strategy disguised under the structural name', () => {
    const f = decisionFixture();
    f.spec.expectedIdentity.retrieval.strategies.structural.baseStrategy = 'text';
    expect(f.run()).toMatchObject({valid:false,decision:'invalid'});
  });

  it('rejects pinned identities that themselves request deterministic or contradictory embedding realism', () => {
    const f = decisionFixture();
    const embedding = resolveIndexingConfiguration({}).embedding;
    for (const arm of [f.baseline, f.candidate]) {
      (arm.manifest as any).embedding = embedding;
      (arm.manifest as any).identity.indexing.embedding = embedding;
    }
    f.spec.expectedIdentity.indexing.embedding = embedding;
    expect(f.run().decision).toBe('invalid');
    f.spec.embeddingRegime = 'deterministic';
    expect(f.run().decision).toBe('invalid');
  });

  it.each([
    ['missing task', (f: ReturnType<typeof decisionFixture>) => { f.candidate.strategies[0].results.pop(); }],
    ['duplicate task', (f: ReturnType<typeof decisionFixture>) => { f.candidate.strategies[0].results[0].taskId = 'T1'; }],
    ['control task', (f: ReturnType<typeof decisionFixture>) => { f.baseline.strategies[1].results.pop(); }],
    ['control strategy', (f: ReturnType<typeof decisionFixture>) => { f.baseline.strategies.pop(); }],
    ['extra strategy', (f: ReturnType<typeof decisionFixture>) => { f.candidate.strategies.push({ ...f.candidate.strategies[1], strategy: 'extra' }); }],
    ['configuration', (f: ReturnType<typeof decisionFixture>) => { (f.candidate.manifest as any).identity.retrieval.depth = 500; }],
    ['joint unpinned configuration', (f: ReturnType<typeof decisionFixture>) => {
      for (const arm of [f.baseline, f.candidate]) (arm.manifest as any).identity.retrieval.depth = 500;
    }],
  ])('rejects mismatched %s sets', (_label, mutate) => {
    const f = decisionFixture();
    mutate(f);
    expect(f.run()).toMatchObject({ valid: false, decision: 'invalid' });
    expect(f.run().invalidReasons.join(' ')).toMatch(/task set|strategy\/configuration set|identity|identities/);
  });

  it('requires explicit frozen margin, CI settings, sample size, unique tasks and known schema fields', () => {
    const f = decisionFixture();
    for (const key of ['nonInferiorityMargin', 'ci', 'minimumPairedTasks', 'expectedIdentity', 'positiveControls']) {
      const spec = { ...f.spec } as Record<string, unknown>;
      delete spec[key];
      expect(() => parseCompressionDecisionSpec(spec)).toThrow();
    }
    for (const changes of [
      { schemaVersion: 1 }, { nonInferiorityMargin: 0 }, { nonInferiorityMargin: 1 },
      { minimumPairedTasks: N + 1 }, { taskIds: ['T0', 'T0'] }, { extra: true },
      { ci: { ...f.spec.ci, confidenceLevel: 1 } }, { ci: { ...f.spec.ci, resamples: 0 } },
    ]) expect(buildCompressionDecisionReport({ ...f.spec, ...changes }).decision).toBe('invalid');
  });

  it('canonicalizes paired task order for reproducible CIs and controls', () => {
    const f = decisionFixture();
    setRecalls(f.candidate, Array.from({ length: N }, (_, i) => 0.5 + i / 100));
    const original = f.run();
    f.spec.taskIds.reverse();
    for (const arm of [f.baseline, f.candidate]) for (const strategy of arm.strategies) strategy.results.reverse();
    expect(f.run().recallAt10).toEqual(original.recallAt10);
    expect(f.run().positiveControls).toEqual(original.positiveControls);
  });

  it('uses the explicitly supplied confidence level rather than a hidden default', () => {
    const f = decisionFixture();
    setRecalls(f.baseline, Array(N).fill(0.5));
    setRecalls(f.candidate, Array.from({ length: N }, (_, i) => i % 2 ? 0.1 : 0.9));
    const wide = f.run().recallAt10!;
    f.spec.ci.confidenceLevel = 0.8;
    const narrow = f.run().recallAt10!;
    expect(narrow.low).toBeGreaterThan(wide.low);
    expect(narrow.high).toBeLessThan(wide.high);
  });

  it('accepts explicitly pinned local embeddings, but rejects a contradictory deterministic flag', () => {
    const f = decisionFixture();
    const embedding = resolveIndexingConfiguration({ BENCH_EMBEDDING: 'local' }).embedding;
    for (const arm of [f.baseline, f.candidate]) {
      (arm.manifest as any).embedding = structuredClone(embedding);
      (arm.manifest as any).identity.indexing.embedding = (arm.manifest as any).embedding;
    }
    f.spec.expectedIdentity.indexing.embedding = structuredClone(embedding);
    f.spec.embeddingRegime = 'local';
    expect(f.run().decision).toBe('acceptably-non-inferior');
    for (const arm of [f.baseline, f.candidate]) (arm.manifest as any).embedding.deterministic = true;
    f.spec.expectedIdentity.indexing.embedding.deterministic = true;
    expect(f.run().decision).toBe('invalid');
  });

  it('requires every declared control to pass, with finite and complete observations', () => {
    const f = decisionFixture();
    f.spec.positiveControls.push({ ...f.spec.positiveControls[0], id: 'second-control', minimumDrop: 0.9 });
    expect(f.run()).toMatchObject({ decision: 'invalid', positiveControls: [{ passed: true }, { passed: false }] });
    f.spec.positiveControls.pop();
    f.baseline.strategies[1].results[0].metrics.recallAt10 = Number.NaN;
    expect(f.run().decision).toBe('invalid');
    expect(f.run().invalidReasons.join(' ')).toMatch(/finite number/);
  });

  it('returns invalid for missing report artifacts instead of issuing a decision', () => {
    const f = decisionFixture();
    const result = buildCompressionDecisionReport(f.spec, () => { throw new Error('missing artifact'); });
    expect(result).toMatchObject({ decision: 'invalid', valid: false, invalidReasons: ['missing artifact'] });
  });

  it('cannot promote historical v1 reports into new NI decisions', () => {
    const f = decisionFixture();
    f.baseline.manifest!.schemaVersion = 1;
    f.candidate.manifest!.schemaVersion = 1;
    expect(f.run()).toMatchObject({ decision: 'invalid', empiricalClaimMade: false });
  });

  it('supports the explicit decision CLI and rejects mixing historical arguments', () => {
    const f = decisionFixture();
    const root = mkdtempSync(join(tmpdir(), 'sf-decision-v2-'));
    try {
      f.spec.baselinePath = join(root, 'baseline.json');
      f.spec.candidatePath = join(root, 'candidate.json');
      const path = join(root, 'spec.json');
      writeFileSync(f.spec.baselinePath, JSON.stringify(f.baseline));
      writeFileSync(f.spec.candidatePath, JSON.stringify(f.candidate));
      writeFileSync(path, JSON.stringify(f.spec));
      const args = ['--import', 'tsx', 'benchmarks/compression-claim-report.ts', '--decision-spec', path, '--json'];
      const result = spawnSync(process.execPath, args, { encoding: 'utf-8' });
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ decision: 'acceptably-non-inferior', empiricalClaimMade: false });
      for (const mixed of [['--historical-replay'], ['--rate', '0.2'], ['--aggregate-spec', path], ['--decision-spec', path]]) {
        const rejected = spawnSync(process.execPath, [...args, ...mixed], { encoding: 'utf-8' });
        expect(rejected.status).toBe(2);
        expect(rejected.stderr).toMatch(/cannot be repeated or combined/);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('never emits legacy aggregate confirmation when every historical kill criterion survives', () => {
    const spec = JSON.parse(readFileSync('benchmarks/compression-losslessness-aggregate.json', 'utf-8'));
    const reports = new Map<string, EvalReport>();
    for (const cell of spec.cells) {
      const options = { corpus: `/tmp/${cell.repository}`, symbolRemoved: cell.regime === 'ablation' };
      reports.set(cell.baselinePath, report(Array(N).fill(0.8), null, options));
      reports.set(cell.candidatePath, report(Array(N).fill(0.8), cell.rate, options));
    }
    const result = buildCompressionAggregateReport(spec, (path) => reports.get(path)!, { historicalReplay: true });
    expect(result).toMatchObject({ verdict: 'inconclusive', killedCells: [], empiricalClaimMade: false,
      decisionProtocol: 'historical-kill-diagnostic-v1', provenanceStatus: 'historical-unverified' });
    expect(aggregateExitCode(result)).toBe(2);
    expect(result.cells.every((cell) => cell.report.verdict === 'survives')).toBe(true);
  });
});
