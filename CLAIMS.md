# Spacefolding — Claims Index

> A live index of falsifiable context-management claims under the meta-evaluation program.
> Each claim is pre-registered with a kill criterion and realism gate **before** any
> compressed/modified run is valid. Taxonomy from `benchmarks/claim-protocol.ts`:
> **status** ∈ `candidate | pre_registered | running | done`; **verdict** ∈ `confirm | debunk | nuance | inconclusive | pending`.
>
> Validate registry integrity with `npm run claims:check`. JSON manifests must
> exist and pass `benchmarks/claim-protocol.ts`; prose-only claims must be
> explicitly labelled with `md only` or `no JSON manifest`. A green registry check validates
> references and manifest shape only; it does **not** certify retained evidence,
> reproduce commands, or verify narrative numbers.

## Completed / frozen

| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Retrieval localization (Paper #1) | `benchmarks/FROZEN-CLAIM.md` *(md only — no JSON manifest)* | done / frozen | **confirm** (django+typescript); **fail** (rust, scoped out) | Structural (hybrid) Hits@1 localization beats FTS5 on django+typescript in the reported GPU regime; it does not beat every lexical baseline. A "competitive + wins a specific edge" claim, **not** "beats every baseline". |
| Compression losslessness (Paper #2) | `benchmarks/claims/compression-losslessness.json` (`2026-07-compression-losslessness`) + narrative companion `benchmarks/COMPRESSION-CLAIM.md` | done | **debunk** (historical, unverified) | Reported 4 of 15 cells KILL — typescript@10x, rust@2x/5x/10x. Raw inputs are missing and the ablation control was mislabeled; new empirical promotion is held. |

## Candidate (pre-run)

| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Reranker reliability | `benchmarks/claims/reranker-reliability.json` (`2026-06-reranker-reliability`) | candidate | **pending** | The [local checks](docs/howto/run-benchmarks.md#check-a-reranker-comparison) cover post-retrieval ordering on one fixture. The multi-repository experiment remains unregistered and unrun. In a separate production comparison on 2026-12-04, the in-pipeline keyword-overlap `deterministic` reranker was **measured as harmful** in the `local` bge-small regime (frozen self-corpus, n=19: `structural` Hits@1 0.053 with it vs 0.316 without; `text` recall@10 0.632 vs 0.851 on deterministic embeddings) and is now opt-in via `RERANKER_PROVIDER`; the published GPU tables were produced with it in-pipe and a GPU re-run without it is pending. |

## Historical pilot evidence (not a separate claim)

- **LLMLingua v1 cross-compressor replication** — pre-registered as **arm-C** inside
  `compression-losslessness.json` (LLMLingua v1 perplexity on the v2-KILL cells, to test
  whether the losslessness failure is a property of the v2 token-classifier or of code
  retrieval). **Blocker resolved (2026-07-08, commit `e7b0f2f`):** a KV-cache shim
  (`_LegacyKVProxy` in `scripts/llmlingua-compressor.py`) makes the v1 perplexity path run on
  `transformers` 4.57; v1 model pinned to **`gpt2`** (GPT2-small, the documented v1-family
  option — Qwen2.5-1.5B OOMs on large files within ~10 GB VRAM). **Subset pilot (`--max-files`,
  NOT the full-corpus claim):** rust@5x-v1 **KILLED** (ΔR@10 = −0.300, CI [−0.389, −0.215]) on a
  v2-KILL cell; django@5x-v1 **also KILLED** (ΔR@10 = −0.299) where **v2 survived**.
  The historical account interpreted this as evidence of cross-family failure and
  worse v1 performance. Those interpretations remain preliminary: this is a
  reported subset pilot, not a retained full-corpus replication. The historical
  account described coverage as 2 of 4 KILL cells and estimated the **full 15-cell
  grid** at **~40 s/file × up to 39 k files ≈ multi-day**. This index preserves that
  account; it does not independently verify its artifacts or establish a broader
  claim. Further work and evidence requirements live only in the
  [roadmap](docs/ROADMAP.md).

## Notes

- The task-success verifier and validity-aware reranker are benchmark
  infrastructure/experimental mechanisms, not empirical performance claims.
  They intentionally have no claim manifest until a real qualified dataset,
  pre-registered holdout gate, retained evidence, and machine-derived verdict
  exist.
- `benchmarks/COMPRESSION-CLAIM.md` is the **narrative companion** to `compression-losslessness.json` (the *same* claim), not a fourth claim.
- `benchmarks/FROZEN-CLAIM.md` has **no JSON manifest** — it predates the claim-protocol machinery.
- `benchmarks/manifest.ts` is a *runtime* benchmark manifest, **not** a claims index.
