---
title: Run Benchmarks
description: How to run Spacefolding quality gates, task qualification, context experiments, and claim protocols.
last_updated: 2026-07-11
review_schedule: quarterly
owner: maintainers
doc_type: howto
---

# Run Benchmarks

Use this guide when you need to validate build quality, retrieval quality,
focused context efficiency, or a realism-gated context-management claim.

## Run the Standard Quality Gate

```bash
npm run build
npm run lint
npm run lint:benchmarks
npm run claims:check
npm test
```

`lint` checks production TypeScript. `lint:benchmarks` separately checks the
benchmark-only research modules, which are intentionally outside the product
build configuration.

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
[task-success executable contract](../plans/task-success-verifier-design.md).
There is no automatic conversion command because wrong-patch construction,
judge selection, and contamination decisions require curator accountability.

No real curated task-success set is currently shipped by this repository.

### 3. Qualify every curated task

```bash
npm run --silent benchmark:qualify-task-success -- \
  --dataset /tmp/curated-task-success.json \
  --pretty > /tmp/task-success-qualification.json
```

The command emits one JSON report. Exit `0` is accepted, `1` rejected, `2`
input-invalid, `3` indeterminate, and `4` a safety violation. Invalid judge runs
remain in the report and are never scored as success. Scoped Node-test judges
require exact Node `22.17.0`; deterministic file assertions use the same
five-control qualification pipeline.

The local runner is for operator-trusted repositories, not hostile code.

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

`benchmarks/context-arms/index.ts` is currently an importable dry-run library,
not a CLI. Do not invent a command or imply that it invokes an agent. Verify its
current contract with:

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

The audit has `dryRun: true` and `empiricalClaimMade: false`; no agent/model run
or production context integration exists.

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

Write generated JSON under `/tmp` so benchmark artifacts do not get committed:

```bash
npx tsx benchmarks/evaluate.ts \
  --strategy all \
  --json > /tmp/spacefolding-eval.json
```

This measures top-k ranking quality with exhaustive selection so token-budget pruning does not affect ranking metrics.

Reranker reliability experiments use explicit benchmark-only structural arms.
Note: reranker-reliability is a dormant candidate (superseded by the compression claim, never run); keep these commands for plumbing/self-checks only.
They are accepted by `--strategy`, but are intentionally excluded from
`--strategy all`:

```bash
npx tsx benchmarks/evaluate.ts \
  --strategy structural-plain \
  --json > /tmp/spacefolding-reranker-plain.json

npx tsx benchmarks/evaluate.ts \
  --strategy structural-rerank-cross-encoder \
  --json > /tmp/spacefolding-reranker-cross-encoder.json

npx tsx benchmarks/reranker-claim-report.ts \
  --baseline /tmp/spacefolding-reranker-plain.json \
  --candidate /tmp/spacefolding-reranker-cross-encoder.json \
  --manifest benchmarks/claims/reranker-reliability.json \
  --require-confirm
```

Supported reranker arms are `structural-plain`,
`structural-rerank-deterministic`, `structural-rerank-cross-encoder`, and
`structural-rerank-oracle`.

For offline plumbing checks, set `BENCH_RERANKER_DETERMINISTIC_FALLBACK=1` on
the cross-encoder arm. The resulting report metadata sets
`fallbackDetected: true`, and `benchmarks/reranker-claim-report.ts` marks that
comparison invalid as cross-encoder evidence.

## Interpret Ranking Results

Use the ranking benchmark to answer whether retrieval is useful before an
agent spends tokens on code. Each task has one or more expected files. The
benchmark runs a strategy, ranks retrieved paths, and compares that ranked list
with the expected files.

| Metric | Read it as |
| --- | --- |
| `recallAt10` | How often the expected file appears in the first 10 retrieved paths. |
| `ndcgAt10` | Whether expected files appear near the top of the first 10 results. |
| `mrr` | How early the first expected file appears. `1.0` means rank 1. |
| `avgResults` | How broad the strategy's candidate set is before the top-k cutoffs. |

For code agents, high recall means the needed file is available. High NDCG,
MRR, and Hits@1 mean the needed file appears early enough to influence the
agent. The honest baseline is not a single keyword strawman: the composite gate
compares structural retrieval against the strongest lexical arm available in the
run (BM25F / FTS / keyword) on Recall@10, and separately requires a top-1
localization win over FTS when that claim is in scope.

When presenting results, convert recall into task counts. For example, a
`recallAt10` of `0.883` on a 60-task dataset means the strategy placed an
expected file in the first 10 results for about 53 tasks. This is usually easier
to understand than the decimal alone.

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

## Run Focused E2E Evaluation

```bash
npx tsx benchmarks/e2e-benchmark.ts \
  --strategy structural \
  --json > /tmp/spacefolding-e2e.json
```

This measures expected-file recall, precision, returned tokens, and whether focused retrieval returns more context than the indexed codebase.

## Check Acceptance

```bash
npx tsx benchmarks/check-acceptance.ts \
  --retrieval-json /tmp/spacefolding-eval.json \
  --e2e-json /tmp/spacefolding-e2e.json
```

The checker verifies structural ranking against BM25F / FTS / keyword baselines
and focused retrieval against recall, precision, and token thresholds.

The retrieval half of the full composite gate is informational unless you are
running the GPU/code-embedding regime named by the claim. For local deterministic
non-regression, use the frozen blocking subset:

```bash
npx tsx benchmarks/evaluate.ts \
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

The forward research program treats each field claim as a pre-registered
experiment: claim -> operationalization -> positive control -> realism gate ->
paired CI -> honest verdict. The manifest validator keeps that spine explicit.

Validate the public claim registry and every referenced JSON manifest:

```bash
npm run claims:check
```

This checks `CLAIMS.md`, validates referenced JSON manifests with
`benchmarks/claim-protocol.ts`, verifies every checked-in
`benchmarks/claims/*.json` file is indexed, and requires prose-only claims to be
explicitly labelled with `md only` or `no JSON manifest`.

Validate a claim manifest (example: reranker-reliability, a candidate that was superseded and never run):

```bash
npx tsx benchmarks/claim-protocol.ts \
  benchmarks/claims/reranker-reliability.json
```

For the completed Paper #2 (compression losslessness, verdict DEBUNK), see the claim manifest `benchmarks/claims/compression-losslessness.json`, the narrative companion `benchmarks/COMPRESSION-CLAIM.md`, and the report path `benchmarks/compression-claim-report.ts`. Live claim status/verdicts are indexed in `CLAIMS.md` at the repo root.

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

This is a non-inferiority (killed/survives) comparator — distinct from the reranker improvement comparator, which expects candidate > baseline.

```bash
npx tsx benchmarks/compression-claim-report.ts \
  --baseline /tmp/A-real.json --candidate /tmp/B-5x-real.json \
  --rate 0.2 --regime real --json
```

See `benchmarks/COMPRESSION-CLAIM.md` for the verdict and full grid.

## Read Current Snapshots

Benchmark snapshots are point-in-time records:

- [Commit-derived findings (current)](../../benchmarks/COMMIT-DERIVED-FINDINGS.md)
- [Acceptance gate](../../benchmarks/ACCEPTANCE.md)
- [Held-out usage](../../benchmarks/HELDOUT.md)
- [Model comparison](../../benchmarks/MODEL-COMPARISON.md)

## Related Docs

- [Retrieval pipeline](../concepts/retrieval-pipeline.md)
- [CLI reference](../reference/cli.md)
