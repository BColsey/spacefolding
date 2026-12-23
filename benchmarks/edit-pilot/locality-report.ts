/** Inspect where a graded edit landed. This separate diagnostic never invokes a judge. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256 } from '../input-identity.js';
import { baseSources } from '../pack-coverage.js';
import { calibrationInputs } from '../task-success/replay-calibration.js';
import { parseEdits } from './edits.js';
import { EDIT_PILOT_RUNTIME, qualify } from './isolation.js';
import { HISTORICAL_LINE_RUNTIME, lineInputs, recordedInputs } from './line-control.js';
import { literalEdits } from './line-edits.js';
import { compareChanges } from './locality.js';
import { locationInputs } from './locations.js';
import { root } from './prepare.js';
import { verifyReceipts } from './receipts.js';

type Answer = ReturnType<typeof verifyReceipts>['rows'][number];
type Score = Pick<Answer, 'prompt' | 'input' | 'output' | 'wallMs'> & {
  id: string; arm: string; status: string; paths: string[]; changeSha256: string | null;
};
type Blocks = Parameters<typeof literalEdits>[1];
type Comparison = ReturnType<typeof compareChanges>;
type Judge = { runtime: string; image: string };
type ControlLog = { id: string; checked: ReturnType<typeof qualify> };

/** Recheck recorded outcomes against the retained tasks without invoking Docker. */
export function checkControls(
  tasks: Parameters<typeof qualify>[0][],
  baseline: Parameters<typeof qualify>[1][],
  score: Judge & { controls: ControlLog[] },
  previous?: Judge,
) {
  const { runtime, image, controls } = score;
  assert.ok(runtime === EDIT_PILOT_RUNTIME || runtime === HISTORICAL_LINE_RUNTIME, 'Unknown judge runtime');
  assert.match(image, /^sha256:[a-f0-9]{64}$/);
  if (previous) assert.deepEqual({ runtime, image }, previous, 'Judge changed between groups');
  assert.equal(controls.length, tasks.length);
  tasks.forEach((task, i) => {
    const { id, checked } = controls[i];
    assert.equal(id, task.id);
    assert.deepEqual(checked.map(c => c.name), baseline[i].controls.map(c => c.name));
    let index = 0;
    qualify(task, baseline[i], () => checked[index++]);
    assert.equal(checked[1].summary!.runtimeSha256, runtime, 'Unexpected recorded judge');
  });
  return { runtime, image };
}

export function replayChange(
  answer: Pick<Answer, 'completion' | 'status'>, score: Pick<Score, 'status' | 'paths' | 'changeSha256'>,
  files: Map<string, string>, blocks?: Blocks,
) {
  const decoded = answer.status !== 'stop' ? { error: answer.status }
    : blocks ? literalEdits(answer.completion, blocks, files) : { wire: answer.completion };
  const patch = 'error' in decoded ? { status: decoded.error } : parseEdits(decoded.wire, files);
  if (patch.status !== 'applicable') {
    assert.ok(score.status === patch.status && score.changeSha256 === null && score.paths.length === 0, 'Inconsistent rejection');
    return null;
  }
  assert.equal(sha256(canonicalJson(patch.replacements)), score.changeSha256, 'Graded change differs');
  assert.deepEqual(patch.replacements.map(([path]) => path), score.paths);
  return new Map(patch.replacements);
}

function summary(rows: Array<Comparison | null>) {
  const applied = rows.filter((r): r is Comparison => r !== null);
  const sum = (key: keyof Comparison) => applied.reduce((n, r) => n + Number(r[key]), 0);
  return {
    tasks: rows.length, applicable: applied.length, sharedFile: sum('sharedFile'),
    nearby: sum('nearby'), sharedSite: sum('sharedSite'), coversEverySite: sum('coversEverySite'),
    exact: sum('exact'), added: sum('added'), removed: sum('removed'),
    referenceAdded: sum('referenceAdded'), referenceRemoved: sum('referenceRemoved'),
  };
}

function report(pilot: string, locations: string, lines: string) {
  const { data: { tasks }, baseline } = calibrationInputs();
  const cache = new Map<string, string>();
  const sources = new Map(tasks.map(task => {
    const files = baseSources(task.repository.baseRevision, cache, root);
    const fixed = baseSources(task.reproducibility.sourceRevision!, cache, root);
    const reviewed = new Map(task.goldPatch.touchedFiles.map(path => [path, fixed.get(path)!]));
    return [task.id, { files, reviewed }];
  }));
  let judge: Judge | undefined;
  const changes = new Map<string, Map<string, Comparison | null>>();
  for (const [dir, experiment] of [
    [pilot, recordedInputs(pilot)], [locations, locationInputs()], [lines, lineInputs(pilot)],
  ] as const) {
    const read = (name: string) => readFileSync(join(dir, name), 'utf8');
    assert.ok(experiment.requests === read('requests.jsonl'), 'Calibration inputs changed');
    const counts = read('counts.jsonl'), answers = read('answers.jsonl');
    const receipts = verifyReceipts(experiment, counts, answers);
    const score = JSON.parse(read('score.json'));
    assert.equal(score.schemaVersion, 1);
    assert.equal(score.scope, experiment.audit.scope);
    assert.deepEqual(score.header, receipts.header);
    judge = checkControls(tasks, baseline.tasks, score, judge);
    assert.ok(score.counts === sha256(counts) && score.answers === sha256(answers), 'Unexpected score inputs');
    const key = ({ id, arm }: { id: string; arm: string }) => JSON.stringify([id, arm]);
    const scores = new Map<string, Score>(score.rows.map((r: Score) => [key(r), r]));
    assert.equal(score.rows.length, experiment.rows.length);
    assert.equal(scores.size, experiment.rows.length);
    for (const [index, row] of experiment.rows.entries()) {
      const { id, arm } = row;
      const matched = scores.get(key(row));
      assert.ok(matched, 'Missing graded row');
      const answer = receipts.rows[index];
      for (const field of ['prompt', 'input', 'output', 'wallMs'] as const) assert.equal(matched[field], answer[field]);
      const { files, reviewed } = sources.get(id)!;
      const patch = replayChange(answer, matched, files, 'blocks' in row ? row.blocks : undefined);
      if (!changes.has(arm)) changes.set(arm, new Map());
      const group = changes.get(arm)!;
      assert.ok(!group.has(id), 'Duplicate task');
      group.set(id, patch ? compareChanges(files, reviewed, patch) : null);
    }
  }
  return [...changes].map(([arm, group]) => {
    assert.ok(group.size === tasks.length && tasks.every(t => group.has(t.id)));
    return { arm, ...summary([...group.values()]) };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 5, 'Expected the primary, locations and numbered run directories');
  const rows = report(process.argv[2], process.argv[3], process.argv[4]);
  console.log(JSON.stringify({ scope: 'calibration-edit-locations', rows }, null, 2));
}
