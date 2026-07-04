import { describe, it, expect } from 'vitest';
import {
  deterministicCorpusCompress,
  compressCorpusText,
  createCorpusCompressor,
  parseCorpusCompressionRate,
  corpusCompressionCacheToken,
} from '../benchmarks/corpus-compression.js';

// Repeated lines so positional dropout has enough tokens for monotonic-rate checks.
const SAMPLE = Array.from({ length: 40 }, () => 'function add(a, b) { return a + b; }').join('\n');
const sampleWords = () => SAMPLE.split(/\s+/).filter(Boolean).length;

describe('corpus-compression (Paper #2 pre-retrieval corpus arm)', () => {
  it('rate >= 1 short-circuits to the original text (baseline identity)', async () => {
    const out = await compressCorpusText(SAMPLE, { rate: 1, provider: 'deterministic' });
    expect(out).toBe(SAMPLE);
  });

  it('deterministic dropout reduces token count and stays non-empty', () => {
    const half = deterministicCorpusCompress(SAMPLE, 0.5);
    const halfWords = half.split(/\s+/).filter(Boolean).length;
    expect(halfWords).toBeLessThan(sampleWords());
    expect(halfWords).toBeGreaterThan(0);
  });

  it('is deterministic — identical input + rate yields identical output (cache-safe)', () => {
    expect(deterministicCorpusCompress(SAMPLE, 0.3)).toBe(deterministicCorpusCompress(SAMPLE, 0.3));
  });

  it('lower keep-rate never retains more tokens than a higher keep-rate', () => {
    const w = (rate: number) => deterministicCorpusCompress(SAMPLE, rate).split(/\s+/).filter(Boolean).length;
    // wide gap (0.1 vs 0.9) avoids boundary variance on a finite sample
    expect(w(0.1)).toBeLessThanOrEqual(w(0.5));
    expect(w(0.5)).toBeLessThanOrEqual(w(0.9));
  });

  it('parseCorpusCompressionRate accepts keep-fractions in (0, 1] and rejects the rest', () => {
    expect(parseCorpusCompressionRate('0.5')).toBe(0.5);
    expect(parseCorpusCompressionRate('1')).toBe(1);
    expect(() => parseCorpusCompressionRate('0')).toThrow();
    expect(() => parseCorpusCompressionRate('1.5')).toThrow();
    expect(() => parseCorpusCompressionRate('2x')).toThrow();
  });

  it('cache token is empty for the uncompressed arm and distinguishes every config', () => {
    expect(corpusCompressionCacheToken(null)).toBe('');
    const det2x = corpusCompressionCacheToken({ rate: 0.5, provider: 'deterministic' });
    const det5x = corpusCompressionCacheToken({ rate: 0.2, provider: 'deterministic' });
    const llm2x = corpusCompressionCacheToken({ rate: 0.5, provider: 'llmlingua' });
    expect(new Set([det2x, det5x, llm2x]).size).toBe(3);
    expect(det2x).toContain('0.5');
  });

  it('createCorpusCompressor reuses one compressor across files (deterministic) and closes idempotently', async () => {
    const comp = createCorpusCompressor({ rate: 0.5, provider: 'deterministic' });
    const a = await comp.compress(SAMPLE);
    const b = await comp.compress(SAMPLE);
    expect(a).toBe(b); // reused + deterministic
    expect(a.split(/\s+/).filter(Boolean).length).toBeLessThan(sampleWords());
    comp.close();
    expect(() => comp.close()).not.toThrow();
  });
});
