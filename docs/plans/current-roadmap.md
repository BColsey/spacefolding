# Current Roadmap

> **Status:** active as of 2026-07-10. This is the sole implementation-order
> authority. Root-level `NEXT-*` and `IMPLEMENTATION-PLAN.md` files are
> compatibility pointers; dated files in this directory are decision history.

## Position

Spacefolding is a local-first context engine and a falsifiable evaluation
harness for coding agents. Its current advantage is not a universal retrieval
win. It is the combination of structural retrieval, inspectable context packs,
and research discipline: commit-derived tasks, contamination controls, strong
lexical baselines, paired confidence intervals, realism gates, and published
negative results.

The product goal is a context system that remembers the conditions under which
evidence was true, retrieves compact evidence rather than indiscriminate
history, and proves value through downstream edit success.

## Completed Foundation: R3

### R3.1 Documentation Authority — Complete

- This file is the current roadmap.
- [`../RESEARCH-HANDOFF.md`](../RESEARCH-HANDOFF.md) is the detailed research
  handoff.
- [`../../CLAIMS.md`](../../CLAIMS.md) is the live claim index.
- Dated plans are historical unless this roadmap links them as active designs.

### R3.2 Claim Registry Integrity — Complete

`npm run claims:check` now validates registry structure, manifest references,
exact IDs, canonical status/verdict tokens, reverse coverage, unique claims and
manifests, regular-file containment, alternate repository roots, and symlink or
path traversal. CI runs the check.

This is an integrity gate, not evidence certification. It does not reproduce
commands, retain generated evidence, hash artifacts, or derive verdicts.

Verified baseline on 2026-07-10:

- build and TypeScript lint passed;
- 50 test files and 653 tests passed;
- claim registry check passed;
- independent compatibility/security review reported no remaining findings.

## Active Phase: R4 — Executable Task-Success Contract

Goal: determine whether a commit-derived task is safe, isolated, reproducible,
and objectively judgeable before spending money on agent/context-arm runs.

Selected substrate: **a disposable pre-patch Git worktree with a scoped-test or
deterministic-assertion judge**. This is benchmark infrastructure, not a new
benchmarking-method novelty claim.

### R4.1 Task Schema And Validation

Define a benchmark-only schema containing:

- repository path, base revision, task text, and gold/wrong patch metadata;
- judge type plus a policy identifier for a scoped command or deterministic assertion;
- hidden-evidence and contamination flags;
- timeout, environment allowlist, and reproducibility metadata.

The control outcomes are fixed by the contract, not task-configurable. Reject
ambiguous revisions, unsafe paths, shell strings, unscoped commands, missing
gold/wrong controls, and tasks that expose hidden evidence.

### R4.2 Candidate Generation

Extend commit mining without treating localization tasks as task-success tasks.
Generate candidates with parent revision, touched hunks, patch content, and
judge placeholders. Candidate generation does not certify a task.

### R4.3 Disposable Worktree And Execution Contract

- Create unique worktrees below `/tmp`.
- Never check out, patch, or clean the live repository.
- Permit a dirty source worktree, but fingerprint its HEAD, index file, and a
  sorted content digest of every tracked or non-ignored untracked path before
  and after every run. Fail if that live-checkout user state changes.
- Spawn commands without a shell from an explicit executable/argument list.
- Resolve a command policy from runner-owned configuration; tasks may reference
  a policy ID but may not authorize executables or interpreter-eval flags.
- Pass an allowlisted environment rather than inherited secrets.
- Enforce timeout and output limits; always clean up.
- Treat this local runner as trusted-repository isolation, not a hostile-code
  security boundary. Container/microVM execution is required for untrusted code.

### R4.4 Judges And Controls

Run each candidate in pre-patch, gold-patch, no-op, and wrong-patch conditions.
The no-op condition exercises the patch pipeline with an empty patch and must
leave the tree identical to pre-patch; the explicit wrong patch must apply
cleanly but not satisfy the judge. Accept a task only if the judge fails before
the fix, passes after the gold fix, rejects both negative controls, and repeats
deterministically.

### R4.5 Scoring And Report

Report control validity, invalid-task reasons, judge determinism, patch
locality, unnecessary edits, wall time, timeout state, and future token/cost
fields. Retrieval Recall@K and Hits@1 remain diagnostics.

### R4.6 Claim Registration

Register the task-success verifier only as `candidate` / `pending` until its
machine-checkable criteria, real-data set, positive controls, commands, retained
artifacts, power analysis, and verdict derivation are complete.

R4 exit criteria:

- all contract unit/integration tests pass;
- the live checkout is provably unchanged by success, failure, and timeout;
- at least one synthetic fixture passes all controls and intentionally broken
  fixtures fail closed;
- no real-agent quality claim is made.

Active design: [`task-success-verifier-design.md`](task-success-verifier-design.md).

## Next Phase: R5 — Validity-Aware Temporal Context

Research hypothesis: coding-agent memory improves when retrieved evidence keeps
its original validity conditions and is re-ranked against conditions implied by
the current task.

The design is inspired by
[RaMem](https://arxiv.org/abs/2606.22844), which separates evidence anchoring,
recall-condition induction, validity-aware retrieval, and context-preserved
synthesis, and by
[LongMemEval-V2](https://arxiv.org/abs/2605.12493), which evaluates dynamic state,
workflow knowledge, environment gotchas, and premise awareness as evidence
gathering rather than raw transcript recall.

Planned additive slice:

1. Record deterministic evidence anchors: repository revision, branch, file
   content hash, symbol/span, task/session, test command, observation time, and
   explicit invalidation conditions.
2. Induce recall conditions deterministically for current file, branch, symbol,
   test/error, upgrade/regression, and before/after/recent queries.
3. Re-rank the existing top-N pool with a separate validity score while
   retaining the original RRF score for ablation and explanation.
4. Preserve anchor and invalidation metadata in context-pack diagnostics.
5. Evaluate on longitudinal tasks containing stale decisions, renamed symbols,
   repeated failures, upgrades, and interrupted workflows.

R5 non-claims:

- RaMem reports gains on long-term memory benchmarks, not code localization or
  Spacefolding.
- No production default changes until task-success and retrieval gates pass.
- LLM-generated memory extraction is out of scope for the first slice;
  deterministic anchors come first.

R5 kill criteria will be pre-registered before implementation. At minimum,
validity-aware selection must improve task success or reduce context cost at a
predefined non-inferiority margin without regressing patch locality.

## Later Experiments: R6

Only after R4/R5 evidence:

- hierarchy-aware sibling expansion for split source chunks;
- query-adaptive diversity/MMR versus current per-path caps;
- graph expansion after strong seeds, never as an assumed default;
- evidence-ledger schema with hashes and evaluator-bound verdicts;
- real-agent context arms with self-search explicitly controlled.

## Release Track

Release remains optional and must not outrun evidence. Before publication:

```sh
npm run build
npm run lint
npm run claims:check
npm test
npm run smoke:package
npm run smoke:install
npm audit --json --all
```

`LICENSING.md` still requires a real commercial-license contact/purchase path
before monetized distribution.

## Change Gates

- Documentation/claim changes: lint, focused tests, and `claims:check`.
- Benchmark substrate: build, lint, full tests, safety/control fixtures, and
  exact staged-diff review.
- Retrieval/ranking/storage: all above plus deterministic blocking gate and
  affected commit-derived benchmark.
- Runtime defaults: pre-registered holdout result and explicit rollback flag.

## Rollback Points

- R4 is benchmark-only. If schema, isolation, or judge safety is unsound, remove
  the task-success command/modules and candidate claim without changing runtime
  storage, retrieval, MCP, CLI, or user data.
- A failed or timed-out R4 run must clean its disposable worktree. If the
  live-checkout user-state fingerprints differ, stop immediately and treat the
  runner as unsafe rather than attempting automatic repair. Git's shared
  worktree-administration metadata is outside this invariant.
- R5 must be additive and default-off. Preserve original retrieval scores and a
  single disable flag so validity reweighting can be removed without reingest.
- Any R5 storage extension must avoid destructive migration; older runtimes must
  be able to ignore new evidence-anchor records.
- If documentation authority becomes ambiguous, restore the pointer files from
  Git history while keeping this roadmap and claim evidence unchanged.

## Commit Sequence

1. Establish the canonical roadmap and claim-integrity baseline.
2. Add task-success schema and validation.
3. Add candidate generation.
4. Add disposable worktree and safe process contract.
5. Add judges, controls, scoring, and reports.
6. Register the candidate claim and document commands.
7. Pre-register and implement the R5 temporal-validity experiment.
