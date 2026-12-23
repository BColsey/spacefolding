/** Ranking and cost arithmetic shared by evaluation and replay. */
// Rates and their deltas have magnitude at most one. Account only for roundoff
// from division, subtraction and averaging at the decision boundary.
export function rateAtBoundary(value: number, boundary: number): number {
  return Math.abs(value - boundary) <= 4 * Number.EPSILON ? boundary : value;
}

export function meanRate(values: number[], boundary: number): number {
  // Neumaier summation keeps long runs of gains followed by losses from
  // accumulating enough error to turn an exact tie into a win.
  let sum = 0, correction = 0;
  for (const value of values) {
    const next = sum + value;
    correction += Math.abs(sum) >= Math.abs(value) ? (sum - next) + value : (value - next) + sum;
    sum = next;
  }
  return rateAtBoundary((sum + correction) / values.length, boundary);
}

export interface Metrics {
  recallAt5: number;
  recallAt10: number;
  recallAt20: number;
  precisionAt5: number;
  precisionAt10: number;
  precisionAt20: number;
  ndcgAt10: number;
  ndcgAt20: number;
  mrr: number; // Mean Reciprocal Rank
  hitsAt1: number; // 1.0 if any relevant file is ranked #1, else 0.0
  hitsAt5: number; // 1.0 if any relevant file is in the top 5, else 0.0
  avgResults: number;
}

/**
 * Per-task token-cost of a chunk-returning retrieval. `tokensToFirstHit` is the
 * cumulative token estimate over the ranked chunk list up to and including the
 * first chunk whose file is relevant (null when no relevant file was retrieved) —
 * the tokens-to-first-correct-file metric. `totalTokens` is the sum over all
 * returned chunks at the benchmark retrieval depth.
 */
export interface TokenCost {
  chunksReturned: number;
  totalTokens: number;
  tokensToFirstHit: number | null;
  avgChunkTokens: number;
  // Cumulative token cost up to and including rank i (1-indexed → tokensByRank[i-1]),
  // over the ranked list. Populated by the grep arm so recall@<budget> is computable
  // at ANY token cutoff in post (a gold file at rank r is "within budget B" iff
  // tokensByRank[r-1] <= B) without re-running. Optional: chunk-returning strategies
  // populate tokensToFirstHit directly and may omit the full curve.
  tokensByRank?: number[];
  // Grep dual token model (Phase 8). The headline tokensToFirstHit/tokensByRank above
  // use the MATCHED-CONTEXT model (the agent reads ripgrep's matching lines). The
  // wholeFile* fields hold the WHOLE-FILE model for comparison — the "agent opens each
  // file to confirm" cost, which is real but would make the crossover unfalsifiable if
  // it were the headline (structural returns ~2k-token chunks, so whole-file vs chunk
  // is a unit mismatch structural always wins). Reporting both keeps the chunk-isolation
  // value proposition visible without stacking the deck.
  wholeFileTokensToFirstHit?: number | null;
  wholeFileTokensByRank?: number[];
  wholeFileTotalTokens?: number;
}

function computeMetrics(retrieved: string[], relevant: Set<string>, totalRelevant: number): Metrics {
  const recallAt = (k: number) => {
    const topK = retrieved.slice(0, k);
    const hits = topK.filter((p) => relevant.has(p)).length;
    return totalRelevant > 0 ? hits / totalRelevant : 0;
  };

  const precisionAt = (k: number) => {
    if (k === 0) return 0;
    const topK = retrieved.slice(0, k);
    return topK.filter((p) => relevant.has(p)).length / k;
  };

  const ndcgAt = (k: number) => {
    const topK = retrieved.slice(0, k);
    let dcg = 0;
    for (let i = 0; i < topK.length; i++) {
      const rel = relevant.has(topK[i]) ? 1 : 0;
      dcg += rel / Math.log2(i + 2); // i+2 because log2(1) = 0
    }
    let idcg = 0;
    const idealCount = Math.min(totalRelevant, k);
    for (let i = 0; i < idealCount; i++) {
      idcg += 1 / Math.log2(i + 2);
    }
    return idcg > 0 ? dcg / idcg : 0;
  };

  const mrr = (() => {
    for (let i = 0; i < retrieved.length; i++) {
      if (relevant.has(retrieved[i])) return 1 / (i + 1);
    }
    return 0;
  })();

  // hits@k: 1.0 if any relevant file appears in the top-k results, else 0.0.
  // These are the most meaningful metrics when a task has a single gold file.
  const hitsAt = (k: number) => (retrieved.slice(0, k).some((p) => relevant.has(p)) ? 1 : 0);

  return {
    recallAt5: recallAt(5),
    recallAt10: recallAt(10),
    recallAt20: recallAt(20),
    precisionAt5: precisionAt(5),
    precisionAt10: precisionAt(10),
    precisionAt20: precisionAt(20),
    ndcgAt10: ndcgAt(10),
    ndcgAt20: ndcgAt(20),
    mrr,
    hitsAt1: hitsAt(1),
    hitsAt5: hitsAt(5),
    avgResults: retrieved.length,
  };
}

/**
 * Token-cost of a ranked chunk retrieval relative to the relevant file set.
 * Walks the ranked chunk list accumulating token estimates; `tokensToFirstHit`
 * is the cumulative cost at the first chunk whose file is relevant.
 */
export function computeTokenCost(
  ranked: { path?: string; tokens: number }[],
  relevant: Set<string>
): TokenCost {
  let cumulative = 0;
  let tokensToFirstHit: number | null = null;
  for (const chunk of ranked) {
    cumulative += chunk.tokens;
    if (tokensToFirstHit === null && chunk.path && relevant.has(chunk.path)) {
      tokensToFirstHit = cumulative;
    }
  }
  return {
    chunksReturned: ranked.length,
    totalTokens: cumulative,
    tokensToFirstHit,
    avgChunkTokens: ranked.length > 0 ? cumulative / ranked.length : 0,
  };
}

/** File ranks collapse repeated paths. Chunk token cost counts every occurrence. */
export function scorePaths(retrievedPaths: string[], relevantPaths: string[], relevantSet = new Set(relevantPaths)) {
  const uniquePaths = [...new Set(retrievedPaths)];
  const metrics = computeMetrics(uniquePaths, relevantSet, relevantPaths.length);
  const hits = uniquePaths.filter((p) => relevantSet.has(p));
  const misses = relevantPaths.filter((f) => !uniquePaths.includes(f));
  const hitDetails = hits.map((path) => ({
    path,
    rank: uniquePaths.indexOf(path) + 1,
  }));

  return {
    metrics,
    details: {
      retrievedPaths: uniquePaths.slice(0, 10),
      relevantPaths,
      hits,
      misses,
      hitDetails,
      retrievedPathCount: uniquePaths.length,
    },
  };
}
