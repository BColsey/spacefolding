# Which source lines reach the context pack?

This diagnostic measures what a reader can see after retrieval and packing.
It gives no credit for a path, a mention of a function, or a summary that
paraphrases the code. The main comparison uses estimated content tokens.
A [separate check](#what-does-a-tokenizer-count) measures the size of the
formatted output with two tokenizers. Neither measures patch success,
follow-up tool use or the cost of an agent run.

The [replay instructions](../docs/howto/run-benchmarks.md#measure-source-coverage)
cover the two local diagnostics. The [engineering log](ENGINEERING-LOG.md#measure-what-survives-the-context-budget)
records the research and the decision rules used then. These are exploratory results.
They leave the existing acceptance thresholds unchanged.

- **Source coverage.** At 1,024 estimated tokens the [new local pack](#how-much-changed-from-the-earlier-build)
  reached 54 of 250 issues, up from 31. The change at adaptive defaults
  was inconclusive. We also checked [edit locations](#did-the-packs-show-the-code-people-edited)
  and [missed regions](#where-did-a-complete-region-go-missing).
- **Prompt size.** [Formatting and tokenization](#what-does-a-tokenizer-count)
  can push a pack past a model's limit. A [client enforcing a strict limit](#what-survives-a-strict-client-limit)
  can lose relevant code.
- **Selection and speed.** We [tested giving an excerpt priority](#should-an-oversized-result-get-space-first)
  and kept full chunks first. We also [timed retrieval on a shared index](#retrieval-time-on-the-same-typescript-index).
- **Direct name lookups.** A [separate diagnostic](#direct-name-lookups)
  checks whether a request for one function returns its entire definition.
- **Replay.** Start with the [preparation commands](#reproduce-the-public-inputs)
  for the four public repositories.

## How to read the comparisons

[Pack coverage](pack-coverage.ts) builds a new in-memory index for each
pre-fix commit. Only the public query goes to retrieval. It takes ten
candidates in focused mode and checks that the order stays fixed across
the four budgets. Each cell counts a region once if **all** of its lines
appear together in one chunk with the correct path. Region counts weight
issues with more annotations more heavily. The **Issues hit** column
counts issues with at least one complete region, in the order **Files /
Whole / Prefix / Pack**. It gives each issue the same weight. An issue
can gain a second region without changing this count.

- **Pool** counts the candidates' complete regions before selection,
  excluding split parents.
- **Files** buys each complete pre-fix file once, in order of first
  appearance in the pool. It skips a file if adding it would exceed the
  remaining budget. A file can contain regions outside its retrieved chunks.
  This tests changing the unit of selection under the same total limit.
  It uses the existing ordering and differs from [CQ2-CARE](https://arxiv.org/abs/2610.21073).
- **Whole** counts the complete selected chunks. A file reference adds no
  source. This isolates the extra evidence from excerpts within the current
  selection. It does not replay a previous release.
- **Prefix** keeps those chunks and replaces each compressed output with
  leading complete lines of its input. Each gets the exact allowance charged
  for that output, markers included. Rounding down to a line can leave room
  unused. This comparison holds the allowance fixed and tests line selection.
- **Pack** scores the actual selected content. Compressed text only earns
  credit if it copies complete consecutive indexed lines. An indexed chunk
  may itself include repeated imports and overlap from its predecessor.
- **Wins / losses** count tasks with more / fewer complete regions in the
  pack than in the prefix control. Other tasks tie, including joint misses.
- **Lines** gives partial credit for distinct nonblank annotated lines that
  occur exactly once in the original file. Both path and line text must
  match, including whitespace. We count each line once per issue, even
  across overlapping annotations or chunks. Omission markers earn no credit.

The runs use commit `861684bb6daaf773ed83226953a036903eff6098`, Node
22.17.0, the regex structural index, a 2,000-token chunk size with
200 tokens of overlap, the built-in compressor and no reranker.
`local` uses cached fp32 `Xenova/bge-small-en-v1.5`. `deterministic` uses
the offline test provider and the sparse structural path. The text strategy
does not use embeddings. Every run records input, code, runtime and snapshot
identities. It verifies index completeness and re-counts the content of
every pack. A task contributes zero when retrieval finds no relevant code.
The two embedding runs must agree on every text result. We count those
results once.

## Direct name lookups

### Fitting a definition on retry

Space Folding returned the full definition in **832 of 1,371** exact-name
lookups at 1,024 estimated content tokens. The earlier build returned 827.
Only five packs changed. All five gained a complete definition. The cost
was 96 nonblank lines from seven supporting excerpts.

The [research release](https://github.com/BColsey/spacefolding/releases/tag/benchmark-definition-margins-28b47c9)
includes the PDF, three CSVs and an offline checker. The [replay guide](../docs/howto/run-benchmarks.md#replay-direct-name-lookups)
compares `1386505` with `28b47c9`. Each build uses the same benchmark code.
The earlier build reproduced the [previous results](#recovering-missing-ranges)
row for row on all four budgets and on the additional files.

| Estimated content tokens | Before | After | Gains | Losses | Shorter supporting excerpts | Nonblank lines removed from those excerpts |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 512 | 440 | 449 | 9 | 0 | 9 | 40 |
| 1,024 | 827 | 832 | 5 | 0 | 7 | 96 |
| 2,048 | 992 | 993 | 1 | 0 | 1 | 59 |
| 4,096 | 1,250 | 1,250 | 0 | 0 | 0 | 0 |

Each row uses the same 1,371 names from 1,073 TypeScript and Python files.
The lookup receives only an identifier. One result from the right file
must contain the complete declaration and body verbatim. The TypeScript
compiler and Python AST supply the references. Only 1,253 names had that
text in any retrieved chunk, which sets a ceiling for changes to packing.

**What changed.** When a function would not fit, a repeated call could
make the packer try to include several copies of a line even if it showed
only one. A long line could also stop trimming at one edge when the other
edge had space to give up. The [retry](../docs/PATTERN-compress-overflow.md#direct-name-lookups)
checks whether the displayed passage has a unique position and tries
alternative cuts. Every shortened excerpt kept at least 64 estimated
tokens. The order of candidates and selected chunks, all whole chunks
and the omission lists stayed fixed.

**What the five gains cost.** Four came from TypeScript and one from
Django. The seven shorter supporting excerpts went from 154 to 58
nonblank lines. The five definition excerpts also changed position or
size, losing 28 nonblank lines and adding 133. All 3,793 earlier lines
containing the requested name remained visible, counting repeated lines
within each item and ignoring case. Across all packs the change in content
was an extra 26 estimated tokens in total. These checks give no assurance
that a reader can do without the lost lines.

#### Additional projects at 1,024 tokens

| Sample | Files | Lookups | Before | After | Gains | Losses | Shorter supporting excerpts | Nonblank lines removed from those excerpts |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Other paths in the original projects | 495 | 332 | 177 | 180 | 3 | 0 | 2 | 33 |
| CPython | 646 | 1,093 | 703 | 708 | 5 | 0 | 7 | 61 |
| Pyright | 183 | 398 | 227 | 232 | 5 | 0 | 9 | 172 |
| pandas | 276 | 792 | 495 | 504 | 9 | 0 | 13 | 204 |
| Angular | 371 | 267 | 148 | 148 | 0 | 0 | 0 | 0 |

CPython and Pyright informed development. An earlier version changed an
already successful lookup for `warn` in CPython and lost two lines
mentioning the name. At 512 tokens it lost another line on `commit_frame`.
The shipped version first tries the previous plan and preserves it whenever
it fits. The archive includes both experiments.

We fixed the revised code before scoring pandas and Angular. For these
four external projects we took every eligible file under the pinned
prefix, ordered paths by SHA-256 and built a separate index for each
successive group of up to 120 files. We included the partial final groups.
A name must be unique within its group before the size filter applies.
These are samples of code, with correlated names and repository conventions.
The small gains do not establish a general improvement in developer tasks.

The archive covers 13,466 paired lookups across 17 cohort and budget
combinations. These include repeated names at different budgets. It also
records separate controls, including local embeddings, quoted identifiers,
questions and additional languages. All 147 [editing pilot requests](edit-pilot/README.md)
were byte-identical. No editor ran in this comparison.

### Recovering missing ranges

Space Folding returned a complete function or method in **827 of 1,371**
exact-name lookups at 1,024 estimated content tokens, up from 798.
The [follow-up results](https://github.com/BColsey/spacefolding/releases/tag/benchmark-definition-recovery-b766e10)
include the paired lookups, report and offline verification program.
The [replay guide](../docs/howto/run-benchmarks.md#replay-direct-name-lookups)
compares `05fb62a` and `b766e10` on the same ten samples as the
[original comparison](#original-comparison).

| Estimated content tokens | Earlier hits | Current hits | Gains | Losses | Shorter supporting excerpts |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 512 | 425 | 440 | 15 | 0 | 2 |
| 1,024 | 798 | 827 | 29 | 0 | 22 |
| 2,048 | 979 | 992 | 13 | 0 | 7 |
| 4,096 | 1,250 | 1,250 | 0 | 0 | 0 |

Only the name goes to retrieval. A hit requires the complete reference
declaration and body together, verbatim, in one result from the right
file. Every row uses the same 1,371 names, including definitions too
large for the 512-token limit. These are estimates for source text and
clipping markers. They exclude prompts and serialization.

**Why the hits changed.** The index can miss a generic function or a
method that spans several lines. When no indexed range exists, the
[packer](../docs/PATTERN-compress-overflow.md#direct-name-lookups)
can now find the boundaries in source it already retrieved. All 29
changed requests at 1,024 tokens became complete hits. All were in
TypeScript. Candidate scores, selected chunks, their order and the
contents of full chunks stayed the same. The new excerpts kept all
3,790 earlier lines containing the name, counting occurrences per
result. Trimming 22 supporting excerpts removed 180 other nonblank
lines, which may matter to a reader. Of 544 remaining misses, 118
had no complete candidate and 426 had one in the top ten.

**Separate check.** We used the ten original samples during development.
After fixing the implementation, we compared six more samples with 495
different paths at the same revisions. At 1,024 tokens, hits rose from
171 to 177 of 332. Five gains came from VS Code and one from Kibana.
There were no losses and five supporting excerpts got shorter. The
remaining samples cover Django, Superset and TypeScript's server and
tsserver directories. These paths can share repository conventions.
We report them separately.

**Alternatives and limits.** Changing the index itself gained 39 hits
and lost one on the original sample. It also changed whole chunks in
14 requests, so we kept the narrower change. The 172 prose and two-name
controls and all 147 regenerated editing pilot requests stayed identical.
The experiment measures context coverage. It cannot establish whether the
shorter excerpts help an agent edit code or reduce its costs.

### Original comparison

The [first published results](https://github.com/BColsey/spacefolding/releases/tag/benchmark-definition-coverage-e53da23)
include a one-page report, CSVs for all four budgets and the paired
measurements. You can verify the archive offline with Python 3.10 or later.

The [offline replay](../docs/howto/run-benchmarks.md#replay-direct-name-lookups)
compares `731f05a` with `da569b5`. A hit requires the whole reference
declaration and body, verbatim in one result from the right path. The
TypeScript compiler and Python's `ast` locate functions and methods
independently of the index. Only the exact name goes to the engine.
This simulates a reader who already knows which symbol they want.

| Sample | Files | Names | In top ten | Earlier pack | New pack | Gains | Losses |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Initial | 473 | 681 | 609 | 170 | 406 | 236 | 0 |
| Additional paths | 600 | 690 | 644 | 178 | 392 | 214 | 0 |
| Total | 1,073 | 1,371 | 1,253 | 348 | 798 | 450 | 0 |

Each row above the total combines five separate in-memory indexes.
We used the deterministic embedding provider, fallback parser, structural
ranking, focused mode and a limit of 1,024 estimated content tokens.
The run used Node 22.17.0, TypeScript 5.9.3
and Python 3.14.4. The [script](definition-coverage.ts) pins the commits
and selection rule. It takes at most 120 source paths per project and
directory in SHA-256 order, then indexes them in path order. We count
names with one implementation in that index whose definition costs
256–1,024 estimated tokens. The second group uses different paths in
VS Code, Kibana and Django, TypeScript services instead of the compiler,
and Superset. These groups can still share code and conventions.

At this limit the [packing rule](../docs/PATTERN-compress-overflow.md#direct-name-lookups)
kept the same candidate order, selected source chunks and complete text
of every full result.
Among 406 definitions larger than half the budget, complete results
rose from 24 to 162. A separate line comparison found that the rule
shortened 373 supporting excerpts. It preserved all 3,745 earlier lines
containing the name, counting repeated occurrences per result without
regard to case. Other lines can still matter to a caller. A replay at
4,096 tokens returned the same packs and 1,250 hits on both builds.

The 118 requests without a complete candidate cannot succeed by moving
an excerpt alone. Another 455 still missed even with one in the pool.
Examples include ambiguous indexed names, missing ranges for generic
functions, and complete chunks leaving too little space. The additional
paths are a check of the rule on different source files. They do not
measure issue localization, editing success or inference costs.

The 147 [editing pilot requests](edit-pilot/README.md#literal-edit-results)
were byte-identical after regeneration with the cached local embedding
model. None of those prompts required changing the pack.

## Spacefolding calibration

The [21 retained tasks](task-success/calibration/qualification-v2/manifest.json)
have 114 unique old-side patch regions, including unchanged context lines.
Only the files under `src/` at the base commit enter the index. The
allocation rule was developed on this set, so treat it as calibration.

| Retrieval | Budget | Pool | Files | Whole | Prefix | Pack | Issues hit | Wins / losses | Lines, prefix → pack |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Local structural | 512 | 58 | 0 | 0 | 1 | 4 | 0 / 0 / 1 / 2 | 2 / 1 | 10 → 34 |
| Local structural | 1,024 | 58 | 1 | 3 | 4 | 12 | 1 / 3 / 3 / 7 | 5 / 0 | 28 → 74 |
| Local structural | 2,048 | 58 | 4 | 7 | 8 | 11 | 2 / 4 / 5 / 6 | 3 / 0 | 47 → 68 |
| Local structural | 4,096 | 58 | 11 | 25 | 27 | 27 | 3 / 9 / 10 / 10 | 0 / 0 | 139 → 145 |
| Deterministic structural | 512 | 43 | 0 | 1 | 3 | 4 | 0 / 1 / 3 / 3 | 1 / 0 | 21 → 43 |
| Deterministic structural | 1,024 | 43 | 1 | 2 | 3 | 9 | 1 / 2 / 2 / 5 | 4 / 0 | 20 → 69 |
| Deterministic structural | 2,048 | 43 | 3 | 12 | 13 | 12 | 1 / 4 / 4 / 4 | 0 / 1 | 83 → 94 |
| Deterministic structural | 4,096 | 43 | 14 | 18 | 18 | 19 | 4 / 7 / 7 / 7 | 1 / 0 | 121 → 126 |
| Text | 512 | 66 | 0 | 0 | 1 | 4 | 0 / 0 / 1 / 4 | 3 / 0 | 11 → 35 |
| Text | 1,024 | 66 | 1 | 3 | 5 | 10 | 1 / 3 / 4 / 7 | 4 / 0 | 29 → 54 |
| Text | 2,048 | 66 | 4 | 14 | 16 | 20 | 2 / 5 / 7 / 8 | 4 / 1 | 95 → 124 |
| Text | 4,096 | 66 | 12 | 28 | 30 | 30 | 4 / 10 / 12 / 11 | 1 / 1 | 155 → 154 |

At 1,024 tokens, local structural retrieval delivered complete regions on
seven tasks. Fourteen tasks still had no complete region. Across all 21,
whole files used 5,484 estimated tokens, whole chunks used 12,274, the
prefix control used 21,091 and the actual pack used 21,283. These delivered
2, 7, 28 and 74 of 557 eligible lines respectively.
A larger limit can let a previously omitted chunk fit in full, leaving less
room for another result. Coverage need not increase at every step.

## ContextBench issues

This is a custom offline replay of [ContextBench](https://huggingface.co/datasets/Contextbench/ContextBench).
It uses all 250 issues from four selected repositories, one per language.
Every issue and control in the reported replay used the same build.
The [upstream study](https://arxiv.org/abs/2602.05892) defines separate
evaluation criteria. These results do not belong on its leaderboard.

| Repository | Issues | Annotations | Source scope at each base commit |
| --- | ---: | ---: | --- |
| [Django](https://github.com/django/django) | 129 | 743 | Python files in the `django/` library, including its test utilities |
| [GitHub CLI](https://github.com/cli/cli) | 70 | 600 | Go files outside test, fixture, vendor, acceptance, testdata and script paths |
| [clap](https://github.com/clap-rs/clap) | 36 | 371 | Rust files under `src/` and `clap_*/src/` |
| [Vue](https://github.com/vuejs/core) | 15 | 58 | Non-test TypeScript files under `packages/*/src/` |

The query is the public problem statement. Only regular source blobs in
scope enter the index. The only reuse across commits is identical input
text for local embeddings and immutable source blobs. Git history, tests
outside this scope and annotations stay outside the index.

Some annotation coordinates point at different text, so the evaluator
looks for the annotated **content** in the named file. It removes only the
known workspace prefix from paths during preparation. It strips surrounding
line feeds and requires one exact occurrence at whole-line boundaries. If
that fails, it checks for numbered tool output with at least two consecutive
line numbers followed by tabs. Only a final empty line can omit its tab.
After removing the numbers and tabs it requires the same unique match.
It counts repeated annotations for the same task and path once. Issues with
no qualifying annotation still count in task-level results.

Treat these numbers as a test of source delivery on a restricted corpus.
A full repository with docs, tests or additional languages may rank
differently. The whole-file control can run out of affordable files. A
complete region can also exceed any single chunk. Inspect the line counts
and the number of empty file packs alongside the complete-region results.

### Which annotations count?

We aligned 1,298 of 1,772 annotations on 235 of 250 issues. Of these
regions, 403 required removal of line numbers. The 15 remaining issues
count as misses for every method. There are 28,316 distinct eligible
lines across the 250 issues.

| Project | Issues with a target | Regions | Of which numbered | Outside scope | Missing file | No unique match | Duplicate | Eligible lines |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Django | 129 / 129 | 628 | 0 | 45 | 1 | 66 | 3 | 8,334 |
| GitHub CLI | 63 / 70 | 360 | 206 | 55 | 18 | 155 | 12 | 8,492 |
| clap | 34 / 36 | 294 | 185 | 45 | 0 | 25 | 7 | 10,362 |
| Vue | 9 / 15 | 16 | 12 | 22 | 2 | 18 | 0 | 1,128 |
| **All** | **235 / 250** | **1,298** | **403** | **167** | **21** | **264** | **22** | **28,316** |

### What reached the pack?

At 1,024 estimated tokens, the local structural pack returned a complete
region on **54 issues**. Its full chunks accounted for 32. Using the
excerpt allowance for leading lines reached 50. Switching from leading
lines to the selector gained 10 issues and lost six. The paired difference
was +1.6 percentage points, with a 95% interval from −1.6 to +4.8. The
direction of that difference is uncertain.

Buying whole files in order reached 22 issues. Nothing fit on 100 issues.
That control used 451 estimated tokens per issue on average, compared with
1,015 for the pack. This result depends on the file sizes, order and limit.
At the same limit, both text and deterministic structural retrieval reached
65 issues with the selector. Keep a lexical baseline in future comparisons.

Each row covers all **250 issues**. The first five result columns count
complete regions out of 1,298. **Issues hit** gives the counts for files,
whole chunks, leading lines and the actual pack in that order. Wins and
losses compare region counts for individual issues. The line counts use
the 28,316 distinct eligible lines.

| Retrieval | Budget | Pool | Files | Whole | Prefix | Pack | Issues hit | Wins / losses | Lines, prefix → pack |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Local structural | 512 | 466 | 25 | 27 | 58 | 71 | 11 / 13 / 31 / 41 | 18 / 9 | 1,026 → 1,146 |
| Local structural | 1,024 | 466 | 55 | 69 | 98 | 114 | 22 / 32 / 50 / 54 | 16 / 7 | 1,531 → 1,627 |
| Local structural | 2,048 | 466 | 115 | 176 | 186 | 194 | 41 / 70 / 75 / 77 | 7 / 2 | 2,558 → 2,633 |
| Local structural | 4,096 | 466 | 212 | 258 | 264 | 269 | 71 / 92 / 93 / 97 | 5 / 0 | 4,020 → 4,047 |
| Deterministic structural | 512 | 534 | 18 | 22 | 55 | 82 | 7 / 10 / 29 / 50 | 23 / 4 | 822 → 1,163 |
| Deterministic structural | 1,024 | 534 | 48 | 62 | 105 | 126 | 18 / 27 / 50 / 65 | 24 / 7 | 1,521 → 1,833 |
| Deterministic structural | 2,048 | 534 | 124 | 205 | 209 | 231 | 41 / 80 / 83 / 92 | 16 / 0 | 3,410 → 3,518 |
| Deterministic structural | 4,096 | 534 | 214 | 294 | 299 | 311 | 72 / 106 / 109 / 112 | 10 / 2 | 5,015 → 5,150 |
| Text | 512 | 547 | 23 | 23 | 47 | 80 | 10 / 10 / 23 / 50 | 30 / 6 | 936 → 1,330 |
| Text | 1,024 | 547 | 48 | 61 | 88 | 116 | 21 / 28 / 47 / 65 | 29 / 9 | 1,424 → 1,822 |
| Text | 2,048 | 547 | 110 | 192 | 200 | 214 | 44 / 88 / 92 / 99 | 10 / 1 | 3,438 → 3,639 |
| Text | 4,096 | 547 | 231 | 306 | 309 | 322 | 81 / 119 / 121 / 125 | 11 / 2 | 5,393 → 5,496 |

### Differences between projects at 1,024 tokens

All three retrieval methods gained the most over leading lines on Django.
For local structural retrieval the issue count rose from 19 to 25 there,
fell by one each on GitHub CLI and clap, and stayed at two on Vue.
The GitHub CLI and clap packs each gained complete regions overall even
though they reached fewer issues. The two metrics answer different questions.

<details>
<summary>Project results for all three retrieval methods</summary>

| Retrieval | Project | Pool | Files | Whole | Prefix | Pack | Issues hit | Wins / losses | Lines, prefix → pack |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Local structural | Django | 238 | 21 | 24 | 41 | 52 | 6 / 7 / 19 / 25 | 13 / 4 | 509 → 609 |
| Local structural | GitHub CLI | 159 | 32 | 38 | 48 | 50 | 14 / 19 / 23 / 22 | 2 / 1 | 555 → 575 |
| Local structural | clap | 65 | 0 | 5 | 7 | 10 | 0 / 4 / 6 / 5 | 1 / 2 | 363 → 339 |
| Local structural | Vue | 4 | 2 | 2 | 2 | 2 | 2 / 2 / 2 / 2 | 0 / 0 | 104 → 104 |
| Deterministic structural | Django | 298 | 22 | 28 | 53 | 74 | 6 / 9 / 24 / 40 | 21 / 4 | 658 → 1,035 |
| Deterministic structural | GitHub CLI | 158 | 22 | 26 | 41 | 36 | 9 / 12 / 17 / 15 | 1 / 3 | 522 → 425 |
| Deterministic structural | clap | 72 | 2 | 6 | 9 | 13 | 1 / 4 / 7 / 7 | 1 / 0 | 261 → 269 |
| Deterministic structural | Vue | 6 | 2 | 2 | 2 | 3 | 2 / 2 / 2 / 3 | 1 / 0 | 80 → 104 |
| Text | Django | 310 | 24 | 33 | 49 | 77 | 8 / 12 / 25 / 42 | 24 / 5 | 695 → 1,144 |
| Text | GitHub CLI | 163 | 20 | 24 | 34 | 31 | 10 / 13 / 18 / 16 | 2 / 4 | 591 → 499 |
| Text | clap | 67 | 2 | 2 | 3 | 5 | 1 / 1 / 2 / 4 | 2 / 0 | 119 → 156 |
| Text | Vue | 7 | 2 | 2 | 2 | 3 | 2 / 2 / 2 / 3 | 1 / 0 | 19 → 23 |

</details>

### Where did a complete region go missing?

The first four counts partition all 250 issues at 1,024 tokens. **No target**
means no annotation survived alignment. **No pool hit** means there was a
target but no candidate contained it in full. **In pool only** means a
complete region reached the candidate pool but none survived packing.
**In pack** counts the remaining issues. The last two columns overlap these
groups. They show partial evidence and cases where buying a full file found
a region even though none appeared in the candidate chunks.

| Retrieval | No target | No pool hit | In pool only | In pack | Any line in pack | File hit outside pool |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Local structural | 15 | 80 | 101 | 54 | 81 | 0 |
| Deterministic structural | 15 | 72 | 98 | 65 | 100 | 0 |
| Text | 15 | 61 | 109 | 65 | 98 | 0 |

For local structural retrieval, 101 issues had a complete region in the
pool but none in the pack. On just one of those issues, every region in
the pool exceeded the entire budget. On 83 issues, at least one region's
**raw text** would have fit in the space left after all full chunks. That
is an optimistic upper bound on what a better excerpt could recover. This
post-hoc check knows where the annotations are and ignores markers,
neighboring lines, per-result allowances and selection rules.

The pool itself missed every complete region on 80 more issues with targets.
Moving the excerpt within a retrieved chunk cannot recover those misses.
The pack still reached at least one eligible line on 27 issues where it
missed every complete region.

### How much did the methods spend?

Each difference is the pack's issue hit rate minus the control's hit rate,
in percentage points. The brackets give a paired 95% bootstrap interval
from [10,000 seeded resamples](paired-bootstrap.ts) of the same 250 issues.
The intervals treat issues as independent. They omit clustering by project
and adjustment for multiple comparisons. Treat them as descriptive.

The remaining columns count empty whole-file selections and mean estimated
content tokens per issue, rounded to the nearest token. An empty selection
costs zero. This includes issues without an eligible target.

<details>
<summary>Paired differences and content budgets</summary>

| Retrieval | Budget | vs prefix | vs files | Empty file packs | Files | Whole | Prefix | Pack |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Local structural | 512 | +4.0 [+0.4, +8.0] | +12.0 [+8.0, +16.0] | 160 | 126 | 131 | 497 | 506 |
| Local structural | 1,024 | +1.6 [−1.6, +4.8] | +12.8 [+8.4, +17.2] | 100 | 451 | 543 | 1,005 | 1,015 |
| Local structural | 2,048 | +0.8 [−0.8, +2.4] | +14.4 [+9.2, +19.6] | 41 | 1,331 | 1,690 | 2,030 | 2,035 |
| Local structural | 4,096 | +1.6 [+0.4, +3.2] | +10.4 [+5.6, +15.2] | 12 | 3,132 | 3,624 | 4,030 | 4,036 |
| Deterministic structural | 512 | +8.4 [+4.8, +12.0] | +17.2 [+12.4, +22.0] | 179 | 98 | 128 | 495 | 503 |
| Deterministic structural | 1,024 | +6.0 [+2.4, +10.0] | +18.8 [+14.0, +23.6] | 123 | 365 | 508 | 1,005 | 1,015 |
| Deterministic structural | 2,048 | +3.6 [+1.6, +6.0] | +20.4 [+14.4, +26.4] | 55 | 1,200 | 1,746 | 2,031 | 2,037 |
| Deterministic structural | 4,096 | +1.2 [−0.4, +3.2] | +16.0 [+10.4, +21.6] | 15 | 3,003 | 3,704 | 4,073 | 4,080 |
| Text | 512 | +10.8 [+6.8, +15.2] | +16.0 [+11.6, +20.8] | 190 | 84 | 95 | 497 | 506 |
| Text | 1,024 | +7.2 [+2.8, +11.6] | +17.6 [+12.8, +22.4] | 122 | 381 | 488 | 1,004 | 1,014 |
| Text | 2,048 | +2.8 [+0.8, +4.8] | +22.0 [+16.4, +28.0] | 47 | 1,259 | 1,758 | 2,029 | 2,036 |
| Text | 4,096 | +1.6 [0.0, +3.6] | +17.6 [+12.0, +23.6] | 16 | 3,000 | 3,713 | 4,077 | 4,084 |

</details>

### How much changed from the earlier build?

We replayed the 250 issues with the local model on the starting revision
`e8c8b28e880779b3bac4450edf33de7fe4134431` and the measured build above.
Both used their own locked dependencies and fresh indexes. Both saw the
same issues, source snapshots and model, reusing embeddings only for
identical text. We counted each returned chunk's text independently on
both builds. The arrows run from earlier to current. The limit and mean
use estimated content tokens. The mean covers all 250 issues. **Over
target** counts issues where the returned text exceeded the target for
that request.

| Content limit | Issues hit | Gained / lost | Regions | Eligible lines found | Mean estimate | Over target |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 512 | 13 → 41 | 28 / 0 | 27 → 71 | 318 → 1,146 | 483 → 506 | 91 → 0 |
| 1,024 | 31 → 54 | 23 / 0 | 67 → 114 | 898 → 1,627 | 1,015 → 1,015 | 75 → 0 |
| 2,048 | 65 → 77 | 12 / 0 | 157 → 194 | 2,401 → 2,633 | 1,942 → 2,035 | 53 → 0 |
| 4,096 | 90 → 97 | 7 / 0 | 247 → 269 | 3,580 → 4,047 | 3,883 → 4,036 | 60 → 0 |
| Adaptive | 116 → 118 | 3 / 1 | 308 → 326 | 5,505 → 5,760 | 7,333 → 7,442 | 11 → 0 |

At 1,024, the paired issue hit rate rose by 9.2 percentage points
(95% interval +5.6 to +12.8). The two builds used 253,848 and 253,707
estimated content tokens in total. Several things changed together,
including splitting, code classification, budget accounting and selection.
Across both structural and text retrieval, the candidate paths, split
indices and exact text matched in order on 80 of 2,000 fixed-budget
requests with the local provider. Even a one-line change to chunk overlap
counts as a difference. Use the matched prefix control above to isolate
the choice of excerpt.

The earlier build underestimated returned content on 1,421 of those
2,000 requests. Recounting the text with the same rule as ingestion put
586 requests over budget, by up to 1,310 estimated tokens. The new build
reported the recounted total and stayed within budget on every request.
The former summary estimator counted words, which missed the cost of
dense code and punctuation.

Adaptive calls used `retrieve(query)` with no options. The engine chose
focused structural retrieval, 5 to 15 candidates and targets between
6,000 and 18,000. Fourteen issues had different targets between builds.
The gain was 0.8 percentage points (95% interval −0.8 to +2.4). Average
content rose by about 109 estimated tokens. A gain at a tight limit gives
little information about the effect at normal settings. Buying whole
files at the new adaptive targets found 337 regions on 101 issues, more
regions but fewer issues than the pack.

### Did the packs show the code people edited?

We rescored the same 1,000 local structural packs after the annotation
comparison. For each issue we read the eventual fix and looked for the
complete **old side** of each change, called a hunk. This includes the
unchanged lines surrounding an edit or insertion. We used the saved
output of each build at 1,024 and at adaptive defaults. The patch never
reached retrieval. We also checked that every saved pack reproduced its
original annotation and line scores.

Of 2,279 hunks, 2,040 had a unique match at the reported lines in the base
files. We excluded 32 from new files, 186 outside the source scope, six
with different text at those lines and 15 without a unique block. One
issue had no eligible hunk. It counts as a miss in both columns.
**Any hunk** and **Every eligible hunk** count issues. **Hunks** counts
complete blocks. Arrows run from the earlier build to the current one.

| Content limit | Any hunk | Every eligible hunk | Hunks | Gained / lost | Missed by both |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1,024 | 41 → 63 | 16 → 27 | 85 → 120 | 22 / 0 | 187 |
| Adaptive | 128 → 133 | 68 → 70 | 336 → 345 | 6 / 1 | 116 |

The paired change for any hunk was +8.8 percentage points at 1,024
(95% interval +5.6 to +12.4) and +2.0 at adaptive defaults (0 to +4.4).
The first comparison gained 13 issues in Django, four each in CLI and
clap, and one in Vue.

The two measures capture different things. At 1,024, the current build
returned both a complete annotation and a complete hunk on 45 issues.
It found only a hunk on 18 and only an annotation on nine. It missed
both on 178. Supporting definitions can matter even when a fix leaves
them untouched. Seeing the edit location does not establish that an
agent can write the fix.

### What does a tokenizer count?

The 1,024 limit applies to the sum of the chunk estimates. To check how
this translates into model input, we used [tiktoken](https://github.com/openai/tiktoken)
0.14.0 on the same 250 local structural responses. **Content** sums the
ordinary text encoding of each returned chunk. **Markdown** encodes the
entire output of `formatContextPack`, including the query, IDs, headings,
ranking details and omissions. IDs can change on reindexing. We verified
all content digests against the original requests. Arrows again run from
earlier to current.

| Encoding | Mean content | Content over 1,024 | Mean Markdown | Markdown over 1,024 |
| --- | ---: | ---: | ---: | ---: |
| `cl100k_base` | 998 → 961 | 99 → 92 | 2,142 → 2,020 | 249 → 250 |
| `o200k_base` | 1,007 → 971 | 102 → 95 | 2,150 → 2,029 | 249 → 250 |

The new estimates stayed within the target on every issue. The Markdown
exceeded 1,024 on **every issue** with either encoding. With `o200k_base`
the 95th percentile was 2,552 tokens. Under adaptive defaults, Markdown
exceeded the per-query content target on 135 of 250 issues with
`o200k_base` and 132 with `cl100k_base`. All fit within the larger
adaptive hard limits in this sample.

For a strict input limit, [count the final string](../docs/concepts/retrieval-pipeline.md#check-the-final-prompt-size)
and allow for the rest of the prompt. These counts exclude chat framing,
tool definitions and responses from the model.

### What survives a strict client limit?

We tested the [MCP client example](../docs/reference/mcp-tools.md#enforce-a-limit-in-an-mcp-client)
on the same 250 issues with local structural retrieval. It serializes
only an ordered list of path and text pairs as compact JSON. It tries
each complete entry, skips it if the new string would exceed the limit
and continues with the rest. The client keeps all diagnostics locally.
It sends nothing when no entry fits.

Both settings had the same **final limit** on that string. The arrows
compare asking Spacefolding for **the full limit → half the limit** in
estimated content tokens. For example, with a final limit of 2,048,
the second request used 1,024. We verified the candidate order, output
text and coverage against the original four budgets. No result exceeded
its final limit in 3,000 trials. Empty responses cost zero.

| Encoding | Final limit | Issues hit | Regions | Responses shortened | No entry fit | Mean spent |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `cl100k_base` | 1,024 | 43 → 41 | 81 → 71 | 158 → 0 | 12 → 0 | 806 → 586 |
| `cl100k_base` | 2,048 | 61 → 54 | 152 → 114 | 147 → 0 | 8 → 0 | 1,566 → 1,158 |
| `cl100k_base` | 4,096 | 88 → 77 | 234 → 194 | 140 → 0 | 0 → 0 | 3,614 → 2,292 |
| `o200k_base` | 1,024 | 43 → 41 | 81 → 71 | 172 → 0 | 12 → 0 | 798 → 596 |
| `o200k_base` | 2,048 | 61 → 54 | 152 → 114 | 157 → 0 | 8 → 0 | 1,558 → 1,176 |
| `o200k_base` | 4,096 | 87 → 77 | 234 → 194 | 147 → 0 | 0 → 0 | 3,631 → 2,325 |

**Responses shortened** counts issues where the client skipped at least
one entry, including cases where no entry fit. **Mean spent** counts
tokens in the resulting JSON. At 1,024, both encodings kept a complete
region on 43 of the original 54 issues. Asking for half avoided
omissions in this sample but left more capacity unused. At 4,096 it lost
10 or 11 issue hits overall, depending on the encoding.

As a follow-up we tried the smaller request only on empty results.
With either encoding this filled all 12 empty responses at 1,024
without gaining an issue hit. At 2,048 it filled eight empty responses
and gained three hits, reaching 64. A retry costs an extra retrieval.
Count its latency and any model calls when deciding whether to use it.

A preliminary check of 121 issues motivated the comparison. These are
exploratory results for one client rendering. They cannot guarantee that
halving the request will fit another repository or tokenizer. Always
count the final string and budget separately for the surrounding prompt.

### Reproduce the public inputs

These steps reproduce the eight reports for the main comparison. The
earlier build, edit locations, tokenizer counts and reservation experiment
used separate local scripts. Generated reports stay outside version control.
Treat the tables as exploratory until independently replayed.

Use a fresh directory on a machine with Git, curl, Python 3.10 or later
and pip. The temporary Python package reads the [pinned Parquet file](https://huggingface.co/datasets/Contextbench/ContextBench/tree/c2855792b006af41c67202d33883fb9d46362853/data).
The Node benchmark checks each derived file against a fixed digest before
reading Git objects. It has no Python runtime dependency.

```sh
set -e
work=$(mktemp -d)
curl --fail --silent --show-error --location \
  'https://huggingface.co/datasets/Contextbench/ContextBench/resolve/c2855792b006af41c67202d33883fb9d46362853/data/full.parquet' \
  -o "$work/contextbench.parquet"
python3 -m pip install --target "$work/python" --only-binary=:all: --no-deps duckdb==1.4.4
PYTHONPATH="$work/python" python3 - "$work" <<'PY'
from hashlib import sha256
from pathlib import Path
import json
import re
import sys
import duckdb

work = Path(sys.argv[1])
source = work / "contextbench.parquet"
if sha256(source.read_bytes()).hexdigest() != "2f56535bdc73eb8a68bf4ebb49789d8e9cd4f219ea60df6290b85278aee61ca8":
    raise SystemExit("Unexpected dataset bytes")
for repo in ["django/django", "cli/cli", "clap-rs/clap", "vuejs/core"]:
    name = repo.split("/")[-1]
    rows = duckdb.sql("""
        SELECT original_inst_id, base_commit, problem_statement, gold_context
        FROM read_parquet(?) WHERE repo = ? ORDER BY original_inst_id
    """, params=[str(source), repo]).fetchall()
    prefix = "/workspace/" + repo.replace("/", "__") + "__0.1/"
    cases = [
        dict(id=i, base=b, text=q, contexts=[
            dict(path=r["file"].removeprefix(prefix), text=r["content"])
            for r in json.loads(g)
        ]) for i, b, q, g in rows
    ]
    if not all(re.fullmatch("[a-f0-9]{40}", t["base"]) for t in cases):
        raise SystemExit("Expected full commit IDs")
    data = json.dumps(cases, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
    (work / f"{name}-input.json").write_bytes(data)
    (work / f"{name}-bases").write_text("".join(t["base"] + "\n" for t in cases))
PY
for repo in django/django cli/cli clap-rs/clap vuejs/core
do
  name=${repo##*/}
  git init --quiet --bare "$work/$name-history.git"
  git -C "$work/$name-history.git" -c gc.auto=0 fetch --quiet --no-tags \
    --no-recurse-submodules --depth=1 "https://github.com/$repo.git" \
    --stdin < "$work/$name-bases"
done
```

From the Spacefolding checkout, use the same shell and make sure the local
model is [already cached](../docs/howto/run-benchmarks.md#measure-source-coverage).
Each provider builds 250 in-memory indexes and makes 2,000 retrieval calls.
Budget time for the full run. The benchmark never checks out or executes
the source.

```sh
npm run build
for provider in deterministic local
do
  for name in django cli clap core
  do
    BENCH_EMBEDDING="$provider" npx tsx benchmarks/pack-coverage.ts \
      --contextbench "$work/$name-input.json" "$work/$name-history.git" \
      > "$work/$name-$provider.json"
    node -e 'console.table(require(process.argv[1]).summary)' "$work/$name-$provider.json"
  done
done
npx tsx benchmarks/compare-pack-coverage.ts "$work" > "$work/pooled.json"
node -e 'console.table(require(process.argv[1]).summary)' "$work/pooled.json"
```

[The comparison](compare-pack-coverage.ts) checks the eight reports against
each other, validates the per-task matrix and recomputes the totals. It
cannot authenticate a report or substitute for replaying the pinned inputs.

## Should an oversized result get space first?

**Keep full chunks first.** A separate experiment used all 127 issues from
three other ContextBench projects. We set the rule and primary comparison
before scoring them. These are exploratory measurements from a temporary
evaluation script. The variant is absent from the product.

We indexed JavaScript, MJS and TypeScript under `src/` or
`packages/svelte/src/` in Svelte (89 issues), Python under `sphinx/` in
Sphinx (26) and Python under `src/` in pytest (12). We excluded test paths
and used the same alignment rules as above. Of 1,178 annotations, 909
aligned on 118 issues. All nine issues without a target count as misses.

For each ranking, find the first code chunk skipped for lack of space.
Protect earlier full chunks. If at least 64 tokens remain at that rank,
try a matching excerpt of up to 384 tokens, capped at the remaining space.
If that excerpt costs more than the space left after the normal full-chunk
pass, give it priority at its original rank and repeat selection. Otherwise
keep the normal pack. Both arms use the same candidate order.

The primary comparison used **local structural retrieval at 1,024 tokens**.
The arrows show the current pack followed by the reservation. Gains and
losses count issues with a complete region in only one arm. Displaced
chunks were previously selected in full.

| Retrieval | Issues hit | Gained / lost | Complete regions | Eligible lines found | Full chunks displaced |
| --- | ---: | ---: | ---: | ---: | ---: |
| Local structural | 17 → 17 | 2 / 2 | 38 → 31 | 539 → 530 | 42 |
| Deterministic structural | 16 → 22 | 6 / 0 | 33 → 42 | 602 → 682 | 49 |
| Text | 17 → 23 | 6 / 0 | 35 → 44 | 484 → 544 | 35 |

The local difference was zero percentage points, with a paired 95%
interval from −3.1 to +3.1. The variant also lost complete regions and
lines. We required a positive lower bound and no losses in either total
to justify further testing of this rule. The other two rankings gained
issues here, but the deterministic variant lost one at 512 tokens. This
decision applies to the tested allocation rule and model.

## Which extra reads recover a reference?

**Query excerpts find a reference on more issues. Whole files complete
more issues.** After the pack is fixed, a client can still read source.
We compared four ways to spend an extra allowance on the same 250 issues,
base commits, frozen 1,024-token packs and candidate order as the main
comparison, and fixed the rule and primary comparison before scoring.
These are exploratory measurements. Nothing here changes retrieval,
packing or defaults, and no editor ran.

[read-policies.ts](read-policies.ts) visits each distinct path once, in
first-appearance order, on two lists: **ranked**, the paths of the ten
retrieved chunks, and **shown**, the paths in the pack. **Whole** opens
files that fit and skips the rest, as in the
[editing pilot](edit-pilot/README.md#what-can-another-file-read-recover).
**Prefix**, **Match** and **Unseen** divide what remains across the paths
left, rounding up and carrying unspent space forward. A file that fits
its share is read in full. Otherwise Prefix takes the longest run of
complete opening lines, Match takes the built-in query excerpt, and
Unseen scores that excerpt while ignoring lines the pack already showed
for the path. A policy without an excerpt skips the path.

Selectors see only the issue text, the pack, candidate paths and pre-fix
source. Each returned item is charged separately, including repeated
lines and clipping markers. Items and examined bytes are recorded beside
the tokens: each returned file for Whole, the returned lines for Prefix,
and every scored line of every candidate for Match and Unseen. These are
not total agent cost. A hit needs one complete aligned reference inside a
single item at the correct path; separate excerpts never join. The 15
issues without an aligned reference stay in every count as misses.

The primary comparison used **local BGE structural search on ranked
paths**. Each cell counts issues with at least one complete reference.
Gains, losses and ties pair Unseen with Whole on the same issue. The
frozen packs alone showed a reference on 54 issues.

| Extra tokens | Whole | Prefix | Match | Unseen | Gains | Losses | Ties |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,024 | 56 | 65 | 74 | 78 | 23 | 1 | 226 |
| 4,096 | 89 | 100 | 117 | 114 | 39 | 14 | 197 |
| 8,192 | 116 | 124 | 139 | 136 | 36 | 16 | 198 |
| 16,384 | 144 | 154 | 163 | 163 | 33 | 14 | 203 |
| 32,768 | 163 | 175 | 177 | 177 | 21 | 7 | 222 |

At 4,096 extra tokens Unseen reached 10.0 percentage points more issues
than Whole, with a paired 95% interval from 4.4 to 15.6. Match reached
11.2 points more (5.6 to 16.8). Ignoring lines already shown did not
help consistently: Match and Unseen traded places under the other
rankings below. Whole spent 76% of its allowance because the next file
often did not fit. The excerpt policies spent 98%.

Whole files complete more issues. Each cell counts issues with every
aligned reference visible:

| Extra tokens | Whole | Prefix | Match | Unseen |
| ---: | ---: | ---: | ---: | ---: |
| 0 (pack only) | 14 | 14 | 14 | 14 |
| 1,024 | 14 | 14 | 15 | 16 |
| 4,096 | 40 | 21 | 27 | 26 |
| 8,192 | 58 | 36 | 43 | 44 |
| 16,384 | 80 | 61 | 72 | 66 |
| 32,768 | 97 | 95 | 99 | 99 |

Unseen trailed Whole by 5.6 points at 4,096 (interval −9.6 to −1.6) and
by 5.6 at 16,384 (−10.8 to −0.4). At 32,768 the difference was 0.8 points
(−3.2 to 4.8). Costs and partial evidence at 4,096 on ranked paths:

| Policy | Items | Tokens | Examined | Regions found | Lines found |
| --- | ---: | ---: | ---: | ---: | ---: |
| Whole | 571 | 783,088 | 3.1 MB | 247 of 1,298 | 3,052 of 28,316 |
| Prefix | 1,971 | 1,012,215 | 4.1 MB | 211 of 1,298 | 4,885 of 28,316 |
| Match | 1,967 | 1,011,687 | 45.6 MB | 248 of 1,298 | 4,039 of 28,316 |
| Unseen | 1,884 | 1,007,351 | 45.6 MB | 246 of 1,298 | 4,373 of 28,316 |

The excerpt policies reach about 400 tokens per candidate file, so they
show part of many files. Whole files spend on the few that fit and then
show every reference in them. The reference regions of an issue often
sit in one or two files, which is why whole files complete more issues
until the allowance is large enough for most of them. The same pattern
appeared on the
[21 calibration tasks](edit-pilot/README.md#do-smaller-reads-recover-more),
where a task counts only with every literal match.

Per project at 4,096 extra tokens on ranked paths, local BGE structural
search. Each cell counts issues with at least one complete reference.

| Project | Issues | Pack only | Whole | Prefix | Match | Unseen | Gains | Losses | Ties |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Django | 129 | 25 | 42 | 48 | 65 | 62 | 26 | 6 | 97 |
| GitHub CLI | 70 | 22 | 36 | 34 | 36 | 36 | 6 | 6 | 58 |
| clap | 36 | 5 | 8 | 15 | 13 | 13 | 7 | 2 | 27 |
| Vue | 15 | 2 | 3 | 3 | 3 | 3 | 0 | 0 | 15 |

Twenty of the 25 net gains came from Django. On Vue every policy matched
Whole, and on GitHub CLI the gains and losses balanced. On the shown
paths the gap was smaller and Whole never lost to Unseen
(74 against 96 issues at 4,096; 22 gains and no losses), and the excerpt
policies also completed more issues there (41 for Match against 33 for
Whole). Re-reading a file the pack already shows adds less than opening
a new one.

The other rankings at 4,096 extra tokens on ranked paths agree with the
primary comparison:

| Ranking | Whole | Prefix | Match | Unseen | Gains | Losses | Ties | Unseen − Whole (95% interval) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Local structural | 89 | 100 | 117 | 114 | 39 | 14 | 197 | +10.0 (4.4 to 15.6) |
| Deterministic structural | 101 | 102 | 113 | 118 | 29 | 12 | 209 | +6.8 (2.0 to 11.6) |
| Text | 104 | 112 | 118 | 120 | 35 | 19 | 196 | +6.4 (0.8 to 12.0) |

Whole files showed every reference on more issues under each ranking
(40, 40 and 48 against 26, 27 and 31). Scores at different allowances
are correlated observations of the same issues, not independent
evidence.

**Decision.** Change nothing in the product. A client that needs one
anchor per issue should read query excerpts; a client that needs every
reference of an issue should read whole files as the allowance grows.
Either way, count items and bytes examined beside tokens when comparing
read strategies. Keep excerpt reads experimental until an editor run
shows an effect on tasks.

Replay after preparing the inputs above, with the local model cached.
Each provider builds 250 in-memory indexes and makes 500 retrieval
calls. Run the local provider one project at a time; concurrent
onnxruntime processes slow each other down.

```bash
for provider in deterministic local
do
  for name in django cli clap core
  do
    BENCH_EMBEDDING="$provider" npx tsx benchmarks/read-policies.ts \
      --contextbench "$work/$name-input.json" "$work/$name-history.git" \
      > "$work/$name-reads-$provider.json"
  done
  npx tsx benchmarks/read-policies.ts --compare \
    "$work"/{django,cli,clap,core}-reads-"$provider".json > "$work/reads-pooled-$provider.json"
done
```

The comparison checks each matrix, recomputes every total and interval,
and refuses mixed builds, settings, providers or duplicate datasets. It
cannot authenticate a report or substitute for replaying the pinned
inputs.

## Known-file check across four languages

[Excerpt localization](excerpt-localization.ts) supplies the selector with
the correct file before a change. It bypasses both retrieval and indexing.
It takes the first 100 eligible non-merge changes per history, scanning at
most 1,600 commits from each fixed revision. Each must have one eligible
source file in the language, a base file over 1,024 estimated tokens and
at most 128 KiB, and one to ten unambiguous old-side hunks. The query comes
from the change message, rejecting explicit file mentions. Messages written
after a fix may reveal its solution. The mismatched control rotates the
queries by 50 positions within each history.

| Git history under `corpora/` | Starting commit |
| --- | --- |
| django | `0a2bc6d88ffd7918ca9bbe039ec2f4ed7dd639c9` |
| typescript | `f3d3968058b5ee0f1c78dc1484a287d9f33bf638` |
| rust | `d1fc603d1788cc3c0eebdb94a45a61c4f33b1674` |
| kubernetes | `870565d3713d0c8d69f7959d0ce61a4a5ce66e3b` |

Each column shows complete regions from **prefix / mismatched / real query**
at the given limit. Here all three methods have the full column budget.

| History | Regions | 256 tokens | 512 tokens | 1,024 tokens |
| --- | ---: | ---: | ---: | ---: |
| Django | 198 | 28 / 3 / 41 | 51 / 8 / 71 | 67 / 25 / 93 |
| TypeScript | 193 | 17 / 6 / 19 | 36 / 12 / 32 | 57 / 22 / 50 |
| Rust | 237 | 18 / 9 / 33 | 26 / 19 / 58 | 53 / 35 / 104 |
| Kubernetes | 193 | 13 / 7 / 32 | 24 / 18 / 60 | 50 / 44 / 103 |

At 512 tokens the real query found 221 of 821 regions, the prefix found
137 and the mismatched query found 57. TypeScript favored the prefix at
512 and 1,024 tokens. In a post-hoc check at 512 tokens, 20 of the
21 TypeScript losses had a prefix hit in a hunk with an import header or an
added or removed import line. This is a hint about which evidence each
method favors. We kept all these edits in the comparison. This check says
nothing about finding the file in the first place.

We also used these histories to explore how strongly to discount repeated
query terms. Weaker penalties sometimes helped with a known file, but lost
coverage on some of the 21 end-to-end calibration tasks. We kept the simple
inverse-frequency rule. Both checks informed development. Neither is a
holdout.

## Retrieval time on the same TypeScript index

We used the first 20 compiler commit subjects from the TypeScript sample
above. The earlier build indexed `src/compiler` at the pinned revision
once per provider. Within each comparison both builds read the same
database, with 78 files, 1,393 chunks, 11,286 symbols and 53,224 references.
This isolates changes in query processing from changes in the index.

We ran three warm-ups per operation and alternated which build ran first
on each timed query. Rankings, scores and explanations matched for each
pair. The returned packs can still differ. Arrows run from the earlier
build to the current one. **Faster queries** counts cases where the
current build took less time. Timings exclude model startup and indexing.
These small, shared-host measurements depend on the hardware and workload.

### Default local retrieval

Both builds called `retrieve(query)` with no options. They shared one
warm BGE model and computed a new embedding for every call. We verified
that vector search ran successfully. Each query requested eight to ten
candidates and had a 13,000-token target. Mean estimated content rose
from 11,161 to 11,535. The first row includes the time in the second.

| Operation | Median, ms | 95th percentile, ms | Faster queries |
| --- | ---: | ---: | ---: |
| Retrieval and packing | 600.7 → 300.7 | 628.1 → 326.6 | 20 / 20 |
| Query embedding | 13.6 → 13.4 | 17.5 → 17.9 | 12 / 20 |

### Deterministic provider

The deterministic provider uses a separate sparse scoring path for
structural retrieval. This test used ten candidates and a 1,024-token
limit. Lookups requested 100 results from one storage method at a time.
These times are separate measurements and cannot be added together.

| Operation | Median, ms | 95th percentile, ms | Faster queries |
| --- | ---: | ---: | ---: |
| Structural retrieval and packing | 1,474.2 → 726.4 | 1,635.9 → 840.7 | 20 / 20 |
| Text retrieval and packing | 123.4 → 112.7 | 139.6 → 127.1 | 20 / 20 |
| Structure lookup | 436.4 → 158.1 | 478.8 → 176.7 | 20 / 20 |
| Lexical lookup | 121.8 → 100.9 | 144.7 → 125.7 | 20 / 20 |
| FTS5 lookup | 6.4 → 2.8 | 7.6 → 3.8 | 20 / 20 |

As a cross-check, we ran the [profiler](profile-retrieval.ts) twice per
build with fresh indexes of the 77 source files, excluding the project
configuration. Ingestion took 15.0 and 14.8 seconds on the earlier build
and 5.5 and 5.7 seconds on the current build. Structural retrieval took
1,503 and 1,501 ms at the profiler's lower median on the earlier build
and 780 and 772 ms on the current one. This cross-check excludes neural
model inference.
