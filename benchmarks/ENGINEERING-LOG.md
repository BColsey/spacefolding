# Engineering log

Measurements and decisions recorded while building Spacefolding. They moved
here from the [roadmap](../docs/ROADMAP.md) on 27 December 2026, with the text
unchanged. Each entry describes the commit and machine it names. Next steps,
gates and defaults mentioned below are history. The roadmap alone decides what
happens next.

## Contents

- [Current-file indexing](#current-file-indexing)
- [Performance and consistency checks](#performance-and-consistency-checks)
- [Test runtime](#test-runtime)
- [Evidence and reranker replays](#evidence-and-reranker-replays)
- [Calibration tasks](#calibration-tasks)
- [Measure what survives the context budget](#measure-what-survives-the-context-budget)
- [Calibration decision](#calibration-decision)

## Current-file indexing

Implemented repairs use canonical project ownership and explicit legacy adoption;
see [index ownership and rebuilding](../docs/configuration.md#index-ownership-and-rebuilding).
Ownership also covers fresh filesystem ingestion, snapshot separation, concurrent
scan deletion, persisted hook selection, and cross-connection vector backfills.
Provider repairs cover paired cross-encoder scoring, shared model download
caching, sidecar recovery, finite-command teardown and deferred ONNX disposal
after active calls finish. [Local provider configuration](../docs/configuration.md#local-reranking)
lists the tested optional checkpoints. Real-model and Docker checks remain
release checks. These checks establish operability only.

## Performance and consistency checks

- Loading services and models on demand reduced median CLI startup through
  exit from 724 to 148 ms for help and 770 to 152 ms for health. We rotated
  `04553a8`, `e245b33` and `4cf2e54` over five fresh processes per command
  on one logical CPU. Standard output matched. With four development
  processes sharing that CPU, median backfill time using the test sidecar
  fell from 9.1 to 2.8 seconds. This measures startup and cleanup with a
  fixed reply. Real model initialization still costs time on first use.
- A [single search](../docs/concepts/retrieval-pipeline.md#concurrent-file-updates)
  reads scores, shortlisted source and dependency hints together. A second
  writer can update the index while embedding or reranking. Tests exercise
  both boundaries and recovery from an interrupted vector cache build.
  A paired replay on the 51-file fixture matched all 570 full responses
  across 19 tasks, five strategies, three modes and two reranker settings.
- The [deterministic reader](../docs/concepts/retrieval-pipeline.md#repeated-deterministic-queries)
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
  POSIX backslashes have a [separate exclusion](../docs/configuration.md#index-ownership-and-rebuilding)
  because they can alias nested files. The timing covers filtering alone.

### Scaling the deterministic reader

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
[reader](../docs/concepts/retrieval-pipeline.md#repeated-deterministic-queries)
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
435 ms and from 492 to 548 ms. Measure the [first search and the tail](../docs/howto/run-benchmarks.md#profile-indexing-and-search)
separately before expanding reuse. To roll back this optimization, revert
`7e947a2` and rebuild. It has no on-disk format change.

These are local engineering checks on a shared Linux machine. Absolute times,
synthetic lookups and retrospective commit subjects cannot predict agent cost.

### Paired reader replay

We compared `b7bab05` with `488752c` on the same SQLite index and repeated
the comparison on an index built by the new version. The
[reader](../docs/concepts/retrieval-pipeline.md#repeated-deterministic-queries)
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
or [replay the comparison](../docs/howto/run-benchmarks.md#compare-two-reader-builds-offline).
To roll back the vocabulary change, revert `c5bc6b1`. To roll back
the SQLite changes, revert `74e6217`. Rebuild after either change.
There is no on-disk migration.

### Current retrieval gates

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

## Test runtime

Vitest 4.1.12 includes fixes for [file access](https://github.com/advisories/GHSA-82fw-gwwq-j7x9)
and [mock registration](https://github.com/advisories/GHSA-qxg6-89mg-rqv8).
The [calibration replay](../docs/howto/run-benchmarks.md#3-qualify-every-curated-task)
matched all 105 control outcomes and test event digests on the patched
runtime. Keep older policies readable for historical evidence and use
only the current policy for new executions.

## Evidence and reranker replays

Manifest v2 now binds corpus, dataset, implementation, model/runtime artifacts,
and resolved configuration; unknown external identities disable cache reuse and
new statistical eligibility. The single-contrast v2 gate distinguishes
non-inferiority, harm, uncertainty, and invalid evidence using actual baseline
controls and per-task vector/fallback observations. See the
[provenance and decision contract](../docs/reference/benchmark-provenance.md).
These mechanisms do not restore unretained historical artifacts or prove custody.

[Reranker replay](../docs/reference/benchmark-provenance.md#reranker-comparisons)
now checks the ordered candidate chunks and recomputes scores. On the
51-file fixture, a relevant file ranked first on 18 of 19 tasks with
the oracle, up from 10 without it. Single-worker and two-worker runs agreed.
The oracle uses the answer key. This measures the available improvement
in a 20-chunk window.

With local BGE Small embeddings, the oracle reached 17 of 19 tasks.
The [MS MARCO MiniLM reranker](../docs/configuration.md#local-reranking) changed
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

## Calibration tasks

The [real calibration funnel](task-success/calibration/qualification-funnel.json)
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

The [selector](../docs/PATTERN-compress-overflow.md) keeps full chunks, then scans
oversized code for consecutive lines that match the query. It discounts
repeated evidence across sibling chunks and accounts for clipping markers.
The inspector shows both the result and the indexed source. The [coverage
report](PACK-COVERAGE.md) separates ranking misses from losses
during packing and reports cases where a simpler control wins.

For [direct name lookups](PACK-COVERAGE.md#fitting-a-definition-on-retry),
recovering signature ranges improved complete definitions from 798 to
827 of 1,371 at 1,024 estimated content tokens. Retrying failed fits
raised this to 832. The retry preserved the earlier hits and removed
96 nonblank lines from seven supporting excerpts. A first version lost
name mentions on CPython, so the retry now leaves successful fits alone.
The 147 editing pilot requests remained byte-identical. Before trying
this on prose, measure whether losing caller and helper lines affects
actual edits. To back out the retry alone, revert `5b14dab` and rebuild.
The index and the replay tool are independent of that change.

In the [TypeScript timing check](PACK-COVERAGE.md#retrieval-time-on-the-same-typescript-index),
median local retrieval time fell from 601 to 301 ms on a shared index
with identical rankings. Query embedding took about 13 ms on both builds.
Keep the per-query caches and narrow SQLite reads. Test larger and colder
indexes before setting a latency target.

At 1,024 estimated tokens, local structural retrieval returned a complete
annotated region on 54 of 250 issues. Leading lines reached 50 with the same
allowances. Django accounted for the net gain. The text strategy reached 65
with the new selector. The [miss analysis](PACK-COVERAGE.md#where-did-a-complete-region-go-missing)
found 80 issues with targets but no complete region in the local candidate
pool. Another 101 lost every complete region during packing.

The [earlier build](PACK-COVERAGE.md#how-much-changed-from-the-earlier-build)
reached 31 issues at the same limit. With adaptive defaults the change
from 116 to 118 was inconclusive. Scoring the same packs against
[edit locations](PACK-COVERAGE.md#did-the-packs-show-the-code-people-edited)
confirmed a gain at 1,024. The current build showed every eligible edit
location on just 27 of the 250 issues. Require executable tests before
drawing conclusions about patch success.

Both builds spent more than 2,000 tokens on average for the formatted
Markdown at a 1,024 content limit under either tested encoding. Count the
final model input when comparing costs. Keep the engine's inexpensive
content estimate for selection. For clients that control serialization,
[counting compact JSON](PACK-COVERAGE.md#what-survives-a-strict-client-limit)
enforced the input allowance but reduced coverage. A fixed discount on
the content budget lost useful code at larger limits. Keep that choice
with the caller.

**Keep full chunks first.** On [127 additional issues](PACK-COVERAGE.md#should-an-oversized-result-get-space-first),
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
   strategies. [Extra reads](PACK-COVERAGE.md#which-extra-reads-recover-a-reference)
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

## Calibration decision

The [paired trial](edit-pilot/README.md) used a local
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
   known locations, six touched a [reviewed line or insertion point](edit-pilot/README.md#where-did-the-edits-land).
   One of eight applicable numbered edits did. No candidate covered every
   site. Match locations and test outcomes separately. A correct alternative
   can touch different lines.
3. **What can the model solve?** The known-location control exposed every
   match for those ten compact fixes and still had no passes. Numbering
   added 24,087 input tokens across 63 paired requests without a test gain.
4. **What if the change is fully specified?** In the
   [single-operator control](edit-pilot/README.md#operator-results),
   literal edits repaired 14 of 16 deliberately flipped comparisons and
   numbered edits repaired four. Neither format explicitly skipped any
   clean case. The validators prevented changes in 15 and six clean
   cases respectively. Always distinguish explicit skips, invalid edits and
   edits that actually change a clean file.
5. **Does a separate decision help?** On the
   [other 16 files](edit-pilot/README.md#does-an-explicit-choice-prevent-unnecessary-edits),
   both literal formats repaired the same 14 comparisons. Making the
   model choose `keep` or `edit` increased pairs passing both checks from
   zero to two and cut unnecessary edits from seven to five. Output rose
   from 1,266 to 1,735 tokens. Keep this as an experimental control.
6. **What can a client recover by reading more?** In a
   [whole-file simulation](edit-pilot/README.md#what-can-another-file-read-recover),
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
