# Spacefolding — Claims Index

> A live index of falsifiable context-management claims under the meta-evaluation program.
> Each claim is pre-registered with a kill criterion and realism gate **before** any
> compressed/modified run is valid. Taxonomy from `benchmarks/claim-protocol.ts`:
> **status** ∈ `candidate | pre_registered | running | done`; **verdict** ∈ `confirm | debunk | nuance | inconclusive | pending`.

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
  retrieval). **Feasibility-blocked (2026-07-08):** the v1 perplexity path in LLMLingua 0.2.2
  is incompatible with the installed `transformers` 4.57 — it uses a legacy list-format KV
  cache where transformers expects `DynamicCache` (`get_seq_length`), and errors on
  real-length code inputs. A fix risks the banked v2 / Paper-#2 reproducibility and the
  embedder stack. Decision pending: isolated old-transformers venv, or drop the follow-up.
  See [`docs/plans/2026-07-06-whats-next.md`](docs/plans/2026-07-06-whats-next.md).

## Notes

- `benchmarks/COMPRESSION-CLAIM.md` is the **narrative companion** to `compression-losslessness.json` (the *same* claim), not a fourth claim.
- `benchmarks/FROZEN-CLAIM.md` has **no JSON manifest** — it predates the claim-protocol machinery.
- `benchmarks/manifest.ts` is a *runtime* benchmark manifest, **not** a claims index.
