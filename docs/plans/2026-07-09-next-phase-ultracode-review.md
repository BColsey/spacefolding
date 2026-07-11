# Next-Phase Review — 2026-07-09

> **Status:** historical decision record. R3.1 and R3.2 described below were
> completed in the following roadmap/claim-integrity change. Current execution
> authority is [`current-roadmap.md`](current-roadmap.md).

## Scope And Method

This architecture-level review covered retrieval, storage, indexing, context
packing, benchmark methodology, claims, CLI/MCP/web surfaces, packaging, and the
overlapping planning documents. It combined independent repository review
lenses, adversarial compatibility and scientific-validity critiques, public
primary-source research, and local verification.

The review was conducted against the repository root. Internal orchestration
details and machine-specific paths are intentionally omitted because they are
not project evidence.

## Findings

1. Spacefolding is both a local context engine and a meta-evaluation harness.
   Its strongest defensible asset is the discipline that exposes scoped wins,
   regime failures, and negative results.
2. Root planning documents described already-landed phases and competed with
   newer dated plans. A single active roadmap was necessary.
3. `CLAIMS.md` needed a machine-checkable integrity gate, while historical
   Markdown-only claims needed an explicit legacy path.
4. Retrieval localization could not justify broader product-performance claims.
   The next substrate needed objective downstream task outcomes.
5. New context mechanisms should be benchmark-gated. Prior graph and
   compression work showed that plausible mechanisms can reduce quality.

## Decision And Outcome

The review selected R3: reconcile roadmap authority, harden claim-registry
integrity, then choose a task-success substrate before adding runtime features.

Outcome:

- [`current-roadmap.md`](current-roadmap.md) is canonical.
- [`../../CLAIMS.md`](../../CLAIMS.md) is validated by `npm run claims:check`.
- CI runs the registry check.
- The selected next substrate is a disposable pre-patch worktree with a
  scoped-test or deterministic-assertion judge.
- The next runtime research direction is deterministic, validity-aware temporal
  memory; it remains a hypothesis until downstream evaluation exists.

## Research Basis

- [ContextBench](https://arxiv.org/abs/2602.05892) separates context recall,
  precision, and efficiency from final issue resolution.
- [SWE-bench](https://arxiv.org/abs/2310.06770) demonstrates executable
  issue-resolution evaluation across real repositories.
- [The SWE-Bench Illusion](https://arxiv.org/abs/2506.12286) motivates explicit
  contamination controls.
- [RaMem](https://arxiv.org/abs/2606.22844) motivates evidence anchoring and
  validity-aware recall for long-term agent memory.
- [LongMemEval-V2](https://arxiv.org/abs/2605.12493) motivates direct evaluation
  of dynamic state, workflows, environment gotchas, and premise awareness.

These sources inform hypotheses and evaluation design. They do not establish a
Spacefolding quality win.

## Verification At Completion

Verified on 2026-07-10 after the claim-registry hardening:

- `npm run build` passed;
- `npm run lint` passed;
- `npm run claims:check` passed;
- `npm test` passed: 50 files, 653 tests;
- independent final patch review found no remaining actionable issues.

Release smoke, package audit, GPU, and large-corpus evidence remain separate
gates documented in the active roadmap.
