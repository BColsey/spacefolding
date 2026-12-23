/** Replay the reviewed v2 tasks under the installed judge without rewriting the archive. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { qualifyTaskSuccessDataset, type TaskSuccessQualificationReport } from './qualification-runner.js';
import { runRetainedQualificationCli } from './retain-qualified.js';
import { buildRetainedQualification, sha256Bytes } from './retained-qualification.js';
import { parseTaskSuccessDataset } from './schema.js';
import { VITEST_POLICY_VERSION, VITEST_RUNTIME_VERSION } from './vitest-policy.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const archive = join(root, 'benchmarks/task-success/calibration');

// The input includes executable hidden tests. Pin the reviewed bytes independently
// of the checkout path and do not take a replacement dataset from the CLI.
function pinned(name: string, expected: string) {
  const path = join(archive, name);
  const rawBytes = readFileSync(path, 'utf8');
  assert.equal(sha256Bytes(rawBytes), expected, `Changed calibration input: ${name}`);
  return { path, rawBytes };
}

export function calibrationInputs() {
  const dataset = pinned('spacefolding-curated-v2.json', 'f45541cb4e923306c030605ae3761fdcd10624f9bce26787ec29101bdc77cb6c');
  const qualificationReport = pinned('qualification-v2/report.json', '8a2fd838bc32121558aa24bb2be695c6dc8f5984e89166e53430faf38384d68c');
  const data = parseTaskSuccessDataset(JSON.parse(dataset.rawBytes));
  const baseline: TaskSuccessQualificationReport = JSON.parse(qualificationReport.rawBytes);
  const prior = buildRetainedQualification(data, baseline, { dataset, qualificationReport });
  assert.equal(prior.ledger.retainedTaskCount, 21);
  for (const task of data.tasks) {
    assert.equal(task.judge.kind, 'vitest');
    task.judge.policyId = VITEST_POLICY_VERSION;
    task.repository.path = resolve(root);
  }
  return { data, baseline, ledger: prior.ledger };
}

/** Compare behavior, excluding runtime-specific fingerprints, wall time and clone paths. */
export function compareCalibration(baseline: TaskSuccessQualificationReport, current: TaskSuccessQualificationReport) {
  assert.equal(current.classification, 'accepted');
  assert.equal(current.runtime.vitestPolicyVersion, VITEST_POLICY_VERSION);
  assert.equal(current.runtime.requiredVitestRuntime, VITEST_RUNTIME_VERSION);
  assert.equal(current.completedTasks, baseline.completedTasks);
  assert.equal(current.tasks.length, baseline.completedTasks);
  const runtimes = new Set<string>();
  const observations = (report: TaskSuccessQualificationReport) => report.tasks.map(task => {
    assert.ok(task.sourceUnchanged && task.repeatedGold.matched);
    assert.equal(task.controls.length, 5);
    return {
      taskId: task.taskId, revision: task.baseRevision,
      controls: task.controls.map(control => {
        const summary = control.judge?.vitestSummary;
        assert.ok(summary && control.checkoutUnchanged && control.matchedExpectation);
        assert.equal(summary.policyVersion, report.runtime.vitestPolicyVersion);
        assert.equal(summary.vitestVersion, report.runtime.requiredVitestRuntime);
        return {
          name: control.name, patch: control.patchSha256, actual: control.actual,
          events: summary.eventDigest, counts: summary.counts, files: summary.files,
        };
      }),
    };
  });
  assert.deepEqual(observations(current), observations(baseline));
  for (const task of current.tasks) {
    for (const control of task.controls) runtimes.add(control.judge!.vitestSummary!.runtimeSha256);
  }
  assert.equal(runtimes.size, 1, 'Every control must use the same runner');
  return [...runtimes][0];
}

async function replay() {
  if (process.argv.length !== 2) throw new Error('This replay accepts no arguments');
  const { data, baseline, ledger } = calibrationInputs();
  const out = mkdtempSync('/tmp/spacefolding-qualification-');
  console.error(`Qualification artifacts: ${out}`);
  const save = (name: string, value: unknown) => {
    const path = join(out, name);
    writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return path;
  };
  const dataset = save('curated.json', data);
  const report = await qualifyTaskSuccessDataset(data);
  const qualification = save('report.json', report);
  const retained = await runRetainedQualificationCli([
    '--dataset', dataset, '--qualification-report', qualification,
    '--qualified-dataset-out', join(out, 'qualified.json'),
    '--ledger-out', join(out, 'ledger.json'), '--manifest-out', join(out, 'manifest.json'),
  ]);
  assert.ok(retained.payload.ok, retained.payload.message ?? retained.payload.reasonCode);
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'ledger.json'), 'utf8')), ledger);
  const runtime = compareCalibration(baseline, report);
  console.log(JSON.stringify({ directory: out, tasks: report.completedTasks, controls: report.completedTasks * 5, runtime }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await replay();
