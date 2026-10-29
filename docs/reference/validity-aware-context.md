---
title: Validity-Aware Context
description: Experimental evidence anchors, locked-pool reranking, longitudinal controls, context payloads, and promotion reports.
last_updated: 2026-09-09
owner: maintainers
doc_type: reference
---

# Validity-Aware Context

The validity-aware experiment reranks an already-retrieved candidate pool using
the repository conditions under which evidence was observed. Its modules live
under [`benchmarks/validity-aware/`](../../benchmarks/validity-aware/), separately
from production chunk metadata and retrieval defaults. This is experimental
benchmark code, not a production temporal-memory feature.

The longitudinal reports, context-arm audits, and promotion reports all declare
`empiricalClaimMade: false`. No real longitudinal dataset or paired agent/model
outcome is supplied. Passing the encoded controls does not establish improved
retrieval or task success.

## Contents

- [Evidence and recall schemas](#evidence-and-recall-schemas)
- [Reranking contract](#reranking-contract)
- [Longitudinal evaluation](#longitudinal-evaluation)
- [Context-arm boundary](#context-arm-boundary)
- [Promotion eligibility](#promotion-eligibility)
- [Evidence and runtime boundaries](#evidence-and-runtime-boundaries)

## Evidence And Recall Schemas

[`types.ts`](../../benchmarks/validity-aware/types.ts) defines version `1`
evidence and recall schemas:

| Type | Contents |
| --- | --- |
| `EvidenceAnchorV1` | Anchor/chunk/corpus identities, revision, branch, path, exact chunk-text SHA-256, observation time, and explicit invalidation conditions. |
| Optional anchor evidence | Source-file hash, symbol/span and hash, task/session identity, test-command hash and pass/fail outcome, and error hash. |
| `EvidenceAnchorSidecarV1` | `anchorsByChunkId`, with each key matching its nested anchor's `chunkId`. |
| `RecallEnvironmentV1` | Explicit corpus/revision/branch, `asOfMs`, source-file and symbol hashes, plus optional active path, task/session, test-command, and error state. |
| `RecallContextV1` | Validated environment plus query, temporal condition, requested branch/test outcome, active paths/symbols, cues, and unknown reasons. |

[`anchor-schema.ts`](../../benchmarks/validity-aware/anchor-schema.ts) validates
anchor identity against the exact corpus, chunk text, path, and locked
candidate. Chunk-text, source-file, and span hashes are distinct because a
chunk or span can differ from its containing file.

[`conditions.ts`](../../benchmarks/validity-aware/conditions.ts) derives current,
before, after, recent, path, symbol, branch, test, error, upgrade, and regression
cues deterministically. It reads explicit input state, not the wall clock or
inherited process environment. Evaluator labels do not enter condition
derivation or reranking.

Input bounds cover anchor/candidate counts, individual and aggregate text
bytes, query bytes, state paths, symbols, and diagnostic reasons. The
authoritative limits are `VALIDITY_AWARE_INPUT_LIMITS` in
[`types.ts`](../../benchmarks/validity-aware/types.ts).

## Reranking Contract

[`rerank.ts`](../../benchmarks/validity-aware/rerank.ts) classifies each anchored
candidate as `compatible`, `unknown`, `incompatible`, or `invalidated`. Explicit
invalidation takes precedence over matching signals. Valid anchors observed
after the replay boundary `asOfMs` contribute no evidence to historical
ranking, matching the absent-evidence behavior.

With `enabled: true`, a bounded weight adjusts reciprocal-rank scores only
within `candidateWindow` (1–200 candidates, weight 0–0.25). Diagnostics expose validity signals, matches,
conflicts, invalidations, base rank, final rank, and rank score.

The implementation preserves these invariants:

- Candidate membership is fixed; scoring cannot add candidates or move the
  tail into the reranked window.
- Candidate and base `RetrievalResult` identities are preserved and base
  results are not mutated.
- Exact ties retain base rank, with no locale-dependent comparison.
- `enabled: false` validates the base pool, then returns its order without
  consulting experimental anchors or recall state.
- The sidecar adds no production storage, database migration, or runtime
  configuration requirement.

## Longitudinal Evaluation

[`longitudinal-evaluator.ts`](../../benchmarks/validity-aware/longitudinal-evaluator.ts)
accepts versioned cases with fixed candidates, evidence, explicit environment,
evaluator-only labels, and stale/current positive controls. Its protocol is
`validity-aware-longitudinal-v1`.

| Arm | Encoded check |
| --- | --- |
| `base` | Unchanged retrieval order. |
| `validity-aware` | Enabled candidate reranker with anchored observations. |
| `absent-anchors` | Absent evidence preserves base ranking and diagnostics. |
| `shuffled-observations` | Reordering anchor observations and rebinding by identity preserves the validity-aware result. |
| `future-anchor-replay` | Evidence observed after `asOfMs` behaves like absence. |
| `repeated-execution` | Identical inputs reproduce ranking, diagnostics, and canonical digests. |

The shuffled-observation arm checks order independence; it does not assign
another candidate's evidence to a chunk. Additional controls verify all arms
are present, pool/window membership is locked, labels affect metrics only, and
the declared stale/current positive-control direction holds.

Reports bind input and output content with canonical hashes.
`validateLongitudinalValidityReportSelfConsistency` checks an isolated report;
`validateLongitudinalValidityReportForInput` replays the deterministic evaluator
against the exact input. Retained evidence needs the input-bound validator and
the source input, not only an internally consistent report.

The CLI refuses outputs inside `benchmarks/claims/` and refuses overwrite
without `--force`. Its exits are `0` for controls passed, `1` for a failed
control, `2` for invalid input, `3` for invalid output path, and `4` for a write
failure. See [Run Benchmarks](../howto/run-benchmarks.md#run-longitudinal-validity-plumbing)
for invocation.

## Context-Arm Boundary

[`benchmarks/context-arms/index.ts`](../../benchmarks/context-arms/index.ts)
exports `runContextArmExperiment`. It is an importable dry-run library with no
CLI and no agent/model invocation. Normal arms are no-context, lexical allowed
corpus, structural locked pool, validity-aware locked pool, same-budget shuffled
control, and same-budget wrong control. Hidden oracle and leakage controls are
evaluator-only. The v1 input requires `selfSearchPolicy: 'none'`; the library
does not give an agent additional search access.

Budgets bound item count and exact UTF-8 bytes of the complete serialized agent
payload. Current maximums are 200 items and 1 MiB per payload. The result has two
separate boundaries:

| Output | Permitted contents and handling |
| --- | --- |
| `agentPayloads` | Index-aligned public task projections and selected path/text context, without arm labels. |
| `evaluatorAudit` | Arm labels, hidden-scope exclusions, identities, hashes, diagnostics, and controls. Never send this object to an agent or model. |

Public tasks follow the
[task-success contract](task-success-contract.md#dataset-schema). The audit
declares `dryRun: true` and `empiricalClaimMade: false`.

Corpus-entry `blobSha256` values check text consistency; they do not prove that
the named Git path contains those bytes at the declared revision. A trusted
evaluator must construct entries from immutable Git blobs and retain that
path/revision provenance externally.

## Promotion Eligibility

[`benchmarks/promotion-gate/`](../../benchmarks/promotion-gate/) validates
preregistration, disjoint calibration/holdout identities, paired outcome
artifacts, protocol controls, and bounded confidence-interval parameters. It
returns `eligible`, `hold`, or `invalid` for the supplied input.

Eligibility requires either higher task success at bounded context cost, or
lower context cost under a task-success non-inferiority margin. The gate also
rejects patch-locality regressions. An `eligible` report records satisfaction
of the encoded protocol; it does not promote runtime behavior or assert quality,
novelty, or outperformance.

Every report declares `empiricalClaimMade: false`. The CLI blocks claim-registry
output paths and requires `--force` for overwrite. Its exits are `0` for
eligible, `1` for hold, `2` for invalid input, `3` for invalid output path, and
`4` for write failure. See
[Run Benchmarks](../howto/run-benchmarks.md#evaluate-promotion-protocol-eligibility).

## Evidence And Runtime Boundaries

Unkeyed hashes detect content inconsistency; they are not signatures, source
authentication, artifact-custody records, or trusted-time attestations.
Synthetic fixtures validate these contracts, not real-data performance.
Retrieval diagnostics alone do not establish better executable task outcomes.

The experimental modules can be checked from a source checkout with:

```bash
npx vitest run tests/validity-aware-anchor.test.ts tests/validity-aware-conditions.test.ts tests/validity-aware-rerank.test.ts tests/validity-aware-longitudinal.test.ts tests/context-arms.test.ts tests/promotion-gate.test.ts
```

The production retrieval and storage paths do not integrate these temporal
anchors. Future work and promotion requirements are maintained only in the
[roadmap](../ROADMAP.md).
