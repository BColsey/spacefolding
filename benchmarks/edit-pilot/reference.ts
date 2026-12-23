/** Post hoc calibration diagnostic. Never open answers or pass a reference to inference. */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256 } from '../input-identity.js';
import { baseSources } from '../pack-coverage.js';
import { parseTaskSuccessDiffContent } from '../task-success/diff-parser.js';
import { calibrationInputs } from '../task-success/replay-calibration.js';
import type { TaskSuccessTask } from '../task-success/types.js';
import { locationInputs } from './locations.js';
import type { request } from './prepare.js';
import { parseEdits } from './edits.js';
import { referenceEdits, trimEdit, visibleEdits } from './reference-edits.js';
import { arms } from './selection.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const original = '5d29b85d384715e827530fa71d853ce4806a51a16d2d6cdd713c6a3aa1f2edc8';

export function reconstruct(task: TaskSuccessTask, blobs: Map<string, string>) {
  return renderReference(task, blobs, false);
}

function renderReference(task: TaskSuccessTask, blobs: Map<string, string>, trim: boolean) {
  const base = task.repository.baseRevision;
  const fix = task.reproducibility.sourceRevision;
  assert.ok(fix && /^[0-9a-f]{40}$/.test(fix) && /^[0-9a-f]{40}$/.test(base));
  const paths = task.goldPatch.touchedFiles;
  const diff = (context: number) => execFileSync('git', [
    '--no-replace-objects', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames',
    '--src-prefix=a/', '--dst-prefix=b/', '--abbrev=7', '--diff-algorithm=myers', '--unified=' + context,
    base, fix, '--', ...paths,
  ], {
    cwd: root, encoding: 'utf8', timeout: 15_000,
    env: { PATH: process.env.PATH, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  assert.ok(diff(3) === task.goldPatch.content, 'Fix differs from the reviewed reference');
  const hunks = parseTaskSuccessDiffContent(diff(0), 'zero-context reference').hunks;
  const files = baseSources(base, blobs, root);
  const fixed = baseSources(fix, blobs, root);
  const targets = new Map(paths.map(path => [path, fixed.get(path)!]));
  const full = referenceEdits(files, targets, hunks);
  if (!trim || !full) return { paths, edits: full };
  const edits = full.map(edit => trimEdit(files.get(edit.path)!, edit));
  const parsed = parseEdits(JSON.stringify({ edits }), files);
  assert.ok(parsed.status === 'applicable' && parsed.replacements.length === targets.size);
  assert.ok(parsed.replacements.every(([path, text]) => text === targets.get(path)), 'Incorrect trimmed reconstruction');
  return { paths, edits };
}

function report(dir: string, python: string, model: string, trim: boolean) {
  const { data: { tasks } } = calibrationInputs();
  const raw = readFileSync(join(dir, 'requests.jsonl'), 'utf8');
  assert.equal(sha256(raw), original, 'Expected the frozen calibration prompts');
  const requests: ReturnType<typeof request>[] = raw.trimEnd().split('\n').map(line => JSON.parse(line));
  const [header, ...counts] = readFileSync(join(dir, 'counts.jsonl'), 'utf8').trimEnd().split('\n').map(l => JSON.parse(l));
  assert.ok(header.countOnly === true && header.requests === original && counts.length === requests.length);
  const order = tasks.flatMap((task, index) => arms.map(arm => ({
    index, arm, key: sha256(canonicalJson([127, task.id, arm])),
  }))).sort((a, b) => a.key.localeCompare(b.key));
  assert.equal(requests.length, order.length);
  const cache = new Map<string, string>();
  const known = tasks.map(task => renderReference(task, cache, trim));
  const edits = known.map(x => x.edits ? JSON.stringify({ edits: x.edits }) : null);
  const counter = spawnSync(python, ['-B', join(root, 'benchmarks/edit-pilot/reference_count.py'), model], {
    input: JSON.stringify({ requests, counts, edits }), encoding: 'utf8', timeout: 120_000,
  });
  if (counter.error) throw counter.error;
  if (counter.status !== 0) throw new Error('Reference tokenization failed: ' + counter.stderr.slice(-512));
  const { tokens, model: digest, runtime, limit } = JSON.parse(counter.stdout);
  assert.ok(digest === header.model && runtime === header.runtime && limit === 512 && tokens.length === tasks.length);
  const references = known.map(({ edits }, i) => {
    const n = tokens[i];
    assert.ok(edits ? Number.isSafeInteger(n) && n > 0 : n === null);
    return { edits: edits?.length ?? null, tokens: n, fits: n !== null && n < limit };
  });
  const observe = (index: number, arm: string, context: ReturnType<typeof request>['context']) => {
    const { paths, edits } = known[index];
    const shown = new Set(context.map(item => item.path));
    const visible = edits ? visibleEdits(edits, context) : 0;
    return {
      arm, allFiles: paths.every(p => shown.has(p)), anyEdit: visible > 0,
      allEdits: visible === edits?.length, fitsAndVisible: references[index].fits && visible === edits?.length,
    };
  };
  const rows = order.map(({ index, arm }, i) => {
    const { text, context } = requests[i];
    assert.ok(text === tasks[index].task.text && counts[i].request === sha256(JSON.stringify(requests[i])));
    return observe(index, arm, context);
  });
  const locations = locationInputs();
  assert.equal(header.inference, locations.audit.inference);
  for (const { id, arm, body } of locations.rows) {
    rows.push(observe(tasks.findIndex(t => t.id === id), arm, body.context));
  }
  const coverage = [...arms, 'locations'].map(arm => {
    const subset = rows.filter(row => row.arm === arm);
    assert.equal(subset.length, tasks.length);
    return {
      arm, tasks: subset.length, allFiles: subset.filter(r => r.allFiles).length,
      anyEdit: subset.filter(r => r.anyEdit).length, allEdits: subset.filter(r => r.allEdits).length,
      fitsAndVisible: subset.filter(r => r.fitsAndVisible).length,
    };
  });
  // No task text, paths, reference contents, prompts or candidate outputs in this report.
  return {
    ...(trim && { encoding: 'trimmed-edges' }),
    scope: 'calibration', requests: original, locationControl: locations.audit.sha256,
    model: digest, runtime, limit, prompts: requests.length,
    rendered: edits.filter(Boolean).length, fits: references.filter(r => r.fits).length, references, coverage,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const trim = process.argv.length === 6 && process.argv[5] === '--trim';
  assert.ok(process.argv.length === 5 || trim, 'Expected the pilot folder, Python executable, GGUF path and optional --trim');
  console.log(JSON.stringify(report(process.argv[2], process.argv[3], process.argv[4], trim), null, 2));
}
