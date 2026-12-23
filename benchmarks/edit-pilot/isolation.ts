import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { JudgeResult } from '../task-success/judges.js';
import type { TaskQualificationResult } from '../task-success/qualification-runner.js';
import type { TaskSuccessTask } from '../task-success/types.js';
import { parseVitestSummary } from '../task-success/vitest-policy.js';
import type { Trial } from './judge.js';

// Includes the dependency lockfile. Requalify all 105 controls before changing it.
export const EDIT_PILOT_RUNTIME = 'dece2dbb559126858958da3eff7db7c4ab5945df5a154ae25aa169bc77fe9cd6';

export function isolationArgs(image: string, name: string) {
  assert.match(image, /^sha256:[0-9a-f]{64}$/);
  return ['run', '--name', name, '--rm', '-i', '--pull=never', '--network=none',
    '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=192m,mode=1777',
    '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=96',
    '--cpus=2', '--memory=1g', '--memory-swap=1g', '--user=1000:1000', '--init',
    '--ulimit', 'nofile=512:512', '--log-driver=none', image];
}

// Fail closed. No host execution path, inherited Docker context, mounts or shell.
// The local operator builds the reviewed image and pins it by ID for all runs.
function container(image: string, trial: Trial): unknown {
  const input = JSON.stringify(trial);
  assert.ok(Buffer.byteLength(input) <= 4 * 1024 * 1024);
  const name = 'spacefolding-trial-' + randomUUID();
  const args = isolationArgs(image, name);
  const home = mkdtempSync('/tmp/spacefolding-docker-');
  const run = (argv: string[], timeout: number, stdin?: string) =>
    spawnSync('docker', ['--host', 'unix:///var/run/docker.sock', '--config', join(home, 'config'), ...argv], {
      input: stdin, encoding: 'utf8', timeout, maxBuffer: 128 * 1024, killSignal: 'SIGKILL',
      env: { PATH: process.env.PATH, HOME: home },
    });
  try {
    const result = run(args, 45_000, input);
    if (result.status !== 0 || result.error) {
      run(['rm', '-f', name], 10_000);
      throw new Error((result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? 'container_timeout' : 'container_error');
    }
    return JSON.parse(result.stdout);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export function validateResult(value: unknown, trial: Trial) {
  const { outcome, reasonCode, vitestSummary } = value as JudgeResult;
  const summary = parseVitestSummary(vitestSummary, trial.judge.tests.map(test => test.path));
  if (outcome === 'invalid') {
    assert.match(reasonCode, /^judge_[a-z_]{1,64}$/);
    return { outcome, reasonCode, summary };
  }
  assert.ok(summary && (outcome === 'pass' || outcome === 'fail'));
  assert.equal(summary.classification, outcome);
  assert.equal(reasonCode, outcome === 'pass' ? 'judge_passed' : 'judge_tests_failed');
  return { outcome, reasonCode, summary };
}

export function trialRunner(image: string, task: TaskSuccessTask, files: Map<string, string>) {
  const { judge, execution } = task;
  assert.equal(judge.kind, 'vitest');
  return (change: Trial['change']) => {
    const trial: Trial = { files: [...files], judge, execution, change };
    const started = performance.now();
    const result = validateResult(container(image, trial), trial);
    return { ...result, wallMs: Math.round(performance.now() - started) };
  };
}

export function qualify(task: TaskSuccessTask, prior: TaskQualificationResult, run: ReturnType<typeof trialRunner>) {
  assert.equal(prior.taskId, task.id);
  assert.equal(prior.baseRevision, task.repository.baseRevision);
  assert.deepEqual(prior.controls.map(c => c.name), ['prePatch', 'gold', 'noOp', 'wrong', 'repeatedGold']);
  const controls = prior.controls.map(({ name, patchSha256, judge }) => {
    const control = name === 'wrong' ? task.wrongPatch
      : name === 'gold' || name === 'repeatedGold' ? task.goldPatch : null;
    assert.equal(control?.sha256 ?? null, patchSha256);
    const result = run({ control });
    const { summary } = result;
    const expected = judge?.vitestSummary;
    assert.ok(summary && expected, 'No valid control summary for ' + task.id + '/' + name);
    assert.equal(result.outcome, judge.outcome);
    assert.equal(result.reasonCode, judge.reasonCode);
    assert.equal(summary.eventDigest, expected.eventDigest);
    assert.deepEqual(summary.counts, expected.counts);
    assert.deepEqual(summary.files, expected.files);
    return { name, ...result };
  });
  assert.equal(new Set(controls.map(c => c.summary!.runtimeSha256)).size, 1);
  return controls;
}
