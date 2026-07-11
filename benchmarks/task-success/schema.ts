import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { basename, isAbsolute, resolve } from 'node:path';
import {
  TASK_SUCCESS_SCHEMA_VERSION,
  type FileAssertion,
  type TaskPatch,
  type TaskPatchHunk,
  type TaskSuccessDataset,
  type TaskSuccessPublicTask,
  type TaskSuccessTask,
  type TaskSuccessValidationResult,
} from './types.js';

export const TASK_SUCCESS_LIMITS = {
  maxDatasetBytes: 64 * 1024 * 1024,
  maxTasks: 10_000,
  maxTaskTextBytes: 32 * 1024,
  maxPatchBytes: 2 * 1024 * 1024,
  maxAssertionValueBytes: 64 * 1024,
  maxCommandArgs: 32,
  maxTimeoutMs: 5 * 60 * 1000,
  maxOutputBytes: 1024 * 1024,
} as const;

export const NODE_TEST_POLICY_ENV_KEYS = [
  'CI',
  'LANG',
  'LC_ALL',
  'NO_COLOR',
  'TZ',
] as const;

const NODE_TEST_POLICY_ENV_KEY_SET = new Set<string>(NODE_TEST_POLICY_ENV_KEYS);
const FULL_GIT_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SHA256 = /^[0-9a-f]{64}$/;
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const GENERATOR_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const SAFE_PATH_SEGMENT = /^[A-Za-z0-9._@+][A-Za-z0-9._@+,-]*$/;

interface ParsedPatch {
  files: string[];
  hunks: TaskPatchHunk[];
}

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
  maximum = Number.MAX_SAFE_INTEGER,
): number | undefined {
  const value = record[field];
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    errors.push(`${label}.${field} must be an integer in [${minimum}, ${maximum}]`);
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

function requireStringArray(
  errors: string[],
  value: unknown,
  label: string,
  options: { min: number; max: number },
): string[] {
  if (!Array.isArray(value)) {
    errors.push(`${label} must be an array of strings`);
    return [];
  }
  if (value.length < options.min || value.length > options.max) {
    errors.push(`${label} must contain between ${options.min} and ${options.max} entries`);
  }
  const result: string[] = [];
  value.forEach((entry, index) => {
    if (typeof entry !== 'string' || entry.length === 0) {
      errors.push(`${label}[${index}] must be a non-empty string`);
    } else {
      result.push(entry);
    }
  });
  if (new Set(result).size !== result.length) errors.push(`${label} must not contain duplicates`);
  return result;
}

/**
 * Schema-v1 paths are portable POSIX-style repository-relative paths. The
 * intentionally conservative character set avoids quoted Git patch paths and
 * option-looking test targets until the runner grows a reviewed policy for them.
 */
export function isSafeRepoRelativePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  if (isAbsolute(value) || /^[A-Za-z]:/.test(value) || value.startsWith('//')) return false;
  if (value.includes('\\') || value.includes('\0') || /[\r\n\t]/.test(value)) return false;
  const segments = value.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return false;
  if (segments.some((segment) => segment.toLowerCase() === '.git')) return false;
  return segments.every((segment) => SAFE_PATH_SEGMENT.test(segment));
}

function validateSafePaths(errors: string[], paths: string[], label: string): string[] {
  const safe: string[] = [];
  paths.forEach((path, index) => {
    if (!isSafeRepoRelativePath(path)) {
      errors.push(`${label}[${index}] must be a safe POSIX repository-relative path`);
    } else {
      safe.push(path);
    }
  });
  return safe;
}

function sameStringSet(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value) => right.includes(value));
}

function sameHunk(left: TaskPatchHunk, right: TaskPatchHunk): boolean {
  return left.path === right.path
    && left.oldStart === right.oldStart
    && left.oldLines === right.oldLines
    && left.newStart === right.newStart
    && left.newLines === right.newLines;
}

function parsePatchContent(errors: string[], content: string, label: string): ParsedPatch {
  const files: string[] = [];
  const hunks: TaskPatchHunk[] = [];
  let currentPath: string | undefined;

  if (!content.endsWith('\n')) errors.push(`${label}.content must end with a newline`);
  if (/^(?:GIT binary patch|Binary files )/m.test(content)) {
    errors.push(`${label}.content must not contain a binary patch`);
  }
  if (/^(?:rename|copy) (?:from|to) /m.test(content)) {
    errors.push(`${label}.content must not contain rename or copy metadata`);
  }
  if (/^(?:old mode|new mode) /m.test(content)) {
    errors.push(`${label}.content must not contain mode changes`);
  }
  for (const match of content.matchAll(/^(?:new|deleted) file mode (\S+)$/gm)) {
    if (match[1] !== '100644' && match[1] !== '100755') {
      errors.push(`${label}.content has an unsupported file mode: ${match[1]}`);
    }
  }

  for (const line of content.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const match = /^diff --git a\/(\S+) b\/(\S+)$/.exec(line);
      if (!match || match[1] !== match[2] || !isSafeRepoRelativePath(match[1])) {
        errors.push(`${label}.content has an unsafe or unsupported diff header: ${line}`);
        currentPath = undefined;
        continue;
      }
      currentPath = match[1];
      files.push(currentPath);
      continue;
    }

    if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      const side = line.slice(4).split('\t', 1)[0];
      if (side === '/dev/null') continue;
      const expectedPrefix = line.startsWith('--- ') ? 'a/' : 'b/';
      const path = side.startsWith(expectedPrefix) ? side.slice(2) : '';
      if (!currentPath || path !== currentPath || !isSafeRepoRelativePath(path)) {
        errors.push(`${label}.content has an unsafe or mismatched file header: ${line}`);
      }
      continue;
    }

    if (line.startsWith('@@')) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(line);
      if (!match || !currentPath) {
        errors.push(`${label}.content has an unsupported hunk header: ${line}`);
        continue;
      }
      hunks.push({
        path: currentPath,
        oldStart: Number(match[1]),
        oldLines: match[2] === undefined ? 1 : Number(match[2]),
        newStart: Number(match[3]),
        newLines: match[4] === undefined ? 1 : Number(match[4]),
      });
    }
  }

  if (files.length === 0) errors.push(`${label}.content must contain at least one Git diff`);
  if (hunks.length === 0) errors.push(`${label}.content must contain at least one hunk`);
  if (new Set(files).size !== files.length) errors.push(`${label}.content must not repeat a diff path`);
  return { files, hunks };
}

function validateDeclaredHunk(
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

function validatePatch(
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

  const touchedFiles = validateSafePaths(
    errors,
    requireStringArray(errors, value.touchedFiles, `${label}.touchedFiles`, { min: 1, max: 512 }),
    `${label}.touchedFiles`,
  );
  const declaredHunks: TaskPatchHunk[] = [];
  if (!Array.isArray(value.hunks) || value.hunks.length === 0) {
    errors.push(`${label}.hunks must contain at least one hunk`);
  } else {
    value.hunks.forEach((hunk, index) => {
      const parsed = validateDeclaredHunk(errors, hunk, `${label}.hunks[${index}]`);
      if (parsed) declaredHunks.push(parsed);
    });
  }
  for (const hunk of declaredHunks) {
    if (!touchedFiles.includes(hunk.path)) {
      errors.push(`${label}.hunks path ${hunk.path} is not declared in touchedFiles`);
    }
  }
  for (const path of touchedFiles) {
    if (!declaredHunks.some((hunk) => hunk.path === path)) {
      errors.push(`${label}.touchedFiles path ${path} has no declared hunk`);
    }
  }

  if (content !== undefined) {
    const parsed = parsePatchContent(errors, content, label);
    if (!sameStringSet(touchedFiles, parsed.files)) {
      errors.push(`${label}.touchedFiles must exactly match the patch diff paths`);
    }
    if (
      declaredHunks.length !== parsed.hunks.length
      || !declaredHunks.every((hunk, index) => sameHunk(hunk, parsed.hunks[index]))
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

function isNodeTestPath(path: string): boolean {
  // Keep schema v1 on Node's stable built-in test runner surface. Directory
  // discovery and transpiled TypeScript/JSX loaders would make the command
  // policy depend on ambient files, packages, or NODE_OPTIONS.
  return /\.(?:test|spec)\.(?:js|mjs|cjs)$/.test(path);
}

function validateCommandJudge(
  errors: string[],
  value: Record<string, unknown>,
  label: string,
  patchPaths: Set<string>,
): string[] {
  exactKeys(errors, value, ['kind', 'policyId', 'args', 'scope'], label);
  if (value.policyId !== 'node-test') errors.push(`${label}.policyId must be node-test`);
  const args = validateSafePaths(
    errors,
    requireStringArray(errors, value.args, `${label}.args`, {
      min: 1,
      max: TASK_SUCCESS_LIMITS.maxCommandArgs,
    }),
    `${label}.args`,
  );
  const scope = validateSafePaths(
    errors,
    requireStringArray(errors, value.scope, `${label}.scope`, {
      min: 1,
      max: TASK_SUCCESS_LIMITS.maxCommandArgs,
    }),
    `${label}.scope`,
  );
  if (args.length !== scope.length || !args.every((arg, index) => arg === scope[index])) {
    errors.push(`${label}.args must exactly equal scope for the node-test policy`);
  }
  for (const path of scope) {
    if (!isNodeTestPath(path)) errors.push(`${label}.scope path must identify a scoped test: ${path}`);
    if (patchPaths.has(path)) errors.push(`${label}.scope path must not be modified by a control patch: ${path}`);
  }
  return scope;
}

function validateAssertion(
  errors: string[],
  value: unknown,
  label: string,
): FileAssertion | undefined {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return undefined;
  }
  const operator = value.operator;
  const presence = operator === 'exists' || operator === 'not-exists';
  const content = operator === 'contains' || operator === 'not-contains'
    || operator === 'equals' || operator === 'sha256';
  exactKeys(errors, value, presence ? ['path', 'operator'] : ['path', 'operator', 'value'], label);
  const path = requireString(errors, value, 'path', label);
  if (path !== undefined && !isSafeRepoRelativePath(path)) {
    errors.push(`${label}.path must be a safe POSIX repository-relative path`);
  }
  if (!presence && !content) {
    errors.push(`${label}.operator must be exists, not-exists, contains, not-contains, equals, or sha256`);
    return undefined;
  }
  if (presence) {
    if (path === undefined || !isSafeRepoRelativePath(path)) return undefined;
    return { path, operator };
  }
  if (typeof value.value !== 'string') {
    errors.push(`${label}.value must be a string`);
    return undefined;
  }
  if ((operator === 'contains' || operator === 'not-contains') && value.value.length === 0) {
    errors.push(`${label}.value must be non-empty for ${operator}`);
  }
  if (byteLength(value.value) > TASK_SUCCESS_LIMITS.maxAssertionValueBytes) {
    errors.push(`${label}.value exceeds ${TASK_SUCCESS_LIMITS.maxAssertionValueBytes} bytes`);
  }
  if (operator === 'sha256' && !SHA256.test(value.value)) {
    errors.push(`${label}.value must be a lowercase SHA-256 digest for sha256`);
  }
  if (path === undefined || !isSafeRepoRelativePath(path)) return undefined;
  return { path, operator, value: value.value } as FileAssertion;
}

function validateJudge(
  errors: string[],
  value: unknown,
  label: string,
  patchPaths: Set<string>,
): string[] {
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return [];
  }
  if (value.kind === 'scoped-command') {
    return validateCommandJudge(errors, value, label, patchPaths);
  }
  if (value.kind === 'file-assertion') {
    exactKeys(errors, value, ['kind', 'assertions'], label);
    if (!Array.isArray(value.assertions) || value.assertions.length === 0 || value.assertions.length > 32) {
      errors.push(`${label}.assertions must contain between 1 and 32 assertions`);
      return [];
    }
    const keys = new Set<string>();
    const paths: string[] = [];
    value.assertions.forEach((assertion, index) => {
      const parsed = validateAssertion(errors, assertion, `${label}.assertions[${index}]`);
      if (!parsed) return;
      paths.push(parsed.path);
      const key = JSON.stringify(parsed);
      if (keys.has(key)) errors.push(`${label}.assertions must not contain duplicates`);
      keys.add(key);
    });
    return paths;
  }
  exactKeys(errors, value, ['kind'], label);
  errors.push(`${label}.kind must be scoped-command or file-assertion`);
  return [];
}

function validateTaskRecord(
  errors: string[],
  value: Record<string, unknown>,
  label: string,
): string | undefined {
  exactKeys(errors, value, [
    'schemaVersion',
    'id',
    'repository',
    'task',
    'goldPatch',
    'wrongPatch',
    'judge',
    'hiddenEvidence',
    'execution',
    'reproducibility',
  ], label);
  if (value.schemaVersion !== TASK_SUCCESS_SCHEMA_VERSION) {
    errors.push(`${label}.schemaVersion must be ${TASK_SUCCESS_SCHEMA_VERSION}`);
  }
  const id = requireString(errors, value, 'id', label);
  if (id !== undefined && !TASK_ID.test(id)) {
    errors.push(`${label}.id must match ${TASK_ID.source}`);
  }

  if (!isRecord(value.repository)) {
    errors.push(`${label}.repository must be an object`);
  } else {
    const repositoryLabel = `${label}.repository`;
    exactKeys(errors, value.repository, ['path', 'baseRevision'], repositoryLabel);
    const path = requireString(errors, value.repository, 'path', repositoryLabel);
    const baseRevision = requireString(errors, value.repository, 'baseRevision', repositoryLabel);
    if (
      path !== undefined
      && (!isAbsolute(path) || path.includes('\\') || path.includes('\0') || resolve(path) !== path)
    ) {
      errors.push(`${repositoryLabel}.path must be an absolute, lexically normalized path`);
    }
    if (baseRevision !== undefined && !FULL_GIT_OID.test(baseRevision)) {
      errors.push(`${repositoryLabel}.baseRevision must be a full lowercase Git object ID`);
    }
  }

  let promptText: string | undefined;
  if (!isRecord(value.task)) {
    errors.push(`${label}.task must be an object`);
  } else {
    const taskLabel = `${label}.task`;
    exactKeys(errors, value.task, ['text', 'contamination'], taskLabel);
    promptText = requireString(errors, value.task, 'text', taskLabel);
    if (promptText !== undefined && byteLength(promptText) > TASK_SUCCESS_LIMITS.maxTaskTextBytes) {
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
      for (const field of ['mentionsTouchedFiles', 'includesGoldPatch', 'includesJudgeEvidence']) {
        const flag = requireBoolean(errors, value.task.contamination, field, contaminationLabel);
        if (flag === true) errors.push(`${contaminationLabel}.${field} must be false`);
      }
    }
  }

  const goldPatch = validatePatch(errors, value.goldPatch, `${label}.goldPatch`);
  const wrongPatch = validatePatch(errors, value.wrongPatch, `${label}.wrongPatch`);
  if (goldPatch && wrongPatch && goldPatch.sha256 === wrongPatch.sha256) {
    errors.push(`${label}.wrongPatch must differ from goldPatch`);
  }
  const patchPaths = new Set([
    ...(goldPatch?.touchedFiles ?? []),
    ...(wrongPatch?.touchedFiles ?? []),
  ]);
  const judgePaths = validateJudge(errors, value.judge, `${label}.judge`, patchPaths);

  if (!isRecord(value.hiddenEvidence)) {
    errors.push(`${label}.hiddenEvidence must be an object`);
  } else {
    const hiddenLabel = `${label}.hiddenEvidence`;
    exactKeys(errors, value.hiddenEvidence, ['goldPatch', 'wrongPatch', 'judge', 'touchedHunks'], hiddenLabel);
    for (const field of ['goldPatch', 'wrongPatch', 'judge', 'touchedHunks']) {
      if (value.hiddenEvidence[field] !== true) errors.push(`${hiddenLabel}.${field} must be true`);
    }
  }

  if (!isRecord(value.execution)) {
    errors.push(`${label}.execution must be an object`);
  } else {
    const executionLabel = `${label}.execution`;
    exactKeys(errors, value.execution, ['timeoutMs', 'maxOutputBytes', 'envAllowlist'], executionLabel);
    requireInteger(errors, value.execution, 'timeoutMs', executionLabel, 100, TASK_SUCCESS_LIMITS.maxTimeoutMs);
    requireInteger(errors, value.execution, 'maxOutputBytes', executionLabel, 1024, TASK_SUCCESS_LIMITS.maxOutputBytes);
    const envAllowlist = requireStringArray(
      errors,
      value.execution.envAllowlist,
      `${executionLabel}.envAllowlist`,
      { min: 0, max: NODE_TEST_POLICY_ENV_KEYS.length },
    );
    for (const key of envAllowlist) {
      if (!NODE_TEST_POLICY_ENV_KEY_SET.has(key)) {
        errors.push(`${executionLabel}.envAllowlist key is not allowed by node-test: ${key}`);
      }
    }
    if (isRecord(value.judge) && value.judge.kind === 'file-assertion' && envAllowlist.length > 0) {
      errors.push(`${executionLabel}.envAllowlist must be empty for a file-assertion judge`);
    }
  }

  if (!isRecord(value.reproducibility)) {
    errors.push(`${label}.reproducibility must be an object`);
  } else {
    const reproducibilityLabel = `${label}.reproducibility`;
    exactKeys(errors, value.reproducibility, ['source', 'sourceRevision', 'generator'], reproducibilityLabel);
    const source = value.reproducibility.source;
    if (source !== 'synthetic' && source !== 'commit-derived') {
      errors.push(`${reproducibilityLabel}.source must be synthetic or commit-derived`);
    }
    const sourceRevision = value.reproducibility.sourceRevision;
    if (source === 'synthetic' && sourceRevision !== null) {
      errors.push(`${reproducibilityLabel}.sourceRevision must be null for synthetic tasks`);
    }
    if (source === 'commit-derived' && (typeof sourceRevision !== 'string' || !FULL_GIT_OID.test(sourceRevision))) {
      errors.push(`${reproducibilityLabel}.sourceRevision must be a full lowercase Git object ID for commit-derived tasks`);
    }
    const generator = requireString(errors, value.reproducibility, 'generator', reproducibilityLabel);
    if (generator !== undefined && !GENERATOR_ID.test(generator)) {
      errors.push(`${reproducibilityLabel}.generator must match ${GENERATOR_ID.source}`);
    }
  }

  if (promptText !== undefined) {
    const lower = promptText.toLowerCase();
    for (const path of [...patchPaths, ...judgePaths]) {
      const pathLower = path.toLowerCase();
      const baseLower = basename(path).toLowerCase();
      if (lower.includes(pathLower) || lower.includes(baseLower)) {
        errors.push(`${label}.task.text exposes hidden file evidence: ${path}`);
      }
    }
    for (const patch of [goldPatch, wrongPatch]) {
      if (patch && promptText.includes(patch.content.trim())) {
        errors.push(`${label}.task.text exposes a control patch`);
      }
    }
  }

  return id;
}

export function validateTaskSuccessDataset(
  value: unknown,
  source = 'task-success dataset',
): TaskSuccessValidationResult {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return { valid: false, errors: [`${source} must be an object`] };
  }
  exactKeys(errors, value, ['schemaVersion', 'tasks'], source);
  if (value.schemaVersion !== TASK_SUCCESS_SCHEMA_VERSION) {
    errors.push(`${source}.schemaVersion must be ${TASK_SUCCESS_SCHEMA_VERSION}`);
  }
  if (!Array.isArray(value.tasks)) {
    errors.push(`${source}.tasks must be an array`);
    return { valid: false, errors };
  }
  if (value.tasks.length === 0 || value.tasks.length > TASK_SUCCESS_LIMITS.maxTasks) {
    errors.push(`${source}.tasks must contain between 1 and ${TASK_SUCCESS_LIMITS.maxTasks} tasks`);
  }

  const ids = new Set<string>();
  value.tasks.forEach((task, index) => {
    const label = `${source}.tasks[${index}]`;
    if (!isRecord(task)) {
      errors.push(`${label} must be an object`);
      return;
    }
    const id = validateTaskRecord(errors, task, label);
    if (id !== undefined) {
      if (ids.has(id)) errors.push(`${source}.tasks contains duplicate id ${id}`);
      ids.add(id);
    }
  });
  return { valid: errors.length === 0, errors };
}

export function parseTaskSuccessDataset(
  value: unknown,
  source = 'task-success dataset',
): TaskSuccessDataset {
  const result = validateTaskSuccessDataset(value, source);
  if (!result.valid) throw new Error(result.errors.join('\n'));
  return value as TaskSuccessDataset;
}

export function toTaskSuccessPublicTask(task: TaskSuccessTask): TaskSuccessPublicTask {
  return {
    schemaVersion: task.schemaVersion,
    id: task.id,
    text: task.task.text,
  };
}

export function loadTaskSuccessDataset(path: string): TaskSuccessDataset {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to read task-success dataset at ${path}: ${detail}`);
  }
  if (!stat.isFile()) throw new Error(`Task-success dataset must be a regular file: ${path}`);
  if (stat.size > TASK_SUCCESS_LIMITS.maxDatasetBytes) {
    throw new Error(`Task-success dataset exceeds ${TASK_SUCCESS_LIMITS.maxDatasetBytes} bytes: ${path}`);
  }

  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to read task-success dataset at ${path}: ${detail}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Malformed task-success dataset JSON at ${path}: ${detail}`);
  }
  return parseTaskSuccessDataset(parsed, path);
}
