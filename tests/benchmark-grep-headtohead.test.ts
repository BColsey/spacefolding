import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeGrepHeadToHead } from '../benchmarks/analyze-grep-headtohead.ts';

const metrics = (hitsAt1: number) => ({
  recallAt5: hitsAt1,
  recallAt10: hitsAt1,
  recallAt20: hitsAt1,
  precisionAt5: hitsAt1,
  precisionAt10: hitsAt1,
  precisionAt20: hitsAt1,
  ndcgAt10: hitsAt1,
  ndcgAt20: hitsAt1,
  mrr: hitsAt1,
  hitsAt1,
  hitsAt5: hitsAt1,
  avgResults: 1,
});

function evalResult(taskId: string, tokensToFirstHit: number | null) {
  const hit = tokensToFirstHit !== null;
  return {
    taskId,
    task: `Find ${taskId}`,
    intent: 'debug',
    metrics: metrics(hit ? 1 : 0),
    details: {
      retrievedPaths: hit ? [`${taskId}.ts`] : ['miss.ts'],
      relevantPaths: [`${taskId}.ts`],
      hits: hit ? [`${taskId}.ts`] : [],
      misses: hit ? [] : [`${taskId}.ts`],
      hitDetails: hit ? [{ path: `${taskId}.ts`, rank: 1 }] : [],
      retrievedPathCount: 1,
      tokenCost: {
        chunksReturned: 1,
        totalTokens: tokensToFirstHit ?? 0,
        tokensToFirstHit,
        avgChunkTokens: tokensToFirstHit ?? 0,
        tokensByRank: [tokensToFirstHit ?? 0],
        wholeFileTokensToFirstHit: tokensToFirstHit,
        wholeFileTokensByRank: [tokensToFirstHit ?? 0],
        wholeFileTotalTokens: tokensToFirstHit ?? 0,
      },
    },
  };
}

function summary(
  strategy: string,
  tokens: Array<number | null>,
  taskIds = tokens.map((_, index) => `task-${index + 1}`),
) {
  const results = tokens.map((value, index) => evalResult(taskIds[index], value));
  return {
    strategy,
    averages: metrics(results.filter((result) => result.details.tokenCost.tokensToFirstHit !== null).length / results.length),
    results,
  };
}

describe('grep head-to-head analysis', () => {
  it('retains one-sided misses in first-hit rates and labels token deltas as mutual-hit only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spacefolding-grep-headtohead-'));
    const reportPath = join(dir, 'counterexample.json');
    writeFileSync(reportPath, JSON.stringify({
      dataset: 'fixture',
      corpus: 'fixture',
      requestedStrategies: ['structural', 'grep'],
      strategies: [
        summary('structural', [100, 200, null]),
        summary('grep', [300, 400, 500]),
      ],
      successGate: {},
    }));

    try {
      const output = analyzeGrepHeadToHead([reportPath]);

      expect(output).toContain('First-hit rates keep one-sided misses in the denominator');
      expect(output).toContain('Δ(s−g) [95% CI, mutual hits]');
      expect(output).toContain('| counterexample | 150 | 400 | 400 | 0.667/1.000 |');
      expect(output).toMatch(/\| counterexample \|.*\| 2 \|/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects duplicate or non-identical structural/grep task sets before analysis', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spacefolding-grep-headtohead-'));
    const duplicatePath = join(dir, 'duplicate.json');
    const mismatchPath = join(dir, 'mismatch.json');
    writeFileSync(duplicatePath, JSON.stringify({
      strategies: [
        summary('structural', [10, 10], ['task-1', 'task-1']),
        summary('grep', [100], ['task-1']),
      ],
    }));
    writeFileSync(mismatchPath, JSON.stringify({
      strategies: [
        summary('structural', [10, 20], ['task-1', 'task-2']),
        summary('grep', [100, 200], ['task-1', 'other-task']),
      ],
    }));

    try {
      expect(() => analyzeGrepHeadToHead([duplicatePath])).toThrow(/duplicate taskId\(s\): task-1/);
      expect(() => analyzeGrepHeadToHead([mismatchPath])).toThrow(/task-id sets must be identical/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects original/ablation pairs that do not contain the same tasks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spacefolding-grep-headtohead-'));
    const originalPath = join(dir, 'paired.json');
    const ablatedPath = join(dir, 'paired-ablated.json');
    writeFileSync(originalPath, JSON.stringify({
      strategies: [
        summary('structural', [10, 20], ['task-1', 'task-2']),
        summary('grep', [100, 200], ['task-1', 'task-2']),
      ],
    }));
    writeFileSync(ablatedPath, JSON.stringify({
      strategies: [
        summary('structural', [10, 20], ['task-1', 'other-task']),
        summary('grep', [100, 200], ['task-1', 'other-task']),
      ],
    }));

    try {
      expect(() => analyzeGrepHeadToHead([originalPath, ablatedPath])).toThrow(
        /original and ablation task-id sets must be identical/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects negative or non-finite token costs before computing means or CIs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spacefolding-grep-headtohead-'));
    const negativePath = join(dir, 'negative.json');
    const infinitePath = join(dir, 'infinite.json');
    const negativeReport = {
      strategies: [summary('structural', [-1, 20]), summary('grep', [100, 200])],
    };
    const infiniteReport = {
      strategies: [summary('structural', [10, 20]), summary('grep', [100, 200])],
    };
    infiniteReport.strategies[0].results[0].details.tokenCost.totalTokens = Number.POSITIVE_INFINITY;

    writeFileSync(negativePath, JSON.stringify(negativeReport));
    writeFileSync(
      infinitePath,
      JSON.stringify(infiniteReport).replace('"totalTokens":null', '"totalTokens":1e400'),
    );

    try {
      expect(() => analyzeGrepHeadToHead([negativePath])).toThrow(/tokenCost.*finite non-negative/i);
      expect(() => analyzeGrepHeadToHead([infinitePath])).toThrow(/tokenCost.*finite non-negative/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects non-finite or out-of-range metric inputs before rendering', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spacefolding-grep-headtohead-'));
    const outOfRangePath = join(dir, 'out-of-range.json');
    const infinitePath = join(dir, 'infinite-metric.json');
    const outOfRange = {
      strategies: [summary('structural', [10, 20]), summary('grep', [100, 200])],
    };
    outOfRange.strategies[0].averages.recallAt10 = 1.01;
    const infinite = {
      strategies: [summary('structural', [10, 20]), summary('grep', [100, 200])],
    };
    infinite.strategies[1].results[0].metrics.hitsAt1 = Number.POSITIVE_INFINITY;

    writeFileSync(outOfRangePath, JSON.stringify(outOfRange));
    writeFileSync(
      infinitePath,
      JSON.stringify(infinite).replace('"hitsAt1":null', '"hitsAt1":1e400'),
    );

    try {
      expect(() => analyzeGrepHeadToHead([outOfRangePath])).toThrow(/averages\.recallAt10.*finite number in \[0,1\]/i);
      expect(() => analyzeGrepHeadToHead([infinitePath])).toThrow(/metrics\.hitsAt1.*finite number in \[0,1\]/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
