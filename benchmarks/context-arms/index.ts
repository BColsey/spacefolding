import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import {
  parseTaskSuccessDataset,
  TASK_SUCCESS_LIMITS,
  toTaskSuccessPublicTask,
} from '../task-success/schema.js';
import { isSafeRepoRelativePath } from '../task-success/paths.js';
import {
  isFullGitOid,
  isStableEvidenceId,
  parseEvidenceAnchorSidecar,
} from '../validity-aware/anchor-schema.js';
import { deriveRecallContext, validateRecallEnvironment } from '../validity-aware/conditions.js';
import { rerankByValidity } from '../validity-aware/rerank.js';
import { VALIDITY_AWARE_INPUT_LIMITS } from '../validity-aware/types.js';
import type { RetrievalResult, RetrievalSource } from '../../src/core/retriever.js';
import type {
  TaskJudge,
  TaskSuccessDataset,
  TaskSuccessPublicTask,
  TaskSuccessTask,
} from '../task-success/types.js';
import type {
  EvidenceAnchorV1,
  EvidenceAnchorSidecarV1,
  RecallEnvironmentV1,
  ValidityDiagnostic,
  ValidityRerankCandidate,
  ValidityRerankConfig,
} from '../validity-aware/types.js';

export const CONTEXT_ARM_SCHEMA_VERSION = 1 as const;

export const CONTEXT_ARM_LIMITS = Object.freeze({
  maxBudgetItems: 200,
  maxBudgetBytes: 1024 * 1024,
  maxCorpusEntries: 10_000,
  maxEntryBytes: 512 * 1024,
  maxTotalCorpusBytes: 16 * 1024 * 1024,
  /** Generous integrity ceiling; product retrieval scores are expected to be much smaller. */
  maxRetrievalScore: 1_000_000,
  maxSeed: 0xffff_ffff,
  maxInputDepth: 64,
  maxInputNodes: 250_000,
  maxInputBytes: TASK_SUCCESS_LIMITS.maxDatasetBytes,
});

export const NORMAL_CONTEXT_ARM_NAMES = [
  'no-context',
  'lexical-allowed-corpus',
  'structural-locked-pool',
  'validity-aware-locked-pool',
  'same-budget-shuffled-control',
  'same-budget-wrong-control',
] as const;

export const EVALUATOR_ONLY_CONTEXT_ARM_NAMES = [
  'oracle-hidden-context',
  'hidden-leakage-control',
] as const;

export type NormalContextArmName = (typeof NORMAL_CONTEXT_ARM_NAMES)[number];
export type EvaluatorOnlyContextArmName = (typeof EVALUATOR_ONLY_CONTEXT_ARM_NAMES)[number];
export type ContextArmReferenceArm = Extract<
  NormalContextArmName,
  'structural-locked-pool' | 'validity-aware-locked-pool'
>;

export interface ContextArmBudget {
  maxItems: number;
  /** Exact UTF-8 bytes of the complete blinded agent payload. */
  maxBytes: number;
}

export interface ContextArmCorpusIdentity {
  corpusId: string;
  revision: string;
}

export type ContextArmRegularFileMode = '100644' | '100755';

/**
 * Immutable offline blob record. `blobSha256` is a consistency digest over the
 * exact UTF-8 text; it does not authenticate that `path` resolves to that text
 * at `revision`. The trusted evaluator must derive and retain that Git
 * provenance externally. Symlinks (120000), gitlinks (160000), and
 * live-filesystem reads are outside v1.
 */
export interface ContextArmCorpusEntry {
  id: string;
  corpusId: string;
  revision: string;
  path: string;
  text: string;
  blobSha256: string;
  mode: ContextArmRegularFileMode;
}

export interface ContextArmLockedPoolEntry extends ContextArmCorpusEntry {
  result: RetrievalResult;
}

export interface ContextArmValidityStateInput {
  environment: RecallEnvironmentV1;
  anchorSidecar: EvidenceAnchorSidecarV1;
}

/**
 * Trusted evaluator input. It deliberately contains the full strict dataset;
 * only a public task projection can cross into an agent payload.
 */
export interface ContextArmExperimentInput {
  schemaVersion: typeof CONTEXT_ARM_SCHEMA_VERSION;
  dataset: TaskSuccessDataset;
  taskId: string;
  arms: NormalContextArmName[];
  corpus: ContextArmCorpusIdentity;
  budget: ContextArmBudget;
  seed: number;
  selfSearchPolicy: 'none';
  controlReferenceArm: ContextArmReferenceArm | null;
  validityConfig: Extract<ValidityRerankConfig, { enabled: true }>;
  allowedCorpus: ContextArmCorpusEntry[];
  lockedPool: ContextArmLockedPoolEntry[];
  validityState: ContextArmValidityStateInput | null;
}

/** The only object intended to cross the evaluator-to-agent boundary. */
export interface ContextArmAgentPayload {
  schemaVersion: typeof CONTEXT_ARM_SCHEMA_VERSION;
  dryRun: true;
  task: TaskSuccessPublicTask;
  context: Array<{
    path: string;
    text: string;
  }>;
}

export interface ContextArmMaterializedAuditIdentity {
  count: number;
  totalTextBytes: number;
  sha256: string;
}

export interface ContextArmRunAudit {
  arm: NormalContextArmName;
  leakage: 'none' | 'non-hidden-control';
  agentPayloadBytes: number;
  agentPayloadSha256: string;
  selectedItemCount: number;
  selectedItemIdsSha256: string;
  diagnosticsSha256: string | null;
  control: null | {
    referenceArm: ContextArmReferenceArm;
    referencePayloadBytes: number;
    exactItemCountMatched: true;
    exactPayloadBytesMatched: true;
    disjointFromReference: boolean;
  };
}

/** Evaluator-only: never pass this object or its run labels to an agent/model. */
export interface ContextArmEvaluatorAudit {
  schemaVersion: typeof CONTEXT_ARM_SCHEMA_VERSION;
  dryRun: true;
  empiricalClaimMade: false;
  datasetSha256: string;
  taskId: string;
  corpus: ContextArmCorpusIdentity;
  budget: ContextArmBudget;
  seed: number;
  selfSearchPolicy: 'none';
  excludedJudgeScope: {
    count: number;
    sha256: string;
  };
  allowedCorpus: ContextArmMaterializedAuditIdentity;
  lockedPool: ContextArmMaterializedAuditIdentity;
  validityConfigSha256: string;
  validityStateSha256: string | null;
  runs: ContextArmRunAudit[];
}

export interface ContextArmExperimentResult {
  /** Index-aligned with evaluatorAudit.runs; payload objects contain no arm label. */
  agentPayloads: ContextArmAgentPayload[];
  evaluatorAudit: ContextArmEvaluatorAudit;
}

export interface ContextArmValidationResult {
  valid: boolean;
  errors: string[];
}

interface ParsedExperimentInput extends Omit<ContextArmExperimentInput, 'dataset'> {
  dataset: TaskSuccessDataset;
  task: TaskSuccessTask;
  datasetSha256: string;
}

interface RankedEntry {
  entry: ContextArmLockedPoolEntry | ContextArmCorpusEntry;
  score: number;
  providerRank: number;
}

interface SelectedRun {
  arm: NormalContextArmName;
  entries: Array<ContextArmLockedPoolEntry | ContextArmCorpusEntry>;
  payload: ContextArmAgentPayload;
  payloadBytes: number;
  diagnostics: ValidityDiagnostic[] | null;
  control: ContextArmRunAudit['control'];
}

const NORMAL_ARM_SET = new Set<string>(NORMAL_CONTEXT_ARM_NAMES);
const CONTROL_ARM_SET = new Set<NormalContextArmName>([
  'same-budget-shuffled-control',
  'same-budget-wrong-control',
]);
const VALID_RETRIEVAL_SOURCES = new Set<RetrievalSource>([
  'structural',
  'vector',
  'fts',
  'graph',
  'dependency',
]);
const SHA256 = /^[0-9a-f]{64}$/;
const MIN_DISTINCTIVE_PATCH_LITERAL_BYTES = 8;
const INPUT_KEYS = [
  'schemaVersion',
  'dataset',
  'taskId',
  'arms',
  'corpus',
  'budget',
  'seed',
  'selfSearchPolicy',
  'controlReferenceArm',
  'validityConfig',
  'allowedCorpus',
  'lockedPool',
  'validityState',
] as const;
const CORPUS_KEYS = ['corpusId', 'revision'] as const;
const BUDGET_KEYS = ['maxItems', 'maxBytes'] as const;
const CONFIG_KEYS = ['enabled', 'candidateWindow', 'weight'] as const;
const ENTRY_KEYS = ['id', 'corpusId', 'revision', 'path', 'text', 'blobSha256', 'mode'] as const;
const LOCKED_ENTRY_KEYS = [...ENTRY_KEYS, 'result'] as const;
const RESULT_KEYS = ['chunkId', 'score', 'sources', 'sourceScores', 'reasons'] as const;
const SOURCE_SCORE_KEYS = ['structural', 'vector', 'fts', 'graph', 'dependency', 'final'] as const;
const VALIDITY_STATE_KEYS = ['environment', 'anchorSidecar'] as const;
const NORMAL_ENVIRONMENT_KEYS = [
  'schemaVersion',
  'corpusId',
  'revision',
  'branch',
  'asOfMs',
  'currentPath',
  'sourceFileSha256ByPath',
  'symbolsByPath',
] as const;
const FORBIDDEN_AGENT_KEYS = new Set([
  'arm',
  'goldPatch',
  'wrongPatch',
  'judge',
  'hiddenEvidence',
  'hunks',
  'touchedHunks',
  'oracle',
  'leakage',
  'filters',
  'excludedPaths',
  'diagnostics',
  'score',
  'reasons',
  'providerRank',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function byteCompare(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'));
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const actual = Object.keys(value);
  const allowedSet = new Set(allowed);
  for (const key of actual) {
    if (!allowedSet.has(key)) throw new Error(`${label}: unknown field ${key}`);
  }
  for (const key of allowed) {
    if (!Object.hasOwn(value, key)) throw new Error(`${label}: missing field ${key}`);
  }
}

function exactKeysWithOptional(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`${label}: unknown field ${key}`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) throw new Error(`${label}: missing field ${key}`);
  }
}

function snapshotPlainData(value: unknown, label = 'context-arm input'): unknown {
  const seen = new WeakSet<object>();
  let nodes = 0;
  let bytes = 0;

  const account = (valueBytes: number): void => {
    bytes += valueBytes;
    if (bytes > CONTEXT_ARM_LIMITS.maxInputBytes) {
      throw new Error(`${label} exceeds ${CONTEXT_ARM_LIMITS.maxInputBytes} bounded input bytes`);
    }
  };

  const visit = (current: unknown, depth: number, path: string): unknown => {
    nodes += 1;
    if (nodes > CONTEXT_ARM_LIMITS.maxInputNodes) {
      throw new Error(`${label} exceeds ${CONTEXT_ARM_LIMITS.maxInputNodes} input nodes`);
    }
    if (depth > CONTEXT_ARM_LIMITS.maxInputDepth) {
      throw new Error(`${label} exceeds depth ${CONTEXT_ARM_LIMITS.maxInputDepth}`);
    }
    if (current === null || typeof current === 'boolean') return current;
    if (typeof current === 'string') {
      account(Buffer.byteLength(current, 'utf8'));
      return current;
    }
    if (typeof current === 'number') {
      if (!Number.isFinite(current)) throw new Error(`${path} must be a finite JSON number`);
      return Object.is(current, -0) ? 0 : current;
    }
    if (typeof current !== 'object') throw new Error(`${path} must contain only JSON data`);
    if (seen.has(current)) throw new Error(`${path} must not contain cycles or shared object references`);
    seen.add(current);

    if (Array.isArray(current)) {
      if (Object.getPrototypeOf(current) !== Array.prototype) {
        throw new Error(`${path} must be a plain array`);
      }
      const descriptors = Object.getOwnPropertyDescriptors(current);
      const ownKeys = Reflect.ownKeys(descriptors);
      for (const key of ownKeys) {
        if (typeof key === 'symbol') throw new Error(`${path} must not contain symbol properties`);
        if (key === 'length') continue;
        const index = Number(key);
        if (!Number.isSafeInteger(index) || index < 0 || String(index) !== key) {
          throw new Error(`${path} must not contain non-index array properties`);
        }
        const descriptor = descriptors[key];
        if (!descriptor.enumerable || !('value' in descriptor)) {
          throw new Error(`${path}[${key}] must be an enumerable data property`);
        }
      }
      const output: unknown[] = [];
      for (let index = 0; index < current.length; index += 1) {
        if (!Object.hasOwn(current, index)) throw new Error(`${path} must not contain sparse array holes`);
        output.push(visit(descriptors[String(index)].value, depth + 1, `${path}[${index}]`));
      }
      return output;
    }

    const prototype = Object.getPrototypeOf(current);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error(`${path} must be a plain object with own data properties`);
    }
    const descriptors = Object.getOwnPropertyDescriptors(current);
    const output = Object.create(null) as Record<string, unknown>;
    for (const key of Reflect.ownKeys(descriptors)) {
      if (typeof key === 'symbol') throw new Error(`${path} must not contain symbol properties`);
      const descriptor = descriptors[key];
      if (!descriptor.enumerable || !('value' in descriptor)) {
        throw new Error(`${path}.${key} must be an enumerable data property`);
      }
      account(Buffer.byteLength(key, 'utf8'));
      Object.defineProperty(output, key, {
        value: visit(descriptor.value, depth + 1, `${path}.${key}`),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return output;
  };

  return visit(value, 0, label);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
  }
  return value;
}

function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('canonical JSON does not accept non-finite numbers');
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (!isRecord(value)) throw new Error('canonical JSON accepts only plain JSON data');
  return `{${Object.keys(value)
    .sort(byteCompare)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(',')}}`;
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function blobSha256(text: string): string {
  return sha256(text);
}

function hash32(seed: number, ...parts: string[]): number {
  const hash = createHash('sha256');
  hash.update(String(seed));
  for (const part of parts) {
    hash.update('\0');
    hash.update(part);
  }
  return hash.digest().readUInt32BE(0);
}

function parseCorpusIdentity(value: unknown): ContextArmCorpusIdentity {
  if (!isRecord(value)) throw new Error('context-arm corpus must be an object');
  exactKeys(value, CORPUS_KEYS, 'context-arm corpus');
  if (!isStableEvidenceId(value.corpusId)) throw new Error('context-arm corpusId must be stable');
  if (!isFullGitOid(value.revision)) throw new Error('context-arm revision must be a full lowercase Git OID');
  return { corpusId: value.corpusId, revision: value.revision };
}

function parseBudget(value: unknown): ContextArmBudget {
  if (!isRecord(value)) throw new Error('context-arm budget must be an object');
  exactKeys(value, BUDGET_KEYS, 'context-arm budget');
  if (
    !Number.isSafeInteger(value.maxItems)
    || (value.maxItems as number) < 0
    || (value.maxItems as number) > CONTEXT_ARM_LIMITS.maxBudgetItems
  ) throw new Error(`context-arm maxItems must be in [0, ${CONTEXT_ARM_LIMITS.maxBudgetItems}]`);
  if (
    !Number.isSafeInteger(value.maxBytes)
    || (value.maxBytes as number) < 0
    || (value.maxBytes as number) > CONTEXT_ARM_LIMITS.maxBudgetBytes
  ) throw new Error(`context-arm maxBytes must be in [0, ${CONTEXT_ARM_LIMITS.maxBudgetBytes}]`);
  return { maxItems: value.maxItems as number, maxBytes: value.maxBytes as number };
}

function parseValidityConfig(value: unknown): Extract<ValidityRerankConfig, { enabled: true }> {
  if (!isRecord(value)) throw new Error('context-arm validityConfig must be an object');
  exactKeys(value, CONFIG_KEYS, 'context-arm validityConfig');
  if (value.enabled !== true) throw new Error('context-arm validityConfig.enabled must be true');
  if (
    !Number.isSafeInteger(value.candidateWindow)
    || (value.candidateWindow as number) < 1
    || (value.candidateWindow as number) > 200
  ) throw new Error('context-arm validityConfig.candidateWindow must be in [1, 200]');
  if (!Number.isFinite(value.weight) || (value.weight as number) <= 0 || (value.weight as number) > 0.25) {
    throw new Error('context-arm validityConfig.weight must be finite and in (0, 0.25]');
  }
  return {
    enabled: true,
    candidateWindow: value.candidateWindow as number,
    weight: value.weight as number,
  };
}

function parseRetrievalResult(value: unknown, entryId: string): RetrievalResult {
  if (!isRecord(value)) throw new Error(`locked entry ${entryId}.result must be an object`);
  exactKeysWithOptional(
    value,
    RESULT_KEYS.filter((key) => key !== 'sourceScores'),
    ['sourceScores'],
    `locked entry ${entryId}.result`,
  );
  if (value.chunkId !== entryId) throw new Error(`locked entry ${entryId} result.chunkId must match id`);
  if (
    !Number.isFinite(value.score)
    || (value.score as number) < 0
    || (value.score as number) > CONTEXT_ARM_LIMITS.maxRetrievalScore
  ) {
    throw new Error(
      `locked entry ${entryId} score must be in [0, ${CONTEXT_ARM_LIMITS.maxRetrievalScore}]`,
    );
  }
  if (
    !Array.isArray(value.sources)
    || value.sources.length < 1
    || value.sources.length > VALID_RETRIEVAL_SOURCES.size
    || !value.sources.every((source) => typeof source === 'string' && VALID_RETRIEVAL_SOURCES.has(source as RetrievalSource))
    || new Set(value.sources).size !== value.sources.length
  ) throw new Error(`locked entry ${entryId} sources are invalid`);
  const sources = [...value.sources] as RetrievalSource[];
  let sourceScores: RetrievalResult['sourceScores'];
  if (value.sourceScores !== undefined) {
    if (!isRecord(value.sourceScores)) throw new Error(`locked entry ${entryId} sourceScores must be an object`);
    const rawSourceScores = value.sourceScores;
    exactKeys(rawSourceScores, SOURCE_SCORE_KEYS, `locked entry ${entryId} sourceScores`);
    if (!SOURCE_SCORE_KEYS.every((key) => (
      Number.isFinite(rawSourceScores[key])
      && (rawSourceScores[key] as number) >= 0
      && (rawSourceScores[key] as number) <= CONTEXT_ARM_LIMITS.maxRetrievalScore
    ))) {
      throw new Error(
        `locked entry ${entryId} sourceScores must be in [0, ${CONTEXT_ARM_LIMITS.maxRetrievalScore}]`,
      );
    }
    if (rawSourceScores.final !== value.score) {
      throw new Error(`locked entry ${entryId} sourceScores.final must equal result.score`);
    }
    for (const source of VALID_RETRIEVAL_SOURCES) {
      const componentScore = rawSourceScores[source] as number;
      if (componentScore > (rawSourceScores.final as number)) {
        throw new Error(
          `locked entry ${entryId} sourceScores.${source} must not exceed sourceScores.final`,
        );
      }
      const positive = componentScore > 0;
      const declared = sources.includes(source);
      if (positive && !declared) {
        throw new Error(
          `locked entry ${entryId} sourceScores.${source} is positive but ${source} is not declared in sources`,
        );
      }
      if (!positive && declared) {
        throw new Error(
          `locked entry ${entryId} sourceScores.${source} must be positive when ${source} is declared in sources`,
        );
      }
    }
    sourceScores = Object.fromEntries(
      SOURCE_SCORE_KEYS.map((key) => [key, rawSourceScores[key] as number]),
    ) as NonNullable<RetrievalResult['sourceScores']>;
  }
  if (
    !Array.isArray(value.reasons)
    || value.reasons.length > VALIDITY_AWARE_INPUT_LIMITS.maxReasons
    || !value.reasons.every((reason) => (
      typeof reason === 'string'
      && Buffer.byteLength(reason, 'utf8') <= VALIDITY_AWARE_INPUT_LIMITS.maxReasonBytes
    ))
  ) throw new Error(`locked entry ${entryId} reasons are invalid`);
  return {
    chunkId: entryId,
    score: value.score as number,
    sources,
    ...(sourceScores ? { sourceScores } : {}),
    reasons: [...value.reasons] as string[],
  };
}

function parseAttestedEntries(
  value: unknown,
  corpus: ContextArmCorpusIdentity,
  locked: false,
): ContextArmCorpusEntry[];
function parseAttestedEntries(
  value: unknown,
  corpus: ContextArmCorpusIdentity,
  locked: true,
): ContextArmLockedPoolEntry[];
function parseAttestedEntries(
  value: unknown,
  corpus: ContextArmCorpusIdentity,
  locked: boolean,
): Array<ContextArmCorpusEntry | ContextArmLockedPoolEntry> {
  if (!Array.isArray(value)) throw new Error(`${locked ? 'locked pool' : 'allowed corpus'} must be an array`);
  if (value.length > CONTEXT_ARM_LIMITS.maxCorpusEntries) {
    throw new Error(`${locked ? 'locked pool' : 'allowed corpus'} exceeds the entry limit`);
  }
  const seen = new Set<string>();
  let totalTextBytes = 0;
  return value.map((raw, index) => {
    if (!isRecord(raw)) throw new Error(`${locked ? 'locked pool' : 'allowed corpus'} entry ${index} must be an object`);
    exactKeys(raw, locked ? LOCKED_ENTRY_KEYS : ENTRY_KEYS, `${locked ? 'locked pool' : 'allowed corpus'} entry ${index}`);
    if (!isStableEvidenceId(raw.id)) throw new Error(`entry ${index}.id must be stable`);
    if (seen.has(raw.id)) throw new Error(`entry id ${raw.id} is duplicated`);
    seen.add(raw.id);
    if (raw.corpusId !== corpus.corpusId) throw new Error(`entry ${raw.id} corpusId does not match`);
    if (raw.revision !== corpus.revision) throw new Error(`entry ${raw.id} revision does not match`);
    if (!isSafeRepoRelativePath(raw.path)) throw new Error(`entry ${raw.id}.path must be safe`);
    if (typeof raw.text !== 'string') throw new Error(`entry ${raw.id}.text must be a string`);
    const textBytes = Buffer.byteLength(raw.text, 'utf8');
    totalTextBytes += textBytes;
    if (textBytes > CONTEXT_ARM_LIMITS.maxEntryBytes) throw new Error(`entry ${raw.id} exceeds the per-entry byte limit`);
    if (totalTextBytes > CONTEXT_ARM_LIMITS.maxTotalCorpusBytes) {
      throw new Error(`${locked ? 'locked pool' : 'allowed corpus'} exceeds the aggregate text byte limit`);
    }
    if (!SHA256.test(String(raw.blobSha256)) || raw.blobSha256 !== blobSha256(raw.text)) {
      throw new Error(`entry ${raw.id}.blobSha256 does not attest exact text`);
    }
    if (raw.mode !== '100644' && raw.mode !== '100755') {
      throw new Error(`entry ${raw.id}.mode must be a regular Git blob mode (symlinks/gitlinks are rejected)`);
    }
    const base: ContextArmCorpusEntry = {
      id: raw.id,
      corpusId: raw.corpusId,
      revision: raw.revision,
      path: raw.path,
      text: raw.text,
      blobSha256: raw.blobSha256,
      mode: raw.mode,
    };
    return locked
      ? { ...base, result: parseRetrievalResult(raw.result, raw.id) }
      : base;
  });
}

function parseArms(value: unknown): NormalContextArmName[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > NORMAL_CONTEXT_ARM_NAMES.length) {
    throw new Error('context-arm arms must be a non-empty bounded array');
  }
  const arms: NormalContextArmName[] = [];
  for (const arm of value) {
    if (typeof arm !== 'string' || !NORMAL_ARM_SET.has(arm)) {
      throw new Error(`context-arm arm ${String(arm)} is not a normal arm`);
    }
    if (arms.includes(arm as NormalContextArmName)) throw new Error(`context-arm arm ${arm} is duplicated`);
    arms.push(arm as NormalContextArmName);
  }
  return NORMAL_CONTEXT_ARM_NAMES.filter((arm) => arms.includes(arm));
}

function parseExperimentInput(value: unknown): ParsedExperimentInput {
  const snapshot = snapshotPlainData(value) as unknown;
  if (!isRecord(snapshot)) throw new Error('context-arm experiment input must be a plain object');
  exactKeys(snapshot, INPUT_KEYS, 'context-arm experiment input');
  if (snapshot.schemaVersion !== 1) throw new Error('context-arm experiment schemaVersion must be 1');

  const dataset = parseTaskSuccessDataset(snapshot.dataset, 'context-arm experiment dataset');
  if (typeof snapshot.taskId !== 'string') throw new Error('context-arm taskId must be a string');
  const task = dataset.tasks.find((candidate) => candidate.id === snapshot.taskId);
  if (!task) throw new Error(`context-arm taskId ${snapshot.taskId} is absent from the strict dataset`);
  const arms = parseArms(snapshot.arms);
  const corpus = parseCorpusIdentity(snapshot.corpus);
  if (corpus.revision !== task.repository.baseRevision) {
    throw new Error('context-arm corpus revision must equal the task baseRevision');
  }
  const budget = parseBudget(snapshot.budget);
  if (
    !Number.isSafeInteger(snapshot.seed)
    || (snapshot.seed as number) < 0
    || (snapshot.seed as number) > CONTEXT_ARM_LIMITS.maxSeed
  ) throw new Error(`context-arm seed must be in [0, ${CONTEXT_ARM_LIMITS.maxSeed}]`);
  if (snapshot.selfSearchPolicy !== 'none') throw new Error('context-arm selfSearchPolicy must be none');
  const controlReferenceArm = snapshot.controlReferenceArm;
  if (
    controlReferenceArm !== null
    && controlReferenceArm !== 'structural-locked-pool'
    && controlReferenceArm !== 'validity-aware-locked-pool'
  ) throw new Error('context-arm controlReferenceArm is invalid');
  const hasControl = arms.some((arm) => CONTROL_ARM_SET.has(arm));
  if (hasControl && (controlReferenceArm === null || !arms.includes(controlReferenceArm))) {
    throw new Error('context-arm controls require their reference arm in the same batch');
  }
  if (!hasControl && controlReferenceArm !== null) {
    throw new Error('context-arm controlReferenceArm must be null when no control is requested');
  }
  const validityConfig = parseValidityConfig(snapshot.validityConfig);
  if (
    arms.includes('validity-aware-locked-pool')
    && Buffer.byteLength(task.task.text, 'utf8') > VALIDITY_AWARE_INPUT_LIMITS.maxQueryBytes
  ) throw new Error(`validity-aware task text exceeds ${VALIDITY_AWARE_INPUT_LIMITS.maxQueryBytes} bytes`);

  const allowedCorpus = parseAttestedEntries(snapshot.allowedCorpus, corpus, false);
  const lockedPool = parseAttestedEntries(snapshot.lockedPool, corpus, true);
  if (snapshot.validityState !== null && !isRecord(snapshot.validityState)) {
    throw new Error('context-arm validityState must be null or an object');
  }
  return deepFreeze({
    schemaVersion: 1,
    dataset,
    datasetSha256: sha256(canonicalJson(dataset)),
    taskId: snapshot.taskId,
    task,
    arms,
    corpus,
    budget,
    seed: snapshot.seed as number,
    selfSearchPolicy: 'none' as const,
    controlReferenceArm: controlReferenceArm as ContextArmReferenceArm | null,
    validityConfig,
    allowedCorpus,
    lockedPool,
    validityState: snapshot.validityState as ContextArmValidityStateInput | null,
  });
}

export function validateContextArmExperimentInput(value: unknown): ContextArmValidationResult {
  try {
    // Validation is deliberately executable-contract validation: a value is
    // valid only when every requested arm/control can be materialized without
    // hidden evidence, provenance ambiguity, or budget mismatch.
    runContextArmExperiment(value);
    return { valid: true, errors: [] };
  } catch (error) {
    return { valid: false, errors: [error instanceof Error ? error.message : String(error)] };
  }
}

function judgeScopePaths(judge: TaskJudge): string[] {
  const paths = judge.kind === 'scoped-command'
    ? judge.scope
    : judge.kind === 'vitest'
      ? judge.tests.map(test => test.path)
      : judge.assertions.map((assertion) => assertion.path);
  return [...new Set(paths)].sort(byteCompare);
}

function filterExcluded<T extends ContextArmCorpusEntry>(entries: readonly T[], excluded: ReadonlySet<string>): T[] {
  return entries.filter((entry) => !excluded.has(entry.path));
}

function distinctiveAddedPatchLines(content: string): string[] {
  const lines = new Set<string>();
  let inHunk = false;
  for (const line of content.split('\n')) {
    if (line.startsWith('diff --git ')) {
      inHunk = false;
      continue;
    }
    if (line.startsWith('@@')) {
      inHunk = true;
      continue;
    }
    // File headers occur before the first hunk, so every `+` line while in a
    // hunk is content, including source text that itself begins with `++`.
    if (!inHunk || !line.startsWith('+')) continue;
    const literal = line.slice(1).trim();
    if (
      Buffer.byteLength(literal, 'utf8') >= MIN_DISTINCTIVE_PATCH_LITERAL_BYTES
      && /[\p{L}\p{N}_$]/u.test(literal)
    ) lines.add(literal);
  }
  return [...lines].sort(byteCompare);
}

function assertNoDirectHiddenEvidence(
  entries: readonly ContextArmCorpusEntry[],
  task: TaskSuccessTask,
): void {
  const hiddenNeedles = [task.goldPatch.content.trim(), task.wrongPatch.content.trim()];
  if (task.judge.kind === 'file-assertion') {
    for (const assertion of task.judge.assertions) {
      if ('value' in assertion && assertion.value.length > 0) hiddenNeedles.push(assertion.value);
    }
  }
  const hiddenJudgePathLiterals = [...new Set(judgeScopePaths(task.judge).flatMap((path) => [
    path,
    path.slice(path.lastIndexOf('/') + 1),
  ]))].filter((literal) => literal.length > 0);
  const distinctivePatchLines = [
    ...distinctiveAddedPatchLines(task.goldPatch.content),
    ...distinctiveAddedPatchLines(task.wrongPatch.content),
  ];
  const reservedLabels = [
    ...EVALUATOR_ONLY_CONTEXT_ARM_NAMES,
    'same-budget-shuffled-control',
    'same-budget-wrong-control',
    'hidden-evidence',
  ];
  for (const entry of entries) {
    if (hiddenNeedles.some((needle) => needle.length > 0 && entry.text.includes(needle))) {
      throw new Error(`entry ${entry.id} directly contains hidden patch/judge evidence`);
    }
    const agentVisibleSurface = `${entry.path}\n${entry.text}`;
    const lowerAgentVisibleSurface = agentVisibleSurface.toLowerCase();
    if (hiddenJudgePathLiterals.some((literal) => lowerAgentVisibleSurface.includes(literal.toLowerCase()))) {
      throw new Error(`entry ${entry.id} contains an exact hidden judge path literal`);
    }
    // This is an intentionally narrow literal lint, not a claim that semantic or
    // encoded patch leakage can be detected automatically. Short/punctuation-only
    // additions are excluded to avoid treating ordinary syntax as hidden evidence.
    if (distinctivePatchLines.some((literal) => agentVisibleSurface.includes(literal))) {
      throw new Error(`entry ${entry.id} contains an exact distinctive added control-patch line`);
    }
    const labelSurface = `${entry.id}\n${entry.path}\n${entry.text}`.toLowerCase();
    if (reservedLabels.some((label) => labelSurface.includes(label))) {
      throw new Error(`entry ${entry.id} exposes an evaluator-only/control label`);
    }
  }
}

function tokenSet(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const match of text.matchAll(/[A-Za-z0-9_]+/g)) {
    const token = match[0].toLowerCase();
    if (token.length > 1) tokens.add(token);
  }
  return tokens;
}

function lexicalScore(entry: ContextArmCorpusEntry, queryTokens: ReadonlySet<string>): number {
  if (queryTokens.size === 0) return 0;
  const frequencies = new Map<string, number>();
  for (const match of `${entry.path}\n${entry.text}`.matchAll(/[A-Za-z0-9_]+/g)) {
    const token = match[0].toLowerCase();
    if (token.length <= 1) continue;
    frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
  }
  const pathTokens = tokenSet(entry.path);
  let score = 0;
  for (const token of queryTokens) {
    score += frequencies.get(token) ?? 0;
    if (pathTokens.has(token)) score += 2;
  }
  return score;
}

function lexicalRanking(query: string, entries: readonly ContextArmCorpusEntry[]): RankedEntry[] {
  const tokens = tokenSet(query);
  return entries.map((entry, index) => ({ entry, providerRank: index + 1, score: lexicalScore(entry, tokens) }))
    .sort((left, right) => (
      right.score - left.score
      || byteCompare(left.entry.path, right.entry.path)
      || byteCompare(left.entry.id, right.entry.id)
    ));
}

function structuralRanking(entries: readonly ContextArmLockedPoolEntry[]): RankedEntry[] {
  return entries.map((entry, index) => ({
    entry,
    providerRank: index + 1,
    score: entry.result.sourceScores?.structural
      ?? (entry.result.sources.includes('structural') ? entry.result.score : 0),
  })).sort((left, right) => (
    right.score - left.score
    || (right.entry as ContextArmLockedPoolEntry).result.score
      - (left.entry as ContextArmLockedPoolEntry).result.score
    || byteCompare(left.entry.id, right.entry.id)
  ));
}

function parseValidityState(
  raw: ContextArmValidityStateInput | null,
  input: ParsedExperimentInput,
  fullPool: readonly ContextArmLockedPoolEntry[],
  filteredPool: readonly ContextArmLockedPoolEntry[],
  excluded: ReadonlySet<string>,
): {
  environment: RecallEnvironmentV1;
  anchors: ReadonlyMap<string, EvidenceAnchorV1>;
  stateSha256: string;
} {
  if (raw === null || !isRecord(raw)) throw new Error('validity-aware arm requires materialized validityState');
  exactKeys(raw, VALIDITY_STATE_KEYS, 'context-arm validityState');
  if (!isRecord(raw.environment)) throw new Error('context-arm validityState.environment must be an object');
  const environmentKeys = Object.keys(raw.environment);
  for (const key of environmentKeys) {
    if (!NORMAL_ENVIRONMENT_KEYS.includes(key as (typeof NORMAL_ENVIRONMENT_KEYS)[number])) {
      throw new Error(`normal validity environment field ${key} is evaluator/hidden-state unsupported`);
    }
  }
  const environmentValidation = validateRecallEnvironment(raw.environment);
  if (!environmentValidation.valid) throw new Error(environmentValidation.errors.join('\n'));
  if (raw.environment.corpusId !== input.corpus.corpusId || raw.environment.revision !== input.corpus.revision) {
    throw new Error('validity environment corpus identity does not match experiment');
  }
  const fullCandidates = fullPool.map(toValidityCandidate);
  const anchors = parseEvidenceAnchorSidecar(raw.anchorSidecar, fullCandidates.map((candidate) => candidate.chunk));
  const filteredIds = new Set(filteredPool.map((entry) => entry.id));
  const filteredAnchors = new Map([...anchors].filter(([id]) => filteredIds.has(id)));
  const environment: RecallEnvironmentV1 = {
    schemaVersion: 1,
    corpusId: raw.environment.corpusId,
    revision: raw.environment.revision,
    branch: raw.environment.branch,
    asOfMs: raw.environment.asOfMs,
    ...(raw.environment.currentPath !== undefined && !excluded.has(raw.environment.currentPath)
      ? { currentPath: raw.environment.currentPath }
      : {}),
    sourceFileSha256ByPath: Object.fromEntries(
      Object.entries(raw.environment.sourceFileSha256ByPath).filter(([path]) => !excluded.has(path)),
    ),
    symbolsByPath: Object.fromEntries(
      Object.entries(raw.environment.symbolsByPath).filter(([path]) => !excluded.has(path)),
    ),
  };
  return {
    environment: deepFreeze(environment),
    anchors: filteredAnchors,
    stateSha256: sha256(canonicalJson(raw)),
  };
}

function toValidityCandidate(entry: ContextArmLockedPoolEntry): ValidityRerankCandidate {
  return {
    chunk: {
      id: entry.id,
      corpusId: entry.corpusId,
      path: entry.path,
      text: entry.text,
    },
    result: entry.result,
  };
}

function validityRanking(
  input: ParsedExperimentInput,
  entries: readonly ContextArmLockedPoolEntry[],
  environment: RecallEnvironmentV1,
  anchors: ReadonlyMap<string, EvidenceAnchorV1>,
): { ranked: RankedEntry[]; diagnostics: ValidityDiagnostic[] } {
  const candidates = entries.map(toValidityCandidate);
  const output = rerankByValidity({
    candidates,
    anchors,
    context: deriveRecallContext(input.task.task.text, environment),
    config: input.validityConfig,
  });
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const providerRank = new Map(entries.map((entry, index) => [entry.id, index + 1]));
  const diagnostic = new Map(output.diagnostics.map((entry) => [entry.chunkId, entry]));
  return {
    ranked: output.ranked.map((candidate) => ({
      entry: byId.get(candidate.chunk.id)!,
      providerRank: providerRank.get(candidate.chunk.id)!,
      score: diagnostic.get(candidate.chunk.id)?.rankScore ?? candidate.result.score,
    })),
    diagnostics: output.diagnostics,
  };
}

function makeAgentPayload(
  task: TaskSuccessPublicTask,
  entries: readonly (ContextArmCorpusEntry | ContextArmLockedPoolEntry)[],
): ContextArmAgentPayload {
  return {
    schemaVersion: 1,
    dryRun: true,
    task: { ...task },
    context: entries.map((entry) => ({ path: entry.path, text: entry.text })),
  };
}

export function serializeContextArmAgentPayload(payload: ContextArmAgentPayload): string {
  return JSON.stringify(payload);
}

function payloadBytes(payload: ContextArmAgentPayload): number {
  return Buffer.byteLength(serializeContextArmAgentPayload(payload), 'utf8');
}

function payloadBytesFromSerializedItems(
  emptyPayloadBytes: number,
  serializedItemBytes: number,
  itemCount: number,
): number {
  // `emptyPayloadBytes` already contains the `[]` context delimiters. Replacing
  // that empty array with N serialized items adds every item plus N-1 commas.
  return emptyPayloadBytes + serializedItemBytes + Math.max(0, itemCount - 1);
}

function assertBlindedAgentPayload(payload: ContextArmAgentPayload): void {
  const stack: unknown[] = [payload];
  let visited = 0;
  while (stack.length > 0) {
    const value = stack.pop();
    visited += 1;
    if (visited > 10_000) throw new Error('agent payload exceeds bounded structure');
    if (Array.isArray(value)) {
      stack.push(...value);
      continue;
    }
    if (!isRecord(value)) continue;
    for (const [key, nested] of Object.entries(value)) {
      if (FORBIDDEN_AGENT_KEYS.has(key)) throw new Error(`agent payload contains forbidden evaluator field ${key}`);
      stack.push(nested);
    }
  }
}

function selectWithinBudget(
  task: TaskSuccessPublicTask,
  ranked: readonly RankedEntry[],
  budget: ContextArmBudget,
): { entries: Array<ContextArmCorpusEntry | ContextArmLockedPoolEntry>; payload: ContextArmAgentPayload; bytes: number } {
  const empty = makeAgentPayload(task, []);
  const emptyBytes = payloadBytes(empty);
  if (emptyBytes > budget.maxBytes) {
    throw new Error(`context-arm budget ${budget.maxBytes} cannot contain the minimum ${emptyBytes}-byte blinded payload`);
  }
  const selected: Array<ContextArmCorpusEntry | ContextArmLockedPoolEntry> = [];
  let serializedItemBytes = 0;
  let bytes = emptyBytes;
  for (const candidate of ranked) {
    if (selected.length >= budget.maxItems) break;
    const candidateBytes = agentItemBytes(candidate.entry);
    const proposedBytes = payloadBytesFromSerializedItems(
      emptyBytes,
      serializedItemBytes + candidateBytes,
      selected.length + 1,
    );
    if (proposedBytes > budget.maxBytes) continue;
    selected.push(candidate.entry);
    serializedItemBytes += candidateBytes;
    bytes = proposedBytes;
  }
  const payload = makeAgentPayload(task, selected);
  const actualBytes = payloadBytes(payload);
  if (actualBytes !== bytes) {
    throw new Error(`internal context-arm byte-accounting mismatch: expected ${bytes}, serialized ${actualBytes}`);
  }
  assertBlindedAgentPayload(payload);
  return { entries: selected, payload: deepFreeze(payload), bytes };
}

function shuffledEntries(
  entries: readonly (ContextArmCorpusEntry | ContextArmLockedPoolEntry)[],
  seed: number,
): Array<ContextArmCorpusEntry | ContextArmLockedPoolEntry> {
  if (entries.length < 2) throw new Error('shuffled control requires at least two selected reference items');
  const shuffled = [...entries].sort((left, right) => (
    hash32(seed, left.id, left.path) - hash32(seed, right.id, right.path)
    || byteCompare(left.id, right.id)
  ));
  if (shuffled.every((entry, index) => entry.id === entries[index].id)) {
    shuffled.push(shuffled.shift()!);
  }
  return shuffled;
}

function agentItemBytes(entry: ContextArmCorpusEntry | ContextArmLockedPoolEntry): number {
  return Buffer.byteLength(JSON.stringify({ path: entry.path, text: entry.text }), 'utf8');
}

function wrongEntries(
  input: ParsedExperimentInput,
  pool: readonly ContextArmLockedPoolEntry[],
  reference: readonly (ContextArmCorpusEntry | ContextArmLockedPoolEntry)[],
): ContextArmLockedPoolEntry[] {
  if (reference.length === 0) throw new Error('wrong control requires at least one selected reference item');
  const referenceIds = new Set(reference.map((entry) => entry.id));
  const referencePayloadItems = new Set(reference.map((entry) => canonicalJson({ path: entry.path, text: entry.text })));
  const tokens = tokenSet(input.task.task.text);
  const ranked = pool
    .filter((entry) => !referenceIds.has(entry.id))
    .filter((entry) => !referencePayloadItems.has(canonicalJson({ path: entry.path, text: entry.text })))
    .map((entry) => ({ entry, score: lexicalScore(entry, tokens), tie: hash32(input.seed, entry.id, entry.path) }))
    .sort((left, right) => (
      left.score - right.score
      || left.tie - right.tie
      || byteCompare(left.entry.path, right.entry.path)
      || byteCompare(left.entry.id, right.entry.id)
    ));
  const buckets = new Map<number, ContextArmLockedPoolEntry[]>();
  for (const candidate of ranked) {
    const size = agentItemBytes(candidate.entry);
    const bucket = buckets.get(size) ?? [];
    bucket.push(candidate.entry);
    buckets.set(size, bucket);
  }
  const selected: ContextArmLockedPoolEntry[] = [];
  for (const requiredSize of reference.map(agentItemBytes).sort((left, right) => left - right)) {
    const bucket = buckets.get(requiredSize);
    const candidate = bucket?.shift();
    if (!candidate) {
      throw new Error('unable to construct a disjoint wrong control with exact item count and payload bytes');
    }
    selected.push(candidate);
  }
  const rankById = new Map(ranked.map((candidate, index) => [candidate.entry.id, index]));
  selected.sort((left, right) => (rankById.get(left.id)! - rankById.get(right.id)!));
  return selected;
}

function materializedIdentity(entries: readonly ContextArmCorpusEntry[]): ContextArmMaterializedAuditIdentity {
  return {
    count: entries.length,
    totalTextBytes: entries.reduce((sum, entry) => sum + Buffer.byteLength(entry.text, 'utf8'), 0),
    sha256: sha256(canonicalJson(entries)),
  };
}

function selectedIdsSha256(entries: readonly ContextArmCorpusEntry[]): string {
  return sha256(canonicalJson(entries.map((entry) => entry.id)));
}

export function runContextArmExperiment(value: unknown): ContextArmExperimentResult {
  const input = parseExperimentInput(value);
  const publicTask = deepFreeze(toTaskSuccessPublicTask(input.task));
  const publicText = publicTask.text.toLowerCase();
  for (const label of [...EVALUATOR_ONLY_CONTEXT_ARM_NAMES, ...CONTROL_ARM_SET]) {
    if (publicText.includes(label)) {
      throw new Error(`public task text exposes evaluator-only/control label ${label}`);
    }
  }
  const excludedPaths = judgeScopePaths(input.task.judge);
  const excluded = new Set(excludedPaths);

  // All inputs were snapshotted before execution. Filter once here and once
  // immediately before ranking to make the hidden boundary explicit.
  const allowedCorpus = deepFreeze(filterExcluded(input.allowedCorpus, excluded));
  const lockedPool = deepFreeze(filterExcluded(input.lockedPool, excluded));
  assertNoDirectHiddenEvidence(allowedCorpus, input.task);
  assertNoDirectHiddenEvidence(lockedPool, input.task);
  const needsLockedPool = input.arms.some((arm) => arm !== 'no-context' && arm !== 'lexical-allowed-corpus');
  if (needsLockedPool && lockedPool.length === 0) throw new Error('requested locked-pool arms require a non-empty filtered pool');

  let validityState: ReturnType<typeof parseValidityState> | null = null;
  if (input.arms.includes('validity-aware-locked-pool')) {
    validityState = parseValidityState(input.validityState, input, input.lockedPool, lockedPool, excluded);
  } else if (input.validityState !== null) {
    throw new Error('validityState must be null when validity-aware arm is not requested');
  }

  const rankings = new Map<ContextArmReferenceArm | 'lexical-allowed-corpus', {
    ranked: RankedEntry[];
    diagnostics: ValidityDiagnostic[] | null;
  }>();
  if (input.arms.includes('lexical-allowed-corpus')) {
    rankings.set('lexical-allowed-corpus', {
      ranked: lexicalRanking(input.task.task.text, filterExcluded(allowedCorpus, excluded)),
      diagnostics: null,
    });
  }
  if (input.arms.includes('structural-locked-pool')) {
    rankings.set('structural-locked-pool', {
      ranked: structuralRanking(filterExcluded(lockedPool, excluded)),
      diagnostics: null,
    });
  }
  if (input.arms.includes('validity-aware-locked-pool')) {
    const result = validityRanking(
      input,
      filterExcluded(lockedPool, excluded),
      validityState!.environment,
      validityState!.anchors,
    );
    rankings.set('validity-aware-locked-pool', { ranked: result.ranked, diagnostics: result.diagnostics });
  }

  const selected = new Map<NormalContextArmName, SelectedRun>();
  for (const arm of input.arms) {
    if (CONTROL_ARM_SET.has(arm)) continue;
    const ranking = arm === 'no-context'
      ? { ranked: [], diagnostics: null }
      : rankings.get(arm as ContextArmReferenceArm | 'lexical-allowed-corpus')!;
    const run = selectWithinBudget(publicTask, ranking.ranked, input.budget);
    selected.set(arm, {
      arm,
      entries: run.entries,
      payload: run.payload,
      payloadBytes: run.bytes,
      diagnostics: ranking.diagnostics,
      control: null,
    });
  }

  if (input.arms.some((arm) => CONTROL_ARM_SET.has(arm))) {
    const referenceArm = input.controlReferenceArm!;
    const reference = selected.get(referenceArm)!;
    if (input.arms.includes('same-budget-shuffled-control')) {
      const entries = shuffledEntries(reference.entries, input.seed);
      const payload = deepFreeze(makeAgentPayload(publicTask, entries));
      const serializedPayload = serializeContextArmAgentPayload(payload);
      const serializedReference = serializeContextArmAgentPayload(reference.payload);
      const bytes = Buffer.byteLength(serializedPayload, 'utf8');
      if (bytes !== reference.payloadBytes) throw new Error('shuffled control failed exact payload-byte matching');
      if (serializedPayload === serializedReference) {
        throw new Error('shuffled control must produce an observably distinct serialized agent payload');
      }
      assertBlindedAgentPayload(payload);
      selected.set('same-budget-shuffled-control', {
        arm: 'same-budget-shuffled-control',
        entries,
        payload,
        payloadBytes: bytes,
        diagnostics: null,
        control: {
          referenceArm,
          referencePayloadBytes: reference.payloadBytes,
          exactItemCountMatched: true,
          exactPayloadBytesMatched: true,
          disjointFromReference: false,
        },
      });
    }
    if (input.arms.includes('same-budget-wrong-control')) {
      const entries = wrongEntries(input, lockedPool, reference.entries);
      const payload = deepFreeze(makeAgentPayload(publicTask, entries));
      const bytes = payloadBytes(payload);
      if (entries.length !== reference.entries.length || bytes !== reference.payloadBytes) {
        throw new Error('wrong control failed exact count/payload-byte matching');
      }
      assertBlindedAgentPayload(payload);
      selected.set('same-budget-wrong-control', {
        arm: 'same-budget-wrong-control',
        entries,
        payload,
        payloadBytes: bytes,
        diagnostics: null,
        control: {
          referenceArm,
          referencePayloadBytes: reference.payloadBytes,
          exactItemCountMatched: true,
          exactPayloadBytesMatched: true,
          disjointFromReference: true,
        },
      });
    }
  }

  const orderedRuns = input.arms.map((arm) => selected.get(arm)!);
  const runAudits: ContextArmRunAudit[] = orderedRuns.map((run) => ({
    arm: run.arm,
    leakage: CONTROL_ARM_SET.has(run.arm) ? 'non-hidden-control' : 'none',
    agentPayloadBytes: run.payloadBytes,
    agentPayloadSha256: sha256(serializeContextArmAgentPayload(run.payload)),
    selectedItemCount: run.entries.length,
    selectedItemIdsSha256: selectedIdsSha256(run.entries),
    diagnosticsSha256: run.diagnostics === null ? null : sha256(canonicalJson(run.diagnostics)),
    control: run.control,
  }));
  const evaluatorAudit: ContextArmEvaluatorAudit = deepFreeze({
    schemaVersion: 1,
    dryRun: true,
    empiricalClaimMade: false,
    datasetSha256: input.datasetSha256,
    taskId: input.task.id,
    corpus: { ...input.corpus },
    budget: { ...input.budget },
    seed: input.seed,
    selfSearchPolicy: 'none',
    excludedJudgeScope: {
      count: excludedPaths.length,
      sha256: sha256(canonicalJson(excludedPaths)),
    },
    allowedCorpus: materializedIdentity(allowedCorpus),
    lockedPool: materializedIdentity(lockedPool),
    validityConfigSha256: sha256(canonicalJson(input.validityConfig)),
    validityStateSha256: validityState?.stateSha256 ?? null,
    runs: runAudits,
  });
  return deepFreeze({
    agentPayloads: orderedRuns.map((run) => run.payload),
    evaluatorAudit,
  });
}
