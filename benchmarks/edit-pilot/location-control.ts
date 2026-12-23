/** Separate run and fresh controls. Keep every request, including unfilled packs. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../input-identity.js';
import { baseSources } from '../pack-coverage.js';
import { calibrationInputs } from '../task-success/replay-calibration.js';
import { qualify, trialRunner } from './isolation.js';
import { locationInputs } from './locations.js';
import { root } from './prepare.js';
import { verifyReceipts } from './receipts.js';
import { grade } from './score.js';

function prepare() {
  const { requests, audit } = locationInputs();
  const dir = mkdtempSync('/tmp/spacefolding-locations-');
  writeFileSync(join(dir, 'requests.jsonl'), requests, { flag: 'wx', mode: 0o600 });
  writeFileSync(join(dir, 'audit.json'), JSON.stringify(audit, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return dir;
}

function score(dir: string, image: string) {
  const read = (name: string) => readFileSync(join(dir, name), 'utf8');
  const experiment = locationInputs();
  assert.ok(read('requests.jsonl') === experiment.requests, 'Location control requests changed');
  assert.deepEqual(JSON.parse(read('audit.json')), experiment.audit);
  const answers = read('answers.jsonl');
  const counts = read('counts.jsonl');
  const receipts = verifyReceipts(experiment, counts, answers);
  const { data, baseline } = calibrationInputs();
  const cache = new Map<string, string>();
  const runtime = 'f62df7d76199dea02c0506c6a1fbf32369c9163607fd6ae1203fbb490a0d9b82';
  const tasks = data.tasks.map((task, i) => {
    const files = baseSources(task.repository.baseRevision, cache, root);
    const run = trialRunner(image, task, files);
    const checked = qualify(task, baseline.tasks[i], run);
    assert.equal(checked[1].summary!.runtimeSha256, runtime);
    return { task, checked, files, run };
  });
  const rows = tasks.map(({ task, checked, files, run }) => {
    const index = experiment.rows.findIndex(r => r.id === task.id);
    const answer = receipts.rows[index];
    const { input, output, prompt, wallMs } = answer;
    const result = grade(answer, files, checked[1].summary!, run);
    const { arm, body } = experiment.rows[index];
    return {
      id: task.id, arm, items: body.context.length, input, output, prompt, wallMs,
      unrelated: result.paths.filter(path => !task.goldPatch.touchedFiles.includes(path)), ...result,
    };
  });
  return {
    schemaVersion: 1, scope: experiment.audit.scope, image, runtime, header: receipts.header,
    answers: sha256(answers), counts: sha256(counts),
    controls: tasks.map(({ task, checked }) => ({ id: task.id, checked })), rows,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, dir, image] = process.argv.slice(2);
  if (mode === 'prepare' && process.argv.length === 3) console.log(prepare());
  else if (mode === 'score' && process.argv.length === 5) console.log(JSON.stringify(score(dir, image), null, 2));
  else throw new Error('Expected prepare, or score with a private artifact directory and image ID');
}
