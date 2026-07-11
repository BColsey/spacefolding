import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export const PROMOTION_GATE_INPUT_SCHEMA_VERSION = 1 as const;
export const PROMOTION_GATE_REPORT_SCHEMA_VERSION = 1 as const;
export const PROMOTION_GATE_PROTOCOL_VERSION = 'evidence-gated-promotion-v1' as const;

export const PROMOTION_GATE_LIMITS = Object.freeze({
  maxInputBytes: 16 * 1024 * 1024,
  maxReportBytes: 16 * 1024 * 1024,
  maxTasksPerSplit: 2_000,
  maxBootstrapSamples: 20_000,
  minBootstrapSamples: 1_000,
  maxBootstrapDraws: 5_000_000,
  maxContextTokens: 10_000_000,
  maxValidationErrors: 256,
  maxCanonicalDepth: 64,
  maxCanonicalNodes: 2_000_000,
});

export type PromotionDecision = 'eligible' | 'hold' | 'invalid';
export type PromotionArmName = 'baseline' | 'candidate';

export interface PromotionMetricMdeV1 {
  taskSuccessAbsolute: number;
  contextCostRelative: number;
}

export interface PromotionGateThresholdsV1 {
  maxContextCostIncreaseRelative: number;
  minimumContextCostReductionRelative: number;
  taskSuccessNoninferiorityMargin: number;
  patchLocalityNoninferiorityMargin: number;
}

export interface PromotionBootstrapV1 {
  samples: number;
  confidence: number;
  seed: string;
}

export interface PromotionPreregistrationV1 {
  schemaVersion: 1;
  id: string;
  frozenAtUtc: string;
  frozenBeforeOutcomes: true;
  calibrationTaskIds: string[];
  holdoutTaskIds: string[];
  minimumHoldoutTasks: number;
  minimumDetectableEffects: PromotionMetricMdeV1;
  bootstrap: PromotionBootstrapV1;
  gate: PromotionGateThresholdsV1;
}

export interface PromotionTaskOutcomeV1 {
  taskId: string;
  taskSuccess: 0 | 1;
  contextTokens: number;
  patchLocality: number;
}

export interface PromotionArmOutcomesV1 {
  arm: PromotionArmName;
  collectedAtUtc: string;
  outcomes: PromotionTaskOutcomeV1[];
}

/**
 * Canonical content-consistency bindings only. These unkeyed digests do not
 * authenticate origin, custody, or when an artifact was first retained.
 * Callers must preserve the bound artifacts and freeze evidence externally.
 */
export interface PromotionRetainedArtifactsV1 {
  preregistrationSha256: string;
  calibrationTaskSetSha256: string;
  holdoutTaskSetSha256: string;
  baselineOutcomesSha256: string;
  candidateOutcomesSha256: string;
}

export interface PromotionControlFlagsV1 {
  qualificationPassed: boolean;
  leakageCheckPassed: boolean;
  positiveControlPassed: boolean;
  determinismPassed: boolean;
}

export interface PromotionGateInputV1 {
  schemaVersion: 1;
  protocolVersion: typeof PROMOTION_GATE_PROTOCOL_VERSION;
  preregistration: PromotionPreregistrationV1;
  retainedArtifacts: PromotionRetainedArtifactsV1;
  controls: PromotionControlFlagsV1;
  baseline: PromotionArmOutcomesV1;
  candidate: PromotionArmOutcomesV1;
}

export interface PromotionGateValidationResult {
  valid: boolean;
  errors: string[];
  input: PromotionGateInputV1 | null;
}

export interface PairedConfidenceIntervalV1 {
  mean: number;
  low: number;
  high: number;
  n: number;
  bootstrapSamples: number;
  confidence: number;
}

export interface PromotionPairedMetricsV1 {
  taskSuccessDifference: PairedConfidenceIntervalV1;
  contextCostRelativeSavings: PairedConfidenceIntervalV1;
  patchLocalityDifference: PairedConfidenceIntervalV1;
}

export interface PromotionBranchDiagnosticsV1 {
  evaluated: boolean;
  passed: boolean;
  requirements: Record<string, boolean | null>;
  thresholds: Record<string, number>;
}

export interface PromotionGateReportV1 {
  schemaVersion: 1;
  protocolVersion: typeof PROMOTION_GATE_PROTOCOL_VERSION;
  empiricalClaimMade: false;
  decision: PromotionDecision;
  preregistrationId: string | null;
  validationErrors: string[];
  pairedTaskIds: string[];
  pairedTaskCount: number;
  controls: PromotionControlFlagsV1 | null;
  controlsPassed: boolean;
  metrics: PromotionPairedMetricsV1 | null;
  branches: {
    taskSuccessSuperiority: PromotionBranchDiagnosticsV1;
    contextCostNoninferiority: PromotionBranchDiagnosticsV1;
  };
  canonicalDigest: {
    inputSha256: string;
    reportSha256: string;
  };
}

export interface PromotionGateReportValidationResult {
  valid: boolean;
  errors: string[];
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

const STABLE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const STRICT_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const INPUT_KEYS = ['schemaVersion', 'protocolVersion', 'preregistration', 'retainedArtifacts', 'controls', 'baseline', 'candidate'] as const;
const PREREGISTRATION_KEYS = [
  'schemaVersion',
  'id',
  'frozenAtUtc',
  'frozenBeforeOutcomes',
  'calibrationTaskIds',
  'holdoutTaskIds',
  'minimumHoldoutTasks',
  'minimumDetectableEffects',
  'bootstrap',
  'gate',
] as const;
const ARTIFACT_KEYS = [
  'preregistrationSha256',
  'calibrationTaskSetSha256',
  'holdoutTaskSetSha256',
  'baselineOutcomesSha256',
  'candidateOutcomesSha256',
] as const;
const CONTROL_KEYS = [
  'qualificationPassed',
  'leakageCheckPassed',
  'positiveControlPassed',
  'determinismPassed',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function exactKeys(errors: string[], value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) errors.push(`${label}: unknown field ${key}`);
  }
}

function inspectCanonical(value: unknown, maxBytes: number, label: string): void {
  const stack: Array<{ value?: unknown; depth: number; label: string; leaving?: object }> = [
    { value, depth: 0, label },
  ];
  const active = new WeakSet<object>();
  let nodes = 0;
  let bytes = 0;
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.leaving) {
      active.delete(current.leaving);
      continue;
    }
    if (++nodes > PROMOTION_GATE_LIMITS.maxCanonicalNodes) throw new Error(`${label} exceeds the canonical node limit`);
    if (current.depth > PROMOTION_GATE_LIMITS.maxCanonicalDepth) throw new Error(`${label} exceeds the canonical depth limit`);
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
        if (!Object.prototype.hasOwnProperty.call(entry, index)) throw new Error(`${current.label} is sparse`);
        stack.push({ value: entry[index], depth: current.depth + 1, label: `${current.label}[${index}]` });
      }
    } else if (isPlainRecord(entry)) {
      if (active.has(entry)) throw new Error(`${current.label} contains a cycle`);
      active.add(entry);
      stack.push({ depth: current.depth, label: current.label, leaving: entry });
      if (Object.getOwnPropertySymbols(entry).length > 0) throw new Error(`${current.label} contains symbol keys`);
      for (const key of Object.keys(entry)) {
        bytes += byteLength(key);
        if (entry[key] === undefined) throw new Error(`${current.label}.${key} contains undefined`);
        stack.push({ value: entry[key], depth: current.depth + 1, label: `${current.label}.${key}` });
      }
    } else {
      throw new Error(`${current.label} contains an unsupported value`);
    }
    if (bytes > maxBytes) throw new Error(`${label} exceeds the canonical byte limit`);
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
  if (isPlainRecord(value)) {
    const result = Object.create(null) as Record<string, JsonValue>;
    for (const key of Object.keys(value).sort()) result[key] = canonicalize(value[key], `${label}.${key}`);
    return result;
  }
  throw new Error(`${label} contains an unsupported value`);
}

export function canonicalPromotionJson(value: unknown, maxBytes = PROMOTION_GATE_LIMITS.maxInputBytes): string {
  inspectCanonical(value, maxBytes, 'value');
  const result = `${JSON.stringify(canonicalize(value))}\n`;
  if (byteLength(result) > maxBytes) throw new Error(`value exceeds ${maxBytes} canonical bytes`);
  return result;
}

export function sha256PromotionCanonical(value: unknown): string {
  return createHash('sha256').update(canonicalPromotionJson(value), 'utf8').digest('hex');
}

function parseUtc(value: unknown, label: string, errors: string[]): number | undefined {
  if (typeof value !== 'string' || !STRICT_UTC.test(value)) {
    errors.push(`${label} must be a strict millisecond UTC timestamp`);
    return undefined;
  }
  const parsed = Date.parse(value);
  if (!Number.isSafeInteger(parsed) || new Date(parsed).toISOString() !== value) {
    errors.push(`${label} must be a valid strict UTC timestamp`);
    return undefined;
  }
  return parsed;
}

function stableId(value: unknown, label: string, errors: string[]): string | undefined {
  if (typeof value !== 'string' || !STABLE_ID.test(value)) {
    errors.push(`${label} must be a stable 1-128 character identifier`);
    return undefined;
  }
  return value;
}

function parseIdArray(value: unknown, label: string, errors: string[]): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > PROMOTION_GATE_LIMITS.maxTasksPerSplit) {
    errors.push(`${label} must contain 1-${PROMOTION_GATE_LIMITS.maxTasksPerSplit} task ids`);
    return undefined;
  }
  const ids: string[] = [];
  for (const [index, raw] of value.entries()) {
    const parsed = stableId(raw, `${label}[${index}]`, errors);
    if (parsed) ids.push(parsed);
  }
  if (new Set(ids).size !== ids.length) errors.push(`${label} must not contain duplicate task ids`);
  return ids.length === value.length ? ids : undefined;
}

function boundedFraction(value: unknown, label: string, errors: string[], allowZero: boolean): number | undefined {
  if (
    typeof value !== 'number'
    || !Number.isFinite(value)
    || value < (allowZero ? 0 : Number.MIN_VALUE)
    || value > 1
  ) {
    errors.push(`${label} must be finite and in ${allowZero ? '[0, 1]' : '(0, 1]'}`);
    return undefined;
  }
  return value;
}

function parsePreregistration(value: unknown, errors: string[]): PromotionPreregistrationV1 | undefined {
  if (!isRecord(value)) {
    errors.push('preregistration must be an object');
    return undefined;
  }
  const initial = errors.length;
  exactKeys(errors, value, PREREGISTRATION_KEYS, 'preregistration');
  if (value.schemaVersion !== 1) errors.push('preregistration.schemaVersion must be 1');
  const id = stableId(value.id, 'preregistration.id', errors);
  const frozenAtMs = parseUtc(value.frozenAtUtc, 'preregistration.frozenAtUtc', errors);
  if (value.frozenBeforeOutcomes !== true) errors.push('preregistration.frozenBeforeOutcomes must be true');
  const calibrationTaskIds = parseIdArray(value.calibrationTaskIds, 'preregistration.calibrationTaskIds', errors);
  const holdoutTaskIds = parseIdArray(value.holdoutTaskIds, 'preregistration.holdoutTaskIds', errors);
  if (calibrationTaskIds && holdoutTaskIds) {
    const calibration = new Set(calibrationTaskIds);
    if (holdoutTaskIds.some((taskId) => calibration.has(taskId))) {
      errors.push('preregistration calibration and holdout task ids must be disjoint');
    }
  }
  const minimumHoldoutTasks = value.minimumHoldoutTasks;
  if (
    !Number.isSafeInteger(minimumHoldoutTasks)
    || (minimumHoldoutTasks as number) < 2
    || (minimumHoldoutTasks as number) > PROMOTION_GATE_LIMITS.maxTasksPerSplit
  ) errors.push('preregistration.minimumHoldoutTasks must be a bounded integer >= 2');

  let minimumDetectableEffects: PromotionMetricMdeV1 | undefined;
  if (!isRecord(value.minimumDetectableEffects)) errors.push('preregistration.minimumDetectableEffects must be an object');
  else {
    exactKeys(errors, value.minimumDetectableEffects, ['taskSuccessAbsolute', 'contextCostRelative'], 'preregistration.minimumDetectableEffects');
    const taskSuccessAbsolute = boundedFraction(value.minimumDetectableEffects.taskSuccessAbsolute, 'preregistration.minimumDetectableEffects.taskSuccessAbsolute', errors, false);
    const contextCostRelative = boundedFraction(value.minimumDetectableEffects.contextCostRelative, 'preregistration.minimumDetectableEffects.contextCostRelative', errors, false);
    if (taskSuccessAbsolute !== undefined && contextCostRelative !== undefined) {
      minimumDetectableEffects = { taskSuccessAbsolute, contextCostRelative };
    }
  }

  let bootstrap: PromotionBootstrapV1 | undefined;
  if (!isRecord(value.bootstrap)) errors.push('preregistration.bootstrap must be an object');
  else {
    exactKeys(errors, value.bootstrap, ['samples', 'confidence', 'seed'], 'preregistration.bootstrap');
    const samples = value.bootstrap.samples;
    if (
      !Number.isSafeInteger(samples)
      || (samples as number) < PROMOTION_GATE_LIMITS.minBootstrapSamples
      || (samples as number) > PROMOTION_GATE_LIMITS.maxBootstrapSamples
    ) errors.push('preregistration.bootstrap.samples is outside the bounded protocol range');
    const confidence = value.bootstrap.confidence;
    if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0.8 || confidence >= 1) {
      errors.push('preregistration.bootstrap.confidence must be finite and in [0.8, 1)');
    }
    const seed = stableId(value.bootstrap.seed, 'preregistration.bootstrap.seed', errors);
    if (Number.isSafeInteger(samples) && typeof confidence === 'number' && Number.isFinite(confidence) && seed) {
      bootstrap = { samples: samples as number, confidence, seed };
    }
  }

  let gate: PromotionGateThresholdsV1 | undefined;
  if (!isRecord(value.gate)) errors.push('preregistration.gate must be an object');
  else {
    exactKeys(errors, value.gate, ['maxContextCostIncreaseRelative', 'minimumContextCostReductionRelative', 'taskSuccessNoninferiorityMargin', 'patchLocalityNoninferiorityMargin'], 'preregistration.gate');
    const maxContextCostIncreaseRelative = boundedFraction(value.gate.maxContextCostIncreaseRelative, 'preregistration.gate.maxContextCostIncreaseRelative', errors, true);
    const minimumContextCostReductionRelative = boundedFraction(value.gate.minimumContextCostReductionRelative, 'preregistration.gate.minimumContextCostReductionRelative', errors, false);
    const taskSuccessNoninferiorityMargin = boundedFraction(value.gate.taskSuccessNoninferiorityMargin, 'preregistration.gate.taskSuccessNoninferiorityMargin', errors, true);
    const patchLocalityNoninferiorityMargin = boundedFraction(value.gate.patchLocalityNoninferiorityMargin, 'preregistration.gate.patchLocalityNoninferiorityMargin', errors, true);
    if (
      maxContextCostIncreaseRelative !== undefined
      && minimumContextCostReductionRelative !== undefined
      && taskSuccessNoninferiorityMargin !== undefined
      && patchLocalityNoninferiorityMargin !== undefined
    ) gate = { maxContextCostIncreaseRelative, minimumContextCostReductionRelative, taskSuccessNoninferiorityMargin, patchLocalityNoninferiorityMargin };
  }

  if (
    errors.length !== initial || !id || frozenAtMs === undefined || !calibrationTaskIds || !holdoutTaskIds
    || !Number.isSafeInteger(minimumHoldoutTasks) || !minimumDetectableEffects || !bootstrap || !gate
  ) return undefined;
  if (bootstrap.samples * holdoutTaskIds.length > PROMOTION_GATE_LIMITS.maxBootstrapDraws) {
    errors.push('preregistration bootstrap work exceeds the deterministic draw limit');
    return undefined;
  }
  return {
    schemaVersion: 1,
    id,
    frozenAtUtc: value.frozenAtUtc as string,
    frozenBeforeOutcomes: true,
    calibrationTaskIds,
    holdoutTaskIds,
    minimumHoldoutTasks: minimumHoldoutTasks as number,
    minimumDetectableEffects,
    bootstrap,
    gate,
  };
}

function parseOutcome(value: unknown, label: string, errors: string[]): PromotionTaskOutcomeV1 | undefined {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  const initial = errors.length;
  exactKeys(errors, value, ['taskId', 'taskSuccess', 'contextTokens', 'patchLocality'], label);
  const taskId = stableId(value.taskId, `${label}.taskId`, errors);
  if (value.taskSuccess !== 0 && value.taskSuccess !== 1) errors.push(`${label}.taskSuccess must be 0 or 1`);
  if (
    !Number.isSafeInteger(value.contextTokens)
    || (value.contextTokens as number) < 1
    || (value.contextTokens as number) > PROMOTION_GATE_LIMITS.maxContextTokens
  ) errors.push(`${label}.contextTokens must be an integer in [1, ${PROMOTION_GATE_LIMITS.maxContextTokens}]`);
  const patchLocality = boundedFraction(value.patchLocality, `${label}.patchLocality`, errors, true);
  if (errors.length !== initial || !taskId || patchLocality === undefined) return undefined;
  return {
    taskId,
    taskSuccess: value.taskSuccess as 0 | 1,
    contextTokens: value.contextTokens as number,
    patchLocality,
  };
}

function parseArm(value: unknown, expectedArm: PromotionArmName, label: string, errors: string[]): PromotionArmOutcomesV1 | undefined {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  const initial = errors.length;
  exactKeys(errors, value, ['arm', 'collectedAtUtc', 'outcomes'], label);
  if (value.arm !== expectedArm) errors.push(`${label}.arm must be ${expectedArm}`);
  const collectedAtMs = parseUtc(value.collectedAtUtc, `${label}.collectedAtUtc`, errors);
  if (!Array.isArray(value.outcomes) || value.outcomes.length === 0 || value.outcomes.length > PROMOTION_GATE_LIMITS.maxTasksPerSplit) {
    errors.push(`${label}.outcomes must contain a bounded non-empty task array`);
    return undefined;
  }
  const outcomes: PromotionTaskOutcomeV1[] = [];
  for (const [index, raw] of value.outcomes.entries()) {
    const parsed = parseOutcome(raw, `${label}.outcomes[${index}]`, errors);
    if (parsed) outcomes.push(parsed);
  }
  const ids = outcomes.map((outcome) => outcome.taskId);
  if (new Set(ids).size !== ids.length) errors.push(`${label}.outcomes must not contain duplicate task ids`);
  if (errors.length !== initial || collectedAtMs === undefined || outcomes.length !== value.outcomes.length) return undefined;
  return { arm: expectedArm, collectedAtUtc: value.collectedAtUtc as string, outcomes };
}

function parseArtifacts(value: unknown, errors: string[]): PromotionRetainedArtifactsV1 | undefined {
  if (!isRecord(value)) {
    errors.push('retainedArtifacts must be an object');
    return undefined;
  }
  exactKeys(errors, value, ARTIFACT_KEYS, 'retainedArtifacts');
  const result = {} as PromotionRetainedArtifactsV1;
  let valid = true;
  for (const key of ARTIFACT_KEYS) {
    if (typeof value[key] !== 'string' || !SHA256.test(value[key])) {
      errors.push(`retainedArtifacts.${key} must be a lowercase SHA-256 digest`);
      valid = false;
    } else result[key] = value[key] as string;
  }
  return valid ? result : undefined;
}

function parseControls(value: unknown, errors: string[]): PromotionControlFlagsV1 | undefined {
  if (!isRecord(value)) {
    errors.push('controls must be an object');
    return undefined;
  }
  exactKeys(errors, value, CONTROL_KEYS, 'controls');
  let valid = true;
  const result = {} as PromotionControlFlagsV1;
  for (const key of CONTROL_KEYS) {
    if (typeof value[key] !== 'boolean') {
      errors.push(`controls.${key} must be a boolean`);
      valid = false;
    } else result[key] = value[key] as boolean;
  }
  return valid ? result : undefined;
}

function setEquals(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const rightSet = new Set(right);
  return left.every((value) => rightSet.has(value));
}

function canonicalTaskSet(ids: readonly string[]): string[] {
  return [...ids].sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
}

export function buildPromotionArtifactIdentities(input: {
  preregistration: PromotionPreregistrationV1;
  baseline: PromotionArmOutcomesV1;
  candidate: PromotionArmOutcomesV1;
}): PromotionRetainedArtifactsV1 {
  // These hashes bind the supplied objects to one another. They are not
  // signatures and deliberately make no provenance or trusted-time claim.
  return {
    preregistrationSha256: sha256PromotionCanonical(input.preregistration),
    calibrationTaskSetSha256: sha256PromotionCanonical(canonicalTaskSet(input.preregistration.calibrationTaskIds)),
    holdoutTaskSetSha256: sha256PromotionCanonical(canonicalTaskSet(input.preregistration.holdoutTaskIds)),
    baselineOutcomesSha256: sha256PromotionCanonical(input.baseline),
    candidateOutcomesSha256: sha256PromotionCanonical(input.candidate),
  };
}

export function validatePromotionGateInput(value: unknown): PromotionGateValidationResult {
  const errors: string[] = [];
  try {
    canonicalPromotionJson(value, PROMOTION_GATE_LIMITS.maxInputBytes);
  } catch (error) {
    return { valid: false, errors: [error instanceof Error ? error.message : String(error)], input: null };
  }
  if (!isRecord(value)) return { valid: false, errors: ['promotion gate input must be an object'], input: null };
  exactKeys(errors, value, INPUT_KEYS, 'input');
  if (value.schemaVersion !== 1) errors.push('input.schemaVersion must be 1');
  if (value.protocolVersion !== PROMOTION_GATE_PROTOCOL_VERSION) {
    errors.push(`input.protocolVersion must be ${PROMOTION_GATE_PROTOCOL_VERSION}`);
  }
  const preregistration = parsePreregistration(value.preregistration, errors);
  const retainedArtifacts = parseArtifacts(value.retainedArtifacts, errors);
  const controls = parseControls(value.controls, errors);
  const baseline = parseArm(value.baseline, 'baseline', 'baseline', errors);
  const candidate = parseArm(value.candidate, 'candidate', 'candidate', errors);

  if (preregistration && baseline && candidate) {
    const frozenAtMs = Date.parse(preregistration.frozenAtUtc);
    if (Date.parse(baseline.collectedAtUtc) <= frozenAtMs || Date.parse(candidate.collectedAtUtc) <= frozenAtMs) {
      errors.push('outcomes must be collected strictly after the frozen preregistration');
    }
    const baselineIds = baseline.outcomes.map((outcome) => outcome.taskId);
    const candidateIds = candidate.outcomes.map((outcome) => outcome.taskId);
    if (!setEquals(baselineIds, candidateIds)) errors.push('baseline and candidate must contain identical paired holdout task sets');
    if (
      !setEquals(baselineIds, preregistration.holdoutTaskIds)
      || !setEquals(candidateIds, preregistration.holdoutTaskIds)
    ) {
      errors.push('paired outcomes must exactly match the frozen holdout task set');
    }
    if (preregistration.holdoutTaskIds.length < preregistration.minimumHoldoutTasks) {
      errors.push('holdout task count is below the frozen minimum sample size');
    }
  }

  if (controls) {
    for (const key of CONTROL_KEYS) {
      if (!controls[key]) errors.push(`controls.${key} must pass before promotion is evaluable`);
    }
  }

  if (preregistration && baseline && candidate && retainedArtifacts) {
    const expected = buildPromotionArtifactIdentities({ preregistration, baseline, candidate });
    for (const key of ARTIFACT_KEYS) {
      if (retainedArtifacts[key] !== expected[key]) {
        errors.push(`retainedArtifacts.${key} does not match retained content`);
      }
    }
  }

  if (errors.length > PROMOTION_GATE_LIMITS.maxValidationErrors) {
    errors.splice(PROMOTION_GATE_LIMITS.maxValidationErrors, errors.length, 'validation error limit exceeded');
  }
  if (errors.length > 0 || !preregistration || !retainedArtifacts || !controls || !baseline || !candidate) {
    return { valid: false, errors, input: null };
  }
  return {
    valid: true,
    errors: [],
    input: {
      schemaVersion: 1,
      protocolVersion: PROMOTION_GATE_PROTOCOL_VERSION,
      preregistration,
      retainedArtifacts,
      controls,
      baseline,
      candidate,
    },
  };
}

function seed32(value: string): number {
  return Number.parseInt(createHash('sha256').update(value).digest('hex').slice(0, 8), 16) >>> 0;
}

function createRng(seed: string): () => number {
  let state = seed32(seed);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function pairedCi(
  values: readonly number[],
  metric: string,
  preregistration: PromotionPreregistrationV1,
): PairedConfidenceIntervalV1 {
  const rng = createRng(`${preregistration.bootstrap.seed}:${preregistration.id}:${metric}:${values.length}`);
  const resampled = new Array<number>(preregistration.bootstrap.samples);
  for (let sample = 0; sample < resampled.length; sample++) {
    let sum = 0;
    for (let index = 0; index < values.length; index++) {
      sum += values[Math.floor(rng() * values.length)];
    }
    resampled[sample] = sum / values.length;
  }
  resampled.sort((left, right) => left - right);
  const alpha = (1 - preregistration.bootstrap.confidence) / 2;
  const lowIndex = Math.floor(alpha * (resampled.length - 1));
  const highIndex = Math.ceil((1 - alpha) * (resampled.length - 1));
  return {
    mean: mean(values),
    low: resampled[lowIndex],
    high: resampled[highIndex],
    n: values.length,
    bootstrapSamples: preregistration.bootstrap.samples,
    confidence: preregistration.bootstrap.confidence,
  };
}

function unevaluatedBranch(thresholds: Record<string, number>, names: readonly string[]): PromotionBranchDiagnosticsV1 {
  return {
    evaluated: false,
    passed: false,
    requirements: Object.fromEntries(names.map((name) => [name, null])),
    thresholds,
  };
}

function invalidReport(
  value: unknown,
  inputSha256: string,
  errors: string[],
): PromotionGateReportV1 {
  const rawPreregistration = isRecord(value) && isRecord(value.preregistration) ? value.preregistration : undefined;
  const preregistrationId = rawPreregistration && typeof rawPreregistration.id === 'string' && STABLE_ID.test(rawPreregistration.id)
    ? rawPreregistration.id
    : null;
  const taskSuccessSuperiority = unevaluatedBranch({}, [
    'taskSuccessSuperiority', 'boundedContextCost', 'patchLocalityNoninferiority',
  ]);
  const contextCostNoninferiority = unevaluatedBranch({}, [
    'contextCostImprovement', 'taskSuccessNoninferiority', 'patchLocalityNoninferiority',
  ]);
  const reportWithoutDigest = {
    schemaVersion: 1 as const,
    protocolVersion: PROMOTION_GATE_PROTOCOL_VERSION,
    empiricalClaimMade: false as const,
    decision: 'invalid' as const,
    preregistrationId,
    validationErrors: [...errors],
    pairedTaskIds: [],
    pairedTaskCount: 0,
    controls: null,
    controlsPassed: false,
    metrics: null,
    branches: { taskSuccessSuperiority, contextCostNoninferiority },
    canonicalDigest: { inputSha256 },
  };
  return {
    ...reportWithoutDigest,
    canonicalDigest: {
      inputSha256,
      reportSha256: sha256PromotionCanonical(reportWithoutDigest),
    },
  };
}

export function evaluatePromotionGate(value: unknown): PromotionGateReportV1 {
  const inputSha256 = sha256PromotionCanonical(value);
  const validation = validatePromotionGateInput(value);
  if (!validation.valid || !validation.input) {
    const report = invalidReport(value, inputSha256, validation.errors);
    const reportValidation = validatePromotionGateReport(report);
    if (!reportValidation.valid) throw new Error(reportValidation.errors.join('\n'));
    return report;
  }
  const input = validation.input;
  const taskIds = canonicalTaskSet(input.preregistration.holdoutTaskIds);
  const baselineById = new Map(input.baseline.outcomes.map((outcome) => [outcome.taskId, outcome]));
  const candidateById = new Map(input.candidate.outcomes.map((outcome) => [outcome.taskId, outcome]));
  const taskSuccessDifferences: number[] = [];
  const contextSavings: number[] = [];
  const localityDifferences: number[] = [];
  for (const taskId of taskIds) {
    const baseline = baselineById.get(taskId)!;
    const candidate = candidateById.get(taskId)!;
    taskSuccessDifferences.push(candidate.taskSuccess - baseline.taskSuccess);
    contextSavings.push((baseline.contextTokens - candidate.contextTokens) / baseline.contextTokens);
    localityDifferences.push(candidate.patchLocality - baseline.patchLocality);
  }
  const metrics: PromotionPairedMetricsV1 = {
    taskSuccessDifference: pairedCi(taskSuccessDifferences, 'taskSuccessDifference', input.preregistration),
    contextCostRelativeSavings: pairedCi(contextSavings, 'contextCostRelativeSavings', input.preregistration),
    patchLocalityDifference: pairedCi(localityDifferences, 'patchLocalityDifference', input.preregistration),
  };
  const preregistration = input.preregistration;
  const localityPassed = metrics.patchLocalityDifference.low >= -preregistration.gate.patchLocalityNoninferiorityMargin;
  const taskSuccessSuperiorityPassed = metrics.taskSuccessDifference.low
    >= preregistration.minimumDetectableEffects.taskSuccessAbsolute;
  const boundedContextCostPassed = metrics.contextCostRelativeSavings.low
    >= -preregistration.gate.maxContextCostIncreaseRelative;
  const contextImprovementThreshold = Math.max(
    preregistration.gate.minimumContextCostReductionRelative,
    preregistration.minimumDetectableEffects.contextCostRelative,
  );
  const contextCostImprovementPassed = metrics.contextCostRelativeSavings.low >= contextImprovementThreshold;
  const taskSuccessNoninferiorityPassed = metrics.taskSuccessDifference.low
    >= -preregistration.gate.taskSuccessNoninferiorityMargin;

  const taskSuccessSuperiority: PromotionBranchDiagnosticsV1 = {
    evaluated: true,
    passed: taskSuccessSuperiorityPassed && boundedContextCostPassed && localityPassed,
    requirements: {
      taskSuccessSuperiority: taskSuccessSuperiorityPassed,
      boundedContextCost: boundedContextCostPassed,
      patchLocalityNoninferiority: localityPassed,
    },
    thresholds: {
      minimumTaskSuccessDifference: preregistration.minimumDetectableEffects.taskSuccessAbsolute,
      minimumContextSavings: -preregistration.gate.maxContextCostIncreaseRelative,
      minimumPatchLocalityDifference: -preregistration.gate.patchLocalityNoninferiorityMargin,
    },
  };
  const contextCostNoninferiority: PromotionBranchDiagnosticsV1 = {
    evaluated: true,
    passed: contextCostImprovementPassed && taskSuccessNoninferiorityPassed && localityPassed,
    requirements: {
      contextCostImprovement: contextCostImprovementPassed,
      taskSuccessNoninferiority: taskSuccessNoninferiorityPassed,
      patchLocalityNoninferiority: localityPassed,
    },
    thresholds: {
      minimumContextSavings: contextImprovementThreshold,
      minimumTaskSuccessDifference: -preregistration.gate.taskSuccessNoninferiorityMargin,
      minimumPatchLocalityDifference: -preregistration.gate.patchLocalityNoninferiorityMargin,
    },
  };
  const decision: PromotionDecision = taskSuccessSuperiority.passed || contextCostNoninferiority.passed
    ? 'eligible'
    : 'hold';
  const reportWithoutDigest = {
    schemaVersion: 1 as const,
    protocolVersion: PROMOTION_GATE_PROTOCOL_VERSION,
    empiricalClaimMade: false as const,
    decision,
    preregistrationId: preregistration.id,
    validationErrors: [],
    pairedTaskIds: taskIds,
    pairedTaskCount: taskIds.length,
    controls: input.controls,
    controlsPassed: true,
    metrics,
    branches: { taskSuccessSuperiority, contextCostNoninferiority },
    canonicalDigest: { inputSha256 },
  };
  const report: PromotionGateReportV1 = {
    ...reportWithoutDigest,
    canonicalDigest: {
      inputSha256,
      reportSha256: sha256PromotionCanonical(reportWithoutDigest),
    },
  };
  const reportValidation = validatePromotionGateReport(report);
  if (!reportValidation.valid) throw new Error(reportValidation.errors.join('\n'));
  return report;
}

const MIN_CONTEXT_RELATIVE_SAVINGS = 1 - PROMOTION_GATE_LIMITS.maxContextTokens;
const MAX_CONTEXT_RELATIVE_SAVINGS = 1 - (1 / PROMOTION_GATE_LIMITS.maxContextTokens);

function validCi(
  value: unknown,
  minimum = Number.NEGATIVE_INFINITY,
  maximum = Number.POSITIVE_INFINITY,
): value is PairedConfidenceIntervalV1 {
  if (!isRecord(value)) return false;
  const expectedKeys = ['mean', 'low', 'high', 'n', 'bootstrapSamples', 'confidence'];
  if (Object.keys(value).length !== expectedKeys.length || expectedKeys.some((key) => !(key in value))) return false;
  return ['mean', 'low', 'high', 'confidence'].every((key) => typeof value[key] === 'number' && Number.isFinite(value[key]))
    && Number.isSafeInteger(value.n) && (value.n as number) >= 2 && (value.n as number) <= PROMOTION_GATE_LIMITS.maxTasksPerSplit
    && Number.isSafeInteger(value.bootstrapSamples)
    && (value.bootstrapSamples as number) >= PROMOTION_GATE_LIMITS.minBootstrapSamples
    && (value.bootstrapSamples as number) <= PROMOTION_GATE_LIMITS.maxBootstrapSamples
    && (value.confidence as number) >= 0.8 && (value.confidence as number) < 1
    && (value.low as number) >= minimum
    && (value.high as number) <= maximum
    && (value.low as number) <= (value.mean as number)
    && (value.mean as number) <= (value.high as number);
}

function validMetrics(value: unknown): value is PromotionPairedMetricsV1 {
  return isRecord(value)
    && Object.keys(value).length === 3
    && validCi(value.taskSuccessDifference, -1, 1)
    && validCi(value.contextCostRelativeSavings, MIN_CONTEXT_RELATIVE_SAVINGS, MAX_CONTEXT_RELATIVE_SAVINGS)
    && validCi(value.patchLocalityDifference, -1, 1);
}

function thresholdInRange(value: unknown, minimum: number, maximum: number, minimumExclusive = false): boolean {
  return typeof value === 'number'
    && Number.isFinite(value)
    && (minimumExclusive ? value > minimum : value >= minimum)
    && value <= maximum;
}

export function validatePromotionGateReport(value: unknown): PromotionGateReportValidationResult {
  const errors: string[] = [];
  try {
    canonicalPromotionJson(value, PROMOTION_GATE_LIMITS.maxReportBytes);
  } catch (error) {
    return { valid: false, errors: [error instanceof Error ? error.message : String(error)] };
  }
  if (!isRecord(value)) return { valid: false, errors: ['promotion gate report must be an object'] };
  exactKeys(errors, value, [
    'schemaVersion', 'protocolVersion', 'empiricalClaimMade', 'decision', 'preregistrationId',
    'validationErrors', 'pairedTaskIds', 'pairedTaskCount', 'controls', 'controlsPassed',
    'metrics', 'branches', 'canonicalDigest',
  ], 'report');
  if (value.schemaVersion !== 1) errors.push('report.schemaVersion must be 1');
  if (value.protocolVersion !== PROMOTION_GATE_PROTOCOL_VERSION) errors.push('report.protocolVersion is invalid');
  if (value.empiricalClaimMade !== false) errors.push('report.empiricalClaimMade must be false');
  if (!['eligible', 'hold', 'invalid'].includes(value.decision as string)) errors.push('report.decision is invalid');
  if (value.preregistrationId !== null && (typeof value.preregistrationId !== 'string' || !STABLE_ID.test(value.preregistrationId))) {
    errors.push('report.preregistrationId is invalid');
  }
  if (
    !Array.isArray(value.validationErrors)
    || value.validationErrors.length > PROMOTION_GATE_LIMITS.maxValidationErrors
    || !value.validationErrors.every((error) => typeof error === 'string' && byteLength(error) <= 8_192)
  ) {
    errors.push('report.validationErrors must be an array of strings');
  }
  const pairedTaskIds = Array.isArray(value.pairedTaskIds) && value.pairedTaskIds.every((id) => typeof id === 'string' && STABLE_ID.test(id))
    ? value.pairedTaskIds as string[]
    : undefined;
  if (!pairedTaskIds || new Set(pairedTaskIds).size !== pairedTaskIds.length) errors.push('report.pairedTaskIds are invalid');
  if (!Number.isSafeInteger(value.pairedTaskCount) || value.pairedTaskCount !== pairedTaskIds?.length) {
    errors.push('report.pairedTaskCount is inconsistent');
  }
  if (pairedTaskIds && !isDeepStrictEqual(pairedTaskIds, canonicalTaskSet(pairedTaskIds))) {
    errors.push('report.pairedTaskIds must be in canonical order');
  }
  if (typeof value.controlsPassed !== 'boolean') errors.push('report.controlsPassed must be a boolean');
  let parsedControls: PromotionControlFlagsV1 | null | undefined;
  if (value.controls === null) parsedControls = null;
  else {
    const controlErrors: string[] = [];
    parsedControls = parseControls(value.controls, controlErrors);
    if (!parsedControls || controlErrors.length > 0) errors.push('report.controls are invalid');
  }
  if (parsedControls) {
    const allPassed = CONTROL_KEYS.every((key) => parsedControls![key]);
    if (value.controlsPassed !== allPassed) errors.push('report.controlsPassed does not match control flags');
  } else if (parsedControls === null && value.controlsPassed !== false) {
    errors.push('report without controls cannot pass controls');
  }
  const metricsValid = value.metrics === null || validMetrics(value.metrics);
  if (!metricsValid) errors.push('report.metrics are invalid');
  if (!isRecord(value.branches)) errors.push('report.branches must be an object');
  else {
    exactKeys(errors, value.branches, ['taskSuccessSuperiority', 'contextCostNoninferiority'], 'report.branches');
    for (const name of ['taskSuccessSuperiority', 'contextCostNoninferiority'] as const) {
      const branch = value.branches[name];
      if (!isRecord(branch)) {
        errors.push(`report.branches.${name} must be an object`);
        continue;
      }
      exactKeys(errors, branch, ['evaluated', 'passed', 'requirements', 'thresholds'], `report.branches.${name}`);
      if (typeof branch.evaluated !== 'boolean' || typeof branch.passed !== 'boolean') errors.push(`report.branches.${name} flags are invalid`);
      const requirementKeys = name === 'taskSuccessSuperiority'
        ? ['taskSuccessSuperiority', 'boundedContextCost', 'patchLocalityNoninferiority']
        : ['contextCostImprovement', 'taskSuccessNoninferiority', 'patchLocalityNoninferiority'];
      const thresholdKeys = ['minimumTaskSuccessDifference', 'minimumContextSavings', 'minimumPatchLocalityDifference'];
      const requirements = isRecord(branch.requirements) ? branch.requirements : undefined;
      const thresholds = isRecord(branch.thresholds) ? branch.thresholds : undefined;
      if (
        !requirements
        || Object.keys(requirements).length !== requirementKeys.length
        || requirementKeys.some((key) => !(key in requirements))
        || !Object.values(requirements).every((entry) => entry === null || typeof entry === 'boolean')
      ) {
        errors.push(`report.branches.${name}.requirements are invalid`);
      }
      if (
        !thresholds
        || (branch.evaluated === true && (
          Object.keys(thresholds).length !== thresholdKeys.length
          || thresholdKeys.some((key) => !(key in thresholds))
        ))
        || (branch.evaluated === false && Object.keys(thresholds).length !== 0)
        || !Object.values(thresholds).every((entry) => typeof entry === 'number' && Number.isFinite(entry))
      ) {
        errors.push(`report.branches.${name}.thresholds are invalid`);
      }
      if (
        branch.evaluated === true
        && thresholds
        && thresholdKeys.every((key) => typeof thresholds[key] === 'number' && Number.isFinite(thresholds[key]))
      ) {
        const thresholdRanges = name === 'taskSuccessSuperiority'
          ? {
              minimumTaskSuccessDifference: [0, 1, true] as const,
              minimumContextSavings: [-1, 0, false] as const,
              minimumPatchLocalityDifference: [-1, 0, false] as const,
            }
          : {
              minimumTaskSuccessDifference: [-1, 0, false] as const,
              minimumContextSavings: [0, 1, true] as const,
              minimumPatchLocalityDifference: [-1, 0, false] as const,
            };
        for (const [key, [minimum, maximum, minimumExclusive]] of Object.entries(thresholdRanges)) {
          if (!thresholdInRange(thresholds[key], minimum, maximum, minimumExclusive)) {
            errors.push(`report.branches.${name}.thresholds.${key} violates the preregistered branch direction`);
          }
        }

        if (validMetrics(value.metrics) && requirements) {
          const expectedRequirements = name === 'taskSuccessSuperiority'
            ? {
                taskSuccessSuperiority: value.metrics.taskSuccessDifference.low >= (thresholds.minimumTaskSuccessDifference as number),
                boundedContextCost: value.metrics.contextCostRelativeSavings.low >= (thresholds.minimumContextSavings as number),
                patchLocalityNoninferiority: value.metrics.patchLocalityDifference.low >= (thresholds.minimumPatchLocalityDifference as number),
              }
            : {
                contextCostImprovement: value.metrics.contextCostRelativeSavings.low >= (thresholds.minimumContextSavings as number),
                taskSuccessNoninferiority: value.metrics.taskSuccessDifference.low >= (thresholds.minimumTaskSuccessDifference as number),
                patchLocalityNoninferiority: value.metrics.patchLocalityDifference.low >= (thresholds.minimumPatchLocalityDifference as number),
              };
          for (const [key, expected] of Object.entries(expectedRequirements)) {
            if (requirements[key] !== expected) {
              errors.push(`report.branches.${name}.requirements.${key} does not match metrics and threshold`);
            }
          }
        }
      }
      if (branch.passed === true && (!isRecord(branch.requirements) || !Object.values(branch.requirements).every((entry) => entry === true))) {
        errors.push(`report.branches.${name}.passed is inconsistent`);
      }
      if (branch.evaluated === true && (!isRecord(branch.requirements) || Object.values(branch.requirements).some((entry) => typeof entry !== 'boolean'))) {
        errors.push(`report.branches.${name} evaluated requirements must be boolean`);
      } else if (branch.evaluated === true && isRecord(branch.requirements)) {
        const expectedPassed = Object.values(branch.requirements).every((entry) => entry === true);
        if (branch.passed !== expectedPassed) errors.push(`report.branches.${name}.passed does not match requirements`);
      }
      if (branch.evaluated === false && (branch.passed !== false || !isRecord(branch.requirements) || Object.values(branch.requirements).some((entry) => entry !== null))) {
        errors.push(`report.branches.${name} unevaluated state is inconsistent`);
      }
    }
    const taskThresholds = isRecord(value.branches.taskSuccessSuperiority)
      && isRecord(value.branches.taskSuccessSuperiority.thresholds)
      ? value.branches.taskSuccessSuperiority.thresholds
      : undefined;
    const costThresholds = isRecord(value.branches.contextCostNoninferiority)
      && isRecord(value.branches.contextCostNoninferiority.thresholds)
      ? value.branches.contextCostNoninferiority.thresholds
      : undefined;
    if (
      typeof taskThresholds?.minimumPatchLocalityDifference === 'number'
      && typeof costThresholds?.minimumPatchLocalityDifference === 'number'
      && taskThresholds.minimumPatchLocalityDifference !== costThresholds.minimumPatchLocalityDifference
    ) {
      errors.push('report branch patch-locality thresholds must match');
    }
  }
  const validationErrors = Array.isArray(value.validationErrors) ? value.validationErrors : [];
  const taskBranch = isRecord(value.branches) && isRecord(value.branches.taskSuccessSuperiority)
    ? value.branches.taskSuccessSuperiority
    : undefined;
  const costBranch = isRecord(value.branches) && isRecord(value.branches.contextCostNoninferiority)
    ? value.branches.contextCostNoninferiority
    : undefined;
  const expectedDecision: PromotionDecision = validationErrors.length > 0
    ? 'invalid'
    : taskBranch?.passed === true || costBranch?.passed === true ? 'eligible' : 'hold';
  if (value.decision !== expectedDecision) errors.push('report.decision does not match branch and validation state');
  if (value.decision === 'invalid') {
    if (
      value.metrics !== null || value.controlsPassed !== false || value.controls !== null
      || value.pairedTaskCount !== 0 || pairedTaskIds?.length !== 0 || validationErrors.length === 0
    ) errors.push('invalid reports must not expose evaluated outcomes');
  } else {
    if (
      value.metrics === null || value.controlsPassed !== true || !parsedControls
      || validationErrors.length > 0 || pairedTaskIds?.length === 0
    ) errors.push('evaluated reports require metrics and passing controls');
    if (taskBranch?.evaluated !== true || costBranch?.evaluated !== true) {
      errors.push('evaluated reports require both preregistered branches to be evaluated');
    }
    if (isRecord(value.metrics) && pairedTaskIds) {
      const intervals = Object.values(value.metrics).filter((entry) => validCi(entry));
      if (
        intervals.length === 3
        && (new Set(intervals.map((interval) => interval.bootstrapSamples)).size !== 1
          || new Set(intervals.map((interval) => interval.confidence)).size !== 1)
      ) errors.push('report metric bootstrap denominators are inconsistent');
      for (const metric of Object.values(value.metrics)) {
        if (isRecord(metric) && metric.n !== pairedTaskIds.length) errors.push('report metric denominator mismatch');
      }
    }
  }
  if (!isRecord(value.canonicalDigest)) errors.push('report.canonicalDigest must be an object');
  else {
    exactKeys(errors, value.canonicalDigest, ['inputSha256', 'reportSha256'], 'report.canonicalDigest');
    const inputSha256 = value.canonicalDigest.inputSha256;
    const reportSha256 = value.canonicalDigest.reportSha256;
    if (typeof inputSha256 !== 'string' || !SHA256.test(inputSha256)) errors.push('report input digest is invalid');
    if (typeof reportSha256 !== 'string' || !SHA256.test(reportSha256)) errors.push('report digest is invalid');
    if (typeof inputSha256 === 'string' && typeof reportSha256 === 'string' && SHA256.test(inputSha256) && SHA256.test(reportSha256)) {
      const withoutReportDigest = { ...value, canonicalDigest: { inputSha256 } };
      if (sha256PromotionCanonical(withoutReportDigest) !== reportSha256) errors.push('report digest does not match report content');
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Validates a report against the exact evidence object it claims to summarize.
 * This is the authoritative eligibility check: the standalone validator only
 * establishes report self-consistency because its digest is not a signature.
 */
export function validatePromotionGateReportForInput(
  value: unknown,
  inputValue: unknown,
): PromotionGateReportValidationResult {
  const errors = [...validatePromotionGateReport(value).errors];
  let inputSha256: string;
  try {
    inputSha256 = sha256PromotionCanonical(inputValue);
  } catch (error) {
    errors.push(`supplied promotion input cannot be canonicalized: ${error instanceof Error ? error.message : String(error)}`);
    return { valid: false, errors: [...new Set(errors)] };
  }

  if (
    !isRecord(value)
    || !isRecord(value.canonicalDigest)
    || value.canonicalDigest.inputSha256 !== inputSha256
  ) {
    errors.push('report input digest does not match the supplied input');
  }

  const inputValidation = validatePromotionGateInput(inputValue);
  if (
    inputValidation.valid
    && inputValidation.input
    && isRecord(value)
    && value.decision !== 'invalid'
    && (
      !Number.isSafeInteger(value.pairedTaskCount)
      || (value.pairedTaskCount as number) < inputValidation.input.preregistration.minimumHoldoutTasks
    )
  ) {
    errors.push('report paired task count is below the frozen minimum sample size');
  }

  let expectedReport: PromotionGateReportV1;
  try {
    expectedReport = evaluatePromotionGate(inputValue);
  } catch (error) {
    errors.push(`supplied promotion input cannot be evaluated: ${error instanceof Error ? error.message : String(error)}`);
    return { valid: false, errors: [...new Set(errors)] };
  }
  if (!isDeepStrictEqual(value, expectedReport)) {
    errors.push('report does not match the canonical evaluation for the supplied input');
  }
  const uniqueErrors = [...new Set(errors)];
  return { valid: uniqueErrors.length === 0, errors: uniqueErrors };
}

export function promotionReportsEqual(left: PromotionGateReportV1, right: PromotionGateReportV1): boolean {
  return isDeepStrictEqual(left, right);
}
