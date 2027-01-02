---
title: Run Benchmarks
description: How to run Spacefolding quality gates, task qualification, context experiments, and claim protocols.
last_updated: 2026-12-24
review_schedule: quarterly
owner: maintainers
doc_type: howto
---

# Run Benchmarks

Use this guide when you need to validate build quality, retrieval quality,
focused context efficiency, or a realism-gated context-management claim.
Future work is tracked in the [roadmap](../ROADMAP.md).

## Run the Standard Quality Gate

Use Node `22.17.0` for the complete suite, matching CI and the scoped Node-test
judge's exact runtime requirement.

```bash
npm run build
npm run lint
npm run lint:benchmarks
npm run claims:check
npm test
```

`lint` checks production TypeScript. `lint:benchmarks` separately checks the
benchmark-only research modules, which are intentionally outside the product
build configuration. Run `npm run smoke:package` to install a fresh tarball
and check retrieval through the CLI and an MCP client over stdio. Both must
identify the same original chunk when the budget forces an excerpt.

For an optional real-model check, run `node scripts/smoke-local-models.mjs`
after building. It disables downloads and fails if generation or reranking
falls back. To populate an empty cache, run it once with `--download`
(about 600 MB of FP32 weights across BGE Small, FLAN-T5 Small and MS MARCO
MiniLM). Run again without that flag to verify offline operation.

A [retained local operational receipt](../../benchmarks/evidence/runtime-validation/2026-10-28/manifest.json)
contains hashes and logs for the suite, package, default local model, frozen
deterministic gate, and Docker isolation/persistence checks. It is not model-quality
or agent-quality evidence.

## Measure source coverage

Run these diagnostics from a full source checkout with Node `22.17.0`. They
read Git objects and build in-memory indexes. They never check out or execute
the historical sources. Keep generated reports in a temporary directory.

```sh
npm run build
work=$(mktemp -d)
BENCH_EMBEDDING=deterministic npx tsx benchmarks/pack-coverage.ts > "$work/pack.json"
node -e 'console.table(require(process.argv[1]).summary)' "$work/pack.json"
```

This uses the 21 qualified calibration tasks. Each hit requires the correct
path and every line of a unique pre-fix patch region, including its context,
inside one returned chunk. The four budgets are 512, 1,024, 2,048 and 4,096
estimated content tokens. Compare the following fields within each row.

| Field | Evidence counted |
| --- | --- |
| `pool` | Retrieved top ten before selection, excluding metadata-only parents |
| `rankedFiles` | Complete files in order of first appearance in the pool, skipping those that exceed the remaining budget |
| `whole` | Full chunks that fit. File references contribute no source. |
| `prefix` | Same full chunks plus complete leading lines of each compressed input, using at most the cost charged to its replacement |
| `packed` | Same full chunks plus complete, contiguous copied source in the actual response |

Inspect `rows` for task-level wins and losses. Each row's `lines` object
also counts distinct nonblank evidence lines unique in the original file.
This shows partial coverage when an entire region would exceed the budget.
The `snapshots` entries record base commits, source hashes, vector checks
and exclusions. The `config` and `implementation` objects record model,
runtime and code identities. Replays reject missing sources, mismatched
inputs, changing candidate order, incomplete indexes and inconsistent
content budgets. Reports exclude format and prompt overhead. Patch
correctness and actual model billing need separate tests.

To test the default local model, first cache it with `node dist/main.js download-model`
if needed. The diagnostic disables remote model downloads.

```sh
BENCH_EMBEDDING=local npx tsx benchmarks/pack-coverage.ts > "$work/pack-local.json"
```

The [public replay instructions](../../benchmarks/PACK-COVERAGE.md#reproduce-the-public-inputs)
cover 250 issues with human annotations from ContextBench across Django,
GitHub CLI, clap and Vue. Run all eight reports from the same installation.
The [runtime fingerprints](../../benchmarks/runtime-artifacts.ts) include
absolute paths as well as file contents, so moving an installation can
change the fingerprint. Use a single output directory for all eight files.

```sh
npx tsx benchmarks/compare-pack-coverage.ts "$work" > "$work/pooled.json"
node -e 'console.table(require(process.argv[1]).summary)' "$work/pooled.json"
```

The comparison checks pairing, candidate consistency across budgets and
agreement between the two text controls. Inspect `taskHitRateVsPrefix` and
`taskHitRateVsFiles` for the paired difference in the fraction of issues
with at least one complete region. The `emptyFilePacks` count shows how
often the whole-file control returned no source.

For a faster check of the excerpt selector in isolation, use the [pinned
histories](../../benchmarks/PACK-COVERAGE.md#known-file-check-across-four-languages).

```sh
npx tsx benchmarks/excerpt-localization.ts > "$work/known-file.json"
```

This command reads Git objects directly from local histories under
`corpora/{django,typescript,rust,kubernetes}`. It gives the selector the
correct file and compares real and permuted queries with a prefix. It skips
ranking and indexing. The root `.gitignore` and `.dockerignore` keep those
checkouts out of Spacefolding's own index and build context. Neither
diagnostic affects CI thresholds or promotes a research claim.

### Replay direct name lookups

The [definition benchmark](../../benchmarks/definition-coverage.ts) uses
the installed TypeScript compiler to find reference bodies at Spacefolding
commit `731f05a`. Only the name goes into retrieval. Run from the project
root with dependencies installed and the Git history available.

```sh
npm run build
work=$(mktemp -d)
node_modules/.bin/tsx benchmarks/definition-coverage.ts > "$work/direct.json"
node -e 'console.table(require(process.argv[1]).results.map(({rows, ...r}) =>
  [r.project, r.prefix, r.offset || 0, r.queries, r.inPool, r.hits]))' "$work/direct.json"
```

See [the retry comparison](#reproduce-the-retry-comparison) for
the latest results and four more projects. Append `--all` for
the ten original samples or `--extension` for
the six separate samples in the [follow-up](../../benchmarks/PACK-COVERAGE.md#recovering-missing-ranges).
Use `--budget 512`, `--budget 2048` or `--budget 4096` to change the
default 1,024-token content limit. The reference set always includes
definitions of 256 through 1,024 estimated tokens.
This needs Python 3.8 or later and local histories in
`corpora/{typescript,vscode,kibana,django,superset}` at the commits
listed in the script. The benchmark reads the Git objects without
fetching them or executing the source. It uses deterministic embeddings
and requires no model files.

To reproduce the earlier range recovery comparison, run the following from the same
project root. Both use the follow-up benchmark and the same locked
dependencies. The script reads the Git histories from the current
directory, even when the engine lives in a temporary directory.

```sh
for ref in 05fb62a b766e10; do
  dir="$work/$ref"
  mkdir "$dir"
  git archive "$ref" src scripts package.json package-lock.json tsconfig.json | tar -x -C "$dir"
  git archive b766e10 benchmarks | tar -x -C "$dir"
  cmp package-lock.json "$dir/package-lock.json"
  ln -s "$PWD/node_modules" "$dir/node_modules"
  npm --prefix "$dir" run build
  for sample in all extension; do
    node_modules/.bin/tsx "$dir/benchmarks/definition-coverage.ts" "--$sample" > "$work/$ref-$sample.json"
  done
done
```

Check `sha256` for the source files and `indexSha256` for ordered chunks
before comparing each sample. Pair rows by path, line and name. A `rank`
of zero means no candidate contained the entire definition. Each
`selection` entry records a chunk index and either the full text hash
or `null` for a compressed view. Count misses and losses as well as gains.
The [release archive](https://github.com/BColsey/spacefolding/releases/tag/benchmark-definition-recovery-b766e10)
includes an offline checker and hashes for the earlier report. Using the
new benchmark in both directories changes the earlier source digest.
The runtime digest and result rows should still match. See the
[original guide](https://github.com/BColsey/spacefolding/blob/e53da2318abc273aee1091e9d999e086f078bfd2/docs/howto/run-benchmarks.md#replay-direct-name-lookups)
for the first comparison.

### Reproduce the retry comparison

The [latest report](../../benchmarks/PACK-COVERAGE.md#fitting-a-definition-on-retry)
uses Node 22.17.0, TypeScript 5.9.3 and Python 3.14.4. Use Python 3.14
to parse the CPython sample. All commands below run offline once the Git
objects and locked packages are available. Running the benchmark never
installs models or executes code from a sampled repository.

From the project root, put both builds in a fresh directory. The earlier
engine uses the same measurement code as the revised one. Each replay
checks the ordered index, the token sums and the source of returned lines.

```sh
work=$(mktemp -d)
repo="$PWD"
for ref in 1386505 28b47c9; do
  dir="$work/$ref"
  mkdir "$dir"
  git archive "$ref" src scripts package.json package-lock.json tsconfig.json | tar -x -C "$dir"
  git archive 28b47c9 benchmarks | tar -x -C "$dir"
  cmp package-lock.json "$dir/package-lock.json"
  ln -s "$repo/node_modules" "$dir/node_modules"
  npm --prefix "$dir" run build
  for budget in 512 1024 2048 4096; do
    node_modules/.bin/tsx "$dir/benchmarks/definition-coverage.ts" --all --budget "$budget" > "$work/$ref-all-$budget.json"
  done
  node_modules/.bin/tsx "$dir/benchmarks/definition-coverage.ts" --extension > "$work/$ref-extension-1024.json"
done
```

To replay an external project, use `--external cpython`, `--external pyright`,
`--external pandas` or `--external angular` on its own with the desired
budget. The benchmark reads `corpora/<project>` under the working directory.
The [source manifest](../../benchmarks/definition-coverage.ts) pins the
commits, directory prefixes and eligible file counts.

If the four Git histories are missing, this optional step explicitly
downloads them into the temporary directory without a checkout.

```sh
mkdir "$work/corpora"
git clone --no-checkout --depth 1 --branch v3.14.0 https://github.com/python/cpython.git "$work/corpora/cpython"
git clone --no-checkout --depth 1 --branch 1.1.405 https://github.com/microsoft/pyright.git "$work/corpora/pyright"
git clone --no-checkout --depth 1 --branch v2.3.3 https://github.com/pandas-dev/pandas.git "$work/corpora/pandas"
git clone --no-checkout --depth 1 --branch 20.3.0 https://github.com/angular/angular.git "$work/corpora/angular"
```

For histories already in the project, omit `cd "$work"`. Each project
runs separately, so you can also limit the loop to a single repository.

```sh
(
  cd "$work"
  for ref in 1386505 28b47c9; do
    for project in cpython pyright pandas angular; do
      for budget in 512 1024 2048; do
        "$repo/node_modules/.bin/tsx" "$work/$ref/benchmarks/definition-coverage.ts" \
          --external "$project" --budget "$budget" > "$work/$ref-$project-$budget.json"
      done
    done
  done
)
```

Compare each JSON file with the matching report in `engine/` in the
[release archive](https://github.com/BColsey/spacefolding/releases/tag/benchmark-definition-margins-28b47c9).
Use `before` for `1386505` and `after` for `28b47c9`. For example,
`1386505-pandas-1024.json` corresponds to `engine/pandas-1024-before.json`.
To verify the stored results without cloning any repositories, extract
the archive and run `python3 -IB verify.py` inside it. Pass `--csv` with
a new output directory outside the archive to rebuild the three tables.

## Run The Task-Success Qualification Pipeline

This four-stage pipeline creates evidence candidates, but no stage by itself
establishes agent quality.

### 1. Generate curator drafts

```bash
npm run benchmark:generate-task-success-drafts -- \
  --repo /absolute/path/to/repository \
  --output /tmp/task-success-drafts.json \
  --max-commits 200 \
  --limit 50 \
  --min-files 1 \
  --max-files 5
```

The generator accepts `--include-tests` when test-file changes are intentionally
in scope. It writes only under `/tmp`, refuses to overwrite, excludes unsupported
commits, and emits its exclusion counts.

The output is deliberately **not** a `TaskSuccessDataset`. Every candidate is a
draft with placeholders. A curator must supply an explicit wrong patch and a
deterministic judge, then review task text, both patches, judge scope, history,
hidden evidence, and the future context corpus for contamination. Do not feed a
draft directly to qualification or an agent.

### 2. Build the strict curated dataset

Convert only reviewed drafts to the strict contract described in the
[task-success executable contract](../reference/task-success-contract.md).
There is no generic automatic conversion command: wrong-patch construction,
judge selection, and contamination decisions require curator accountability.
The retained Spacefolding calibration uses a specific reviewed curation recipe,
not automatic inference of judges from commit messages.

The retained [real calibration funnel](../../benchmarks/task-success/calibration/qualification-funnel.json)
links the original intake, reviewed tasks, hidden behavioral tests, both executed
curation versions, qualified subsets and source/policy archives. The original
intake remains an immutable historical draft record. Changed judges get a new
curation version; earlier rejected outcomes are not overwritten.

This is one-repository calibration with explicitly bounded witnesses. Its gold
history and evaluator artifacts must not enter future agent inputs. It does not
establish holdout performance, independent human validation, or agent improvement.

### 3. Qualify every curated task

```bash
npm run --silent benchmark:qualify-task-success -- \
  --dataset /tmp/curated-task-success.json \
  --pretty > /tmp/task-success-qualification.json
```

The command emits one JSON report. Exit `0` is accepted, `1` rejected, `2`
input-invalid, `3` indeterminate, and `4` a safety violation. Invalid judge runs
remain in the report and are never scored as success. Scoped Node-test judges
require exact Node `22.17.0`. The current Vitest policy also pins Vitest `4.1.12`.
Deterministic file assertions use the same five-control qualification pipeline.

The local runner is for operator-trusted repositories and judges, not hostile code.

To compare the installed judge with the reviewed v2 calibration, use a
full-history Spacefolding checkout with the locked dependencies installed.
Keep the checkout unchanged until the command finishes.

```bash
node_modules/.bin/tsx benchmarks/task-success/replay-calibration.ts
```

The [replay](../../benchmarks/task-success/replay-calibration.ts) checks
the archived input and report digests, then copies the 21 tasks with the
current checkout path and Vitest policy. It runs the same 105 controls,
checks source preservation, and compares the ledger, patch identities,
test events and counts. Runtime fingerprints change with the runner.
All controls in the new run must share one fingerprint. The command
prints the path to a fresh directory under `/tmp` containing the input,
report, ledger, qualified tasks and manifest. Keep these files private.
They include the hidden tests and solutions.

The [editing pilot](../../benchmarks/edit-pilot/README.md) checks this
runtime fingerprint too. It covers the entire dependency lockfile, so even
a SQLite driver update changes it. After a successful replay, compare the
reported `runtime` with `EDIT_PILOT_RUNTIME` in
[isolation.ts](../../benchmarks/edit-pilot/isolation.ts). Use the requalified
fingerprint for new runs and rebuild the judge image. To score an earlier
run, keep its original source revision, lockfile and image together.

The old Vitest 4.1.9 records remain readable. Passing an archived or
mixed-policy dataset directly to the current qualification runner exits
with code 2 before it runs any tests. The archived policy sources and
original reports remain in the calibration folder.

### 4. Retain the full qualification funnel

```bash
npm run benchmark:retain-task-success -- \
  --dataset /tmp/curated-task-success.json \
  --qualification-report /tmp/task-success-qualification.json \
  --qualified-dataset-out /tmp/qualified-task-success.json \
  --ledger-out /tmp/task-success-qualification-ledger.json \
  --manifest-out /tmp/task-success-qualification-manifest.json
```

The ledger records every declared source task and outcome, including tasks left
unrun after an early stop. Exit `0` means the artifacts were written; `1` means
an output already exists; `2` means invalid inputs or no publishable retained
tasks; and `3` means writing failed. Use `--force` only when intentionally
replacing all named output artifacts.

If no task is accepted or any safety violation occurs, the command writes the
full ledger plus an explicit abort manifest, writes **no** qualified
`TaskSuccessDataset`, and exits nonzero. The manifest always carries
`empiricalClaimMade: false`.

## Run Longitudinal Validity Plumbing

The schemas, scoring boundaries, and encoded controls are described in the
[validity-aware context reference](../reference/validity-aware-context.md).

With a versioned longitudinal input prepared outside the claim registry:

```bash
npm run benchmark:evaluate-validity-longitudinal -- \
  --input /tmp/longitudinal-validity-input.json \
  --out /tmp/longitudinal-validity-report.json
```

Exit `0` means the encoded controls passed, `1` a control failed, `2` the input
was invalid, `3` the output path was invalid, and `4` writing failed. The CLI
refuses to overwrite unless `--force` is supplied and refuses to write reports
under `benchmarks/claims/`. Before writing, it replays and validates the report
against the exact input object. Keep that input with any retained report: the
standalone self-consistency validator cannot authenticate a source input, and
the unkeyed digests are not signatures or trusted-time attestations.

The evaluator exercises base, validity-aware, absent-anchors,
shuffled-observations, future-anchor-replay, repeated-execution, and stale/current
controls. Its report fixes `empiricalClaimMade: false`. Passing synthetic or
structural controls is not a real-data retrieval or task-success result.

## Materialize Context Arms

`benchmarks/context-arms/index.ts` is an importable dry-run library with no CLI
or agent/model invocation. Verify its contract with:

```bash
npx vitest run tests/context-arms.test.ts
```

The library returns two deliberately separate objects:

- `agentPayloads` contains only a public task projection and selected path/text
  context. These index-aligned payloads contain no arm labels.
- `evaluatorAudit` contains arm labels, hidden-scope exclusions, identities,
  hashes, diagnostics, and control metadata. Never send this object to an agent
  or model.

Corpus-entry `blobSha256` values detect text inconsistency only. They do not
authenticate that a path contains that text at the declared Git revision. The
trusted evaluator must build entries from immutable Git blobs and retain that
external path/revision provenance; do not accept caller-self-attested entries as
claim evidence.

The materializer's audit has `dryRun: true` and `empiricalClaimMade: false`.
The [local editing pilot](../../benchmarks/edit-pilot/README.md) separately
builds its requests from the public projection and pre-fix source, runs an
offline model, and tests applicable edits in isolated containers. Keep its
calibration results separate from any holdout.

## Evaluate Promotion Protocol Eligibility

After a preregistration and paired outcomes have actually been frozen and
retained, evaluate the exact input with:

```bash
npm run benchmark:promotion-gate -- \
  --input /tmp/promotion-gate-input.json \
  --out /tmp/promotion-gate-report.json
```

Exit `0` is `eligible`, `1` is `hold`, `2` is invalid input, `3` is an invalid
output path, and `4` is a write failure. The CLI refuses claim-registry output
paths and will not overwrite without `--force`.

`eligible` means only that the supplied artifacts satisfy the encoded protocol.
Every report fixes `empiricalClaimMade: false`; eligibility is not a quality,
novelty, outperformance, or runtime-promotion claim. No real frozen input or
paired agent/model outcome is currently provided by the repository.

## Run Ranking Evaluation

Write working JSON under `/tmp`. When reporting empirical results, retain the
exact inputs, outputs, and identities in durable artifact storage; temporary
paths alone are not retained evidence.

```bash
npx tsx benchmarks/evaluate.ts \
  --strategy all \
  --json > /tmp/spacefolding-eval.json
```

This measures top-k ranking quality with exhaustive selection so token-budget pruning does not affect ranking metrics.

`structural`, `hybrid`, `text`/`fts` and `vector` run the product's `production-default`
pipeline, which has had no in-pipe reranker since 2026-12-04. The published tables in
`FROZEN-CLAIM.md` and `COMMIT-DERIVED-FINDINGS.md` predate that and were produced with
the keyword-overlap reranker in-pipe; reproduce them with
`BENCH_PIPELINE_RERANKER=deterministic` (recorded in each strategy's metadata as
`productionReranker`).

### Check a reranker comparison

Run the oracle first. It uses the known answer to move relevant chunks to
the front. This checks whether the scoring workflow can detect a change on
the included fixture. It also shows when a reranker has no relevant chunks
to promote. These four strategies run only when explicitly selected.

```bash
set -eu
results=$(mktemp -d /tmp/spacefolding-rerank-XXXXXXXX)
export SPACEFOLDING_DISABLE_AST_SUBPROCESS=1 BENCH_EMBEDDING=deterministic
export BENCH_RERANK_CANDIDATE_WINDOW=20
for arm in structural-plain structural-rerank-oracle; do
  npx tsx benchmarks/evaluate.ts \
    --corpus-snapshot benchmarks/fixtures/self-corpus.json \
    --strategy "$arm" --json > "$results/$arm.json"
done

npx tsx benchmarks/reranker-claim-report.ts \
  --baseline "$results/structural-plain.json" \
  --candidate "$results/structural-rerank-oracle.json" \
  --manifest benchmarks/claims/reranker-reliability.json \
  --require-confirm
```

For an ordinary comparison, replace the oracle with
`structural-rerank-deterministic` or `structural-rerank-cross-encoder`.
Remove `--require-confirm` to inspect an unsuccessful comparison without
failing the shell. Invalid evidence still exits nonzero.

For a local cross-encoder, set
`BENCH_RERANKER_MODEL=Xenova/ms-marco-MiniLM-L-6-v2` in the environment.
An explicit ID allows a first-use download. Without one, benchmark workers
only check the cache for the legacy model.
[Cache the model](../configuration.md#local-reranking) before measuring it.
To check rejection of deterministic fallback, set
`BENCH_RERANKER_DETERMINISTIC_FALLBACK=1` for the cross-encoder run.

Use the same query treatment for every arm. The included fixture uses
original queries. On [commit-derived tasks](../../benchmarks/COMMIT-GROUND-TRUTH.md),
`--symbol-removed` requires a variant on every row. See the
[paired replay checks](../reference/benchmark-provenance.md#reranker-comparisons)
for interpretation. The [multi-repository claim](../../CLAIMS.md#candidate-pre-run)
remains a candidate.

## Interpret Ranking Results

Use the ranking benchmark to answer whether retrieval is useful before an
agent spends tokens on code. Each task has one or more expected files. The
benchmark runs a strategy, ranks retrieved paths, and compares that ranked list
with the expected files.

| Metric | Read it as |
| --- | --- |
| `recallAt10` | Mean fraction of each task's expected files found among its first ten distinct paths. |
| `hitsAt1`, `hitsAt5` | Fraction of tasks with any expected file first or in the first five, respectively. |
| `ndcgAt10` | Whether expected files appear near the top of the first 10 results. |
| `mrr` | How early the first expected file appears. `1.0` means rank 1. |
| `avgResults` | How broad the strategy's candidate set is before the top-k cutoffs. |

The composite gate compares structural retrieval against the strongest
lexical arm in the run (BM25F, FTS or keyword) on Recall@10. It separately
requires a first-file win over FTS when that claim is in scope. A file
can rank highly even when the context pack omits the needed lines.

Only convert recall into task counts when each task has one expected
file. Finding one of two expected files earns 0.5 recall. To count tasks
with any hit at ten, count the per-task `recallAt10` values above zero.

For large corpora, shard task evaluation across worker threads after the corpus
has been ingested:

```bash
npx tsx benchmarks/evaluate.ts \
  --dataset /tmp/spacefolding-heldout-repo.json \
  --corpus /path/to/other/repo \
  --strategy structural \
  --workers 10 \
  --max-chunks 1000000 \
  --json > /tmp/spacefolding-heldout-repo-structural.json
```

Ranking, focused evaluation and profiling check that the index still
contains every input path and every piece of each split file. Eviction
can leave a vector for every remaining chunk while losing entire files.
An incomplete index stops the run before scoring or cache publication.
If that happens, check the chunk limit (100,000 by default) and available
memory. Use `--max-chunks` for ranking or `MAX_CHUNKS` for all three
commands. If a cached index fails validation, retry with
`SF_BENCH_CACHE_DIR` unset or point it at a fresh directory. These
checks cover file membership and split structure. Keep cache directories
private and use only trusted inputs.

## Profile indexing and search

Run the profiler against a fixed checkout and an ordered task list. It
builds a disposable index with deterministic embeddings. The default
corpus is `src` and the default dataset is `benchmarks/dataset.json`.

```bash
npm run build
npx tsx benchmarks/profile-retrieval.ts --strategy structural \
  --json > /tmp/spacefolding-profile.json
```

Use `--corpus` and `--dataset` together for a different project. Each
entry in `tasks` needs an `id` and a `task` string. Keep the file set,
task order, parser settings and token budget fixed between runs.

- `ingestMs` covers reading and indexing the source files. `dbBytes`
  includes the SQLite sidecar files present at measurement time.
- `firstQueryMs` includes any cache setup after ingestion.
  `subsequentQueryMs` summarizes the other searches and is `null` on
  a single-task run. `queryMs` covers all searches. The median averages
  the middle pair for even counts. The nearest-rank p95 is the maximum
  for fewer than 20 samples.
- `memory.peakRss` is the process high-water mark in bytes, including
  indexing. `memory.rss` is the resident size after retrieval.

Repeat runs with both versions in alternating order. Compare returned
tokens and ranking results alongside latency. Faster searches can also
come from retrieving less context.

### Compare two reader builds offline

Use the [paired replay](../../benchmarks/reader-replay.ts) to check whether
two builds return the same context. It stops on a changed response and
writes one JSON report on success. Run it from a full Spacefolding clone
with the locked packages installed. Both builds must be trusted and use
the same lockfile. The example uses Node 22.17.0 and Bash.

The replay reads Git objects from `corpora/<project>`. The project checkout
can be bare. It needs the pinned commit and enough history to reproduce the
commit subjects. VS Code uses paths and needs only the pinned tree.

| Project | Commit | Queries |
| --- | --- | --- |
| `typescript` | `f3d3968058b5ee0f1c78dc1484a287d9f33bf638` | 20 compiler commit subjects and 20 unique names |
| `django` | `0a2bc6d88ffd7918ca9bbe039ec2f4ed7dd639c9` | 12 commit subjects under `django` |
| `rust` | `d1fc603d1788cc3c0eebdb94a45a61c4f33b1674` | 12 commit subjects under `compiler` |
| `vscode` | `4b509f76747c4142475422fa11ffd058f1a6afb3` | 12 evenly spaced paths under `src/vs` |

```bash
set -euo pipefail
trial=$(mktemp -d)
build_reader() {
  mkdir "$trial/$1"
  git archive "$2" -- package.json package-lock.json tsconfig.json src scripts benchmarks |
    tar -x -C "$trial/$1"
  cmp package-lock.json "$trial/$1/package-lock.json"
  ln -s "$PWD/node_modules" "$trial/$1/node_modules"
  npm --prefix "$trial/$1" run build
}
build_reader old b7bab052be5156c038901e05273bbb97a87ba008
build_reader new 488752c2d87c90eaf3e537e523a71056ad18f426
replay_reader() {
  node_modules/.bin/tsx "$trial/new/benchmarks/reader-replay.ts" \
    --before "$trial/$1" --after "$trial/$2" --project "$3" "${@:4}"
}
replay_reader old new typescript > "$trial/comparison-typescript.json"
replay_reader old old typescript > "$trial/control-typescript.json"
replay_reader new old typescript > "$trial/rebuild-typescript.json"
```

Each invocation builds a new temporary index with the first build. Four
fresh processes then search that index in the order A, B, B, A. The
`before` fields describe A and the `after` fields describe B, so read
them in reverse for the rebuild. Use the same-build control to judge
timing noise. Keep all runs, including slow ones.

Replace `typescript` in the three calls and their output names to run the
other projects. Use `--corpora /path/to/checkouts` after the project name
if the Git directories live outside `corpora/`.

The default uses deterministic embeddings, focused structural retrieval,
20 candidates and 4,096 estimated content tokens. It reports the first
query separately. For the default local search settings, pass
`--local-cache` explicitly with the existing parent directory of
`Xenova/bge-small-en-v1.5`. The replay disables remote fetches. It checks
all 1,334 vectors and warms each process with three calls before measuring
the same 20 subjects and 20 names. To repeat the control and rebuild
with BGE, keep the cache argument and change the pair of builds as above.

```bash
replay_reader old new typescript --local-cache "${MODEL_PATH:-${XDG_CACHE_HOME:-$HOME/.cache}/spacefolding/models}" \
  > "$trial/local.json"
```

Inspect `abba` for individual wall and CPU times in milliseconds, process
peak RSS in KiB and the change in JavaScript heap in bytes after garbage
collection. The response hashes cover the ordered serialized results.
Compare them within a run. Rebuilding can assign different chunk IDs.
[See the measured results](../../benchmarks/ENGINEERING-LOG.md#paired-reader-replay) for the
machine settings and limits of this comparison.

## Run Focused E2E Evaluation

```bash
npx tsx benchmarks/e2e-benchmark.ts \
  --strategy structural \
  --json > /tmp/spacefolding-e2e.json
```

This measures expected-file recall, precision, returned tokens, and whether focused retrieval returns more context than the indexed codebase.

### Replay the same E2E inputs

The command above searches the current TypeScript sources. For a comparison
across builds, use an identical snapshot and settings in both checkouts.

```bash
EMBEDDING_PROVIDER=deterministic SPACEFOLDING_DISABLE_AST_SUBPROCESS=1 \
  npx tsx benchmarks/e2e-benchmark.ts --strategy structural \
  --corpus-snapshot benchmarks/fixtures/self-corpus.json --json \
  > /tmp/spacefolding-e2e-frozen.json
```

This indexes all 51 entries in the ranking fixture. Live and frozen results
answer different questions. CI includes `e2e-frozen.json` with the live
reports as a diagnostic. The existing acceptance checks still use the live
E2E report. Neither run evaluates generated code.

Compare the dataset, snapshot and corpus hashes in `manifest.identity`.
Check the provider, runtime artifacts, embedding completeness and retrieval
settings too. Separate implementation hashes identify the code that ran.
The built-in task hash covers canonical task JSON. For `--dataset`, the
hash covers the exact file bytes. The runner checks for changes during
execution and rejects missing targets, duplicate paths, incomplete vectors
and unsupported providers. Choose `deterministic` or `local` explicitly.
An unknown runtime fingerprint limits reproducibility even when the task
and corpus hashes match.

## Check Acceptance

```bash
npx tsx benchmarks/check-acceptance.ts \
  --retrieval-json /tmp/spacefolding-eval.json \
  --e2e-json /tmp/spacefolding-e2e.json
```

The checker verifies structural ranking against BM25F / FTS / keyword baselines
and focused retrieval against recall, precision, and token thresholds.
The focused report sums rates with compensation. A recall or precision
within four times `Number.EPSILON` of a cutoff counts as equal to it,
including in the standalone checker. Meeting the 70% recall and 25%
precision floors is sufficient for those checks. Matching the current
hybrid on either rate fails the separate improvement check. Token
comparisons use the original counts.

The retrieval half of the full composite gate is informational unless you are
running the GPU/code-embedding regime named by the claim. For local deterministic
non-regression, use the frozen blocking subset:

```bash
BENCHMARK_RETRIEVAL_DEPTH=200 npx tsx benchmarks/evaluate.ts \
  --strategy all \
  --corpus-snapshot benchmarks/fixtures/self-corpus.json \
  --json > /tmp/spacefolding-eval-frozen.json

npx tsx benchmarks/check-acceptance.ts \
  --retrieval-json /tmp/spacefolding-eval-frozen.json \
  --blocking-subset
```

## Capture Machine-Readable Acceptance Output

```bash
npx tsx benchmarks/check-acceptance.ts \
  --retrieval-json /tmp/spacefolding-eval.json \
  --e2e-json /tmp/spacefolding-e2e.json \
  --json > /tmp/spacefolding-acceptance.json
```

## Run Held-Out Evaluation

Generate a dataset from another local repository:

```bash
npx tsx benchmarks/generate-heldout.ts \
  --corpus /path/to/other/repo \
  --output /tmp/spacefolding-heldout-repo.json \
  --limit 60
```

Evaluate it:

```bash
npm run build
npx tsx benchmarks/evaluate.ts \
  --dataset /tmp/spacefolding-heldout-repo.json \
  --corpus /path/to/other/repo \
  --strategy all \
  --workers 10 \
  --max-chunks 1000000 \
  --json > /tmp/spacefolding-heldout-eval.json
```

## Run A Claim Protocol

Claim manifests encode scope, operationalization, positive controls, realism
gates, paired confidence intervals, and verdicts. The validator checks this
protocol structure; it does not certify the underlying empirical evidence.

Validate the public claim registry and every referenced JSON manifest:

```bash
npm run claims:check
```

This checks `CLAIMS.md`, validates referenced JSON manifests with
`benchmarks/claim-protocol.ts`, verifies every checked-in
`benchmarks/claims/*.json` file is indexed, and requires prose-only claims to be
explicitly labelled with `md only` or `no JSON manifest`.

The following command validates the candidate reranker manifest.

```bash
npx tsx benchmarks/claim-protocol.ts \
  benchmarks/claims/reranker-reliability.json
```

For the historical Paper #2 compression-losslessness verdict and its unverified
evidence limitations, see the claim manifest
`benchmarks/claims/compression-losslessness.json`, the narrative companion
`benchmarks/COMPRESSION-CLAIM.md`, and the report path
`benchmarks/compression-claim-report.ts`. `claims:check` validates registry
structure, not missing historical artifacts or empirical correctness. Live status
is indexed in `CLAIMS.md` at the repo root.

A claim manifest must include:

- the claim and scope;
- prior-art slots to fill during candidate discovery;
- metrics and datasets;
- a positive control proving the harness can detect the effect;
- a real-data realism gate;
- a pre-registered kill criterion;
- generated artifacts under `/tmp`;
- a verdict of `pending`, `confirm`, `debunk`, `nuance`, or `inconclusive`.

Keep claim protocol work under `benchmarks/` unless a later product decision
explicitly promotes it. Do not add MCP tools, database migrations, or runtime
commands for research controls.

## Run The Compression-Losslessness Report

Prepare a frozen v2 decision specification using the
[provenance and decision contract](../reference/benchmark-provenance.md), then run:

```bash
npx tsx benchmarks/compression-claim-report.ts \
  --decision-spec /tmp/compression-decision-v2.json --json
```

The spec pins the task set, complete input/configuration/runtime identity,
non-inferiority margin, minimum sample size, confidence interval settings, and
observation-derived baseline controls. Exit 0 means acceptably non-inferior,
1 harmful, and 2 inconclusive/invalid. Boundary equality is inconclusive.

Old cell/aggregate arithmetic is diagnostic, not a new non-inferiority decision.
V1 artifacts require explicit historical replay:

```bash
npx tsx benchmarks/compression-claim-report.ts \
  --aggregate-spec benchmarks/compression-losslessness-aggregate.json \
  --historical-replay --json
```

This labels replay `historical-unverified` and requires the original raw reports
at the paths in the aggregate specification. Missing reports cannot be certified
by prose or the claim registry. See `benchmarks/COMPRESSION-CLAIM.md` for the
historical grid and evidence limitations.

## Read Current Snapshots

Benchmark snapshots are point-in-time records:

- [Commit-derived findings (current)](../../benchmarks/COMMIT-DERIVED-FINDINGS.md)
- [Acceptance gate](../../benchmarks/ACCEPTANCE.md)
- [Held-out usage](../../benchmarks/HELDOUT.md)
- [Model comparison](../../benchmarks/MODEL-COMPARISON.md)

## Related Docs

- [Retrieval pipeline](../concepts/retrieval-pipeline.md)
- [CLI reference](../reference/cli.md)
- [Task-success executable contract](../reference/task-success-contract.md)
- [Benchmark provenance and decisions](../reference/benchmark-provenance.md)
- [Validity-aware context reference](../reference/validity-aware-context.md)
- [Roadmap](../ROADMAP.md)
