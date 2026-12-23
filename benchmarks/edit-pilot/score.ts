/** Offline evaluator. Always rebuild the public inputs before grading. */
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256 } from '../input-identity.js';
import { baseSources, coveredRegions, editRegions } from '../pack-coverage.js';
import { calibrationInputs } from '../task-success/replay-calibration.js';
import type { VitestJudgeSummary } from '../task-success/vitest-policy.js';
import { parseEdits } from './edits.js';
import { qualify, trialRunner } from './isolation.js';
import { materialize, root } from './prepare.js';
import { verifyReceipts } from './receipts.js';
import { arms } from './selection.js';

type Run = ReturnType<typeof trialRunner>;
type Answer = ReturnType<typeof verifyReceipts>['rows'][number];
const runtime = 'f62df7d76199dea02c0506c6a1fbf32369c9163607fd6ae1203fbb490a0d9b82';

export function grade(answer: Answer, files: Map<string, string>, reference: VitestJudgeSummary, run: Run) {
  const empty = { paths: [] as string[], edits: 0, changeSha256: null, judge: null, success: false };
  if (answer.status !== 'stop') return { ...empty, status: answer.status };
  const patch = parseEdits(answer.completion, files);
  if (patch.status !== 'applicable') return { ...empty, status: patch.status };
  const paths = patch.replacements.map(([path]) => path);
  const change = { paths, edits: patch.edits, changeSha256: sha256(canonicalJson(patch.replacements)) };
  let judge: ReturnType<Run>;
  try {
    judge = run({ replacements: patch.replacements });
  } catch (error) {
    const status = (error as Error).message === 'container_timeout' ? 'container_timeout' : 'container_error';
    return { ...empty, ...change, status };
  }
  const { summary } = judge;
  if (summary) assert.equal(summary.runtimeSha256, reference.runtimeSha256, 'Changed judge runtime');
  const matched = summary && summary.eventDigest === reference.eventDigest
    && isDeepStrictEqual(summary.counts, reference.counts) && isDeepStrictEqual(summary.files, reference.files);
  const status = judge.outcome === 'pass' && !matched ? 'event_mismatch' : judge.reasonCode;
  const success = judge.outcome === 'pass' && status === 'judge_passed' && !!matched;
  return { ...change, status, judge, success };
}

type Result = ReturnType<typeof grade> & Pick<Answer, 'input' | 'output' | 'wallMs' | 'prompt'> & {
  id: string; arm: string; items: number; regions: number; unrelated: string[];
};

export function summarize(rows: Result[]) {
  const structural = new Map(rows.filter(r => r.arm === 'structural').map(r => [r.id, r]));
  assert.ok(structural.size && rows.length === structural.size * arms.length);
  return arms.map(arm => {
    const all = rows.filter(r => r.arm === arm);
    assert.deepEqual(all.map(r => r.id).sort(), [...structural.keys()].sort());
    const count = (pred: (r: Result) => boolean) => all.filter(pred).length;
    const total = (value: (r: Result) => number) => all.reduce((sum, r) => sum + value(r), 0);
    const success = (r: Result) => structural.get(r.id)!.success;
    return {
      arm, tasks: all.length, empty: count(r => !r.items), withRegion: count(r => r.regions > 0),
      identical: count(r => r.prompt === structural.get(r.id)!.prompt),
      applicable: count(r => r.paths.length > 0), unrelated: count(r => r.unrelated.length > 0),
      passed: count(r => r.success), gained: count(r => r.success && !success(r)), lost: count(r => !r.success && success(r)),
      input: total(r => r.input), output: all.some(r => r.output === null) ? null : total(r => r.output!),
      inferenceMs: total(r => r.wallMs), judgeMs: total(r => r.judge?.wallMs ?? 0),
      statuses: Object.fromEntries([...new Set(all.map(r => r.status))].sort().map(s => [s, count(r => r.status === s)])),
    };
  });
}

async function score(dir: string, image: string) {
  const read = (name: string) => readFileSync(join(dir, name), 'utf8');
  const experiment = await materialize();
  assert.ok(read('requests.jsonl') === experiment.requests, 'Public request bytes changed');
  const audit = JSON.parse(read('audit.json'));
  assert.deepEqual(audit.rows, experiment.audit.rows);
  assert.equal(audit.sha256, experiment.audit.sha256);
  assert.equal(audit.inference, experiment.audit.inference);
  const answers = read('answers.jsonl');
  const counts = read('counts.jsonl');
  const receipts = verifyReceipts(experiment, counts, answers);
  const { data, baseline } = calibrationInputs();
  const cache = new Map<string, string>();
  const controls: { id: string; checked: ReturnType<typeof qualify> }[] = [];
  const rows: Result[] = [];
  // Qualify every task before evaluating even the first model edit.
  const tasks = data.tasks.map((task, i) => {
    const files = baseSources(task.repository.baseRevision, cache, root);
    const run = trialRunner(image, task, files);
    const checked = qualify(task, baseline.tasks[i], run);
    const gold = checked[1].summary!;
    assert.equal(gold.runtimeSha256, runtime);
    controls.push({ id: task.id, checked });
    return { task, files, run, gold };
  });
  for (const { task, files, run, gold } of tasks) {
    const regions = editRegions(files, task.goldPatch.hunks);
    for (const [index, request] of experiment.rows.entries()) {
      if (request.id !== task.id) continue;
      const answer = receipts.rows[index];
      const { input, output, prompt, wallMs } = answer;
      const result = grade(answer, files, gold, run);
      rows.push({
        id: request.id, arm: request.arm, items: request.body.context.length, input, output, prompt, wallMs,
        regions: coveredRegions(regions, request.body.context).length,
        unrelated: result.paths.filter(path => !task.goldPatch.touchedFiles.includes(path)), ...result,
      });
    }
  }
  return {
    schemaVersion: 1, scope: 'calibration', image, runtime, header: receipts.header,
    answers: sha256(answers), counts: sha256(counts), implementation: experiment.audit.implementation,
    controls, rows, summary: summarize(rows),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 4, 'Expected the private artifact folder and local Docker image ID');
  console.log(JSON.stringify(await score(process.argv[2], process.argv[3]), null, 2));
}
