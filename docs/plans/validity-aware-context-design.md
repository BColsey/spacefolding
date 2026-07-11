# Validity-Aware Temporal Context

> **Status:** experimental benchmark and evaluation plumbing, default-off,
> implemented 2026-07-11. This design does not establish a retrieval-quality or
> task-success claim.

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
problems rather than transcript-recall problems. Process-oriented evaluation in
[ContextBench](https://arxiv.org/abs/2602.05892), implicit conflicts in
[STALE](https://arxiv.org/abs/2605.06527), and temporal supersession in
[Temporal Validity / MemStrata](https://arxiv.org/abs/2606.26511) motivate the
controls and retained-evidence design. These papers' results do not transfer to
Spacefolding or establish an outcome for coding agents here.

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
- `longitudinal-evaluator.ts` validates a versioned dataset and runs base,
  validity-aware, absent-anchors, shuffled-observations, future-anchor-replay, and
  repeated-execution arms with fixed controls and canonical report hashes. Its
  explicitly named self-consistency validator checks an isolated report only;
  retained evidence must use the input-bound validator, which replays the
  deterministic evaluator against the exact source input.
- `types.ts` keeps the experiment versioned and separate from production chunk
  metadata.

Two adjacent benchmark-only layers are also implemented:

- `benchmarks/context-arms/index.ts` materializes dry-run no-context, lexical,
  structural, validity-aware, shuffled, and wrong-control payloads under exact
  item/byte budgets. It is an importable library with no CLI and invokes no
  agent or model.
- `benchmarks/promotion-gate/` validates a frozen paired-outcome protocol and
  derives `eligible`, `hold`, or `invalid` from confidence-interval branches.

The longitudinal report, context-arm evaluator audit, and promotion report fix
`empiricalClaimMade: false`. These artifacts validate protocol plumbing, not
application performance. Their unkeyed hashes bind content for consistency but
do not authenticate origin, custody, or trusted time.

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
7. A context-arm result has two boundaries: `agentPayloads` contains only the
   public task and selected path/text context; `evaluatorAudit` contains arm
   labels, hidden-scope exclusions, identities, diagnostics, and control
   metadata. The audit object must never cross into an agent/model prompt.
8. Context-entry SHA-256 values are consistency digests, not authenticated Git
   path/revision proofs. A trusted evaluator must materialize entries from
   immutable Git blobs and retain that provenance outside the v1 library.

This is not yet production memory. Product reingest currently removes stale
versions, and arbitrary metadata does not provide a reviewed lifecycle for
temporal evidence. Promoting anchors into runtime storage requires a separate,
non-destructive schema and retention design.

## Evaluation Contract

The evaluator plumbing compares the unchanged base order with the validity-aware
order on versioned inputs. The still-missing real dataset must contain stale
decisions, renamed or removed symbols, repeated failures, upgrades, branch
changes, and interrupted workflows. Labels are evaluator-only and must never
enter recall-condition induction, reranking, or agent payloads.

Required controls:

- unchanged base ranking;
- valid anchors with the candidate reranker enabled;
- absent-anchor and shuffled-anchor negative controls;
- future-anchor replay checks;
- stale/current positive controls whose expected direction is known before the
  run;
- repeated deterministic execution.

These controls have synthetic fixture coverage. No real longitudinal dataset,
retained calibration/holdout run, or downstream agent/model execution exists.

Primary outcome is downstream executable task success once the task-success
verifier is qualified. Supporting diagnostics may include correct-evidence
Hits@1/Recall@K, stale-evidence exposure, context tokens, patch locality, and
latency. Retrieval diagnostics alone cannot establish an agent-quality claim.

## Claim And Promotion Gate

The promotion evaluator implements the planned disjunctive arithmetic: either
higher task success at bounded context cost, or lower context cost under a
task-success non-inferiority margin, while rejecting patch-locality regressions.
Its `eligible` result means **protocol eligibility only** for the exact supplied
input. It is not an empirical claim, permission to change runtime behavior, or a
novelty/outperformance conclusion.

No claim manifest or runtime promotion is authorized until a real longitudinal
dataset, frozen calibration/holdout split, retained preregistration, positive
control, paired agent/model outcomes, power or minimum-detectable-effect
analysis, contamination review, and machine-derivable retained verdict exist.

Implementation order and promotion gates remain in
[`current-roadmap.md`](current-roadmap.md).
