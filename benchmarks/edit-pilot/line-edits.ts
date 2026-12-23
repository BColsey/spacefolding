/** Benchmark-only edit interface. Never pass file contents to the model beyond the original excerpts. */
type Item = { path: string; text: string };
type Block = { path: string; first: number; lines: string[] };
type Edit = { path: string; before: string; after: string };
type Reject = { error: 'malformed' | 'invalid_range' | 'missing_match' | 'ambiguous' };

/** IDs are prompt-local. Keep visible gaps unnumbered and prohibit edits across them. */
export function numberLines(items: readonly Item[]) {
  const blocks: Block[] = [];
  let count = 0;
  const context = items.map(({ path, text }) => {
    let block: Block | undefined;
    const numbered = (text.match(/[^\n]*\n|[^\n]+$/g) ?? []).map(line => {
      if (/^\[…\](?:\r?\n)?$/.test(line)) {
        block = undefined;
        return line;
      }
      if (!block) {
        block = { path, first: count + 1, lines: [] };
        blocks.push(block);
      }
      block.lines.push(line);
      return ++count + '|' + line;
    });
    return { path, text: numbered.join('') };
  });
  return { context, blocks, count };
}

// Extra visible lines may disambiguate a repeated match. Never move the requested range.
// Reject contradictory witnesses, including a repeated import and a disjoint body.
function anchor(source: string, block: Block, from: number, to: number, replacement: string[]): Edit | Reject {
  const { path, lines } = block;
  const selected = lines.slice(from, to + 1).join('');
  let best: Edit | undefined, position: number | undefined;
  let ambiguous = false;
  for (let left = from; left >= Math.max(0, from - 3); left--) {
    const prefix = lines.slice(left, from).join('');
    for (let right = to; right <= Math.min(lines.length - 1, to + 3); right++) {
      const suffix = lines.slice(to + 1, right + 1).join('');
      const raw = prefix + selected + suffix;
      const start = source.indexOf(raw);
      if (start < 0) continue;
      if (source.indexOf(raw, start + 1) !== -1) { ambiguous = true; continue; }
      if (start > 0 && source[start - 1] !== '\n') continue;
      // A displayed last line can lack its terminator, but cannot stop mid-line.
      const end = start + raw.length;
      const terminator = raw.endsWith('\n') || end === source.length ? ''
        : source.startsWith('\r\n', end) ? '\r\n' : source[end] === '\n' ? '\n' : null;
      if (terminator === null) continue;
      const at = start + prefix.length;
      if (position !== undefined && position !== at) return { error: 'ambiguous' };
      position = at;
      const before = raw + terminator;
      if (best && before.length >= best.before.length) continue;
      const last = suffix ? selected : selected + terminator;
      // At EOF a single unterminated line has no separator of its own.
      const eol = last.match(/\r?\n/)?.[0] ?? (source.slice(at - 2, at) === '\r\n' ? '\r\n' : '\n');
      const inserted = replacement.length ? replacement.join(eol) + (last.endsWith('\n') ? eol : '') : '';
      const after = prefix + inserted + (suffix ? suffix + terminator : '');
      best = { path, before, after };
    }
  }
  return best ?? { error: ambiguous ? 'ambiguous' : 'missing_match' };
}

/** Compile ranges to the original literal format. The ordinary parser still checks
 * file eligibility, exact matches, overlap and unchanged output before any judge runs. */
export function literalEdits(
  completion: string, blocks: readonly Block[], files: ReadonlyMap<string, string>,
): { wire: string } | Reject {
  if (Buffer.byteLength(completion) > 64 * 1024) return { error: 'malformed' };
  let parsed;
  try { parsed = JSON.parse(completion); } catch { return { error: 'malformed' }; }
  if (!Array.isArray(parsed?.edits) || Object.keys(parsed).length !== 1 || parsed.edits.length > 6) {
    return { error: 'malformed' };
  }
  const edits: Edit[] = [];
  for (const edit of parsed.edits) {
    if (!edit || Object.keys(edit).length !== 3 || !Number.isSafeInteger(edit.from) || !Number.isSafeInteger(edit.to)
      || !Array.isArray(edit.lines) || !edit.lines.every((line: unknown) =>
        typeof line === 'string' && !/[\r\n\0]/.test(line) && Buffer.from(line).toString() === line)) {
      return { error: 'malformed' };
    }
    const { from, to, lines } = edit;
    const block = blocks.find(b => b.first <= from && to < b.first + b.lines.length);
    if (from > to || !block) return { error: 'invalid_range' };
    const source = files.get(block.path);
    if (source === undefined) return { error: 'missing_match' };
    const anchored = anchor(source, block, from - block.first, to - block.first, lines);
    if ('error' in anchored) return anchored;
    edits.push(anchored);
  }
  return { wire: JSON.stringify({ edits }) };
}
