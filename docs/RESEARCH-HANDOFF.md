# Spacefolding — Research Handoff

> **Date:** 2026-06-26 · **Author of this arc:** Claude (with owner) · **Purpose:** a self-contained
> handoff so a new session/person can pick up the research without re-deriving it.
> **Read this first,** then follow the index to the detailed artifacts.

> **2026-07-11 current-state update:** this document now preserves the historical
> research arc; roadmap authority moved to
> [`docs/plans/current-roadmap.md`](plans/current-roadmap.md). Claim-registry
> integrity is implemented and enforced in CI. The task-success substrate now
> includes independent disposable clones, authoritative judges, checkout
> attestation, five-control qualification, commit-draft generation, and retained
> qualification ledgers. The deterministic validity-aware reranker,
> longitudinal evaluator, blinded context-arm materializer, and promotion gate
> are implemented as synthetic benchmark plumbing. Real curator review, a real
> qualified task set, frozen retained preregistration, paired agent/model runs,
> and production integration remain absent; no new quality, novelty, or
> outperformance claim exists. This update supersedes the historical
> branch/status and next-step snapshots below.

> **Research-transfer boundary:** [RaMem](https://arxiv.org/abs/2606.22844),
> [LongMemEval-V2](https://arxiv.org/abs/2605.12493),
> [ContextBench](https://arxiv.org/abs/2602.05892),
> [STALE](https://arxiv.org/abs/2605.06527), and
> [Temporal Validity / MemStrata](https://arxiv.org/abs/2606.26511) motivate the
> current hypothesis and controls. Their reported results do not transfer to
> Spacefolding or prove a coding-agent outcome here.

## TL;DR — where things stand

> **2026-07-08 update (supersedes the TL;DR and Next steps below):** Paper #2 is **compression-losslessness**,
> now DONE — verdict **DEBUNK** (pre-retrieval LLMLingua-2 is NOT lossless-enough for commit-level code
> retrieval; 4 of 15 regime×rate cells KILL: typescript@10x, rust@2x/5x/10x). The 2026-07-08 v1
> cross-compressor pilot (LLMLingua v1 perplexity, gpt2) generalizes the debunk on v2-KILL cells and is
> strictly worse than v2. Reranker-reliability (the TL;DR/Next-steps #2 candidate below) was SUPERSEDED by
> the compression claim and never run (status candidate, verdict pending). Canonical:
> [`CLAIMS.md`](../CLAIMS.md), [`benchmarks/COMPRESSION-CLAIM.md`](../benchmarks/COMPRESSION-CLAIM.md),
> [`benchmarks/claims/compression-losslessness.json`](../benchmarks/claims/compression-losslessness.json);
> v1 pilot: [`docs/plans/2026-07-06-whats-next.md`](plans/2026-07-06-whats-next.md).
>
> **Index correction (same date):** the active Paper #2 artifacts are
> `benchmarks/claims/compression-losslessness.json` (Paper #2, done/debunk) +
> `benchmarks/COMPRESSION-CLAIM.md` (narrative companion). The `benchmarks/claims/reranker-reliability.json`
> line below is the ORIGINAL Paper #2 candidate — superseded, never run.

- **Historical 2026-06 snapshot:** Spacefolding was assessed as a competent
  local-first hybrid-RAG context engine. The product remains unpublished; use
  the current roadmap and live verification rather than the old phase/test counts.
- **Strategic verdict (2026-06-25):** the *engine* is **commodified / not defensible as a product** — no
  universal retrieval winner (own data), and the market cell is crowded with funded competitors
  (Zilliz `claude-context` ~12k stars, self-hostable; SocratiCode; `mcp-local-rag`). `v0.1.0` publish
  is **held**.
- **Searched for a novel, defensible research advantage (3 rounds).** All three collapsed under rigorous
  validation: the 4 retrieval directions were **scooped**; **harm-potential** didn't survive realism
  validation (synthetic artifact); **graph-legitimacy** was null as a quality feature.
- **Reframe settled (2026-06-26): rigorous META-EVALUATION** — the contribution is stress-testing
  widely-believed agent-context/RAG claims with a contamination-controlled harness + realism gates, not a
  novel mechanism. **Paper #1 is already done** ("realistic context harm does not flip code
  localization"). See [`docs/plans/2026-06-26-meta-evaluation-program.md`](plans/2026-06-26-meta-evaluation-program.md).
- **The reusable asset is the evaluation methodology** (contamination-controlled
  benchmarks, realism gates, pre-registered kill criteria, paired CIs) — not a
  demonstrated novel algorithm.

## The arc — what was tried and what was found

### 1. The engine + the strategic verdict
A 4-way adversarial review (bull / bear / market-realism / technical-thesis) + a publish audit concluded
the hybrid-RAG engine has no defensible product edge. Load-bearing facts (from `benchmarks/FROZEN-CLAIM.md`):
no universal retrieval winner; the lone durable edge is **exact-identifier top-1 localization** that holds
only on django+typescript (not rust) and **collapses under the symbol-removed ablation** (django 0.875→0.524,
typescript 0.604→0.320); the edge exists only on the GPU SFR-400M model while the default path's vector arm
is ~random.

### 2. Novel-direction search
- **4 retrieval directions** (verifier-closed-loop, program-analysis-grounded, context benchmark, learned
  eviction) — all **partially scooped** by 2025–2026 prior art (TENET, SliceMate, ContextBench, AdaCoM/KVP/ACON).
- A **wider ideation round** (5 frontier regions → rigorous novelty gate) surfaced one genuinely-novel
  survivor: **per-item causal harm-potential of retrieved context** (no prior work defines per-item causal
  harm, tests its orthogonality to relevance, or frames retrieval as a help-vs-harm Pareto problem).

### 3. Harm-potential — chosen, gated GREEN, then killed by realism
- **E0 gate (GREEN):** a realistic code confuser flips 42.5% (structural) / 31.3% (hybrid) of otherwise-correct
  localizations (CI excl 0; control 0).
- **E1:** harm is **arm-specific** (structural via the symbol arm; hybrid via the FTS arm).
- **E2 (orthogonality):** deferred — internal retrieval scores are circular with the flip.
- **E3 (naive multi-arm corroboration policy):** NEGATIVE (no-op on single-arm structural; worse on hybrid).
- **Realism (R):** REAL cross-project code confusers → **HP = 0.000** everywhere; positive control (synthetic)
  = 0.406 → the harness is sound, the null is genuine. The 42.5%/31.3% were a **synthetic artifact**.
- **Multi-language (M):** on a real ~108k-LOC corpus, structural harm **does not generalize** (small-corpus
  artifact); only FTS→hybrid replicates (modest, underpowered).
- **Learned predictor + legitimacy (L + `legitimacy-eval.ts`):** a graph-legitimacy predictor cuts
  *synthetic*-confuser flips, but does **not** improve real retrieval quality (demotes correct answers:
  structural −0.044, sig).
- **Outcome:** the design's pre-registered kill criterion ("kill if real-failure-mined harm is undetectable")
  was **triggered**. Full record: [`benchmarks/HARM-FINDINGS.md`](../benchmarks/HARM-FINDINGS.md).

### 4. The reframe — rigorous meta-evaluation
Three rounds of plausible-but-wrong "advantages" revealed the real strength: **not fooling yourself.** The
new program makes that the contribution. See the companion program doc.

## Historical Branches And Repository State

> Point-in-time record from the original handoff. It is not a current branch,
> release, or test-status dashboard.

| Branch | Contents | Status |
|---|---|---|
| `main` | Merged engine: Phases 1–9 (credibility, grep head-to-head) + D1–D4 (invisible delivery: 12→4 tools, plugin, hooks, `init`) | historical snapshot; **not published** |
| `docs/quality-then-publish-design` | The approved Q1–Q4 design + implementation plan | docs only |
| `quality-then-publish` | Q1–Q4 implemented + merged (cache-aware pack, batched vec0 inserts, default-off cross-encoder reranker, `structuredContent`/`resource_link`, positioning docs) | historical merged work; current release gates still apply |
| `research/harm-potential` | Harm-potential design + 8 experiment scripts + `HARM-FINDINGS.md` + this handoff + the meta-evaluation program doc | historical research line |

## The asset stack (reusable for any future experiment)

- **Contamination-controlled commit-derived benchmark** (django/typescript/rust) + **symbol-removed ablation**
  harness + **paired-bootstrap CIs** + a public **grep head-to-head** (tokens-to-first-correct-file).
- **The realism-gate pattern** (now formalized): positive control (synthetic/known effect must reproduce)
  + real-data validation (does the effect survive realistic inputs?). Apply to every claim.
- **The harm / legitimacy / grep meters** — per-item causal probes you can repoint at new questions.
- **Honesty discipline:** pre-registered kill criteria; publish the honest negative.

## Next steps (for the recipient)

1. **Read** [`docs/plans/current-roadmap.md`](plans/current-roadmap.md) and the
   active [`task-success executable contract`](plans/task-success-verifier-design.md).
2. **Curate and qualify real tasks:** use the draft generator, then supply an
   explicit wrong patch and deterministic judge and review task/patch/judge/
   corpus contamination. Retain every outcome and early-stop entry. Zero
   accepted tasks or any safety violation must produce only the full ledger and
   abort manifest—never a qualified dataset.
3. **Freeze retained preregistration:** bind calibration/holdout identities,
   MDEs, gate thresholds, model/agent identity, budgets, controls, seeds, and
   artifact custody before outcomes.
4. **Run paired downstream arms:** keep blinded `agentPayloads` separate from the
   evaluator-only audit, retain all failures/costs/locality outcomes, and pass
   the exact retained inputs through the promotion protocol.
5. **Design runtime integration only after evidence:** `eligible` is protocol
   eligibility, not empirical success. A valid retained result is a prerequisite
   to a separate default-off, non-destructive runtime design.
6. **Paper #2 is done** — compression-losslessness (verdict DEBUNK; 4/15 KILL cells),
   recorded in `benchmarks/claims/compression-losslessness.json` with narrative
   companion `benchmarks/COMPRESSION-CLAIM.md`; the v1 cross-compressor pilot (gpt2)
   generalizes the debunk. Reranker-reliability was the *original* Paper #2
   candidate, **superseded and never run** (see `CLAIMS.md`).
7. For each target: **operationalize on the harness → realism gate → honest result.**
8. **Optional release track:** the historical `quality-then-publish` work was
   merged. Evaluate current `main` against the release and licensing gates in
   `docs/plans/current-roadmap.md`; do not publish from the old branch snapshot.

## Index of artifacts

**Handoff / program**
- `docs/RESEARCH-HANDOFF.md` — this file.
- `docs/plans/current-roadmap.md` — active roadmap and implementation order.
- `docs/plans/task-success-verifier-design.md` — active executable-contract design.
- `docs/plans/validity-aware-context-design.md` — active experimental R5 design.
- `docs/plans/2026-06-26-meta-evaluation-program.md` — historical program record that established the research-first direction.

**Current benchmark protocol plumbing (no empirical claim)**

- [`benchmarks/task-success/generate-commit-drafts.ts`](../benchmarks/task-success/generate-commit-drafts.ts) — commit-derived curator drafts, not executable tasks.
- [`benchmarks/task-success/retain-qualified.ts`](../benchmarks/task-success/retain-qualified.ts) — exact-source retention CLI and full outcome/abort artifacts.
- [`benchmarks/validity-aware/longitudinal-evaluator.ts`](../benchmarks/validity-aware/longitudinal-evaluator.ts) — synthetic longitudinal controls and canonical reports.
- [`benchmarks/context-arms/index.ts`](../benchmarks/context-arms/index.ts) — dry-run payload/audit materializer with no CLI or model invocation.
- [`benchmarks/promotion-gate/cli.ts`](../benchmarks/promotion-gate/cli.ts) — protocol-eligibility evaluator; `eligible` is not an empirical conclusion.

These manifests, audits, and reports use `empiricalClaimMade: false` where the
schema provides the field. No real curated set or paired agent/model report is
included.

**Strategic / design**
- `docs/plans/2026-06-24-quality-then-publish-design.md` — the (held) publish design.
- `docs/plans/2026-06-24-quality-then-publish.md` — historical Q1–Q4 plan; implementation changes merged, publication held.
- `docs/plans/2026-06-25-harm-potential-design.md` — the harm-potential research design.

**Findings (the load-bearing honest results)**
- `benchmarks/FROZEN-CLAIM.md` — the canonical, honest engine claim (no universal winner; scoped edge).
- `benchmarks/COMMIT-DERIVED-FINDINGS.md` — the empirical ground truth.
- `benchmarks/GREP-HEADTOHEAD.md` — hybrid vs agentic-grep (wins at ≥10k files).
- `benchmarks/HARM-FINDINGS.md` — the harm-potential arc + the realism kill.

**Experiment scripts (all on `research/harm-potential`)**
- `benchmarks/harm-gate.ts`, `harm-gate-2.ts` — the E0 gate (synthetic confuser; GREEN).
- `benchmarks/harm-meter.ts` — E1 harm distribution by retrieval arm.
- `benchmarks/harm-policy.ts` — E3 naive policy (NEGATIVE).
- `benchmarks/harm-realism.ts` — R realism validation (real-code confusers → HP 0).
- `benchmarks/harm-multilang.ts` — M multi-language generalization.
- `benchmarks/harm-learned.ts` — L learned HP predictor (works on synthetic only).
- `benchmarks/legitimacy-eval.ts` — legitimacy-as-quality (NULL/hurts).

**Claim protocol**
- `benchmarks/claim-protocol.ts` — dev-only manifest validator for the meta-evaluation loop.
- `benchmarks/claims/reranker-reliability.json` — (superseded — original Paper #2 candidate, never run; status candidate/verdict pending).
- `benchmarks/claims/compression-losslessness.json` — Paper #2 manifest (done/debunk; see 2026-07-08 update above).
- `benchmarks/COMPRESSION-CLAIM.md` — Paper #2 narrative companion (done/debunk).

Session-internal notes are not project evidence. The durable strategic arc and
historical decisions are preserved in the repository documents above and in Git
history.

## The discipline (the real takeaway)
Every proposed advantage in this arc was tested before it became a broader
claim. That discipline — a contamination-controlled harness, realism gates,
pre-registered kill criteria, paired CIs, and publishing negative results — is a
valuable methodology. Future novelty or product-advantage claims still require
direct evidence.
