# What Is Next — Spacefolding Meta-Evaluation Program

> **Historical / superseded.** This decision input led to the completed v1 pilot;
> unchosen branches were superseded. Current sequencing lives in
> [`current-roadmap.md`](current-roadmap.md).

> **Date:** 2026-07-06 · **Status at the time:** decision input for the owner, now superseded · **Method:** 17-agent
> discovery workflow (4 parallel state surveys → 4 lens-proposals → 2 adversarial
> skeptics per proposal → synthesis). Grounded in the meta-eval program, the
> candidate-discovery shortlist, the harm-potential track, and Paper #2's result.

## 1. Recommendation

**Primary next move: cross-compressor replication on the KILL cells, re-scoped as a
*medium-effort* Paper #2 follow-up — NOT a primary decisive claim.**

Run LLMLingua **v1** (causal-LM perplexity compression) on the cells where **v2**
(token-classifier) killed the losslessness claim (typescript@10x, rust@2x/5x/10x),
to answer the one obvious reviewer attack on Paper #2: *is the losslessness failure a
property of the token-classifier, or of code retrieval?* It reuses the turnkey
comparator/manifest/positive control and carries zero synthetic-artifact risk.

**Re-cost: MEDIUM, not low.** Three load-bearing corrections the original framing missed:
- `use_llmlingua2=True` is hardcoded (`scripts/llmlingua-compressor.py:33`), but flipping
  it is insufficient — the v1 path defaults to `NousResearch/Llama-2-7b-hf` (~13 GB fp16)
  and routing the token-classifier through the v1 perplexity path *errors* (per
  COMPRESSION-CLAIM.md). Needs a model swap + `--use-v2` threading + GPU re-pin.
- The 7B model won't fit on the local 10/11 GB GPUs alongside the embedder on the current
  `cuda:1` split. Either substitute a smaller v1-family checkpoint (concede the "v1 family"
  framing), run on a separate GPU, or source larger VRAM.
- **CoRoVA weights are unavailable** (no public HF/GitHub/artifact). The code-aware third
  arm cannot run today → the result is a 2-family (v1 vs v2) contrast.

**Honest decisiveness: "maybe" (3.0/5 avg).** NOT a clean decisive result — v1-survives is
a family-conditional nuance, v1-kills is partly confirmatory (Zhang et al. arXiv:2505.00019
already showed compression degrades retrieval across methods in NL). It clears the program's
bar only because it (a) pre-empts a load-bearing reviewer attack on a banked claim,
(b) both branches are publishable scope-honest, (c) needs no new substrate. **Best available
move, not a strong move.**

## 2. Ranked Shortlist

Composite = avg of 5 scores (novelty, feasibility, impact-if-debunked, decisiveness,
program-fit); −0.5 for any `weak` verdict or load-bearing realism-gate risk.

| # | Proposal | Composite | Effort | One-line |
|---|----------|-----------|--------|----------|
| 1 | **Cross-compressor replication** | **3.2** | medium | Pre-empts the one obvious reviewer attack on Paper #2; turnkey comparator + manifest; either branch publishable. |
| 2 | FTS→hybrid powered re-test | 2.6 | low/high | Lone realistic harm survivor, but the gate that would validate it (≥40% recall) disqualifies the corpus it lived in (14.3%); closure run only. |
| 3 | "What code retrieval does" (measurement) | 2.6 | high | Re-narrates one ablation interpreted oppositely; no kill criterion; program never authorized this product shape. |
| 4 | Code-RAG Claim Lab (leaderboard) | 2.7 | low | Zero new measurement; a useful `CLAIMS.md` index, not a paper. Ship the index, skip the branding. |

## 3. Sequenced Plan for the Primary Move

**Step 0 — Re-cost + feasibility-confirm (before committing).** Verify a v1 perplexity
model that fits the GPU budget (try 1.3B–3B; document the substitution honestly). Re-confirm
CoRoVA is unavailable (→ 2-family contrast). Decide the GPU split (current `cuda:1`
double-pin will OOM on Llama-2-7b).

**Step 1 — Code change (minimal).** Promote `use_llmlingua2=True` to a `--use-v2` arg
(default `True` to preserve Paper #2 reproducibility); thread it through the spawn args in
`src/providers/llmlingua-compression.ts` (today it only passes `--model`); add a
`LLMLINGUA_USE_V2` env read.

**Step 2 — Pre-register BEFORE running (mandatory).** Extend
`benchmarks/claims/compression-losslessness.json` with v1 arms. **Re-freeze the criterion
over the FULL 15-cell grid (or a pre-declared subset with rationale), NOT only the 4 v2-KILL
cells** — running v1 only where v2 killed is sampling on the dependent variable. Pre-declare:
- v1 kills on rust (any rate, real) → **debunk generalizes across families** (strong).
- v1 survives everywhere v2 killed → **family-conditional nuance** (publishable, scope-honest).
- v1 kills on ts@10x but not rust@5x → **muddy**; report as inconclusive.

**Step 3 — Realism gate (two-part, both proven on this harness).** Positive control: arm A
reproduces FROZEN-CLAIM R@10 (ts 0.695 / rust 0.570). Real-data: v1 arms actually compress
(token counts near target rate) on the real commit-derived corpora, depth 200, seed 42. The
deterministic provider is a CI proxy and **does not count as realism**.

**Step 4 — Run + report.** `compression-claim-report.ts` (unchanged) emits paired-bootstrap
CIs + exit code per cell (0 survives / 1 killed / 2 inconclusive).

**OUT OF SCOPE:** downstream edit-success/pass@1 (v2 verifier not built); non-LLMLingua
compressors beyond the v1 family (CoRoVA unavailable); any claim beyond retrieval-localization
/ Recall@10.

## 4. What NOT to Do

- **Don't chase the identifier-signal measurement paper** as a standalone claim — no kill
  criterion, re-interprets one ablation oppositely across two claims, and the strong form is
  already contradicted by the repo's own symbol-only R@10 row. It's a *discussion section*,
  not a paper.
- **Don't run the FTS→hybrid re-test as a path to the v2 verifier.** Its gate (≥40% recall)
  disqualifies the corpus where the signal lived (14.3%); realistic outcome is a tighter null.
  Defensible as a one-run *closure* of the honest negative — not a green light to build the
  TENET-style verifier.
- **Don't bundle the v2 task-success verifier as an escalation.** It's high-cost, repeatedly
  deferred, and required by three threads (compression-downstream, harm E2, candidate #5) —
  evaluate it on its own merits against the shortlist, don't smuggle it in.
- **Don't skip the realism gate** or accept the deterministic provider as the realism arm.
- **Don't over-claim a v1-survives result** into "compression vindicated" — it means *v2 is
  worse than v1*, not that compression is lossless for code.
- **Don't publish the Claim Lab leaderboard as "the publication."** Ship a minimal `CLAIMS.md`
  index as housekeeping; skip branding until ≥1 external claim is submitted.

## 5. Open Questions for the Owner

**Q1 (gating): Is a NUANCE verdict publishable for your target venue, or does the line require
clean confirm/debunk?** This determines everything downstream:
- **Yes (nuance ok):** cross-compressor follow-up is safe (both branches publishable), AND
  packaging FROZEN-CLAIM as Paper #3 is near-zero-cost. The program has 2–3 cheap papers available.
- **No (clean required):** the decisive-debunk vein is effectively exhausted (candidate-discovery
  already concluded compression was the only candidate with a realistic shot at a decisive result).
  Then either accept the program's publishable output is largely done (2 papers, both nuanced),
  or authorize the **v2 task-success verifier** build to unblock candidate #3 (long-context) and
  #5 (rot-crossover at pass@1) — the single highest-cost, highest-compound-return substrate,
  which three open threads depend on.

**Q2: Publish now, or keep building?** The leaderboard is the lazy "publish now"; the verifier
is "keep building." The cross-compressor follow-up is the one move valuable under either choice.
