import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  captureLiveFingerprint,
  inspectRepository,
  resolveGitExecutable,
} from '../benchmarks/task-success/git-worktree.ts';
import {
  QUALIFICATION_EXIT_CODES,
  TASK_SUCCESS_CONTROL_ORDER,
  qualificationExitCode,
  qualifyTaskSuccessDataset,
} from '../benchmarks/task-success/qualification-runner.ts';
import type {
  ScopedCommandJudge,
  TaskPatch,
  TaskSuccessDataset,
} from '../benchmarks/task-success/types.ts';

interface TestRepository {
  root: string;
  repo: string;
  revision: string;
  baseExpression: string;
}

interface FixtureOptions {
  baseExpression?: string;
  testSource?: string;
}

const roots: string[] = [];
const gitExecutable = resolveGitExecutable();
// A full matrix creates five isolated checkouts and runs five child judges.
// Give the outer test room for setup and cleanup on a busy host. Each
// judge still enforces the fixture's own 10-second execution limit.
const fullMatrixTimeoutMs = 15_000;

function git(repo: string, args: string[]): string {
  return execFileSync(gitExecutable, ['-c', 'core.hooksPath=/dev/null', '-C', repo, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Qualification Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
      GIT_COMMITTER_NAME: 'Qualification Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
    },
    maxBuffer: 4 * 1024 * 1024,
  }).trim();
}

function standardTestSource(): string {
  return [
    "import assert from 'node:assert/strict';",
    "import test from 'node:test';",
    "import { add } from '../src/arithmetic.mjs';",
    "test('adds two numbers', () => assert.equal(add(2, 3), 5));",
    '',
  ].join('\n');
}

function createRepository(options: FixtureOptions = {}): TestRepository {
  const root = mkdtempSync(join(tmpdir(), 'spacefolding-qualification-test-'));
  roots.push(root);
  const repo = join(root, 'repo');
  const baseExpression = options.baseExpression ?? 'a - b';
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'tests'));
  execFileSync(gitExecutable, ['init', '--quiet', repo]);
  git(repo, ['config', 'user.name', 'Qualification Fixture']);
  git(repo, ['config', 'user.email', 'fixture@example.invalid']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(repo, '.gitignore'), 'ignored.log\n');
  writeFileSync(
    join(repo, 'src', 'arithmetic.mjs'),
    `export const add = (a, b) => ${baseExpression};\n`,
  );
  writeFileSync(
    join(repo, 'tests', 'arithmetic.test.mjs'),
    options.testSource ?? standardTestSource(),
  );
  writeFileSync(join(repo, 'tests', 'empty.test.mjs'), 'export const fixture = true;\n');
  git(repo, ['add', '--all']);
  git(repo, ['commit', '--quiet', '-m', 'base']);
  return {
    root,
    repo: realpathSync(repo),
    revision: git(repo, ['rev-parse', 'HEAD']),
    baseExpression,
  };
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function patch(oldExpression: string, newExpression: string): TaskPatch {
  const path = 'src/arithmetic.mjs';
  const content = [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    '@@ -1 +1 @@',
    `-export const add = (a, b) => ${oldExpression};`,
    `+export const add = (a, b) => ${newExpression};`,
    '',
  ].join('\n');
  return {
    format: 'git-unified-diff',
    content,
    sha256: sha256(content),
    touchedFiles: [path],
    hunks: [{ path, oldStart: 1, oldLines: 1, newStart: 1, newLines: 1 }],
  };
}

function dataset(
  fixture: TestRepository,
  options: {
    id?: string;
    goldExpression?: string;
    wrongExpression?: string;
    goldOldExpression?: string;
    judge?: ScopedCommandJudge;
  } = {},
): TaskSuccessDataset {
  return {
    schemaVersion: 1,
    tasks: [{
      schemaVersion: 1,
      id: options.id ?? 'synthetic-addition',
      repository: { path: fixture.repo, baseRevision: fixture.revision },
      task: {
        text: 'Correct the helper so combining two numbers returns their sum.',
        contamination: {
          mentionsTouchedFiles: false,
          includesGoldPatch: false,
          includesJudgeEvidence: false,
        },
      },
      goldPatch: patch(
        options.goldOldExpression ?? fixture.baseExpression,
        options.goldExpression ?? 'a + b',
      ),
      wrongPatch: patch(fixture.baseExpression, options.wrongExpression ?? 'a * b'),
      judge: options.judge ?? {
        kind: 'scoped-command',
        policyId: 'node-test',
        args: ['tests/arithmetic.test.mjs'],
        scope: ['tests/arithmetic.test.mjs'],
      },
      hiddenEvidence: { goldPatch: true, wrongPatch: true, judge: true, touchedHunks: true },
      execution: { timeoutMs: 10_000, maxOutputBytes: 64 * 1024, envAllowlist: ['CI', 'TZ'] },
      reproducibility: { source: 'synthetic', sourceRevision: null, generator: 'qualification-fixture' },
    }],
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('task-success five-control qualification', () => {
  it('accepts the complete matrix in fresh clones and preserves an already-dirty source', async () => {
    const fixture = createRepository();
    writeFileSync(join(fixture.repo, 'src', 'arithmetic.mjs'), 'user dirty source bytes\n');
    writeFileSync(join(fixture.repo, 'operator-notes.txt'), 'untracked operator bytes\n');
    const inspected = await inspectRepository(fixture.repo, fixture.revision);
    const sourceBefore = await captureLiveFingerprint(inspected);

    const report = await qualifyTaskSuccessDataset(dataset(fixture));

    expect(report).toMatchObject({
      schemaVersion: 1,
      contractVersion: 'task-success-qualification-v1',
      classification: 'accepted',
      reasonCode: 'all_controls_matched',
      exitCode: 0,
      declaredTasks: 1,
      completedTasks: 1,
      stoppedEarly: false,
      runtime: {
        nodeVersion: process.versions.node,
        gitVersion: expect.stringMatching(/^git version /),
        platform: process.platform,
        architecture: process.arch,
        trustedRepositoryOnly: true,
        hostileCodeSandbox: false,
      },
    });
    const task = report.tasks[0];
    expect(task.controls.map((control) => control.name)).toEqual(TASK_SUCCESS_CONTROL_ORDER);
    expect(task.controls.map((control) => control.actual)).toEqual(['fail', 'pass', 'fail', 'fail', 'pass']);
    expect(task.controls.every((control) => control.classification === 'accepted')).toBe(true);
    expect(task.controls.every((control) => control.checkoutUnchanged === true)).toBe(true);
    expect(task.controls.map((control) => control.changedPathsBeforeJudge)).toEqual([
      [], ['src/arithmetic.mjs'], [], ['src/arithmetic.mjs'], ['src/arithmetic.mjs'],
    ]);
    expect(task.repeatedGold).toMatchObject({ checked: true, matched: true, checkoutSemanticMatched: true });
    expect(task.repeatedGold.goldSignature).toMatch(/^[0-9a-f]{64}$/);
    expect(task.sourceUnchanged).toBe(true);
    expect(task.sourceBefore).not.toHaveProperty('indexPath');
    expect(JSON.stringify(report)).not.toContain(fixture.repo);
    expect(qualificationExitCode(report)).toBe(QUALIFICATION_EXIT_CODES.accepted);

    expect(readFileSync(join(fixture.repo, 'src', 'arithmetic.mjs'), 'utf8')).toBe('user dirty source bytes\n');
    expect(readFileSync(join(fixture.repo, 'operator-notes.txt'), 'utf8')).toBe('untracked operator bytes\n');
    expect((await captureLiveFingerprint(inspected)).digest).toBe(sourceBefore.digest);
  }, fullMatrixTimeoutMs);

  it('rejects valid executions when pre-patch, gold, or wrong controls mismatch', async () => {
    const prePass = createRepository({ baseExpression: 'a + b' });
    const preReport = await qualifyTaskSuccessDataset(dataset(prePass, {
      goldExpression: 'Number(a) + Number(b)',
    }));
    expect(preReport).toMatchObject({ classification: 'rejected', exitCode: 1 });
    expect(preReport.tasks[0].controls.find((control) => control.name === 'prePatch')).toMatchObject({
      actual: 'pass',
      matchedExpectation: false,
      reasonCode: 'control_outcome_mismatch',
    });

    const goldFail = createRepository();
    const goldReport = await qualifyTaskSuccessDataset(dataset(goldFail, { goldExpression: 'a / b' }));
    expect(goldReport).toMatchObject({ classification: 'rejected', exitCode: 1 });
    expect(goldReport.tasks[0].controls.find((control) => control.name === 'gold')).toMatchObject({
      actual: 'fail',
      matchedExpectation: false,
    });

    const wrongPass = createRepository();
    const wrongReport = await qualifyTaskSuccessDataset(dataset(wrongPass, { wrongExpression: 'a + b + 0' }));
    expect(wrongReport).toMatchObject({ classification: 'rejected', exitCode: 1 });
    expect(wrongReport.tasks[0].controls.find((control) => control.name === 'wrong')).toMatchObject({
      actual: 'pass',
      matchedExpectation: false,
    });
  }, 30_000);

  it('classifies a schema-valid but non-applicable control patch as input-invalid', async () => {
    const fixture = createRepository();
    const report = await qualifyTaskSuccessDataset(dataset(fixture, {
      goldOldExpression: 'a + b',
      goldExpression: 'Number(a) + Number(b)',
    }));

    expect(report).toMatchObject({ classification: 'input-invalid', exitCode: 2 });
    expect(report.tasks[0].controls.find((control) => control.name === 'gold')).toMatchObject({
      classification: 'input-invalid',
      reasonCode: 'patch_apply_failed',
      judge: null,
    });
    expect(report.tasks[0].sourceUnchanged).toBe(true);
  });

  it('keeps a runtime-invalid judge indeterminate rather than scoring it as failure', async () => {
    const fixture = createRepository();
    const report = await qualifyTaskSuccessDataset(dataset(fixture, {
      judge: {
        kind: 'scoped-command',
        policyId: 'node-test',
        args: ['tests/empty.test.mjs'],
        scope: ['tests/empty.test.mjs'],
      },
    }));

    expect(report).toMatchObject({ classification: 'indeterminate', exitCode: 3 });
    expect(report.tasks[0].controls[0]).toMatchObject({
      classification: 'indeterminate',
      reasonCode: 'judge_invalid',
      actual: 'invalid',
      checkoutUnchanged: true,
    });
  });

  it('stops the dataset on ignored-file mutation and preserves the source checkout', async () => {
    const mutatingTest = [
      "import assert from 'node:assert/strict';",
      "import { writeFileSync } from 'node:fs';",
      "import test from 'node:test';",
      "import { add } from '../src/arithmetic.mjs';",
      "writeFileSync(new URL('../ignored.log', import.meta.url), 'judge mutation\\n');",
      "test('adds two numbers', () => assert.equal(add(2, 3), 5));",
      '',
    ].join('\n');
    const fixture = createRepository({ testSource: mutatingTest });
    const twoTasks = dataset(fixture);
    twoTasks.tasks.push({ ...structuredClone(twoTasks.tasks[0]), id: 'must-not-run-after-safety' });

    const report = await qualifyTaskSuccessDataset(twoTasks);

    expect(report).toMatchObject({
      classification: 'safety-violation',
      exitCode: 4,
      declaredTasks: 2,
      completedTasks: 1,
      stoppedEarly: true,
    });
    expect(report.tasks[0]).toMatchObject({ classification: 'safety-violation', sourceUnchanged: true });
    expect(report.tasks[0].controls).toHaveLength(1);
    expect(report.tasks[0].controls[0]).toMatchObject({
      name: 'prePatch',
      classification: 'safety-violation',
      reasonCode: 'checkout_mutated',
    });
    expect(existsSync(join(fixture.repo, 'ignored.log'))).toBe(false);
  });

  it('rejects semantic nondeterminism even when both gold executions pass', async () => {
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'spacefolding-repeat-marker-'));
    roots.push(fixtureRoot);
    const marker = join(fixtureRoot, 'gold-seen');
    const nondeterministicTest = [
      "import assert from 'node:assert/strict';",
      "import { existsSync, writeFileSync } from 'node:fs';",
      "import test from 'node:test';",
      "import { add } from '../src/arithmetic.mjs';",
      `const marker = ${JSON.stringify(marker)};`,
      'const value = add(2, 3);',
      'if (value === 5) {',
      '  const seen = existsSync(marker);',
      "  writeFileSync(marker, 'seen\\n');",
      "  test(seen ? 'repeated gold evidence' : 'first gold evidence', () => assert.equal(value, 5));",
      '} else {',
      "  test('bug remains', () => assert.equal(value, 5));",
      '}',
      '',
    ].join('\n');
    const fixture = createRepository({ testSource: nondeterministicTest });

    const report = await qualifyTaskSuccessDataset(dataset(fixture));

    expect(report).toMatchObject({ classification: 'rejected', exitCode: 1 });
    expect(report.tasks[0]).toMatchObject({
      classification: 'rejected',
      reasonCode: 'repeated_gold_mismatch',
      repeatedGold: { checked: true, matched: false, checkoutSemanticMatched: true },
    });
    const gold = report.tasks[0].controls.find((control) => control.name === 'gold');
    const repeated = report.tasks[0].controls.find((control) => control.name === 'repeatedGold');
    expect(gold).toMatchObject({ actual: 'pass', matchedExpectation: true });
    expect(repeated).toMatchObject({ actual: 'pass', matchedExpectation: true });
    expect(report.tasks[0].repeatedGold.goldSignature).not.toBe(
      report.tasks[0].repeatedGold.repeatedGoldSignature,
    );
  }, fullMatrixTimeoutMs);
});
