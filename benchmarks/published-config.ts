/**
 * Published benchmark findings (benchmarks/HARM-FINDINGS.md, ABLATION.md, the fusion
 * sweep and legitimacy runs) were produced with the keyword-overlap reranker installed
 * in-pipe, which the product shipped by default until 2026-12-04. These scripts pin it so
 * their published numbers stay reproducible; new work should use the product default.
 */
import { DeterministicRerankerProvider } from '../src/providers/deterministic-reranker.js';

export function publishedReranker(): DeterministicRerankerProvider {
  return new DeterministicRerankerProvider();
}
