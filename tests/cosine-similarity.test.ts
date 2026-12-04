import { describe, expect, it } from 'vitest';
import { cosineSimilarity } from '../src/providers/deterministic-embedding.js';
import { BruteForceVectorIndex } from '../src/storage/vector-index.js';

describe('cosineSimilarity numerical robustness', () => {
  it.each([
    [[], [], 0],
    [[1], [1, 0], 0],
    [[0, 0], [3, 4], 0],
    [[3, 4], [0, 0], 0],
    [[3, 4], [4, 3], 0.96],
    [[3, 4], [-4, 3], 0],
    [[3, 4], [-3, -4], -1],
  ] as Array<[number[], number[], number]>)('preserves the existing contract for %j and %j', (a, b, expected) => {
    expect(cosineSimilarity(a, b)).toBeCloseTo(expected, 12);
  });

  it.each([
    [1, 1],
    [1e200, 1e200],
    [1e-200, 1e-200],
    [1e200, 1e-200],
    [1e-200, 1e200],
    [-1e200, 1e-200],
  ])('handles independent scales %s and %s without mutating inputs', (scaleA, scaleB) => {
    const a = [3 * scaleA, 4 * scaleA];
    const b = [4 * scaleB, 3 * scaleB];
    const beforeA = [...a];
    const beforeB = [...b];
    const expected = Math.sign(scaleA) * Math.sign(scaleB) * 0.96;
    const actual = cosineSimilarity(a, b);
    expect(Number.isFinite(actual)).toBe(true);
    expect(actual).toBeCloseTo(expected, 12);
    expect(cosineSimilarity(b, a)).toBeCloseTo(actual, 12);
    expect(a).toEqual(beforeA);
    expect(b).toEqual(beforeB);
  });

  it('retains cancellation for large coordinates', () => {
    expect(cosineSimilarity([1e200, 1e200, 1e200], [1e200, 1e200, -2e200])).toBeCloseTo(0, 12);
    const a = Array.from({ length: 384 }, () => 1e200);
    const b = Array.from({ length: 384 }, (_, index) => index < 192 ? 1e200 : -1e200);
    expect(cosineSimilarity(a, b)).toBeCloseTo(0, 12);
  });

  it('handles finite vectors whose norms exceed the floating-point range', () => {
    const a = [1e308, 1e308, 1e308, 1e308];
    expect(cosineSimilarity(a, a)).toBeCloseTo(1, 12);
    expect(cosineSimilarity(a, [-1e308, 1e308, 1e308, 1e308])).toBeCloseTo(0.5, 12);
  });

  it('handles subnormal coordinates', () => {
    const a = [Number.MIN_VALUE, 2 * Number.MIN_VALUE];
    expect(cosineSimilarity(a, a)).toBeCloseTo(1, 12);
    expect(cosineSimilarity(a, [2 * Number.MIN_VALUE, -Number.MIN_VALUE])).toBeCloseTo(0, 12);
  });

  it('ranks extreme vectors through the real vector-index caller', () => {
    const index = new BruteForceVectorIndex(2);
    index.add('opposite', [-1e-200, 0]);
    index.add('orthogonal', [0, 1e200]);
    index.add('aligned', [1e200, 0]);
    const results = index.search([1e200, 0], 3);
    expect(results.map(result => result.chunkId)).toEqual(['aligned', 'orthogonal', 'opposite']);
    expect(results.every(result => Number.isFinite(result.score))).toBe(true);
  });
});
