import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  loadTaskSuccessDataset,
  parseTaskSuccessDataset,
  toTaskSuccessPublicTask,
  validateTaskSuccessDataset,
} from '../benchmarks/task-success/schema.ts';
import {
  TASK_SUCCESS_CONTROL_EXPECTATIONS,
  type TaskPatch,
  type TaskSuccessDataset,
} from '../benchmarks/task-success/types.ts';

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function patch(replacement: string): TaskPatch {
  const content = [
    'diff --git a/src/arithmetic.mjs b/src/arithmetic.mjs',
    'index 1111111..2222222 100644',
    '--- a/src/arithmetic.mjs',
    '+++ b/src/arithmetic.mjs',
    '@@ -1,1 +1,1 @@',
    '-export const add = (a, b) => a - b;',
    `+export const add = (a, b) => ${replacement};`,
    '',
  ].join('\n');
  return {
    format: 'git-unified-diff',
    content,
    sha256: digest(content),
    touchedFiles: ['src/arithmetic.mjs'],
    hunks: [{
      path: 'src/arithmetic.mjs',
      oldStart: 1,
      oldLines: 1,
      newStart: 1,
      newLines: 1,
    }],
  };
}

function validDataset(): TaskSuccessDataset {
  return {
    schemaVersion: 1,
    tasks: [{
      schemaVersion: 1,
      id: 'synthetic-addition',
      repository: {
        path: resolve(tmpdir(), 'spacefolding-task-success-fixture'),
        baseRevision: 'a'.repeat(40),
      },
      task: {
        text: 'Correct the helper so combining two numbers returns their sum.',
        contamination: {
          mentionsTouchedFiles: false,
          includesGoldPatch: false,
          includesJudgeEvidence: false,
        },
      },
      goldPatch: patch('a + b'),
      wrongPatch: patch('Math.abs(a - b)'),
      judge: {
        kind: 'scoped-command',
        policyId: 'node-test',
        args: ['tests/arithmetic.test.mjs'],
        scope: ['tests/arithmetic.test.mjs'],
      },
      hiddenEvidence: {
        goldPatch: true,
        wrongPatch: true,
        judge: true,
        touchedHunks: true,
      },
      execution: {
        timeoutMs: 10_000,
        maxOutputBytes: 64 * 1024,
        envAllowlist: ['CI', 'TZ'],
      },
      reproducibility: {
        source: 'synthetic',
        sourceRevision: null,
        generator: 'synthetic-fixture',
      },
    }],
  };
}

function errorsFor(value: unknown): string[] {
  const result = validateTaskSuccessDataset(value, 'fixture');
  expect(result.valid).toBe(false);
  return result.errors;
}

describe('task-success schema', () => {
  it('accepts the complete scoped-command contract', () => {
    const dataset = validDataset();
    expect(validateTaskSuccessDataset(dataset, 'fixture')).toEqual({ valid: true, errors: [] });
    expect(parseTaskSuccessDataset(dataset, 'fixture')).toBe(dataset);
    expect(TASK_SUCCESS_CONTROL_EXPECTATIONS).toEqual({
      prePatch: 'fail',
      gold: 'pass',
      noOp: 'fail',
      wrong: 'fail',
      repeatedGold: 'pass',
    });
    expect(toTaskSuccessPublicTask(dataset.tasks[0])).toEqual({
      schemaVersion: 1,
      id: 'synthetic-addition',
      text: 'Correct the helper so combining two numbers returns their sum.',
    });
    expect(JSON.stringify(toTaskSuccessPublicTask(dataset.tasks[0]))).not.toMatch(/patch|judge|hunk/i);
  });

  it('accepts bounded deterministic file assertions', () => {
    const dataset = validDataset();
    dataset.tasks[0].judge = {
      kind: 'file-assertion',
      assertions: [
        { path: 'src/arithmetic.mjs', operator: 'contains', value: 'a + b' },
        { path: 'build/unexpected.txt', operator: 'not-exists' },
        { path: 'src/arithmetic.mjs', operator: 'sha256', value: 'b'.repeat(64) },
      ],
    };
    dataset.tasks[0].execution.envAllowlist = [];

    expect(validateTaskSuccessDataset(dataset, 'fixture')).toEqual({ valid: true, errors: [] });
  });

  it('fails closed on unknown fields at every schema level', () => {
    const dataset = validDataset() as unknown as Record<string, unknown>;
    dataset.expected = { gold: 'pass' };
    const task = (dataset.tasks as Array<Record<string, unknown>>)[0];
    task.command = 'node --test tests/arithmetic.test.mjs';
    (task.repository as Record<string, unknown>).branch = 'main';
    (task.execution as Record<string, unknown>).inheritEnvironment = true;

    const errors = errorsFor(dataset);
    expect(errors).toEqual(expect.arrayContaining([
      'fixture: unknown field expected',
      'fixture.tasks[0]: unknown field command',
      'fixture.tasks[0].repository: unknown field branch',
      'fixture.tasks[0].execution: unknown field inheritEnvironment',
    ]));
  });

  it('requires full lowercase Git object IDs and source-specific provenance', () => {
    const dataset = validDataset();
    dataset.tasks[0].repository.baseRevision = 'main';
    dataset.tasks[0].reproducibility = {
      source: 'commit-derived',
      sourceRevision: 'abc123',
      generator: 'commit-candidate',
    };

    const errors = errorsFor(dataset);
    expect(errors.some((error) => error.includes('baseRevision must be a full lowercase Git object ID'))).toBe(true);
    expect(errors.some((error) => error.includes('sourceRevision must be a full lowercase Git object ID'))).toBe(true);
  });

  it('requires an absolute normalized repository path', () => {
    const dataset = validDataset();
    dataset.tasks[0].repository.path = '../source-repo';

    expect(errorsFor(dataset).some((error) => error.includes('absolute, lexically normalized path'))).toBe(true);
  });

  it('rejects traversal, backslashes, and task-defined command arguments', () => {
    const dataset = validDataset();
    dataset.tasks[0].goldPatch.touchedFiles = ['../live-checkout'];
    dataset.tasks[0].judge = {
      kind: 'scoped-command',
      policyId: 'node-test',
      args: ['node', '--test', 'tests/arithmetic.test.mjs'],
      scope: ['tests\\arithmetic.test.mjs'],
    };

    const errors = errorsFor(dataset);
    expect(errors.some((error) => error.includes('safe POSIX repository-relative path'))).toBe(true);
    expect(errors.some((error) => error.includes('args must exactly equal scope'))).toBe(true);
  });

  it('rejects paths into Git administration metadata', () => {
    const dataset = validDataset();
    dataset.tasks[0].wrongPatch.touchedFiles = ['.git/config'];

    expect(
      errorsFor(dataset).some((error) => error.includes('safe POSIX repository-relative path')),
    ).toBe(true);
  });

  it('binds patches to their digest, paths, and hunk headers', () => {
    const digestMismatch = validDataset();
    digestMismatch.tasks[0].goldPatch.sha256 = '0'.repeat(64);
    expect(errorsFor(digestMismatch).some((error) => error.includes('sha256 does not match content'))).toBe(true);

    const pathMismatch = validDataset();
    pathMismatch.tasks[0].goldPatch.touchedFiles = ['src/other.mjs'];
    expect(errorsFor(pathMismatch).some((error) => error.includes('must exactly match the patch diff paths'))).toBe(true);

    const hunkMismatch = validDataset();
    hunkMismatch.tasks[0].goldPatch.hunks[0].newLines = 2;
    expect(errorsFor(hunkMismatch).some((error) => error.includes('must exactly match the patch hunk headers'))).toBe(true);
  });

  it('requires an explicit wrong patch that differs from gold', () => {
    const dataset = validDataset();
    dataset.tasks[0].wrongPatch = structuredClone(dataset.tasks[0].goldPatch);

    expect(errorsFor(dataset)).toContain('fixture.tasks[0].wrongPatch must differ from goldPatch');
  });

  it('rejects binary, rename, symlink, and submodule patch forms', () => {
    for (const unsafeLine of [
      'GIT binary patch',
      'rename from src/arithmetic.mjs',
      'new file mode 120000',
      'new file mode 160000',
    ]) {
      const dataset = validDataset();
      dataset.tasks[0].goldPatch.content += `${unsafeLine}\n`;
      dataset.tasks[0].goldPatch.sha256 = digest(dataset.tasks[0].goldPatch.content);
      expect(errorsFor(dataset).some((error) => /binary|rename|symlinks|submodules/.test(error))).toBe(true);
    }
  });

  it('keeps command policy selection runner-owned and scoped to untouched tests', () => {
    const dataset = validDataset();
    dataset.tasks[0].judge = {
      kind: 'scoped-command',
      policyId: 'node-test',
      args: ['src/arithmetic.mjs'],
      scope: ['src/arithmetic.mjs'],
    };

    const errors = errorsFor(dataset);
    expect(errors.some((error) => error.includes('must identify a scoped test'))).toBe(true);
    expect(errors.some((error) => error.includes('must not be modified by a control patch'))).toBe(true);
  });

  it('rejects vacuous or malformed file assertions', () => {
    const dataset = validDataset();
    dataset.tasks[0].judge = {
      kind: 'file-assertion',
      assertions: [
        { path: 'src/arithmetic.mjs', operator: 'contains', value: '' },
        { path: 'src/arithmetic.mjs', operator: 'sha256', value: 'not-a-digest' },
      ],
    };
    dataset.tasks[0].execution.envAllowlist = [];

    const errors = errorsFor(dataset);
    expect(errors.some((error) => error.includes('must be non-empty for contains'))).toBe(true);
    expect(errors.some((error) => error.includes('lowercase SHA-256 digest'))).toBe(true);
  });

  it('requires hidden-evidence declarations and rejects contaminated task text', () => {
    const dataset = validDataset();
    dataset.tasks[0].hiddenEvidence.goldPatch = false as true;
    dataset.tasks[0].task.contamination.includesJudgeEvidence = true;
    dataset.tasks[0].task.text = 'Fix arithmetic.mjs and verify arithmetic.test.mjs.';

    const errors = errorsFor(dataset);
    expect(errors).toContain('fixture.tasks[0].hiddenEvidence.goldPatch must be true');
    expect(errors).toContain('fixture.tasks[0].task.contamination.includesJudgeEvidence must be false');
    expect(errors.some((error) => error.includes('task.text exposes hidden file evidence'))).toBe(true);
  });

  it('bounds timeout, output, and environment inheritance', () => {
    const dataset = validDataset();
    dataset.tasks[0].execution.timeoutMs = 0;
    dataset.tasks[0].execution.maxOutputBytes = Number.MAX_SAFE_INTEGER;
    dataset.tasks[0].execution.envAllowlist = ['NODE_OPTIONS'];

    const errors = errorsFor(dataset);
    expect(errors.some((error) => error.includes('timeoutMs must be an integer'))).toBe(true);
    expect(errors.some((error) => error.includes('maxOutputBytes must be an integer'))).toBe(true);
    expect(errors.some((error) => error.includes('key is not allowed by node-test: NODE_OPTIONS'))).toBe(true);

    const assertionDataset = validDataset();
    assertionDataset.tasks[0].judge = {
      kind: 'file-assertion',
      assertions: [{ path: 'src/arithmetic.mjs', operator: 'contains', value: 'a + b' }],
    };
    expect(
      errorsFor(assertionDataset).some((error) => error.includes('must be empty for a file-assertion judge')),
    ).toBe(true);
  });

  it('rejects duplicate task IDs, patch paths, and assertions', () => {
    const dataset = validDataset();
    dataset.tasks.push(structuredClone(dataset.tasks[0]));
    dataset.tasks[0].goldPatch.touchedFiles.push('src/arithmetic.mjs');
    dataset.tasks[0].judge = {
      kind: 'file-assertion',
      assertions: [
        { path: 'src/arithmetic.mjs', operator: 'contains', value: 'a + b' },
        { path: 'src/arithmetic.mjs', operator: 'contains', value: 'a + b' },
      ],
    };
    dataset.tasks[0].execution.envAllowlist = [];

    const errors = errorsFor(dataset);
    expect(errors).toContain('fixture.tasks contains duplicate id synthetic-addition');
    expect(errors).toContain('fixture.tasks[0].goldPatch.touchedFiles must not contain duplicates');
    expect(errors).toContain('fixture.tasks[0].judge.assertions must not contain duplicates');
  });

  it('loads regular JSON files and reports malformed input with its path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spacefolding-task-success-schema-'));
    try {
      const validPath = join(dir, 'valid.json');
      writeFileSync(validPath, JSON.stringify(validDataset()));
      expect(loadTaskSuccessDataset(validPath).tasks[0].id).toBe('synthetic-addition');

      const malformedPath = join(dir, 'malformed.json');
      writeFileSync(malformedPath, '{ malformed');
      expect(() => loadTaskSuccessDataset(malformedPath)).toThrow(
        `Malformed task-success dataset JSON at ${malformedPath}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
