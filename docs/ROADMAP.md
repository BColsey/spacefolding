# Spacefolding Roadmap

Make Spacefolding a dependable local context tool, then establish whether it
helps coding agents complete real tasks at an acceptable cost.

**Updated** 2026-12-24 UTC

**Keep full chunks first** and spend spare capacity on
[matching source lines](PATTERN-compress-overflow.md). The [public replay](../benchmarks/PACK-COVERAGE.md)
shows why both retrieval and packing matter. Keep text search as a baseline.
Neither [literal](../benchmarks/edit-pilot/README.md#literal-edit-results)
nor [numbered](../benchmarks/edit-pilot/README.md#numbered-edit-results)
edits passed any of the 21 tasks with known locations.
**Check the editor before tuning the ranker.** Establish that it can solve
calibration tasks with sufficient source and output space. Spend a fresh
holdout only when the comparison can distinguish the alternatives.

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
- [Measure what survives the context budget](#measure-what-survives-the-context-budget)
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

The paired model results use the retained 21 tasks from this repository.
They are calibration only. There is no frozen downstream holdout or production
validity-aware memory integration. Some historical compression inputs are
missing. Passing unit tests or `claims:check` cannot close those evidence gaps.

## Milestones

| Order | Deliverable | Dependency | Completion evidence | Status |
| --- | --- | --- | --- | --- |
| 1 | Reliable current-file indexing, safe local serving, accurate claim wording | None | Regressions and review of affected claims | Locally verified: suite, types, package, default model/offline cache, Docker auth/persistence; broader platform/GPU coverage remains |
| 2 | Replayable evidence bundles and explicit statistical decisions | Claim corrections in 1; current-source experiments also require indexing fixes | Independent replay derives every promoted number and verdict | V2 cache/provenance and single-contrast decision gate implemented; historical custody/replay remains unresolved |
| 3 | Real, qualified calibration dataset | Relevant correctness fixes and evidence retention in 1–2 | Full qualification funnel, accepted tasks, contamination decisions | 21 real tasks qualified under a separate pinned Vitest policy; all 105 controls matched; both curation versions and full funnel retained |
| 3a | Verify which source lines survive selection | Stable pre-fix inputs and working retrieval | Repeated calibration runs, paired controls and limits checked on independent projects | Implemented and replayed on 250 public issues. A separate 127-issue experiment rejected a change in allocation. |
| 3b | Check editing feasibility | 3 and isolated candidate execution | Rebuild the inputs, reproduce all controls, count every attempt and check which edits passed | [Local model pilot](../benchmarks/edit-pilot/README.md) completed with two editing formats and a check of the lines changed. Too few successes to choose a policy. |
| 4 | Frozen paired agent comparison | 3b and a reviewed agent runner | Retained holdout outcomes, costs, controls, and machine-derived decision | Blocked on establishing editor sensitivity and selecting independent tasks |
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
caching, sidecar recovery, finite-command teardown and deferred ONNX disposal
after active calls finish. [Local provider configuration](configuration.md#local-reranking)
lists the tested optional checkpoints. Real-model and Docker checks remain
release checks. These checks establish operability only.

### Performance and consistency checks

- Loading services and models on demand reduced median CLI startup through
  exit from 724 to 148 ms for help and 770 to 152 ms for health. We rotated
  `04553a8`, `e245b33` and `4cf2e54` over five fresh processes per command
  on one logical CPU. Standard output matched. With four development
  processes sharing that CPU, median backfill time using the test sidecar
  fell from 9.1 to 2.8 seconds. This measures startup and cleanup with a
  fixed reply. Real model initialization still costs time on first use.
- A [single search](concepts/retrieval-pipeline.md#concurrent-file-updates)
  reads scores, shortlisted source and dependency hints together. A second
  writer can update the index while embedding or reranking. Tests exercise
  both boundaries and recovery from an interrupted vector cache build.
  A paired replay on the 51-file fixture matched all 570 full responses
  across 19 tasks, five strategies, three modes and two reranker settings.
- The [deterministic reader](concepts/retrieval-pipeline.md#repeated-deterministic-queries)
  can reuse structural fields. We compared `57d4916` with `1d6b6f7` on
  one index of 78 compiler files at TypeScript `f3d3968`, using the last
  20 non-merge compiler commit subjects twice in alternating order.
  Median time fell from 812 to 438 ms. A rebuild measured 793 to 447 ms.
  All responses matched in both runs. The warm reader used
  roughly 14 MiB more JavaScript heap. Measure memory and cold startup
  separately before increasing the cache limits.
- With BGE and the optional keyword reranker, preserving ordinary exact
  symbol matches for direct identifier queries improved first-file hits
  from 7 to 15 of 18 on the fixture and 11 to 23 of 30 in the compiler.
  Each probe used a quoted, unambiguous name. Applying the same bonus to
  ordinary words in longer requests lost a hit with the local cross-encoder.
  The narrower fix preserved the top path on the 19 fixture questions and
  20 compiler commit subjects. Keep reranking off by default.
- Reusing compiled [Git ignore rules](https://git-scm.com/docs/gitignore)
  reduced median filtering time from 116 to 2.9 seconds on a 21,233-path
  sample from eight repositories. The larger replay agreed with Git on
  317,114 tracked and hypothetical paths after project exclusions. Literal
  POSIX backslashes have a [separate exclusion](configuration.md#index-ownership-and-rebuilding)
  because they can alias nested files. The timing covers filtering alone.

#### Scaling the deterministic reader

Streaming source once per query and filtering repeated reference names
reduced both time and peak memory. Comparing `441246c` with `e045aca` on
the compiler sample above, the median fell from 413 to 272 ms. A clean
rebuild measured 405 to 268 ms. All 40 pairs matched in each run. The
extra heap retained by the warm reader fell from about 14 to 9 MiB.

We also built one index per source tree and ran two pairs of fresh
processes in opposite orders on one logical CPU. Each made 12 focused
structural queries with a 4,096-token budget and 20 candidates. The
table gives the median after the first query in each process (22
observations per version per build) and the highest process memory
across both builds, including the first query.

| Input | Chunks | First build, ms | Rebuild, ms | Peak MiB |
| --- | ---: | ---: | ---: | ---: |
| Django `0a2bc6d` | 1,656 | 586 → 356 | 415 → 238 | 242 → 148 |
| Rust compiler `d1fc603` | 7,213 | 3,427 → 2,056 | 3,450 → 2,137 | 723 → 309 |
| VS Code `4b509f7` | 17,963 | 11,023 → 6,150 | 9,867 → 6,414 | 1,576 → 686 |

Each build matched all 72 paired responses. We used regular, nonempty
source files up to 256 KiB under `django` (Python), `compiler` (Rust)
and `src/vs` (TypeScript) with the deterministic chunker. Django and
Rust used the latest non-merge commit subjects for those directories.
The shallow VS Code checkout used evenly spaced file paths.

We then compared `e045aca` with `7e947a2` on the same inputs. The
[reader](concepts/retrieval-pipeline.md#repeated-deterministic-queries)
skips an extra exact-match search on prose and can share a bounded set
of reference names when the full symbol index exceeds the cache limit.
All 72 paired responses matched on each build. The table uses the same
timing method as above. Compare versions within a column.

| Input | Later searches, ms | Later searches after rebuild, ms |
| --- | ---: | ---: |
| Django | 309 → 160 | 344 → 241 |
| Rust compiler | 2,579 → 1,623 | 3,032 → 1,754 |
| VS Code | 7,537 → 5,453 | 7,411 → 5,591 |

First searches can still cost more. On VS Code, the first search took
7.11 → 8.45 seconds and 6.79 → 6.82 seconds on the rebuild. On the
TypeScript sample, both 40-pair runs matched exactly. Median time fell
from 283 to 187 ms and from 325 to 228 ms. The p95 rose from 416 to
435 ms and from 492 to 548 ms. Measure the [first search and the tail](howto/run-benchmarks.md#profile-indexing-and-search)
separately before expanding reuse. To roll back this optimization, revert
`7e947a2` and rebuild. It has no on-disk format change.

These are local engineering checks on a shared Linux machine. Absolute times,
synthetic lookups and retrospective commit subjects cannot predict agent cost.

#### Paired reader replay

We compared `b7bab05` with `488752c` on the same SQLite index and repeated
the comparison on an index built by the new version. The
[reader](concepts/retrieval-pipeline.md#repeated-deterministic-queries)
reuses scores for adjacent chunks of the same file, filters impossible
symbol matches and can keep a bounded vocabulary on large indexes.
All **464 paired searches** matched, including the first calls. We checked
the entire serialized response in each pair. Repeating queries across
workers and indexes does not give us 464 independent queries.

The table shows old → new median elapsed time. The percentage is the
change relative to the old median, computed before rounding. The last
column shows how much the median moved between two pairs of processes
running the **same old build**. A negative value means less time.

| Workload | First index, ms | Rebuilt index, ms | Same build |
| --- | ---: | ---: | ---: |
| TypeScript commit subjects | 272 → 288 (+5.7%) | 213 → 196 (−8.0%) | +3.0% |
| TypeScript names | 406 → 400 (−1.3%) | 276 → 279 (+1.1%) | −7.4% |
| Django commit subjects | 176 → 160 (−8.7%) | 152 → 150 (−1.6%) | −5.2% |
| Rust commit subjects | 1,158 → 1,091 (−5.8%) | 1,242 → 1,186 (−4.5%) | +1.7% |
| VS Code paths | 4,536 → 3,671 (−19.1%) | 4,564 → 3,497 (−23.4%) | +1.4% |
| BGE, TypeScript commit subjects | 268 → 216 (−19.5%) | 265 → 213 (−19.3%) | −1.9% |
| BGE, TypeScript names | 238 → 194 (−18.3%) | 227 → 188 (−17.0%) | +9.3% |

The largest tree was VS Code with 17,963 chunks. Median time for
later path searches fell by 19.1% and 23.4%. The p95 went from 5,421
to 5,309 ms and from 5,776 to 4,554 ms. In an exploratory check we
paired the same query in adjacent processes (1 with 2, 4 with 3).
The new build was faster in 21 of 22 later calls on the first index
and all 22 on the rebuild. Each process searched the same 11 paths
after its first call.

On the first index, peak process memory went from 520 to 424 MiB while
median retained JavaScript heap growth rose from 25.0 to 29.3 MiB.
Peak memory varied by 32.3% even in the same-build control. Treat the
memory figures with caution. Both deterministic TypeScript workloads
changed direction on the rebuild.

**How to read the timings.** For each workload, four fresh processes
ran in the order old, new, new, old on the first index and in reverse
on the rebuild. We ran the control on its own index between these
comparisons. Workloads ran in sequence on a shared Linux Xeon E5-2690 v2
host. Node 22.17.0 started on logical CPU 15. Native ONNX threads could
use other cores.

- The first five rows used deterministic embeddings, focused structural
  retrieval, 20 candidates and 4,096 estimated content tokens. We kept
  the first call separate, leaving 38 timed searches per build for each
  TypeScript row and 22 for each other row per index.
- The last two used default local retrieval on the same TypeScript
  queries with the cached `Xenova/bge-small-en-v1.5` model. Each process
  made three warm-up calls followed by 20 measured searches. Different
  settings make these rows unsuitable for isolating model cost.

[Research on JIT warm-up](https://arxiv.org/abs/1602.00602) cautions
against assuming that dropping the first search establishes steady
state. We included a [same-condition control](https://www.frontiersin.org/journals/computer-science/articles/10.3389/fcomp.2026.1928487/full)
to show run-to-run variation. One control per workload cannot establish
a confidence interval or a speed guarantee.

[Download the timings and offline verifier](https://github.com/BColsey/spacefolding/releases/tag/benchmark-reader-replay-488752c)
or [replay the comparison](howto/run-benchmarks.md#compare-two-reader-builds-offline).
To roll back the vocabulary change, revert `c5bc6b1`. To roll back
the SQLite changes, revert `74e6217`. Rebuild after either change.
There is no on-disk migration.

#### Current retrieval gates

The [deterministic run at `488752c`](https://github.com/BColsey/spacefolding/actions/runs/51484155190)
passed the fixed-input non-regression gate. On ten live tasks, focused
recall averaged 76.7%, precision 30.2% and estimated content 11,153.5
tokens. The focused check passed. The preceding engine at `b7bab05`
produced the same per-task results on identical files across all four
reports. The live corpus changes as the project evolves.

The informational live ranking check still fails. On 19 queries the
structural advantage over FTS in recall at ten was 2.6 percentage points
with a paired 95% interval of −3.5 to 10.5. This clears the five-point
non-inferiority margin. First-result accuracy differed by 21.1 points
with an interval of 0 to 42.1. The gate requires a lower bound strictly
above zero. Keep both checks when changing selection or ranking.

### Index maintenance checks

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

Vitest 4.1.12 includes fixes for [file access](https://github.com/advisories/GHSA-82fw-gwwq-j7x9)
and [mock registration](https://github.com/advisories/GHSA-qxg6-89mg-rqv8).
The [calibration replay](howto/run-benchmarks.md#3-qualify-every-curated-task)
matched all 105 control outcomes and test event digests on the patched
runtime. Keep older policies readable for historical evidence and use
only the current policy for new executions.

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

[Reranker replay](reference/benchmark-provenance.md#reranker-comparisons)
now checks the ordered candidate chunks and recomputes scores. On the
51-file fixture, a relevant file ranked first on 18 of 19 tasks with
the oracle, up from 10 without it. Single-worker and two-worker runs agreed.
The oracle uses the answer key. This measures the available improvement
in a 20-chunk window.

With local BGE Small embeddings, the oracle reached 17 of 19 tasks.
The [MS MARCO MiniLM reranker](configuration.md#local-reranking) changed
first-file hits from six to nine. The paired interval for this difference
included zero. Mean recall at ten fell by 13.2 percentage points (paired
95% interval −26.3 to −3.5). Repeating the run reproduced every ranked
row. Keep this model opt-in. The fixture is too small to settle claims
about other repositories or embedding providers.

We also found a case where every remaining chunk had a vector after
eviction removed whole files. A limit of one retained 14 of the 51
fixture paths. Ranking, focused evaluation and profiling now reject
missing paths and incomplete splits. Deleting one child from a disposable
cache also failed validation with all 51 paths still present. Fresh and
cached runs with intact inputs agreed on all 171 task and strategy pairs.

On the Rust compiler index above, we held the engine at `02b58b8` and
compared its benchmark workers with `061ecb0`. Each fresh process ran
one worker on three queries, twice in reversed order. The highest process
memory fell from 235 to 164 MiB for FTS, 431 to 262 MiB for BM25F and
225 to 134 MiB for keyword search. All per-task results matched. Keyword
search shares a pass across up to eight questions to avoid reading an
entire database per question.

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

The current `vitest-4.1.12-node-22.17.0-v1` policy leaves the original
Node-test judge unchanged. The retained v1 and v2 runs used Vitest 4.1.9.
These are AI-assisted, bounded behavioral witnesses
from one repository, including two API implementation tasks. They are not unseen
holdout evidence or a powered agent comparison. Accessible fix history and
calibration artifacts must still be excluded from future agent workspaces.

Use the **21 qualified tasks** to test the evaluation process and estimate
the sample needed for a later holdout. Reserve claims about agent performance
for a powered comparison on independent tasks.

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

## Measure what survives the context budget

The immediate question is whether a coding agent can see the relevant source
when a high-ranked chunk is larger than the remaining budget. A path alone
can score a file hit. It gives the editor no code to work with.

| Priority | Work | Decision rule |
| --- | --- | --- |
| 1 | Replay every qualified task on its pre-fix source tree. Compare the same ranked candidates at 512, 1,024, 2,048 and 4,096 estimated content tokens. | Require exact path and contiguous old-side hunk text for credit. Include every miss. Reject missing revisions, ambiguous targets and budget violations. |
| 2 | Use one content estimator, count each omission once, and protect split boundaries. | Test oversized inputs, repeated candidates, overlapping chunks, Unicode and optional compressors. Keep the frozen ranking gate unchanged. |
| 3 | Spend spare capacity on complete source lines around query matches. Compare with references, leading lines under the same allocation and whole files under the same total limit. | Preserve all full chunks. Require reproducible additional hunk coverage over references, check both source controls and report per-task losses. Keep weak variants experimental. |
| 4 | Repeat on independent languages and the local embedding model. Then freeze the downstream comparison below. | Treat patch locations as a diagnostic. Only paired task outcomes can support a claim about patch quality or cost. |

### Research behind the choices

- [ContextBench](https://arxiv.org/abs/2602.05892) publishes [human-annotated
  contexts](https://huggingface.co/datasets/Contextbench/ContextBench).
  These can include supporting definitions outside the edit itself. We
  replayed four repositories from this dataset on their pre-fix source.
- [SWE-Explore](https://arxiv.org/abs/2606.07297) evaluates ranked regions
  under a line limit. Its [848 public issues](https://huggingface.co/datasets/SWE-Explore-Bench/SWE-Explore-Bench)
  distinguish core and optional lines using successful repair trajectories.
  Keep its [evaluation kit](https://github.com/Qiushao-E/SWE-Explore-Bench)
  for a separate check of which supporting lines survive selection.
- [Agent Retrieval Bench](https://arxiv.org/abs/2607.24882) distinguishes
  ranking from the evidence that fits. We score the candidate pool before
  selection. The [released tasks and tools](https://github.com/eyuansu62/agent-retrieval-bench)
  can also test abstention when a repository has no useful local answer.
- [Does a Language Server Save Tokens for Coding Agents?](https://arxiv.org/abs/2608.13568)
  reports different outcomes for locating definitions, finding references
  and editing files. [How Should Agents See Code?](https://arxiv.org/abs/2611.07286)
  also finds that the value of a repository view depends on the task.
  Keep exact-name requests separate from caller queries. Count the source
  lost from supporting excerpts alongside gains in definition coverage.
- [CORE-Bench](https://arxiv.org/abs/2606.11864) separates locating a change
  from finding supporting code. Its [data](https://huggingface.co/datasets/zhangfw123/CORE-Bench)
  and [evaluation tools](https://github.com/zhangfw123/CORE-Bench-Eval) are
  available. [RepoNav](https://arxiv.org/abs/2609.08355) explores comparing
  multiple symbols in the same file. Keep direct lookups separate from
  tasks where the agent must discover a name or choose among several matches.
- [CodePromptZip](https://aclanthology.org/2026.findings-acl.1384/) and
  [RepoDistill](https://aclanthology.org/2026.findings-acl.217/) investigate
  code-aware compression and budget allocation. Test a simpler local design
  that copies contiguous lines after retrieval. It needs no extra inference
  and leaves indexed code available in full. This is a design hypothesis,
  with no claim of research priority.
- [cAST](https://aclanthology.org/2025.findings-emnlp.430/) uses syntax
  trees to keep related code together. A [controlled comparison on
  RepoEval and CrossCodeEval](https://arxiv.org/abs/2605.04763) found
  weaker RepoEval results with function-only chunks and a strong effect
  from the context limit. Test boundaries and budget separately. These
  studies do not predict the outcome for a reader who knows the name.
- [Skip the Compressor](https://arxiv.org/abs/2610.21073) reports better
  patch outcomes from selecting complete files in a 300-issue SWE-rebench
  experiment. Include a whole-file control at each budget. Our greedy
  control uses the existing ranking and differs from their CQ2-CARE selector.
  Repeat the comparison with executable tests and realistic prompt sizes.
- [Rivet](https://arxiv.org/abs/2610.34967) considers callers, helpers and
  configuration when allocating context. First inspect misses where the
  candidate pool lacks supporting code. Test expansion only after the
  paired comparison, keeping the total budget and base ranking fixed.
- [Context Has a Price](https://arxiv.org/abs/2611.22238) reports cases where
  less searching cost more overall. Track cached and uncached input separately,
  count generated tokens and follow-up tool calls, and isolate cache reuse
  between arms in the downstream experiment.

### Implementation and next decision

The [selector](PATTERN-compress-overflow.md) keeps full chunks, then scans
oversized code for consecutive lines that match the query. It discounts
repeated evidence across sibling chunks and accounts for clipping markers.
The inspector shows both the result and the indexed source. The [coverage
report](../benchmarks/PACK-COVERAGE.md) separates ranking misses from losses
during packing and reports cases where a simpler control wins.

For [direct name lookups](../benchmarks/PACK-COVERAGE.md#fitting-a-definition-on-retry),
recovering signature ranges improved complete definitions from 798 to
827 of 1,371 at 1,024 estimated content tokens. Retrying failed fits
raised this to 832. The retry preserved the earlier hits and removed
96 nonblank lines from seven supporting excerpts. A first version lost
name mentions on CPython, so the retry now leaves successful fits alone.
The 147 editing pilot requests remained byte-identical. Before trying
this on prose, measure whether losing caller and helper lines affects
actual edits. To back out the retry alone, revert `5b14dab` and rebuild.
The index and the replay tool are independent of that change.

In the [TypeScript timing check](../benchmarks/PACK-COVERAGE.md#retrieval-time-on-the-same-typescript-index),
median local retrieval time fell from 601 to 301 ms on a shared index
with identical rankings. Query embedding took about 13 ms on both builds.
Keep the per-query caches and narrow SQLite reads. Test larger and colder
indexes before setting a latency target.

At 1,024 estimated tokens, local structural retrieval returned a complete
annotated region on 54 of 250 issues. Leading lines reached 50 with the same
allowances. Django accounted for the net gain. The text strategy reached 65
with the new selector. The [miss analysis](../benchmarks/PACK-COVERAGE.md#where-did-a-complete-region-go-missing)
found 80 issues with targets but no complete region in the local candidate
pool. Another 101 lost every complete region during packing.

The [earlier build](../benchmarks/PACK-COVERAGE.md#how-much-changed-from-the-earlier-build)
reached 31 issues at the same limit. With adaptive defaults the change
from 116 to 118 was inconclusive. Scoring the same packs against
[edit locations](../benchmarks/PACK-COVERAGE.md#did-the-packs-show-the-code-people-edited)
confirmed a gain at 1,024. The current build showed every eligible edit
location on just 27 of the 250 issues. Require executable tests before
drawing conclusions about patch success.

Both builds spent more than 2,000 tokens on average for the formatted
Markdown at a 1,024 content limit under either tested encoding. Count the
final model input when comparing costs. Keep the engine's inexpensive
content estimate for selection. For clients that control serialization,
[counting compact JSON](../benchmarks/PACK-COVERAGE.md#what-survives-a-strict-client-limit)
enforced the input allowance but reduced coverage. A fixed discount on
the content budget lost useful code at larger limits. Keep that choice
with the caller.

**Keep full chunks first.** On [127 additional issues](../benchmarks/PACK-COVERAGE.md#should-an-oversized-result-get-space-first),
we tested reserving up to 384 tokens for the first oversized code result.
At 1,024 tokens the local model reached 17 issues under either policy.
Reservation displaced 42 full chunks and reduced complete regions from
38 to 31. Gains under the two offline rankings did not carry over.

1. Keep text search as a strong baseline. Use the seven projects above for
   diagnostics only. Freeze separate repositories and dates for the paired
   downstream comparison.
2. Measure the full rendered prompt, including diagnostics, with the target
   model's tokenizer. Compare fixed limits and the normal adaptive setting.
   Retain omissions, unsuccessful requests and follow-up source reads, and
   count items and bytes examined beside tokens when comparing read
   strategies. [Extra reads](../benchmarks/PACK-COVERAGE.md#which-extra-reads-recover-a-reference)
   found a reference on more issues with query excerpts and completed more
   issues with whole files; keep both out of the defaults until an editor
   run shows an effect on tasks.
3. Use executable tests to decide whether excerpts help on a task. Inspect
   missed imports and supporting definitions separately. Only revisit ranking
   or allocation once those outcomes identify a specific failure to fix.

Keep the diagnostic independent of release gates. To roll back missing
range recovery alone, revert `1e91378` and rerun the lookup replay.
To disable all direct name handling, skip the range read in `retrieveSnapshot`
and remove the `fitDefinition` call in the orchestrator. For a broader
excerpt regression, bypass the call to `codeExcerpt` and use
the existing provider fallback. Keep the accounting fixes, regenerate
packs and rerun the frozen gate. No data migration is needed.

## 4. Run a frozen downstream comparison

### Calibration decision

The [paired trial](../benchmarks/edit-pilot/README.md) used a local
Qwen2.5-Coder-7B editor, one request per task and condition, and no tools.
Only the leading-lines control recorded a pass. A single success does not
justify switching selectors. Keep these questions separate.

1. **What can be expressed?** A complete whole-line rendering of the
   reviewed fix fit the response cap on eight tasks. Text and structural
   packs each showed all required matches on just one of those tasks.
   Trimming unchanged edges raised the fitting count to ten and left
   the visible count at one. Those counts describe specific encodings.
   Other correct implementations may be shorter.
2. **Where did edits land?** Of the 11 applicable literal edits with
   known locations, six touched a [reviewed line or insertion point](../benchmarks/edit-pilot/README.md#where-did-the-edits-land).
   One of eight applicable numbered edits did. No candidate covered every
   site. Match locations and test outcomes separately. A correct alternative
   can touch different lines.
3. **What can the model solve?** The known-location control exposed every
   match for those ten compact fixes and still had no passes. Numbering
   added 24,087 input tokens across 63 paired requests without a test gain.
4. **What if the change is fully specified?** In the
   [single-operator control](../benchmarks/edit-pilot/README.md#operator-results),
   literal edits repaired 14 of 16 deliberately flipped comparisons and
   numbered edits repaired four. Neither format explicitly skipped any
   clean case. The validators prevented changes in 15 and six clean
   cases respectively. Always distinguish explicit skips, invalid edits and
   edits that actually change a clean file.
5. **Does a separate decision help?** On the
   [other 16 files](../benchmarks/edit-pilot/README.md#does-an-explicit-choice-prevent-unnecessary-edits),
   both literal formats repaired the same 14 comparisons. Making the
   model choose `keep` or `edit` increased pairs passing both checks from
   zero to two and cut unnecessary edits from seven to five. Output rose
   from 1,266 to 1,735 tokens. Keep this as an experimental control.
6. **What can a client recover by reading more?** In a
   [whole-file simulation](../benchmarks/edit-pilot/README.md#what-can-another-file-read-recover),
   the ten candidates included every changed path on 17 of 21 tasks for
   each search method. With 4,096 extra estimated source tokens, reading
   in order exposed every required literal match on only two tasks for
   either method. Charge the actual reads and test how a client chooses
   files. No additional edit outcomes came from this simulation.

Compare a more capable editor on the same calibration tasks, allowing
enough output for the reviewed fixes and charging for every extra read.
Freeze that pilot separately. Keep misses and timeouts in the denominator.

[SWE-Edit](https://aclanthology.org/2026.findings-emnlp.485/) motivates
testing the edit interface with identical source. [Edit, But Verify](https://arxiv.org/abs/2604.05100)
documents how benchmark defects can look like model failures. Keep the
five executable controls and test that each request format can carry a
known small change. Check the files and lines touched even for successful
edits, following the distinction between test success and edit fidelity in
[When Models Edit Too Much](https://aclanthology.org/2026.emnlp-main.2092/).
[FixedBench](https://arxiv.org/abs/2605.07769) studies changes proposed
on already-resolved issues and the risk of skipping needed work. Include
both clean and broken versions in the next comparison.

Proceed to holdout design only if the editor can use known locations
reliably enough to estimate a paired effect and an affordable sample size.
If the editor still rarely passes, narrow work to the harness and inspection
tools. Keep the holdout untouched.

### Runner and frozen protocol

The context-arm materializer remains a dry-run library. The calibration
adapter uses the public task projection and selected pre-fix source. Keep
`evaluatorAudit`, gold patches, revisions and hidden tests outside the model
boundary. Preserve actual input and output usage alongside the outcomes.

The [local runner](../benchmarks/edit-pilot/isolation.ts) uses disposable,
unprivileged containers with bounded resources, a read-only root, no host
mounts and no external network. The judge shares the guest with candidate
code. Before a holdout, review the trust boundary and protect the judge and
results from candidate interference. A disposable clone alone is suitable
only for operator-trusted code.

Freeze holdout task identities with repository/time separation from calibration,
agent/model version, prompts, seeds/repetitions, context and execution budgets,
tool permissions, timeouts, judging rules, statistical margins, and artifact
custody before any candidate holdout run.

### Comparison arms and outcomes

- Compare no supplied context, a strong lexical baseline selected on calibration
  (BM25F/FTS5), and current structural context on the same tasks.
- Include full files selected from the same ranked paths at the same prompt
  limit. Record how often no complete file fits. Separate that outcome from
  a retrieval miss and retain both in the main comparison.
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
