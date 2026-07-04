import { describe, it, expect } from 'vitest';
import {
  buildCompressionCellReport,
  evaluateKillCondition,
  type MetricCI,
} from '../benchmarks/compression-claim-report.js';

interface EvalReport {
  strategies: Array<{ strategy: string; results: Array<{ taskId: string; metrics: Record<string, number> }> }>;
  manifest?: { corpus?: { compression?: { enabled?: boolean; rate?: number | null; provider?: string | null } } };
}

/** Build a synthetic structural-arm report with the given per-task recall values. */
function report(recalls: number[], compressionRate: number | null = null): EvalReport {
  return {
    strategies: [
      {
        strategy: 'structural',
        results: recalls.map((r, i) => ({
          taskId: `T${i}`,
          metrics: { recallAt10: r, ndcgAt10: r, mrr: r, hitsAt1: r },
        })),
      },
    ],
    ...(compressionRate !== null
      ? { manifest: { corpus: { compression: { enabled: true, rate: compressionRate, provider: 'llmlingua' } } } }
      : {}),
  };
}

const N = 20;
const baseline = report(Array(N).fill(0.8));

describe('compression-claim-report kill criterion (Paper #2)', () => {
  it('condition 3: at 2x real, a mean Recall@10 drop < -0.05 kills', () => {
    const candidate = report(Array(N).fill(0.74), 0.5); // mean drop -0.06
    const r = buildCompressionCellReport({ baseline, candidate, rate: 0.5, regime: 'real' });
    expect(r.killCondition.condition).toBe(3);
    expect(r.killCondition.fired).toBe(true);
    expect(r.verdict).toBe('killed');
    expect(r.compressionConfirmed).toBe(true);
  });

  it('condition 1: at 5x real, a paired CI that excludes zero (adverse) kills', () => {
    const candidate = report(Array(N).fill(0.7), 0.2); // every task drops 0.10 → CI excludes zero
    const r = buildCompressionCellReport({ baseline, candidate, rate: 0.2, regime: 'real' });
    expect(r.killCondition.condition).toBe(1);
    expect(r.recallAt10.excludesZero).toBe(true);
    expect(r.killCondition.fired).toBe(true);
    expect(r.verdict).toBe('killed');
  });

  it('condition 1 NOT fired: at 5x real, a CI that spans zero survives', () => {
    const upDown = Array.from({ length: N }, (_, i) => (i % 2 === 0 ? 0.85 : 0.75)); // diffs +0.05 / -0.05
    const candidate = report(upDown, 0.2);
    const r = buildCompressionCellReport({ baseline, candidate, rate: 0.2, regime: 'real' });
    expect(r.killCondition.condition).toBe(1);
    expect(r.killCondition.fired).toBe(false);
    expect(r.verdict).toBe('survives');
  });

  it('condition 2: on ablation, a mean Recall@10 drop <= -0.10 kills', () => {
    const candidate = report(Array(N).fill(0.7), 0.2); // mean drop -0.10
    const r = buildCompressionCellReport({ baseline, candidate, rate: 0.2, regime: 'ablation' });
    expect(r.killCondition.condition).toBe(2);
    expect(r.killCondition.fired).toBe(true);
    expect(r.verdict).toBe('killed');
  });

  it('condition 2 NOT fired: ablation drop just above -0.10 survives', () => {
    const candidate = report(Array(N).fill(0.71), 0.2); // mean drop -0.09
    const r = buildCompressionCellReport({ baseline, candidate, rate: 0.2, regime: 'ablation' });
    expect(r.killCondition.fired).toBe(false);
    expect(r.verdict).toBe('survives');
  });

  it('candidate with no compression manifest flags a warning (not arm B)', () => {
    const candidate = report(Array(N).fill(0.8)); // no manifest → not confirmed
    const r = buildCompressionCellReport({ baseline, candidate, rate: 0.5, regime: 'real' });
    expect(r.compressionConfirmed).toBe(false);
    expect(r.warnings.join(' ')).toMatch(/does not record corpus compression/);
  });

  it('evaluateKillCondition routes by rate x regime', () => {
    const ci = (mean: number, low: number, high: number): MetricCI => ({ mean, low, high, excludesZero: low > 0 || high < 0 });
    expect(evaluateKillCondition(0.1, 'real', ci(-0.2, -0.25, -0.15)).condition).toBe(1);
    expect(evaluateKillCondition(0.5, 'real', ci(-0.06, -0.1, -0.02)).condition).toBe(3);
    expect(evaluateKillCondition(0.2, 'ablation', ci(-0.1, -0.15, -0.05)).condition).toBe(2);
    // 10x uses the rate<=0.11 label branch
    expect(evaluateKillCondition(0.1, 'real', ci(-0.2, -0.25, -0.15)).fired).toBe(true);
  });
});
