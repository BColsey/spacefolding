import { createHash } from 'node:crypto';
import { VALIDITY_AWARE_INPUT_LIMITS } from './types.js';
import type {
  AnchorCandidateChunk,
  EvidenceAnchorSidecarV1,
  EvidenceAnchorV1,
  EvidenceInvalidationCondition,
} from './types.js';

export const MAX_ANCHOR_TIMESTAMP_MS = 8_640_000_000_000_000;
export const MAX_ANCHOR_LINE = 10_000_000;

const FULL_GIT_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const FULL_SHA256 = /^[0-9a-f]{64}$/;
const STABLE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export const EVIDENCE_INVALIDATION_CONDITIONS = [
  'source-file-changed',
  'span-changed',
  'symbol-removed',
  'revision-changed',
  'branch-changed',
  'test-command-changed',
  'error-changed',
] as const satisfies readonly EvidenceInvalidationCondition[];

const INVALIDATION_SET = new Set<string>(EVIDENCE_INVALIDATION_CONDITIONS);

const SIDECAR_KEYS = ['schemaVersion', 'anchorsByChunkId'] as const;
const ANCHOR_KEYS = [
  'schemaVersion',
  'anchorId',
  'chunkId',
  'corpusId',
  'revision',
  'branch',
  'path',
  'chunkTextSha256',
  'sourceFileSha256',
  'span',
  'observedAtMs',
  'taskId',
  'sessionId',
  'test',
  'errorSha256',
  'invalidatesOn',
] as const;
const SPAN_KEYS = ['symbol', 'startLine', 'endLine', 'spanTextSha256'] as const;
const TEST_KEYS = ['commandSha256', 'outcome'] as const;

export interface EvidenceAnchorValidationResult {
  valid: boolean;
  errors: string[];
  anchors: ReadonlyMap<string, EvidenceAnchorV1>;
}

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

function requireStableId(
  errors: string[],
  value: Record<string, unknown>,
  key: string,
  label: string,
): string | undefined {
  const candidate = value[key];
  if (typeof candidate !== 'string' || !STABLE_ID.test(candidate)) {
    errors.push(`${label}.${key} must be a stable 1-128 character identifier`);
    return undefined;
  }
  return candidate;
}

function optionalStableId(
  errors: string[],
  value: Record<string, unknown>,
  key: string,
  label: string,
): string | undefined {
  if (value[key] === undefined) return undefined;
  return requireStableId(errors, value, key, label);
}

function validateHash(
  errors: string[],
  value: unknown,
  label: string,
  required: boolean,
): string | undefined {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || !FULL_SHA256.test(value)) {
    errors.push(`${label} must be a lowercase full SHA-256 digest`);
    return undefined;
  }
  return value;
}

function validateBranch(errors: string[], value: unknown, label: string): string | null | undefined {
  if (value === null) return null;
  if (
    typeof value !== 'string'
    || value.length === 0
    || value.length > 255
    || /[\0-\x1f\x7f]/.test(value)
    || value.includes('\\')
  ) {
    errors.push(`${label} must be null or a bounded branch name without control characters`);
    return undefined;
  }
  return value;
}

export function isFullGitOid(value: unknown): value is string {
  return typeof value === 'string' && FULL_GIT_OID.test(value);
}

export function isStableEvidenceId(value: unknown): value is string {
  return typeof value === 'string' && STABLE_ID.test(value);
}

export function isFullSha256(value: unknown): value is string {
  return typeof value === 'string' && FULL_SHA256.test(value);
}

export function isBoundedAnchorTimestamp(value: unknown): value is number {
  return Number.isSafeInteger(value)
    && (value as number) >= 0
    && (value as number) <= MAX_ANCHOR_TIMESTAMP_MS;
}

export function isSafePosixRepoPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return false;
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value) || value.startsWith('//')) return false;
  if (value.includes('\\') || /[\0-\x1f\x7f]/.test(value)) return false;
  const segments = value.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return false;
  return !segments.some((segment) => segment.toLowerCase() === '.git');
}

export function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function validateSpan(
  errors: string[],
  value: unknown,
  label: string,
): EvidenceAnchorV1['span'] | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  exactKeys(errors, value, SPAN_KEYS, label);
  const symbol = value.symbol;
  if (
    typeof symbol !== 'string'
    || symbol.trim().length === 0
    || symbol.length > 512
    || /[\0\r\n]/.test(symbol)
  ) {
    errors.push(`${label}.symbol must be a bounded non-empty single-line string`);
  }
  const startLine = value.startLine;
  const endLine = value.endLine;
  if (!Number.isSafeInteger(startLine) || (startLine as number) < 1 || (startLine as number) > MAX_ANCHOR_LINE) {
    errors.push(`${label}.startLine must be an integer in [1, ${MAX_ANCHOR_LINE}]`);
  }
  if (!Number.isSafeInteger(endLine) || (endLine as number) < 1 || (endLine as number) > MAX_ANCHOR_LINE) {
    errors.push(`${label}.endLine must be an integer in [1, ${MAX_ANCHOR_LINE}]`);
  }
  if (Number.isSafeInteger(startLine) && Number.isSafeInteger(endLine) && (endLine as number) < (startLine as number)) {
    errors.push(`${label}.endLine must be greater than or equal to startLine`);
  }
  const spanTextSha256 = validateHash(errors, value.spanTextSha256, `${label}.spanTextSha256`, false);
  if (
    typeof symbol !== 'string'
    || symbol.trim().length === 0
    || !Number.isSafeInteger(startLine)
    || !Number.isSafeInteger(endLine)
  ) return undefined;
  return {
    symbol,
    startLine: startLine as number,
    endLine: endLine as number,
    ...(spanTextSha256 ? { spanTextSha256 } : {}),
  };
}

function validateTest(
  errors: string[],
  value: unknown,
  label: string,
): EvidenceAnchorV1['test'] | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  exactKeys(errors, value, TEST_KEYS, label);
  const commandSha256 = validateHash(errors, value.commandSha256, `${label}.commandSha256`, true);
  if (value.outcome !== 'pass' && value.outcome !== 'fail') {
    errors.push(`${label}.outcome must be pass or fail`);
  }
  if (!commandSha256 || (value.outcome !== 'pass' && value.outcome !== 'fail')) return undefined;
  return { commandSha256, outcome: value.outcome };
}

function validateInvalidations(
  errors: string[],
  value: unknown,
  label: string,
): EvidenceInvalidationCondition[] {
  if (!Array.isArray(value)) {
    errors.push(`${label} must be an array`);
    return [];
  }
  const result: EvidenceInvalidationCondition[] = [];
  for (const [index, condition] of value.entries()) {
    if (typeof condition !== 'string' || !INVALIDATION_SET.has(condition)) {
      errors.push(`${label}[${index}] must be one of: ${EVIDENCE_INVALIDATION_CONDITIONS.join(', ')}`);
      continue;
    }
    result.push(condition as EvidenceInvalidationCondition);
  }
  if (new Set(result).size !== result.length) errors.push(`${label} must not contain duplicates`);
  return result;
}

function validateAnchor(
  errors: string[],
  raw: unknown,
  key: string,
  candidate: AnchorCandidateChunk | undefined,
): EvidenceAnchorV1 | undefined {
  const label = `anchorsByChunkId.${key}`;
  if (!isRecord(raw)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  const initialErrorCount = errors.length;
  exactKeys(errors, raw, ANCHOR_KEYS, label);
  if (raw.schemaVersion !== 1) errors.push(`${label}.schemaVersion must be 1`);
  const anchorId = requireStableId(errors, raw, 'anchorId', label);
  const chunkId = requireStableId(errors, raw, 'chunkId', label);
  const corpusId = requireStableId(errors, raw, 'corpusId', label);
  if (chunkId !== undefined && chunkId !== key) {
    errors.push(`${label}.chunkId must exactly match its sidecar key`);
  }
  if (!isFullGitOid(raw.revision)) {
    errors.push(`${label}.revision must be a lowercase full Git object id`);
  }
  const branch = validateBranch(errors, raw.branch, `${label}.branch`);
  if (!isSafePosixRepoPath(raw.path)) {
    errors.push(`${label}.path must be a safe POSIX repository-relative path`);
  }
  const chunkTextSha256 = validateHash(errors, raw.chunkTextSha256, `${label}.chunkTextSha256`, true);
  const sourceFileSha256 = validateHash(errors, raw.sourceFileSha256, `${label}.sourceFileSha256`, false);
  const span = validateSpan(errors, raw.span, `${label}.span`);
  if (!isBoundedAnchorTimestamp(raw.observedAtMs)) {
    errors.push(`${label}.observedAtMs must be a bounded non-negative integer timestamp`);
  }
  const taskId = optionalStableId(errors, raw, 'taskId', label);
  const sessionId = optionalStableId(errors, raw, 'sessionId', label);
  const test = validateTest(errors, raw.test, `${label}.test`);
  const errorSha256 = validateHash(errors, raw.errorSha256, `${label}.errorSha256`, false);
  const invalidatesOn = validateInvalidations(errors, raw.invalidatesOn, `${label}.invalidatesOn`);
  if (invalidatesOn.includes('source-file-changed') && !sourceFileSha256) {
    errors.push(`${label}.sourceFileSha256 is required by source-file-changed`);
  }
  if (invalidatesOn.includes('span-changed') && !span?.spanTextSha256) {
    errors.push(`${label}.span.spanTextSha256 is required by span-changed`);
  }
  if (invalidatesOn.includes('symbol-removed') && !span) {
    errors.push(`${label}.span is required by symbol-removed`);
  }
  if (invalidatesOn.includes('test-command-changed') && !test) {
    errors.push(`${label}.test is required by test-command-changed`);
  }
  if (invalidatesOn.includes('error-changed') && !errorSha256) {
    errors.push(`${label}.errorSha256 is required by error-changed`);
  }

  if (!candidate) {
    errors.push(`${label} does not reference a candidate in the locked pool`);
  } else {
    if (candidate.id !== key) errors.push(`${label} candidate id does not match its sidecar key`);
    if (candidate.corpusId !== raw.corpusId) errors.push(`${label}.corpusId does not match candidate corpusId`);
    if (candidate.path !== raw.path) errors.push(`${label}.path does not match candidate path`);
    if (chunkTextSha256 && sha256Text(candidate.text) !== chunkTextSha256) {
      errors.push(`${label}.chunkTextSha256 does not match candidate text`);
    }
  }

  if (
    errors.length !== initialErrorCount
    || !anchorId
    || !chunkId
    || !corpusId
    || !isFullGitOid(raw.revision)
    || branch === undefined
    || !isSafePosixRepoPath(raw.path)
    || !chunkTextSha256
    || !isBoundedAnchorTimestamp(raw.observedAtMs)
  ) return undefined;

  return {
    schemaVersion: 1,
    anchorId,
    chunkId,
    corpusId,
    revision: raw.revision,
    branch,
    path: raw.path,
    chunkTextSha256,
    ...(sourceFileSha256 ? { sourceFileSha256 } : {}),
    ...(span ? { span } : {}),
    observedAtMs: raw.observedAtMs,
    ...(taskId ? { taskId } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(test ? { test } : {}),
    ...(errorSha256 ? { errorSha256 } : {}),
    invalidatesOn,
  };
}

export function validateEvidenceAnchorSidecar(
  value: unknown,
  candidates: readonly AnchorCandidateChunk[],
): EvidenceAnchorValidationResult {
  const errors: string[] = [];
  const anchors = new Map<string, EvidenceAnchorV1>();
  const candidatesById = new Map<string, AnchorCandidateChunk>();
  let totalCandidateTextBytes = 0;
  let candidateCorpusId: string | undefined;

  if (candidates.length > VALIDITY_AWARE_INPUT_LIMITS.maxCandidates) {
    errors.push(`candidates must contain at most ${VALIDITY_AWARE_INPUT_LIMITS.maxCandidates} entries`);
  }

  for (const [index, candidate] of candidates.entries()) {
    if (!candidate || typeof candidate !== 'object') {
      errors.push(`candidates[${index}] must be an object`);
      continue;
    }
    if (!isStableEvidenceId(candidate.id)) {
      errors.push(`candidates[${index}].id must be a stable 1-128 character identifier`);
      continue;
    }
    let usableCandidate = true;
    if (!isStableEvidenceId(candidate.corpusId)) {
      errors.push(`candidates[${index}].corpusId must be a stable 1-128 character identifier`);
      usableCandidate = false;
    }
    if (candidate.path !== undefined && !isSafePosixRepoPath(candidate.path)) {
      errors.push(`candidates[${index}].path must be a safe POSIX repository-relative path`);
      usableCandidate = false;
    }
    if (typeof candidate.text !== 'string') {
      errors.push(`candidates[${index}].text must be a string`);
      usableCandidate = false;
    } else {
      const textBytes = Buffer.byteLength(candidate.text);
      totalCandidateTextBytes += textBytes;
      if (textBytes > VALIDITY_AWARE_INPUT_LIMITS.maxCandidateTextBytes) {
        errors.push(
          `candidates[${index}].text exceeds ${VALIDITY_AWARE_INPUT_LIMITS.maxCandidateTextBytes} bytes`,
        );
        usableCandidate = false;
      }
    }
    if (!usableCandidate) continue;
    if (candidateCorpusId === undefined) {
      candidateCorpusId = candidate.corpusId;
    } else if (candidate.corpusId !== candidateCorpusId) {
      errors.push(`candidates[${index}].corpusId must match the locked pool corpus ${candidateCorpusId}`);
      continue;
    }
    if (candidatesById.has(candidate.id)) {
      errors.push(`candidates[${index}].id duplicates candidate ${candidate.id}`);
    } else {
      candidatesById.set(candidate.id, candidate);
    }
  }
  if (totalCandidateTextBytes > VALIDITY_AWARE_INPUT_LIMITS.maxTotalCandidateTextBytes) {
    errors.push(
      `candidate text exceeds ${VALIDITY_AWARE_INPUT_LIMITS.maxTotalCandidateTextBytes} total bytes`,
    );
  }

  if (!isRecord(value)) {
    errors.push('anchor sidecar must be an object');
    return { valid: false, errors, anchors };
  }
  exactKeys(errors, value, SIDECAR_KEYS, 'anchor sidecar');
  if (value.schemaVersion !== 1) errors.push('anchor sidecar.schemaVersion must be 1');
  if (!isRecord(value.anchorsByChunkId)) {
    errors.push('anchor sidecar.anchorsByChunkId must be an object keyed by chunk id');
    return { valid: false, errors, anchors };
  }

  const anchorEntries = Object.entries(value.anchorsByChunkId)
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  if (anchorEntries.length > VALIDITY_AWARE_INPUT_LIMITS.maxAnchors) {
    errors.push(
      `anchor sidecar.anchorsByChunkId must contain at most ${VALIDITY_AWARE_INPUT_LIMITS.maxAnchors} entries`,
    );
  }

  const anchorIds = new Set<string>();
  for (const [key, raw] of anchorEntries) {
    if (!STABLE_ID.test(key)) {
      errors.push(`anchorsByChunkId key ${JSON.stringify(key)} must be a stable chunk id`);
      continue;
    }
    const anchor = validateAnchor(errors, raw, key, candidatesById.get(key));
    if (!anchor) continue;
    if (anchorIds.has(anchor.anchorId)) {
      errors.push(`anchorId ${anchor.anchorId} is duplicated`);
      continue;
    }
    anchorIds.add(anchor.anchorId);
    anchors.set(key, anchor);
  }

  return { valid: errors.length === 0, errors, anchors };
}

export function parseEvidenceAnchorSidecar(
  value: unknown,
  candidates: readonly AnchorCandidateChunk[],
): ReadonlyMap<string, EvidenceAnchorV1> {
  const result = validateEvidenceAnchorSidecar(value, candidates);
  if (!result.valid) throw new Error(result.errors.join('\n'));
  return result.anchors;
}

export function assertAnchorMatchesCandidate(
  anchor: EvidenceAnchorV1,
  candidate: AnchorCandidateChunk,
): void {
  const sidecar: EvidenceAnchorSidecarV1 = {
    schemaVersion: 1,
    anchorsByChunkId: { [anchor.chunkId]: anchor },
  };
  parseEvidenceAnchorSidecar(sidecar, [candidate]);
}
