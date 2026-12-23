import { describe, expect, it } from 'vitest';
import { locationContext } from '../benchmarks/edit-pilot/locations.ts';
import { estimateTokens } from '../src/providers/token-estimator.ts';

const path = 'src/service.ts';
const range = (oldStart: number, oldLines = 1) => ({ path, oldStart, oldLines });

describe('known-location sensitivity control', () => {
  it('projects only old source and keeps each selected line exactly once', () => {
    const original = 'begin\r\nfirst\r\ngap\r\nsecond\r\nfinal';
    const second = { ...range(4), newStart: 50, after: 'NEVER SHOW' };
    const items = locationContext(new Map([[path, original]]), [range(2), second]);
    expect(items).toHaveLength(2);
    expect(items.map(item => item.text).join('')).toBe(original);
    expect(items.every(item => item.path === path && original.includes(item.text))).toBe(true);
    expect(items.every(item => Object.keys(item).join(',') === 'path,text')).toBe(true);
  });

  it('keeps intact hunks before spending remaining space on surrounding source', () => {
    const text = 'A'.repeat(2500) + '\nshort\n' + 'B'.repeat(2500) + '\nlast\n';
    const result = locationContext(new Map([[path, text]]), [range(2), range(4)]);
    expect(result).toHaveLength(2);
    expect(result[0].text).toContain('short\n');
    expect(result[1].text).toContain('last\n');
    expect(result.reduce((n, c) => n + estimateTokens(c.text), 0)).toBeLessThanOrEqual(1024);
  });

  it('skips oversized hunks without inventing partial lines or excluding tasks', () => {
    const text = 'x'.repeat(4096) + '\nsmall\n';
    const files = new Map([[path, text]]);
    expect(locationContext(files, [range(1)])).toEqual([]);
    expect(locationContext(files, [range(1), range(2)])).toEqual([{ path, text: 'small\n' }]);
    expect(locationContext(new Map([[path, 'x'.repeat(4096)]]), [range(0, 0)])[0].text).toHaveLength(4096);
  });

  it('limits the number of excerpts and tracks occupied lines separately in each file', () => {
    const places = Array.from({ length: 12 }, (_, i) => ({ ...range(1), path: 'src/' + i + '.ts' }));
    const files = new Map(places.map(({ path }) => [path, 'same\n']));
    expect(locationContext(files, places).map(c => c.path)).toEqual(places.slice(0, 10).map(r => r.path));
  });

  it('refuses invalid, missing and overlapping source ranges', () => {
    const files = new Map([[path, 'abc\nnext\n']]);
    for (const ranges of [[range(0)], [range(1, -1)], [range(3)], [range(1, 2), range(2)]]) {
      expect(() => locationContext(files, ranges)).toThrow();
    }
    expect(() => locationContext(new Map(), [range(1)])).toThrow();
  });
});
