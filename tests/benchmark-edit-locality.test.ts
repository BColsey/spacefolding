import { canonicalJson, sha256 } from '../benchmarks/input-identity.js';
import { replayChange } from '../benchmarks/edit-pilot/locality-report.js';
import { describe, expect, it } from 'vitest';
import { changedLines, compareChanges } from '../benchmarks/edit-pilot/locality.js';

describe('post-scoring edit locations', () => {
  it('distinguishes pure insertions from edits to the lines on either side', () => {
    const original = 'a\nb\n';
    expect(changedLines(original, 'x\na\nx\nb\nx\n')).toEqual({ sites: new Set([0, 2, 4]), added: 3, removed: 0 });
    expect(changedLines(original, 'a\nx\ny\n')).toEqual({ sites: new Set([3]), added: 2, removed: 1 });
    expect(changedLines(original, '')).toEqual({ sites: new Set([1, 3]), added: 0, removed: 2 });
    expect(changedLines('', 'x')).toEqual({ sites: new Set([0]), added: 1, removed: 0 });
    expect(changedLines(original, original).sites.size).toBe(0);
  });

  it('preserves terminators, prefers equal prefixes, and removes the earlier line on ties', () => {
    expect([...changedLines('a\nb\n', 'a\nb').sites]).toEqual([3]);
    expect([...changedLines('a\nb\n', 'a\r\nb\n').sites]).toEqual([1]);
    expect([...changedLines('a\na\n', 'a\n').sites]).toEqual([3]);
    expect([...changedLines('a\nb\n', 'b\na\n').sites]).toEqual([1, 4]);
  });

  it('agrees with exhaustive common subsequences for short inputs', () => {
    const words = [''];
    for (let k = 0; k < 4; k++) {
      words.push(...words.filter(w => w.length === k).flatMap(w => [w + 'a', w + 'b']));
    }
    const subsets = (s: string) => [...s].reduce((items, c) => items.concat(items.map(p => p + c)), ['']);
    for (const a of words) for (const b of words) {
      const common = Math.max(...subsets(a).filter(s => subsets(b).includes(s)).map(s => s.length));
      const { removed, added, sites } = changedLines(a.replace(/./g, '$&\n'), b.replace(/./g, '$&\n'));
      expect([removed, added]).toEqual([a.length - common, b.length - common]);
      expect([...sites].filter(x => x % 2)).toHaveLength(removed);
      expect(sites.size === 0).toBe(a === b);
    }
  });

  it('distinguishes nearby edits, same-site changes, extra files and identical fixes', () => {
    const original = 'a\nb\nc\nd\ne\n';
    const files = (text: string) => new Map([['a', text]]);
    const base = files(original).set('b', original);
    const reviewed = files(original.slice(2));
    const test = (other: Map<string, string>) => compareChanges(base, reviewed, other);
    expect(test(files(original.replace('d', 'D')))).toMatchObject({ sharedFile: true, nearby: true, sharedSite: false });
    expect(test(files(original.replace('e', 'E')))).toMatchObject({ sharedFile: true, nearby: false });
    expect(test(new Map([['b', original.slice(2)]]))).toMatchObject({ sharedFile: false, nearby: false, sharedSite: false });
    expect(test(files('x\n' + original))).toMatchObject({ nearby: true, sharedSite: false });
    expect(test(files('A\n' + original.slice(2)))).toMatchObject({ sharedSite: true, coversEverySite: true, exact: false });
    expect(test(files(original.slice(2)).set('b', ''))).toMatchObject({ coversEverySite: true, exact: false, removed: 6 });
    expect(test(reviewed)).toMatchObject({ exact: true, removed: 1, referenceRemoved: 1, added: 0, referenceAdded: 0 });
    expect(compareChanges(base, files('').set('b', ''), files(''))).toMatchObject({ sharedSite: true, coversEverySite: false });
  });

  it('rejects missing or unchanged sources and bounds alignment memory', () => {
    const original = new Map([['a', 'x']]);
    const change = new Map([['a', 'y']]);
    expect(() => compareChanges(original, change, original)).toThrow(/changed file/);
    expect(() => compareChanges(original, change, new Map([['other', 'x']]))).toThrow(/changed file/);
    expect(() => changedLines('a\n'.repeat(4000), 'b\n'.repeat(4000))).toThrow(/calibration limit/);
  });
});

describe('matching an answer to its archived score', () => {
  const path = 'src/a.ts';
  const base = new Map([[path, 'a\nb\n']]);
  const changed = [[path, 'A\nb\n']];
  const score = { status: 'judge_passed', paths: [path], changeSha256: sha256(canonicalJson(changed)) };
  const literal = JSON.stringify({ edits: [{ path, before: 'a', after: 'A' }] });

  it('checks the exact graded bytes for both representations', () => {
    const patch = replayChange({ status: 'stop', completion: literal }, score, base);
    expect([...(patch ?? [])]).toEqual(changed);
    const completion = JSON.stringify({ edits: [{ from: 5, to: 5, lines: ['A'] }] });
    const numbered = replayChange({ status: 'stop', completion }, score, base, [{ path, first: 5, lines: ['a\n'] }]);
    expect(numbered).toEqual(patch);
    expect(() => replayChange({ status: 'stop', completion: literal }, { ...score, changeSha256: null }, base))
      .toThrow(/Graded change differs/);
    expect(() => replayChange({ status: 'stop', completion: literal }, { ...score, paths: [] }, base)).toThrow();
  });

  it('keeps non-applicable attempts and rejects mismatched failure reasons', () => {
    const rejected = { status: 'timeout', paths: [], changeSha256: null };
    expect(replayChange({ status: 'timeout', completion: '' }, rejected, base)).toBeNull();
    const invalid = { status: 'stop' as const, completion: '{"edits":[{"from":2,"to":2,"lines":[]}]}' };
    expect(replayChange(invalid, { ...rejected, status: 'invalid_range' }, base, [])).toBeNull();
    expect(() => replayChange(invalid, rejected, base, [])).toThrow(/Inconsistent rejection/);
    expect(() => replayChange({ status: 'stop', completion: '{"edits":[]}' }, score, base)).toThrow(/Inconsistent rejection/);
  });
});
