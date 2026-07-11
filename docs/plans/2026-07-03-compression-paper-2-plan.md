# Paper #2 — Implementation Plan: "Context compression is lossless-enough for code"

> **Historical / executed.** The experiment completed with verdict **DEBUNK**.
> See `benchmarks/COMPRESSION-CLAIM.md` and `CLAIMS.md`; do not execute the
> owner-gated language below as a current plan.

> **Date:** 2026-07-03 · **Status at the time:** owner-gated plan, later executed and debunked · **Selected by:** [`2026-07-03-candidate-discovery.md`](2026-07-03-candidate-discovery.md) (rank 1/6, composite 100) · **Program:** [`2026-06-26-meta-evaluation-program.md`](2026-06-26-meta-evaluation-program.md)
>
> This plan assumes the owner accepts the candidate-discovery recommendation to **replace** the reranker-reliability candidate with this one. It does **not** execute the experiment — it operationalizes the top pick into reproducible steps with a pre-registered kill criterion + realism gate, matching the rigor the program demands.

## The claim (to be stress-tested)

> *Context compression (LLMLingua-style) is lossless-enough for code tasks.*

Asserted by LLMLingua (EMNLP 2023), LLMLingua-2 (ACL 2024), LongLLMLingua, and the practitioner/marketing layer ("retain performance, cut costs"). It has only ever been measured on **NL tasks** (GSM8K/BBH/summarization) or **line-completion** — never on commit-level code retrieval/localization with anti-leakage controls. That is the gap this paper closes.

## Pre-registration (frozen before any run)

**Primary metrics:** `Recall@10` and `tokensToFirstHit` (tokens-to-first-correct-file), paired-bootstrap 95% CIs.

**Arms (same hybrid retriever in both):**
- **A** — uncompressed retrieved chunks → packer (baseline).
- **B** — LLMLingua-compressed chunks at **2x / 5x / 10x** → packer.

**Regimes:** commit-derived **django / typescript / rust**; real commit-message queries; gold = the files each patch touched. Run both the real-data regime **and** the symbol-removed ablation, applied to **both** arms (does compression's fidelity survive once exact-identifier luck is stripped?). Offline deterministic embedding provider; no network in the retrieval path.

**Positive control (realism gate):** the uncompressed arm must reproduce a **known** retrieval effect on these tasks before any compressed run is valid (analogous to the reranker oracle arm). *See open question 1 for the candidate effect.*

**Kill criterion (pre-registered).** The "lossless-enough for code" claim is **KILLED** if any of:
1. at **≥5x** compression, `Recall@10(compressed)` drops **outside** the uncompressed arm's paired-bootstrap 95% CI on real (non-ablated) data;
2. on the **symbol-removed ablation**, the compressed arm loses **≥10 `Recall@10` points absolute** vs the uncompressed ablated arm (i.e. compression is not lossless-enough once identifier luck is removed);
3. outright falsified at low compression if `Recall@10(compressed) < Recall@10(uncompressed) − 0.05` at **2x** on real data.

A run in which the uncompressed positive control fails to reproduce its known effect is **INVALID**, not a debunk. Per the program's discipline: publish the honest negative; never over-claim a negative into a positive ("compression is harmless" → only "harmless *at this outcome level under this realism regime*").

## Harness already present (reuse — do not rebuild)

- `src/providers/llmlingua-compression.ts` — the LLMLingua `CompressionProvider` (now with a child `'error'` handler, so a missing Python runtime rejects cleanly).
- `src/providers/deterministic-compression.ts` — offline fallback compression provider.
- `benchmarks/compression-comparison.ts` — existing compression harness. **Today it compares compressors on throughput/token-ratio, not on commit-level localization** — Task 2 wires compression onto the retrieval+pack path.
- `benchmarks/claim-protocol.ts` + `benchmarks/claims/reranker-reliability.json` — the claim-manifest schema + validator to mirror for the new claim.
- The commit-derived benchmark + symbol-removed ablation + paired-bootstrap CIs in `benchmarks/evaluate.ts`.

## Tasks (each lands green: benchmark tsc 0, `npm test` green, `npm run build` green when symbols exported to `benchmarks/` change)

### Task 1 — Verify the citations (realism-gate discipline applies to our own claims)
Confirm title / authors / venue / year / URL for: LLMLingua (EMNLP 2023), LLMLingua-2 (ACL 2024), LongLLMLingua, the empirical compression study (arXiv:2505.00019), LLaVaCode/CoRoVA (arXiv:2510.19644), information-preservation (arXiv:2503.19114). Replace any that don't resolve or that were mis-paraphrased by the discovery workflow.
**Verify:** each URL resolves and the cited assertion matches the source.

### Task 2 — Wire compression onto the commit-derived retrieval+pack path
Add a packing/retrieval mode that runs LLMLingua compression on retrieved chunks at a configurable rate **before** packing, exposing `Recall@10` + `tokensToFirstHit` under the existing paired-CI metric set. Mirror how the reranker claim added `structural-rerank-*` strategies — extend `compression-comparison.ts` or add a sibling that flows through `evaluate.ts`'s task/CI machinery.
**Verify:** `npm run build` green; `npx tsc --noEmit -p benchmarks/tsconfig.json` 0; a dry run on a tiny corpus yields a paired report.

### Task 3 — Create the claim manifest
`benchmarks/claims/compression-losslessness.json`, mirroring `reranker-reliability.json`'s schema (`schemaVersion`, `id`, `title`, `status: "candidate"`, `claim`, `scope`, `priorArt`, `metrics: ["recallAt10","tokensToFirstHit"]`, `positiveControl`, `realismGate`, `killCriterion`, `claimCriteria`, `datasets`, `commands`, `artifacts`, `verdict: { outcome: "pending" }`). Embed the kill criterion above verbatim.
**Verify:** `npx tsx benchmarks/claim-protocol.ts benchmarks/claims/compression-losslessness.json` → `Claim manifest OK`.

### Task 4 — Positive control (realism gate)
Run arm A and the chosen positive-control contrast on the real commit tasks; confirm the known effect reproduces with the paired CI excluding zero.
**Verify:** the control report is `valid`. If it fails, **stop** and establish a gateable effect before proceeding — do not run arm B against an unvalidated baseline.

### Task 5 — Realism run + ablation
Run arm B (compressed 2x/5x/10x) vs arm A on django/typescript/rust, in **both** the real-data regime and the symbol-removed ablation. Capture paired-bootstrap CIs everywhere.
**Verify:** reports produced for all (regime × ablation × compression-rate) cells.

### Task 6 — Verdict + write-up
Generate the paired claim report from the manifest; record the machine verdict (`confirm` / `debunk` / `nuance` / `INVALID`). Write the short note: cite-and-contrast the closest prior art; state the regime, outcome level, and realism-gate result explicitly.
**Verify:** `verdict.outcome` set; the write-up scopes the result (no unqualified "compression is safe for code").

## What NOT to do
- Do **not** run the claim before the positive control reproduces (this is exactly how the harm-potential synthetic artifact happened).
- Do **not** measure only on synthetic / idealized inputs — a compression effect that holds only on clean hand-picked chunks is an adversarial bound, not a field result.
- Do **not** over-claim a negative into "compression is safe for code" — scope to the tested outcome level (retrieval localization) and realism regime.
- Do **not** conflate retrieval-localization losslessness with downstream edit-success (that needs the v2 task-success verifier — out of scope here).

## Open questions (resolve before Task 4)
1. **Positive control** — which known retrieval effect gates validity? Candidate: the symbol-removed structural Hits@1 collapse documented in `benchmarks/FROZEN-CLAIM.md` (django 0.875→0.524, typescript 0.604→0.320) — confirm it reproduces on the chosen tasks.
2. **Primary metric** — `Recall@10` (ranking quality) vs a pack-fidelity / `tokensToFirstHit` metric. The claim is about losslessness of context *fed to the packer*, so a pack-level metric may be more on-point than raw ranking.
3. **LLMLingua runtime** — the provider spawns Python and downloads `microsoft/llmlingua-2-xlm-roberta-large-meetingbank` (multi-hundred-MB); it is **not CI-portable**. Realism runs happen locally (GPU/Python present per project memory), not in CI. The claim-protocol commands should reflect local-only execution.
4. **Decisiveness** — if a NUANCE result lands, is that publishable for the chosen venue/positioning? If a clean confirm-or-debunk is required, compression is the candidate most likely to deliver one.
