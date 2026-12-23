import { describe, expect, it } from 'vitest';
import { parseEdits } from '../benchmarks/edit-pilot/edits.ts';
import { literalEdits, numberLines } from '../benchmarks/edit-pilot/line-edits.ts';

const path = 'src/example.ts';
const change = (from: number, to: number, lines: string[] = ['changed']) => ({ from, to, lines });
function apply(source: string, excerpts: string[], edits: unknown[]) {
  const files = new Map([[path, source]]);
  const { blocks } = numberLines(excerpts.map(text => ({ path, text })));
  const result = literalEdits(JSON.stringify({ edits }), blocks, files);
  return 'error' in result ? result.error : parseEdits(result.wire, files);
}

describe('prompt-local line edits', () => {
  it('preserves excerpt text and numbers only source lines across gaps and files', () => {
    const other = 'src/other.ts';
    const { context, count, blocks } = numberLines([
      { path, text: '[…]\n  first\r\n\nlast\n[…]' }, { path: other, text: 'next\n' },
    ]);
    expect(context).toEqual([
      { path, text: '[…]\n1|  first\r\n2|\n3|last\n[…]' }, { path: other, text: '4|next\n' },
    ]);
    expect(count).toBe(4);
    const result = literalEdits(JSON.stringify({ edits: [change(4, 4)] }), blocks, new Map([[other, 'next\n']]));
    expect(result).toEqual({ wire: JSON.stringify({ edits: [{ path: other, before: 'next\n', after: 'changed\n' }] }) });
  });

  it('round-trips every interval with and without a trailing line break, preserving unedited text', () => {
    const original = ['one', '  two', '🤖', '  three', 'four'];
    for (const eol of ['\n', '\r\n']) for (const final of [true, false]) {
      const source = original.join(eol) + (final ? eol : '');
      for (let a = 0; a < original.length; a++) for (let b = a; b < original.length; b++) {
        for (const lines of [[], ['x'], ['  new', '', 'end']]) {
          const before = original.slice(0, a).map(s => s + eol).join('');
          const after = original.slice(b + 1).map((s, i) => s + (final || i + b + 2 < original.length ? eol : '')).join('');
          const insert = lines.length ? lines.join(eol) + (final || b + 1 < original.length ? eol : '') : '';
          const edits = [change(a + 1, b + 1, lines)];
          expect(apply(source, [original.join(eol)], edits)).toMatchObject({
            status: 'applicable', replacements: [[path, before + insert + after]],
          });
        }
      }
    }
  });

  it('uses visible neighboring lines to disambiguate without changing those lines', () => {
    const source = 'one\n  x\ntwo\n  x\nend\n';
    expect(apply(source, ['  x\n'], [change(1, 1)])).toBe('ambiguous');
    expect(apply(source, ['two\n  x\n'], [change(2, 2)])).toMatchObject({
      status: 'applicable', replacements: [[path, 'one\n  x\ntwo\nchanged\nend\n']],
    });
    expect(apply('a\nx\nc\nd\nx\nb\n', ['a\nx\nb\n'], [change(2, 2)])).toBe('ambiguous');
  });

  it('refuses to cross gaps, jump between excerpts, guess missing text or complete partial lines', () => {
    for (const excerpts of [['x\n[…]\ny'], ['x\n', 'y\n']]) {
      expect(apply('x\ny\n', excerpts, [change(1, 2)])).toBe('invalid_range');
    }
    expect(apply('keep\n', ['absent\n'], [change(1, 1)])).toBe('missing_match');
    expect(apply('  foo\n', ['foo\n'], [change(1, 1)])).toBe('missing_match');
    expect(apply('foobar\n', ['foo'], [change(1, 1)])).toBe('missing_match');
    expect(apply('one\ntwo\n', ['one\ntwo\n'], [change(1, 1), change(2, 3)])).toBe('invalid_range');
    for (const edit of [change(0, 1), change(1, 0), change(2, 1), change(2, 2)]) {
      expect(apply('a', ['a'], [edit])).toBe('invalid_range');
    }
  });

  it('keeps ordinary overlap, no-op, missing edit, length and file restrictions in force', () => {
    const source = 'one\ntwo\n';
    const literal = (edits: unknown[]) => apply(source, [source], edits);
    expect(literal([])).toMatchObject({ status: 'no_edit' });
    expect(literal([change(1, 1, ['one'])])).toMatchObject({ status: 'unchanged' });
    expect(literal([change(1, 2), change(2, 2)])).toMatchObject({ status: 'overlap' });
    expect(literal(Array(7).fill(change(1, 1)))).toBe('malformed');
    for (const edit of [null, [], change(1.2, 2), { ...change(1, 1), path },
      change(1, 1, ['\0']), change(1, 1, ['\r']), change(1, 1, ['\n']), change(1, 1, ['\ud800'])]) {
      expect(literal([edit])).toBe('malformed');
    }
    const unsafe = '../unseen.ts';
    const files = new Map([[unsafe, 'one\n']]);
    const { blocks } = numberLines([{ path: unsafe, text: 'one\n' }]);
    const result = literalEdits(JSON.stringify({ edits: [change(1, 1)] }), blocks, files);
    if ('error' in result) throw new Error('Expected a literal representation');
    expect(parseEdits(result.wire, files)).toEqual({ status: 'malformed' });
    for (const wire of ['{', '{}', 'null', '{"edits":[],"x":1}', ' '.repeat(65537)]) {
      expect(literalEdits(wire, [], files)).toEqual({ error: 'malformed' });
    }
  });
});
