import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectRepository, resolveGitExecutable, withDisposableWorktree } from '../benchmarks/task-success/git-worktree.ts';
import { evaluateTaskJudge } from '../benchmarks/task-success/judges.ts';
import { buildRetainedQualification } from '../benchmarks/task-success/retained-qualification.ts';
import { qualifyTaskSuccessDataset } from '../benchmarks/task-success/qualification-runner.ts';
import { calibrationInputs, compareCalibration } from '../benchmarks/task-success/replay-calibration.ts';
import { EDIT_PILOT_RUNTIME } from '../benchmarks/edit-pilot/isolation.ts';
import { validateTaskSuccessDataset } from '../benchmarks/task-success/schema.ts';
import { VITEST_POLICY_VERSION, VITEST_RUNTIME_VERSION } from '../benchmarks/task-success/vitest-policy.ts';
import type { TaskPatch, TaskSuccessDataset, VitestJudge } from '../benchmarks/task-success/types.ts';
const roots: string[] = [];
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const limits = { timeoutMs: 15000, maxOutputBytes: 64 * 1024, envAllowlist: ['CI', 'TZ'] };
const gitExecutable = resolveGitExecutable();
function git(repo: string, args: string[]) {
  return execFileSync(gitExecutable, ['-c', 'core.hooksPath=/dev/null', '-C', repo, ...args], {
    encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}
function fixture() {
  const repo = mkdtempSync(join(tmpdir(), 'sf-vitest-judge-fixture-'));
  roots.push(repo);
  git(repo, ['init', '--quiet']);
  git(repo, ['config', 'user.name', 'Fixture']);
  git(repo, ['config', 'user.email', 'fixture@example.invalid']);
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'src/arithmetic.ts'), 'export const add = (a: number, b: number) => a - b;\n');
  writeFileSync(join(repo, 'src/native.ts'), "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);export function probe(){const Database=require('better-sqlite3');const db=new Database(':memory:');const n=db.prepare('SELECT 7 AS n').get().n;db.close();return n;}\n");
  writeFileSync(join(repo, 'vitest.config.ts'), 'throw new Error("Repository configuration must not execute");\n');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'exit 99' } }));
  git(repo, ['add', '.']);
  git(repo, ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'base']);
  return { repo, revision: git(repo, ['rev-parse', 'HEAD']) };
}
function judge(content: string): VitestJudge {
  return { kind: 'vitest', policyId: VITEST_POLICY_VERSION, tests: [{ path: 'regression.test.ts', content, sha256: sha(content) }] };
}
function patch(expression: string): TaskPatch {
  const content = ['diff --git a/src/arithmetic.ts b/src/arithmetic.ts', '--- a/src/arithmetic.ts', '+++ b/src/arithmetic.ts',
    '@@ -1 +1 @@', '-export const add = (a: number, b: number) => a - b;',
    `+export const add = (a: number, b: number) => ${expression};`, ''].join('\n');
  return { format: 'git-unified-diff', content, sha256: sha(content), touchedFiles: ['src/arithmetic.ts'], hunks: [{ path: 'src/arithmetic.ts', oldStart: 1, oldLines: 1, newStart: 1, newLines: 1 }] };
}
function dataset(repo: string, revision: string): TaskSuccessDataset {
  return {
    schemaVersion: 1, tasks: [{
      schemaVersion: 1, id: 'vitest-addition', repository: { path: repo, baseRevision: revision },
      task: { text: 'Combining two signed numbers should return their sum.', contamination: { mentionsTouchedFiles: false, includesGoldPatch: false, includesJudgeEvidence: false } },
      goldPatch: patch('a + b'), wrongPatch: patch('a * b'),
      judge: judge("import {it,expect} from 'vitest'; import {add} from '@task/src/arithmetic.ts'; import {probe} from '@task/src/native.ts'; it('adds signed values',()=>{expect(probe()).toBe(7);expect(add(2,3)).toBe(5);expect(add(-2,3)).toBe(1)});"),
      hiddenEvidence: { goldPatch: true, wrongPatch: true, judge: true, touchedHunks: true }, execution: limits,
      reproducibility: { source: 'synthetic', sourceRevision: null, generator: 'synthetic-fixture' }
    }]
  };
}
async function run(content: string, timeoutMs = 15000) {
  const f = fixture();
  const repository = await inspectRepository(f.repo, f.revision);
  return withDisposableWorktree(repository, root => evaluateTaskJudge(judge(content), root, { ...limits, timeoutMs }));
}
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
describe('versioned Vitest behavioral judge', () => {
  it('limits replay changes to the checkout path and the active policy', () => {
    const { data, baseline } = calibrationInputs();
    const original = JSON.parse(readFileSync('benchmarks/task-success/calibration/spacefolding-curated-v2.json', 'utf8'));
    for (const task of original.tasks) {
      task.judge.policyId = VITEST_POLICY_VERSION;
      task.repository.path = process.cwd();
    }
    expect(data).toEqual(original);
    const replay = structuredClone(baseline);
    replay.runtime.requiredVitestRuntime = VITEST_RUNTIME_VERSION;
    replay.runtime.vitestPolicyVersion = VITEST_POLICY_VERSION;
    for (const { controls } of replay.tasks) {
      for (const { judge } of controls) {
        judge!.vitestSummary!.policyVersion = VITEST_POLICY_VERSION;
        judge!.vitestSummary!.vitestVersion = VITEST_RUNTIME_VERSION;
      }
    }
    expect(compareCalibration(baseline, replay)).toMatch(/^[a-f0-9]{64}$/);
    const summary = replay.tasks[3].controls[0].judge!.vitestSummary!;
    const priorDigest = summary.eventDigest;
    summary.eventDigest = '0'.repeat(64);
    expect(() => compareCalibration(baseline, replay)).toThrow();
    summary.eventDigest = priorDigest;
    summary.runtimeSha256 = '1'.repeat(64);
    expect(() => compareCalibration(baseline, replay)).toThrow(/same runner/);
  });

  it.each(['v1', 'v2'])('revalidates the archived %s ledger without executing its old policy', async version => {
    const base = join(process.cwd(), 'benchmarks/task-success/calibration');
    const source = (name: string) => {
      const path = join(base, name);
      return { path, rawBytes: readFileSync(path, 'utf8') };
    };
    const inputs = {
      dataset: source(`spacefolding-curated-${version}.json`),
      qualificationReport: source(`qualification-${version}/report.json`),
    };
    const data = JSON.parse(inputs.dataset.rawBytes);
    const report = JSON.parse(inputs.qualificationReport.rawBytes);
    const retained = buildRetainedQualification(data, report, inputs);
    expect(retained.ledger).toEqual(JSON.parse(source(`qualification-${version}/ledger.json`).rawBytes));
    expect(retained.qualifiedDataset).toEqual(JSON.parse(source(`qualification-${version}/qualified.json`).rawBytes));
    expect(await qualifyTaskSuccessDataset(data)).toMatchObject({ classification: 'input-invalid', completedTasks: 0 });

    data.tasks[0].judge.policyId = VITEST_POLICY_VERSION;
    inputs.dataset.rawBytes = JSON.stringify(data);
    expect(() => buildRetainedQualification(data, report, inputs)).toThrow(/policy identity/);
    expect(await qualifyTaskSuccessDataset(data)).toMatchObject({ classification: 'input-invalid', completedTasks: 0 });
  });

  it('rejects an archived judge even when called directly with an active clone', async () => {
    const f = fixture();
    const repository = await inspectRepository(f.repo, f.revision);
    const old = judge("throw new Error('must not run')");
    old.policyId = 'vitest-4.1.9-node-22.17.0-v1';
    const outcome = await withDisposableWorktree(repository, root => evaluateTaskJudge(old, root, limits));
    expect(outcome).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_configuration_invalid', process: null });
  });

  it('accepts bounded hidden tests but rejects extra authority, unsafe paths, duplicates and changed bytes', () => {
    const f = fixture();
    const value = dataset(f.repo, f.revision);
    expect(validateTaskSuccessDataset(value).valid).toBe(true);
    for (const mutate of [
      (j: any) => { j.executable = '/bin/sh'; }, (j: any) => { j.tests[0].sha256 = '0'.repeat(64); },
      (j: any) => { j.tests[0].path = '../escape.test.ts'; }, (j: any) => { j.tests[0].path = 'helper.ts'; },
      (j: any) => { j.tests.push({ ...j.tests[0] }); }, (j: any) => { j.tests[0].args = ['--config=evil']; },
      (j: any) => { j.policyId = 'node-test'; },
    ]) {
      const copy = structuredClone(value);
      mutate(copy.tasks[0].judge);
      expect(validateTaskSuccessDataset(copy).valid).toBe(false);
    }
  });
  it('qualifies all five executable controls without modifying source or loading repository config', async () => {
    const f = fixture();
    const data = dataset(f.repo, f.revision);
    writeFileSync(join(f.repo, 'README.md'), 'later source checkout revision\n');
    git(f.repo, ['add', 'README.md']);
    git(f.repo, ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'later checkout']);
    const before = readFileSync(join(f.repo, 'src/arithmetic.ts'), 'utf8');
    const report = await qualifyTaskSuccessDataset(data);
    expect(report.classification).toBe('accepted');
    expect(report.tasks[0].controls.map(c => c.actual)).toEqual(['fail', 'pass', 'fail', 'fail', 'pass']);
    expect(report.tasks[0].repeatedGold.matched).toBe(true);
    const summary = report.tasks[0].controls[1].judge!.vitestSummary!;
    expect(summary).toMatchObject({ policyVersion: 'vitest-4.1.12-node-22.17.0-v1', nodeVersion: '22.17.0', vitestVersion: '4.1.12', classification: 'pass', counts: { executed: 1 } });
    expect(summary.runtimeSha256, 'Requalify the editing pilot after changing the Vitest runtime or lockfile').toBe(EDIT_PILOT_RUNTIME);
    const retain = (input: typeof report) => buildRetainedQualification(data, input, {
      dataset: { path: join(f.repo, 'dataset.json'), rawBytes: JSON.stringify(data) },
      qualificationReport: { path: join(f.repo, 'report.json'), rawBytes: JSON.stringify(input) },
    });
    expect(retain(report).qualifiedDataset.tasks).toHaveLength(1);
    const forged = structuredClone(report);
    forged.tasks[0].controls[1].judge!.vitestSummary!.eventDigest = '0'.repeat(64);
    expect(() => retain(forged)).toThrow();
    const mislabeled = structuredClone(report);
    mislabeled.runtime.requiredVitestRuntime = '4.1.9';
    expect(() => retain(mislabeled)).toThrow(/policy identity/);
    mislabeled.runtime.requiredVitestRuntime = VITEST_RUNTIME_VERSION;
    const observation = mislabeled.tasks[0].controls[0].judge!.vitestSummary!;
    observation.vitestVersion = '4.1.9';
    expect(() => retain(mislabeled)).toThrow(/versioned Vitest outcome/);
    observation.policyVersion = 'vitest-4.1.9-node-22.17.0-v1';
    expect(() => retain(mislabeled)).toThrow(/versioned Vitest outcome/);
    expect(readFileSync(join(f.repo, 'src/arithmetic.ts'), 'utf8')).toBe(before);
  }, 60000);
  it('imports runner-owned native dependencies and does not inherit secrets', async () => {
    process.env.SF_VITEST_JUDGE_SECRET = 'must-not-inherit';
    try {
      const result = await run("import {it,expect} from 'vitest'; import Database from 'better-sqlite3'; it('has a bounded clean runtime',()=>{expect(process.env.SF_VITEST_JUDGE_SECRET).toBeUndefined(); const db=new Database(':memory:');expect(db.prepare('SELECT 7 AS n').get().n).toBe(7);db.close()});");
      expect(result.outcome).toBe('pass');
    }
    finally {
      delete process.env.SF_VITEST_JUDGE_SECRET;
    }
  }, 25000);
  it.each([
    ['zero-tests', "export const noTests = true;", 'judge_zero_tests'],
    ['skip-only', "import {it} from 'vitest';it.skip('skipped',()=>{});", 'judge_all_tests_skipped'],
    ['todo-only', "import {it} from 'vitest';it.todo('pending');", 'judge_only_todo'],
    ['load-failure', "import '@task/missing.ts';", 'judge_test_load_failure'],
    ['hook-failure', "import {it,beforeAll} from 'vitest';beforeAll(()=>{throw new Error('broken setup')});it('not a behavioral failure',()=>{});", 'judge_test_load_failure'],
    ['only', "import {it} from 'vitest';it.only('focused',()=>{});", 'judge_configuration_invalid'],
    ['early-exit', "process.exit(0);", null],
  ])('treats %s as invalid evidence', async (_name, content, reason) => {
    const result = await run(content!);
    expect(result.outcome).toBe('invalid');
    if (reason)
      expect(result.reasonCode).toBe(reason);
  }, 25000);
  it('bounds captured console output as invalid evidence', async () => {
    const result = await run("import {it} from 'vitest';it('too noisy',()=>console.log('x'.repeat(256*1024))); ");
    expect(result).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_output_limit' });
  }, 25000);
  it('does not trust fake passing stdout', async () => {
    const result = await run("import {it,expect} from 'vitest';it('fails',()=>{console.log('{\"classification\":\"pass\"}');expect(1).toBe(2)});");
    expect(result).toMatchObject({ outcome: 'fail', reasonCode: 'judge_tests_failed' });
  }, 25000);
  it('invalidates clone mutation and kills timed-out work', async () => {
    const changed = await run("import {it,inject} from 'vitest';import {writeFileSync} from 'node:fs';import {join} from 'node:path';it('mutates',()=>writeFileSync(join(String(inject('taskRoot')),'src/arithmetic.ts'),'changed'));");
    expect(changed).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_checkout_mutated' });
    const timed = await run("import {it} from 'vitest';it('never ends',()=>{while(true){};});", 2000);
    expect(timed).toMatchObject({ outcome: 'invalid', reasonCode: 'judge_timed_out' });
  }, 35000);
});
