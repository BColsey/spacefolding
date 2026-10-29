# Compression-losslessness claim (Paper #2)

> **Historical verdict: DEBUNKED (nuanced), unverified.** Raw inputs are missing;
> this report is not independently replayable. The ablation control was mislabeled
> (deterministic Recall@10, not GPU Hits@1), so new empirical promotion is held.
> The remaining narrative preserves the historical interpretation, not a repaired experiment.
>
> Scoped to what the historical account reports, with the
> regime where it holds called out — not buried. All numbers are commit-derived,
> GPU (`Salesforce/SFR-Embedding-Code-400M_R`, `cuda:1`, retrieval depth 200,
> `GPU_EMBEDDING_SEED=42`), n=100 commit-derived tasks per repo, paired-bootstrap
> 95% CIs. LLMLingua-2 (`microsoft/llmlingua-2-xlm-roberta-large-meetingbank`,
> `use_llmlingua2=True`) applied **pre-retrieval** to the indexed corpus.

## The claim that was stress-tested

> *Context compression (LLMLingua-style) is lossless-enough for code retrieval localization.*

Asserted by LLMLingua (EMNLP 2023), LLMLingua-2 (Findings of ACL 2024), LongLLMLingua
(ACL 2024), and the practitioner layer ("retain performance, cut costs"). It has only
ever been measured on **NL tasks** (GSM8K/BBH/summarization) or **code COMPLETION**
(LLMLingua-2: LongBench Code = LCC + RepoBench-P) — never on commit-level code
**retrieval localization** with anti-leakage controls and paired CIs. This claim
closes that gap, and the data **rejects** it.

## The verdict (machine-evaluated from the pre-registered kill criterion)

`benchmarks/claims/compression-losslessness.json` → `verdict.outcome = "debunk"`.
The historical kill-rule comparator `benchmarks/compression-claim-report.ts` evaluates the
3 kill conditions across all 15 (repo × regime × rate) cells. The retained
`benchmarks/compression-losslessness-aggregate.json` freezes that complete grid,
the four published kill witnesses, and the claim-level expected outcome; registry
validation rejects partial or re-labelled aggregate specs. **4 cells KILL the
claim** (any-cell rule):

| regime | arm A R@10 | real 2x | real 5x | real 10x | ablation 5x | ablation 10x |
|--------|-----------|---------|---------|----------|-------------|--------------|
| **django** | 0.868 | survives | survives | survives | survives | survives |
| **typescript** | 0.695 | survives | survives | **KILLED** | survives | survives |
| **rust** | 0.570 | **KILLED** | **KILLED** | **KILLED** | survives | survives |

Kill criterion cells (paired `Recall@10(compressed − uncompressed)`, 95% CI, `*` = excludes 0):

| cell | arm B R@10 | ΔR@10 [95% CI] | condition |
|------|-----------|----------------|-----------|
| typescript real 10x | 0.611 | **−0.084 [−0.167, −0.002] \*** | 1 (≥5x CI excludes 0) |
| rust real 2x | 0.469 | **−0.101 [−0.174, −0.031] \*** | 3 (< −0.05 at 2x) |
| rust real 5x | 0.459 | **−0.112 [−0.208, −0.018] \*** | 1 |
| rust real 10x | 0.434 | **−0.136 [−0.240, −0.036] \*** | 1 |

Arm A R@10 reproduces [`FROZEN-CLAIM.md`](./FROZEN-CLAIM.md) on all three repos
(0.868 / 0.695 / 0.570), according to the historical narrative. The missing raw
inputs and mismatched ablation control prevent certifying that conclusion.
A `survives` cell means the kill rule did not fire, not established acceptable loss;
the current comparator's positive `confirm` branch must not be used for new promotion.

## What this establishes (read alongside the table)

1. **Compression is NOT lossless-enough for code retrieval localization.** The
   "retain performance, cut costs" assertion fails on commit-level file retrieval:
   LLMLingua-2 at 5–10× significantly degrades Recall@10 on typescript and rust.
2. **The failure is retrieval-strength-dependent.** django (strong retrieval,
   R@10 0.868) is robust at every rate; typescript (mid, 0.695) breaks at 10×; rust
   (weak, 0.570) breaks at *every* rate including 2×. The weaker the retriever, the
   less margin compression can erode before recall collapses.
3. **The dose-response is monotonic in the real regime.** rust: −0.101 → −0.112 →
   −0.136 at 2×/5×/10×. More compression, more degradation — a clean dose curve, not
   noise.
4. **The historical symbol-removed cells did not trigger the kill rule.** This
   does not establish losslessness or identify a mechanism. The separate ablation
   numbers in [`FROZEN-CLAIM.md`](./FROZEN-CLAIM.md) are deterministic Recall@10,
   not evidence of a GPU Hits@1 collapse.

## Cite-and-contrast with prior art (none rigorously test this)

- **LLMLingua (EMNLP 2023) / LLMLingua-2 (Findings of ACL 2024) / LongLLMLingua (ACL
  2024)** — the source-of-the-claim papers. "Lossless-enough" measured on NL tasks
  (and, for LLMLingua-2, code **completion**). This result does not refute their NL
  or completion findings; it refutes extending them to commit-level **retrieval
  localization**.
- **LLaVaCode / CoRoVA (SIGIR 2026, arXiv:2510.19644)** — the only code-specific
  compression-for-RAG work. Claims "no quality loss" but measures single-LINE
  completion, not commit-level file retrieval. This is the gap this claim fills —
  and fills negatively.
- **Zhang et al., arXiv:2505.00019 (ICLR 2025 workshop)** — the closest empirical
  prior; finds degradation bites in retrieval/long-context NL settings. This extends
  that finding to commit-derived code with symbol-removed ablation + paired CIs.

## What NOT to claim (scope discipline)

- Do **not** generalize to "compression is bad for code" — the effect is scoped to
  **retrieval localization** at the Recall@10 outcome level, in the realism regime
  tested (commit-derived django/typescript/rust, hybrid structural retriever).
- Do **not** conflate this with downstream **edit-success / pass@1** — that needs a
  task-success evaluation and is out of scope here. The verifier contract is in
  [task-success-contract.md](../docs/reference/task-success-contract.md); further
  work is tracked only in the [roadmap](../docs/ROADMAP.md).
- Do **not** claim it fails on **completion** — LLMLingua-2's completion results
  stand; this is a different task type.
- The honest one-liner: *LLMLingua-2 compression is lossless-enough for code
  retrieval localization only where retrieval is already strong; on weaker-retrieval
  regimes it significantly degrades Recall@10, with a monotonic dose-response.*

## Reproduction

Realism runs are **local GPU only** (LLMLingua-2 is not CI-portable). Per repo
(`corpora/{django,typescript,rust}`, commit tasks via `generate-commit-tasks.ts`):

```sh
# Arm A (uncompressed) — real + symbol-removed
BENCH_EMBEDDING=gpu GPU_EMBEDDING_DEVICE=cuda:1 GPU_EMBEDDING_SEED=42 BENCHMARK_RETRIEVAL_DEPTH=200 \
  npx tsx benchmarks/evaluate.ts --dataset /tmp/sf-commit-rust.json --corpus corpora/rust --strategy structural --json \
  > /tmp/spacefolding-compression-rust-A-real.json
# Arm B (compressed, v2) — LLMLingua pinned to the free GPU; rate ∈ {0.5=2x, 0.2=5x, 0.1=10x}
LLMLINGUA_USE_V2=true LLMLINGUA_CUDA_VISIBLE_DEVICES=1 BENCH_EMBEDDING=gpu GPU_EMBEDDING_DEVICE=cuda:1 GPU_EMBEDDING_SEED=42 BENCHMARK_RETRIEVAL_DEPTH=200 \
  npx tsx benchmarks/evaluate.ts --dataset /tmp/sf-commit-rust.json --corpus corpora/rust --strategy structural \
  --compress-corpus 0.2 --compression-provider llmlingua --json \
  > /tmp/spacefolding-compression-rust-B-5x.json
# Arm C (compressed, v1-family follow-up) — use a GPU-feasible causal LM and keep the same grid/rates
LLMLINGUA_USE_V2=false LLMLINGUA_MODEL=gpt2 LLMLINGUA_CUDA_VISIBLE_DEVICES=1 \
  BENCH_EMBEDDING=gpu GPU_EMBEDDING_DEVICE=cuda:1 GPU_EMBEDDING_SEED=42 BENCHMARK_RETRIEVAL_DEPTH=200 \
  npx tsx benchmarks/evaluate.ts --dataset /tmp/sf-commit-rust.json --corpus corpora/rust --strategy structural \
  --compress-corpus 0.2 --compression-provider llmlingua --json
# Per-cell verdict
npx tsx benchmarks/compression-claim-report.ts --baseline <armA> --candidate <armB> --rate 0.2 --regime real
# Claim-level replay (requires every exact /tmp input named by the retained spec)
npx tsx benchmarks/compression-claim-report.ts \
  --aggregate-spec benchmarks/compression-losslessness-aggregate.json --json
```

Two load-bearing facts for reproduction: (1) the LLMLingua compressor needs
`LLMLINGUA_USE_V2=true` for the v2 token-classifier checkpoint (else it routes the
token-classifier through the v1 causal-LM perplexity path and errors); (2)
`LLMLINGUA_USE_V2=false` is reserved for the v1-family cross-compressor follow-up
and must be paired with an explicit causal-LM `LLMLINGUA_MODEL`; (3)
`LLMLINGUA_CUDA_VISIBLE_DEVICES` pins the
compressor to a free GPU while the embedder keeps `GPU_EMBEDDING_DEVICE`. See
[`scripts/llmlingua-compressor.py`](../scripts/llmlingua-compressor.py) and
[`benchmarks/corpus-compression.ts`](./corpus-compression.ts).
