import { splitIdentifier } from '../providers/structural-indexer.js';
import { characterBudget, estimateTokens } from '../providers/token-estimator.js';
import type { CodeSymbol, ContextChunk } from '../types/index.js';
import type { BudgetResult } from './budget.js';
import { expandQuery } from './query-planner.js';

const CLIP = '[…]';
const MARKER = CLIP.length + 1; // Including the newline.

/** @internal Avoid spending the allowance on tiny follow-on fragments. */
export const MIN_EXCERPT_TOKENS = 64;

type Definition = Pick<CodeSymbol, 'name' | 'startLine' | 'endLine'>;

function render(lines: string[], start: number, end: number): string {
  const body = lines.slice(start, end).join('\n');
  return (start ? CLIP + '\n' : '') + body + (end < lines.length ? '\n' + CLIP : '');
}

/** @internal Start with the complete indexed definition. Leave ordinary
 * selection in charge when the range is unusable or cannot fit. */
export function definitionExcerpt(
  text: string,
  { name, startLine, endLine }: Definition,
  allowance: number,
  { current = '', siblings = [], limit = allowance, language, requireDedent = false, locate = false }: {
    current?: string;
    siblings?: string[];
    limit?: number;
    language?: string;
    requireDedent?: boolean;
    locate?: boolean;
  } = {},
): string | null {
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine)
    || startLine < 1 || endLine <= startLine) return null;
  const lines = text.split('\n');
  let start = startLine - 1, end = endLine;
  if (end > lines.length) return null;
  // Parsers disagree on whether attached attributes belong to a function.
  // Check the actual signature and keep the prefix in either case.
  const prefix = language === 'rust' ? /^\s*(?:\/\/|#\[.*\]\s*$)/
    : language === 'java' ? /^\s*@[\w.]+(?:\(.*\))?\s*$/ : null;
  let signature = start;
  if (prefix) {
    while (signature < end && prefix.test(lines[signature])) signature++;
    // Previously indexed Rust chunks can have a blank segment separator.
    let prior = start - 1;
    if (language === 'rust' && prior > 0 && !lines[prior].trim()) prior--;
    for (let i = prior; i >= 0 && prefix.test(lines[i]); i--) {
      // Include ordinary Rust comments only between documentation and code.
      if (language === 'java' || /^\s*(?:\/\/\/(?!\/)|#\[)/.test(lines[i])) start = i;
    }
  }
  if (signature >= end || !lines[signature].match(/[A-Za-z_$][\w$]*/g)?.includes(name)) return null;
  // A Python block at the edge of a non-final split may continue in the
  // next chunk. Don't spend other excerpts on an unconfirmed ending.
  if (requireDedent && !lines.slice(end).some(line => line.trim())) return null;
  const body = lines.slice(start, end).join('\n');
  // A fallback parser can end a range early at a brace in a type annotation.
  // Never shift a window that already contains all the indexed lines.
  if (current.includes(body) || siblings.some(excerpt => excerpt.includes(body))) return null;

  // The original excerpt may also include a call to the same function.
  // Keep those lines in the new window, including any intervening source.
  const lower = name.toLowerCase();
  const mentions = new Set(current.split('\n').filter(line => line.toLowerCase().includes(lower)));
  if (mentions.size) {
    let first = 0, last = lines.length;
    if (locate) {
      // A call line can also occur outside the displayed passage. Narrow
      // the search only when the complete lines identify one occurrence.
      const visible = current.replace(/^\[…\]\n/, '').replace(/\n\[…\]$/, '');
      const needle = '\n' + visible + '\n';
      const source = '\n' + text + '\n';
      const offset = source.indexOf(needle);
      if (offset >= 0 && offset === source.lastIndexOf(needle)) {
        first = text.slice(0, offset).split('\n').length - 1;
        last = first + visible.split('\n').length;
      }
    }
    for (let i = first; i < last; i++) {
      if (!mentions.has(lines[i])) continue;
      start = Math.min(start, i);
      end = Math.max(end, i + 1);
    }
  }

  // At a file edge, keeping a short line (often the final newline) can
  // cost less than clipping it, even when we need the larger limit.
  const markers = (start ? MARKER : 0) + (end < lines.length ? MARKER : 0);
  let spare = characterBudget(allowance) - markers - (end - start - 1);
  for (let i = start; i < end; i++) spare -= lines[i].length;
  for (;;) {
    let grew = false;
    if (start > 0) {
      const cost = lines[start - 1].length + 1 - (start === 1 ? MARKER : 0);
      if (cost <= Math.max(0, spare)) {
        start--;
        spare -= cost;
        grew = true;
      }
    }
    if (end < lines.length) {
      const cost = lines[end].length + 1 - (end + 1 === lines.length ? MARKER : 0);
      if (cost <= Math.max(0, spare)) {
        end++;
        spare -= cost;
        grew = true;
      }
    }
    if (!grew) break;
  }
  // Allow the definition itself to grow into spare capacity. Additional
  // context on either side is limited to the original allowance.
  const window = render(lines, start, end);
  return window.length <= characterBudget(limit) ? window : null;
}

function clipped(text: string): boolean {
  return text.startsWith(CLIP + '\n') || text.endsWith('\n' + CLIP);
}

// Keep the most text that meets the target. If no window fits, leave
// as much room as possible for the definition and the other excerpts.
function fitMargins(lines: string[], left: number, right: number, target: number): string {
  const offsets = [0];
  for (const line of lines) offsets.push(offsets[offsets.length - 1] + line.length + 1);
  const floor = characterBudget(MIN_EXCERPT_TOKENS - 1);
  const capacity = Math.max(floor, characterBudget(target));
  const n = lines.length;
  const size = (start: number, end: number) =>
    offsets[end] - offsets[start] - 1 + (start ? MARKER : 0) + (end < n ? MARKER : 0);
  let start = 0, end = n, best = size(0, n);
  for (let i = 0, j = right + 1; i <= left; i++) {
    // For interior cuts the first ending over capacity moves only right.
    // Check both edges separately. A marker can cost more than a short line.
    if (i === 1) j = right + 1;
    while (j < n && size(i, j) <= capacity) j++;
    for (const k of [j - 1, j, n]) {
      if (k <= right) continue;
      const length = size(i, k);
      if (length <= floor) continue;
      if (best > capacity ? length < best : length > best && length <= capacity) {
        start = i;
        end = k;
        best = length;
      }
    }
  }
  return render(lines, start, end);
}

// Trim only the outer lines of an existing excerpt. Protect the entire
// span between mentions, or its center if it matched only identifier parts.
function trimMargins(text: string, name: string, target: number, retry: boolean): string {
  const lines = text.split('\n');
  const matches = lines.map(line => line.toLowerCase().includes(name));
  const first = matches.indexOf(true);
  const left = first < 0 ? Math.floor(lines.length / 2) : first;
  const right = first < 0 ? left : matches.lastIndexOf(true);
  if (retry) return fitMargins(lines, left, right, target);
  let start = 0, end = lines.length, size = text.length;
  const capacity = characterBudget(target);
  while (size > capacity && (start < left || end > right + 1)) {
    const before = left - start > end - right - 1;
    const index = before ? start : end - 1;
    const marker = index === 0 || index === lines.length - 1 ? MARKER : 0;
    const next = size - lines[index].length - 1 + marker;
    if (next <= characterBudget(MIN_EXCERPT_TOKENS - 1)) break;
    size = next;
    if (before) start++;
    else end--;
  }
  return render(lines, start, end);
}

/** @internal Plan edits after packing, so every selected item keeps its place.
 * Commit together only if the definition fits with the supporting excerpts. */
export function fitDefinition(
  result: BudgetResult,
  chunks: Map<string, ContextChunk>,
  definition: Definition & { chunkId: string },
): void {
  const { compressed, selected } = result;
  const at = compressed.findIndex(c => c.chunkId === definition.chunkId);
  const source = chunks.get(definition.chunkId);
  if (at < 0 || source?.type !== 'code' || !clipped(compressed[at].summary)) return;
  const current = compressed[at];
  const { splitIndex, splitTotal } = source.metadata;
  const options = {
    current: current.summary,
    siblings: source.parentId
      ? selected.filter(c => c.parentId === source.parentId && c.text !== current.summary).map(c => c.text)
      : [],
    limit: result.budget,
    language: source.language,
    requireDedent: source.language === 'python' && typeof splitIndex === 'number'
      && typeof splitTotal === 'number' && splitIndex + 1 < splitTotal,
  };
  const name = definition.name.toLowerCase();
  // Leave every successful pack alone. If necessary, retry from the
  // original excerpts so a failed trim never constrains the next attempt.
  const plan = (retry: boolean) => {
    const text = definitionExcerpt(source.text, definition, current.tokensEstimate, { ...options, locate: retry });
    if (!text) return;
    const changes = new Map([[at, text]]);
    let total = result.totalTokens + estimateTokens(text) - current.tokensEstimate;
    for (let i = compressed.length - 1; i > at && total > result.budget; i--) {
      const c = compressed[i];
      if (c.tokensEstimate <= MIN_EXCERPT_TOKENS
        || chunks.get(c.chunkId)?.type !== 'code' || !clipped(c.summary)) continue;
      const target = c.tokensEstimate - (total - result.budget);
      const shorter = trimMargins(c.summary, name, target, retry);
      const saved = c.tokensEstimate - estimateTokens(shorter);
      if (saved <= 0) continue;
      total -= saved;
      changes.set(i, shorter);
    }
    if (total <= result.budget) return { changes, total };
  };
  const fitted = plan(false) ?? plan(true);
  if (!fitted) return;
  const { changes, total } = fitted;

  // compressOmitted appends synthetic views in the same order as its report.
  // Never edit the original chunks or their stored token counts.
  const offset = selected.length - compressed.length;
  for (const [index, summary] of changes) {
    const tokensEstimate = estimateTokens(summary);
    Object.assign(compressed[index], { summary, tokensEstimate });
    Object.assign(selected[offset + index], { text: summary, tokensEstimate });
  }
  result.totalTokens = total;
  result.utilization = total / result.budget;
}

function terms(text: string): Set<string> {
  const words = new Set<string>();
  for (const [word] of text.matchAll(/[A-Za-z_$][\w$]*/g)) {
    words.add(word.toLowerCase());
    for (const part of splitIdentifier(word)) words.add(part);
  }
  return words;
}

/**
 * Copy one contiguous range of complete indexed lines. Each query term shares
 * its weight across the lines where it occurs, so repeated boilerplate cannot
 * outweigh a rare identifier just by occurring many times. Prefer windows
 * that leave some context on both sides of the strongest matches.
 */
export function codeExcerpt(query: string, text: string, maxTokens: number, siblings: string[] = []): string | null {
  const capacity = characterBudget(maxTokens);
  if (capacity < 1) return null;
  const queryTerms = new Set(expandQuery([...terms(query)].join(' ')));
  if (!queryTerms.size) return null;
  // A reproducer further down an issue often imports the code under test.
  // Use the opening line to distinguish an import question from a code sample.
  const wantsImports = /\bimport(?:s|ed|ing)?\b/i.test(query.trimStart().split('\n', 1)[0]);
  if (wantsImports) queryTerms.add('import');

  const lines = text.split('\n');
  // Overlap and repeated imports can put the same evidence in several
  // children of a file. Let it contribute at most once across the pack.
  const seen = new Set(siblings.flatMap(other => other.split('\n')));
  const frequency = new Map<string, number>();
  const matches = lines.map(line => {
    if (seen.has(line)) return [];
    const hits = [...terms(line)].filter(word => queryTerms.has(word));
    for (const word of hits) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    return hits;
  });
  const weights = matches.map((hits, i) => {
    const score = hits.reduce((sum, term) => sum + 1 / frequency.get(term)!, 0);
    if (/^\s*(?:import|from|use)\s/.test(lines[i])) return wantsImports ? score * 2 : score / 4;
    return score;
  });

  // Sliding window, with a first moment for distance to the evidence center.
  let end = 0, length = 0, weight = 0, moment = 0, tail = text.length;
  let bestStart = 0, bestEnd = 0, bestScore = 0;
  for (let start = 0; start < lines.length; start++) {
    // An edge window only needs one marker. Account for a trailing newline
    // that may cost less than the marker it replaces.
    const available = capacity - (start ? MARKER : 0);
    const room = tail <= available ? available : available - MARKER;
    tail -= lines[start].length + 1;
    while (end < lines.length && length + lines[end].length <= room) {
      length += lines[end].length + 1;
      weight += weights[end];
      moment += end * weights[end];
      end++;
    }
    if (end === start) {
      end++; // A single oversized line cannot be clipped safely.
      continue;
    }
    const center = (start + end - 1) / 2;
    // Discount up to half the score when all hits sit at a clipped edge.
    const score = weight - Math.abs(moment - center * weight) / (end - start);
    // After a very short first line, adding the leading marker can make
    // the previous window temporarily too large.
    if (length - 1 <= room && score > bestScore + 1e-9) {
      bestStart = start;
      bestEnd = end;
      bestScore = score;
    }
    if (end === lines.length) break;
    length -= lines[start].length + 1;
    weight -= weights[start];
    moment -= start * weights[start];
  }
  if (!bestScore) return null;
  return render(lines, bestStart, bestEnd);
}
