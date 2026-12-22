import { splitIdentifier } from '../providers/structural-indexer.js';
import { characterBudget } from '../providers/token-estimator.js';
import { expandQuery } from './query-planner.js';

const CLIP = '[…]';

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
  const marker = CLIP.length + 1; // Including the newline.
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
    const available = capacity - (start ? marker : 0);
    const room = tail <= available ? available : available - marker;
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
  const body = lines.slice(bestStart, bestEnd).join('\n');
  return (bestStart ? CLIP + '\n' : '') + body + (bestEnd < lines.length ? '\n' + CLIP : '');
}
