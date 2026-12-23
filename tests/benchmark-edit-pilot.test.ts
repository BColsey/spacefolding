import { describe, expect, it, vi } from 'vitest';
import type { ContextChunk } from '../src/types/index.js';
import { estimateTokens } from '../src/providers/token-estimator.js';
import { parseEdits } from '../benchmarks/edit-pilot/edits.js';
import { EDIT_PILOT_RUNTIME, isolationArgs, qualify, validateResult } from '../benchmarks/edit-pilot/isolation.js';
import { HISTORICAL_LINE_RUNTIME } from '../benchmarks/edit-pilot/line-control.js';
import { checkControls } from '../benchmarks/edit-pilot/locality-report.js';
import { request } from '../benchmarks/edit-pilot/prepare.js';
import { verifyReceipts } from '../benchmarks/edit-pilot/receipts.js';
import { grade, summarize } from '../benchmarks/edit-pilot/score.js';
import { arms, budget, project, select } from '../benchmarks/edit-pilot/selection.js';
import { calibrationInputs } from '../benchmarks/task-success/replay-calibration.js';
import { VITEST_POLICY_VERSION, VITEST_RUNTIME_VERSION } from '../benchmarks/task-success/vitest-policy.js';

const path = 'src/item.ts';
const files = new Map([[path, 'aaa\n  return 42;\n'], ['src/extra.ts', 'other']]);
const edit = { path, before: '42', after: '73' };
const json = (...edits: unknown[]) => JSON.stringify({ edits });
const answer = {
  index: 0, request: 'a'.repeat(64), prompt: 'b'.repeat(64), input: 20, output: 19,
  completion: json(edit), wallMs: 2, status: 'stop' as const,
};

describe('local edit boundary', () => {
  it('applies adjacent edits to the original bytes without modifying source maps', () => {
    const patch = parseEdits(json(edit, { path, before: 'return ', after: '$&' },
      { path: 'src/extra.ts', before: 'other', after: '' }), files);
    expect(patch).toEqual({
      status: 'applicable', edits: 3, replacements: [[path, 'aaa\n  $&73;\n'], ['src/extra.ts', '']],
    });
    expect(files.get(path)).toBe('aaa\n  return 42;\n');
  });

  it.each([
    ['no_edit', json()], ['malformed', '{'], ['malformed', json(null)], ['malformed', json({ ...edit, cmd: 'x' })],
    ['malformed', json({ ...edit, before: '' })], ['malformed', json({ ...edit, after: '\0' })],
    ['malformed', json({ ...edit, after: '\ud800' })], ['malformed', json(...Array(7).fill(edit))],
    ['missing_file', json({ ...edit, path: 'src/missing.ts' })], ['unchanged', json({ ...edit, after: '42' })],
    ['missing_match', json(edit, { ...edit, before: '73', after: '74' })], ['ambiguous', json({ ...edit, before: 'aa' })],
    ['overlap', json(edit, { ...edit, before: '42;' })],
  ])('fails the entire patch on %s (%#)', (status, input) => {
    expect(parseEdits(input, files)).toEqual({ status });
  });

  it.each(['src/../x.ts', '/src/x.ts', 'src/.git/hook.ts', 'package.json', 'src\\x.ts', 'tests/x.ts'])(
    'refuses %s even when the file is listed', unsafe => {
      expect(parseEdits(json({ ...edit, path: unsafe }), new Map([[unsafe, '42']]))).toEqual({ status: 'malformed' });
    });
});

describe('source-only prompt projection', () => {
  const source = 'import x from "x";\n' + 'filler\n'.repeat(800) + 'return x();\n';
  const original: ContextChunk = {
    id: 'a', path, text: source, tokensEstimate: estimateTokens(source), type: 'code',
    timestamp: 0, childrenIds: [], metadata: {}, source: 'file',
  };
  const packed = (text: string, override = {}) => {
    const chunk = { ...original, text, tokensEstimate: estimateTokens(text), id: 'a__compressed',
      metadata: { compressedFrom: 'a' }, ...override };
    return select('return x', new Map([[path, source]]), new Map([['a', original]]), {
      targetBudget: budget, totalTokens: chunk.tokensEstimate, chunks: [chunk], retrieval: [{ chunkId: 'a' }],
    });
  };

  it('sends no evaluator fields, IDs or scores and keeps unfilled file packs', () => {
    const input = packed('[…]\nreturn x();');
    expect(input.whole).toEqual([]);
    const task = { schemaVersion: 1 as const, id: 'id', text: 'task', judge: 'do not send' };
    const context = input.packed.map(item => ({ ...item, score: 1, goldPatch: 'secret' }));
    const projected = project({ schemaVersion: 1, dryRun: true, task, context: [] }, context);
    expect(request(projected)).toEqual({ text: 'task', context: [{ path, text: '[…]\nreturn x();' }] });
    expect(() => project(projected, [])).toThrow();
  });

  it('rejects fabricated text, partial lines, unknown origins, and path changes', () => {
    expect(() => packed('return secret();')).toThrow();
    expect(() => packed('turn x();')).toThrow();
    expect(() => packed('return x();', { metadata: { compressedFrom: 'other' } })).toThrow();
    expect(() => packed('return x();', { path: 'src/wrong.ts' })).toThrow();
  });
});

const { data, baseline } = calibrationInputs();
const task = data.tasks[0];
const prior = baseline.tasks[0];
function mock(index = 1) {
  const { outcome, reasonCode, vitestSummary } = prior.controls[index].judge!;
  if (outcome === 'invalid' || (reasonCode !== 'judge_passed' && reasonCode !== 'judge_tests_failed')) {
    throw new Error('Expected an executed calibration control');
  }
  const summary = { ...structuredClone(vitestSummary!), policyVersion: VITEST_POLICY_VERSION, vitestVersion: VITEST_RUNTIME_VERSION };
  return { outcome, reasonCode, summary, wallMs: 1 };
}

describe('isolated scoring', () => {
  it('pins the image, drops privileges and provides neither mounts nor network access', () => {
    expect(() => isolationArgs('example:latest', 'trial')).toThrow();
    const args = isolationArgs('sha256:' + '1'.repeat(64), 'trial');
    expect(args).toEqual(expect.arrayContaining(['--network=none', '--pull=never', '--read-only', '--cap-drop=ALL',
      '--security-opt=no-new-privileges', '--memory=1g', '--pids-limit=96', '--user=1000:1000']));
    expect(args.some(arg => /^(?:-v|--mount|--volume|--privileged|--env)/.test(arg))).toBe(false);
  });

  it('replays the five expected controls and stops on a changed test event', () => {
    let index = 0;
    expect(qualify(task, prior, () => mock(index++))).toHaveLength(5);
    const bad = mock(0);
    bad.summary.eventDigest = '0'.repeat(64);
    expect(() => qualify(task, prior, () => bad)).toThrow();
  });

  it.each([EDIT_PILOT_RUNTIME, HISTORICAL_LINE_RUNTIME])('checks all recorded controls under one judge (%s)', runtime => {
    let index = 0;
    const checked = qualify(task, prior, () => mock(index++));
    for (const row of checked) row.summary!.runtimeSha256 = runtime;
    const judge = { runtime, image: 'sha256:' + 'a'.repeat(64) };
    const log = { ...judge, controls: [{ id: task.id, checked }] };
    const check = () => checkControls([task], [prior], log, judge);
    expect(check()).toEqual(judge);
    expect(() => checkControls([task], [prior], { ...log, runtime: '0'.repeat(64) })).toThrow(/Unknown judge/);
    expect(() => checkControls([task], [prior], log, { ...judge, image: 'sha256:' + 'b'.repeat(64) }))
      .toThrow(/changed between groups/);
    checked[3].summary!.eventDigest = '0'.repeat(64);
    expect(check).toThrow();
    checked.pop();
    expect(check).toThrow();
  });

  it('does not execute an incomplete edit or count an error, mismatched event, or failed test as a pass', () => {
    const gold = mock();
    const run = vi.fn(() => gold);
    for (const status of ['timeout', 'length', 'error', 'over_limit'] as const) {
      expect(grade({ ...answer, status }, files, gold.summary, run)).toMatchObject({ success: false, status });
    }
    expect(grade({ ...answer, completion: json() }, files, gold.summary, run).status).toBe('no_edit');
    expect(run).not.toHaveBeenCalled();
    expect(grade(answer, files, gold.summary, run).success).toBe(true);
    expect(run).toHaveBeenCalledWith({ replacements: [[path, 'aaa\n  return 73;\n']] });
    expect(grade(answer, files, gold.summary, () => mock(0)).success).toBe(false);
    const forged = mock();
    forged.summary.eventDigest = '1'.repeat(64);
    expect(grade(answer, files, gold.summary, () => forged)).toMatchObject({ success: false, status: 'event_mismatch' });
    forged.summary.runtimeSha256 = '2'.repeat(64);
    expect(() => grade(answer, files, gold.summary, () => forged)).toThrow();
    expect(grade(answer, files, gold.summary, () => { throw new Error('container_timeout'); }).status).toBe('container_timeout');
  });

  it('requires a live summary for each pass and checks the declared test paths', () => {
    if (task.judge.kind !== 'vitest') throw new Error('Expected Vitest');
    const trial = { judge: task.judge, execution: task.execution, change: { control: null }, files: [] };
    const gold = mock();
    const pass = { outcome: 'pass', reasonCode: 'judge_passed' };
    expect(() => validateResult(pass, trial)).toThrow();
    expect(validateResult({ ...pass, vitestSummary: gold.summary }, trial).outcome).toBe('pass');
    gold.summary.files[0].path = 'other.test.ts';
    expect(() => validateResult({ ...pass, vitestSummary: gold.summary }, trial)).toThrow();
  });
});

describe('paired accounting', () => {
  it('ties ordered responses to the exact prompt, model, and tokenizer preflight', () => {
    const experiment = {
      rows: [{ id: 'one', arm: 'text', request: answer.request, body: { context: [] } }],
      audit: { sha256: 'requests', inference: 'adapter' },
    };
    const log = (countOnly: boolean, overrides = {}, engine?: string) => [
      JSON.stringify({ countOnly, count: 1, requests: 'requests', inference: 'adapter', engine,
        model: '509287f78cb4d4cf6b3843734733b914b2c158e43e22a7f4bf5e963800894d3c', runtime: '0.3.38' }),
      JSON.stringify(countOnly ? { ...answer, output: 0, status: 'count', completion: '', wallMs: 0 } : { ...answer, ...overrides }),
    ].join('\n') + '\n';
    const check = (text: string) => verifyReceipts(experiment, log(true), text);
    expect(check(log(false)).rows).toEqual([answer]);
    expect(() => check(log(false, {}, 'other'))).toThrow(/Engine changed/);
    const pinned = { ...experiment, audit: { ...experiment.audit, engine: 'pinned' } };
    expect(() => verifyReceipts(pinned, log(true, {}, 'other'), log(false, {}, 'pinned'))).toThrow(/Unexpected inference/);
    expect(() => verifyReceipts(pinned, log(true, {}, 'pinned'), log(false))).toThrow(/Unexpected inference/);
    expect(verifyReceipts(pinned, log(true, {}, 'pinned'), log(false, {}, 'pinned')).rows).toEqual([answer]);
    for (const overrides of [{ index: 1 }, { input: 21 }, { prompt: 'd'.repeat(64) }, { output: 513 },
      { status: 'count' }, { request: 'other' }, { wallMs: -1 }]) {
      expect(() => check(log(false, overrides))).toThrow();
    }
    expect(() => check(log(false).slice(0, -1))).toThrow();
    expect(() => check(log(false) + log(false))).toThrow();
  });

  it('keeps misses in both denominators and rejects duplicate or absent arms', () => {
    const rows = ['a', 'b'].flatMap(id => arms.map(arm => ({
      id, arm, items: 0, input: 100, output: 0, wallMs: 0, paths: [], edits: 0, prompt: 'x',
      judge: null, changeSha256: null, status: 'no_edit' as const, regions: 0, unrelated: [],
      success: arm === 'structural' ? id === 'a' : id === 'b',
    })));
    expect(summarize(rows)[0]).toMatchObject({ tasks: 2, gained: 1, lost: 1, input: 200, empty: 2 });
    expect(() => summarize(rows.slice(1))).toThrow();
    expect(() => summarize([...rows.slice(1), rows.at(-1)!])).toThrow();
  });
});
