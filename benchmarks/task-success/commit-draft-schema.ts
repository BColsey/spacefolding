import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import {
  sameStringSet,
  sameTaskPatchHunk,
  validateTaskSuccessDiffContent,
} from './diff-parser.js';
import { isSafeRepoRelativePath, textMentionsRepoRelativePath } from './paths.js';
import { TASK_SUCCESS_LIMITS } from './schema.js';
import type { TaskPatch, TaskPatchHunk, TaskSuccessValidationResult } from './types.js';

export const TASK_SUCCESS_COMMIT_DRAFT_SCHEMA_VERSION = 1 as const;
export const TASK_SUCCESS_COMMIT_DRAFT_KIND = 'task-success-commit-draft' as const;
export const TASK_SUCCESS_COMMIT_DRAFT_GENERATOR =
  'generate-task-success-commit-drafts' as const;

export const TASK_SUCCESS_COMMIT_DRAFT_EXCLUSION_REASONS = [
  'no-parent',
  'merge-commit',
  'no-code-files',
  'size-out-of-range',
  'named-file-leak',
  'empty-query',
  'unsafe-path',
  'unsupported-diff',
  'oversized-patch',
] as const;

export type TaskSuccessCommitDraftExclusionReason =
  (typeof TASK_SUCCESS_COMMIT_DRAFT_EXCLUSION_REASONS)[number];

export type TaskSuccessCommitDraftExclusions =
  Record<TaskSuccessCommitDraftExclusionReason, number>;

export interface TaskSuccessCommitDraftDataset {
  schemaVersion: typeof TASK_SUCCESS_COMMIT_DRAFT_SCHEMA_VERSION;
  kind: typeof TASK_SUCCESS_COMMIT_DRAFT_KIND;
  repository: TaskSuccessCommitDraftRepository;
  generator: TaskSuccessCommitDraftGenerator;
  exclusions: TaskSuccessCommitDraftExclusions;
  candidateCount: number;
  candidates: TaskSuccessCommitDraft[];
}

export interface TaskSuccessCommitDraftRepository {
  path: string;
  objectFormat: 'sha1' | 'sha256';
}

export interface TaskSuccessCommitDraftGenerator {
  name: typeof TASK_SUCCESS_COMMIT_DRAFT_GENERATOR;
  maxCommits: number;
  includeTests: boolean;
  minFiles: number;
  maxFiles: number;
  limit: number;
}

export interface TaskSuccessCommitDraft {
  schemaVersion: typeof TASK_SUCCESS_COMMIT_DRAFT_SCHEMA_VERSION;
  id: string;
  status: 'draft';
  repository: {
    path: string;
    baseRevision: string;
    fixRevision: string;
  };
  task: {
    text: string;
    contamination: {
      mentionsTouchedFiles: false;
      includesGoldPatch: false;
      includesJudgeEvidence: false;
    };
  };
  goldPatch: TaskPatch;
  wrongPatch: TaskSuccessDraftPlaceholder<'curator-must-provide-explicit-wrong-patch'>;
  judge: TaskSuccessDraftPlaceholder<'curator-must-provide-deterministic-judge'>;
  hiddenEvidence: {
    goldPatch: true;
    wrongPatch: true;
    judge: true;
    touchedHunks: true;
  };
  reproducibility: {
    source: 'commit-derived';
    sourceRevision: string;
    parentRevision: string;
    generator: typeof TASK_SUCCESS_COMMIT_DRAFT_GENERATOR;
  };
}

export interface TaskSuccessDraftPlaceholder<Reason extends string> {
  kind: 'placeholder';
  reason: Reason;
}

const FULL_GIT_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SHA256 = /^[0-9a-f]{64}$/;
const DRAFT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function exactKeys(
  errors: string[],
  record: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) errors.push(`${label}: unknown field ${key}`);
  }
}

function requireString(
  errors: string[],
  record: Record<string, unknown>,
  field: string,
  label: string,
): string | undefined {
  const value = record[field];
  if (typeof value !== 'string' || value.trim().length === 0) {
    errors.push(`${label}.${field} must be a non-empty string`);
    return undefined;
  }
  return value;
}

function requireInteger(
  errors: string[],
  record: Record<string, unknown>,
  field: string,
  label: string,
  minimum: number,
): number | undefined {
  const value = record[field];
  if (!Number.isSafeInteger(value) || (value as number) < minimum) {
    errors.push(`${label}.${field} must be an integer >= ${minimum}`);
    return undefined;
  }
  return value as number;
}

function requireBoolean(
  errors: string[],
  record: Record<string, unknown>,
  field: string,
  label: string,
): boolean | undefined {
  const value = record[field];
  if (typeof value !== 'boolean') {
    errors.push(`${label}.${field} must be a boolean`);
    return undefined;
  }
  return value;
}

function requireBooleanLiteral(
  errors: string[],
  record: Record<string, unknown>,
  field: string,
  label: string,
  expected: boolean,
): void {
  if (record[field] !== expected) errors.push(`${label}.${field} must be ${expected}`);
}

function validateAbsoluteNormalizedPath(errors: string[], path: string | undefined, label: string): void {
  if (
    path !== undefined
    && (!isAbsolute(path) || path.includes('\\') || path.includes('\0') || resolve(path) !== path)
  ) {
    errors.push(`${label} must be an absolute, lexically normalized path`);
  }
}

function validateDraftPatch(
  errors: string[],
  value: unknown,
  label: string,
): TaskPatch | undefined {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  exactKeys(errors, value, ['format', 'content', 'sha256', 'touchedFiles', 'hunks'], label);
  if (value.format !== 'git-unified-diff') {
    errors.push(`${label}.format must be git-unified-diff`);
  }
  const content = requireString(errors, value, 'content', label);
  const sha256 = requireString(errors, value, 'sha256', label);
  if (content !== undefined && byteLength(content) > TASK_SUCCESS_LIMITS.maxPatchBytes) {
    errors.push(`${label}.content exceeds ${TASK_SUCCESS_LIMITS.maxPatchBytes} bytes`);
  }
  if (sha256 !== undefined && !SHA256.test(sha256)) {
    errors.push(`${label}.sha256 must be a lowercase SHA-256 digest`);
  }
  if (content !== undefined && sha256 !== undefined && SHA256.test(sha256)) {
    const actual = createHash('sha256').update(content).digest('hex');
    if (actual !== sha256) errors.push(`${label}.sha256 does not match content`);
  }

  const touchedFiles: string[] = [];
  if (!Array.isArray(value.touchedFiles) || value.touchedFiles.length === 0) {
    errors.push(`${label}.touchedFiles must contain at least one path`);
  } else {
    value.touchedFiles.forEach((entry, index) => {
      if (!isSafeRepoRelativePath(entry)) {
        errors.push(`${label}.touchedFiles[${index}] must be a safe POSIX repository-relative path`);
      } else {
        touchedFiles.push(entry);
      }
    });
    if (new Set(touchedFiles).size !== touchedFiles.length) {
      errors.push(`${label}.touchedFiles must not contain duplicates`);
    }
  }

  const declaredHunks: TaskPatchHunk[] = [];
  if (!Array.isArray(value.hunks) || value.hunks.length === 0) {
    errors.push(`${label}.hunks must contain at least one hunk`);
  } else {
    value.hunks.forEach((hunk, index) => {
      const parsed = validateDraftHunk(errors, hunk, `${label}.hunks[${index}]`);
      if (parsed) declaredHunks.push(parsed);
    });
  }

  if (content !== undefined) {
    const parsed = validateTaskSuccessDiffContent(content, label);
    errors.push(...parsed.errors);
    if (parsed.parsed !== null && !sameStringSet(touchedFiles, parsed.parsed.files)) {
      errors.push(`${label}.touchedFiles must exactly match the patch diff paths`);
    }
    if (
      parsed.parsed !== null
      && (
        declaredHunks.length !== parsed.parsed.hunks.length
        || !declaredHunks.every((hunk, index) =>
          sameTaskPatchHunk(hunk, parsed.parsed!.hunks[index])
        )
      )
    ) {
      errors.push(`${label}.hunks must exactly match the patch hunk headers`);
    }
  }

  if (
    value.format !== 'git-unified-diff' || content === undefined || sha256 === undefined
    || !SHA256.test(sha256) || touchedFiles.length === 0 || declaredHunks.length === 0
  ) return undefined;
  return {
    format: 'git-unified-diff',
    content,
    sha256,
    touchedFiles,
    hunks: declaredHunks,
  };
}

function validateDraftHunk(
  errors: string[],
  value: unknown,
  label: string,
): TaskPatchHunk | undefined {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  exactKeys(errors, value, ['path', 'oldStart', 'oldLines', 'newStart', 'newLines'], label);
  const path = requireString(errors, value, 'path', label);
  const oldStart = requireInteger(errors, value, 'oldStart', label, 0);
  const oldLines = requireInteger(errors, value, 'oldLines', label, 0);
  const newStart = requireInteger(errors, value, 'newStart', label, 0);
  const newLines = requireInteger(errors, value, 'newLines', label, 0);
  if (path !== undefined && !isSafeRepoRelativePath(path)) {
    errors.push(`${label}.path must be a safe POSIX repository-relative path`);
  }
  if (oldLines !== undefined && oldLines > 0 && oldStart === 0) {
    errors.push(`${label}.oldStart must be positive when oldLines is positive`);
  }
  if (newLines !== undefined && newLines > 0 && newStart === 0) {
    errors.push(`${label}.newStart must be positive when newLines is positive`);
  }
  if (oldLines === 0 && newLines === 0) {
    errors.push(`${label} must change at least one line`);
  }
  if (
    path === undefined || !isSafeRepoRelativePath(path)
    || oldStart === undefined || oldLines === undefined
    || newStart === undefined || newLines === undefined
  ) return undefined;
  return { path, oldStart, oldLines, newStart, newLines };
}

function validatePlaceholder(
  errors: string[],
  value: unknown,
  label: string,
  reason: string,
): void {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return;
  }
  exactKeys(errors, value, ['kind', 'reason'], label);
  if (value.kind !== 'placeholder') errors.push(`${label}.kind must be placeholder`);
  if (value.reason !== reason) errors.push(`${label}.reason must be ${reason}`);
}

function validateExclusions(errors: string[], value: unknown, label: string): void {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return;
  }
  exactKeys(errors, value, TASK_SUCCESS_COMMIT_DRAFT_EXCLUSION_REASONS, label);
  for (const reason of TASK_SUCCESS_COMMIT_DRAFT_EXCLUSION_REASONS) {
    requireInteger(errors, value, reason, label, 0);
  }
}

function validateCandidate(
  errors: string[],
  value: unknown,
  label: string,
  datasetPath: string | undefined,
  objectFormat: 'sha1' | 'sha256' | undefined,
): string | undefined {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  exactKeys(errors, value, [
    'schemaVersion',
    'id',
    'status',
    'repository',
    'task',
    'goldPatch',
    'wrongPatch',
    'judge',
    'hiddenEvidence',
    'reproducibility',
  ], label);
  if (value.schemaVersion !== TASK_SUCCESS_COMMIT_DRAFT_SCHEMA_VERSION) {
    errors.push(`${label}.schemaVersion must be ${TASK_SUCCESS_COMMIT_DRAFT_SCHEMA_VERSION}`);
  }
  if (value.status !== 'draft') errors.push(`${label}.status must be draft`);
  const id = requireString(errors, value, 'id', label);
  if (id !== undefined && !DRAFT_ID.test(id)) errors.push(`${label}.id must match ${DRAFT_ID.source}`);

  let baseRevision: string | undefined;
  let fixRevision: string | undefined;
  if (!isRecord(value.repository)) {
    errors.push(`${label}.repository must be an object`);
  } else {
    const repositoryLabel = `${label}.repository`;
    exactKeys(errors, value.repository, ['path', 'baseRevision', 'fixRevision'], repositoryLabel);
    const path = requireString(errors, value.repository, 'path', repositoryLabel);
    validateAbsoluteNormalizedPath(errors, path, `${repositoryLabel}.path`);
    if (datasetPath !== undefined && path !== datasetPath) {
      errors.push(`${repositoryLabel}.path must match dataset repository.path`);
    }
    baseRevision = requireString(errors, value.repository, 'baseRevision', repositoryLabel);
    fixRevision = requireString(errors, value.repository, 'fixRevision', repositoryLabel);
    if (baseRevision !== undefined && !FULL_GIT_OID.test(baseRevision)) {
      errors.push(`${repositoryLabel}.baseRevision must be a full lowercase Git object ID`);
    }
    if (fixRevision !== undefined && !FULL_GIT_OID.test(fixRevision)) {
      errors.push(`${repositoryLabel}.fixRevision must be a full lowercase Git object ID`);
    }
    if (baseRevision !== undefined && fixRevision !== undefined && baseRevision === fixRevision) {
      errors.push(`${repositoryLabel}.fixRevision must differ from baseRevision`);
    }
    const expectedLength = objectFormat === 'sha1' ? 40 : objectFormat === 'sha256' ? 64 : undefined;
    if (expectedLength !== undefined && (
      baseRevision?.length !== expectedLength || fixRevision?.length !== expectedLength
    )) {
      errors.push(`${repositoryLabel} revisions must match dataset repository.objectFormat`);
    }
  }

  if (!isRecord(value.task)) {
    errors.push(`${label}.task must be an object`);
  } else {
    const taskLabel = `${label}.task`;
    exactKeys(errors, value.task, ['text', 'contamination'], taskLabel);
    const text = requireString(errors, value.task, 'text', taskLabel);
    if (text !== undefined && byteLength(text) > TASK_SUCCESS_LIMITS.maxTaskTextBytes) {
      errors.push(`${taskLabel}.text exceeds ${TASK_SUCCESS_LIMITS.maxTaskTextBytes} bytes`);
    }
    if (!isRecord(value.task.contamination)) {
      errors.push(`${taskLabel}.contamination must be an object`);
    } else {
      const contaminationLabel = `${taskLabel}.contamination`;
      exactKeys(errors, value.task.contamination, [
        'mentionsTouchedFiles',
        'includesGoldPatch',
        'includesJudgeEvidence',
      ], contaminationLabel);
      requireBooleanLiteral(errors, value.task.contamination, 'mentionsTouchedFiles', contaminationLabel, false);
      requireBooleanLiteral(errors, value.task.contamination, 'includesGoldPatch', contaminationLabel, false);
      requireBooleanLiteral(errors, value.task.contamination, 'includesJudgeEvidence', contaminationLabel, false);
    }
  }

  const goldPatch = validateDraftPatch(errors, value.goldPatch, `${label}.goldPatch`);
  validatePlaceholder(
    errors,
    value.wrongPatch,
    `${label}.wrongPatch`,
    'curator-must-provide-explicit-wrong-patch',
  );
  validatePlaceholder(
    errors,
    value.judge,
    `${label}.judge`,
    'curator-must-provide-deterministic-judge',
  );

  if (!isRecord(value.hiddenEvidence)) {
    errors.push(`${label}.hiddenEvidence must be an object`);
  } else {
    const hiddenLabel = `${label}.hiddenEvidence`;
    exactKeys(errors, value.hiddenEvidence, ['goldPatch', 'wrongPatch', 'judge', 'touchedHunks'], hiddenLabel);
    requireBooleanLiteral(errors, value.hiddenEvidence, 'goldPatch', hiddenLabel, true);
    requireBooleanLiteral(errors, value.hiddenEvidence, 'wrongPatch', hiddenLabel, true);
    requireBooleanLiteral(errors, value.hiddenEvidence, 'judge', hiddenLabel, true);
    requireBooleanLiteral(errors, value.hiddenEvidence, 'touchedHunks', hiddenLabel, true);
  }

  if (!isRecord(value.reproducibility)) {
    errors.push(`${label}.reproducibility must be an object`);
  } else {
    const reproducibilityLabel = `${label}.reproducibility`;
    exactKeys(
      errors,
      value.reproducibility,
      ['source', 'sourceRevision', 'parentRevision', 'generator'],
      reproducibilityLabel,
    );
    if (value.reproducibility.source !== 'commit-derived') {
      errors.push(`${reproducibilityLabel}.source must be commit-derived`);
    }
    if (value.reproducibility.generator !== TASK_SUCCESS_COMMIT_DRAFT_GENERATOR) {
      errors.push(`${reproducibilityLabel}.generator must be ${TASK_SUCCESS_COMMIT_DRAFT_GENERATOR}`);
    }
    if (value.reproducibility.sourceRevision !== fixRevision) {
      errors.push(`${reproducibilityLabel}.sourceRevision must match repository.fixRevision`);
    }
    if (value.reproducibility.parentRevision !== baseRevision) {
      errors.push(`${reproducibilityLabel}.parentRevision must match repository.baseRevision`);
    }
  }

  if (goldPatch !== undefined && isRecord(value.task) && typeof value.task.text === 'string') {
    const lower = value.task.text.toLowerCase();
    for (const path of goldPatch.touchedFiles) {
      if (textMentionsRepoRelativePath(lower, path)) {
        errors.push(`${label}.task.text exposes hidden file evidence: ${path}`);
      }
    }
    if (value.task.text.includes(goldPatch.content.trim())) {
      errors.push(`${label}.task.text exposes a control patch`);
    }
  }

  return id;
}

export function validateTaskSuccessCommitDraftDataset(
  value: unknown,
  source = 'task-success commit draft dataset',
): TaskSuccessValidationResult {
  const errors: string[] = [];
  if (!isRecord(value)) return { valid: false, errors: [`${source} must be an object`] };
  exactKeys(errors, value, [
    'schemaVersion',
    'kind',
    'repository',
    'generator',
    'exclusions',
    'candidateCount',
    'candidates',
  ], source);
  if (value.schemaVersion !== TASK_SUCCESS_COMMIT_DRAFT_SCHEMA_VERSION) {
    errors.push(`${source}.schemaVersion must be ${TASK_SUCCESS_COMMIT_DRAFT_SCHEMA_VERSION}`);
  }
  if (value.kind !== TASK_SUCCESS_COMMIT_DRAFT_KIND) {
    errors.push(`${source}.kind must be ${TASK_SUCCESS_COMMIT_DRAFT_KIND}`);
  }

  let repositoryPath: string | undefined;
  let repositoryObjectFormat: 'sha1' | 'sha256' | undefined;
  if (!isRecord(value.repository)) {
    errors.push(`${source}.repository must be an object`);
  } else {
    const repositoryLabel = `${source}.repository`;
    exactKeys(errors, value.repository, ['path', 'objectFormat'], repositoryLabel);
    repositoryPath = requireString(errors, value.repository, 'path', repositoryLabel);
    validateAbsoluteNormalizedPath(errors, repositoryPath, `${repositoryLabel}.path`);
    if (value.repository.objectFormat !== 'sha1' && value.repository.objectFormat !== 'sha256') {
      errors.push(`${repositoryLabel}.objectFormat must be sha1 or sha256`);
    } else {
      repositoryObjectFormat = value.repository.objectFormat;
    }
  }

  let generatorLimit: number | undefined;
  if (!isRecord(value.generator)) {
    errors.push(`${source}.generator must be an object`);
  } else {
    const generatorLabel = `${source}.generator`;
    exactKeys(errors, value.generator, [
      'name',
      'maxCommits',
      'includeTests',
      'minFiles',
      'maxFiles',
      'limit',
    ], generatorLabel);
    if (value.generator.name !== TASK_SUCCESS_COMMIT_DRAFT_GENERATOR) {
      errors.push(`${generatorLabel}.name must be ${TASK_SUCCESS_COMMIT_DRAFT_GENERATOR}`);
    }
    const maxCommits = requireInteger(errors, value.generator, 'maxCommits', generatorLabel, 1);
    requireBoolean(errors, value.generator, 'includeTests', generatorLabel);
    const minFiles = requireInteger(errors, value.generator, 'minFiles', generatorLabel, 1);
    const maxFiles = requireInteger(errors, value.generator, 'maxFiles', generatorLabel, 1);
    const limit = requireInteger(errors, value.generator, 'limit', generatorLabel, 1);
    generatorLimit = limit;
    if (
      minFiles !== undefined && maxFiles !== undefined && minFiles > maxFiles
    ) {
      errors.push(`${generatorLabel}.minFiles must not exceed maxFiles`);
    }
    if (maxCommits !== undefined && limit !== undefined && limit > maxCommits) {
      errors.push(`${generatorLabel}.limit must not exceed maxCommits`);
    }
  }

  validateExclusions(errors, value.exclusions, `${source}.exclusions`);

  const candidateCount = requireInteger(errors, value, 'candidateCount', source, 0);
  if (!Array.isArray(value.candidates)) {
    errors.push(`${source}.candidates must be an array`);
  } else {
    if (candidateCount !== undefined && value.candidates.length !== candidateCount) {
      errors.push(`${source}.candidateCount must equal candidates.length`);
    }
    if (candidateCount !== undefined && generatorLimit !== undefined && candidateCount > generatorLimit) {
      errors.push(`${source}.candidateCount must not exceed generator.limit`);
    }
    if (value.candidates.length > TASK_SUCCESS_LIMITS.maxTasks) {
      errors.push(`${source}.candidates must contain no more than ${TASK_SUCCESS_LIMITS.maxTasks} entries`);
    }
    const ids = new Set<string>();
    value.candidates.forEach((candidate, index) => {
      const id = validateCandidate(
        errors,
        candidate,
        `${source}.candidates[${index}]`,
        repositoryPath,
        repositoryObjectFormat,
      );
      if (id !== undefined) {
        if (ids.has(id)) errors.push(`${source}.candidates contains duplicate id ${id}`);
        ids.add(id);
      }
    });
  }

  return { valid: errors.length === 0, errors };
}

export function parseTaskSuccessCommitDraftDataset(
  value: unknown,
  source = 'task-success commit draft dataset',
): TaskSuccessCommitDraftDataset {
  const result = validateTaskSuccessCommitDraftDataset(value, source);
  if (!result.valid) throw new Error(result.errors.join('\n'));
  return value as TaskSuccessCommitDraftDataset;
}

export function loadTaskSuccessCommitDraftDataset(path: string): TaskSuccessCommitDraftDataset {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to read task-success commit draft dataset at ${path}: ${detail}`);
  }
  if (!stat.isFile()) throw new Error(`Task-success commit draft dataset must be a regular file: ${path}`);
  if (stat.size > TASK_SUCCESS_LIMITS.maxDatasetBytes) {
    throw new Error(`Task-success commit draft dataset exceeds ${TASK_SUCCESS_LIMITS.maxDatasetBytes} bytes: ${path}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Malformed task-success commit draft JSON at ${path}: ${detail}`);
  }
  return parseTaskSuccessCommitDraftDataset(parsed, path);
}
