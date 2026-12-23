/** Evaluator only. Describe one literal rendering of a known fix independently of every context arm. */
import assert from 'node:assert/strict';
import type { TaskPatchHunk } from '../task-success/types.js';
import { parseEdits } from './edits.js';

type Edit = { path: string; before: string; after: string };
type Choice = { edit: Edit; bytes: number; start: number; end: number; next: number };
type Plan = { edits: Edit[]; bytes: number };

// Slice by UTF-16 offset, but measure the escaped UTF-8 bytes of each whole code point.
function sharedCuts(a: string[], b: string[]) {
  const cuts = [{ offset: 0, bytes: 0 }];
  let offset = 0, bytes = 0;
  for (let i = 0; i < a.length && a[i] === b[i]; i++) {
    offset += a[i].length;
    bytes += Buffer.byteLength(JSON.stringify(a[i])) - 2;
    cuts.push({ offset, bytes });
  }
  return cuts;
}

/** Minimize JSON bytes for one existing edit by dropping matching edges.
 * Keep the original match unique, including overlapping occurrences. */
export function trimEdit(source: string, edit: Edit): Edit {
  const { before, after } = edit;
  const start = source.indexOf(before);
  assert.ok(before && start >= 0 && source.indexOf(before, start + 1) === -1);
  const a = [...before], b = [...after];
  const left = sharedCuts(a, b);
  const right = sharedCuts(a.reverse(), b.reverse());
  const valid = (prefix: number, suffix: number) => {
    if (prefix + suffix >= before.length || prefix + suffix > after.length) return false;
    const match = before.slice(prefix, before.length - suffix);
    const pos = start + prefix;
    return source.indexOf(match) === pos && source.indexOf(match, pos + 1) < 0;
  };
  let prefix = left[0], suffix = right[0], j = right.length - 1;
  // A substring of an ambiguous match is still ambiguous. As the prefix cut
  // grows, the largest valid suffix cut can only shrink. Prefer less prefix on ties.
  for (const candidate of left) {
    while (j >= 0 && !valid(candidate.offset, right[j].offset)) j--;
    if (j < 0) break;
    if (candidate.bytes + right[j].bytes > prefix.bytes + suffix.bytes) {
      prefix = candidate;
      suffix = right[j];
    }
  }
  const cut = (text: string) => text.slice(prefix.offset, text.length - suffix.offset);
  return { path: edit.path, before: cut(before), after: cut(after) };
}

function lines(text: string) {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

// An empty side in a unified diff names the preceding line, including zero at BOF.
function offset(start: number, count: number) {
  return count ? start - 1 : start;
}

function choices(path: string, source: string, target: string, hunks: TaskPatchHunk[], base: number) {
  const old = lines(source);
  const fixed = lines(target);
  const ranges = hunks.map(h => {
    const left = offset(h.oldStart, h.oldLines);
    const right = offset(h.newStart, h.newLines);
    return { left, right, oldEnd: left + h.oldLines, newEnd: right + h.newLines };
  });
  // Changes come from a zero-context diff. Check both sides, including the unchanged gaps.
  let a = 0, b = 0;
  for (const r of ranges) {
    assert.ok(a <= r.left && b <= r.right && r.oldEnd <= old.length && r.newEnd <= fixed.length);
    assert.ok(old.slice(a, r.left).join('') === fixed.slice(b, r.right).join(''), 'Unexpected gap');
    a = r.oldEnd;
    b = r.newEnd;
  }
  assert.ok(old.slice(a).join('') === fixed.slice(b).join(''), 'Unexpected tail');

  return ranges.map((first, i) => {
    const options: Choice[] = [];
    // Group consecutive changes when the savings justify copying the intervening lines.
    for (let j = i; j < ranges.length; j++) {
      const last = ranges[j];
      const left = Math.min(3, first.left - (ranges[i - 1]?.oldEnd ?? 0));
      const right = Math.min(3, (ranges[j + 1]?.left ?? old.length) - last.oldEnd);
      for (let prefix = 0; prefix <= left; prefix++) {
        for (let suffix = 0; suffix <= right; suffix++) {
          const start = first.left - prefix, end = last.oldEnd + suffix;
          const before = old.slice(start, end).join('');
          if (!before || source.indexOf(before, source.indexOf(before) + 1) !== -1) continue;
          const after = fixed.slice(first.right - prefix, last.newEnd + suffix).join('');
          const edit = { path, before, after };
          // Account for one separator per edit. The outer wrapper is constant.
          options.push({ edit, bytes: Buffer.byteLength(JSON.stringify(edit)) + 1, start, end, next: base + j + 1 });
          break; // More trailing context only costs bytes and leaves less room for the next anchor.
        }
      }
    }
    return options;
  });
}

/** Minimize compact JSON bytes within this whole-line search space. This is
 * neither a minimum-token encoding nor a lower bound on other correct fixes. */
export function referenceEdits(
  files: ReadonlyMap<string, string>, targets: ReadonlyMap<string, string>, hunks: TaskPatchHunk[],
): Edit[] | null {
  const options: Choice[][] = [];
  for (const [path, target] of targets) {
    const source = files.get(path);
    assert.ok(source !== undefined && typeof target === 'string' && source !== target);
    const parts = hunks.filter(h => h.path === path);
    assert.ok(parts.length);
    options.push(...choices(path, source, target, parts, options.length));
  }
  assert.ok(options.length > 0 && options.length === hunks.length);
  const memo = new Map<string, Plan | null>();
  function best(index: number, minLine: number, remaining: number): Plan | null {
    if (index === options.length) return { edits: [], bytes: 0 };
    if (!remaining) return null;
    const key = [index, minLine, remaining].join(',');
    if (memo.has(key)) return memo.get(key)!;
    let result: Plan | null = null;
    for (const { next, start, end, edit, bytes } of options[index]) {
      if (start < minLine || (result && bytes >= result.bytes)) continue;
      const sameFile = options[next]?.[0]?.edit.path === edit.path;
      const tail = best(next, sameFile ? end : 0, remaining - 1);
      if (tail && (!result || bytes + tail.bytes < result.bytes)) {
        result = { edits: [edit, ...tail.edits], bytes: bytes + tail.bytes };
      }
    }
    memo.set(key, result);
    return result;
  }
  const plan = best(0, 0, 6);
  if (!plan) return null;
  const wire = JSON.stringify({ edits: plan.edits });
  if (Buffer.byteLength(wire) > 64 * 1024) return null;
  const parsed = parseEdits(wire, files);
  assert.ok(parsed.status === 'applicable' && parsed.replacements.length === targets.size);
  assert.ok(parsed.replacements.every(([path, text]) => text === targets.get(path)), 'Incorrect reference reconstruction');
  return plan.edits;
}

/** Count literal matches in individual excerpts. Joining disjoint items could fabricate an anchor. */
export function visibleEdits(edits: Edit[], context: { path: string; text: string }[]) {
  return edits.filter(edit => context.some(item => item.path === edit.path && item.text.includes(edit.before))).length;
}
