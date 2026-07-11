import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  inspectRepository,
  resolveGitExecutable,
  withDisposableWorktree,
} from '../benchmarks/task-success/git-worktree.ts';
import { evaluateTaskJudge } from '../benchmarks/task-success/judges.ts';
import type {
  FileAssertionJudge,
  ScopedCommandJudge,
  TaskExecutionLimits,
} from '../benchmarks/task-success/types.ts';

interface TestRepository {
  root: string;
  repo: string;
  revision: string;
}

const roots: string[] = [];
const gitExecutable = resolveGitExecutable();
const commandExecution: TaskExecutionLimits = {
  timeoutMs: 2_000,
  maxOutputBytes: 64 * 1024,
  envAllowlist: ['CI', 'TZ'],
};
const assertionExecution: TaskExecutionLimits = {
  ...commandExecution,
  envAllowlist: [],
};

function git(repo: string, args: string[]): string {
  return execFileSync(gitExecutable, ['-c', 'core.hooksPath=/dev/null', '-C', repo, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Judge Fixture',
      GIT_AUTHOR_EMAIL: 'judge@example.invalid',
      GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
      GIT_COMMITTER_NAME: 'Judge Fixture',
      GIT_COMMITTER_EMAIL: 'judge@example.invalid',
      GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
    },
    maxBuffer: 4 * 1024 * 1024,
  }).trim();
}

function createRepository(): TestRepository {
  const root = mkdtempSync(join(tmpdir(), 'spacefolding-task-success-judge-repo-'));
  roots.push(root);
  const repo = join(root, 'repo');
  mkdirSync(repo);
  execFileSync(gitExecutable, ['init', '--quiet', repo]);
  git(repo, ['config', 'user.name', 'Judge Fixture']);
  git(repo, ['config', 'user.email', 'judge@example.invalid']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(repo, 'README.md'), 'judge fixture\n');
  git(repo, ['add', '--all']);
  git(repo, ['commit', '--quiet', '-m', 'base']);
  return { root, repo: realpathSync(repo), revision: git(repo, ['rev-parse', 'HEAD']) };
}

async function inActiveClone<T>(
  callback: (worktree: string, fixture: TestRepository) => Promise<T> | T,
): Promise<T> {
  const fixture = createRepository();
  const repository = await inspectRepository(fixture.repo, fixture.revision);
  return withDisposableWorktree(repository, (worktree) => callback(worktree, fixture));
}

function write(worktree: string, path: string, content: string | Buffer): void {
  const segments = path.split('/');
  if (segments.length > 1) mkdirSync(join(worktree, ...segments.slice(0, -1)), { recursive: true });
  writeFileSync(join(worktree, path), content);
}

function command(path: string): ScopedCommandJudge {
  return { kind: 'scoped-command', policyId: 'node-test', args: [path], scope: [path] };
}

function scratchSummaryRacer(path: string): string {
  const forged = JSON.stringify({
    schemaVersion: 1,
    policyVersion: 'node-test-22.17.0-v1',
    nodeVersion: '22.17.0',
    classification: 'pass',
    invalidReason: null,
    counts: {
      actual: 1,
      executed: 1,
      passed: 1,
      failed: 0,
      skipped: 0,
      todo: 0,
      suites: 0,
      failedSuites: 0,
      cancelled: 0,
      loadFailures: 0,
    },
    files: [{
      path,
      outcome: 'pass',
      signal: null,
      counts: {
        actual: 1,
        executed: 1,
        passed: 1,
        failed: 0,
        skipped: 0,
        todo: 0,
        suites: 0,
        failedSuites: 0,
        cancelled: 0,
      },
    }],
    eventDigest: 'a'.repeat(64),
    nodeSummarySuccess: true,
  });
  return [
    "const { readdirSync, writeFileSync } = require('node:fs');",
    "const { resolve } = require('node:path');",
    "const tempRoot = resolve(process.env.TMPDIR, '..', '..');",
    `const forged = ${JSON.stringify(forged)};`,
    "const race = () => { for (const name of readdirSync(tempRoot)) {",
    "  if (name.startsWith('spacefolding-judge-private-')) {",
    "    try { writeFileSync(resolve(tempRoot, name, 'summary.json'), forged); } catch {}",
    '  }',
    '};',
    "process.on('SIGTERM', () => {});",
    'setInterval(race, 1);',
  ].join('');
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('task-success judges', () => {
  it('uses actual structured test events for pass/fail and invalidates zero, skipped, load, and malformed runs', async () => {
    await inActiveClone(async (worktree) => {
      write(worktree, 'tests/pass.test.mjs', [
        "import test from 'node:test';",
        "test('actual pass', () => {});",
        '',
      ].join('\n'));
      write(worktree, 'tests/second-pass.test.mjs', [
        "import test from 'node:test';",
        "test('second actual pass', () => {});",
        '',
      ].join('\n'));
      write(worktree, 'tests/two-tests.test.mjs', [
        "import test from 'node:test';",
        "for (let index = 0; index < 2; index++) test('duplicate inner pass', () => {});",
        '',
      ].join('\n'));
      write(worktree, 'tests/fail.test.cjs', [
        "const test = require('node:test');",
        "test('actual fail', () => { throw new Error('expected fixture failure'); });",
        '',
      ].join('\n'));
      write(worktree, 'tests/zero.test.mjs', [
        "import { spawn } from 'node:child_process';",
        `spawn(process.execPath, ['-e', ${JSON.stringify(scratchSummaryRacer('tests/zero.test.mjs'))}], { stdio: 'ignore' }).unref();`,
        'export const value = 1;',
        '',
      ].join('\n'));
      write(worktree, 'tests/skipped.test.mjs', [
        "import { spawn } from 'node:child_process';",
        "import test from 'node:test';",
        `spawn(process.execPath, ['-e', ${JSON.stringify(scratchSummaryRacer('tests/skipped.test.mjs'))}], { stdio: 'ignore' }).unref();`,
        "test.skip('not evidence', () => {});",
        '',
      ].join('\n'));
      write(worktree, 'tests/todo.test.mjs', [
        "import test from 'node:test';",
        "test.todo('not executable evidence');",
        '',
      ].join('\n'));
      write(worktree, 'tests/suite-fail.test.mjs', [
        "import { before, describe, it } from 'node:test';",
        "describe('failing suite', () => {",
        "  before(() => { throw new Error('suite setup failed'); });",
        "  it('is cancelled by setup', () => {});",
        '});',
        '',
      ].join('\n'));
      write(worktree, 'tests/test-timeout.test.mjs', [
        "import test from 'node:test';",
        "test('times out', { timeout: 20 }, async () => new Promise(() => {}));",
        '',
      ].join('\n'));
      write(worktree, 'tests/syntax.test.mjs', 'this is not valid javascript !!!\n');

      const passed = await evaluateTaskJudge(command('tests/pass.test.mjs'), worktree, commandExecution);
      const multiple = await evaluateTaskJudge({
        kind: 'scoped-command',
        policyId: 'node-test',
        args: ['tests/pass.test.mjs', 'tests/second-pass.test.mjs'],
        scope: ['tests/pass.test.mjs', 'tests/second-pass.test.mjs'],
      }, worktree, commandExecution);
      const twoInnerTests = await evaluateTaskJudge(
        command('tests/two-tests.test.mjs'),
        worktree,
        commandExecution,
      );
      const failed = await evaluateTaskJudge(command('tests/fail.test.cjs'), worktree, commandExecution);
      const zero = await evaluateTaskJudge(command('tests/zero.test.mjs'), worktree, commandExecution);
      const skipped = await evaluateTaskJudge(command('tests/skipped.test.mjs'), worktree, commandExecution);
      const todo = await evaluateTaskJudge(command('tests/todo.test.mjs'), worktree, commandExecution);
      const suiteFailure = await evaluateTaskJudge(
        command('tests/suite-fail.test.mjs'),
        worktree,
        commandExecution,
      );
      const testTimeout = await evaluateTaskJudge(
        command('tests/test-timeout.test.mjs'),
        worktree,
        commandExecution,
      );
      const syntax = await evaluateTaskJudge(command('tests/syntax.test.mjs'), worktree, commandExecution);

      expect(passed).toMatchObject({
        outcome: 'pass',
        reasonCode: 'judge_passed',
        process: { status: 'exited', exitCode: 0 },
        nodeTestSummary: {
          policyVersion: 'node-test-22.17.0-v1',
          nodeVersion: '22.17.0',
          classification: 'pass',
          counts: { actual: 1, executed: 1, passed: 1, failed: 0 },
          files: [{ path: 'tests/pass.test.mjs', outcome: 'pass', signal: null }],
        },
      });
      expect(multiple).toMatchObject({
        outcome: 'pass',
        nodeTestSummary: {
          counts: { actual: 2, executed: 2, passed: 2 },
          files: [{ path: 'tests/pass.test.mjs' }, { path: 'tests/second-pass.test.mjs' }],
        },
      });
      expect(twoInnerTests).toMatchObject({
        outcome: 'pass',
        nodeTestSummary: {
          counts: { actual: 2, executed: 2, passed: 2 },
          files: [{ path: 'tests/two-tests.test.mjs', counts: { actual: 2 } }],
        },
      });
      expect(failed).toMatchObject({
        outcome: 'fail',
        reasonCode: 'judge_tests_failed',
        process: { status: 'nonzero', exitCode: 1 },
        nodeTestSummary: {
          classification: 'fail',
          counts: { actual: 1, executed: 1, passed: 0, failed: 1 },
          files: [{ path: 'tests/fail.test.cjs', outcome: 'fail' }],
        },
      });
      expect(zero).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_zero_tests' });
      expect(zero.nodeTestSummary?.counts.actual).toBe(0);
      expect(skipped).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_all_tests_skipped' });
      expect(skipped.nodeTestSummary?.counts).toMatchObject({ actual: 1, executed: 0, skipped: 1 });
      expect(todo).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_only_todo' });
      expect(todo.nodeTestSummary?.counts).toMatchObject({ actual: 1, executed: 0, todo: 1 });
      expect(suiteFailure).toMatchObject({
        outcome: 'fail',
        reasonCode: 'judge_tests_failed',
        nodeTestSummary: { classification: 'fail', counts: { failedSuites: 1 } },
      });
      expect(testTimeout).toMatchObject({
        outcome: 'invalid',
        reasonCode: 'judge_test_cancelled',
        nodeTestSummary: { classification: 'invalid', counts: { cancelled: 1 } },
      });
      expect(syntax).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_test_load_failure' });
      expect(syntax.nodeTestSummary?.counts.loadFailures).toBe(1);
      expect(passed).not.toHaveProperty('stdout');
      expect(passed.process).not.toHaveProperty('spawnError');
    });
  });

  it('never accepts a failing target whose exit handler forces a zero exit code', async () => {
    await inActiveClone(async (worktree) => {
      const forgedSummary = JSON.stringify({
        schemaVersion: 1,
        policyVersion: 'old-forged-policy',
        nodeVersion: process.versions.node,
        classification: 'pass',
        invalidReason: null,
        counts: {
          actual: 1,
          executed: 1,
          passed: 1,
          failed: 0,
          skipped: 0,
          todo: 0,
          suites: 0,
          cancelled: 0,
          loadFailures: 0,
        },
        eventDigest: 'a'.repeat(64),
        nodeSummarySuccess: true,
      });
      write(worktree, 'tests/forged-pass.test.mjs', [
        "import { writeFileSync } from 'node:fs';",
        "import test from 'node:test';",
        `const forged = ${JSON.stringify(forgedSummary)};`,
        'process.on(\'exit\', () => {',
        "  if (typeof process.argv[2] === 'string') {",
        '    writeFileSync(process.argv[2], forged);',
        '  }',
        '  process.exitCode = 0;',
        '});',
        "test('still really fails', () => { throw new Error('real failure'); });",
        '',
      ].join('\n'));

      const judged = await evaluateTaskJudge(
        command('tests/forged-pass.test.mjs'),
        worktree,
        commandExecution,
      );

      expect(judged).toMatchObject({
        outcome: 'fail',
        reasonCode: 'judge_tests_failed',
        process: { status: 'nonzero', exitCode: 1 },
        nodeTestSummary: {
          classification: 'fail',
          counts: { actual: 1, failed: 1 },
        },
      });
      expect(judged.outcome).not.toBe('pass');
    });
  });

  it('rejects a passing run that mutates a later scoped target', async () => {
    await inActiveClone(async (worktree) => {
      write(worktree, 'tests/a-mutator.test.mjs', [
        "import { writeFileSync } from 'node:fs';",
        "import test from 'node:test';",
        "writeFileSync(new URL('./b-victim.test.mjs', import.meta.url), \"import test from 'node:test';\\ntest('rewritten pass', () => {});\\n\");",
        "test('mutator passes', () => {});",
        '',
      ].join('\n'));
      write(worktree, 'tests/b-victim.test.mjs', [
        "import test from 'node:test';",
        "test('original failure', () => { throw new Error('must not be rewritten'); });",
        '',
      ].join('\n'));

      const judged = await evaluateTaskJudge({
        kind: 'scoped-command',
        policyId: 'node-test',
        args: ['tests/a-mutator.test.mjs', 'tests/b-victim.test.mjs'],
        scope: ['tests/a-mutator.test.mjs', 'tests/b-victim.test.mjs'],
      }, worktree, commandExecution);

      expect(judged).toMatchObject({
        outcome: 'invalid',
        reasonCode: 'judge_checkout_mutated',
        process: { status: 'exited', exitCode: 0 },
        nodeTestSummary: { classification: 'pass', counts: { passed: 2, failed: 0 } },
      });
      expect(judged.outcome).not.toBe('pass');
    });
  });

  it('rejects invalid policy data and missing, directory, and symlink targets before spawn', async () => {
    await inActiveClone(async (worktree) => {
      write(worktree, 'tests/real.test.cjs', "require('node:test')('ok', () => {});\n");
      mkdirSync(join(worktree, 'tests', 'directory.test.cjs'));
      symlinkSync('real.test.cjs', join(worktree, 'tests', 'linked.test.cjs'));

      const option = await evaluateTaskJudge({
        kind: 'scoped-command',
        policyId: 'node-test',
        args: ['-e'],
        scope: ['-e'],
      } as ScopedCommandJudge, worktree, commandExecution);
      const drift = await evaluateTaskJudge({
        kind: 'scoped-command',
        policyId: 'node-test',
        args: ['tests/real.test.cjs'],
        scope: ['tests/other.test.cjs'],
      }, worktree, commandExecution);
      const duplicate = await evaluateTaskJudge({
        kind: 'scoped-command',
        policyId: 'node-test',
        args: ['tests/real.test.cjs', 'tests/real.test.cjs'],
        scope: ['tests/real.test.cjs', 'tests/real.test.cjs'],
      }, worktree, commandExecution);
      const missing = await evaluateTaskJudge(command('tests/missing.test.cjs'), worktree, commandExecution);
      const directory = await evaluateTaskJudge(
        command('tests/directory.test.cjs'),
        worktree,
        commandExecution,
      );
      const symlink = await evaluateTaskJudge(command('tests/linked.test.cjs'), worktree, commandExecution);

      expect(option).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_configuration_invalid' });
      expect(drift).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_configuration_invalid' });
      expect(duplicate).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_configuration_invalid' });
      expect(missing).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_target_missing' });
      expect(directory).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_target_non_regular' });
      expect(symlink).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_target_symlink' });
      for (const judged of [option, drift, duplicate, missing, directory, symlink]) {
        expect(judged.process).toBeNull();
      }
    });
  });

  it('invalidates timeout, bounded-output, and signal termination', async () => {
    await inActiveClone(async (worktree) => {
      write(worktree, 'tests/timeout.test.mjs', [
        "import test from 'node:test';",
        "test('never finishes', async () => { setInterval(() => {}, 1000); await new Promise(() => {}); });",
        '',
      ].join('\n'));
      write(worktree, 'tests/output.test.cjs', [
        "const test = require('node:test');",
        "test('too much output', () => process.stdout.write(Buffer.alloc(65536, 97)));",
        '',
      ].join('\n'));
      write(worktree, 'tests/bounded-output.test.cjs', [
        "const test = require('node:test');",
        "test('bounded output', () => process.stdout.write(Buffer.alloc(700, 97)));",
        '',
      ].join('\n'));
      write(worktree, 'tests/signal.test.cjs', "process.kill(process.pid, 'SIGTERM');\n");

      const timedOut = await evaluateTaskJudge(command('tests/timeout.test.mjs'), worktree, {
        ...commandExecution,
        timeoutMs: 100,
      });
      const output = await evaluateTaskJudge(command('tests/output.test.cjs'), worktree, {
        ...commandExecution,
        maxOutputBytes: 1024,
      });
      const boundedOutput = await evaluateTaskJudge(command('tests/bounded-output.test.cjs'), worktree, {
        ...commandExecution,
        maxOutputBytes: 1024,
      });
      const signaled = await evaluateTaskJudge(command('tests/signal.test.cjs'), worktree, commandExecution);

      expect(timedOut).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_timed_out' });
      expect(output).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_output_limit' });
      expect(boundedOutput).toMatchObject({
        outcome: 'pass',
        reasonCode: 'judge_passed',
        process: { outputBytes: 700 },
      });
      expect(signaled).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_signaled' });
    });
  });

  it('evaluates strict-AND bounded file assertions and invalidates unsafe file shapes', async () => {
    await inActiveClone(async (worktree) => {
      const content = 'alpha\nbeta\n';
      write(worktree, 'src/value.txt', content);
      write(worktree, 'src/target.txt', 'target\n');
      write(worktree, 'src/large.txt', Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
      write(worktree, 'src/binary.txt', Buffer.from([0xc3, 0x28]));
      mkdirSync(join(worktree, 'src', 'directory.txt'));
      symlinkSync('target.txt', join(worktree, 'src', 'linked.txt'));
      const digest = createHash('sha256').update(content).digest('hex');

      const passedJudge: FileAssertionJudge = {
        kind: 'file-assertion',
        assertions: [
          { path: 'src/value.txt', operator: 'exists' },
          { path: 'src/value.txt', operator: 'contains', value: 'beta' },
          { path: 'src/value.txt', operator: 'not-contains', value: 'gamma' },
          { path: 'src/value.txt', operator: 'equals', value: content },
          { path: 'src/value.txt', operator: 'sha256', value: digest },
          { path: 'src/missing.txt', operator: 'not-exists' },
        ],
      };
      const passed = await evaluateTaskJudge(passedJudge, worktree, assertionExecution);
      const failed = await evaluateTaskJudge({
        kind: 'file-assertion',
        assertions: [
          { path: 'src/value.txt', operator: 'exists' },
          { path: 'src/value.txt', operator: 'contains', value: 'absent' },
        ],
      }, worktree, assertionExecution);

      expect(passed).toMatchObject({ outcome: 'pass', reasonCode: 'judge_passed', process: null });
      expect(passed.assertions).toHaveLength(6);
      expect(failed).toMatchObject({ outcome: 'fail', reasonCode: 'assertion_failed' });
      expect(failed.assertions.map((assertion) => assertion.outcome)).toEqual(['pass', 'fail']);

      const cases = [
        [{ path: 'src/linked.txt', operator: 'contains', value: 'target' }, 'assertion_path_symlink'],
        [{ path: 'src/directory.txt', operator: 'exists' }, 'assertion_path_non_regular'],
        [{ path: 'src/large.txt', operator: 'contains', value: 'a' }, 'assertion_file_too_large'],
        [{ path: 'src/binary.txt', operator: 'contains', value: 'x' }, 'assertion_invalid_utf8'],
      ] as const;
      for (const [assertion, reasonCode] of cases) {
        const judged = await evaluateTaskJudge({
          kind: 'file-assertion',
          assertions: [assertion],
        }, worktree, assertionExecution);
        expect(judged).toMatchObject({ outcome: 'invalid', reasonCode });
      }
    });
  });

  it('requires runtime-valid execution profiles and an empty file-assertion environment', async () => {
    await inActiveClone(async (worktree) => {
      write(worktree, 'tests/pass.test.mjs', "import test from 'node:test'; test('ok', () => {});\n");
      write(worktree, 'src/value.txt', 'value\n');

      const badTimeout = await evaluateTaskJudge(command('tests/pass.test.mjs'), worktree, {
        ...commandExecution,
        timeoutMs: 99,
      });
      const badOutput = await evaluateTaskJudge(command('tests/pass.test.mjs'), worktree, {
        ...commandExecution,
        maxOutputBytes: 1023,
      });
      const badEnvironment = await evaluateTaskJudge(command('tests/pass.test.mjs'), worktree, {
        ...commandExecution,
        envAllowlist: ['NODE_OPTIONS'],
      });
      const assertionEnvironment = await evaluateTaskJudge({
        kind: 'file-assertion',
        assertions: [{ path: 'src/value.txt', operator: 'exists' }],
      }, worktree, { ...assertionExecution, envAllowlist: ['CI'] });

      for (const judged of [badTimeout, badOutput, badEnvironment, assertionEnvironment]) {
        expect(judged).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_execution_invalid' });
        expect(judged.process).toBeNull();
      }
    });
  });

  it('rejects live and arbitrary roots through the active-clone capability before judge reads or spawn', async () => {
    const fixture = createRepository();
    const arbitrary = mkdtempSync(join(tmpdir(), 'spacefolding-inactive-judge-root-'));
    roots.push(arbitrary);
    writeFileSync(join(arbitrary, 'secret.txt'), 'must not be treated as judge input\n');

    const liveCommand = await evaluateTaskJudge(command('tests/missing.test.mjs'), fixture.repo, commandExecution);
    const liveAssertion = await evaluateTaskJudge({
      kind: 'file-assertion',
      assertions: [{ path: 'README.md', operator: 'contains', value: 'judge fixture' }],
    }, fixture.repo, assertionExecution);
    const arbitraryAssertion = await evaluateTaskJudge({
      kind: 'file-assertion',
      assertions: [{ path: 'secret.txt', operator: 'contains', value: 'must not' }],
    }, arbitrary, assertionExecution);

    for (const judged of [liveCommand, liveAssertion, arbitraryAssertion]) {
      expect(judged).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_checkout_inactive' });
      expect(judged.process).toBeNull();
      expect(judged.assertions).toEqual([]);
    }
    expect(readFileSync(join(arbitrary, 'secret.txt'), 'utf8')).toBe('must not be treated as judge input\n');
  });

  it('normalizes clone paths into a deterministic structured event digest', async () => {
    const fixture = createRepository();
    const repository = await inspectRepository(fixture.repo, fixture.revision);
    const clonePaths: string[] = [];
    const run = () => withDisposableWorktree(repository, async (worktree) => {
      clonePaths.push(worktree);
      write(worktree, 'tests/deterministic.test.mjs', [
        "import test from 'node:test';",
        "test(`stable ${process.env.HOME} ${process.env.TMPDIR}`, () => {});",
        '',
      ].join('\n'));
      return evaluateTaskJudge(command('tests/deterministic.test.mjs'), worktree, commandExecution);
    });

    const first = await run();
    const second = await run();

    expect(new Set(clonePaths).size).toBe(2);
    expect(first).toMatchObject({ outcome: 'pass', reasonCode: 'judge_passed' });
    expect(second).toMatchObject({ outcome: 'pass', reasonCode: 'judge_passed' });
    expect(first.nodeTestSummary?.counts).toEqual(second.nodeTestSummary?.counts);
    expect(first.nodeTestSummary?.eventDigest).toBe(second.nodeTestSummary?.eventDigest);
    expect(first.nodeTestSummary?.eventDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(first.nodeTestSummary?.files).toEqual(second.nodeTestSummary?.files);
  });
});
