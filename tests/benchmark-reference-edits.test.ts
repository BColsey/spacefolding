import { describe, expect, it } from 'vitest';
import { referenceEdits, trimEdit, visibleEdits } from '../benchmarks/edit-pilot/reference-edits.ts';
import { parseEdits } from '../benchmarks/edit-pilot/edits.ts';

const path = 'src/example.ts';
const range = (oldStart: number, oldLines = 1, newStart = oldStart, newLines = oldLines) =>
  ({ path, oldStart, oldLines, newStart, newLines });
function encode(source: string, target: string, hunks: ReturnType<typeof range>[]) {
  return referenceEdits(new Map([[path, source]]), new Map([[path, target]]), hunks);
}

describe('reference edit diagnostic', () => {
  it('trims unchanged code points without splitting Unicode or accepting ambiguous edits', () => {
    const trim = (before: string, after: string, source = before) => trimEdit(source, { path, before, after });
    expect(trim('a😀b', 'a😃b')).toEqual({ path, before: '😀', after: '😃' });
    expect(trim('ab', 'axb')).toEqual({ path, before: 'a', after: 'ax' });
    expect(trim('ab', 'b')).toEqual({ path, before: 'a', after: '' });
    expect(trim('aaa', 'aa')).toEqual({ path, before: 'aaa', after: 'aa' });
    expect(() => trim('aa', 'b', 'aaa')).toThrow();
    expect(() => trim('abc', 'b', 'def')).toThrow();
  });

  it('agrees with exhaustive trimming and reconstructs the same file, including JSON escapes', () => {
    const edges = ['', 'aaa', 'b', '"', '\\', '\r\n', '🌏', '猫'];
    const changes = [['', 'b'], ['aaa', ''], ['a', 'ba'], ['🔥', '🎉'], ['aba', 'bab']];
    const size = (value: object) => Buffer.byteLength(JSON.stringify(value));
    let checks = 0;
    for (const prefix of edges) for (const suffix of edges) for (const [from, to] of changes) {
      const before = prefix + from + suffix, after = prefix + to + suffix;
      const rest = '|' + prefix + '|' + suffix, source = before + rest;
      if (!before || source.indexOf(before, 1) !== -1) continue;
      const edit = { path, before, after };
      const a = [...before], b = [...after];
      let best = edit;
      // Try every pair independently, with the smallest prefix cut first.
      for (let i = 0; i < a.length; i++) {
        for (let j = i + 1; j <= a.length; j++) {
          const end = b.length - (a.length - j);
          if (end < i || a.slice(0, i).join('') !== b.slice(0, i).join('')
            || a.slice(j).join('') !== b.slice(end).join('')) continue;
          const match = a.slice(i, j).join('');
          if (source.indexOf(match, source.indexOf(match) + 1) !== -1) continue;
          const candidate = { path, before: match, after: b.slice(i, end).join('') };
          if (size(candidate) < size(best)) best = candidate;
        }
      }
      const actual = trimEdit(source, edit);
      expect(actual).toEqual(best);
      const parsed = parseEdits(JSON.stringify({ edits: [actual] }), new Map([[path, source]]));
      expect(parsed).toMatchObject({ status: 'applicable', replacements: [[path, after + rest]] });
      checks++;
    }
    expect(checks).toBeGreaterThan(250);
  });

  it('keeps insertions at both file edges and deletion coordinates exact', () => {
    expect(encode('a\n', 'new\na\n', [range(0, 0, 1, 1)]))
      .toEqual([{ path, before: 'a\n', after: 'new\na\n' }]);
    expect(encode('a\n', 'a\nend\n', [range(1, 0, 2, 1)]))
      .toEqual([{ path, before: 'a\n', after: 'a\nend\n' }]);
    expect(encode('a\nb\n', 'b\n', [range(1, 1, 0, 0)]))
      .toEqual([{ path, before: 'a\n', after: '' }]);
  });

  it('preserves Unicode, CRLF, literal replacement text and missing final newlines', () => {
    expect(encode('π\r\n猫', 'π\r\n$&🌐', [range(2)]))
      .toEqual([{ path, before: '猫', after: '$&🌐' }]);
  });

  it('chooses a unique old-side match and joins changes when it saves bytes', () => {
    expect(encode('one\nx\ntwo\nx\n', 'one\nx\ntwo\ny\n', [range(4)]))
      .toEqual([{ path, before: 'two\nx\n', after: 'two\ny\n' }]);
    expect(encode('a\nb\nc\n', 'A\nb\nC\n', [range(1), range(3)]))
      .toEqual([{ path, before: 'a\nb\nc\n', after: 'A\nb\nC\n' }]);
  });

  it('keeps distant changes separate and never crosses an unreported change', () => {
    const gap = 'a long unchanged line '.repeat(21) + '\n';
    expect(encode('a\n' + gap + 'c\n', 'A\n' + gap + 'C\n', [range(1), range(3)]))
      .toEqual([{ path, before: 'a\n', after: 'A\n' }, { path, before: 'c\n', after: 'C\n' }]);
    expect(() => encode('a\nb\nc\n', 'A\nB\nC\n', [range(1), range(3)])).toThrow(/gap/);
    expect(() => encode('a\nb\n', 'A\nB\n', [range(1)])).toThrow(/tail/);
    expect(() => encode('a\n', 'A\n', [range(2)])).toThrow();
  });

  it('optimizes across files within the six-edit limit and checks the result with the real parser', () => {
    const source = new Map<string, string>(), target = new Map<string, string>();
    const hunks = [];
    for (let i = 1; i <= 7; i++) {
      const file = 'src/' + i + '.ts';
      source.set(file, 'x\n');
      target.set(file, 'z\n');
      hunks.push({ ...range(1), path: file });
      const edits = referenceEdits(source, target, hunks);
      if (i <= 6) {
        expect(edits).toHaveLength(i);
        expect(parseEdits(JSON.stringify({ edits }), source)).toMatchObject({ status: 'applicable', edits: i });
      } else expect(edits).toBeNull();
    }
  });

  it('retains unrepresentable references without treating an empty set as success', () => {
    expect(encode('', 'new\n', [range(0, 0, 1, 1)])).toBeNull();
    expect(encode('a\n', 'b'.repeat(65536), [range(1)])).toBeNull();
    expect(encode('x\n'.repeat(16), 'x\n'.repeat(8) + 'y\n' + 'x\n'.repeat(7), [range(9)])).toBeNull();
  });

  it('requires each anchored string in a single supplied item at the right path', () => {
    const edits = [{ path, before: 'a\nb\n', after: 'fixed\n' }];
    expect(visibleEdits(edits, [{ path, text: 'a\n' }, { path, text: 'b\n' }])).toBe(0);
    expect(visibleEdits(edits, [{ path: 'src/other.ts', text: 'a\nb\n' }])).toBe(0);
    expect(visibleEdits(edits, [{ path, text: 'a\nb\n' }, { path, text: 'a\nb\n' }])).toBe(1);
  });
});
