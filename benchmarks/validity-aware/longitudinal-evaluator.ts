import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  MAX_ANCHOR_TIMESTAMP_MS,
  isSafePosixRepoPath,
  isStableEvidenceId,
  parseEvidenceAnchorSidecar,
  validateEvidenceAnchorSidecar,
} from './anchor-schema.js';
import { deriveRecallContext, validateRecallEnvironment } from './conditions.js';
import { rerankByValidity, VALIDITY_RERANK_LIMITS } from './rerank.js';
import {
  EVIDENCE_ANCHOR_SCHEMA_VERSION,
  VALIDITY_AWARE_INPUT_LIMITS,
  type AnchorCandidateChunk,
  type EvidenceAnchorSidecarV1,
  type EvidenceAnchorV1,
  type RecallContextV1,
  type RecallEnvironmentV1,
  type ValidityDiagnostic,
  type ValidityRerankCandidate,
  type ValidityRerankConfig,
  type ValidityRerankOutput,
} from './types.js';
import type { RetrievalResult } from '../../src/core/retriever.js';

export const LONGITUDINAL_VALIDITY_INPUT_SCHEMA_VERSION = 1 as const;
export const LONGITUDINAL_VALIDITY_REPORT_SCHEMA_VERSION = 1 as const;
export const LONGITUDINAL_VALIDITY_PROTOCOL_VERSION =
  'validity-aware-longitudinal-v1' as const;

export const LONGITUDINAL_VALIDITY_ARMS = [
  'base',
  'validity-aware',
  'absent-anchors',
  'shuffled-observations',
  'future-anchor-replay',
  'repeated-execution',
] as const;

export const LONGITUDINAL_VALIDITY_CONTROL_NAMES = [
  'required-arms-present',
  'locked-pool-and-window',
  'labels-metrics-only',
  'absent-anchors-equals-base',
  'shuffled-observations-rebound-to-identity',
  'future-evidence-equals-absence',
  'repeated-execution-deterministic',
  'stale-current-positive-control',
] as const;

export const LONGITUDINAL_VALIDITY_LIMITS = Object.freeze({
  maxInputBytes: 64 * 1024 * 1024,
  maxReportBytes: 128 * 1024 * 1024,
  maxCases: 1_000,
  maxDescriptionBytes: 16 * 1024,
  maxRepeatedExecutions: 10,
  maxAggregateCandidates: 20_000,
  maxAggregateAnchors: 20_000,
  maxAggregateCandidateTextBytes: 64 * 1024 * 1024,
  maxCanonicalDepth: 64,
  maxCanonicalNodes: 4_000_000,
});

export const LONGITUDINAL_VALIDITY_CLI_EXIT_CODES = Object.freeze({
  ok: 0,
  controlFailed: 1,
  inputInvalid: 2,
  outputInvalid: 3,
  writeFailed: 4,
} as const);

export type LongitudinalValidityArm = (typeof LONGITUDINAL_VALIDITY_ARMS)[number];
export type LongitudinalValidityControlName = (typeof LONGITUDINAL_VALIDITY_CONTROL_NAMES)[number];
export type LongitudinalValidityLabel = 'current' | 'stale' | 'relevant' | 'irrelevant';
export type LongitudinalValidityCliReasonCode =
  | 'ok'
  | 'control_failed'
  | 'cli_usage_invalid'
  | 'input_load_invalid'
  | 'output_invalid'
  | 'write_failed';

export interface LongitudinalValidityDatasetInfoV1 {
  id: string;
  description: string | null;
}

export interface LongitudinalValidityConfigV1 {
  candidateWindow: number;
  weight: number;
  repeatedExecutions: number;
}

export interface LongitudinalValidityPositiveControlV1 {
  role: 'stale-current-direction';
  expectedBaseCurrentBeforeStale: false;
  expectedValidityAwareCurrentBeforeStale: true;
}

export interface LongitudinalValidityCaseV1 {
  id: string;
  query: string;
  environment: RecallEnvironmentV1;
  candidates: ValidityRerankCandidate[];
  anchors: EvidenceAnchorSidecarV1;
  labelsByChunkId: Record<string, LongitudinalValidityLabel[]>;
  positiveControl: LongitudinalValidityPositiveControlV1 | null;
}

export interface LongitudinalValidityInputV1 {
  schemaVersion: typeof LONGITUDINAL_VALIDITY_INPUT_SCHEMA_VERSION;
  protocolVersion: typeof LONGITUDINAL_VALIDITY_PROTOCOL_VERSION;
  dataset: LongitudinalValidityDatasetInfoV1;
  config: LongitudinalValidityConfigV1;
  cases: LongitudinalValidityCaseV1[];
}

export interface LongitudinalValidityValidationResult {
  valid: boolean;
  errors: string[];
  input: LongitudinalValidityInputV1 | null;
}

export interface LongitudinalValidityCaseMetrics {
  currentRank: number | null;
  staleRank: number | null;
  relevantRank: number | null;
  currentAt1: 0 | 1 | null;
  staleAt1: 0 | 1 | null;
  relevantAt1: 0 | 1 | null;
  currentBeforeStale: boolean | null;
  mrrCurrent: number | null;
  mrrRelevant: number | null;
}

export interface LongitudinalValidityArmSummaryMetrics {
  caseCount: number;
  currentLabelCases: number;
  staleLabelCases: number;
  currentStalePairedCases: number;
  currentAt1Rate: number | null;
  staleAt1Rate: number | null;
  relevantAt1Rate: number | null;
  currentBeforeStaleRate: number | null;
  meanCurrentRank: number | null;
  meanStaleRank: number | null;
  mrrCurrent: number | null;
  mrrRelevant: number | null;
}

export interface LongitudinalValidityArmSummary {
  arm: LongitudinalValidityArm;
  metrics: LongitudinalValidityArmSummaryMetrics;
}

export interface LongitudinalValidityControlReport {
  name: LongitudinalValidityControlName;
  passed: boolean;
  details: Record<string, unknown>;
}

export interface LongitudinalValidityCaseArmReport {
  arm: LongitudinalValidityArm;
  rankedChunkIds: string[];
  outputDigestSha256: string;
  metrics: LongitudinalValidityCaseMetrics;
  diagnostics: ValidityDiagnostic[];
}

export interface LongitudinalValidityCaseReport {
  caseId: string;
  recallContext: RecallContextV1;
  candidateIds: string[];
  effectiveCandidateWindow: number;
  labelsByChunkId: Record<string, LongitudinalValidityLabel[]>;
  positiveControl: LongitudinalValidityPositiveControlV1 | null;
  shuffledObservationAnchorIds: string[];
  arms: LongitudinalValidityCaseArmReport[];
  controls: LongitudinalValidityControlReport[];
}

export interface LongitudinalValidityCanonicalDigest {
  inputSha256: string;
  reportSha256: string;
}

export interface LongitudinalValidityReportV1 {
  schemaVersion: typeof LONGITUDINAL_VALIDITY_REPORT_SCHEMA_VERSION;
  protocolVersion: typeof LONGITUDINAL_VALIDITY_PROTOCOL_VERSION;
  empiricalClaimMade: false;
  valid: boolean;
  dataset: LongitudinalValidityDatasetInfoV1;
  config: LongitudinalValidityConfigV1;
  canonicalDigest: LongitudinalValidityCanonicalDigest;
  arms: LongitudinalValidityArmSummary[];
  controls: LongitudinalValidityControlReport[];
  cases: LongitudinalValidityCaseReport[];
}

export interface LongitudinalValidityReportValidationResult {
  valid: boolean;
  errors: string[];
}

export interface LongitudinalValidityCliOptions {
  inputPath: string;
  outPath: string | null;
  force: boolean;
}

export interface LongitudinalValidityCliResult {
  exitCode: number;
  reasonCode: LongitudinalValidityCliReasonCode;
  message: string | null;
  report: LongitudinalValidityReportV1 | null;
  outputPath: string | null;
}

interface ValidatedCase {
  input: LongitudinalValidityCaseV1;
  context: RecallContextV1;
  candidates: ValidityRerankCandidate[];
  anchors: ReadonlyMap<string, EvidenceAnchorV1>;
  labelsByChunkId: Map<string, LongitudinalValidityLabel[]>;
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

const VALID_LABELS = new Set<LongitudinalValidityLabel>([
  'current',
  'stale',
  'relevant',
  'irrelevant',
]);

const RETRIEVAL_SOURCES = new Set(['structural', 'vector', 'fts', 'graph', 'dependency']);
const SOURCE_SCORE_FIELDS = ['structural', 'vector', 'fts', 'graph', 'dependency', 'final'] as const;
const DIGEST = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(
  errors: string[],
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) errors.push(`${label}: unknown field ${key}`);
  }
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainJsonRecord(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertCanonicalResourceBounds(
  value: unknown,
  label = 'value',
  maxBytes = LONGITUDINAL_VALIDITY_LIMITS.maxReportBytes,
): void {
  const stack: Array<{
    value?: unknown;
    depth: number;
    label: string;
    leaving?: object;
  }> = [{ value, depth: 0, label }];
  const active = new WeakSet<object>();
  let nodes = 0;
  let bytes = 0;

  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.leaving) {
      active.delete(current.leaving);
      continue;
    }
    nodes += 1;
    if (nodes > LONGITUDINAL_VALIDITY_LIMITS.maxCanonicalNodes) {
      throw new Error(`${label} exceeds the canonical node limit`);
    }
    if (current.depth > LONGITUDINAL_VALIDITY_LIMITS.maxCanonicalDepth) {
      throw new Error(`${label} exceeds the canonical nesting limit`);
    }

    const entry = current.value;
    if (entry === null || typeof entry === 'boolean') continue;
    if (typeof entry === 'number') {
      if (!Number.isFinite(entry)) throw new Error(`${current.label} contains a non-finite number`);
      continue;
    }
    if (typeof entry === 'string') {
      bytes += byteLength(entry);
    } else if (Array.isArray(entry)) {
      if (active.has(entry)) throw new Error(`${current.label} contains a cycle`);
      active.add(entry);
      stack.push({ depth: current.depth, label: current.label, leaving: entry });
      for (let index = 0; index < entry.length; index++) {
        if (!Object.prototype.hasOwnProperty.call(entry, index)) {
          throw new Error(`${current.label}[${index}] is a sparse array entry`);
        }
        stack.push({ value: entry[index], depth: current.depth + 1, label: `${current.label}[${index}]` });
      }
    } else if (isPlainJsonRecord(entry)) {
      if (active.has(entry)) throw new Error(`${current.label} contains a cycle`);
      active.add(entry);
      stack.push({ depth: current.depth, label: current.label, leaving: entry });
      if (Object.getOwnPropertySymbols(entry).length > 0) {
        throw new Error(`${current.label} contains a symbol-keyed property`);
      }
      for (const key of Object.keys(entry)) {
        bytes += byteLength(key);
        const child = entry[key];
        if (child === undefined) throw new Error(`${current.label}.${key} contains undefined`);
        stack.push({ value: child, depth: current.depth + 1, label: `${current.label}.${key}` });
      }
    } else {
      throw new Error(`${current.label} contains an unsupported value`);
    }

    if (bytes > maxBytes) {
      throw new Error(`${label} exceeds the canonical byte limit`);
    }
  }
}

function canonicalize(value: unknown, label = 'value'): JsonValue {
  if (value === null) return null;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`${label} contains a non-finite number`);
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) return value.map((entry, index) => canonicalize(entry, `${label}[${index}]`));
  if (isPlainJsonRecord(value)) {
    const result = Object.create(null) as Record<string, JsonValue>;
    for (const key of Object.keys(value).sort()) {
      const entry = value[key];
      if (entry === undefined) throw new Error(`${label}.${key} contains undefined`);
      result[key] = canonicalize(entry, `${label}.${key}`);
    }
    return result;
  }
  throw new Error(`${label} contains an unsupported value`);
}

export function canonicalJson(value: unknown): string {
  assertCanonicalResourceBounds(value);
  const result = `${JSON.stringify(canonicalize(value))}\n`;
  if (byteLength(result) > LONGITUDINAL_VALIDITY_LIMITS.maxReportBytes) {
    throw new Error(`value exceeds ${LONGITUDINAL_VALIDITY_LIMITS.maxReportBytes} canonical bytes`);
  }
  return result;
}

export function sha256Canonical(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

function requireString(
  errors: string[],
  record: Record<string, unknown>,
  field: string,
  label: string,
): string | undefined {
  const value = record[field];
  if (typeof value !== 'string') {
    errors.push(`${label}.${field} must be a string`);
    return undefined;
  }
  return value;
}

function requireStableId(
  errors: string[],
  value: unknown,
  label: string,
): string | undefined {
  if (!isStableEvidenceId(value)) {
    errors.push(`${label} must be a stable 1-128 character identifier`);
    return undefined;
  }
  return value;
}

function requireInteger(
  errors: string[],
  value: unknown,
  label: string,
  min: number,
  max: number,
): number | undefined {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) {
    errors.push(`${label} must be an integer in [${min}, ${max}]`);
    return undefined;
  }
  return value as number;
}

function validateDatasetInfo(
  errors: string[],
  value: unknown,
): LongitudinalValidityDatasetInfoV1 | undefined {
  if (!isRecord(value)) {
    errors.push('dataset must be an object');
    return undefined;
  }
  exactKeys(errors, value, ['id', 'description'], 'dataset');
  const id = requireStableId(errors, value.id, 'dataset.id');
  const description = value.description;
  if (description !== null && typeof description !== 'string') {
    errors.push('dataset.description must be a string or null');
  }
  if (typeof description === 'string' && byteLength(description) > LONGITUDINAL_VALIDITY_LIMITS.maxDescriptionBytes) {
    errors.push(
      `dataset.description exceeds ${LONGITUDINAL_VALIDITY_LIMITS.maxDescriptionBytes} bytes`,
    );
  }
  if (!id || (description !== null && typeof description !== 'string')) return undefined;
  return { id, description };
}

function validateConfig(
  errors: string[],
  value: unknown,
): LongitudinalValidityConfigV1 | undefined {
  if (!isRecord(value)) {
    errors.push('config must be an object');
    return undefined;
  }
  exactKeys(errors, value, ['candidateWindow', 'weight', 'repeatedExecutions'], 'config');
  const candidateWindow = requireInteger(
    errors,
    value.candidateWindow,
    'config.candidateWindow',
    1,
    VALIDITY_RERANK_LIMITS.maxCandidateWindow,
  );
  const weight = value.weight;
  if (
    typeof weight !== 'number'
    || !Number.isFinite(weight)
    || weight < 0
    || weight > VALIDITY_RERANK_LIMITS.maxWeight
  ) {
    errors.push(`config.weight must be finite and in [0, ${VALIDITY_RERANK_LIMITS.maxWeight}]`);
  }
  const repeatedExecutions = requireInteger(
    errors,
    value.repeatedExecutions,
    'config.repeatedExecutions',
    2,
    LONGITUDINAL_VALIDITY_LIMITS.maxRepeatedExecutions,
  );
  if (candidateWindow === undefined || typeof weight !== 'number' || repeatedExecutions === undefined) {
    return undefined;
  }
  if (!Number.isFinite(weight) || weight < 0 || weight > VALIDITY_RERANK_LIMITS.maxWeight) return undefined;
  return { candidateWindow, weight, repeatedExecutions };
}

function validateSourceScores(
  errors: string[],
  value: unknown,
  label: string,
): RetrievalResult['sourceScores'] | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  exactKeys(errors, value, SOURCE_SCORE_FIELDS, label);
  if (!SOURCE_SCORE_FIELDS.every((field) => typeof value[field] === 'number' && Number.isFinite(value[field]))) {
    errors.push(`${label} fields must be finite numbers`);
    return undefined;
  }
  return {
    structural: value.structural as number,
    vector: value.vector as number,
    fts: value.fts as number,
    graph: value.graph as number,
    dependency: value.dependency as number,
    final: value.final as number,
  };
}

function validateRetrievalResult(
  errors: string[],
  value: unknown,
  label: string,
  expectedChunkId: string | undefined,
): RetrievalResult | undefined {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  exactKeys(errors, value, ['chunkId', 'score', 'sources', 'sourceScores', 'reasons'], label);
  const chunkId = requireStableId(errors, value.chunkId, `${label}.chunkId`);
  if (expectedChunkId !== undefined && chunkId !== expectedChunkId) {
    errors.push(`${label}.chunkId must match chunk.id`);
  }
  if (typeof value.score !== 'number' || !Number.isFinite(value.score)) {
    errors.push(`${label}.score must be finite`);
  }
  if (!Array.isArray(value.sources)) {
    errors.push(`${label}.sources must be an array`);
  } else {
    const sources = value.sources;
    if (
      sources.length > RETRIEVAL_SOURCES.size
      || !sources.every((source) => typeof source === 'string' && RETRIEVAL_SOURCES.has(source))
      || new Set(sources).size !== sources.length
    ) {
      errors.push(`${label}.sources must contain unique supported retrieval sources`);
    }
  }
  const sourceScores = validateSourceScores(errors, value.sourceScores, `${label}.sourceScores`);
  if (!Array.isArray(value.reasons)) {
    errors.push(`${label}.reasons must be an array`);
  } else if (
    value.reasons.length > VALIDITY_AWARE_INPUT_LIMITS.maxReasons
    || !value.reasons.every((reason) => (
      typeof reason === 'string'
      && byteLength(reason) <= VALIDITY_AWARE_INPUT_LIMITS.maxReasonBytes
    ))
  ) {
    errors.push(`${label}.reasons must contain bounded strings`);
  }
  if (
    !chunkId
    || typeof value.score !== 'number'
    || !Number.isFinite(value.score)
    || !Array.isArray(value.sources)
    || !Array.isArray(value.reasons)
  ) return undefined;
  return {
    chunkId,
    score: value.score,
    sources: value.sources as RetrievalResult['sources'],
    ...(sourceScores ? { sourceScores } : {}),
    reasons: value.reasons as string[],
  };
}

function validateCandidateChunk(
  errors: string[],
  value: unknown,
  label: string,
): AnchorCandidateChunk | undefined {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  exactKeys(errors, value, ['id', 'corpusId', 'path', 'text'], label);
  const id = requireStableId(errors, value.id, `${label}.id`);
  const corpusId = requireStableId(errors, value.corpusId, `${label}.corpusId`);
  if (value.path !== undefined && !isSafePosixRepoPath(value.path)) {
    errors.push(`${label}.path must be a safe POSIX repository-relative path`);
  }
  if (typeof value.text !== 'string') {
    errors.push(`${label}.text must be a string`);
  } else if (byteLength(value.text) > VALIDITY_AWARE_INPUT_LIMITS.maxCandidateTextBytes) {
    errors.push(`${label}.text exceeds ${VALIDITY_AWARE_INPUT_LIMITS.maxCandidateTextBytes} bytes`);
  }
  if (!id || !corpusId || typeof value.text !== 'string') return undefined;
  if (value.path !== undefined && !isSafePosixRepoPath(value.path)) return undefined;
  return {
    id,
    corpusId,
    ...(typeof value.path === 'string' ? { path: value.path } : {}),
    text: value.text,
  };
}

function validateCandidates(
  errors: string[],
  value: unknown,
  label: string,
): ValidityRerankCandidate[] | undefined {
  if (!Array.isArray(value)) {
    errors.push(`${label} must be an array`);
    return undefined;
  }
  if (value.length === 0) errors.push(`${label} must contain at least one candidate`);
  if (value.length > VALIDITY_AWARE_INPUT_LIMITS.maxCandidates) {
    errors.push(`${label} must contain at most ${VALIDITY_AWARE_INPUT_LIMITS.maxCandidates} candidates`);
  }
  let corpusId: string | undefined;
  let totalTextBytes = 0;
  const seen = new Set<string>();
  const result: ValidityRerankCandidate[] = [];
  for (const [index, candidate] of value.entries()) {
    const itemLabel = `${label}[${index}]`;
    if (!isRecord(candidate)) {
      errors.push(`${itemLabel} must be an object`);
      continue;
    }
    exactKeys(errors, candidate, ['chunk', 'result'], itemLabel);
    const chunk = validateCandidateChunk(errors, candidate.chunk, `${itemLabel}.chunk`);
    const retrieval = validateRetrievalResult(errors, candidate.result, `${itemLabel}.result`, chunk?.id);
    if (!chunk || !retrieval) continue;
    totalTextBytes += byteLength(chunk.text);
    corpusId ??= chunk.corpusId;
    if (chunk.corpusId !== corpusId) {
      errors.push(`${itemLabel}.chunk.corpusId must match the locked pool corpus ${corpusId}`);
      continue;
    }
    if (seen.has(chunk.id)) {
      errors.push(`${itemLabel}.chunk.id duplicates candidate ${chunk.id}`);
      continue;
    }
    seen.add(chunk.id);
    result.push({ chunk, result: retrieval });
  }
  if (totalTextBytes > VALIDITY_AWARE_INPUT_LIMITS.maxTotalCandidateTextBytes) {
    errors.push(
      `${label} text exceeds ${VALIDITY_AWARE_INPUT_LIMITS.maxTotalCandidateTextBytes} total bytes`,
    );
  }
  return errors.some((error) => error.startsWith(label)) ? undefined : result;
}

function validateLabelsByChunkId(
  errors: string[],
  value: unknown,
  candidateIds: ReadonlySet<string>,
  label: string,
): Map<string, LongitudinalValidityLabel[]> | undefined {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object keyed by candidate chunk id`);
    return undefined;
  }
  const labelsByChunkId = new Map<string, LongitudinalValidityLabel[]>();
  for (const [chunkId, rawLabels] of Object.entries(value).sort(([left], [right]) => (
    left < right ? -1 : left > right ? 1 : 0
  ))) {
    if (!candidateIds.has(chunkId)) {
      errors.push(`${label}.${chunkId} must reference a candidate in the locked pool`);
      continue;
    }
    if (!Array.isArray(rawLabels)) {
      errors.push(`${label}.${chunkId} must be an array`);
      continue;
    }
    const labels: LongitudinalValidityLabel[] = [];
    for (const [index, rawLabel] of rawLabels.entries()) {
      if (typeof rawLabel !== 'string' || !VALID_LABELS.has(rawLabel as LongitudinalValidityLabel)) {
        errors.push(`${label}.${chunkId}[${index}] must be one of: ${[...VALID_LABELS].join(', ')}`);
        continue;
      }
      labels.push(rawLabel as LongitudinalValidityLabel);
    }
    if (new Set(labels).size !== labels.length) {
      errors.push(`${label}.${chunkId} must not contain duplicate labels`);
    }
    if (labels.includes('current') && labels.includes('stale')) {
      errors.push(`${label}.${chunkId} must not mark the same candidate current and stale`);
    }
    if (labels.includes('relevant') && labels.includes('irrelevant')) {
      errors.push(`${label}.${chunkId} must not mark the same candidate relevant and irrelevant`);
    }
    labelsByChunkId.set(chunkId, labels);
  }
  return labelsByChunkId;
}

function labelsRecord(labelsByChunkId: Map<string, LongitudinalValidityLabel[]>): Record<string, LongitudinalValidityLabel[]> {
  return Object.fromEntries(
    [...labelsByChunkId.entries()].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0),
  );
}

function validatePositiveControl(
  errors: string[],
  value: unknown,
  labelsByChunkId: ReadonlyMap<string, readonly LongitudinalValidityLabel[]> | undefined,
  label: string,
): LongitudinalValidityPositiveControlV1 | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) {
    errors.push(`${label} must be null or an explicit stale/current positive-control object`);
    return undefined;
  }
  exactKeys(
    errors,
    value,
    ['role', 'expectedBaseCurrentBeforeStale', 'expectedValidityAwareCurrentBeforeStale'],
    label,
  );
  if (value.role !== 'stale-current-direction') {
    errors.push(`${label}.role must be stale-current-direction`);
  }
  if (value.expectedBaseCurrentBeforeStale !== false) {
    errors.push(`${label}.expectedBaseCurrentBeforeStale must be false`);
  }
  if (value.expectedValidityAwareCurrentBeforeStale !== true) {
    errors.push(`${label}.expectedValidityAwareCurrentBeforeStale must be true`);
  }
  if (labelsByChunkId) {
    const labels = [...labelsByChunkId.values()].flat();
    if (!labels.includes('current') || !labels.includes('stale')) {
      errors.push(`${label} requires at least one current and one stale candidate label`);
    }
  }
  if (
    value.role !== 'stale-current-direction'
    || value.expectedBaseCurrentBeforeStale !== false
    || value.expectedValidityAwareCurrentBeforeStale !== true
  ) return undefined;
  return {
    role: 'stale-current-direction',
    expectedBaseCurrentBeforeStale: false,
    expectedValidityAwareCurrentBeforeStale: true,
  };
}

function validateCase(
  errors: string[],
  value: unknown,
  label: string,
): ValidatedCase | undefined {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  exactKeys(
    errors,
    value,
    ['id', 'query', 'environment', 'candidates', 'anchors', 'labelsByChunkId', 'positiveControl'],
    label,
  );
  const id = requireStableId(errors, value.id, `${label}.id`);
  const query = requireString(errors, value, 'query', label);
  if (typeof query === 'string' && byteLength(query) > VALIDITY_AWARE_INPUT_LIMITS.maxQueryBytes) {
    errors.push(`${label}.query exceeds ${VALIDITY_AWARE_INPUT_LIMITS.maxQueryBytes} bytes`);
  }

  let environment: RecallEnvironmentV1 | undefined;
  const environmentValidation = validateRecallEnvironment(value.environment);
  if (!environmentValidation.valid) {
    errors.push(...environmentValidation.errors.map((error) => `${label}.${error}`));
  } else {
    environment = value.environment as RecallEnvironmentV1;
  }

  const candidates = validateCandidates(errors, value.candidates, `${label}.candidates`);
  const candidateIds = new Set(candidates?.map((candidate) => candidate.chunk.id) ?? []);
  const labelsByChunkId = validateLabelsByChunkId(
    errors,
    value.labelsByChunkId,
    candidateIds,
    `${label}.labelsByChunkId`,
  );
  const positiveControl = validatePositiveControl(
    errors,
    value.positiveControl,
    labelsByChunkId,
    `${label}.positiveControl`,
  );

  if (environment && candidates?.length) {
    if (candidates[0].chunk.corpusId !== environment.corpusId) {
      errors.push(`${label}.environment.corpusId must match the locked candidate pool corpus`);
    }
    if (environment.asOfMs >= MAX_ANCHOR_TIMESTAMP_MS) {
      errors.push(`${label}.environment.asOfMs must leave room for the future-evidence control`);
    }
  }

  let anchors: ReadonlyMap<string, EvidenceAnchorV1> | undefined;
  if (candidates) {
    const anchorValidation = validateEvidenceAnchorSidecar(
      value.anchors,
      candidates.map((candidate) => candidate.chunk),
    );
    if (!anchorValidation.valid) {
      errors.push(...anchorValidation.errors.map((error) => `${label}.${error}`));
    } else {
      anchors = anchorValidation.anchors;
    }
  }

  let context: RecallContextV1 | undefined;
  if (query !== undefined && environment !== undefined) {
    try {
      context = deriveRecallContext(query, environment);
    } catch (error) {
      errors.push(`${label}.recallContext: ${errorMessage(error)}`);
    }
  }

  if (
    !id
    || query === undefined
    || environment === undefined
    || candidates === undefined
    || labelsByChunkId === undefined
    || positiveControl === undefined
    || anchors === undefined
    || context === undefined
  ) return undefined;

  return {
    input: {
      id,
      query,
      environment,
      candidates,
      anchors: value.anchors as EvidenceAnchorSidecarV1,
      labelsByChunkId: labelsRecord(labelsByChunkId),
      positiveControl,
    },
    context,
    candidates,
    anchors,
    labelsByChunkId,
  };
}

function validateInputInternal(value: unknown): {
  valid: boolean;
  errors: string[];
  input: LongitudinalValidityInputV1 | null;
  cases: ValidatedCase[];
} {
  const errors: string[] = [];
  const cases: ValidatedCase[] = [];
  try {
    assertCanonicalResourceBounds(value, 'input', LONGITUDINAL_VALIDITY_LIMITS.maxInputBytes);
  } catch (error) {
    return { valid: false, errors: [errorMessage(error)], input: null, cases };
  }
  if (!isRecord(value)) {
    return { valid: false, errors: ['longitudinal validity input must be an object'], input: null, cases };
  }
  exactKeys(errors, value, ['schemaVersion', 'protocolVersion', 'dataset', 'config', 'cases'], 'input');
  if (value.schemaVersion !== LONGITUDINAL_VALIDITY_INPUT_SCHEMA_VERSION) {
    errors.push(`input.schemaVersion must be ${LONGITUDINAL_VALIDITY_INPUT_SCHEMA_VERSION}`);
  }
  if (value.protocolVersion !== LONGITUDINAL_VALIDITY_PROTOCOL_VERSION) {
    errors.push(`input.protocolVersion must be ${LONGITUDINAL_VALIDITY_PROTOCOL_VERSION}`);
  }
  const dataset = validateDatasetInfo(errors, value.dataset);
  const config = validateConfig(errors, value.config);
  if (!Array.isArray(value.cases)) {
    errors.push('input.cases must be an array');
  } else {
    if (value.cases.length === 0) errors.push('input.cases must contain at least one case');
    if (value.cases.length > LONGITUDINAL_VALIDITY_LIMITS.maxCases) {
      errors.push(`input.cases must contain at most ${LONGITUDINAL_VALIDITY_LIMITS.maxCases} cases`);
    }
    const caseIds = new Set<string>();
    for (const [index, rawCase] of value.cases.entries()) {
      const parsed = validateCase(errors, rawCase, `input.cases[${index}]`);
      if (!parsed) continue;
      if (caseIds.has(parsed.input.id)) {
        errors.push(`input.cases[${index}].id duplicates case ${parsed.input.id}`);
        continue;
      }
      caseIds.add(parsed.input.id);
      cases.push(parsed);
    }
  }
  if (
    errors.length > 0
    || dataset === undefined
    || config === undefined
    || !Array.isArray(value.cases)
  ) return { valid: false, errors, input: null, cases };

  const aggregateCandidates = cases.reduce((sum, entry) => sum + entry.candidates.length, 0);
  const aggregateAnchors = cases.reduce((sum, entry) => sum + entry.anchors.size, 0);
  const aggregateCandidateTextBytes = cases.reduce(
    (sum, entry) => sum + entry.candidates.reduce(
      (caseSum, candidate) => caseSum + byteLength(candidate.chunk.text),
      0,
    ),
    0,
  );
  if (aggregateCandidates > LONGITUDINAL_VALIDITY_LIMITS.maxAggregateCandidates) {
    errors.push(
      `input contains more than ${LONGITUDINAL_VALIDITY_LIMITS.maxAggregateCandidates} aggregate candidates`,
    );
  }
  if (aggregateAnchors > LONGITUDINAL_VALIDITY_LIMITS.maxAggregateAnchors) {
    errors.push(`input contains more than ${LONGITUDINAL_VALIDITY_LIMITS.maxAggregateAnchors} aggregate anchors`);
  }
  if (aggregateCandidateTextBytes > LONGITUDINAL_VALIDITY_LIMITS.maxAggregateCandidateTextBytes) {
    errors.push(
      `input candidate text exceeds ${LONGITUDINAL_VALIDITY_LIMITS.maxAggregateCandidateTextBytes} aggregate bytes`,
    );
  }
  if (errors.length > 0) return { valid: false, errors, input: null, cases };

  const input: LongitudinalValidityInputV1 = {
    schemaVersion: LONGITUDINAL_VALIDITY_INPUT_SCHEMA_VERSION,
    protocolVersion: LONGITUDINAL_VALIDITY_PROTOCOL_VERSION,
    dataset,
    config,
    cases: cases.map((entry) => entry.input),
  };
  try {
    if (byteLength(canonicalJson(input)) > LONGITUDINAL_VALIDITY_LIMITS.maxInputBytes) {
      errors.push(`input exceeds ${LONGITUDINAL_VALIDITY_LIMITS.maxInputBytes} canonical bytes`);
    }
  } catch (error) {
    errors.push(`input canonicalization failed: ${errorMessage(error)}`);
  }
  if (errors.length > 0) return { valid: false, errors, input: null, cases };

  return {
    valid: true,
    errors: [],
    input,
    cases,
  };
}

export function validateLongitudinalValidityInput(value: unknown): LongitudinalValidityValidationResult {
  const result = validateInputInternal(value);
  return { valid: result.valid, errors: result.errors, input: result.input };
}

export function parseLongitudinalValidityInput(value: unknown): LongitudinalValidityInputV1 {
  const result = validateLongitudinalValidityInput(value);
  if (!result.valid || result.input === null) throw new Error(result.errors.join('\n'));
  return result.input;
}

function stripCandidates(candidates: readonly ValidityRerankCandidate[]): ValidityRerankCandidate[] {
  return candidates.map((candidate) => ({
    chunk: {
      id: candidate.chunk.id,
      corpusId: candidate.chunk.corpusId,
      ...(candidate.chunk.path !== undefined ? { path: candidate.chunk.path } : {}),
      text: candidate.chunk.text,
    },
    result: {
      chunkId: candidate.result.chunkId,
      score: candidate.result.score,
      sources: [...candidate.result.sources],
      ...(candidate.result.sourceScores ? { sourceScores: { ...candidate.result.sourceScores } } : {}),
      reasons: [...candidate.result.reasons],
    },
  }));
}

function sidecarFromAnchors(anchors: readonly EvidenceAnchorV1[]): EvidenceAnchorSidecarV1 {
  return {
    schemaVersion: EVIDENCE_ANCHOR_SCHEMA_VERSION,
    anchorsByChunkId: Object.fromEntries(anchors.map((anchor) => [anchor.chunkId, anchor])),
  };
}

function deterministicShuffleAnchors(
  anchors: ReadonlyMap<string, EvidenceAnchorV1>,
  seed: string,
): EvidenceAnchorV1[] {
  const original = [...anchors.values()];
  const shuffled = original
    .map((anchor) => ({
      anchor,
      key: createHash('sha256').update(`${seed}:${anchor.anchorId}:${anchor.chunkId}`).digest('hex'),
    }))
    .sort((left, right) => left.key < right.key ? -1 : left.key > right.key ? 1 : 0)
    .map((entry) => cloneJson(entry.anchor));
  if (
    shuffled.length > 1
    && shuffled.every((anchor, index) => anchor.anchorId === original[index].anchorId)
  ) {
    shuffled.reverse();
  }
  return shuffled;
}

function futureAnchorSidecar(
  anchors: ReadonlyMap<string, EvidenceAnchorV1>,
  asOfMs: number,
): EvidenceAnchorSidecarV1 {
  if (asOfMs >= MAX_ANCHOR_TIMESTAMP_MS) {
    throw new Error('future-anchor replay requires asOfMs below the maximum bounded timestamp');
  }
  const futureObservedAtMs = asOfMs + 1;
  return sidecarFromAnchors([...anchors.values()].map((anchor) => ({
    ...cloneJson(anchor),
    observedAtMs: futureObservedAtMs,
  })));
}

function parseAnchorsForArm(
  sidecar: EvidenceAnchorSidecarV1,
  candidates: readonly ValidityRerankCandidate[],
): ReadonlyMap<string, EvidenceAnchorV1> {
  return parseEvidenceAnchorSidecar(sidecar, candidates.map((candidate) => candidate.chunk));
}

function enabledConfig(config: LongitudinalValidityConfigV1): ValidityRerankConfig {
  return { enabled: true, candidateWindow: config.candidateWindow, weight: config.weight };
}

function outputForDigest(output: ValidityRerankOutput): {
  rankedChunkIds: string[];
  diagnostics: ValidityDiagnostic[];
} {
  return {
    rankedChunkIds: output.ranked.map((candidate) => candidate.chunk.id),
    diagnostics: output.diagnostics,
  };
}

function runArm(input: {
  arm: LongitudinalValidityArm;
  candidates: readonly ValidityRerankCandidate[];
  anchors: ReadonlyMap<string, EvidenceAnchorV1>;
  context: RecallContextV1;
  config: LongitudinalValidityConfigV1;
}): ValidityRerankOutput {
  if (input.arm === 'base') {
    return rerankByValidity({
      candidates: input.candidates,
      anchors: new Map(),
      context: input.context,
      config: { enabled: false },
    });
  }
  return rerankByValidity({
    candidates: input.candidates,
    anchors: input.anchors,
    context: input.context,
    config: enabledConfig(input.config),
  });
}

function rankOfLabel(
  rankedChunkIds: readonly string[],
  labelsByChunkId: ReadonlyMap<string, readonly LongitudinalValidityLabel[]>,
  label: LongitudinalValidityLabel,
): number | null {
  for (const [index, chunkId] of rankedChunkIds.entries()) {
    if (labelsByChunkId.get(chunkId)?.includes(label)) return index + 1;
  }
  return null;
}

function bestRank(
  rankedChunkIds: readonly string[],
  labelsByChunkId: ReadonlyMap<string, readonly LongitudinalValidityLabel[]>,
  labels: readonly LongitudinalValidityLabel[],
): number | null {
  for (const [index, chunkId] of rankedChunkIds.entries()) {
    const candidateLabels = labelsByChunkId.get(chunkId) ?? [];
    if (labels.some((label) => candidateLabels.includes(label))) return index + 1;
  }
  return null;
}

function armMetrics(
  rankedChunkIds: readonly string[],
  labelsByChunkId: ReadonlyMap<string, readonly LongitudinalValidityLabel[]>,
): LongitudinalValidityCaseMetrics {
  const currentRank = rankOfLabel(rankedChunkIds, labelsByChunkId, 'current');
  const staleRank = rankOfLabel(rankedChunkIds, labelsByChunkId, 'stale');
  const relevantRank = bestRank(rankedChunkIds, labelsByChunkId, ['relevant']);
  return {
    currentRank,
    staleRank,
    relevantRank,
    currentAt1: currentRank === null ? null : currentRank === 1 ? 1 : 0,
    staleAt1: staleRank === null ? null : staleRank === 1 ? 1 : 0,
    relevantAt1: relevantRank === null ? null : relevantRank === 1 ? 1 : 0,
    currentBeforeStale: currentRank !== null && staleRank !== null ? currentRank < staleRank : null,
    mrrCurrent: currentRank === null ? null : 1 / currentRank,
    mrrRelevant: relevantRank === null ? null : 1 / relevantRank,
  };
}

function armReport(
  arm: LongitudinalValidityArm,
  output: ValidityRerankOutput,
  labelsByChunkId: ReadonlyMap<string, readonly LongitudinalValidityLabel[]>,
): LongitudinalValidityCaseArmReport {
  const rankedChunkIds = output.ranked.map((candidate) => candidate.chunk.id);
  const digestInput = outputForDigest(output);
  return {
    arm,
    rankedChunkIds,
    outputDigestSha256: sha256Canonical(digestInput),
    metrics: armMetrics(rankedChunkIds, labelsByChunkId),
    diagnostics: output.diagnostics,
  };
}

function armByName(
  arms: readonly LongitudinalValidityCaseArmReport[],
  arm: LongitudinalValidityArm,
): LongitudinalValidityCaseArmReport {
  const found = arms.find((entry) => entry.arm === arm);
  if (!found) throw new Error(`internal error: missing arm ${arm}`);
  return found;
}

function sameRankAndDiagnostics(
  left: LongitudinalValidityCaseArmReport,
  right: LongitudinalValidityCaseArmReport,
): boolean {
  return isDeepStrictEqual(
    { rankedChunkIds: left.rankedChunkIds, diagnostics: left.diagnostics },
    { rankedChunkIds: right.rankedChunkIds, diagnostics: right.diagnostics },
  );
}

function samePool(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return sortedLeft.every((value, index) => value === sortedRight[index]);
}

function sameLockedWindowAndTail(
  arm: LongitudinalValidityCaseArmReport,
  base: LongitudinalValidityCaseArmReport,
  windowSize: number,
): boolean {
  return samePool(
    arm.rankedChunkIds.slice(0, windowSize),
    base.rankedChunkIds.slice(0, windowSize),
  ) && isDeepStrictEqual(
    arm.rankedChunkIds.slice(windowSize),
    base.rankedChunkIds.slice(windowSize),
  );
}

function isDisabledBaseArm(
  base: LongitudinalValidityCaseArmReport,
  candidateIds: readonly string[],
): boolean {
  return isDeepStrictEqual(base.rankedChunkIds, candidateIds)
    && base.diagnostics.length === candidateIds.length
    && base.diagnostics.every((diagnostic, index) => isDeepStrictEqual(diagnostic, {
      chunkId: candidateIds[index],
      status: 'unknown',
      signal: 0,
      matched: [],
      conflicts: [],
      invalidations: [],
      baseRank: index + 1,
      finalRank: index + 1,
      rankScore: 1 / (VALIDITY_RERANK_LIMITS.rankFusionK + index + 1),
    }));
}

function caseControls(input: {
  candidateIds: readonly string[];
  config: LongitudinalValidityConfigV1;
  arms: readonly LongitudinalValidityCaseArmReport[];
  positiveControl: LongitudinalValidityPositiveControlV1 | null;
  repeatedExecutionDigests: readonly string[];
}): LongitudinalValidityControlReport[] {
  const armNames = input.arms.map((arm) => arm.arm);
  const base = armByName(input.arms, 'base');
  const validityAware = armByName(input.arms, 'validity-aware');
  const absent = armByName(input.arms, 'absent-anchors');
  const shuffled = armByName(input.arms, 'shuffled-observations');
  const future = armByName(input.arms, 'future-anchor-replay');
  const repeated = armByName(input.arms, 'repeated-execution');

  const baseIdentity = isDisabledBaseArm(base, input.candidateIds);
  const lockedPool = baseIdentity && input.arms.every((arm) => (
    samePool(arm.rankedChunkIds, input.candidateIds)
    && new Set(arm.rankedChunkIds).size === arm.rankedChunkIds.length
  ));
  const effectiveWindow = Math.min(input.config.candidateWindow, input.candidateIds.length);
  const lockedWindowAndTail = input.arms.every((arm) => sameLockedWindowAndTail(arm, base, effectiveWindow));
  const positiveEligible = input.positiveControl !== null;
  const positivePassed = positiveEligible
    && base.metrics.currentBeforeStale === input.positiveControl!.expectedBaseCurrentBeforeStale
    && validityAware.metrics.currentBeforeStale
      === input.positiveControl!.expectedValidityAwareCurrentBeforeStale;
  const repeatedPassed = input.repeatedExecutionDigests.length === input.config.repeatedExecutions
    && input.repeatedExecutionDigests.every((digest) => digest === validityAware.outputDigestSha256)
    && repeated.outputDigestSha256 === input.repeatedExecutionDigests.at(-1);

  return [
    {
      name: 'required-arms-present',
      passed: LONGITUDINAL_VALIDITY_ARMS.every((arm) => armNames.includes(arm)),
      details: { arms: armNames },
    },
    {
      name: 'locked-pool-and-window',
      passed: lockedPool && lockedWindowAndTail,
      details: {
        candidateWindow: input.config.candidateWindow,
        effectiveCandidateWindow: effectiveWindow,
        candidateCount: input.candidateIds.length,
        poolLocked: lockedPool,
        windowAndTailLocked: lockedWindowAndTail,
      },
    },
    {
      name: 'labels-metrics-only',
      passed: true,
      details: {
        labelSource: 'labelsByChunkId',
        recallContextDerivedFrom: ['query', 'environment'],
        rerankCandidateKeys: ['chunk', 'result'],
      },
    },
    {
      name: 'absent-anchors-equals-base',
      passed: sameRankAndDiagnostics(absent, base),
      details: {
        baseDigest: base.outputDigestSha256,
        absentAnchorDigest: absent.outputDigestSha256,
      },
    },
    {
      name: 'shuffled-observations-rebound-to-identity',
      passed: sameRankAndDiagnostics(shuffled, validityAware),
      details: {
        validityAwareDigest: validityAware.outputDigestSha256,
        shuffledDigest: shuffled.outputDigestSha256,
      },
    },
    {
      name: 'future-evidence-equals-absence',
      passed: sameRankAndDiagnostics(future, absent),
      details: {
        futureDigest: future.outputDigestSha256,
        absentAnchorDigest: absent.outputDigestSha256,
      },
    },
    {
      name: 'repeated-execution-deterministic',
      passed: repeatedPassed && sameRankAndDiagnostics(repeated, validityAware),
      details: {
        repeatedExecutions: input.config.repeatedExecutions,
        validityAwareDigest: validityAware.outputDigestSha256,
        repeatedDigest: repeated.outputDigestSha256,
        executionDigests: [...input.repeatedExecutionDigests],
      },
    },
    {
      name: 'stale-current-positive-control',
      passed: !positiveEligible || positivePassed,
      details: {
        eligible: positiveEligible,
        role: input.positiveControl?.role ?? null,
        expectedBaseCurrentBeforeStale:
          input.positiveControl?.expectedBaseCurrentBeforeStale ?? null,
        expectedValidityAwareCurrentBeforeStale:
          input.positiveControl?.expectedValidityAwareCurrentBeforeStale ?? null,
        baseCurrentBeforeStale: base.metrics.currentBeforeStale,
        validityAwareCurrentBeforeStale: validityAware.metrics.currentBeforeStale,
      },
    },
  ];
}

function buildCaseReport(
  entry: ValidatedCase,
  config: LongitudinalValidityConfigV1,
): LongitudinalValidityCaseReport {
  const candidates = stripCandidates(entry.candidates);
  const baseOutput = runArm({
    arm: 'base',
    candidates,
    anchors: new Map(),
    context: entry.context,
    config,
  });
  const validityAwareOutput = runArm({
    arm: 'validity-aware',
    candidates,
    anchors: entry.anchors,
    context: entry.context,
    config,
  });
  const absentOutput = runArm({
    arm: 'absent-anchors',
    candidates,
    anchors: new Map(),
    context: entry.context,
    config,
  });

  const shuffledAnchors = deterministicShuffleAnchors(entry.anchors, entry.input.id);
  const shuffledSidecar = sidecarFromAnchors(shuffledAnchors);
  const shuffledOutput = runArm({
    arm: 'shuffled-observations',
    candidates,
    anchors: parseAnchorsForArm(shuffledSidecar, candidates),
    context: entry.context,
    config,
  });

  const futureOutput = runArm({
    arm: 'future-anchor-replay',
    candidates,
    anchors: parseAnchorsForArm(futureAnchorSidecar(entry.anchors, entry.context.asOfMs), candidates),
    context: entry.context,
    config,
  });

  const repeatedOutputs = [validityAwareOutput];
  for (let index = 0; index < config.repeatedExecutions - 1; index++) {
    repeatedOutputs.push(runArm({
      arm: 'repeated-execution',
      candidates,
      anchors: entry.anchors,
      context: entry.context,
      config,
    }));
  }
  const repeatedReports = repeatedOutputs.map((output) => (
    armReport('repeated-execution', output, entry.labelsByChunkId)
  ));
  const repeatedOutput = repeatedOutputs.at(-1)!;

  const labels = labelsRecord(entry.labelsByChunkId);
  const arms: LongitudinalValidityCaseArmReport[] = [
    armReport('base', baseOutput, entry.labelsByChunkId),
    armReport('validity-aware', validityAwareOutput, entry.labelsByChunkId),
    armReport('absent-anchors', absentOutput, entry.labelsByChunkId),
    armReport('shuffled-observations', shuffledOutput, entry.labelsByChunkId),
    armReport('future-anchor-replay', futureOutput, entry.labelsByChunkId),
    armReport('repeated-execution', repeatedOutput, entry.labelsByChunkId),
  ];
  const candidateIds = candidates.map((candidate) => candidate.chunk.id);

  return {
    caseId: entry.input.id,
    recallContext: entry.context,
    candidateIds,
    effectiveCandidateWindow: Math.min(config.candidateWindow, candidates.length),
    labelsByChunkId: labels,
    positiveControl: entry.input.positiveControl,
    shuffledObservationAnchorIds: shuffledAnchors.map((anchor) => anchor.anchorId),
    arms,
    controls: caseControls({
      candidateIds,
      config,
      arms,
      positiveControl: entry.input.positiveControl,
      repeatedExecutionDigests: repeatedReports.map((report) => report.outputDigestSha256),
    }),
  };
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function rate(values: readonly (0 | 1 | null)[]): number | null {
  const present = values.filter((value): value is 0 | 1 => value !== null);
  return mean(present);
}

function booleanRate(values: readonly (boolean | null)[]): number | null {
  const present = values.filter((value): value is boolean => value !== null);
  if (present.length === 0) return null;
  return present.filter(Boolean).length / present.length;
}

function summarizeArm(
  cases: readonly LongitudinalValidityCaseReport[],
  arm: LongitudinalValidityArm,
): LongitudinalValidityArmSummary {
  const metrics = cases.map((caseReport) => armByName(caseReport.arms, arm).metrics);
  const currentRanks = metrics.map((entry) => entry.currentRank).filter((rank): rank is number => rank !== null);
  const staleRanks = metrics.map((entry) => entry.staleRank).filter((rank): rank is number => rank !== null);
  const mrrCurrent = metrics.map((entry) => entry.mrrCurrent).filter((value): value is number => value !== null);
  const mrrRelevant = metrics.map((entry) => entry.mrrRelevant).filter((value): value is number => value !== null);
  return {
    arm,
    metrics: {
      caseCount: cases.length,
      currentLabelCases: currentRanks.length,
      staleLabelCases: staleRanks.length,
      currentStalePairedCases: metrics.filter((entry) => entry.currentBeforeStale !== null).length,
      currentAt1Rate: rate(metrics.map((entry) => entry.currentAt1)),
      staleAt1Rate: rate(metrics.map((entry) => entry.staleAt1)),
      relevantAt1Rate: rate(metrics.map((entry) => entry.relevantAt1)),
      currentBeforeStaleRate: booleanRate(metrics.map((entry) => entry.currentBeforeStale)),
      meanCurrentRank: mean(currentRanks),
      meanStaleRank: mean(staleRanks),
      mrrCurrent: mean(mrrCurrent),
      mrrRelevant: mean(mrrRelevant),
    },
  };
}

function controlSummary(
  cases: readonly LongitudinalValidityCaseReport[],
  name: LongitudinalValidityControlName,
): LongitudinalValidityControlReport {
  const controls = cases.map((caseReport) => {
    const control = caseReport.controls.find((entry) => entry.name === name);
    if (!control) throw new Error(`internal error: missing control ${name}`);
    return control;
  });
  if (name === 'stale-current-positive-control') {
    const eligible = controls.filter((control) => control.details.eligible === true);
    return {
      name,
      passed: eligible.length > 0 && eligible.every((control) => control.passed),
      details: {
        eligibleCases: eligible.length,
        passedCases: eligible.filter((control) => control.passed).length,
        totalCases: cases.length,
      },
    };
  }
  return {
    name,
    passed: controls.every((control) => control.passed),
    details: {
      passedCases: controls.filter((control) => control.passed).length,
      totalCases: controls.length,
    },
  };
}

function reportDigestInput(
  report: Omit<LongitudinalValidityReportV1, 'canonicalDigest'> & {
    canonicalDigest: Pick<LongitudinalValidityCanonicalDigest, 'inputSha256'>;
  },
): unknown {
  return report;
}

export function buildLongitudinalValidityReport(value: unknown): LongitudinalValidityReportV1 {
  const validation = validateInputInternal(value);
  if (!validation.valid || validation.input === null) throw new Error(validation.errors.join('\n'));

  const cases = validation.cases.map((entry) => buildCaseReport(entry, validation.input!.config));
  const arms = LONGITUDINAL_VALIDITY_ARMS.map((arm) => summarizeArm(cases, arm));
  const controls = LONGITUDINAL_VALIDITY_CONTROL_NAMES.map((name) => controlSummary(cases, name));
  const inputSha256 = sha256Canonical(validation.input);
  const reportWithoutDigest = {
    schemaVersion: LONGITUDINAL_VALIDITY_REPORT_SCHEMA_VERSION,
    protocolVersion: LONGITUDINAL_VALIDITY_PROTOCOL_VERSION,
    empiricalClaimMade: false,
    valid: controls.every((control) => control.passed),
    dataset: validation.input.dataset,
    config: validation.input.config,
    canonicalDigest: { inputSha256 },
    arms,
    controls,
    cases,
  } satisfies Omit<LongitudinalValidityReportV1, 'canonicalDigest'> & {
    canonicalDigest: Pick<LongitudinalValidityCanonicalDigest, 'inputSha256'>;
  };
  const report: LongitudinalValidityReportV1 = {
    ...reportWithoutDigest,
    canonicalDigest: {
      inputSha256,
      reportSha256: sha256Canonical(reportDigestInput(reportWithoutDigest)),
    },
  };
  const reportValidation = validateLongitudinalValidityReportSelfConsistency(report);
  if (!reportValidation.valid) throw new Error(reportValidation.errors.join('\n'));
  return report;
}

function validateRecallContextReport(
  errors: string[],
  value: unknown,
  label: string,
): RecallContextV1 | undefined {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  const environment = {
    schemaVersion: value.schemaVersion,
    corpusId: value.corpusId,
    revision: value.revision,
    branch: value.branch,
    asOfMs: value.asOfMs,
    ...(value.currentPath !== undefined ? { currentPath: value.currentPath } : {}),
    sourceFileSha256ByPath: value.sourceFileSha256ByPath,
    symbolsByPath: value.symbolsByPath,
    ...(value.taskId !== undefined ? { taskId: value.taskId } : {}),
    ...(value.sessionId !== undefined ? { sessionId: value.sessionId } : {}),
    ...(value.testCommandSha256 !== undefined ? { testCommandSha256: value.testCommandSha256 } : {}),
    ...(value.errorSha256 !== undefined ? { errorSha256: value.errorSha256 } : {}),
  };
  const environmentValidation = validateRecallEnvironment(environment);
  if (!environmentValidation.valid) {
    errors.push(...environmentValidation.errors.map((error) => `${label}.${error}`));
    return undefined;
  }
  if (typeof value.query !== 'string') {
    errors.push(`${label}.query must be a string`);
    return undefined;
  }
  try {
    const derived = deriveRecallContext(value.query, environment as RecallEnvironmentV1);
    if (!isDeepStrictEqual(value, derived)) {
      errors.push(`${label} must exactly equal a deterministically derived recall context`);
      return undefined;
    }
    return derived;
  } catch (error) {
    errors.push(`${label}: ${errorMessage(error)}`);
    return undefined;
  }
}

function validateIdArray(
  errors: string[],
  value: unknown,
  label: string,
  min: number,
  max: number,
): string[] | undefined {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    errors.push(`${label} must be an array with length in [${min}, ${max}]`);
    return undefined;
  }
  if (!value.every((entry) => isStableEvidenceId(entry))) {
    errors.push(`${label} must contain stable identifiers`);
    return undefined;
  }
  if (new Set(value).size !== value.length) {
    errors.push(`${label} must not contain duplicates`);
    return undefined;
  }
  return [...value] as string[];
}

function validateDiagnosticStrings(
  errors: string[],
  value: unknown,
  label: string,
): string[] | undefined {
  if (
    !Array.isArray(value)
    || value.length > VALIDITY_AWARE_INPUT_LIMITS.maxReasons
    || !value.every((entry) => (
      typeof entry === 'string' && byteLength(entry) <= VALIDITY_AWARE_INPUT_LIMITS.maxReasonBytes
    ))
    || new Set(value).size !== value.length
  ) {
    errors.push(`${label} must contain unique bounded strings`);
    return undefined;
  }
  return [...value] as string[];
}

function validateDiagnosticsReport(
  errors: string[],
  value: unknown,
  label: string,
  candidateIds: readonly string[],
  rankedChunkIds: readonly string[],
): ValidityDiagnostic[] | undefined {
  if (!Array.isArray(value) || value.length !== candidateIds.length) {
    errors.push(`${label} must contain one diagnostic per candidate`);
    return undefined;
  }
  const initialErrors = errors.length;
  const finalRankById = new Map(rankedChunkIds.map((chunkId, index) => [chunkId, index + 1]));
  const result: ValidityDiagnostic[] = [];
  const validStatuses = new Set(['compatible', 'unknown', 'incompatible', 'invalidated']);
  const validSignals = new Set([-1, -0.5, 0, 1]);
  for (const [index, raw] of value.entries()) {
    const itemLabel = `${label}[${index}]`;
    if (!isRecord(raw)) {
      errors.push(`${itemLabel} must be an object`);
      continue;
    }
    exactKeys(
      errors,
      raw,
      ['chunkId', 'status', 'signal', 'matched', 'conflicts', 'invalidations', 'baseRank', 'finalRank', 'rankScore'],
      itemLabel,
    );
    const matched = validateDiagnosticStrings(errors, raw.matched, `${itemLabel}.matched`);
    const conflicts = validateDiagnosticStrings(errors, raw.conflicts, `${itemLabel}.conflicts`);
    const invalidations = validateDiagnosticStrings(errors, raw.invalidations, `${itemLabel}.invalidations`);
    if (raw.chunkId !== candidateIds[index]) errors.push(`${itemLabel}.chunkId must follow base candidate order`);
    if (!validStatuses.has(raw.status as string)) errors.push(`${itemLabel}.status is invalid`);
    if (!validSignals.has(raw.signal as number)) errors.push(`${itemLabel}.signal is invalid`);
    if (raw.baseRank !== index + 1) errors.push(`${itemLabel}.baseRank is inconsistent`);
    if (raw.finalRank !== finalRankById.get(candidateIds[index])) {
      errors.push(`${itemLabel}.finalRank is inconsistent`);
    }
    if (typeof raw.rankScore !== 'number' || !Number.isFinite(raw.rankScore)) {
      errors.push(`${itemLabel}.rankScore must be finite`);
    }
    if (matched && conflicts && invalidations) {
      const expectedStatus = invalidations.length > 0
        ? 'invalidated'
        : conflicts.length > 0
          ? 'incompatible'
          : matched.length > 0 ? 'compatible' : 'unknown';
      const expectedSignal = expectedStatus === 'invalidated'
        ? -1
        : expectedStatus === 'incompatible' ? -0.5 : expectedStatus === 'compatible' ? 1 : 0;
      if (raw.status !== expectedStatus || raw.signal !== expectedSignal) {
        errors.push(`${itemLabel} status and signal do not match its evidence diagnostics`);
      }
    }
    if (
      raw.chunkId === candidateIds[index]
      && validStatuses.has(raw.status as string)
      && validSignals.has(raw.signal as number)
      && matched && conflicts && invalidations
      && typeof raw.rankScore === 'number' && Number.isFinite(raw.rankScore)
    ) {
      result.push({
        chunkId: raw.chunkId,
        status: raw.status as ValidityDiagnostic['status'],
        signal: raw.signal as ValidityDiagnostic['signal'],
        matched,
        conflicts,
        invalidations,
        baseRank: raw.baseRank as number,
        finalRank: raw.finalRank as number,
        rankScore: raw.rankScore,
      });
    }
  }
  return errors.length === initialErrors ? result : undefined;
}

function validateCaseArmReport(
  errors: string[],
  value: unknown,
  label: string,
  expectedArm: LongitudinalValidityArm,
  candidateIds: readonly string[],
  labelsByChunkId: ReadonlyMap<string, readonly LongitudinalValidityLabel[]>,
): LongitudinalValidityCaseArmReport | undefined {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  const initialErrors = errors.length;
  exactKeys(errors, value, ['arm', 'rankedChunkIds', 'outputDigestSha256', 'metrics', 'diagnostics'], label);
  if (value.arm !== expectedArm) errors.push(`${label}.arm must be ${expectedArm}`);
  const rankedChunkIds = validateIdArray(
    errors,
    value.rankedChunkIds,
    `${label}.rankedChunkIds`,
    candidateIds.length,
    candidateIds.length,
  );
  if (rankedChunkIds && !samePool(rankedChunkIds, candidateIds)) {
    errors.push(`${label}.rankedChunkIds must be the exact locked candidate pool`);
  }
  const diagnostics = rankedChunkIds
    ? validateDiagnosticsReport(errors, value.diagnostics, `${label}.diagnostics`, candidateIds, rankedChunkIds)
    : undefined;
  const expectedMetrics = rankedChunkIds ? armMetrics(rankedChunkIds, labelsByChunkId) : undefined;
  if (expectedMetrics && !isDeepStrictEqual(value.metrics, expectedMetrics)) {
    errors.push(`${label}.metrics do not match rankedChunkIds and labels`);
  }
  if (typeof value.outputDigestSha256 !== 'string' || !DIGEST.test(value.outputDigestSha256)) {
    errors.push(`${label}.outputDigestSha256 must be a lowercase SHA-256 digest`);
  } else if (rankedChunkIds && diagnostics) {
    const expectedDigest = sha256Canonical({ rankedChunkIds, diagnostics });
    if (value.outputDigestSha256 !== expectedDigest) {
      errors.push(`${label}.outputDigestSha256 does not match ranking and diagnostics`);
    }
  }
  if (errors.length !== initialErrors || !rankedChunkIds || !diagnostics || !expectedMetrics) return undefined;
  return {
    arm: expectedArm,
    rankedChunkIds,
    outputDigestSha256: value.outputDigestSha256 as string,
    metrics: expectedMetrics,
    diagnostics,
  };
}

function validateCaseControlsReport(
  errors: string[],
  value: unknown,
  label: string,
  input: {
    candidateIds: readonly string[];
    config: LongitudinalValidityConfigV1;
    arms: readonly LongitudinalValidityCaseArmReport[];
    positiveControl: LongitudinalValidityPositiveControlV1 | null;
  },
): LongitudinalValidityControlReport[] | undefined {
  if (!Array.isArray(value) || value.length !== LONGITUDINAL_VALIDITY_CONTROL_NAMES.length) {
    errors.push(`${label} must contain every control exactly once in protocol order`);
    return undefined;
  }
  const initialErrors = errors.length;
  for (const [index, raw] of value.entries()) {
    const itemLabel = `${label}[${index}]`;
    if (!isRecord(raw)) {
      errors.push(`${itemLabel} must be an object`);
      continue;
    }
    exactKeys(errors, raw, ['name', 'passed', 'details'], itemLabel);
    if (raw.name !== LONGITUDINAL_VALIDITY_CONTROL_NAMES[index]) {
      errors.push(`${itemLabel}.name must be ${LONGITUDINAL_VALIDITY_CONTROL_NAMES[index]}`);
    }
    if (typeof raw.passed !== 'boolean') errors.push(`${itemLabel}.passed must be a boolean`);
    if (!isRecord(raw.details)) errors.push(`${itemLabel}.details must be an object`);
  }
  const repeated = value[LONGITUDINAL_VALIDITY_CONTROL_NAMES.indexOf('repeated-execution-deterministic')];
  const repeatedDetails = isRecord(repeated) && isRecord(repeated.details) ? repeated.details : undefined;
  const executionDigests = repeatedDetails?.executionDigests;
  if (
    !Array.isArray(executionDigests)
    || executionDigests.length !== input.config.repeatedExecutions
    || !executionDigests.every((digest) => typeof digest === 'string' && DIGEST.test(digest))
  ) {
    errors.push(`${label} repeated-execution control must contain every bounded execution digest`);
    return undefined;
  }
  const expected = caseControls({
    ...input,
    repeatedExecutionDigests: executionDigests as string[],
  });
  if (!isDeepStrictEqual(value, expected)) errors.push(`${label} does not match recomputed case controls`);
  return errors.length === initialErrors ? expected : undefined;
}

function validateCaseReport(
  errors: string[],
  value: unknown,
  label: string,
  config: LongitudinalValidityConfigV1,
): LongitudinalValidityCaseReport | undefined {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  const initialErrors = errors.length;
  exactKeys(
    errors,
    value,
    ['caseId', 'recallContext', 'candidateIds', 'effectiveCandidateWindow', 'labelsByChunkId', 'positiveControl', 'shuffledObservationAnchorIds', 'arms', 'controls'],
    label,
  );
  const caseId = requireStableId(errors, value.caseId, `${label}.caseId`);
  const recallContext = validateRecallContextReport(errors, value.recallContext, `${label}.recallContext`);
  const candidateIds = validateIdArray(
    errors,
    value.candidateIds,
    `${label}.candidateIds`,
    1,
    VALIDITY_AWARE_INPUT_LIMITS.maxCandidates,
  );
  const candidateIdSet = new Set(candidateIds ?? []);
  const labelsByChunkId = validateLabelsByChunkId(
    errors,
    value.labelsByChunkId,
    candidateIdSet,
    `${label}.labelsByChunkId`,
  );
  const positiveControl = validatePositiveControl(
    errors,
    value.positiveControl,
    labelsByChunkId,
    `${label}.positiveControl`,
  );
  const expectedWindow = candidateIds ? Math.min(config.candidateWindow, candidateIds.length) : undefined;
  if (value.effectiveCandidateWindow !== expectedWindow) {
    errors.push(`${label}.effectiveCandidateWindow is inconsistent with config and candidate count`);
  }
  const shuffledIds = validateIdArray(
    errors,
    value.shuffledObservationAnchorIds,
    `${label}.shuffledObservationAnchorIds`,
    0,
    candidateIds?.length ?? VALIDITY_AWARE_INPUT_LIMITS.maxCandidates,
  );
  let arms: LongitudinalValidityCaseArmReport[] | undefined;
  if (!Array.isArray(value.arms) || value.arms.length !== LONGITUDINAL_VALIDITY_ARMS.length) {
    errors.push(`${label}.arms must contain every arm exactly once in protocol order`);
  } else if (candidateIds && labelsByChunkId) {
    const parsed = value.arms.map((arm, index) => validateCaseArmReport(
      errors,
      arm,
      `${label}.arms[${index}]`,
      LONGITUDINAL_VALIDITY_ARMS[index],
      candidateIds,
      labelsByChunkId,
    ));
    if (parsed.every((arm): arm is LongitudinalValidityCaseArmReport => arm !== undefined)) arms = parsed;
  }
  const controls = candidateIds && arms && positiveControl !== undefined
    ? validateCaseControlsReport(errors, value.controls, `${label}.controls`, {
        candidateIds,
        config,
        arms,
        positiveControl,
      })
    : undefined;
  if (
    errors.length !== initialErrors
    || !caseId || !recallContext || !candidateIds || !labelsByChunkId
    || positiveControl === undefined || !shuffledIds || !arms || !controls
  ) return undefined;
  return {
    caseId,
    recallContext,
    candidateIds,
    effectiveCandidateWindow: expectedWindow!,
    labelsByChunkId: labelsRecord(labelsByChunkId),
    positiveControl,
    shuffledObservationAnchorIds: shuffledIds,
    arms,
    controls,
  };
}

/**
 * Checks the canonical shape and internal arithmetic of a report in isolation.
 *
 * This does not authenticate the report's input digest or prove that the
 * validity reranker produced the reported rankings. Use
 * `validateLongitudinalValidityReportForInput` for any retained-evidence or
 * promotion decision.
 */
export function validateLongitudinalValidityReportSelfConsistency(
  value: unknown,
): LongitudinalValidityReportValidationResult {
  const errors: string[] = [];
  try {
    assertCanonicalResourceBounds(value, 'report');
  } catch (error) {
    return { valid: false, errors: [errorMessage(error)] };
  }
  if (!isRecord(value)) return { valid: false, errors: ['longitudinal validity report must be an object'] };
  exactKeys(
    errors,
    value,
    ['schemaVersion', 'protocolVersion', 'empiricalClaimMade', 'valid', 'dataset', 'config', 'canonicalDigest', 'arms', 'controls', 'cases'],
    'report',
  );
  if (value.schemaVersion !== LONGITUDINAL_VALIDITY_REPORT_SCHEMA_VERSION) {
    errors.push(`report.schemaVersion must be ${LONGITUDINAL_VALIDITY_REPORT_SCHEMA_VERSION}`);
  }
  if (value.protocolVersion !== LONGITUDINAL_VALIDITY_PROTOCOL_VERSION) {
    errors.push(`report.protocolVersion must be ${LONGITUDINAL_VALIDITY_PROTOCOL_VERSION}`);
  }
  if (value.empiricalClaimMade !== false) errors.push('report.empiricalClaimMade must be false');
  const dataset = validateDatasetInfo(errors, value.dataset);
  const config = validateConfig(errors, value.config);

  let inputSha256: string | undefined;
  let reportSha256: string | undefined;
  if (!isRecord(value.canonicalDigest)) {
    errors.push('report.canonicalDigest must be an object');
  } else {
    exactKeys(errors, value.canonicalDigest, ['inputSha256', 'reportSha256'], 'report.canonicalDigest');
    if (typeof value.canonicalDigest.inputSha256 !== 'string' || !DIGEST.test(value.canonicalDigest.inputSha256)) {
      errors.push('report.canonicalDigest.inputSha256 must be a lowercase SHA-256 digest');
    } else inputSha256 = value.canonicalDigest.inputSha256;
    if (typeof value.canonicalDigest.reportSha256 !== 'string' || !DIGEST.test(value.canonicalDigest.reportSha256)) {
      errors.push('report.canonicalDigest.reportSha256 must be a lowercase SHA-256 digest');
    } else reportSha256 = value.canonicalDigest.reportSha256;
  }

  const cases: LongitudinalValidityCaseReport[] = [];
  if (!Array.isArray(value.cases) || value.cases.length < 1 || value.cases.length > LONGITUDINAL_VALIDITY_LIMITS.maxCases) {
    errors.push(`report.cases must contain between 1 and ${LONGITUDINAL_VALIDITY_LIMITS.maxCases} cases`);
  } else if (config) {
    const caseIds = new Set<string>();
    let aggregateCandidates = 0;
    for (const [index, rawCase] of value.cases.entries()) {
      const parsed = validateCaseReport(errors, rawCase, `report.cases[${index}]`, config);
      if (!parsed) continue;
      if (caseIds.has(parsed.caseId)) errors.push(`report.cases[${index}].caseId is duplicated`);
      caseIds.add(parsed.caseId);
      aggregateCandidates += parsed.candidateIds.length;
      cases.push(parsed);
    }
    if (aggregateCandidates > LONGITUDINAL_VALIDITY_LIMITS.maxAggregateCandidates) {
      errors.push('report exceeds the aggregate candidate limit');
    }
  }

  if (cases.length > 0 && cases.length === (Array.isArray(value.cases) ? value.cases.length : -1)) {
    const expectedArms = LONGITUDINAL_VALIDITY_ARMS.map((arm) => summarizeArm(cases, arm));
    if (!isDeepStrictEqual(value.arms, expectedArms)) {
      errors.push('report.arms do not match recomputed arm summaries');
    }
    const expectedControls = LONGITUDINAL_VALIDITY_CONTROL_NAMES.map((name) => controlSummary(cases, name));
    if (!isDeepStrictEqual(value.controls, expectedControls)) {
      errors.push('report.controls do not match recomputed control summaries');
    }
    const expectedValid = expectedControls.every((control) => control.passed);
    if (value.valid !== expectedValid) errors.push('report.valid does not match recomputed controls');
  } else {
    if (!Array.isArray(value.arms)) errors.push('report.arms must be an array');
    if (!Array.isArray(value.controls)) errors.push('report.controls must be an array');
    if (typeof value.valid !== 'boolean') errors.push('report.valid must be a boolean');
  }

  if (inputSha256 && reportSha256) {
    const withoutReportDigest = {
      ...value,
      canonicalDigest: { inputSha256 },
    };
    try {
      const actual = sha256Canonical(withoutReportDigest);
      if (actual !== reportSha256) {
        errors.push('report.canonicalDigest.reportSha256 does not match report content');
      }
    } catch (error) {
      errors.push(`report digest validation failed: ${errorMessage(error)}`);
    }
  }
  if (!dataset) errors.push('report.dataset is invalid');
  if (!config) errors.push('report.config is invalid');
  return { valid: errors.length === 0, errors };
}

/**
 * Authoritatively validates a report against the exact longitudinal input it
 * claims to summarize by replaying the deterministic evaluator.
 *
 * The canonical digest is an unkeyed content-consistency binding, not a
 * signature or trusted-time attestation. Callers must still retain the source
 * input and establish its provenance outside this benchmark.
 */
export function validateLongitudinalValidityReportForInput(
  value: unknown,
  inputValue: unknown,
): LongitudinalValidityReportValidationResult {
  const errors = [...validateLongitudinalValidityReportSelfConsistency(value).errors];
  const inputValidation = validateInputInternal(inputValue);
  if (!inputValidation.valid || inputValidation.input === null) {
    errors.push(...inputValidation.errors.map((error) => (
      `supplied longitudinal input is invalid: ${error}`
    )));
    const uniqueErrors = [...new Set(errors)];
    return { valid: false, errors: uniqueErrors };
  }

  let inputSha256: string;
  try {
    inputSha256 = sha256Canonical(inputValidation.input);
  } catch (error) {
    errors.push(`supplied longitudinal input cannot be canonicalized: ${errorMessage(error)}`);
    const uniqueErrors = [...new Set(errors)];
    return { valid: false, errors: uniqueErrors };
  }

  if (
    !isRecord(value)
    || !isRecord(value.canonicalDigest)
    || value.canonicalDigest.inputSha256 !== inputSha256
  ) {
    errors.push('report input digest does not match the supplied longitudinal input');
  }

  let expectedReport: LongitudinalValidityReportV1;
  try {
    expectedReport = buildLongitudinalValidityReport(inputValidation.input);
  } catch (error) {
    errors.push(`supplied longitudinal input cannot be evaluated: ${errorMessage(error)}`);
    const uniqueErrors = [...new Set(errors)];
    return { valid: false, errors: uniqueErrors };
  }
  if (!isDeepStrictEqual(value, expectedReport)) {
    errors.push('report does not match the canonical longitudinal evaluation for the supplied input');
  }

  const uniqueErrors = [...new Set(errors)];
  return { valid: uniqueErrors.length === 0, errors: uniqueErrors };
}

function loadJsonFile(path: string, label: string): unknown {
  let descriptor: number | undefined;
  let raw: string;
  try {
    descriptor = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    const stat = fstatSync(descriptor);
    if (!stat.isFile()) throw new Error(`${label} must be a regular file: ${path}`);
    if (stat.size > LONGITUDINAL_VALIDITY_LIMITS.maxInputBytes) {
      throw new Error(`${label} exceeds ${LONGITUDINAL_VALIDITY_LIMITS.maxInputBytes} bytes`);
    }
    raw = readFileSync(descriptor, 'utf8');
  } catch (error) {
    throw new Error(`Unable to read ${label} at ${path}: ${errorMessage(error)}`);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
  if (byteLength(raw) > LONGITUDINAL_VALIDITY_LIMITS.maxInputBytes) {
    throw new Error(`${label} exceeds ${LONGITUDINAL_VALIDITY_LIMITS.maxInputBytes} bytes`);
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    throw new Error(`Malformed ${label} JSON at ${path}: ${errorMessage(error)}`);
  }
}

function requiredValue(argv: readonly string[], index: number, option: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.length === 0 || value.startsWith('--')) {
    throw new Error(`${option} requires a value`);
  }
  return value;
}

function setOnce(current: string | undefined, value: string, option: string): string {
  if (current !== undefined) throw new Error(`${option} must be specified exactly once`);
  return value;
}

export function parseLongitudinalValidityArgs(
  argv: readonly string[],
  cwd = process.cwd(),
): LongitudinalValidityCliOptions {
  let inputPath: string | undefined;
  let outPath: string | undefined;
  let force = false;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--input') {
      inputPath = setOnce(inputPath, resolve(cwd, requiredValue(argv, index, argument)), argument);
      index += 1;
    } else if (argument === '--out') {
      outPath = setOnce(outPath, resolve(cwd, requiredValue(argv, index, argument)), argument);
      index += 1;
    } else if (argument === '--force') {
      if (force) throw new Error('--force must not be repeated');
      force = true;
    } else if (!argument.startsWith('--') && inputPath === undefined) {
      inputPath = resolve(cwd, argument);
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  if (inputPath === undefined) throw new Error('--input is required');
  return { inputPath, outPath: outPath ?? null, force };
}

export function assertReportOutPathAllowed(outPath: string, cwd = process.cwd()): void {
  const absolute = resolve(cwd, outPath);
  const claimsDir = resolve(cwd, 'benchmarks', 'claims');
  const isWithin = (root: string, candidate: string): boolean => {
    const relation = relative(root, candidate);
    return relation === '' || (
      relation !== '..'
      && !relation.startsWith(`..${sep}`)
      && !isAbsolute(relation)
    );
  };
  const realParent = realpathSync(dirname(absolute));
  const physicalTarget = join(realParent, basename(absolute));
  const physicalClaimsDir = realpathSync(claimsDir);
  if (isWithin(claimsDir, absolute) || isWithin(physicalClaimsDir, physicalTarget)) {
    throw new Error('longitudinal validity reports must not be written under benchmarks/claims');
  }
}

function prepareReportOutPath(
  outPath: string,
  inputPath: string,
  force: boolean,
  cwd: string,
): string {
  assertReportOutPathAllowed(outPath, cwd);
  const absoluteOut = resolve(cwd, outPath);
  const absoluteInput = resolve(cwd, inputPath);
  if (absoluteOut === absoluteInput) throw new Error('output path must not overwrite the input dataset');

  const physicalOut = join(realpathSync(dirname(absoluteOut)), basename(absoluteOut));
  let outputStat: ReturnType<typeof lstatSync> | undefined;
  try {
    outputStat = lstatSync(physicalOut);
  } catch (error) {
    if (!isRecord(error) || error.code !== 'ENOENT') throw error;
  }
  if (outputStat) {
    if (outputStat.isSymbolicLink() || !outputStat.isFile()) {
      throw new Error(`output must be a regular non-symlink file: ${absoluteOut}`);
    }
    if (!force) throw new Error(`Refusing to overwrite existing output: ${absoluteOut}`);
    try {
      const inputStat = lstatSync(absoluteInput);
      if (inputStat.dev === outputStat.dev && inputStat.ino === outputStat.ino) {
        throw new Error('output file must not alias the input dataset');
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'output file must not alias the input dataset') throw error;
      // Input loading below owns missing/unreadable-input classification.
    }
  }
  return physicalOut;
}

function writeReportAtomically(path: string, report: LongitudinalValidityReportV1, force: boolean): void {
  const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, canonicalJson(report), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    if (force) renameSync(temporary, path);
    else {
      linkSync(temporary, path);
      unlinkSync(temporary);
    }
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

function cliResult(
  reasonCode: LongitudinalValidityCliReasonCode,
  exitCode: number,
  message: string | null,
  report: LongitudinalValidityReportV1 | null,
  outputPath: string | null,
): LongitudinalValidityCliResult {
  return { reasonCode, exitCode, message, report, outputPath };
}

export function runLongitudinalValidityCli(
  argv: readonly string[],
  cwd = process.cwd(),
): LongitudinalValidityCliResult {
  let options: LongitudinalValidityCliOptions;
  try {
    options = parseLongitudinalValidityArgs(argv, cwd);
  } catch (error) {
    return cliResult(
      'cli_usage_invalid',
      LONGITUDINAL_VALIDITY_CLI_EXIT_CODES.inputInvalid,
      errorMessage(error),
      null,
      null,
    );
  }

  let physicalOutPath: string | null = null;
  if (options.outPath !== null) {
    try {
      physicalOutPath = prepareReportOutPath(options.outPath, options.inputPath, options.force, cwd);
    } catch (error) {
      return cliResult(
        'output_invalid',
        LONGITUDINAL_VALIDITY_CLI_EXIT_CODES.outputInvalid,
        errorMessage(error),
        null,
        options.outPath,
      );
    }
  }

  let report: LongitudinalValidityReportV1;
  try {
    const input = loadJsonFile(options.inputPath, 'longitudinal validity input');
    report = buildLongitudinalValidityReport(input);
    const reportValidation = validateLongitudinalValidityReportForInput(report, input);
    if (!reportValidation.valid) {
      throw new Error(
        `longitudinal report failed input-bound validation: ${reportValidation.errors.join('; ')}`,
      );
    }
  } catch (error) {
    return cliResult(
      'input_load_invalid',
      LONGITUDINAL_VALIDITY_CLI_EXIT_CODES.inputInvalid,
      errorMessage(error),
      null,
      options.outPath,
    );
  }

  if (options.outPath !== null) {
    try {
      writeReportAtomically(physicalOutPath!, report, options.force);
    } catch (error) {
      return cliResult(
        'write_failed',
        LONGITUDINAL_VALIDITY_CLI_EXIT_CODES.writeFailed,
        errorMessage(error),
        report,
        options.outPath,
      );
    }
  }

  return cliResult(
    report.valid ? 'ok' : 'control_failed',
    report.valid
      ? LONGITUDINAL_VALIDITY_CLI_EXIT_CODES.ok
      : LONGITUDINAL_VALIDITY_CLI_EXIT_CODES.controlFailed,
    report.valid ? null : 'longitudinal validity controls failed',
    report,
    options.outPath,
  );
}

export function isLongitudinalValidityMainModule(argv1 = process.argv[1]): boolean {
  return argv1 !== undefined && fileURLToPath(import.meta.url) === resolve(argv1);
}

export function longitudinalValidityMain(argv = process.argv.slice(2), cwd = process.cwd()): number {
  const result = runLongitudinalValidityCli(argv, cwd);
  if (result.report) {
    process.stdout.write(canonicalJson(result.report));
  } else if (result.message) {
    process.stderr.write(`${result.message}\n`);
  }
  return result.exitCode;
}

if (isLongitudinalValidityMainModule()) {
  try {
    process.exitCode = longitudinalValidityMain();
  } catch (error) {
    process.stderr.write(`${errorMessage(error)}\n`);
    process.exitCode = LONGITUDINAL_VALIDITY_CLI_EXIT_CODES.writeFailed;
  }
}
