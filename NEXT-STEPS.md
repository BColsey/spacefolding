# Next Steps

> **Status:** compatibility pointer. Do not plan work from this file.

The active next steps are maintained in
[`docs/plans/current-roadmap.md`](docs/plans/current-roadmap.md).

Current order:

1. Curate generated drafts, supply explicit wrong patches and deterministic
   judges, review contamination, and qualify/retain a real calibration set.
2. Freeze a retained calibration/holdout preregistration, including MDEs,
   budgets, agent/model identity, controls, seeds, and artifact custody.
3. Run paired downstream arms with blinded payloads separated from evaluator
   audits, then evaluate the retained promotion protocol.
4. Design runtime storage or defaults only after valid retained evidence passes
   the frozen gate; protocol `eligible` is not itself an empirical claim.

For the selected verifier substrate and safety contract, see
[`docs/plans/task-success-verifier-design.md`](docs/plans/task-success-verifier-design.md).
For the experimental retrieval mechanism, see
[`docs/plans/validity-aware-context-design.md`](docs/plans/validity-aware-context-design.md).
For runnable benchmark commands, see
[`docs/howto/run-benchmarks.md`](docs/howto/run-benchmarks.md).
Historical sequencing is retained in Git history.
