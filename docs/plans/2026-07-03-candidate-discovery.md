# Candidate-Discovery — Paper #2 claim selection

> **Historical decision record.** Compression was selected and subsequently
> debunked. Current claim state is in `CLAIMS.md`; current work is in
> [`current-roadmap.md`](current-roadmap.md).

> **Date:** 2026-07-03 · **Status at the time:** decision input, now superseded · **Companion to:** [`2026-06-26-meta-evaluation-program.md`](2026-06-26-meta-evaluation-program.md) · **Method:** web-research workflow — 6 candidate claims × {field assertions, closest prior art, scored 1–5 on stress-testability × impact-if-debunked × realism-gate-feasibility}, then ranked and a keep/replace recommendation synthesized.
>
> ⚠ Citations below are workflow-sourced and must be verified (title/authors/venue/year) before any write-up — the realism-gate discipline this program demands applies to our own claims too.

## TL;DR

- **Recommendation: REPLACE** the currently-selected Paper #2 candidate (cross-encoder reranker reliability) with **"context compression (LLMLingua-style) is lossless-enough for code tasks."**
- The reranker claim ranks **last (6/6)** and is the only candidate whose two strongest academic assertions — **SweRank** (arXiv:2505.07849) and **CoRNStack/CodeRankLLM** (arXiv:2412.01007) — *already rigorously stress-test and largely confirm it*. A debunk there is a narrow nuance/rebuttal, not a clean high-impact result.
- Compression ties the top composite (100 = 5·4·5), has **no prior art that rigorously stress-tests it on code**, and is **near-turnkey** on this harness (`benchmarks/compression-comparison.ts`, a registered LLMLingua provider, deterministic-offline mode, paired-bootstrap CIs, and the symbol-removed ablation are all already present).

## Ranked shortlist

| Rank | Claim | Composite (S·I·R) | Verdict |
|------|-------|-------------------|---------|
| 1 | **Context compression is lossless-enough for code** | 100 (5·4·5) | No rigorous code-task prior art; near-turnkey; highest novelty + impact, lowest infra cost. |
| 2 | Hybrid RAG beats plain FTS/BM25 for code | 100 (5·4·5) | Harness's founding case; but the expected result is a **NUANCE** (own frozen "no universal winner"), not a clean debunk. |
| 3 | Long context obviates retrieval ("RAG is dead") | 48 (4·3·4) | Loudly believed but heavily diluted (Nakano LCLM, Jeong EMNLP, LaRA); needs a controlled-capability LLM call → not CI-portable. |
| 4 | AST/structural chunking beats naive | 40 (4·2·5) | cAST (EMNLP 2025) already confirms the positive direction; only the symbol-removed debunk wedge is open. |
| 5 | More context monotonically helps (no rot crossover on code) | 40 (4·2·5) | CodeRAG-Bench already debunks the spirit on function-level tasks; harness measures localization crossover, not pass@1. |
| 6 | **Cross-encoder rerankers reliably improve code localization** *(current pick)* | 32 (4·2·4) | SweRank + CoRNStack already test & confirm it. **Replace.** |

S = stress-testability on this harness · I = impact-if-debunked · R = realism-gate feasibility · composite = S·I·R (a single 1 sinks a claim).

## Top pick — "context compression is lossless-enough for code"

**Operationalization.** On the commit-derived benchmark (django/typescript/rust; query = a real commit message, gold = the files each patch touched), run two arms with the **same** hybrid retriever: (A) raw retrieved chunks fed to the packer, (B) LLMLingua-compressed chunks at 2x/5x/10x. Primary metrics: **Recall@10** and **tokens-to-first-correct-file**, paired-bootstrap 95% CIs. Apply the **symbol-removed ablation to both arms** — does compression's apparent fidelity survive once exact-identifier luck is stripped? Regime: real repos, offline deterministic provider, no network. Positive control: the uncompressed arm must reproduce a known retrieval effect before the run is valid.

**Kill criterion (pre-registered).** KILLED if any of: (a) at ≥5x compression, `Recall@10(compressed)` drops **outside** the uncompressed arm's paired-bootstrap 95% CI on real (non-ablated) data; (b) on the symbol-removed ablation, the compressed arm loses **≥10 Recall@10 points absolute** vs the uncompressed ablated arm; or (c) outright falsified if `Recall@10(compressed) < Recall@10(uncompressed) − 0.05` at 2x on real data. A run where the uncompressed positive control fails to reproduce its known effect is **INVALID**, not a debunk.

**Closest prior art (none rigorously test this on code).**
- Zhang et al., *An Empirical Study on Prompt Compression for LLMs* (arXiv:2505.00019, 2025) — 6 methods × 3 LLMs × 13 **NL** datasets; finds degradation bites in retrieval/long-context settings, but no commit-derived code, no symbol-removed ablation, no paired CIs.
- LLaVaCode/CoRoVA (arXiv:2510.19644, 2025) — the only code-specific compression-for-RAG work; claims "no quality loss" but measures **line-completion**, not commit-level file retrieval; no anti-leakage/CIs.
- LLMLingua (EMNLP 2023) + LLMLingua-2 (Findings of ACL 2024) + LongLLMLingua (ACL 2024) — the source-of-the-claim papers; "lossless-enough" measured on NL tasks (and, for LLMLingua-2, code COMPLETION), **never on commit-level code-retrieval / localization**. The honest gap is task-type (completion vs retrieval), not absence of any code evidence.

**Primary citations — VERIFIED 2026-07-03** (12-agent adversarial pass; plan Task 1). URLs resolve; venues/years/authors confirmed; scope corrected.
- LLMLingua — Jiang et al., **EMNLP 2023** (main, pp. 13358–13376). https://aclanthology.org/2023.emnlp-main.825/ — NL only (GSM8K/BBH/ShareGPT/Arxiv-summarization); no code eval. ✓
- LLMLingua-2 — Pan et al., **Findings of ACL 2024** (pp. 963–981). https://aclanthology.org/2024.findings-acl.57/ (arXiv:2403.12968) — token-classification compression; evaluated on NL **and code COMPLETION** (LongBench Code = LCC + RepoBench-P repo-level, Table 2), but NOT commit-level retrieval/localization. *(Scope correction: the prior "NL-only / never code" framing was too strong — the real gap is task-type, completion vs retrieval.)*
- LongLLMLingua — Jiang et al., **ACL 2024** (Long Papers, pp. 1658–1677). https://aclanthology.org/2024.acl-long.91/ (arXiv:2310.06839) — peer-reviewed paper (not just the LlamaIndex blog); NL QA only.
- Empirical compression study — Zhang et al., arXiv:2505.00019 (2025), "An Empirical Study on Prompt Compression for **Large** Language Models"; accepted, Building Trust Workshop @ ICLR 2025. https://arxiv.org/abs/2505.00019 — 6 methods × 3 (M)LLMs × 13 NL datasets; no commit code, no symbol ablation, no paired CIs. ✓
- LLaVaCode / CoRoVA — Cherniuk et al., **SIGIR 2026** (arXiv:2510.19644; v1 "LLavaCode", v2 "CoRoVA"). https://arxiv.org/abs/2510.19644 — code-specific compression for retrieval-augmented COMPLETION; single-LINE completion metric (EM/ES/CodeBLEU); has repo-level 90/5/5 anti-leakage split but NO eval-benchmark contamination check and NO paired CIs. *(Correction: prior "no anti-leakage" was wrong — it lacks contamination-check + CIs, not splitting.)*
- Information preservation — Łajewska et al., **Findings of EMNLP 2025** (pp. 17520–17541). https://aclanthology.org/2025.findings-emnlp.949/ (arXiv:2503.19114) — cite ONLY as info-preservation methodology (3-axis eval: downstream perf, grounding, entity/info preservation); NL/math only, no code.

## Why the reranker candidate should be replaced

It ranks last and is the only claim whose two strongest academic assertions are **both already rigorous stress-tests of it**:
- **SweRank** (arXiv:2505.07849, May 2025) — a retrieve-and-rerank ablation on SWE-Bench-Lite/LocBench; the SweRankLLM reranker beats retriever-only. Largely **confirms** the claim in its regime.
- **CoRNStack / CodeRankLLM** (arXiv:2412.01007) — supplies the reranker model class + the canonical positive result on CosQA/CodeSearchNet.

A debunk would have to thread a narrow needle: a **small transformers.js cross-encoder** (not the 7B listwise LLM those papers use), **commit-message queries** (not issue descriptions), and the **symbol-removed lexical-luck ablation** they lack. That yields a nuance/rebuttal paper, not a clean high-impact debunk. (It could be retained as a cheap **secondary** confirmation study since the arms are already wired — see open question 4.)

## Open questions for the owner

1. **Positive control.** Does the compression claim have a known, reproducible retrieval effect to gate validity on (analogous to the reranker oracle arm), or must one be established first?
2. **Primary metric.** Recall@10, or a pack-fidelity / tokens-to-first-correct-file metric? The claim is about losslessness of compressed context *fed to the packer*, so a pack-level metric may be more on-point than raw ranking.
3. **Decisiveness.** Is a NUANCE result acceptable for the venue/owner, or does the line require a clean confirm-or-debunk? If the latter, **compression is the only candidate with a realistic shot at a decisive result** (Hybrid-RAG and reranker both point to nuance).
4. **Secondary study.** Retain the reranker candidate as a cheap secondary confirmation alongside the primary compression paper (SweRank/CodeRankLLM leave the small-cross-encoder + symbol-removed wedge open)?
5. **Positioning/venue** still open (sub-stack? paper series? a "claim leaderboard"?) — see the program doc.
