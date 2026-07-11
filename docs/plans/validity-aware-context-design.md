# Validity-Aware Temporal Context

> **Status:** experimental benchmark slice, default-off, implemented 2026-07-10.
> This design does not establish a retrieval-quality or task-success claim.

## Decision

Evaluate whether context selection improves when evidence carries the conditions
under which it was observed. The first slice is a deterministic reranker over an
already-retrieved, locked candidate pool. It cannot add candidates, inspect gold
labels, mutate base retrieval results, or change production defaults.

The decomposition follows the useful parts of
[RaMem](https://arxiv.org/abs/2606.22844)—evidence anchoring, recall-condition
induction, validity-aware retrieval, and context-preserving output—without
assuming that RaMem's memory-benchmark results transfer to coding agents.
[LongMemEval-V2](https://arxiv.org/abs/2605.12493) motivates evaluating changing
state, workflows, environment gotchas, and false premises as evidence-gathering
problems rather than transcript-recall problems.

## Implemented Slice

The benchmark-only implementation lives under `benchmarks/validity-aware/`:

- `anchor-schema.ts` validates a versioned evidence sidecar and binds every
  anchor to the exact corpus, chunk text, source path, and locked candidate.
- `conditions.ts` validates explicit repository state and deterministically
  derives temporal, path, symbol, branch, test, error, upgrade, and regression
  cues. It does not consult wall-clock time or inherited process state.
- `rerank.ts` assigns each anchored candidate a compatible, unknown,
  incompatible, or invalidated state, then applies a bounded reciprocal-rank
  adjustment inside a fixed top-N window.
- `types.ts` keeps the experiment versioned and separate from production chunk
  metadata.

An anchor may bind revision, branch, file hash, symbol/span hash, observation
time, task/session, test command and outcome, error hash, and explicit
invalidation conditions. Explicit invalidation wins over softer matching
signals. Evidence observed after an `asOfMs` replay boundary is treated exactly
like absent evidence so future state cannot affect historical ranking.

## Safety And Rollback Invariants

1. The candidate pool and tail membership are locked before validity scoring.
2. Candidate and base `RetrievalResult` object identity are preserved.
3. The base rank, diagnostic signal, and final rank remain inspectable.
4. Exact score ties fall back to base rank; no locale-dependent ordering is used.
5. `enabled: false` is an operational identity transform after base-pool
   validation and ignores experimental anchors and recall state.
6. The sidecar is benchmark-only. Removing it requires no reingest, database
   migration, runtime configuration change, or public API change.

This is not yet production memory. Product reingest currently removes stale
versions, and arbitrary metadata does not provide a reviewed lifecycle for
temporal evidence. Promoting anchors into runtime storage requires a separate,
non-destructive schema and retention design.

## Evaluation Contract

The next experiment must compare the unchanged base order with the
validity-aware order on longitudinal tasks containing stale decisions, renamed
or removed symbols, repeated failures, upgrades, branch changes, and interrupted
workflows. Labels are evaluator-only and must never enter recall-condition
induction or reranking.

Required controls:

- unchanged base ranking;
- valid anchors with the candidate reranker enabled;
- absent-anchor and shuffled-anchor negative controls;
- future-anchor replay checks;
- stale/current positive controls whose expected direction is known before the
  run;
- repeated deterministic execution.

Primary outcome is downstream executable task success once the task-success
verifier is qualified. Supporting diagnostics may include correct-evidence
Hits@1/Recall@K, stale-evidence exposure, context tokens, patch locality, and
latency. Retrieval diagnostics alone cannot establish an agent-quality claim.

## Claim Gate

No manifest should be registered until a real longitudinal dataset, calibration
and holdout split, positive control, retained report, power or
minimum-detectable-effect analysis, and machine-derivable verdict exist. Before
any run is claim-valid, pre-register a disjunctive criterion that rewards either
higher task success at bounded cost or lower context cost under a task-success
non-inferiority margin, while rejecting patch-locality regressions.

Implementation order and promotion gates remain in
[`current-roadmap.md`](current-roadmap.md).
