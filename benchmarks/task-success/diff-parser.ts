import { isSafeRepoRelativePath } from './paths.js';
import type { TaskPatchHunk } from './types.js';

export interface TaskSuccessDiffParseResult {
  files: string[];
  hunks: TaskPatchHunk[];
}

export interface TaskSuccessDiffValidationResult {
  valid: boolean;
  errors: string[];
  parsed: TaskSuccessDiffParseResult | null;
}

export function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return leftSet.size === left.length
    && rightSet.size === right.length
    && leftSet.size === rightSet.size
    && [...leftSet].every((value) => rightSet.has(value));
}

export function sameTaskPatchHunk(left: TaskPatchHunk, right: TaskPatchHunk): boolean {
  return left.path === right.path
    && left.oldStart === right.oldStart
    && left.oldLines === right.oldLines
    && left.newStart === right.newStart
    && left.newLines === right.newLines;
}

export function validateTaskSuccessDiffContent(
  content: string,
  label: string,
): TaskSuccessDiffValidationResult {
  const errors: string[] = [];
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
  return {
    valid: errors.length === 0,
    errors,
    parsed: errors.length === 0 ? { files, hunks } : null,
  };
}

export function parseTaskSuccessDiffContent(
  content: string,
  label: string,
): TaskSuccessDiffParseResult {
  const result = validateTaskSuccessDiffContent(content, label);
  if (!result.valid || result.parsed === null) throw new Error(result.errors.join('\n'));
  return result.parsed;
}
