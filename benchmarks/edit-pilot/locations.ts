/** Evaluator-only sensitivity control. It knows where the reviewed fix was made.
 * Nothing here participates in retrieval, the seven original arms or their scores. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { estimateTokens } from '../../src/providers/token-estimator.js';
import { canonicalJson, sha256 } from '../input-identity.js';
import { baseSources } from '../pack-coverage.js';
import { calibrationInputs } from '../task-success/replay-calibration.js';
import type { TaskPatchHunk } from '../task-success/types.js';
import { root } from './prepare.js';
import { budget } from './selection.js';

type Location = Pick<TaskPatchHunk, 'path' | 'oldStart' | 'oldLines'>;
type Span = { path: string; start: number; end: number };

/** Spend the same source allowance on old-side hunks first, then expand
 * by one line at each end in turn. Only unmodified base blobs supply text. */
export function locationContext(files: ReadonlyMap<string, string>, locations: Location[]) {
  const lines = new Map<string, string[]>();
  const spans: Span[] = [];
  const render = () => spans.map(({ path, start, end }) => ({
    path, text: lines.get(path)!.slice(start, end).join(''),
  }));
  const cost = () => render().reduce((n, item) => n + estimateTokens(item.text), 0);
  const available = (path: string, i: number) =>
    i >= 0 && i < lines.get(path)!.length && !spans.some(r => r.path === path && r.start <= i && i < r.end);
  for (const { path, oldStart, oldLines } of locations) {
    const source = files.get(path);
    assert.ok(source !== undefined && Number.isSafeInteger(oldStart) && Number.isSafeInteger(oldLines) && oldLines >= 0);
    if (!lines.has(path)) lines.set(path, source.match(/[^\n]*\n|[^\n]+$/g) ?? []);
    const start = oldLines ? oldStart - 1 : Math.max(0, oldStart - 1);
    const end = start + Math.max(1, oldLines);
    assert.ok(start >= 0 && end <= lines.get(path)!.length, 'Invalid source range');
    assert.ok(!spans.some(s => s.path === path && start < s.end && s.start < end), 'Overlapping source ranges');
    if (spans.length === 10) continue;
    spans.push({ path, start, end });
    if (cost() > budget) spans.pop();
  }
  // Leave a pack empty when no intact hunk fits. Do not drop the task.
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of spans) {
      if (available(r.path, r.start - 1)) {
        r.start--;
        if (cost() > budget) r.start++;
        else changed = true;
      }
      if (available(r.path, r.end)) {
        r.end++;
        if (cost() > budget) r.end--;
        else changed = true;
      }
    }
  }
  return render();
}

export function locationInputs() {
  const { data } = calibrationInputs();
  const cache = new Map<string, string>();
  const rows = data.tasks.map(task => {
    const files = baseSources(task.repository.baseRevision, cache, root);
    const context = locationContext(files, task.goldPatch.hunks.map(({ path, oldStart, oldLines }) =>
      ({ path, oldStart, oldLines })));
    const body = { text: task.task.text, context };
    const arm = 'locations' as const;
    const order = sha256(canonicalJson([127, task.id, arm]));
    return {
      id: task.id, arm, order, request: sha256(JSON.stringify(body)), body,
      source: sha256(canonicalJson([...files])), estimated: context.reduce((n, c) => n + estimateTokens(c.text), 0),
    };
  }).sort((a, b) => a.order.localeCompare(b.order));
  const requests = rows.map(r => JSON.stringify(r.body) + '\n').join('');
  const inference = sha256(readFileSync(join(root, 'benchmarks/edit-pilot/infer.py')));
  assert.equal(sha256(requests), '46cfde86b675ba2a2c49849ea20ab4b2209584b74ed8caac86ab026d4de0015a');
  assert.equal(inference, 'c142aa208c7fa3a2d101434e2f02ff8ce89475ba526bc8a6c8a6a04a3dfb31bb');
  return {
    requests, rows, audit: {
      schemaVersion: 1, scope: 'calibration-location-control', inference, sha256: sha256(requests),
      rows: rows.map(({ body, ...row }) => row),
    },
  };
}
