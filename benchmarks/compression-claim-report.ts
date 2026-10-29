/**
 * Compression-losslessness claim report (Paper #2).
 *
 * Legacy kill diagnostics preserve the frozen historical arithmetic only. A
 * surviving cell is NOT evidence of non-inferiority. New decisions require an
 * explicit schema-v2 --decision-spec with caller-frozen margins and controls;
 * supplying a spec does not establish preregistration or artifact custody.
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
 *   npx tsx benchmarks/compression-claim-report.ts --decision-spec <protocol-v2.json> --json
 */
import { readFileSync } from 'node:fs';
import { basename, isAbsolute, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import type { BenchmarkRunIdentity } from './manifest.js';
import type { EmbeddingCompleteness } from './input-identity.js';
import { pairedDiffCI } from './paired-bootstrap.js';

export type CellRegime = 'real' | 'ablation';
export type CellVerdict = 'killed' | 'survives' | 'inconclusive' | 'invalid';
export type CompressionClaimVerdict = 'debunk' | 'inconclusive' | 'invalid';

interface Metrics { [k: string]: number }
interface EvalResult { taskId: string; metrics: Metrics; details?: { vectorExecution?: unknown } }
interface StrategySummary { strategy: string; metadata?: unknown; results: EvalResult[] }
export interface ReportManifest {
  provenanceStatus?: string;
  identity?: BenchmarkRunIdentity;
  embeddingCompleteness?: EmbeddingCompleteness;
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
      runtimeArtifacts?: unknown;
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
  decisionProtocol: 'historical-kill-diagnostic-v1';
  empiricalClaimMade: false;
  provenanceStatus: 'verified-inputs' | 'historical-unverified' | 'invalid';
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
  decisionProtocol: 'historical-kill-diagnostic-v1';
  empiricalClaimMade: false;
  provenanceStatus: CompressionCellReport['provenanceStatus'];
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

function validateV2Identity(manifest: ReportManifest, label: string): string[] {
  const errors: string[] = [];
  const fail = (field: string) => errors.push(`${label} manifest v2 ${field} is missing or invalid`);
  const digest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
  const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
  const identity = manifest.identity;
  if (!isRecord(identity) || identity.formatVersion !== 2) { fail('identity'); return errors; }
  if (manifest.provenanceStatus !== 'verified-inputs') fail('provenanceStatus');
  if (!digest(identity.datasetSha256)) fail('identity.datasetSha256');
  const snapshot = manifest.corpus?.snapshot;
  if (!isRecord(snapshot) || typeof snapshot.enabled !== 'boolean'
    || (snapshot.enabled ? !digest(identity.snapshotSha256) : identity.snapshotSha256 !== null)) fail('identity.snapshotSha256');
  if (!isRecord(identity.corpus) || !digest(identity.corpus.sha256)
    || !count(identity.corpus.fileCount) || !count(identity.corpus.bytes)) fail('identity.corpus');
  if (!isRecord(identity.implementation)
    || !['sourceSha256', 'runtimeSha256', 'lockfileSha256'].every((key) => digest((identity.implementation as unknown as Record<string, unknown>)[key]))) fail('identity.implementation');
  const indexing = identity.indexing;
  if (!isRecord(indexing) || !count(indexing.maxChunks) || !isRecord(indexing.chunking)
    || !count(indexing.chunking.maxTokens) || !count(indexing.chunking.overlapTokens)
    || !nonEmptyString(indexing.chunking.strategy)
    || !(indexing.chunking.treeSitter === null || typeof indexing.chunking.treeSitter === 'string')
    || !isRecord(indexing.structural) || typeof indexing.structural.disableAstSubprocess !== 'boolean'
    || !nonEmptyString(indexing.structural.python) || !nonEmptyString(indexing.structural.embeddingPython)
    || !isRecord(indexing.embeddingRuntime)
    || !(indexing.embeddingRuntime.modelCachePath === null || nonEmptyString(indexing.embeddingRuntime.modelCachePath))
    || !(indexing.embeddingRuntime.cudaVisibleDevices === null || typeof indexing.embeddingRuntime.cudaVisibleDevices === 'string')
    || !(indexing.embeddingRuntime.gpuTrustRemoteCode === null || typeof indexing.embeddingRuntime.gpuTrustRemoteCode === 'boolean')) fail('identity.indexing');
  const embedding = indexing?.embedding;
  if (!isRecord(embedding) || !['deterministic', 'local', 'gpu'].includes(embedding.regime)
    || !nonEmptyString(embedding.modelId) || !nonEmptyString(embedding.provider)
    || typeof embedding.deterministic !== 'boolean'
    || !(embedding.device === null || typeof embedding.device === 'string')
    || !(embedding.seed === null || typeof embedding.seed === 'string')
    || !isDeepStrictEqual(embedding, manifest.embedding)) fail('identity.indexing.embedding');
  const retrieval = identity.retrieval;
  if (!isRecord(retrieval) || !Number.isSafeInteger(retrieval.depth) || Number(retrieval.depth) < 20
    || !isRecord(retrieval.strategies) || Object.keys(retrieval.strategies).length === 0
    || !count(retrieval.rerankerMaxWorkers) || !count(retrieval.grepBudget) || !count(retrieval.grepRounds)) fail('identity.retrieval');
  if (isRecord(retrieval?.strategies)) {
    for (const config of Object.values(retrieval.strategies)) {
      if (!isRecord(config) || !nonEmptyString(config.baseStrategy) || !nonEmptyString(config.rerankerMode)
        || (config.rerankerMode === 'cross-encoder' && (!nonEmptyString(config.modelId)
          || !count(config.candidateWindow) || !count(config.maxDocChars) || typeof config.fallbackDetected !== 'boolean'))) fail('identity.retrieval.strategies');
    }
  }
  const vectors = manifest.embeddingCompleteness;
  if (!isRecord(vectors) || !(vectors.dimensions === null || (Number.isSafeInteger(vectors.dimensions) && Number(vectors.dimensions) > 0))
    || (vectors.complete === true && vectors.dimensions === null) || !count(vectors.eligibleChunks) || !count(vectors.storedVectors)
    || !count(vectors.missingVectors) || !count(vectors.incompatibleVectors)
    || vectors.storedVectors + vectors.missingVectors !== vectors.eligibleChunks
    || vectors.incompatibleVectors > vectors.storedVectors
    || vectors.complete !== (vectors.eligibleChunks > 0 && vectors.missingVectors === 0 && vectors.incompatibleVectors === 0)) fail('embeddingCompleteness');
  return errors;
}

function reportCompatibilityIdentity(
  report: EvaluationReport,
  label: 'baseline' | 'candidate',
  historicalReplay: boolean,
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
  if (manifest.schemaVersion !== 2 && !(historicalReplay && manifest.schemaVersion === 1)) {
    invalidReasons.push(`${label} manifest schemaVersion must be 2 (v1 requires explicit historical replay)`);
  }
  if (manifest.schemaVersion === 2) invalidReasons.push(...validateV2Identity(manifest, label));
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
        identity: manifest.identity,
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
  historicalReplay: boolean,
): string[] {
  const baselineIdentity = reportCompatibilityIdentity(baseline, 'baseline', historicalReplay);
  const candidateIdentity = reportCompatibilityIdentity(candidate, 'candidate', historicalReplay);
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
  historicalReplay?: boolean;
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
    ...validateCrossArmProvenance(input.baseline, input.candidate, input.rate, input.historicalReplay === true),
    ...validateRegimeProvenance(input.baseline, input.candidate, input.regime),
  ];
  const historical = input.baseline.manifest?.schemaVersion === 1 || input.candidate.manifest?.schemaVersion === 1;
  const warnings = [...invalidReasons, 'Historical kill diagnostic only: survives does not establish acceptable loss or non-inferiority'];
  if (historical && input.historicalReplay) warnings.push('Historical replay: v1 inputs are unverified, not new empirical evidence');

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
    decisionProtocol: 'historical-kill-diagnostic-v1',
    empiricalClaimMade: false,
    provenanceStatus: invalidReasons.length > 0 ? 'invalid' : historical ? 'historical-unverified' : 'verified-inputs',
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
    provenanceStatus: 'invalid',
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
  options: { historicalReplay?: boolean } = {},
): CompressionAggregateReport {
  const spec = parseCompressionAggregateSpec(rawSpec);
  const cells = spec.cells.map((cell) => {
    const baseline = reportLoader(cell.baselinePath);
    const candidate = reportLoader(cell.candidatePath);
    const report = bindCellToRepository(
      buildCompressionCellReport({ baseline, candidate, rate: cell.rate, regime: cell.regime, historicalReplay: options.historicalReplay }),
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
  else verdict = 'inconclusive';
  const sortedKilledCells = [...killedCells].sort(bytewiseCompare);
  const expectationMatched = verdict === spec.expectedOutcome
    && sortedKilledCells.length === spec.expectedKilledCells.length
    && sortedKilledCells.every((cell, index) => cell === spec.expectedKilledCells[index]);

  return {
    schemaVersion: 1,
    decisionProtocol: 'historical-kill-diagnostic-v1',
    empiricalClaimMade: false,
    provenanceStatus: cells.some((cell) => cell.report.provenanceStatus === 'invalid') ? 'invalid'
      : cells.some((cell) => cell.report.provenanceStatus === 'historical-unverified') ? 'historical-unverified' : 'verified-inputs',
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

export type CompressionDecision = 'harmful' | 'acceptably-non-inferior' | 'inconclusive' | 'invalid';

export interface CompressionDecisionSpec {
  schemaVersion: 2;
  kind: 'compression-non-inferiority';
  baselinePath: string;
  candidatePath: string;
  rate: number;
  regime: CellRegime;
  embeddingRegime: 'local' | 'gpu';
  expectedIdentity: BenchmarkRunIdentity;
  taskIds: string[];
  // Absolute Recall@10 loss units; never inferred from the observations.
  nonInferiorityMargin: number;
  minimumPairedTasks: number;
  ci: {
    method: 'paired-percentile-bootstrap';
    confidenceLevel: number;
    resamples: number;
    seedRule: 'paired-diff-values-6dp-v1';
  };
  // Baseline-only sensitivity checks: paired (reference - degraded) Recall@10
  // CI.low must exceed minimumDrop. Treatment harm must not invalidate the assay.
  positiveControls: Array<{
    id: string;
    referenceStrategy: string;
    degradedStrategy: string;
    minimumDrop: number;
  }>;
}

export interface CompressionDecisionReport {
  schemaVersion: 2;
  decisionProtocol: 'compression-non-inferiority-v2';
  empiricalClaimMade: false;
  artifactCustody: 'unverified';
  protocolPreregistration: 'caller-supplied-unverified';
  spec: CompressionDecisionSpec | null;
  valid: boolean;
  invalidReasons: string[];
  pairedTasks: number;
  recallAt10: MetricCI | null;
  positiveControls: Array<{ id: string; passed: boolean; recallAt10: MetricCI }>;
  decision: CompressionDecision;
}

function exactKeys(value: Record<string, unknown>, keys: string[], label: string): void {
  const actual = Object.keys(value).sort();
  if (!isDeepStrictEqual(actual, [...keys].sort())) {
    throw new Error(`${label} must contain exactly: ${keys.join(', ')}`);
  }
}

/** Caller-frozen protocol inputs only; parsing cannot attest when/where they were frozen. */
export function parseCompressionDecisionSpec(value: unknown): CompressionDecisionSpec {
  if (!isRecord(value)) throw new Error('decision spec must be an object');
  exactKeys(value, ['schemaVersion', 'kind', 'baselinePath', 'candidatePath', 'rate', 'regime',
    'embeddingRegime', 'expectedIdentity', 'taskIds', 'nonInferiorityMargin', 'minimumPairedTasks',
    'ci', 'positiveControls'], 'decision spec');
  if (value.schemaVersion !== 2 || value.kind !== 'compression-non-inferiority') {
    throw new Error('decision spec requires schemaVersion 2 and kind compression-non-inferiority');
  }
  if (!nonEmptyString(value.baselinePath) || !nonEmptyString(value.candidatePath)
    || resolve(value.baselinePath) === resolve(value.candidatePath)) {
    throw new Error('decision spec requires distinct baselinePath and candidatePath');
  }
  if (typeof value.rate !== 'number' || !Number.isFinite(value.rate) || value.rate <= 0 || value.rate > 1
    || (value.regime !== 'real' && value.regime !== 'ablation')) {
    throw new Error('decision spec requires rate in (0,1] and regime real|ablation');
  }
  if (value.embeddingRegime !== 'local' && value.embeddingRegime !== 'gpu') {
    throw new Error('decision spec embeddingRegime must explicitly request local or gpu realism');
  }
  if (typeof value.nonInferiorityMargin !== 'number' || !Number.isFinite(value.nonInferiorityMargin)
    || value.nonInferiorityMargin <= 0 || value.nonInferiorityMargin >= 1) {
    throw new Error('decision spec nonInferiorityMargin must be explicit and in (0,1)');
  }
  if (!Number.isSafeInteger(value.minimumPairedTasks) || Number(value.minimumPairedTasks) < 2) {
    throw new Error('decision spec minimumPairedTasks must be an explicit integer >= 2');
  }
  if (!Array.isArray(value.taskIds) || value.taskIds.length < Number(value.minimumPairedTasks)
    || !value.taskIds.every(nonEmptyString) || new Set(value.taskIds).size !== value.taskIds.length) {
    throw new Error('decision spec taskIds must be unique, non-empty and meet minimumPairedTasks');
  }
  if (!isRecord(value.ci)) throw new Error('decision spec ci settings are required');
  exactKeys(value.ci, ['method', 'confidenceLevel', 'resamples', 'seedRule'], 'decision spec ci');
  if (value.ci.method !== 'paired-percentile-bootstrap' || value.ci.seedRule !== 'paired-diff-values-6dp-v1'
    || typeof value.ci.confidenceLevel !== 'number' || !Number.isFinite(value.ci.confidenceLevel)
    || value.ci.confidenceLevel <= 0 || value.ci.confidenceLevel >= 1
    || !Number.isSafeInteger(value.ci.resamples) || Number(value.ci.resamples) < 1000
    || Number(value.ci.resamples) > MAX_BOOTSTRAP_SAMPLES
    || Number(value.ci.resamples) * (1 - value.ci.confidenceLevel) / 2 < 1) {
    throw new Error('decision spec ci requires paired-percentile-bootstrap, explicit confidence in (0,1), '
      + '1000..100000 resamples with >=1 sample per tail, and seedRule paired-diff-values-6dp-v1');
  }
  if (!isRecord(value.expectedIdentity)) throw new Error('decision spec expectedIdentity is required');
  const identity = value.expectedIdentity as unknown as BenchmarkRunIdentity;
  const identityErrors = validateV2Identity({
    identity,
    corpus: { snapshot: { enabled: identity.snapshotSha256 !== null } },
    embedding: identity.indexing?.embedding,
    provenanceStatus: 'verified-inputs',
    embeddingCompleteness: { dimensions: 1, eligibleChunks: 1, storedVectors: 1, missingVectors: 0, incompatibleVectors: 0, complete: true },
  }, 'decision spec expectedIdentity');
  if (identityErrors.length) throw new Error(identityErrors.join('; '));
  if (identity.indexing.embedding.regime !== value.embeddingRegime) {
    throw new Error('decision spec expectedIdentity embedding regime differs from requested realism');
  }
  const strategies = Object.keys(identity.retrieval.strategies);
  if (!strategies.includes('structural') || identity.retrieval.strategies.structural.baseStrategy !== 'structural') {
    throw new Error('decision spec expectedIdentity requires a genuine structural strategy');
  }
  if (!Array.isArray(value.positiveControls) || value.positiveControls.length === 0) {
    throw new Error('decision spec requires at least one baseline positive control');
  }
  const ids = new Set<string>();
  for (const control of value.positiveControls) {
    if (!isRecord(control)) throw new Error('decision spec positive control must be an object');
    exactKeys(control, ['id', 'referenceStrategy', 'degradedStrategy', 'minimumDrop'], 'decision spec positive control');
    if (!nonEmptyString(control.id) || ids.has(control.id)
      || !nonEmptyString(control.referenceStrategy) || !strategies.includes(control.referenceStrategy)
      || !nonEmptyString(control.degradedStrategy) || !strategies.includes(control.degradedStrategy)
      || control.referenceStrategy === control.degradedStrategy
      || typeof control.minimumDrop !== 'number' || !Number.isFinite(control.minimumDrop)
      || control.minimumDrop <= 0 || control.minimumDrop >= 1) {
      throw new Error('decision spec positive controls require unique IDs, distinct pinned strategies and explicit minimumDrop in (0,1)');
    }
    ids.add(control.id);
  }
  return structuredClone(value) as unknown as CompressionDecisionSpec;
}

/** Strict, disjoint boundaries. Equality with the loss margin is inconclusive. */
export function classifyCompressionCI(ci: MetricCI, margin: number): Exclude<CompressionDecision, 'invalid'> {
  if (!Number.isFinite(margin) || margin <= 0 || margin >= 1
    || ![ci.mean, ci.low, ci.high].every(Number.isFinite) || ci.low > ci.high) {
    throw new Error('invalid compression CI or non-inferiority margin');
  }
  if (ci.high < -margin) return 'harmful';
  if (ci.low > -margin) return 'acceptably-non-inferior';
  return 'inconclusive';
}

/**
 * Single-contrast decision, not a simultaneous/multi-cell claim. All control
 * contrasts use the untreated baseline's observations. Hash/config agreement
 * validates consistency only, not custody, intervention validity or preregistration.
 */
function verifiedRuntimeArtifacts(value: unknown, required: string[]): boolean {
  if (!isRecord(value) || value.complete !== true || !isRecord(value.artifacts)) return false;
  const artifacts = value.artifacts;
  if (!required.every(key => isRecord(artifacts[key]) && artifacts[key].status === 'verified')) return false;
  return Object.values(artifacts).every(item => isRecord(item) &&
    ((item.status === 'verified' && typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256)) ||
      (item.status === 'not-applicable' && item.sha256 === null)));
}

export function buildCompressionDecisionReport(
  rawSpec: unknown,
  reportLoader: (path: string) => EvaluationReport = loadReport,
): CompressionDecisionReport {
  const report: CompressionDecisionReport = {
    schemaVersion: 2,
    decisionProtocol: 'compression-non-inferiority-v2',
    empiricalClaimMade: false,
    artifactCustody: 'unverified',
    protocolPreregistration: 'caller-supplied-unverified',
    spec: null, valid: false, invalidReasons: [], pairedTasks: 0, recallAt10: null,
    positiveControls: [], decision: 'invalid',
  };
  try {
    const spec = parseCompressionDecisionSpec(rawSpec);
    report.spec = spec;
    const baseline = reportLoader(spec.baselinePath);
    const candidate = reportLoader(spec.candidatePath);
    report.invalidReasons.push(...validateCrossArmProvenance(baseline, candidate, spec.rate, false),
      ...validateRegimeProvenance(baseline, candidate, spec.regime));
    const strategyNames = Object.keys(spec.expectedIdentity.retrieval.strategies).sort(bytewiseCompare);
    const taskIds = [...spec.taskIds].sort(bytewiseCompare);
    for (const [label, arm] of [['baseline', baseline], ['candidate', candidate]] as const) {
      if (!isDeepStrictEqual(arm.manifest?.identity, spec.expectedIdentity)) {
        report.invalidReasons.push(`${label} content/configuration/source identity does not match decision spec expectedIdentity`);
      }
      const embedding = arm.manifest?.identity?.indexing?.embedding;
      if (!embedding || embedding.regime !== spec.embeddingRegime || embedding.requestedProvider !== spec.embeddingRegime
        || embedding.provider !== spec.embeddingRegime || embedding.deterministic !== false || embedding.modelId === 'deterministic-hash') {
        report.invalidReasons.push(`${label} embedding regime/provider does not satisfy requested ${spec.embeddingRegime} realism`);
      }
      const runtimeRequired = ['model', spec.embeddingRegime === 'gpu' ? 'python' : 'nodeRuntime'];
      if (spec.expectedIdentity.indexing.structural.disableAstSubprocess !== true) runtimeRequired.push('structuralPython');
      if (Object.values(spec.expectedIdentity.retrieval.strategies).some(item => item.rerankerMode === 'cross-encoder')) runtimeRequired.push('reranker', 'nodeRuntime');
      if (!verifiedRuntimeArtifacts(arm.manifest?.identity?.indexing.runtimeArtifacts, runtimeRequired)) {
        report.invalidReasons.push(`${label} external model/runtime artifact identity is unknown or incomplete`);
      }
      if (label === 'candidate' && !verifiedRuntimeArtifacts(arm.manifest?.corpus?.compression?.runtimeArtifacts, ['model', 'python'])) {
        report.invalidReasons.push('candidate compressor artifact/runtime identity is unknown or incomplete');
      }
      if (arm.manifest?.embeddingCompleteness?.complete !== true) {
        report.invalidReasons.push(`${label} requires complete compatible embeddings for empirical eligibility`);
      }
      if (!Array.isArray(arm.strategies) || !isDeepStrictEqual(
        arm.strategies.map((s) => s.strategy).sort(bytewiseCompare), strategyNames,
      )) {
        report.invalidReasons.push(`${label} strategy/configuration set must exactly match decision spec`);
        continue;
      }
      for (const summary of arm.strategies) {
        validateStrategyResults(summary, `${label} ${summary.strategy}`);
        const expected = spec.expectedIdentity.retrieval.strategies[summary.strategy];
        if (!isDeepStrictEqual(summary.metadata, expected) || (expected.rerankerMode === 'cross-encoder' && expected.fallbackDetected !== false)) {
          report.invalidReasons.push(`${label} ${summary.strategy} observed metadata/fallback does not match pinned effective strategy`);
        }
        if (summary.strategy === 'structural' || ['structural', 'hybrid', 'vector'].includes(expected.baseStrategy)) {
          for (const result of summary.results) {
            const execution = result.details?.vectorExecution;
            const dimensions = arm.manifest?.embeddingCompleteness?.dimensions;
            if (!isRecord(execution) || execution.requested !== true || execution.participated !== true || execution.failures !== 0
              || !Number.isSafeInteger(execution.successes) || Number(execution.successes) < 1 || execution.attempts !== execution.successes
              || !Array.isArray(execution.dimensions) || execution.dimensions.length !== execution.successes
              || execution.dimensions.some(dimension => dimension !== dimensions)) {
              report.invalidReasons.push(`${label} ${summary.strategy} task ${result.taskId} lacks successful compatible vector participation`);
            }
          }
        }
        if (!isDeepStrictEqual(summary.results.map((r) => r.taskId).sort(bytewiseCompare), taskIds)) {
          report.invalidReasons.push(`${label} ${summary.strategy} task set must exactly match decision spec`);
        }
      }
    }
    if (report.invalidReasons.length > 0) return report;
    const values = (arm: EvaluationReport, strategy: string) => {
      const results = arm.strategies.find((s) => s.strategy === strategy)!.results;
      const byId = new Map(results.map((r) => [r.taskId, r.metrics.recallAt10]));
      return taskIds.map((id) => byId.get(id)!);
    };
    const ci = (a: number[], b: number[]) => pairedDiffCI(a, b, 'recallAt10', spec.ci.resamples, spec.ci.confidenceLevel);
    report.pairedTasks = taskIds.length;
    report.positiveControls = spec.positiveControls.map((control) => {
      const recallAt10 = ci(values(baseline, control.referenceStrategy), values(baseline, control.degradedStrategy));
      return { id: control.id, passed: recallAt10.low > control.minimumDrop, recallAt10 };
    });
    for (const control of report.positiveControls) {
      if (!control.passed) report.invalidReasons.push(`baseline positive control ${control.id} failed its minimumDrop CI criterion`);
    }
    if (report.invalidReasons.length > 0) return report;
    report.recallAt10 = ci(values(candidate, 'structural'), values(baseline, 'structural'));
    report.valid = true;
    report.decision = classifyCompressionCI(report.recallAt10, spec.nonInferiorityMargin);
  } catch (error) {
    report.invalidReasons.push(error instanceof Error ? error.message : String(error));
  }
  return report;
}

/** 0 = acceptable NI, 1 = harmful, 2 = inconclusive/invalid; never a claim-confirmation code. */
export function decisionExitCode(report: CompressionDecisionReport): number {
  if (report.decision === 'acceptably-non-inferior') return 0;
  if (report.decision === 'harmful') return 1;
  return 2;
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
  console.log('Historical kill diagnostic only; no non-inferiority or new empirical claim');
  console.log(`Provenance: ${report.provenanceStatus}`);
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

/** Only a reproduced historical debunk is successful; survival cannot confirm. */
export function aggregateExitCode(report: CompressionAggregateReport): number {
  return report.valid && report.expectationMatched ? 0 : 2;
}

function readArgValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
  return value;
}

type CliOptions =
  | { mode: 'decision'; decisionSpecPath: string; json: boolean }
  | { mode: 'cell'; baselinePath: string; candidatePath: string; rate: number; regime: CellRegime; json: boolean; historicalReplay: boolean }
  | { mode: 'aggregate'; aggregateSpecPath: string; json: boolean; historicalReplay: boolean };

function parseCli(argv: string[]): CliOptions {
  let baselinePath = '';
  let candidatePath = '';
  let aggregateSpecPath = '';
  let aggregateSpecCount = 0;
  let decisionSpecPath = '';
  let decisionSpecCount = 0;
  let cellArgumentSeen = false;
  let rate = 0;
  let regime: CellRegime = 'real';
  let json = false;
  let historicalReplay = false;
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--baseline') {
      cellArgumentSeen = true;
      baselinePath = readArgValue(argv, i++, arg);
    } else if (arg === '--candidate') {
      cellArgumentSeen = true;
      candidatePath = readArgValue(argv, i++, arg);
    } else if (arg === '--decision-spec') {
      decisionSpecCount++;
      decisionSpecPath = readArgValue(argv, i++, arg);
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
    } else if (arg === '--historical-replay') historicalReplay = true;
    else if (arg === '--json') json = true;
    else if (arg.startsWith('--')) throw new Error(`Unknown argument: ${arg}`);
    else positional.push(arg);
  }
  if (decisionSpecPath) {
    if (decisionSpecCount !== 1 || aggregateSpecCount || cellArgumentSeen || positional.length || historicalReplay) {
      throw new Error('--decision-spec cannot be repeated or combined with legacy/historical arguments');
    }
    return { mode: 'decision', decisionSpecPath, json };
  }
  if (aggregateSpecPath) {
    if (aggregateSpecCount !== 1 || cellArgumentSeen || positional.length > 0) {
      throw new Error('--aggregate-spec cannot be repeated or combined with per-cell arguments');
    }
    return { mode: 'aggregate', aggregateSpecPath, json, historicalReplay };
  }
  baselinePath ||= positional[0] ?? '';
  candidatePath ||= positional[1] ?? '';
  if (!baselinePath || !candidatePath) {
    throw new Error('Usage: npx tsx benchmarks/compression-claim-report.ts --aggregate-spec <frozen-grid.json> [--json]\n  or: npx tsx benchmarks/compression-claim-report.ts --baseline <armA.json> --candidate <armB.json> --rate <0.5|0.2|0.1> --regime <real|ablation> [--json]');
  }
  if (!Number.isFinite(rate) || rate <= 0 || rate > 1) throw new Error(`--rate must be a keep-fraction in (0,1] (0.5=2x,0.2=5x,0.1=10x); got ${rate}`);
  return { mode: 'cell', baselinePath, candidatePath, rate, regime, json, historicalReplay };
}

function isMainModule(): boolean {
  return process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
}

if (isMainModule()) {
  try {
    const options = parseCli(process.argv.slice(2));
    if (options.mode === 'decision') {
      const report = buildCompressionDecisionReport(JSON.parse(readFileSync(options.decisionSpecPath, 'utf-8')) as unknown);
      if (options.json) console.log(JSON.stringify(report, null, 2));
      else {
        console.log(`Compression v2 decision: ${report.decision}`);
        console.log('Empirical claim made: false; custody and protocol preregistration unverified');
        for (const reason of report.invalidReasons) console.log(`  - ${reason}`);
      }
      process.exit(decisionExitCode(report));
    }
    if (options.mode === 'aggregate') {
      const report = buildCompressionAggregateReport(
        JSON.parse(readFileSync(options.aggregateSpecPath, 'utf-8')) as unknown,
        loadReport,
        { historicalReplay: options.historicalReplay },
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
      historicalReplay: options.historicalReplay,
    });
    if (options.json) console.log(JSON.stringify(report, null, 2));
    else printText(report);
    process.exit(cellExitCode(report));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
