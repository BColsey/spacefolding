import {
  isBoundedAnchorTimestamp,
  isFullGitOid,
  isFullSha256,
  isSafePosixRepoPath,
  isStableEvidenceId,
} from './anchor-schema.js';
import { VALIDITY_AWARE_INPUT_LIMITS } from './types.js';
import type {
  RecallContextV1,
  RecallCue,
  RecallEnvironmentV1,
  TemporalRecallCondition,
} from './types.js';

const ENVIRONMENT_KEYS = [
  'schemaVersion',
  'corpusId',
  'revision',
  'branch',
  'asOfMs',
  'currentPath',
  'sourceFileSha256ByPath',
  'symbolsByPath',
  'taskId',
  'sessionId',
  'testCommandSha256',
  'errorSha256',
] as const;

const STRICT_ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const EXPLICIT_TEMPORAL = /(?:^|\s)(before|after):(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)(?=\s|$)/gi;
const EXPLICIT_RECENT = /(?:^|\s)recent:(\d+)(ms|h|d)(?=\s|$)/gi;
const EXPLICIT_BRANCH = /(?:^|\s)branch:([^\s]+)(?=\s|$)/gi;

export interface RecallEnvironmentValidationResult {
  valid: boolean;
  errors: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedIdentifier(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 256
    && !/[\0\r\n]/.test(value);
}

function validBranch(value: unknown): value is string | null {
  return value === null || (
    typeof value === 'string'
    && value.length > 0
    && value.length <= 255
    && !/[\0-\x1f\x7f\\]/.test(value)
  );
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

function validateHashByPath(
  errors: string[],
  value: unknown,
  label: string,
): void {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return;
  }
  const entries = Object.entries(value);
  if (entries.length > VALIDITY_AWARE_INPUT_LIMITS.maxStatePaths) {
    errors.push(`${label} must contain at most ${VALIDITY_AWARE_INPUT_LIMITS.maxStatePaths} paths`);
  }
  for (const [path, hash] of entries) {
    if (!isSafePosixRepoPath(path)) errors.push(`${label} key ${JSON.stringify(path)} must be a safe POSIX path`);
    if (!isFullSha256(hash)) errors.push(`${label}.${path} must be a lowercase full SHA-256 digest`);
  }
}

function validateSymbolsByPath(
  errors: string[],
  value: unknown,
  label: string,
): void {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return;
  }
  const entries = Object.entries(value);
  if (entries.length > VALIDITY_AWARE_INPUT_LIMITS.maxStatePaths) {
    errors.push(`${label} must contain at most ${VALIDITY_AWARE_INPUT_LIMITS.maxStatePaths} paths`);
  }
  let totalSymbols = 0;
  for (const [path, symbols] of entries) {
    if (!isSafePosixRepoPath(path)) errors.push(`${label} key ${JSON.stringify(path)} must be a safe POSIX path`);
    if (!isRecord(symbols)) {
      errors.push(`${label}.${path} must be an object mapping symbol to span hash`);
      continue;
    }
    const symbolEntries = Object.entries(symbols);
    totalSymbols += symbolEntries.length;
    for (const [symbol, hash] of symbolEntries) {
      if (!boundedIdentifier(symbol)) errors.push(`${label}.${path} has an invalid symbol name`);
      if (!isFullSha256(hash)) errors.push(`${label}.${path}.${symbol} must be a lowercase full SHA-256 digest`);
    }
  }
  if (totalSymbols > VALIDITY_AWARE_INPUT_LIMITS.maxSymbols) {
    errors.push(`${label} must contain at most ${VALIDITY_AWARE_INPUT_LIMITS.maxSymbols} symbols`);
  }
}

export function validateRecallEnvironment(value: unknown): RecallEnvironmentValidationResult {
  const errors: string[] = [];
  if (!isRecord(value)) return { valid: false, errors: ['recall environment must be an object'] };
  exactKeys(errors, value, ENVIRONMENT_KEYS, 'recall environment');
  if (value.schemaVersion !== 1) errors.push('recall environment.schemaVersion must be 1');
  if (!isStableEvidenceId(value.corpusId)) {
    errors.push('recall environment.corpusId must be a stable 1-128 character identifier');
  }
  if (!isFullGitOid(value.revision)) errors.push('recall environment.revision must be a lowercase full Git object id');
  if (!validBranch(value.branch)) errors.push('recall environment.branch must be null or a bounded branch name');
  if (!isBoundedAnchorTimestamp(value.asOfMs)) errors.push('recall environment.asOfMs must be a bounded integer timestamp');
  if (value.currentPath !== undefined && !isSafePosixRepoPath(value.currentPath)) {
    errors.push('recall environment.currentPath must be a safe POSIX repository-relative path');
  }
  validateHashByPath(errors, value.sourceFileSha256ByPath, 'recall environment.sourceFileSha256ByPath');
  validateSymbolsByPath(errors, value.symbolsByPath, 'recall environment.symbolsByPath');
  if (isRecord(value.sourceFileSha256ByPath) && isRecord(value.symbolsByPath)) {
    const statePaths = new Set([
      ...Object.keys(value.sourceFileSha256ByPath),
      ...Object.keys(value.symbolsByPath),
      ...(typeof value.currentPath === 'string' ? [value.currentPath] : []),
    ]);
    if (statePaths.size > VALIDITY_AWARE_INPUT_LIMITS.maxStatePaths) {
      errors.push(
        `recall environment state must contain at most ${VALIDITY_AWARE_INPUT_LIMITS.maxStatePaths} unique paths`,
      );
    }
  }
  for (const field of ['taskId', 'sessionId'] as const) {
    if (value[field] !== undefined && !isStableEvidenceId(value[field])) {
      errors.push(`recall environment.${field} must be a stable 1-128 character identifier`);
    }
  }
  for (const field of ['testCommandSha256', 'errorSha256'] as const) {
    if (value[field] !== undefined && !isFullSha256(value[field])) {
      errors.push(`recall environment.${field} must be a lowercase full SHA-256 digest`);
    }
  }
  return { valid: errors.length === 0, errors };
}

function strictIsoToMs(value: string): number | null {
  if (!STRICT_ISO_UTC.test(value)) return null;
  const parsed = Date.parse(value);
  if (!Number.isSafeInteger(parsed) || !isBoundedAnchorTimestamp(parsed)) return null;
  return new Date(parsed).toISOString() === value ? parsed : null;
}

function durationMs(value: string, unit: string): number | null {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < 1) return null;
  const multiplier = unit.toLowerCase() === 'd'
    ? 24 * 60 * 60 * 1000
    : unit.toLowerCase() === 'h'
      ? 60 * 60 * 1000
      : 1;
  const result = amount * multiplier;
  return Number.isSafeInteger(result) && result > 0 ? result : null;
}

function containsStandaloneCue(query: string, alternatives: string): boolean {
  return new RegExp(
    `(?:^|[^A-Za-z0-9_./-])(?:${alternatives})(?=$|[^A-Za-z0-9_./-])`,
    'i',
  ).test(query);
}

function parseTemporal(
  query: string,
  asOfMs: number,
): { temporal: TemporalRecallCondition; cue?: RecallCue; unknownReasons: string[] } {
  const unknownReasons: string[] = [];
  const explicit: Array<{ cue: 'before' | 'after' | 'recent'; condition: TemporalRecallCondition }> = [];
  let sawExplicitBefore = false;
  let sawExplicitAfter = false;
  let sawExplicitRecent = false;

  for (const match of query.matchAll(EXPLICIT_TEMPORAL)) {
    const cue = match[1].toLowerCase() as 'before' | 'after';
    if (cue === 'before') sawExplicitBefore = true;
    else sawExplicitAfter = true;
    const atMs = strictIsoToMs(match[2]);
    if (atMs === null || atMs > asOfMs) unknownReasons.push(`invalid explicit ${cue} timestamp`);
    else explicit.push({ cue, condition: { mode: cue, atMs } });
  }
  for (const match of query.matchAll(EXPLICIT_RECENT)) {
    sawExplicitRecent = true;
    const duration = durationMs(match[1], match[2]);
    if (duration === null || duration > asOfMs) {
      unknownReasons.push('invalid explicit recent window');
    } else {
      explicit.push({ cue: 'recent', condition: { mode: 'recent', sinceMs: asOfMs - duration } });
    }
  }

  const hasCurrent = containsStandaloneCue(query, 'current|latest|now');
  const plainBefore = containsStandaloneCue(query, 'before') && !sawExplicitBefore;
  const plainAfter = containsStandaloneCue(query, 'after') && !sawExplicitAfter;
  const plainRecent = containsStandaloneCue(query, 'recent') && !sawExplicitRecent;
  if (plainBefore) unknownReasons.push('before cue requires an explicit UTC timestamp');
  if (plainAfter) unknownReasons.push('after cue requires an explicit UTC timestamp');
  if (plainRecent) unknownReasons.push('recent cue requires an explicit bounded duration');

  if (explicit.length > 1 || (hasCurrent && explicit.length > 0)) {
    unknownReasons.push('multiple temporal cues are ambiguous');
    return { temporal: { mode: 'unknown' }, unknownReasons };
  }
  if (explicit.length === 1 && !plainBefore && !plainAfter && !plainRecent) {
    return { temporal: explicit[0].condition, cue: explicit[0].cue, unknownReasons };
  }
  if (hasCurrent && !plainBefore && !plainAfter && !plainRecent) {
    return { temporal: { mode: 'current' }, cue: 'current', unknownReasons };
  }
  return { temporal: { mode: 'unknown' }, unknownReasons };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsSymbol(query: string, symbol: string): boolean {
  const expression = new RegExp(
    `(?:^|[^A-Za-z0-9_$])${escapeRegex(symbol)}(?=$|[^A-Za-z0-9_$])`,
  );
  return expression.test(query);
}

function containsPath(query: string, path: string): boolean {
  const expression = new RegExp(
    `(?:^|[^A-Za-z0-9_./-])${escapeRegex(path)}(?=$|[^A-Za-z0-9_./-])`,
  );
  return expression.test(query);
}

function sortedHashMap(value: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => (
    left < right ? -1 : left > right ? 1 : 0
  )));
}

function sortedSymbolsMap(
  value: Record<string, Record<string, string>>,
): Record<string, Record<string, string>> {
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([path, symbols]) => [path, sortedHashMap(symbols)]),
  );
}

function pushCue(cues: RecallCue[], cue: RecallCue): void {
  if (!cues.includes(cue)) cues.push(cue);
}

export function deriveRecallContext(
  query: string,
  environment: RecallEnvironmentV1,
): RecallContextV1 {
  if (typeof query !== 'string') throw new Error('query must be a string');
  if (Buffer.byteLength(query) > VALIDITY_AWARE_INPUT_LIMITS.maxQueryBytes) {
    throw new Error(`query exceeds ${VALIDITY_AWARE_INPUT_LIMITS.maxQueryBytes} bytes`);
  }
  const validation = validateRecallEnvironment(environment);
  if (!validation.valid) throw new Error(validation.errors.join('\n'));

  const cues: RecallCue[] = [];
  const temporal = parseTemporal(query, environment.asOfMs);
  if (temporal.cue) pushCue(cues, temporal.cue);
  const unknownReasons = [...temporal.unknownReasons];

  const allPaths = new Set([
    ...Object.keys(environment.sourceFileSha256ByPath),
    ...Object.keys(environment.symbolsByPath),
  ]);
  const activePaths = [...allPaths]
    .filter((path) => containsPath(query, path))
    .sort();
  if (/\bcurrent file\b/i.test(query) && environment.currentPath) {
    if (!activePaths.includes(environment.currentPath)) activePaths.push(environment.currentPath);
    activePaths.sort();
  }
  if (activePaths.length > 0) pushCue(cues, 'path');

  const allSymbols = [...new Set(
    Object.values(environment.symbolsByPath).flatMap((symbols) => Object.keys(symbols)),
  )].sort();
  const activeSymbols = allSymbols.filter((symbol) => containsSymbol(query, symbol));
  if (activeSymbols.length > 0) pushCue(cues, 'symbol');

  const branchMatches = [...query.matchAll(EXPLICIT_BRANCH)].map((match) => match[1]);
  let requestedBranch: string | undefined;
  if (branchMatches.length > 1 || branchMatches.some((branch) => !validBranch(branch))) {
    unknownReasons.push('branch cue is ambiguous or invalid');
  } else if (branchMatches.length === 1) {
    requestedBranch = branchMatches[0];
    pushCue(cues, 'branch');
  }

  let requestedTestOutcome: 'pass' | 'fail' | undefined;
  if (containsStandaloneCue(query, 'tests?|spec|suite')) {
    if (environment.testCommandSha256) pushCue(cues, 'test');
    else unknownReasons.push('test cue has no explicit test-command fingerprint');
    const requestsFailure = containsStandaloneCue(query, 'fail|failed|failing|failures?');
    const requestsSuccess = containsStandaloneCue(query, 'pass|passed|passing|success|successful');
    if (requestsFailure && requestsSuccess) {
      unknownReasons.push('test outcome cue is ambiguous');
    } else if (requestsFailure) {
      requestedTestOutcome = 'fail';
    } else if (requestsSuccess) {
      requestedTestOutcome = 'pass';
    }
  }
  if (containsStandaloneCue(query, 'errors?|exceptions?|failures?|failed')) {
    if (environment.errorSha256) pushCue(cues, 'error');
    else unknownReasons.push('error cue has no explicit error fingerprint');
  }
  if (containsStandaloneCue(query, 'upgrade|upgraded|upgrading|migration')) pushCue(cues, 'upgrade');
  if (containsStandaloneCue(query, 'regression|regressed|regressing')) pushCue(cues, 'regression');

  return {
    schemaVersion: 1,
    corpusId: environment.corpusId,
    revision: environment.revision,
    branch: environment.branch,
    asOfMs: environment.asOfMs,
    ...(environment.currentPath ? { currentPath: environment.currentPath } : {}),
    sourceFileSha256ByPath: sortedHashMap(environment.sourceFileSha256ByPath),
    symbolsByPath: sortedSymbolsMap(environment.symbolsByPath),
    ...(environment.taskId ? { taskId: environment.taskId } : {}),
    ...(environment.sessionId ? { sessionId: environment.sessionId } : {}),
    ...(environment.testCommandSha256 ? { testCommandSha256: environment.testCommandSha256 } : {}),
    ...(environment.errorSha256 ? { errorSha256: environment.errorSha256 } : {}),
    query,
    temporal: temporal.temporal,
    ...(requestedBranch ? { requestedBranch } : {}),
    ...(requestedTestOutcome ? { requestedTestOutcome } : {}),
    activePaths,
    activeSymbols,
    cues,
    unknownReasons: [...new Set(unknownReasons)],
  };
}
