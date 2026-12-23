/** Post-scoring diagnostic. Align both changes to the same original, without running either. */
import assert from 'node:assert/strict';

type Sources = ReadonlyMap<string, string>;

function lines(text: string) {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/** Odd offsets denote original lines. Even offsets denote the gaps before, between
 * and after them. Only a pure insertion touches a gap. Keep line endings significant. */
export function changedLines(source: string, target: string) {
  const a = lines(source), b = lines(target);
  let start = 0, end = a.length, stop = b.length;
  while (start < end && start < stop && a[start] === b[start]) start++;
  while (end > start && stop > start && a[end - 1] === b[stop - 1]) { end--; stop--; }

  // Longest common subsequence on the remaining lines. Bound memory for this
  // small calibration set and abort the diagnostic rather than dropping a case.
  const columns = stop - start + 1, size = (end - start + 1) * columns;
  assert.ok(size <= 16_000_000, 'Line alignment exceeds calibration limit');
  const lengths = new Uint32Array(size);
  const index = (i: number, j: number) => (i - start) * columns + j - start;
  for (let i = end - 1; i >= start; i--) {
    for (let j = stop - 1; j >= start; j--) {
      lengths[index(i, j)] = a[i] === b[j] ? 1 + lengths[index(i + 1, j + 1)]
        : Math.max(lengths[index(i + 1, j)], lengths[index(i, j + 1)]);
    }
  }

  const sites = new Set<number>();
  let i = start, j = start, removed = 0, added = 0;
  while (i < end || j < stop) {
    if (i < end && j < stop && a[i] === b[j]) { i++; j++; continue; }
    const from = i;
    while ((i < end || j < stop) && (i === end || j === stop || a[i] !== b[j])) {
      // On ties prefer removing the earlier old line. Never touch equal context.
      if (j === stop || (i < end && lengths[index(i + 1, j)] >= lengths[index(i, j + 1)])) {
        sites.add(2 * i + 1);
        i++;
        removed++;
      } else {
        j++;
        added++;
      }
    }
    if (i === from) sites.add(2 * i);
  }
  return { sites, added, removed };
}

export function compareChanges(base: Sources, reviewed: Sources, candidate: Sources) {
  function changes(files: Sources) {
    const result = new Map<string, ReturnType<typeof changedLines>>();
    for (const [path, text] of files) {
      const original = base.get(path);
      assert.ok(original !== undefined && text !== original, 'Expected an existing changed file');
      result.set(path, changedLines(original, text));
    }
    return result;
  }
  assert.ok(reviewed.size && candidate.size);
  const reference = changes(reviewed), actual = changes(candidate);
  let sharedFile = false, nearby = false, common = 0, total = 0;
  for (const [path, change] of reference) {
    total += change.sites.size;
    const other = actual.get(path);
    if (!other) continue;
    sharedFile = true;
    for (const site of change.sites) {
      if (other.sites.has(site)) common++;
      for (let d = -6; d <= 6 && !nearby; d++) nearby = other.sites.has(site + d);
    }
  }
  const count = (files: typeof actual, key: 'added' | 'removed') =>
    [...files.values()].reduce((sum, f) => sum + f[key], 0);
  return {
    sharedFile, nearby, sharedSite: common > 0, coversEverySite: common === total,
    exact: candidate.size === reviewed.size && [...reviewed].every(([path, text]) => candidate.get(path) === text),
    added: count(actual, 'added'), removed: count(actual, 'removed'),
    referenceAdded: count(reference, 'added'), referenceRemoved: count(reference, 'removed'),
  };
}
