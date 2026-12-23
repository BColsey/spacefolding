---
title: Benchmark Provenance and Compression Decisions
description: Input identities, cache eligibility, and the versioned non-inferiority decision contract.
last_updated: 2026-10-28
owner: maintainers
doc_type: reference
---

# Benchmark Provenance and Compression Decisions

A report can describe reproducible inputs without establishing an empirical
claim. Manifest validation, statistical eligibility, artifact custody, and
preregistration are separate checks.

## Contents

- [Manifest v2](#manifest-v2)
- [Cache eligibility](#cache-eligibility)
- [Runtime observations](#runtime-observations)
- [Reranker comparisons](#reranker-comparisons)
- [Compression decision specification](#compression-decision-specification)
- [Decision and exit codes](#decision-and-exit-codes)
- [Historical replay](#historical-replay)

## Manifest v2

`benchmarks/evaluate.ts` records a `manifest` with `schemaVersion: 2`,
`provenanceStatus: "verified-inputs"`, and a versioned `identity`:

- SHA-256 of the exact dataset bytes and optional snapshot bytes.
- Corpus hash, file count, and byte count from sorted path/content entries.
- Benchmark/production source, compiled runtime, and lockfile hashes.
- Resolved embedding, structural-query, tokenizer, chunking, and retention
  settings, including Python executables, seeds, and device overrides.
- Effective retrieval depth, strategies, reranker configuration, and grep limits.
- External model/runtime artifact fingerprints under
  `identity.indexing.runtimeArtifacts`.

Compression configuration and its separate external artifact fingerprints live
under `manifest.corpus.compression`. Embedding coverage records eligible chunks,
stored/missing/incompatible vectors, dimensions, and completeness.

Filesystem corpus files are streamed for hashing and frozen into a private
SQLite artifact. Later input/configuration/implementation changes abort the run;
verified model/runtime bytes are checked again before results are published.
JSON snapshots still use the existing resident-memory JSON loader. Hashing them
binds their exact bytes; it does **not** make snapshot loading memory-bounded.

`verified-inputs` is not a claim that an external runtime is known or a strategy
ran successfully. Inspect the artifact statuses, coverage, and observations.
Hashes establish consistency, not authorship, custody, or preregistration.

## Cache eligibility

Set `SF_BENCH_CACHE_DIR` to opt in. Cache keys cover frozen corpus/dataset content,
implementation/runtime/lockfile bytes, resolved indexing settings, compression
configuration, and external model/runtime fingerprints. Publication uses a
per-key lock and atomic replacement. An unchanged path or model name is not an
identity.

External fingerprints read actual local model files, installed ONNX/runtime
files, and Python executable, standard-library, and distribution files. Python dependencies are inspected
without importing large model packages. Hugging Face Python models must resolve
to a local checkpoint snapshot; unresolved remote checkpoints remain unknown.
Device settings include `CUDA_VISIBLE_DEVICES` and
`LLMLINGUA_CUDA_VISIBLE_DEVICES`, even when embedding inference uses another
provider. Unregistered `PYTHONPATH` modules, editable Python packages, or missing
package file inventories remain unknown rather than being certified by a version string.

An artifact has `status: verified | unknown | not-applicable` and a SHA-256 or
`null`. Unknown artifacts disable cache reads/writes and prevent new statistical
eligibility. A cold model can warm during a diagnostic run, but its initially
unknown identity stays unknown. Prewarm/pin real models and rerun before producing
eligible evidence. Changes to already verified bytes abort the run.

These fingerprints are not a hermetic OS/container attestation. Artifact paths
and resolved configuration can be machine-specific. Retain the environment and
path mapping with any evidence intended for independent replay.

## Runtime observations

Every vector-requesting result records `details.vectorExecution`: requested
mode, embedding attempts/successes/failures, observed dimensions, and whether
vector results actually participated. A complete stored-vector index alone does
not prove that query embedding or vector retrieval worked.

Strategy summaries record observed metadata, including cross-encoder fallback.
For the new decision gate, observed metadata must match the pinned strategy;
requested learned reranking must not silently fall back. Vector-requesting
strategies require successful compatible query embeddings and vector
participation for each task. Missing observations fail closed.

## Reranker comparisons

The [paired reporter](../../benchmarks/reranker-claim-report.ts)
compares one `structural-plain` run with one post-retrieval reranker.
It checks v2 identities, query treatment, task and label agreement, strategy
configuration, compatible runtime artifacts and actual vector participation
for learned embeddings. The deterministic structural baseline skips query
embedding. The learned reranker must cover every candidate without fallback.

Each explicit arm records `details.rerankTrace`. The ordered input includes
the file path, estimated token count and SHA-256 of each chunk's text.
The output lists positions in that input. Both arms must start with
identical lists, and only the prefix can move. Replay recomputes file ranks
after collapsing repeated paths. Token cost includes every chunk through
the first hit, including repeat visits to a file.

`evidence.oracleHitsAt1` is the fraction of tasks with any relevant chunk in
the window. For example, a task with two relevant files and just one returned
can score 1 on the oracle and 0.5 on recall. The window counts chunks and
recall counts distinct files.

The verdict covers a single comparison. A successful oracle checks sensitivity.
A successful cross-encoder comparison still requires the other preregistered
regimes and independent artifact custody before promotion. A report pair
without manifests can reproduce summary arithmetic with `evidence: null`.
It cannot pass `--require-confirm`. Mixed versions, missing traces on v2
inputs, corrupted metrics and failed model execution stop the comparison.

## Compression decision specification

`CompressionDecisionSpec` in
[`benchmarks/compression-claim-report.ts`](../../benchmarks/compression-claim-report.ts)
is the executable v2 contract. All fields are required:

- `schemaVersion: 2`, `kind: "compression-non-inferiority"`.
- `baselinePath`, `candidatePath`, `rate`, `regime`, `embeddingRegime`.
- `expectedIdentity`: the complete, pinned `BenchmarkRunIdentity`, including
  corpus/task/configuration/implementation identities and runtime fingerprints.
- `taskIds`: explicit, unique paired task IDs; `minimumPairedTasks` cannot exceed
  their count.
- `nonInferiorityMargin`: an explicit positive absolute Recall@10 loss margin.
- `ci`: `method: "paired-percentile-bootstrap"`, explicit `confidenceLevel` and
  `resamples`, and `seedRule: "paired-diff-values-6dp-v1"`.
- `positiveControls`: explicit baseline reference/degraded strategy pairs, each
  with a unique `id` and positive `minimumDrop` in absolute Recall@10 units.

Specify the protocol independently of treatment outcomes. A protocol hash is
not proof that this happened. The gate requires real filesystem input, local or
GPU semantic embeddings, known runtime/model bytes, complete compatible vectors,
matching strategy observations, explicit paired tasks, and an LLMLingua candidate
at the declared rate. Deterministic/snapshot plumbing cannot satisfy this gate.

Controls use **baseline** paired `(reference - degraded)` observations. Each
control's lower confidence bound must exceed its declared minimum drop. Genuine
compression harm does not invalidate a control merely because the treatment also
loses the reference advantage.

This protocol makes one declared contrast. It does not provide a grid-wide
multiplicity correction or authorize choosing a favorable margin after inspection.

## Decision and exit codes

For paired `(candidate - baseline)` Recall@10:

| Decision | Condition | Exit |
| --- | --- | --- |
| `acceptably-non-inferior` | `CI.low > -margin` | 0 |
| `harmful` | `CI.high < -margin` | 1 |
| `inconclusive` | Interval overlaps/touches the boundary | 2 |
| `invalid` | Identity, realism, observations, controls, or sample checks fail | 2 |

Equality is inconclusive, not a pass. Outputs retain `empiricalClaimMade: false`,
`artifactCustody: "unverified"`, and
`protocolPreregistration: "caller-supplied-unverified"`. Promoting an empirical
claim requires separately retained, independently replayable evidence.

## Historical replay

V1 reports have no complete input identity. They are rejected by default.
`--historical-replay` permits legacy cell/aggregate arithmetic and labels it
`historical-unverified`; it cannot make v1 data eligible for the new decision gate.
The historical kill rule's `survives` means only “this kill condition did not fire,”
not demonstrated non-inferiority.

For executable commands, see [running benchmarks](../howto/run-benchmarks.md).
The [roadmap](../ROADMAP.md) is the sole project implementation plan.
