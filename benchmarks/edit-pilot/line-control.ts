/** Exploratory paired comparison. Reuse the original selections without reading any answers. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256 } from '../input-identity.js';
import { baseSources } from '../pack-coverage.js';
import { calibrationInputs } from '../task-success/replay-calibration.js';
import { EDIT_PILOT_RUNTIME, qualify, trialRunner } from './isolation.js';
import { literalEdits, numberLines } from './line-edits.js';
import { locationInputs } from './locations.js';
import { root, type request } from './prepare.js';
import { verifyReceipts } from './receipts.js';
import { grade } from './score.js';
import { arms } from './selection.js';

// Keep the historical runner used for both calibration controls (325dcd6).
export const HISTORICAL_LINE_RUNTIME = 'f62df7d76199dea02c0506c6a1fbf32369c9163607fd6ae1203fbb490a0d9b82';
const engine = 'c142aa208c7fa3a2d101434e2f02ff8ce89475ba526bc8a6c8a6a04a3dfb31bb';
const primary = '5d29b85d384715e827530fa71d853ce4806a51a16d2d6cdd713c6a3aa1f2edc8';

/** Recover the original ordering from the sealed request stream without reindexing or loading a model. */
export function recordedInputs(pilot: string) {
  const { data: { tasks } } = calibrationInputs();
  const source = readFileSync(join(pilot, 'requests.jsonl'), 'utf8');
  assert.equal(sha256(source), primary);
  const bodies: ReturnType<typeof request>[] = source.trimEnd().split('\n').map(line => JSON.parse(line));
  const order = tasks.flatMap(({ id, task }) => arms.map(arm => ({
    id, arm, text: task.text, key: sha256(canonicalJson([127, id, arm])),
  }))).sort((a, b) => a.key.localeCompare(b.key));
  assert.equal(bodies.length, order.length);
  const rows = order.map(({ id, arm, text }, i) => {
    assert.equal(bodies[i].text, text);
    return { id, arm, body: bodies[i], request: sha256(JSON.stringify(bodies[i])) };
  });
  assert.equal(sha256(readFileSync(join(root, 'benchmarks/edit-pilot/infer.py'))), engine);
  return { rows, requests: source, audit: { sha256: primary, scope: 'calibration', inference: engine } };
}

export function lineInputs(pilot: string) {
  const locations = locationInputs();
  const inputs = recordedInputs(pilot).rows.filter(row => row.arm === 'text' || row.arm === 'structural');
  const rows = [...inputs, ...locations.rows].map(({ id, arm: original, body: source }) => {
    const arm = 'lines-' + original;
    const { context, blocks, count } = numberLines(source.context);
    const body = { text: source.text, context };
    return {
      id, arm, body, blocks, count, original: sha256(JSON.stringify(source)),
      request: sha256(JSON.stringify(body)), order: sha256(canonicalJson([127, id, arm])),
    };
  }).sort((a, b) => a.order.localeCompare(b.order));
  assert.equal(rows.length, 63);
  const requests = rows.map(row => JSON.stringify(row.body) + '\n').join('');
  const inference = sha256(readFileSync(join(root, 'benchmarks/edit-pilot/infer_lines.py')));
  assert.equal(sha256(requests), 'a00dc0ef01c496d22d3ec753e00a262ace71cfbbaaeb7b9d885238b62ad615c8');
  assert.equal(inference, '6d374aa695df82a57a0d447943b873b41774d3189d87369279a2298aadbba15d');
  const audit = {
    schemaVersion: 1, scope: 'calibration-numbered-lines', primary, locations: locations.audit.sha256,
    engine, inference, sha256: sha256(requests), rows: rows.map(({ body, blocks, ...row }) => row),
  };
  return { rows, requests, audit };
}

function prepare(pilot: string) {
  const { requests, audit } = lineInputs(pilot);
  const dir = mkdtempSync('/tmp/spacefolding-lines-');
  writeFileSync(join(dir, 'requests.jsonl'), requests, { flag: 'wx', mode: 0o600 });
  writeFileSync(join(dir, 'audit.json'), JSON.stringify(audit, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return dir;
}

function score(pilot: string, dir: string, image: string, runtime: string) {
  const experiment = lineInputs(pilot);
  const read = (name: string) => readFileSync(join(dir, name), 'utf8');
  assert.ok(read('requests.jsonl') === experiment.requests, 'Numbered requests changed');
  assert.deepEqual(JSON.parse(read('audit.json')), experiment.audit);
  const counts = read('counts.jsonl'), answers = read('answers.jsonl');
  const receipts = verifyReceipts(experiment, counts, answers);
  const { data, baseline } = calibrationInputs();
  const cache = new Map<string, string>();
  const tasks = data.tasks.map((task, i) => {
    const files = baseSources(task.repository.baseRevision, cache, root);
    const run = trialRunner(image, task, files);
    const checked = qualify(task, baseline.tasks[i], run);
    assert.equal(checked[1].summary!.runtimeSha256, runtime);
    return { task, checked, files, run };
  });
  const rows = experiment.rows.map(({ id, arm, body, blocks, original }, i) => {
    const { task, files, checked, run } = tasks.find(record => record.task.id === id)!;
    const answer = receipts.rows[i];
    const { input, output, prompt, wallMs } = answer;
    const decoded = answer.status === 'stop' ? literalEdits(answer.completion, blocks, files) : { error: answer.status };
    const result = 'error' in decoded
      ? { status: decoded.error, paths: [], edits: 0, changeSha256: null, judge: null, success: false }
      : grade({ ...answer, completion: decoded.wire }, files, checked[1].summary!, run);
    return {
      id, arm, items: body.context.length, original, prompt, input, output, wallMs,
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
  const [mode, pilot, dir, image] = process.argv.slice(2);
  if (mode === 'prepare' && process.argv.length === 4) console.log(prepare(pilot));
  else if ((mode === 'score' || mode === 'score-current') && process.argv.length === 6) {
    const runtime = mode === 'score' ? HISTORICAL_LINE_RUNTIME : EDIT_PILOT_RUNTIME;
    console.log(JSON.stringify(score(pilot, dir, image, runtime), null, 2));
  } else throw new Error('Expected prepare <pilot> or score[-current] <pilot> <lines> <image>');
}
