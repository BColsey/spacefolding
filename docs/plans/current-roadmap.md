# Current Roadmap

> **Status:** active as of 2026-07-10. This is the sole implementation-order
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
| R4.2 commit-derived candidate generation | **pending** | no generator exists yet |
| R4.3 bounded process execution | complete core | `6e8336e`, `f7b9fa9`, `843180e` |
| R4.3 independent clone isolation and checkout attestation | complete core | `4dade2f`, `f7b9fa9`, `7d1ae22` |
| R4.4 authoritative Node/file judges | complete core | `843180e` |
| R4.5 five-control qualification and JSON CLI | complete core | `9d77f4c` |
| R4.6 real qualified task set and claim registration | **pending/gated** | requires retained real-data evidence |
| R5.1 deterministic anchors, conditions, and bounded reranking | complete experimental core | `fa76604` |
| R5.2 longitudinal evaluator and downstream context-arm experiment | **pending** | no claim-valid run exists |
| R5.3 runtime storage/context-pack integration | **not started/gated** | requires a positive R5 result |
| R6 hierarchy, diversity, and graph experiments | deferred | one-at-a-time after R5 |

## R4 — Turn The Verifier Into Real Evidence

### Landed Contract

The benchmark-only verifier now provides:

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

1. Generate commit-derived candidates with parent revision, gold patch, touched
   hunks, explicit wrong-patch input, and judge placeholders. Generation must not
   certify tasks.
2. Curate judges and qualify a real calibration set. Retain accepted, rejected,
   input-invalid, indeterminate, and safety results without survivorship
   filtering.
3. Freeze a holdout split, minimum detectable effect, contamination checks,
   report hashes, and artifact-retention rules.
4. Add agent/context arms only after the task set passes qualification.
5. Register an R4/R5 claim only when its verdict is machine-derivable from
   retained evidence. Verifier infrastructure by itself is not a quality claim.

R4 exits when a real task set is reproducibly qualified, invalid tasks are
retained and explained, the live source remains unchanged across all outcomes,
and no hidden judge or patch evidence reaches future agent prompts.

## R5 — Evaluate Validity-Aware Temporal Context

### Landed Experimental Core

The benchmark-only R5 slice records versioned evidence anchors, derives recall
conditions deterministically, and re-ranks only a locked top-N pool. It preserves
base scores and object identity, treats future evidence as absent during replay,
honors explicit invalidation, and has a true `enabled: false` identity rollback.

The design is informed by
[RaMem](https://arxiv.org/abs/2606.22844) and
[LongMemEval-V2](https://arxiv.org/abs/2605.12493). Their results motivate the
hypothesis; they do not establish transfer to coding agents or Spacefolding.

### Next R5 Experiment

Build a longitudinal calibration/holdout dataset containing stale decisions,
renamed or removed symbols, repeated failures, upgrades, branch changes,
environment gotchas, false premises, and interrupted workflows. Compare:

- unchanged base ranking;
- validity-aware ranking;
- absent-anchor, shuffled-anchor, and future-anchor controls;
- stale/current positive controls;
- repeated deterministic execution.

Then run downstream arms under the R4 verifier: no supplied context, FTS/BM25F,
tunable agentic grep, current structural context, validity-aware context, oracle
context, and wrong/shuffled context. Self-search must be either locked or exposed
as an explicit baseline.

Pre-register a disjunctive gate before running: improve task success at bounded
cost, or reduce context cost under a task-success non-inferiority margin, without
regressing patch locality. Retrieval Hits@K alone cannot pass the gate.

Only a positive holdout result authorizes a non-destructive runtime anchor
storage/lifecycle design, context-pack diagnostics, and a production default-off
flag. No database migration or runtime API change is authorized yet.

## R6 — Later One-Variable Experiments

After R5 evidence, test one mechanism at a time under the same downstream gate:

- hierarchy-aware sibling expansion for split source chunks;
- query-adaptive diversity/MMR versus current per-path caps;
- graph expansion after strong seeds rather than as an assumed default;
- evidence-ledger hashes and evaluator-bound verdict derivation;
- hostile-code execution in a container or microVM.

## Ordered Next Steps

1. Implement R4.2 candidate generation.
2. Curate and qualify a real task set; preserve the full qualification funnel.
3. Freeze calibration/holdout statistics and evidence-retention rules.
4. Implement the R5 longitudinal evaluator and controls.
5. Run downstream context arms and derive a scoped verdict.
6. Promote runtime anchors only if that verdict passes the pre-registered gate.
7. Evaluate R6 mechanisms individually.
8. Consider release after evidence, licensing, packaging, and audit gates pass.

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
