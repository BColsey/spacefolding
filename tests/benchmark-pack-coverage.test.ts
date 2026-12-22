import { describe, expect, it } from 'vitest';
import { annotatedRegions, coveredRegions, editRegions, evidenceTargets, measurePack, prefixControl, selectWholeFiles, summarize } from '../benchmarks/pack-coverage.js';
import { checkRows, compareRows } from '../benchmarks/compare-pack-coverage.js';
import { estimateTokens } from '../src/providers/token-estimator.js';
import type { ContextChunk } from '../src/types/index.js';

const path = 'src/app.ts';
const text = 'first line\n' + 'filler\n'.repeat(10) + '  return foo();\n}';
const source = new Map([[path, text]]);
const hunk = { path, oldStart: 12, oldLines: 2, newStart: 12, newLines: 3 };
const regions = editRegions(source, [hunk]);
const targets = evidenceTargets(source, regions);
const original: ContextChunk = {
  id: 'a', path, text, type: 'code', source: 'file', timestamp: 0, childrenIds: [], metadata: {},
  tokensEstimate: estimateTokens(text),
};
const originals = new Map([[original.id, original]]);

function excerpt(text: string): ContextChunk {
  return { ...original, id: 'a__compressed', text, metadata: { compressedFrom: 'a' }, tokensEstimate: estimateTokens(text) };
}

function pack(...chunks: ContextChunk[]): Parameters<typeof measurePack>[2] {
  return {
    chunks, targetBudget: 100, hardBudget: 100, totalTokens: chunks.reduce((n, c) => n + c.tokensEstimate, 0),
    retrieval: [{ chunkId: 'a', score: 1, sources: ['fts'], reasons: [] }],
  };
}

describe('paired pack reports', () => {
  const win = measurePack(targets, originals, pack(excerpt('[…]\n' + regions[0].text)));
  const miss = measurePack(targets, originals, pack());
  const matrix = (['structural', 'text'] as const).flatMap(strategy =>
    [512, 1024, 2048, 4096].map(budget => ({
      id: 'issue', strategy, budget, regions: 1, ...structuredClone(win),
    })));

  it('counts a task once, including zero-target issues, and reproduces the paired interval', () => {
    const row = matrix[0];
    const rows = [row, { ...row, ...miss, id: 'zero', regions: 0 }];
    const result = compareRows(rows);
    expect(result).toMatchObject({
      tasks: 2, regions: 1, winsVsPrefix: 1, lossesVsPrefix: 0, taskHitRateVsPrefix: { mean: 0.5, low: 0, high: 1 },
    });
    expect(compareRows(rows)).toEqual(result);
    expect(() => compareRows([])).toThrow(/No observations/);
  });

  it('checks every strategy and budget before combining repositories', () => {
    expect(checkRows(matrix, ['issue'])).toHaveLength(8);
    expect(() => checkRows(matrix.slice(1), ['issue'])).toThrow(/Incomplete/);
    expect(() => checkRows(matrix, ['issue', 'issue'])).toThrow(/duplicate/);
    expect(() => checkRows(matrix, ['another'])).toThrow(/Unpaired/);
    for (const change of [
      { id: 'another' }, { budget: 1024 }, { poolSha256: 'changed' }, { pool: [] }, { regions: 2 },
      { tokens: -1 }, { tokens: 513 }, { prefixTokens: 513 }, { packed: [0, 0] }, { packed: [1] },
      { fileTokens: 513 }, { rankedFiles: [1] },
      { lines: { ...win.lines, whole: 10 } },
    ]) {
      const altered = [{ ...matrix[0], ...change }, ...matrix.slice(1)];
      expect(() => checkRows(altered, ['issue'])).toThrow();
    }
  });
});

describe('pre-fix region coverage', () => {
  it('counts each aligned annotation once and accounts for every other annotation', () => {
    const path = 'django/utils/example.py';
    const file = 'class Example:\n    pass\n\nclass Other:\n    pass\n';
    const selected = annotatedRegions(new Map([[path, file]]), [
      { path, text: 'class Example:\n    pass\n' }, { path, text: 'class Example:\n    pass' },
      { path, text: '    pass' }, { path, text: 'pass' }, { path, text: 'stale body' },
      { path: 'tests/test_example.py', text: 'anything' }, { path: 'django/no.py', text: 'anything' },
    ], 'django/django');
    expect(selected).toEqual({
      regions: [{ path, text: 'class Example:\n    pass' }],
      numbered: 0,
      excluded: { outsideScope: 1, missingFile: 1, unaligned: 3, duplicate: 1 },
    });
  });

  it.each([
    ['cli/cli', 'pkg/auth.go', 'pkg/auth_test.go'],
    ['clap-rs/clap', 'clap_derive/src/lib.rs', 'clap_derive/tests/basic.rs'],
    ['vuejs/core', 'packages/reactivity/src/index.ts', 'packages/reactivity/__tests__/index.ts'],
  ] as const)('uses the same %s scope for annotated and indexed code', (project, path, excluded) => {
    const files = new Map([[path, text], [excluded, text]]);
    const contexts = [path, excluded, '/' + path, '../' + path, path + '/../' + path].map(path => ({ path, text }));
    const result = annotatedRegions(files, contexts, project);
    expect(result.regions).toEqual([{ path, text }]);
    expect(result.excluded.outsideScope).toBe(4);
  });

  it('accepts numbered tool output only after exact realignment, including indentation', () => {
    const path = 'pkg/example.go';
    const source = 'package example\n\nfunc check() {\n\treturn\n}\n';
    const numbered = '3\tfunc check() {\n4\t\treturn\n5\t}\n6';
    const result = annotatedRegions(new Map([[path, source]]), [
      { path, text: numbered }, { path, text: 'func check() {\n\treturn\n}' },
      { path, text: '3\tfunc check() {\n5\t\treturn' },
      { path, text: '3\tfunc check() {\n4\treturn' },
      { path, text: numbered + '\nextra metadata' },
      { path, text: '4\t\treturn' },
    ], 'cli/cli');
    expect(result).toMatchObject({
      regions: [{ path, text: 'func check() {\n\treturn\n}' }], numbered: 1,
      excluded: { unaligned: 4, duplicate: 1 },
    });
  });

  it('measures partial evidence using only unique complete lines, deduplicated across regions and chunks', () => {
    const body = 'first\n  needle\n}\n\nother\n}\n[…]';
    const annotations = [{ path, text: body }, { path, text: '  needle\n}' }];
    const targets = evidenceTargets(new Map([[path, body]]), annotations);
    expect(targets.lines).toBe(3);
    expect(targets.count([{ path, text: '  needle\n}' }, { path, text: '  needle\n}\n' }])).toBe(1);
    expect(targets.count([{ path, text: 'needle\nother half' }, { path: 'wrong', text: body }])).toBe(0);
    expect(targets.count([{ path, text: body }])).toBe(3);
    expect(evidenceTargets(new Map(), []).count([{ path, text: body }])).toBe(0);
  });

  it('matches only a complete run of lines in one block at the original path', () => {
    expect(regions).toEqual([{ path, text: '  return foo();\n}' }]);
    expect(coveredRegions(regions, [original])).toEqual([0]);
    expect(coveredRegions(regions, [
      { path: 'other/app.ts', text },
      { path, text: 'x' + regions[0].text },
      { path, text: regions[0].text + 'x' },
      { path, text: '  return foo();' },
      { path, text: '}' },
    ])).toEqual([]);
  });

  it.each([{ path: '../other' }, { oldStart: 0 }, { oldLines: 0 }, { oldStart: 1.5 }, { oldLines: NaN },
    { oldLines: 3 }, { oldStart: 2, oldLines: 1 }])('rejects invalid or ambiguous targets %j', changes => {
    expect(() => editRegions(source, [{ ...hunk, ...changes }])).toThrow(/pre-fix region/);
  });

  it('gives the prefix control the same allowance, without partial lines', () => {
    expect(prefixControl('abcd\nefg', 1)).toBe('abcd');
    expect(prefixControl('abcde\nfg', 1)).toBe('');
    expect(prefixControl('abcd\nefg', 2)).toBe('abcd\nefg');
    const result = measurePack(targets, originals, pack(excerpt('[…]\n' + regions[0].text)));
    expect(result).toMatchObject({ pool: [0], whole: [], prefix: [], packed: [0], wholeTokens: 0 });
    expect(result.lines).toEqual({ eligible: 2, pool: 2, rankedFiles: 2, whole: 0, prefix: 0, packed: 2 });
    expect(result.prefixTokens).toBeLessThanOrEqual(result.tokens);
    const whole = measurePack(targets, originals, pack(original));
    expect(whole).toMatchObject({ whole: [0], prefix: [0], packed: [0], poolSha256: result.poolSha256 });
    expect(whole.contentSha256).not.toBe(result.contentSha256);
  });

  it('buys whole files in rank order, skipping oversized files and charging repeated paths once', () => {
    const files = new Map([['big', '0'.repeat(19)], ['a', 'abcd'], ['b', '12345'], ['c', 'z']]);
    const pool = ['big', 'a', 'a', 'b', 'c'].map(path => ({ ...original, path }));
    expect(selectWholeFiles(files, pool, 3)).toEqual({
      selected: [{ path: 'a', text: 'abcd' }, { path: 'b', text: '12345' }], tokens: 3,
    });
    expect(selectWholeFiles(files, pool, 2).selected.map(f => f.path)).toEqual(['a', 'c']);
    expect(selectWholeFiles(files, pool, 0).selected).toHaveLength(0);
    expect(() => selectWholeFiles(files, [original], 100)).toThrow(/snapshot/);
  });

  it('allows a full file to recover evidence outside the retrieved segment', () => {
    const fragment = { ...original, text: 'first line', tokensEstimate: 3 };
    const map = new Map([[fragment.id, fragment]]);
    const result = measurePack(targets, map, pack(fragment));
    expect(result).toMatchObject({ pool: [], packed: [], rankedFiles: [0], fileCount: 1, fileTokens: estimateTokens(text) });
    expect(result.lines).toMatchObject({ pool: 0, rankedFiles: 2 });
    const small = measurePack(targets, map, { ...pack(fragment), targetBudget: 3 });
    expect(small).toMatchObject({ rankedFiles: [], fileCount: 0, fileTokens: 0 });
  });

  it('denies credit to references and query echoes, and retains losses and empty packs', () => {
    const initial = editRegions(source, [{ ...hunk, oldStart: 1, oldLines: 1 }]);
    const echo = measurePack(evidenceTargets(source, initial), originals, pack(excerpt('Task: query\nfirst line\nFrom 1 chunks.')));
    expect(echo).toMatchObject({ pool: [0], whole: [], prefix: [0], packed: [] });
    const empty = measurePack(evidenceTargets(source, initial), originals, pack());
    const rows = [echo, empty].map((entry, i) => ({
      id: String(i), strategy: 'text' as const, budget: 100, regions: 1, ...entry,
    }));
    expect(summarize(rows)).toMatchObject({ tasks: 2, regions: 2, tasksWithHit: 0, lossesVsPrefix: 1 });
  });

  it('rejects unbound or mutated chunks, duplicate selections and miscounted budgets', () => {
    for (const invalid of [
      pack({ ...original, path: 'wrong.ts' }), pack({ ...original, text: text.toUpperCase() }),
      pack(original, excerpt('[…]\n}')), pack({ ...original, tokensEstimate: 1 }),
      { ...pack(original), retrieval: [] }, { ...pack(original), totalTokens: 0 },
      { ...pack(original), targetBudget: 1 }, { ...pack(original), hardBudget: 1 },
      { ...pack(), retrieval: [{ ...pack().retrieval[0], chunkId: 'missing' }] },
    ]) expect(() => measurePack(targets, originals, invalid)).toThrow();
  });
});
