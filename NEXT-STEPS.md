# Next Steps

> **Status:** compatibility pointer. Do not plan work from this file.

The active next steps are maintained in
[`docs/plans/current-roadmap.md`](docs/plans/current-roadmap.md).

Current order:

1. Generate commit-derived task candidates and qualify a real calibration set
   with the implemented five-control executable contract.
2. Build the longitudinal evaluator for the implemented validity-aware reranker
   and run downstream context arms on a frozen holdout.
3. Change runtime storage or defaults only after the pre-registered downstream
   gate passes.

For the selected verifier substrate and safety contract, see
[`docs/plans/task-success-verifier-design.md`](docs/plans/task-success-verifier-design.md).
For the experimental retrieval mechanism, see
[`docs/plans/validity-aware-context-design.md`](docs/plans/validity-aware-context-design.md).
Historical sequencing is retained in Git history.
