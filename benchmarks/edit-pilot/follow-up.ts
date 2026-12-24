/** Post hoc diagnostic on frozen requests. No answers, inference or changes to retrieval. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { estimateTokens } from '../../src/providers/token-estimator.js';
import { canonicalJson, sha256 } from '../input-identity.js';
import { baseSources, selectWholeFiles } from '../pack-coverage.js';
import { calibrationInputs } from '../task-success/replay-calibration.js';
import { recordedInputs } from './line-control.js';
import { root } from './prepare.js';
import { reconstruct } from './reference.js';
import { visibleEdits } from './reference-edits.js';

const limits = [1024, 4096, 8192, 16384, 32768];
const candidates = '21db593a2d622f65d0e82f6aa38c28b6e2cb62228b5b05d6c06c4c9fe11fa3a1';
type Context = { path: string; text: string }[];
type Snapshot = { id: string; base: string; source: string; textPaths: string[]; structuralPaths: string[] };
type Reference = ReturnType<typeof reconstruct>;

// The ranked list was available to the harness, not to the original editor.
// Read whole files in first-appearance order and pay in full even for repeated text.
export function planReads(files: ReadonlyMap<string, string>, initial: Context, ranked: string[], budgets = limits) {
  const shown = initial.map(item => item.path);
  assert.ok(shown.every(path => ranked.includes(path)), 'Unexpected path in original context');
  return (['shown', 'ranked'] as const).map(scope => {
    const paths = new Set(scope === 'shown' ? shown : ranked);
    const pool = [...paths].map(path => ({ path }));
    const trials = budgets.map(limit => ({ limit, ...selectWholeFiles(files, pool, limit) }));
    return { scope, paths, trials };
  });
}

export function scoreReads(
  files: ReadonlyMap<string, string>, initial: Context, plans: ReturnType<typeof planReads>, { paths, edits }: Reference,
) {
  // Oracle for these specific whole-file reads. A single file can supply many missing matches.
  const missing = new Set(edits?.filter(edit => !visibleEdits([edit], initial)).map(edit => edit.path));
  const all = (items: Context) => edits !== null && visibleEdits(edits, items) === edits.length;
  return plans.map(plan => {
    const allPaths = paths.every(path => plan.paths.has(path));
    const minimum = edits && allPaths
      ? [...missing].reduce((n, path) => n + estimateTokens(files.get(path)!), 0) : null;
    const trials = plan.trials.map(({ limit, selected, tokens }) => {
      const complete = all([...initial, ...selected]);
      assert.ok(tokens <= limit && (!complete || (minimum !== null && minimum <= tokens)));
      return { limit, reads: selected.length, tokens, complete };
    });
    return { scope: plan.scope, allPaths, minimum, initialComplete: all(initial), trials };
  });
}

export function followUpReport(dir: string) {
  const { rows: requests, audit } = recordedInputs(dir);
  const { snapshots }: { snapshots: Snapshot[] } = JSON.parse(readFileSync(join(dir, 'audit.json'), 'utf8'));
  const inputs = snapshots.map(({ id, base, source, textPaths, structuralPaths }) =>
    ({ id, base, source, textPaths, structuralPaths }));
  assert.equal(sha256(canonicalJson(inputs)), candidates, 'Expected the original candidate lists');
  const { data: { tasks } } = calibrationInputs();
  const blobs = new Map<string, string>();
  const rows = tasks.flatMap((task, index) => {
    const { id, base, source, textPaths, structuralPaths } = inputs[index];
    assert.ok(id === task.id && base === task.repository.baseRevision);
    const files = baseSources(base, blobs, root);
    assert.equal(sha256(canonicalJson([...files])), source);
    const plans = (['structural', 'text'] as const).map(arm => {
      const original = requests.find(r => r.id === id && r.arm === arm)!;
      const initial = original.body.context;
      const ranked = arm === 'text' ? textPaths : structuralPaths;
      return { arm, initial, plans: planReads(files, initial, ranked) };
    });
    const reference = reconstruct(task, blobs);
    return plans.flatMap(({ arm, initial, plans }) =>
      scoreReads(files, initial, plans, reference).map(row => ({
        id, arm, encoded: reference.edits !== null,
        initialTokens: initial.reduce((n, item) => n + estimateTokens(item.text), 0), ...row,
      })));
  });
  const summary = ['structural', 'text'].flatMap(arm => ['shown', 'ranked'].map(scope => {
    const group = rows.filter(row => row.arm === arm && row.scope === scope);
    assert.equal(group.length, tasks.length);
    return {
      arm, scope, tasks: group.length, encoded: group.filter(r => r.encoded).length,
      original: group.filter(r => r.initialComplete).length, allPaths: group.filter(r => r.allPaths).length,
      trials: limits.map((limit, i) => {
        const results = group.map(row => row.trials[i]);
        return {
          limit, reads: results.reduce((sum, r) => sum + r.reads, 0),
          tokens: results.reduce((sum, r) => sum + r.tokens, 0),
          complete: results.filter(r => r.complete).length,
          oracle: group.filter(r => r.minimum !== null && r.minimum <= limit).length,
        };
      }),
    };
  }));
  return { schemaVersion: 1, scope: 'calibration-follow-up', requests: audit.sha256, candidates, summary, rows };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 3, 'Pass the directory produced by prepare.ts');
  console.log(JSON.stringify(followUpReport(process.argv[2]), null, 2));
}
