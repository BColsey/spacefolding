# Spacefolding Roadmap

Make Spacefolding a dependable local context tool, then establish whether it
helps coding agents complete real tasks at an acceptable cost.

**Updated:** 2026-09-09. **Status:** planned work based on the repository review.
This is the sole authority for project priorities, implementation order, future
experiments, and release gates. Update this document instead of creating another
roadmap, handoff, next-steps file, or dated implementation plan. Historical plans
remain available through Git history.

## Contents

- [Purpose and evidence boundary](#purpose-and-evidence-boundary)
- [Milestones](#milestones)
- [1. Repair correctness and claim accuracy](#1-repair-correctness-and-claim-accuracy)
- [2. Make evidence independently reproducible](#2-make-evidence-independently-reproducible)
- [3. Qualify real calibration tasks](#3-qualify-real-calibration-tasks)
- [4. Run a frozen downstream comparison](#4-run-a-frozen-downstream-comparison)
- [5. Decide what earns further investment](#5-decide-what-earns-further-investment)
- [Verification and rollback](#verification-and-rollback)
- [Reference material](#reference-material)

## Purpose and evidence boundary

Spacefolding has two useful surfaces: a local code-context engine that returns
inspectable files, symbols, and snippets, and an evaluation harness that tests
context-management claims. Keep both focused on coding-agent outcomes.

The engine already implements SQLite storage, lexical/structural/vector retrieval,
context packs, compression, CLI, MCP, and inspection tools. The benchmark layer
already implements commit drafts, five-control qualification, retained outcome
ledgers, longitudinal controls, blinded context payloads, and promotion arithmetic.

The strongest historical retrieval claim is scoped to a particular GPU embedding
configuration and retrospective file localization. It beats FTS5 on first-result
accuracy on Django and TypeScript; BM25F leads that metric on Django and Rust.
These results do not establish better patches or lower actual agent costs.
See the [frozen retrieval report](../benchmarks/FROZEN-CLAIM.md).

There is no retained real task-success dataset, frozen downstream holdout, paired
agent/model result, or production validity-aware memory integration. Some
historical compression inputs are missing, and some claim text mixes metrics and
embedding configurations. Passing unit tests or `claims:check` cannot close those
evidence gaps. Existing claim labels remain subject to the corrections below.

## Milestones

| Order | Deliverable | Dependency | Completion evidence | Status |
| --- | --- | --- | --- | --- |
| 1 | Reliable current-file indexing, safe local serving, accurate claim wording | None | Regressions and review of affected claims | Locally verified: suite, types, package, default model/offline cache, Docker auth/persistence; broader platform/GPU coverage remains |
| 2 | Replayable evidence bundles and explicit statistical decisions | Claim corrections in 1; current-source experiments also require indexing fixes | Independent replay derives every promoted number and verdict | V2 cache/provenance and single-contrast decision gate implemented; historical custody/replay remains unresolved |
| 3 | Real, qualified calibration dataset | Relevant correctness fixes and evidence retention in 1–2 | Full qualification funnel, accepted tasks, contamination decisions | 21 real tasks qualified under a separate pinned Vitest policy; all 105 controls matched; both curation versions and full funnel retained |
| 4 | Frozen paired agent comparison | 3 and a reviewed agent runner | Retained holdout outcomes, costs, controls, and machine-derived decision | Pending |
| 5 | Continue, narrow, or stop decision; conditional temporal experiment/release | 4 | Scoped decision linked to retained evidence | Gated |

Documentation consolidation does not complete these milestones. Work can proceed
in parallel within a milestone when it does not weaken its dependencies or gates.

## 1. Repair correctness and claim accuracy

### Current-file indexing

Implemented repairs use canonical project ownership and explicit legacy adoption;
see [index ownership and rebuilding](configuration.md#index-ownership-and-rebuilding).
Ownership also covers fresh filesystem ingestion, snapshot separation, concurrent
scan deletion, persisted hook selection, and cross-connection vector backfills.
Provider repairs cover paired cross-encoder scoring, shared model download
caching, sidecar recovery/timer cleanup, and finite-command teardown. Real-model
and Docker checks remain release gates; passing offline regressions is not evidence
of empirical improvement. Async ONNX provider/reranker disposal remains deferred.

- Make project ingestion synchronize the current version of each file and
  reconcile deleted files within an identified project root. Keep deliberate
  append behavior for conversation/context items.
- Keep mixed-version index coverage: finding one matching chunk must not
  preserve obsolete chunk trees.
- Use consistent file-selection rules for initial ingestion, watcher startup,
  and updates, including `.gitignore` and explicit overrides.
- Define embedding-index compatibility by model identity/configuration as well
  as dimensions. Detect model changes and incomplete backfills before searching
  incompatible vectors; preserve a recoverable path to reindexing.

**Files:** `src/pipeline/orchestrator.ts`, `src/core/watcher.ts`,
`src/core/watch-paths.ts`, `src/storage/repository.ts`,
`src/storage/vector-index.ts`, and their existing tests.

**Gate:** edit → project reingest → retrieve returns current content; deletion
removes the file from retrieval; reopening/watcher startup does not resurrect old
versions. Cover mixed-version indexes, split chunks, project isolation, ignore
consistency, and same-dimensional model changes. Preserve unrelated projects and
non-file memories.

### Local serving and development setup

- Bind native SSE explicitly to loopback, validate Host/Origin, and define an
  authenticated opt-in before allowing remote exposure. Preserve stdio behavior.
- Explain that optional remote compression sends content to its configured
  endpoint; local operation depends on provider configuration.
- Pin/document the exact Node `22.17.0` environment required by the benchmark
  judge, with an actionable preflight. Set explicit initial file modes in the
  checkout-snapshot fixture so tests do not depend on the user's umask.

**Files:** `src/mcp/server.ts`, `docs/configuration.md`, `CONTRIBUTING.md`,
`tests/task-success-checkout-snapshot.test.ts`, and MCP transport tests.

**Gate:** local SSE works; unintended network exposure and invalid origins are
rejected; tests distinguish supported product runtimes from the exact benchmark
policy. Changing the judge policy requires versioning and requalification.

### Claims and measurement labels

- Correct the deterministic Recall@10 ablation numbers currently described as
  GPU Hits@1 in the README, frozen claim, and compression positive control.
  Trace each metric to its exact configuration and underlying observations.
- Keep retrospective localization separate from pre-fix task solving, and
  modeled retrieval costs separate from actual agent token use. Report the
  mutual-success denominator in grep cost comparisons and expose misses.
- Audit compression and pattern language for unsupported losslessness,
  mechanism, novelty, and family-generalization claims. Distinguish compressing
  the indexed corpus from compressing a retrieved prompt.
- Label results without retained inputs as historical and unverified until
  replayed. A positive control must be checked against the declared metric and
  configuration before a candidate result is eligible for interpretation.

**Files:** `README.md`, `CLAIMS.md`, `benchmarks/FROZEN-CLAIM.md`,
`benchmarks/COMPRESSION-CLAIM.md`, `benchmarks/GREP-HEADTOHEAD.md`,
`benchmarks/claims/compression-losslessness.json`, and affected report code.

**Gate:** every headline identifies metric, denominator, corpus revision,
embedding configuration, and evidence status. Claims with missing or mismatched
controls are held rather than silently rewritten as successful experiments.

## 2. Make evidence independently reproducible

Manifest v2 now binds corpus, dataset, implementation, model/runtime artifacts,
and resolved configuration; unknown external identities disable cache reuse and
new statistical eligibility. The single-contrast v2 gate distinguishes
non-inferiority, harm, uncertainty, and invalid evidence using actual baseline
controls and per-task vector/fallback observations. See the
[provenance and decision contract](reference/benchmark-provenance.md).
These mechanisms do not restore unretained historical artifacts or prove custody.

- Retain exact corpus revisions and content hashes, task identities, source
  revision, model/checkpoint identities, dependency versions, seeds, commands,
  per-task outcomes, and derived reports. Hash-based consistency checks do not
  establish who produced an artifact or when; record custody separately.
- Use `/tmp` where current CLIs require local staging, then preserve a reviewed
  immutable bundle in durable storage with a committed manifest and retrieval
  instructions. Temporary paths are not the publication record.
- Bind benchmark caches to corpus content/revision as well as configuration.
  Changed source must invalidate cached retrieval artifacts for every arm.
- Re-run missing historical experiments only within an explicit compute budget.
  If reproduction is infeasible, retain their unverified status and keep them
  out of new promotion decisions.
- Generate published tables and verdicts from retained inputs. Separate harmful,
  acceptably non-inferior, and inconclusive outcomes: failing to detect harm is
  not proof of acceptable loss. Freeze margins, resampling units, multiplicity
  handling, and treatment of repeated seeds before new outcomes are observed.

**Files:** `benchmarks/evaluate.ts`, `benchmarks/manifest.ts`,
`benchmarks/claim-registry.ts`, `benchmarks/compression-claim-report.ts`,
`benchmarks/claims/`, and `docs/howto/run-benchmarks.md`.

**Gate:** a clean checkout plus the published evidence bundle can regenerate
each promoted table and verdict. Missing inputs, mismatched revisions, invalid
controls, and incomplete grids fail explicitly. Registry integrity and empirical
verification remain distinct results.

## 3. Qualify real calibration tasks

The [real calibration funnel](../benchmarks/task-success/calibration/qualification-funnel.json)
retains 50 drafts, 21 curated tasks, all outcomes from both executed curation
versions, qualified subsets, review decisions and policy source archives. The
first run accepted 18 and rejected three incomplete judge fixtures; the corrected
version qualified all 21 with every gold/wrong patch unchanged. All 105 controls
matched, repeated gold agreed and source checkouts were preserved.

The separately versioned `vitest-4.1.9-node-22.17.0-v1` policy leaves the original
Node-test judge unchanged. These are AI-assisted, bounded behavioral witnesses
from one repository, including two API implementation tasks. They are not unseen
holdout evidence or a powered agent comparison. Accessible fix history and
calibration artifacts must still be excluded from future agent workspaces.

Start with approximately **20–30 real calibration tasks** to test the evaluation
process and estimate the sample needed for a later holdout. This pilot is not a
superiority claim or a substitute for a powered comparison.

- Generate drafts from operator-trusted repositories and use each task's exact
  pre-fix revision. A curator supplies the wrong patch and deterministic judge.
- Review task text, gold/wrong patches, test scope, repository history, and
  allowed context for answer leakage. Keep fixes and hidden judges out of agent
  prompts and searchable material; a pre-fix working tree alone is insufficient
  if later history remains accessible.
- Run all five existing controls: pre-patch fails, gold passes, untouched no-op
  fails, wrong patch fails, and repeated gold agrees.
- Retain every accepted, rejected, invalid, indeterminate, safety, and unrun
  outcome with reasons. Zero accepted tasks or a safety violation produces an
  abort record, not a qualified dataset.
- Use pilot outcomes to estimate qualification yield, task difficulty, variance,
  runtime, and cost. Freeze the minimum detectable effect and holdout size from
  that information before examining candidate holdout performance.

**Existing implementation:** `benchmarks/task-success/`. Follow the
[task-success contract](reference/task-success-contract.md) and
[benchmark commands](howto/run-benchmarks.md).

**Gate:** the real calibration dataset qualifies reproducibly, its full funnel
and contamination decisions are retained, source checkouts remain unchanged, and
the accepted tasks distinguish valid fixes from the negative controls.

## 4. Run a frozen downstream comparison

### Runner and frozen protocol

The context-arm materializer is currently a dry-run library with no agent/model
execution. Add only the runner needed to consume its public `agentPayloads`,
capture patches and actual usage, and invoke the qualified judges. Keep
`evaluatorAudit`, gold patches, and hidden evidence outside the agent boundary.

Before exposing agent-generated code to execution, establish a container with
filesystem/network isolation and resource limits, or a microVM. Existing
disposable clones and process groups are for operator-trusted code and do not
provide hostile-code isolation.

Freeze holdout task identities with repository/time separation from calibration,
agent/model version, prompts, seeds/repetitions, context and execution budgets,
tool permissions, timeouts, judging rules, statistical margins, and artifact
custody before any candidate holdout run.

### Comparison arms and outcomes

- Compare no supplied context, a strong lexical baseline selected on calibration
  (BM25F/FTS5), and current structural context on the same tasks.
- Fix search permissions across arms. The current materializer sets self-search
  to `none`; an agentic grep/self-search arm needs an explicit protocol and must
  include its searches in the measured cost. Do not label a static grep output
  as a functioning agent baseline.
- Include oracle or known-good context as a sensitivity control where feasible,
  and same-budget wrong/shuffled context as negative controls. Treat these as
  controls, not deployable competitors.
- Measure executable task success, actual input/output tokens, model cost,
  elapsed time, patch locality, and unrelated edits. Report index/build overhead
  and its amortization separately. Retrieval Hits@K remains a diagnostic.
- Retain paired results for all tasks, including misses, invalid runs, timeouts,
  and errors. Follow frozen handling rules; never restrict the main comparison
  to tasks both arms happened to solve.

**Gate:** use a pre-registered paired decision: either better task success within
a cost bound, or materially lower cost while the success confidence interval
stays within a predefined non-inferiority margin. Neither branch may regress
patch locality beyond its frozen bound. Failed controls or insufficient evidence
produce invalid/inconclusive outcomes. The existing promotion gate's `eligible`
label means protocol eligibility, not independent proof or runtime authorization.

## 5. Decide what earns further investment

| Result | Decision |
| --- | --- |
| Retained holdout supports a scoped success or cost advantage | Continue the engine for the demonstrated repositories/tasks/configuration; validate local usability with a small external pilot |
| No agent advantage, but reproducible diagnostics/evaluation are useful | Narrow investment to the evaluation harness and context inspection |
| Results are inconclusive | Report the uncertainty; use a new preregistration and fresh holdout for further experiments |
| Neither agent utility nor evaluation value justifies maintenance | Stop feature expansion and document the maintenance decision here |

Only after the base comparison works, evaluate **one temporal-validity mechanism**
on real longitudinal tasks: stale decisions, renamed/removed symbols, branch or
environment changes, repeated failures, and interrupted work. Compare the locked
base pool against validity-aware reranking, absent/shuffled anchors, future-anchor
replay, stale/current positive controls, and repeatability. Apply the same
downstream success/cost/locality gate. A negative result leaves the mechanism at
benchmark scope.

A supported temporal result is a prerequisite for a separate reviewed runtime
design with default-off integration, additive storage, explicit invalidation,
and an identity rollback. Hierarchy, diversity/MMR, graph expansion, and further
compressor/reranker sweeps remain deferred one-variable experiments. General graph
platforms, cluster serving, graph DSLs, and enterprise policy are outside the
current purpose.

Release is conditional on the decision above. Before a user-facing release,
exercise an installed package through deterministic ingest → retrieve, verify
Docker's advertised provider capabilities, review dependency findings, and make
the commercial-license contact path concrete. A limited research-tool release
must accurately state its evidence limits. See [licensing](../LICENSING.md).

## Verification and rollback

Documentation-only changes require link/reference checks, `git diff --check`,
and `npm run claims:check` when claim navigation changes. Runtime and benchmark
changes require build, both TypeScript checks, and relevant regression tests;
run the full suite for shared retrieval/storage or evaluation infrastructure.
Use Node `22.17.0` for the current judge policy (`.nvmrc`); `npm test` now checks
that runtime up front. The permission fixture sets its initial mode explicitly,
so the suite no longer requires a particular umask.

```sh
umask 0022
npm run build
npm run lint
npm run lint:benchmarks
npm run claims:check
npm test
```

Retrieval/ranking changes also require the frozen deterministic non-regression
gate and affected real-data comparisons. The CPU gate guards software stability;
it does not reproduce GPU superiority claims. Commands and artifact constraints
are maintained in the [benchmark guide](howto/run-benchmarks.md).

Keep changes small and reversible. Back up the index before storage work, confine
file reconciliation to its project, and retain a rebuild path. Preserve stdio
while changing SSE. Keep experiments outside production defaults; removing them
must leave user data usable. Never repair a benchmark safety violation by
modifying the user's source checkout. Production dependencies, public API changes,
and destructive Git operations require separate review before implementation.

## Reference material

- [Documentation index](index.md): user guides and implemented behavior.
- [Claims registry](../CLAIMS.md): historical and registered claims with evidence limits.
- [Task-success contract](reference/task-success-contract.md): schemas, controls, isolation, and retention.
- [Validity-aware context](reference/validity-aware-context.md): implemented experimental protocol and boundaries.
- [Benchmark guide](howto/run-benchmarks.md): executable commands and input/output contracts.

Reference documents describe behavior and evidence. Future priorities and phase
status belong only in this roadmap.
