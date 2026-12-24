import { describe, expect, it } from 'vitest';
import { compareTrials } from '../benchmarks/reader-replay.ts';

function trial(first: number, later: number) {
  return {
    heapDelta: -1, peakKiB: first * 1024,
    rows: [first, later].map((ms, i) => ({ ms, cpuMs: ms / 2, digest: String(i).repeat(64) })),
  };
}

function runs() {
  return [trial(100, 5), trial(80, 2), trial(90, 4), trial(110, 7)];
}

describe('paired reader replay', () => {
  it('matches both build orders and separates first searches in each process', () => {
    const replay = compareTrials(runs(), 2, false);
    expect(replay.before).toMatchObject({
      firstMs: [100, 110], ms: { p50: 6, p95: 7 }, cpuMs: { p50: 3 }, measured: 2, peakKiB: 110 * 1024,
    });
    expect(replay.after).toMatchObject({ firstMs: [80, 90], ms: { p50: 3, p95: 4 }, measured: 2 });
    expect(replay.abba.map(run => run.ms[0])).toEqual([100, 80, 90, 110]);
    expect(new Set(replay.abba.map(run => run.responseSha256)).size).toBe(1);
  });

  it('counts all measured calls of a warmed model', () => {
    expect(compareTrials(runs(), 2, true).after).toMatchObject({
      firstMs: [], measured: 4, ms: { p50: 42, p95: 90 },
    });
  });

  it('rejects changed responses even on excluded first calls and baseline reruns', () => {
    for (const index of [0, 1, 2, 3]) {
      const changed = runs();
      changed[index].rows[0].digest = 'f'.repeat(64);
      expect(() => compareTrials(changed, 2, false)).toThrow(/Reader responses changed/);
    }
  });

  it('rejects incomplete sets, partial results and invalid timings', () => {
    expect(() => compareTrials(runs().slice(0, -1), 2, true)).toThrow();
    expect(() => compareTrials(runs(), 3, false)).toThrow();
    const partial = runs();
    partial[1].rows.pop();
    expect(() => compareTrials(partial, 2, true)).toThrow();
    const invalid = runs();
    invalid[2].rows[1].ms = NaN;
    expect(() => compareTrials(invalid, 2, true)).toThrow();
  });
});
