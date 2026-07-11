# Current Roadmap

> **Status:** active as of 2026-07-11. This is the sole implementation-order
> authority. Root-level `NEXT-*` and `IMPLEMENTATION-PLAN.md` files are
> compatibility pointers; dated plans are historical records.

## Mission And Evidence Posture

Spacefolding is a local-first context engine and a falsifiable evaluation
harness for coding agents. The objective is a context system that remembers the
conditions under which evidence was true, retrieves compact evidence instead of
indiscriminate history, and ultimately improves downstream edit success.

That objective is not yet an outperformance claim. The current assets are
structural retrieval, inspectable context packs, commit-derived evaluation,
contamination controls, strong lexical baselines, paired confidence intervals,
realism gates, and published negative results. New mechanisms remain experiments
until a pre-registered downstream gate supports a scoped claim.

The candidate generator, qualification-retention pipeline, longitudinal
evaluator, context-arm materializer, and promotion gate are now implemented as
benchmark plumbing. Their draft, manifest, audit, and report outputs do not
establish a real-data result. Where an artifact carries the field, it is fixed
to `empiricalClaimMade: false`.

## Planning Authority

- This file owns implementation order, phase status, gates, and rollback points.
- [`task-success-verifier-design.md`](task-success-verifier-design.md) owns the R4
  executable-contract details.
- [`validity-aware-context-design.md`](validity-aware-context-design.md) owns the
  R5 temporal-validity experiment.
- [`../RESEARCH-HANDOFF.md`](../RESEARCH-HANDOFF.md) preserves the research arc.
- [`../../CLAIMS.md`](../../CLAIMS.md) is the live claim/verdict index.

## Implementation Matrix

| Workstream | Status | Evidence |
| --- | --- | --- |
| R3.1 documentation authority | complete | `7b242c9` |
| R3.2 claim-registry integrity | complete | `7b242c9` |
| R4.1 task schema and strict validation | complete | `769d3a4`, `f7b9fa9` |
| R4.2 commit-derived candidate drafts | complete plumbing | generator emits drafts with curator-required placeholders; no curated set exists |
| R4.3 bounded process execution | complete core | `6e8336e`, `f7b9fa9`, `843180e` |
| R4.3 independent clone isolation and checkout attestation | complete core | `4dade2f`, `f7b9fa9`, `7d1ae22` |
| R4.4 authoritative Node/file judges | complete core | `843180e` |
| R4.5 five-control qualification and JSON CLI | complete core | `9d77f4c` |
| R4.5 retained qualification ledger | complete plumbing | records every source task and aborts publication on zero accepted tasks or any safety violation |
| R4.6 real qualified task set and claim registration | **pending/gated** | requires retained real-data evidence |
| R5.1 deterministic anchors, conditions, and bounded reranking | complete experimental core | `fa76604` |
| R5.2 longitudinal evaluator | complete synthetic plumbing | no real longitudinal dataset or claim-valid run exists |
| R5.2 downstream context arms | complete dry-run library plumbing | no context-arm CLI and no agent/model run exists |
| R5.2 promotion gate | complete synthetic protocol plumbing | `eligible` means protocol eligibility only; no promotion evidence exists |
| R5.3 runtime storage/context-pack integration | **not started/gated** | requires a positive R5 result |
| R6 hierarchy, diversity, and graph experiments | deferred | one-at-a-time after R5 |

## Current Evidence Boundary

As of 2026-07-11, the repository has no real curated task-success set, frozen
retained holdout, longitudinal real-data report, paired agent/model run, or
production validity-aware integration. It therefore makes no new claim of
novelty, general context-management superiority, or outperformance. Synthetic
fixtures and unit tests validate protocol behavior only; their results must not
be reported as application performance.

## R4 — Turn The Verifier Into Real Evidence

### Landed Contract

The benchmark-only verifier now provides:

- commit-derived **draft** generation with exact parent/fix revisions, derived
  gold patches, exclusion counts, and mandatory curator placeholders;
- a versioned task schema with exact base revision, gold and wrong patches,
  hidden-evidence declarations, judge policy, and bounded execution metadata;
- a fresh independent `git clone --no-hardlinks` for every control, with a
  private `.git`, no alternates, and no remote;
- source-checkout fingerprints before and after each disposable execution;
- full checkout snapshots before and after every judge, including ignored and
  generated paths while excluding only top-level `.git`;
- shell-free bounded process groups with a fixed environment and separate
  stdout/stderr digests;
- an exact Node `22.17.0` test policy whose runner-owned reporter sends structured
  results over a bounded runner-owned descriptor;
- deterministic file assertions;
- five fresh-clone controls: pre-patch fails, gold passes, untouched no-op fails,
  wrong patch fails, and repeated gold agrees;
- result classes and process exits: accepted `0`, rejected `1`, input-invalid
  `2`, indeterminate `3`, and safety-violation `4`.
- retained qualification artifacts that bind source hashes, preserve a ledger
  row for every task and outcome, and publish the accepted-task dataset only
  when at least one task is accepted and no safety violation occurred.

Run a schema-valid dataset with:

```sh
npm run benchmark:qualify-task-success -- --dataset /absolute/path/tasks.json
```

Every completed control remains in the report. A candidate-induced invalid judge
is `indeterminate`, never omitted and never counted as success. Safety violations
stop the dataset immediately, with declared/completed counts exposing the
unexecuted remainder.

This runner is for repositories trusted by the operator. Process groups,
private temporary directories, descriptor separation, and snapshots are not a
hostile same-UID sandbox. `.git` and runner scratch state are outside checkout
snapshots. Untrusted historical or candidate code requires a container, cgroup,
or microVM backend.

### Remaining R4 Work

1. Curators must review every generated draft, supply an explicit wrong patch
   and deterministic judge, and perform task-text, patch, judge, history, and
   corpus contamination review. A generated draft is not a
   `TaskSuccessDataset` and cannot be qualified directly.
2. Qualify a real calibration set and retain the complete funnel: accepted,
   rejected, input-invalid, indeterminate, safety-violation, and unrun outcomes.
   The retention ledger must not apply survivorship filtering.
3. Treat zero accepted tasks and every safety violation as an explicit abort:
   retain the full ledger and abort manifest, publish no qualified dataset, and
   return a non-zero process exit.
4. Freeze a retained calibration/holdout split, minimum detectable effects,
   contamination decisions, artifact hashes, and custody rules before outcomes.
5. Register an R4/R5 claim only when its verdict is machine-derivable from
   retained real evidence. Verifier infrastructure by itself is not a quality
   claim.

R4 exits when a real task set is reproducibly qualified, invalid tasks are
retained and explained, the live source remains unchanged across all outcomes,
and no hidden judge or patch evidence reaches future agent prompts.

## R5 — Evaluate Validity-Aware Temporal Context

### Landed Experimental And Protocol Core

The benchmark-only R5 slice records versioned evidence anchors, derives recall
conditions deterministically, and re-ranks only a locked top-N pool. It preserves
base scores and object identity, treats future evidence as absent during replay,
honors explicit invalidation, and has a true `enabled: false` identity rollback.

The longitudinal evaluator now exercises base, validity-aware, absent-anchors,
shuffled-observations, future-anchor-replay, and repeated-execution arms, plus
stale/current positive controls. Its reports are synthetic benchmark plumbing with
`empiricalClaimMade: false`; no real longitudinal dataset has been evaluated.

The context-arm library materializes blinded, byte-budgeted agent payloads for
no-context, lexical, structural, validity-aware, shuffled, and wrong controls.
It keeps agent payloads separate from evaluator-only arm labels, hidden evidence,
diagnostics, hashes, and control metadata. Only `agentPayloads` may cross the
agent boundary; `evaluatorAudit` must remain with the evaluator. The library is
a dry-run surface and intentionally has no CLI or model invocation.

The promotion evaluator accepts frozen protocol inputs and derives `eligible`,
`hold`, or `invalid` under paired confidence-interval gates. Every report fixes
`empiricalClaimMade: false`. An `eligible` decision means only that the supplied
artifacts satisfy the encoded promotion protocol; it is not a truth claim,
runtime authorization, novelty result, or evidence that Spacefolding wins.

### Primary Research Motivation

The hypothesis and control design are motivated by primary research on
contextual reinstatement and validity-aware recall
([RaMem](https://arxiv.org/abs/2606.22844)), longitudinal environment experience
([LongMemEval-V2](https://arxiv.org/abs/2605.12493)), process-oriented coding
context evaluation ([ContextBench](https://arxiv.org/abs/2602.05892)), stale
implicit-conflict handling ([STALE](https://arxiv.org/abs/2605.06527)), and
temporal validity/supersession ledgers
([Temporal Validity / MemStrata](https://arxiv.org/abs/2606.26511)). These papers
motivate mechanisms and controls only. Their reported results do not transfer to
Spacefolding, its coding-agent setting, or its future benchmark outcomes.

### Remaining R5 Evidence Work

Build a longitudinal calibration/holdout dataset containing stale decisions,
renamed or removed symbols, repeated failures, upgrades, branch changes,
environment gotchas, false premises, and interrupted workflows. Compare:

- unchanged base ranking;
- validity-aware ranking;
- absent-anchor, shuffled-anchor, and future-anchor controls;
- stale/current positive controls;
- repeated deterministic execution.

After a real task set is qualified and frozen, run paired downstream arms under
the R4 verifier. The implemented dry-run materializer covers no supplied context,
lexical allowed-corpus context, current structural locked-pool context,
validity-aware locked-pool context, and same-budget wrong/shuffled controls.
Agentic grep, oracle context, or any self-search-capable arm requires an explicit
additional protocol; it is not silently represented by the current library.
The v1 materializer locks self-search to `none`.

Pre-register a disjunctive gate before running: improve task success at bounded
cost, or reduce context cost under a task-success non-inferiority margin, without
regressing patch locality. Retrieval Hits@K alone cannot pass the gate.

Only retained paired holdout evidence that passes the frozen protocol may
authorize a non-destructive runtime anchor storage/lifecycle design,
context-pack diagnostics, and a production default-off flag. No database
migration, runtime API change, model integration, or product default is
authorized yet.

## R6 — Later One-Variable Experiments

After R5 evidence, test one mechanism at a time under the same downstream gate:

- hierarchy-aware sibling expansion for split source chunks;
- query-adaptive diversity/MMR versus current per-path caps;
- graph expansion after strong seeds rather than as an assumed default;
- evidence-ledger hashes and evaluator-bound verdict derivation;
- hostile-code execution in a container or microVM.

## Ordered Next Steps

1. **Real curation and qualification:** generate drafts, supply curator-owned
   wrong patches and judges, review contamination, qualify the real calibration
   set, and retain every outcome and abort.
2. **Frozen retained preregistration:** freeze the retained calibration/holdout
   identities, minimum detectable effects, disjunctive gate, budgets, controls,
   model/agent identity, seeds, and artifact custody before viewing outcomes.
3. **Paired downstream runs:** run baseline and candidate arms on the same frozen
   tasks, with blinded context payloads and evaluator audits kept separate;
   retain outcomes, costs, locality, failures, and control results.
4. **Evidence-gated runtime design:** only after a valid retained gate result,
   design a default-off, non-destructive runtime anchor lifecycle with an explicit
   rollback. Otherwise hold the mechanism at benchmark scope.

R6 experiments and release work remain deferred until this sequence completes.
Runnable benchmark commands are maintained in
[`../howto/run-benchmarks.md`](../howto/run-benchmarks.md).

## Change Gates

- Documentation/claim changes: lint, focused tests, and `claims:check`.
- Benchmark substrate: build, product and benchmark type checks, full tests,
  safety/control fixtures, and exact diff review.
- Retrieval/ranking/storage: all above plus the deterministic blocking gate and
  affected commit-derived benchmark.
- Runtime defaults or public APIs: pre-registered holdout evidence, explicit
  rollback, and separate owner approval.

## Rollback And Risk Boundaries

- R4 is benchmark-only. Its CLI/modules can be removed without changing runtime
  storage, retrieval, MCP, product commands, or user data.
- Any source fingerprint or checkout snapshot change is a safety failure. Do not
  attempt automatic repair of user state.
- R5 is additive and default-off. Removing its sidecar/reranker requires no
  reingest or migration.
- Future anchor storage must be non-destructive and ignorable by older runtimes.
- Exact Node policy changes require a new policy version and requalification;
  silently widening the supported runtime would invalidate reproducibility.

## Release Track

Release remains optional and must not outrun evidence. Before publication:

```sh
npm run build
npm run lint
npm run lint:benchmarks
npm run claims:check
npm test
npm run smoke:package
npm run smoke:install
npm audit --json --all
```

`LICENSING.md` still requires a real commercial-license contact/purchase path
before monetized distribution.
