import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  aggregateExitCode,
  buildCompressionAggregateReport,
  buildCompressionCellReport,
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
  strategies: Array<{ strategy: string; results: Array<{ taskId: string; metrics: Record<string, number> }> }>;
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
    );

    expect(aggregate.cellCount).toBe(15);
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
    const nonReproducing = buildCompressionAggregateReport(spec, (path) => reports.get(path)!);
    expect(nonReproducing.verdict).toBe('debunk');
    expect(nonReproducing.expectationMatched).toBe(false);
    expect(aggregateExitCode(nonReproducing)).toBe(2);
  });

  it('condition 3: at 2x real, a mean Recall@10 drop < -0.05 kills', () => {
    const candidate = report(Array(N).fill(0.74), 0.5); // mean drop -0.06
    const r = buildCompressionCellReport({ baseline, candidate, rate: 0.5, regime: 'real' });
    expect(r.killCondition.condition).toBe(3);
    expect(r.killCondition.fired).toBe(true);
    expect(r.verdict).toBe('killed');
    expect(r.compressionConfirmed).toBe(true);
  });

  it('condition 1: at 5x real, a paired CI that excludes zero (adverse) kills', () => {
    const candidate = report(Array(N).fill(0.7), 0.2); // every task drops 0.10 → CI excludes zero
    const r = buildCompressionCellReport({ baseline, candidate, rate: 0.2, regime: 'real' });
    expect(r.killCondition.condition).toBe(1);
    expect(r.recallAt10.excludesZero).toBe(true);
    expect(r.killCondition.fired).toBe(true);
    expect(r.verdict).toBe('killed');
  });

  it('condition 1 NOT fired: at 5x real, a CI that spans zero survives', () => {
    const upDown = Array.from({ length: N }, (_, i) => (i % 2 === 0 ? 0.85 : 0.75)); // diffs +0.05 / -0.05
    const candidate = report(upDown, 0.2);
    const r = buildCompressionCellReport({ baseline, candidate, rate: 0.2, regime: 'real' });
    expect(r.killCondition.condition).toBe(1);
    expect(r.killCondition.fired).toBe(false);
    expect(r.verdict).toBe('survives');
  });

  it('condition 2: on ablation, a mean Recall@10 drop <= -0.10 kills', () => {
    const ablatedBaseline = report(Array(N).fill(0.8), null, { symbolRemoved: true });
    const candidate = report(Array(N).fill(0.7), 0.2, { symbolRemoved: true }); // mean drop -0.10
    const r = buildCompressionCellReport({ baseline: ablatedBaseline, candidate, rate: 0.2, regime: 'ablation' });
    expect(r.killCondition.condition).toBe(2);
    expect(r.killCondition.fired).toBe(true);
    expect(r.verdict).toBe('killed');
  });

  it('condition 2 NOT fired: ablation drop just above -0.10 survives', () => {
    const ablatedBaseline = report(Array(N).fill(0.8), null, { symbolRemoved: true });
    const candidate = report(Array(N).fill(0.71), 0.2, { symbolRemoved: true }); // mean drop -0.09
    const r = buildCompressionCellReport({ baseline: ablatedBaseline, candidate, rate: 0.2, regime: 'ablation' });
    expect(r.killCondition.fired).toBe(false);
    expect(r.verdict).toBe('survives');
  });

  it('candidate with no compression manifest is invalid and exits nonzero (not arm B)', () => {
    const candidate = report(Array(N).fill(0.8), 0.5, { omitManifest: true });
    const r = buildCompressionCellReport({ baseline, candidate, rate: 0.5, regime: 'real' });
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
    const r = buildCompressionCellReport({ baseline, candidate, rate: 0.5, regime: 'real' });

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
    const r = buildCompressionCellReport({ baseline, candidate, rate: 0.5, regime: 'real' });

    expect(r.compressionConfirmed).toBe(false);
    expect(r.valid).toBe(false);
    expect(r.verdict).toBe('invalid');
    expect(r.invalidReasons.join(' ')).toMatch(/LLMLingua-2 realism/i);
  });

  it('binds real versus ablation labels to manifest cli.symbolRemoved provenance', () => {
    const realCandidate = report(Array(N).fill(0.8), 0.2);
    const mislabeledAblation = buildCompressionCellReport({
      baseline,
      candidate: realCandidate,
      rate: 0.2,
      regime: 'ablation',
    });
    expect(mislabeledAblation.verdict).toBe('invalid');
    expect(mislabeledAblation.invalidReasons.join(' ')).toMatch(/symbolRemoved must be true for ablation/);

    const ablatedBaseline = report(Array(N).fill(0.8), null, { symbolRemoved: true });
    const ablatedCandidate = report(Array(N).fill(0.8), 0.2, { symbolRemoved: true });
    const mislabeledReal = buildCompressionCellReport({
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
      const r = buildCompressionCellReport({ baseline, candidate, rate: 0.5, regime: 'real' });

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

    expect(() => buildCompressionCellReport({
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

    expect(() => buildCompressionCellReport({
      baseline,
      candidate,
      rate: 0.5,
      regime: 'real',
    })).toThrow(/task-id sets must be identical/);
  });

  it('invalidates compressed baselines and incompatible cross-arm provenance', () => {
    const compressedBaseline = report(Array(N).fill(0.8), 0.5);
    const validCandidate = report(Array(N).fill(0.8), 0.5);
    const compressed = buildCompressionCellReport({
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
    const mismatched = buildCompressionCellReport({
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
    const forgedCli = buildCompressionCellReport({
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
    expect(() => buildCompressionCellReport({
      baseline,
      candidate,
      rate: 0.5,
      regime: 'real',
    })).toThrow(/recallAt10.*finite number in \[0,1\]/);

    for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, -0.01, 1.01]) {
      const malformed = report(Array(N).fill(0.8), 0.5);
      malformed.strategies[0].results[0].metrics.hitsAt1 = invalid;
      expect(() => buildCompressionCellReport({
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
    expect(() => buildCompressionCellReport({
      baseline,
      candidate: renamed,
      rate: 0.5,
      regime: 'real',
    })).toThrow(/exactly one 'structural' strategy/);

    for (const nBoot of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 100_001]) {
      expect(() => buildCompressionCellReport({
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
