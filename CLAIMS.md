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
| Retrieval localization (Paper #1) | `benchmarks/FROZEN-CLAIM.md` *(md only — no JSON manifest)* | done / frozen | **confirm** (django+typescript); **fail** (rust, scoped out) | Structural (hybrid) Hits@1 localization beats lexical on django+typescript. A "competitive + wins a specific edge" claim, **not** "beats every baseline". |
| Compression losslessness (Paper #2) | `benchmarks/claims/compression-losslessness.json` (`2026-07-compression-losslessness`) + narrative companion `benchmarks/COMPRESSION-CLAIM.md` | candidate / done | **debunk** (nuanced) | Pre-retrieval LLMLingua-2 corpus compression is **not** lossless-enough for commit-level code retrieval: 4 of 15 (regime×rate) cells KILL — typescript@10x, rust@2x/5x/10x. |

## Candidate (pre-run)

| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Reranker reliability | `benchmarks/claims/reranker-reliability.json` (`2026-06-reranker-reliability`) | candidate | **pending** | Originally selected as Paper #2; superseded by the compression claim; never run. |

## Pending follow-ups (pre-registered, not yet separate claims)

- **LLMLingua v1 cross-compressor replication** — pre-registered as **arm-C** inside
  `compression-losslessness.json` (LLMLingua v1 perplexity on the v2-KILL cells, to test
  whether the losslessness failure is a property of the v2 token-classifier or of code
  retrieval). **Blocker resolved (2026-07-08, commit `e7b0f2f`):** a KV-cache shim
  (`_LegacyKVProxy` in `scripts/llmlingua-compressor.py`) makes the v1 perplexity path run on
  `transformers` 4.57; v1 model pinned to **`gpt2`** (GPT2-small, the documented v1-family
  option — Qwen2.5-1.5B OOMs on large files within ~10 GB VRAM). **Subset pilot (`--max-files`,
  NOT the full-corpus claim):** rust@5x-v1 **KILLED** (ΔR@10 = −0.300, CI [−0.389, −0.215]) on a
  v2-KILL cell → **the v2 debunk generalizes across LLMLingua families** (the "strong" branch);
  django@5x-v1 **also KILLED** (ΔR@10 = −0.299) where **v2 survived** → **v1 is strictly worse
  than v2** for code retrieval. Net: the preliminary signal *strengthens* the debunk, the
  opposite of the "family-conditional nuance" worry. The decisive **full 15-cell grid is
  ingestion-bound (~40 s/file × up to 39 k files ≈ multi-day)** and remains a separate
  decision; 2 of 4 KILL cells piloted. See
  [`docs/plans/2026-07-06-whats-next.md`](docs/plans/2026-07-06-whats-next.md).

## Notes

- The task-success verifier and validity-aware reranker are benchmark
  infrastructure/experimental mechanisms, not empirical performance claims.
  They intentionally have no claim manifest until a real qualified dataset,
  pre-registered holdout gate, retained evidence, and machine-derived verdict
  exist.
- `benchmarks/COMPRESSION-CLAIM.md` is the **narrative companion** to `compression-losslessness.json` (the *same* claim), not a fourth claim.
- `benchmarks/FROZEN-CLAIM.md` has **no JSON manifest** — it predates the claim-protocol machinery.
- `benchmarks/manifest.ts` is a *runtime* benchmark manifest, **not** a claims index.
