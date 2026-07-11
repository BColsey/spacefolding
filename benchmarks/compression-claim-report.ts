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
 *   npx tsx benchmarks/compression-claim-report.ts \
 *     --aggregate-spec benchmarks/compression-losslessness-aggregate.json --json
 */
import { readFileSync } from 'node:fs';
import { basename, isAbsolute, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { pairedDiffCI } from './paired-bootstrap.js';

export type CellRegime = 'real' | 'ablation';
export type CellVerdict = 'killed' | 'survives' | 'inconclusive' | 'invalid';
export type CompressionClaimVerdict = 'confirm' | 'debunk' | 'inconclusive' | 'invalid';

interface Metrics { [k: string]: number }
interface EvalResult { taskId: string; metrics: Metrics }
interface StrategySummary { strategy: string; results: EvalResult[] }
interface ReportManifest {
  schemaVersion?: number;
  generatedAt?: string;
  runtime?: unknown;
  cli?: Record<string, unknown>;
  dataset?: { path?: string; metadata?: unknown };
  corpus?: {
    path?: string;
    git?: unknown;
    snapshot?: unknown;
    compression?: {
      enabled?: boolean;
      rate?: number | null;
      provider?: string | null;
      modelId?: string | null;
      useLlmLingua2?: boolean | null;
    };
  };
  embedding?: unknown;
  cache?: { enabled?: boolean; dir?: string | null; key?: string | null; hit?: boolean | null };
}
interface EvaluationReport {
  dataset?: string;
  corpus?: string;
  strategies: StrategySummary[];
  provenance?: {
    gitCommit?: string;
    gitBranch?: string;
    nodeVersion?: string;
    platform?: string;
    arch?: string;
    generatedAt?: string;
  };
  manifest?: ReportManifest;
}

const SUPPORTING_METRICS = ['ndcgAt10', 'mrr', 'hitsAt1'] as const;
const REQUIRED_METRICS = ['recallAt10', ...SUPPORTING_METRICS] as const;
const MIN_PAIRED_TASKS = 10;
const MAX_BOOTSTRAP_SAMPLES = 100_000;
const PAPER2_LLMLINGUA2_MODEL = 'microsoft/llmlingua-2-xlm-roberta-large-meetingbank';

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
  valid: boolean;
  invalidReasons: string[];
  compressionConfirmed: boolean;
  warnings: string[];
  pairedTasks: number;
  recallAt10: MetricCI;
  supportingMetrics: Array<{ metric: string } & MetricCI>;
  killCondition: KillConditionResult;
  verdict: CellVerdict;
}

export interface CompressionAggregateCellSpec {
  id: string;
  repository: 'django' | 'typescript' | 'rust';
  rate: number;
  regime: CellRegime;
  baselinePath: string;
  candidatePath: string;
}

export interface CompressionAggregateSpec {
  schemaVersion: 1;
  claimId: '2026-07-compression-losslessness';
  aggregation: 'any-cell-kills';
  expectedOutcome: 'debunk';
  expectedKilledCells: string[];
  cells: CompressionAggregateCellSpec[];
}

export interface CompressionAggregateReport {
  schemaVersion: 1;
  claimId: '2026-07-compression-losslessness';
  aggregation: 'any-cell-kills';
  expectedOutcome: 'debunk';
  expectedKilledCells: string[];
  expectationMatched: boolean;
  valid: boolean;
  cellCount: number;
  killedCells: string[];
  inconclusiveCells: string[];
  invalidCells: string[];
  cells: Array<CompressionAggregateCellSpec & { report: CompressionCellReport }>;
  verdict: CompressionClaimVerdict;
}

const PAPER2_REPOSITORIES = ['django', 'typescript', 'rust'] as const;
const PAPER2_CELL_CONFIGS = [
  { regime: 'real', rate: 0.5, rateLabel: '2x' },
  { regime: 'real', rate: 0.2, rateLabel: '5x' },
  { regime: 'real', rate: 0.1, rateLabel: '10x' },
  { regime: 'ablation', rate: 0.2, rateLabel: '5x' },
  { regime: 'ablation', rate: 0.1, rateLabel: '10x' },
] as const;
const PAPER2_EXPECTED_KILLED_CELLS = [
  'rust-real-10x',
  'rust-real-2x',
  'rust-real-5x',
  'typescript-real-10x',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bytewiseCompare(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

function aggregateCellKey(repository: string, regime: string, rate: number): string {
  return `${repository}|${regime}|${rate}`;
}

function expectedAggregateCellId(repository: string, regime: string, rate: number): string {
  const config = PAPER2_CELL_CONFIGS.find((entry) => entry.regime === regime && entry.rate === rate);
  return `${repository}-${regime}-${config?.rateLabel ?? String(rate)}`;
}

function validateTmpEvidencePath(value: unknown, label: string): string {
  if (!nonEmptyString(value) || !isAbsolute(value) || value.includes('\\')
    || value.split('/').includes('..')) {
    throw new Error(`${label} must be a safe absolute /tmp JSON path`);
  }
  const tmpRoot = resolve('/tmp');
  const resolved = resolve(value);
  if (!resolved.startsWith(`${tmpRoot}${sep}`) || !resolved.endsWith('.json')) {
    throw new Error(`${label} must be a safe absolute /tmp JSON path`);
  }
  return value;
}

/** Parse the frozen 3-repository x 5-condition Paper #2 grid. */
export function parseCompressionAggregateSpec(value: unknown): CompressionAggregateSpec {
  if (!isRecord(value)) throw new Error('compression aggregate spec must be an object');
  if (value.schemaVersion !== 1) throw new Error('compression aggregate spec schemaVersion must be 1');
  if (value.claimId !== '2026-07-compression-losslessness') {
    throw new Error('compression aggregate spec claimId must be 2026-07-compression-losslessness');
  }
  if (value.aggregation !== 'any-cell-kills') {
    throw new Error('compression aggregate spec aggregation must be any-cell-kills');
  }
  if (value.expectedOutcome !== 'debunk') {
    throw new Error('compression aggregate spec expectedOutcome must preserve the frozen debunk result');
  }
  if (!Array.isArray(value.expectedKilledCells)
    || value.expectedKilledCells.some((cell) => !nonEmptyString(cell))) {
    throw new Error('compression aggregate spec expectedKilledCells must be a string array');
  }
  const expectedKilledCells = [...new Set(value.expectedKilledCells)].sort(bytewiseCompare);
  if (expectedKilledCells.length !== value.expectedKilledCells.length
    || expectedKilledCells.length !== PAPER2_EXPECTED_KILLED_CELLS.length
    || expectedKilledCells.some((cell, index) => cell !== PAPER2_EXPECTED_KILLED_CELLS[index])) {
    throw new Error('compression aggregate spec expectedKilledCells must preserve the four frozen kill witnesses');
  }
  if (!Array.isArray(value.cells)) throw new Error('compression aggregate spec cells must be an array');

  const expectedKeys = new Set(PAPER2_REPOSITORIES.flatMap((repository) =>
    PAPER2_CELL_CONFIGS.map((config) => aggregateCellKey(repository, config.regime, config.rate))));
  const seenKeys = new Set<string>();
  const seenIds = new Set<string>();
  const candidatePaths = new Set<string>();
  const baselineByRegime = new Map<string, string>();
  const cells: CompressionAggregateCellSpec[] = [];

  for (const [index, rawCell] of value.cells.entries()) {
    const label = `compression aggregate spec cells[${index}]`;
    if (!isRecord(rawCell)) throw new Error(`${label} must be an object`);
    if (!PAPER2_REPOSITORIES.includes(rawCell.repository as typeof PAPER2_REPOSITORIES[number])) {
      throw new Error(`${label}.repository must be django, typescript, or rust`);
    }
    if (rawCell.regime !== 'real' && rawCell.regime !== 'ablation') {
      throw new Error(`${label}.regime must be real or ablation`);
    }
    if (typeof rawCell.rate !== 'number' || !Number.isFinite(rawCell.rate)) {
      throw new Error(`${label}.rate must be a frozen finite rate`);
    }
    const repository = rawCell.repository as CompressionAggregateCellSpec['repository'];
    const regime = rawCell.regime as CellRegime;
    const key = aggregateCellKey(repository, regime, rawCell.rate);
    if (!expectedKeys.has(key)) throw new Error(`${label} is not in the frozen Paper #2 grid`);
    if (seenKeys.has(key)) throw new Error(`${label} duplicates frozen grid cell ${key}`);
    seenKeys.add(key);

    const expectedId = expectedAggregateCellId(repository, regime, rawCell.rate);
    if (rawCell.id !== expectedId) throw new Error(`${label}.id must be ${expectedId}`);
    if (seenIds.has(expectedId)) throw new Error(`${label}.id is duplicated`);
    seenIds.add(expectedId);

    const baselinePath = validateTmpEvidencePath(rawCell.baselinePath, `${label}.baselinePath`);
    const candidatePath = validateTmpEvidencePath(rawCell.candidatePath, `${label}.candidatePath`);
    if (baselinePath === candidatePath) throw new Error(`${label} baselinePath and candidatePath must differ`);
    if (candidatePaths.has(candidatePath)) throw new Error(`${label}.candidatePath must be unique`);
    candidatePaths.add(candidatePath);
    const baselineKey = `${repository}|${regime}`;
    const priorBaseline = baselineByRegime.get(baselineKey);
    if (priorBaseline !== undefined && priorBaseline !== baselinePath) {
      throw new Error(`${label}.baselinePath must be identical across rates for ${repository} ${regime}`);
    }
    baselineByRegime.set(baselineKey, baselinePath);
    cells.push({ id: expectedId, repository, rate: rawCell.rate, regime, baselinePath, candidatePath });
  }

  const missing = [...expectedKeys].filter((key) => !seenKeys.has(key));
  if (missing.length > 0 || cells.length !== expectedKeys.size) {
    throw new Error(
      `compression aggregate spec must contain the complete ${expectedKeys.size}-cell frozen grid`
      + (missing.length > 0 ? ` (missing: ${missing.join(', ')})` : ''),
    );
  }
  cells.sort((left, right) => bytewiseCompare(left.id, right.id));
  return {
    schemaVersion: 1,
    claimId: '2026-07-compression-losslessness',
    aggregation: 'any-cell-kills',
    expectedOutcome: 'debunk',
    expectedKilledCells,
    cells,
  };
}

function selectStructural(report: EvaluationReport): StrategySummary {
  if (!Array.isArray(report.strategies)) {
    throw new Error("report must contain exactly one 'structural' strategy");
  }
  const matches = report.strategies.filter((summary) => summary?.strategy === 'structural');
  if (matches.length !== 1) {
    throw new Error(
      `report must contain exactly one 'structural' strategy (found ${matches.length}; `
      + `have: ${report.strategies.map((summary) => summary?.strategy ?? '<invalid>').join(', ')})`,
    );
  }
  return matches[0];
}

function pairByTask(baseline: StrategySummary, candidate: StrategySummary) {
  const byTask = new Map(baseline.results.map((r) => [r.taskId, r]));
  return candidate.results
    .map((c) => ({ c, b: byTask.get(c.taskId) }))
    .filter((p): p is { c: EvalResult; b: EvalResult } => Boolean(p.b));
}

function duplicateTaskIds(results: EvalResult[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const result of results) {
    if (seen.has(result.taskId)) duplicates.add(result.taskId);
    else seen.add(result.taskId);
  }
  return [...duplicates].sort();
}

function validateStrategyResults(summary: StrategySummary, label: string): void {
  if (!Array.isArray(summary.results) || summary.results.length === 0) {
    throw new Error(`invalid compression report input: ${label} structural results must be non-empty`);
  }
  for (const [index, result] of summary.results.entries()) {
    if (typeof result?.taskId !== 'string' || result.taskId.trim().length === 0) {
      throw new Error(`invalid compression report input: ${label} results[${index}].taskId must be non-empty`);
    }
    if (typeof result.metrics !== 'object' || result.metrics === null || Array.isArray(result.metrics)) {
      throw new Error(`invalid compression report input: ${label} results[${index}].metrics must be an object`);
    }
    for (const metric of REQUIRED_METRICS) {
      const value = result.metrics[metric];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
        throw new Error(
          `invalid compression report input: ${label} results[${index}].metrics.${metric} `
          + 'must be a finite number in [0,1]',
        );
      }
    }
  }
}

function validateIdenticalTaskIds(baseline: StrategySummary, candidate: StrategySummary): string[] {
  const errors: string[] = [];
  const baselineDuplicates = duplicateTaskIds(baseline.results);
  const candidateDuplicates = duplicateTaskIds(candidate.results);
  if (baselineDuplicates.length > 0) {
    errors.push(`baseline report has duplicate taskId(s): ${baselineDuplicates.join(', ')}`);
  }
  if (candidateDuplicates.length > 0) {
    errors.push(`candidate report has duplicate taskId(s): ${candidateDuplicates.join(', ')}`);
  }
  if (errors.length > 0) return errors;

  const baselineIds = [...new Set(baseline.results.map((r) => r.taskId))].sort();
  const candidateIds = new Set(candidate.results.map((r) => r.taskId));
  const baselineSet = new Set(baselineIds);
  const missingFromCandidate = baselineIds.filter((id) => !candidateIds.has(id));
  const extraInCandidate = [...candidateIds].filter((id) => !baselineSet.has(id)).sort();
  if (missingFromCandidate.length > 0 || extraInCandidate.length > 0) {
    const parts = [
      missingFromCandidate.length > 0
        ? `missing from candidate: ${missingFromCandidate.join(', ')}`
        : '',
      extraInCandidate.length > 0
        ? `extra in candidate: ${extraInCandidate.join(', ')}`
        : '',
    ].filter(Boolean);
    errors.push(`baseline and candidate task-id sets must be identical (${parts.join('; ')})`);
  }
  return errors;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function compatibilityCli(value: Record<string, unknown>): Record<string, unknown> {
  const compatible = { ...value };
  delete compatible.compressCorpus;
  return compatible;
}

function reportCompatibilityIdentity(
  report: EvaluationReport,
  label: 'baseline' | 'candidate',
): { identity: unknown | null; invalidReasons: string[] } {
  const invalidReasons: string[] = [];
  if (!nonEmptyString(report.dataset)) invalidReasons.push(`${label} report dataset identity is missing`);
  if (!nonEmptyString(report.corpus)) invalidReasons.push(`${label} report corpus identity is missing`);

  const provenance = report.provenance;
  if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) {
    invalidReasons.push(`${label} report run provenance is missing`);
  } else {
    for (const field of ['gitCommit', 'gitBranch', 'nodeVersion', 'platform', 'arch', 'generatedAt'] as const) {
      if (!nonEmptyString(provenance[field])) {
        invalidReasons.push(`${label} report provenance.${field} is missing`);
      }
    }
  }

  const manifest = report.manifest;
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    invalidReasons.push(`${label} manifest is missing`);
    return { identity: null, invalidReasons };
  }
  if (manifest.schemaVersion !== 1) invalidReasons.push(`${label} manifest schemaVersion must be 1`);
  if (!nonEmptyString(manifest.generatedAt)) invalidReasons.push(`${label} manifest generatedAt is missing`);
  if (!manifest.runtime || typeof manifest.runtime !== 'object' || Array.isArray(manifest.runtime)) {
    invalidReasons.push(`${label} manifest runtime provenance is missing`);
  }
  if (!manifest.cli || typeof manifest.cli !== 'object' || Array.isArray(manifest.cli)) {
    invalidReasons.push(`${label} manifest CLI provenance is missing`);
  }
  if (!manifest.dataset || typeof manifest.dataset !== 'object' || Array.isArray(manifest.dataset)
    || !nonEmptyString(manifest.dataset.path)) {
    invalidReasons.push(`${label} manifest dataset provenance is missing`);
  } else if (nonEmptyString(report.dataset) && manifest.dataset.path !== report.dataset) {
    invalidReasons.push(`${label} report dataset does not match its manifest dataset path`);
  }
  if (!manifest.corpus || typeof manifest.corpus !== 'object' || Array.isArray(manifest.corpus)
    || !nonEmptyString(manifest.corpus.path)) {
    invalidReasons.push(`${label} manifest corpus provenance is missing`);
  } else if (nonEmptyString(report.corpus) && manifest.corpus.path !== report.corpus) {
    invalidReasons.push(`${label} report corpus does not match its manifest corpus path`);
  }
  if (!manifest.corpus?.git || typeof manifest.corpus.git !== 'object' || Array.isArray(manifest.corpus.git)) {
    invalidReasons.push(`${label} manifest corpus Git provenance is missing`);
  }
  if (!manifest.corpus?.snapshot || typeof manifest.corpus.snapshot !== 'object'
    || Array.isArray(manifest.corpus.snapshot)) {
    invalidReasons.push(`${label} manifest corpus snapshot provenance is missing`);
  }
  if (!manifest.embedding || typeof manifest.embedding !== 'object' || Array.isArray(manifest.embedding)) {
    invalidReasons.push(`${label} manifest embedding provenance is missing`);
  }
  if (!manifest.cache || typeof manifest.cache !== 'object' || Array.isArray(manifest.cache)) {
    invalidReasons.push(`${label} manifest cache provenance is missing`);
  }
  if (invalidReasons.length > 0 || !provenance || !manifest.cli || !manifest.dataset
    || !manifest.corpus || !manifest.cache) {
    return { identity: null, invalidReasons };
  }

  return {
    identity: {
      run: {
        gitCommit: provenance.gitCommit,
        gitBranch: provenance.gitBranch,
        nodeVersion: provenance.nodeVersion,
        platform: provenance.platform,
        arch: provenance.arch,
      },
      manifest: {
        schemaVersion: manifest.schemaVersion,
        runtime: manifest.runtime,
        cli: compatibilityCli(manifest.cli),
        dataset: manifest.dataset,
        corpus: {
          path: manifest.corpus.path,
          git: manifest.corpus.git,
          snapshot: manifest.corpus.snapshot,
        },
        embedding: manifest.embedding,
        cache: {
          enabled: manifest.cache.enabled,
          dir: manifest.cache.dir,
        },
      },
    },
    invalidReasons,
  };
}

function validateCrossArmProvenance(
  baseline: EvaluationReport,
  candidate: EvaluationReport,
  expectedRate: number,
): string[] {
  const baselineIdentity = reportCompatibilityIdentity(baseline, 'baseline');
  const candidateIdentity = reportCompatibilityIdentity(candidate, 'candidate');
  const invalidReasons = [
    ...baselineIdentity.invalidReasons,
    ...candidateIdentity.invalidReasons,
  ];
  if (baseline.dataset !== candidate.dataset) {
    invalidReasons.push('baseline and candidate dataset identities differ');
  }
  if (baseline.corpus !== candidate.corpus) {
    invalidReasons.push('baseline and candidate corpus identities differ');
  }
  if (baselineIdentity.identity !== null && candidateIdentity.identity !== null
    && !isDeepStrictEqual(baselineIdentity.identity, candidateIdentity.identity)) {
    invalidReasons.push('baseline and candidate provenance identities are incompatible');
  }

  const baselineCompression = baseline.manifest?.corpus?.compression;
  if (!baselineCompression || baselineCompression.enabled !== false
    || baselineCompression.rate !== null || baselineCompression.provider !== null
    || baselineCompression.modelId !== null || baselineCompression.useLlmLingua2 !== null) {
    invalidReasons.push('baseline manifest must prove an uncompressed corpus arm');
  }
  if (baseline.manifest?.cli?.compressCorpus !== null) {
    invalidReasons.push('baseline manifest CLI must record compressCorpus as null');
  }
  const candidateCompression = candidate.manifest?.corpus?.compression;
  const candidateCliCompression = candidate.manifest?.cli?.compressCorpus;
  if (!candidateCliCompression || typeof candidateCliCompression !== 'object'
    || Array.isArray(candidateCliCompression)
    || (candidateCliCompression as Record<string, unknown>).rate !== expectedRate
    || (candidateCliCompression as Record<string, unknown>).provider !== candidateCompression?.provider) {
    invalidReasons.push('candidate manifest CLI compression config does not match corpus compression provenance');
  }
  invalidReasons.push(...validateCandidateCompressionProvenance(candidate, expectedRate).invalidReasons);
  return [...new Set(invalidReasons)];
}

function validateRegimeProvenance(
  baseline: EvaluationReport,
  candidate: EvaluationReport,
  regime: CellRegime,
): string[] {
  const expectedSymbolRemoved = regime === 'ablation';
  const invalidReasons: string[] = [];
  for (const [label, report] of [['baseline', baseline], ['candidate', candidate]] as const) {
    const symbolRemoved = report.manifest?.cli?.symbolRemoved;
    if (symbolRemoved !== expectedSymbolRemoved) {
      invalidReasons.push(
        `${label} manifest cli.symbolRemoved must be ${expectedSymbolRemoved} for ${regime} regime`,
      );
    }
  }
  return invalidReasons;
}

function validateCandidateCompressionProvenance(
  report: EvaluationReport,
  expectedRate: number,
): { confirmed: boolean; invalidReasons: string[] } {
  const cc = report.manifest?.corpus?.compression;
  const invalidReasons: string[] = [];
  if (!cc) {
    invalidReasons.push('candidate manifest does not record corpus compression provenance -- is this actually arm B?');
    return { confirmed: false, invalidReasons };
  }
  if (cc.enabled !== true) {
    invalidReasons.push('candidate manifest does not record corpus compression as enabled -- is this actually arm B?');
  }
  if (typeof cc.rate !== 'number' || !Number.isFinite(cc.rate)) {
    invalidReasons.push('candidate manifest compression rate is missing or non-numeric');
  } else if (Math.abs(cc.rate - expectedRate) > 1e-12) {
    invalidReasons.push(`candidate manifest rate ${cc.rate} != --rate ${expectedRate}`);
  }
  if (cc.provider !== 'llmlingua') {
    invalidReasons.push(
      'Paper #2 LLMLingua-2 realism requires compression provider llmlingua; '
      + 'deterministic compression is wiring-only evidence',
    );
  }
  if (cc.modelId !== PAPER2_LLMLINGUA2_MODEL) {
    invalidReasons.push(
      `Paper #2 LLMLingua-2 realism modelId must be ${PAPER2_LLMLINGUA2_MODEL}`,
    );
  }
  if (cc.useLlmLingua2 !== true) {
    invalidReasons.push('Paper #2 LLMLingua-2 realism useLlmLingua2 must be true');
  }
  return { confirmed: invalidReasons.length === 0, invalidReasons };
}

/** Which pre-registered kill condition governs this cell, and whether it fires. */
export function evaluateKillCondition(rate: number, regime: CellRegime, recallCI: MetricCI): KillConditionResult {
  if (!Number.isFinite(rate) || rate <= 0 || rate > 1) {
    throw new Error('rate must be a finite keep-fraction in (0,1]');
  }
  if (regime !== 'real' && regime !== 'ablation') {
    throw new Error('regime must be real or ablation');
  }
  for (const [field, value] of Object.entries(recallCI)) {
    if (field !== 'excludesZero' && (typeof value !== 'number' || !Number.isFinite(value))) {
      throw new Error(`recallCI.${field} must be finite`);
    }
  }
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
  if (!Number.isFinite(input.rate) || input.rate <= 0 || input.rate > 1) {
    throw new Error('invalid compression report input: rate must be a finite keep-fraction in (0,1]');
  }
  if (input.regime !== 'real' && input.regime !== 'ablation') {
    throw new Error('invalid compression report input: regime must be real or ablation');
  }
  const nBoot = input.nBoot ?? 10_000;
  if (!Number.isSafeInteger(nBoot) || nBoot < 1 || nBoot > MAX_BOOTSTRAP_SAMPLES) {
    throw new Error(`invalid compression report input: nBoot must be an integer in [1,${MAX_BOOTSTRAP_SAMPLES}]`);
  }
  const baseline = selectStructural(input.baseline);
  const candidate = selectStructural(input.candidate);
  validateStrategyResults(baseline, 'baseline');
  validateStrategyResults(candidate, 'candidate');
  const taskIdErrors = validateIdenticalTaskIds(baseline, candidate);
  if (taskIdErrors.length > 0) {
    throw new Error(`invalid compression report input: ${taskIdErrors.join('; ')}`);
  }
  const pairs = pairByTask(baseline, candidate);
  if (pairs.length === 0) throw new Error(`no paired tasks between ${baseline.strategy} and ${candidate.strategy}`);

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

  // Both arms must be byte-for-byte compatible on every identity-bearing field
  // except compression configuration, cache key/hit, and generation time.
  const provenance = validateCandidateCompressionProvenance(input.candidate, input.rate);
  const invalidReasons = [
    ...validateCrossArmProvenance(input.baseline, input.candidate, input.rate),
    ...validateRegimeProvenance(input.baseline, input.candidate, input.regime),
  ];
  const warnings = [...invalidReasons];

  let verdict: CellVerdict;
  if (invalidReasons.length > 0) {
    verdict = 'invalid';
  } else if (pairs.length < MIN_PAIRED_TASKS) {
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
    valid: invalidReasons.length === 0,
    invalidReasons,
    compressionConfirmed: provenance.confirmed,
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

function bindCellToRepository(
  report: CompressionCellReport,
  repository: CompressionAggregateCellSpec['repository'],
  baseline: EvaluationReport,
  candidate: EvaluationReport,
): CompressionCellReport {
  const paths = [baseline.corpus, candidate.corpus];
  const mismatched = paths.filter((path) => !nonEmptyString(path) || basename(resolve(path)) !== repository);
  if (mismatched.length === 0) return report;
  const reason = `aggregate cell repository ${repository} does not match baseline/candidate corpus identity`;
  return {
    ...report,
    valid: false,
    compressionConfirmed: false,
    invalidReasons: [...report.invalidReasons, reason],
    warnings: [...report.warnings, reason],
    verdict: 'invalid',
  };
}

/**
 * Recompute every cell in the frozen grid from raw evaluation reports, then apply
 * the pre-registered any-cell kill rule. The loader is injectable only for tests;
 * the CLI always reads the exact paths retained in the aggregate specification.
 */
export function buildCompressionAggregateReport(
  rawSpec: unknown,
  reportLoader: (path: string) => EvaluationReport = loadReport,
): CompressionAggregateReport {
  const spec = parseCompressionAggregateSpec(rawSpec);
  const cells = spec.cells.map((cell) => {
    const baseline = reportLoader(cell.baselinePath);
    const candidate = reportLoader(cell.candidatePath);
    const report = bindCellToRepository(
      buildCompressionCellReport({ baseline, candidate, rate: cell.rate, regime: cell.regime }),
      cell.repository,
      baseline,
      candidate,
    );
    return { ...cell, report };
  });
  const killedCells = cells.filter((cell) => cell.report.verdict === 'killed').map((cell) => cell.id);
  const inconclusiveCells = cells
    .filter((cell) => cell.report.verdict === 'inconclusive')
    .map((cell) => cell.id);
  const invalidCells = cells.filter((cell) => cell.report.verdict === 'invalid').map((cell) => cell.id);

  let verdict: CompressionClaimVerdict;
  if (invalidCells.length > 0) verdict = 'invalid';
  else if (inconclusiveCells.length > 0) verdict = 'inconclusive';
  else if (killedCells.length > 0) verdict = 'debunk';
  else verdict = 'confirm';
  const sortedKilledCells = [...killedCells].sort(bytewiseCompare);
  const expectationMatched = verdict === spec.expectedOutcome
    && sortedKilledCells.length === spec.expectedKilledCells.length
    && sortedKilledCells.every((cell, index) => cell === spec.expectedKilledCells[index]);

  return {
    schemaVersion: 1,
    claimId: spec.claimId,
    aggregation: spec.aggregation,
    expectedOutcome: spec.expectedOutcome,
    expectedKilledCells: spec.expectedKilledCells,
    expectationMatched,
    valid: invalidCells.length === 0 && inconclusiveCells.length === 0,
    cellCount: cells.length,
    killedCells,
    inconclusiveCells,
    invalidCells,
    cells,
    verdict,
  };
}

function fmt(n: number): string {
  return `${n >= 0 ? '+' : ''}${n.toFixed(3)}`;
}

function printText(report: CompressionCellReport): void {
  const tag = report.regime === 'ablation' ? 'ablation' : report.rate <= 0.11 ? '10x' : report.rate <= 0.21 ? '5x' : '2x';
  console.log(`compression arm B (${tag}, ${report.regime}) minus arm A (uncompressed)`);
  console.log(`Verdict: ${report.verdict.toUpperCase()}`);
  if (!report.valid) {
    console.log('\nInvalid input:');
    for (const reason of report.invalidReasons) console.log(`  - ${reason}`);
  }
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

function printAggregateText(report: CompressionAggregateReport): void {
  console.log(`compression claim aggregate (${report.cellCount} frozen cells)`);
  console.log(`Verdict: ${report.verdict.toUpperCase()}`);
  console.log(`Killed cells: ${report.killedCells.length > 0 ? report.killedCells.join(', ') : 'none'}`);
  if (report.inconclusiveCells.length > 0) {
    console.log(`Inconclusive cells: ${report.inconclusiveCells.join(', ')}`);
  }
  if (report.invalidCells.length > 0) console.log(`Invalid cells: ${report.invalidCells.join(', ')}`);
}

/** Exit code: 0 survives, 1 killed, 2 inconclusive/invalid. */
export function cellExitCode(report: CompressionCellReport): number {
  if (report.verdict === 'survives') return 0;
  if (report.verdict === 'killed') return 1;
  return 2;
}

/** A completed confirm/debunk is a successful evaluation; incomplete evidence fails closed. */
export function aggregateExitCode(report: CompressionAggregateReport): number {
  return report.valid && report.expectationMatched ? 0 : 2;
}

function readArgValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
  return value;
}

type CliOptions =
  | { mode: 'cell'; baselinePath: string; candidatePath: string; rate: number; regime: CellRegime; json: boolean }
  | { mode: 'aggregate'; aggregateSpecPath: string; json: boolean };

function parseCli(argv: string[]): CliOptions {
  let baselinePath = '';
  let candidatePath = '';
  let aggregateSpecPath = '';
  let aggregateSpecCount = 0;
  let cellArgumentSeen = false;
  let rate = 0;
  let regime: CellRegime = 'real';
  let json = false;
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--baseline') {
      cellArgumentSeen = true;
      baselinePath = readArgValue(argv, i++, arg);
    } else if (arg === '--candidate') {
      cellArgumentSeen = true;
      candidatePath = readArgValue(argv, i++, arg);
    } else if (arg === '--aggregate-spec') {
      aggregateSpecCount++;
      aggregateSpecPath = readArgValue(argv, i++, arg);
    } else if (arg === '--rate') {
      cellArgumentSeen = true;
      rate = Number(readArgValue(argv, i++, arg));
    } else if (arg === '--regime') {
      cellArgumentSeen = true;
      const r = readArgValue(argv, i++, arg);
      if (r !== 'real' && r !== 'ablation') throw new Error(`--regime must be real|ablation (got: ${r})`);
      regime = r;
    } else if (arg === '--json') json = true;
    else if (arg.startsWith('--')) throw new Error(`Unknown argument: ${arg}`);
    else positional.push(arg);
  }
  if (aggregateSpecPath) {
    if (aggregateSpecCount !== 1 || cellArgumentSeen || positional.length > 0) {
      throw new Error('--aggregate-spec cannot be repeated or combined with per-cell arguments');
    }
    return { mode: 'aggregate', aggregateSpecPath, json };
  }
  baselinePath ||= positional[0] ?? '';
  candidatePath ||= positional[1] ?? '';
  if (!baselinePath || !candidatePath) {
    throw new Error('Usage: npx tsx benchmarks/compression-claim-report.ts --aggregate-spec <frozen-grid.json> [--json]\n  or: npx tsx benchmarks/compression-claim-report.ts --baseline <armA.json> --candidate <armB.json> --rate <0.5|0.2|0.1> --regime <real|ablation> [--json]');
  }
  if (!Number.isFinite(rate) || rate <= 0 || rate > 1) throw new Error(`--rate must be a keep-fraction in (0,1] (0.5=2x,0.2=5x,0.1=10x); got ${rate}`);
  return { mode: 'cell', baselinePath, candidatePath, rate, regime, json };
}

function isMainModule(): boolean {
  return process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
}

if (isMainModule()) {
  try {
    const options = parseCli(process.argv.slice(2));
    if (options.mode === 'aggregate') {
      const report = buildCompressionAggregateReport(
        JSON.parse(readFileSync(options.aggregateSpecPath, 'utf-8')) as unknown,
      );
      if (options.json) console.log(JSON.stringify(report, null, 2));
      else printAggregateText(report);
      process.exit(aggregateExitCode(report));
    }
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
