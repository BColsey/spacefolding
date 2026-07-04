/**
 * Compression-losslessness claim report (Paper #2).
 *
 * Non-inferiority comparator: does the COMPRESSED arm (B) stay within the
 * uncompressed arm's (A) retrieval quality, per the pre-registered kill criterion?
 * This is NOT an improvement claim (the reranker report expects candidate > baseline);
 * compression can only maintain or reduce recall, so the verdict is killed/survives.
 *
 * Kill criterion (from benchmarks/claims/compression-losslessness.json), applied per
 * (repo x regime x rate) cell:
 *   1. real, rate <= 0.2 (5x/10x): KILLED if the paired (B − A) Recall@10 CI excludes
 *      zero in the adverse direction (compressed drops OUTSIDE the uncompressed CI).
 *   2. ablation (any rate): KILLED if mean (B − A) Recall@10 <= −0.10 (>=10 pts absolute
 *      vs the uncompressed ablated arm, once identifier luck is removed).
 *   3. real, rate >= 0.5 (2x): KILLED if mean (B − A) Recall@10 < −0.05.
 * The overall claim is KILLED if ANY cell fires; a cell survives otherwise.
 *
 * Usage:
 *   npx tsx benchmarks/compression-claim-report.ts \
 *     --baseline /tmp/A-real.json --candidate /tmp/B-5x-real.json \
 *     --rate 0.2 --regime real --json
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pairedDiffCI } from './paired-bootstrap.js';

export type CellRegime = 'real' | 'ablation';
export type CellVerdict = 'killed' | 'survives' | 'inconclusive';

interface Metrics { [k: string]: number }
interface EvalResult { taskId: string; metrics: Metrics }
interface StrategySummary { strategy: string; results: EvalResult[] }
interface ReportManifest { corpus?: { compression?: { enabled?: boolean; rate?: number | null; provider?: string | null } } }
interface EvaluationReport {
  dataset?: string;
  corpus?: string;
  strategies: StrategySummary[];
  manifest?: ReportManifest;
}

const SUPPORTING_METRICS = ['ndcgAt10', 'mrr', 'hitsAt1'] as const;
const MIN_PAIRED_TASKS = 10;

export interface MetricCI { mean: number; low: number; high: number; excludesZero: boolean }

export interface KillConditionResult {
  condition: 1 | 2 | 3;
  fired: boolean;
  reason: string;
}

export interface CompressionCellReport {
  baselineStrategy: string;
  candidateStrategy: string;
  rate: number;
  regime: CellRegime;
  compressionConfirmed: boolean;
  warnings: string[];
  pairedTasks: number;
  recallAt10: MetricCI;
  supportingMetrics: Array<{ metric: string } & MetricCI>;
  killCondition: KillConditionResult;
  verdict: CellVerdict;
}

function selectStructural(report: EvaluationReport): StrategySummary {
  const explicit = report.strategies.find((s) => s.strategy === 'structural');
  if (explicit) return explicit;
  if (report.strategies.length === 1) return report.strategies[0];
  throw new Error(`report has no 'structural' strategy (have: ${report.strategies.map((s) => s.strategy).join(', ')}); pass a structural-arm report`);
}

function pairByTask(baseline: StrategySummary, candidate: StrategySummary) {
  const byTask = new Map(baseline.results.map((r) => [r.taskId, r]));
  return candidate.results
    .map((c) => ({ c, b: byTask.get(c.taskId) }))
    .filter((p): p is { c: EvalResult; b: EvalResult } => Boolean(p.b));
}

/** Which pre-registered kill condition governs this cell, and whether it fires. */
export function evaluateKillCondition(rate: number, regime: CellRegime, recallCI: MetricCI): KillConditionResult {
  const { mean, low, high } = recallCI;
  const s = (n: number) => (n >= 0 ? '+' : '') + n.toFixed(3);
  if (regime === 'ablation') {
    const fired = mean <= -0.10;
    return {
      condition: 2,
      fired,
      reason: fired
        ? `ablation: mean Recall@10 drop ${s(mean)} <= -0.10 (>=10 pts absolute vs uncompressed-ablated)`
        : `ablation: mean Recall@10 drop ${s(mean)} > -0.10 — condition 2 not fired`,
    };
  }
  if (rate >= 0.5 - 1e-9) {
    const fired = mean < -0.05;
    return {
      condition: 3,
      fired,
      reason: fired
        ? `2x real: mean Recall@10 drop ${s(mean)} < -0.05`
        : `2x real: mean Recall@10 drop ${s(mean)} >= -0.05 — condition 3 not fired`,
    };
  }
  // rate <= 0.2 (5x / 10x), real
  const fired = low < 0 && high < 0;
  return {
    condition: 1,
    fired,
    reason: fired
      ? `${rate <= 0.11 ? '10x' : '5x'} real: paired Recall@10 CI [${s(low)}, ${s(high)}] excludes zero (drop outside uncompressed CI)`
      : `${rate <= 0.11 ? '10x' : '5x'} real: paired Recall@10 CI [${s(low)}, ${s(high)}] does not exclude zero — condition 1 not fired`,
  };
}

export function buildCompressionCellReport(input: {
  baseline: EvaluationReport;
  candidate: EvaluationReport;
  rate: number;
  regime: CellRegime;
  nBoot?: number;
}): CompressionCellReport {
  const baseline = selectStructural(input.baseline);
  const candidate = selectStructural(input.candidate);
  const pairs = pairByTask(baseline, candidate);
  if (pairs.length === 0) throw new Error(`no paired tasks between ${baseline.strategy} and ${candidate.strategy}`);

  const nBoot = input.nBoot ?? 10_000;
  const recallAt10 = pairedDiffCI(
    pairs.map((p) => p.c.metrics.recallAt10),
    pairs.map((p) => p.b.metrics.recallAt10),
    'recallAt10',
    nBoot,
  );
  const supportingMetrics = SUPPORTING_METRICS.map((metric) => ({
    metric,
    ...pairedDiffCI(pairs.map((p) => p.c.metrics[metric]), pairs.map((p) => p.b.metrics[metric]), metric, nBoot),
  }));

  const killCondition = evaluateKillCondition(input.rate, input.regime, recallAt10);

  // Sanity: the candidate report must actually record compression at the claimed rate.
  const warnings: string[] = [];
  const cc = input.candidate.manifest?.corpus?.compression;
  let compressionConfirmed = false;
  if (!cc || cc.enabled !== true) {
    warnings.push('candidate manifest does not record corpus compression as enabled — is this actually arm B?');
  } else if (cc.rate !== input.rate) {
    warnings.push(`candidate manifest rate ${cc.rate} != --rate ${input.rate}`);
  } else {
    compressionConfirmed = true;
  }

  let verdict: CellVerdict;
  if (pairs.length < MIN_PAIRED_TASKS) {
    verdict = 'inconclusive';
    warnings.push(`only ${pairs.length} paired tasks (< ${MIN_PAIRED_TASKS}); verdict inconclusive`);
  } else {
    verdict = killCondition.fired ? 'killed' : 'survives';
  }

  return {
    baselineStrategy: baseline.strategy,
    candidateStrategy: candidate.strategy,
    rate: input.rate,
    regime: input.regime,
    compressionConfirmed,
    warnings,
    pairedTasks: pairs.length,
    recallAt10,
    supportingMetrics,
    killCondition,
    verdict,
  };
}

function loadReport(path: string): EvaluationReport {
  return JSON.parse(readFileSync(path, 'utf-8')) as EvaluationReport;
}

function fmt(n: number): string {
  return `${n >= 0 ? '+' : ''}${n.toFixed(3)}`;
}

function printText(report: CompressionCellReport): void {
  const tag = report.regime === 'ablation' ? 'ablation' : report.rate <= 0.11 ? '10x' : report.rate <= 0.21 ? '5x' : '2x';
  console.log(`compression arm B (${tag}, ${report.regime}) minus arm A (uncompressed)`);
  console.log(`Verdict: ${report.verdict.toUpperCase()}`);
  if (report.warnings.length) {
    console.log('\nWarnings:');
    for (const w of report.warnings) console.log(`  - ${w}`);
  }
  console.log(`Paired tasks: ${report.pairedTasks}`);
  console.log(`\nKill condition ${report.killCondition.condition}: ${report.killCondition.fired ? 'FIRED' : 'not fired'}`);
  console.log(`  ${report.killCondition.reason}`);
  console.log(`\nRecall@10 paired CI: ${fmt(report.recallAt10.mean)} [${fmt(report.recallAt10.low)}, ${fmt(report.recallAt10.high)}]${report.recallAt10.excludesZero ? ' *' : ''}`);
  console.log('Supporting metrics (paired CI, informational):');
  for (const m of report.supportingMetrics) {
    console.log(`  ${m.metric.padEnd(10)} ${fmt(m.mean)} [${fmt(m.low)}, ${fmt(m.high)}]${m.excludesZero ? ' *' : ''}`);
  }
}

/** Exit code: 0 survives, 1 killed, 2 inconclusive/invalid. */
export function cellExitCode(report: CompressionCellReport): number {
  if (report.verdict === 'survives') return 0;
  if (report.verdict === 'killed') return 1;
  return 2;
}

function readArgValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
  return value;
}

function parseCli(argv: string[]): { baselinePath: string; candidatePath: string; rate: number; regime: CellRegime; json: boolean } {
  let baselinePath = '';
  let candidatePath = '';
  let rate = 0;
  let regime: CellRegime = 'real';
  let json = false;
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--baseline') baselinePath = readArgValue(argv, i++, arg);
    else if (arg === '--candidate') candidatePath = readArgValue(argv, i++, arg);
    else if (arg === '--rate') rate = Number(readArgValue(argv, i++, arg));
    else if (arg === '--regime') {
      const r = readArgValue(argv, i++, arg);
      if (r !== 'real' && r !== 'ablation') throw new Error(`--regime must be real|ablation (got: ${r})`);
      regime = r;
    } else if (arg === '--json') json = true;
    else if (arg.startsWith('--')) throw new Error(`Unknown argument: ${arg}`);
    else positional.push(arg);
  }
  baselinePath ||= positional[0] ?? '';
  candidatePath ||= positional[1] ?? '';
  if (!baselinePath || !candidatePath) {
    throw new Error('Usage: npx tsx benchmarks/compression-claim-report.ts --baseline <armA.json> --candidate <armB.json> --rate <0.5|0.2|0.1> --regime <real|ablation> [--json]');
  }
  if (!Number.isFinite(rate) || rate <= 0 || rate > 1) throw new Error(`--rate must be a keep-fraction in (0,1] (0.5=2x,0.2=5x,0.1=10x); got ${rate}`);
  return { baselinePath, candidatePath, rate, regime, json };
}

function isMainModule(): boolean {
  return process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
}

if (isMainModule()) {
  try {
    const options = parseCli(process.argv.slice(2));
    const report = buildCompressionCellReport({
      baseline: loadReport(options.baselinePath),
      candidate: loadReport(options.candidatePath),
      rate: options.rate,
      regime: options.regime,
    });
    if (options.json) console.log(JSON.stringify(report, null, 2));
    else printText(report);
    process.exit(cellExitCode(report));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
