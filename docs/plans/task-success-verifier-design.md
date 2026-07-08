# Task-Success Verifier — Design Memo (NOT a build authorization)

> **Status: design only.** The build is a separate, repeatedly-deferred high-cost decision
> (`docs/plans/2026-07-06-whats-next.md:91,110`: "the single highest-cost, highest-compound-
> return substrate"). **Do not start the build under this memo.**

## Why it exists

Retrieval localization (Recall@10 / Hits@1) does not prove an agent edits better. Three open
threads need end-to-end **task success** to make stronger claims:

- **compression-downstream** — does compressed context still let the agent fix the bug?
- **long-context** (candidate #3) — does more context → higher pass@1?
- **rot-crossover at pass@1** (candidate #5).

Today there is **no** verifier: `benchmarks/harm-meter.ts:11,128` defers the helpfulness
oracle to "v2" ("internal retrieval scores are circular … a tautology"); the only `oracle`
in the harness (`benchmarks/evaluate.ts:1502` `oracleRerankOutput`) is a **retrieval-
localization upper bound**, unrelated to edit success.

## Scope of the design

- **20-40 commit-derived tasks** where the patch is auto-judgeable (tests pass / patch
  locality against the gold diff).
- Feed agents context from each retrieval condition under the **same token budget**.
- **Metrics:** pass/fail, patch locality (files-touched vs gold patch), unnecessary edits,
  time/cost.
- Retrieval metrics (Recall@10) stay as **diagnostics**, not the product claim.

## Gate (from `docs/plans/2026-07-06-concept-validity-vs-omnigraph.md` Step 4)

Context improvements must translate into better task success **or** lower cost at equal
success. **Stop criterion:** if retrieval gains do not improve edit success, position
Spacefolding as a research harness / diagnostic tool, not an agent-performance product.

## Decision needed before any build

- **Substrate choice:** real LLM agent (cost + reproducibility) vs scoped-test judge vs
  pre-patch-tree verifier (`docs/plans/2026-06-25-harm-potential-design.md` describes the
  pre-patch-tree + scoped-test shape).
- **Funding:** this is the highest-cost substrate; it gates candidates #3 and #5 but must be
  evaluated on its own merits, **not** smuggled into another plan.
