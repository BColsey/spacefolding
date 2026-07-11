# Task-Success Executable Contract

> **Status:** active implementation design, authorized 2026-07-10.
> This phase builds the verifier substrate and controls, not a claim that
> Spacefolding improves agent pass@1.

## Decision

Use a **disposable pre-patch Git worktree** and one of two deterministic judge
contracts:

- a scoped executable test command represented as an argument array; or
- a deterministic file/content assertion.

The first phase does not call an LLM agent. It determines whether candidate
tasks are isolated, reproducible, and capable of distinguishing the historical
bug from its gold fix.

## Why This Comes First

Retrieval Recall@K and Hits@1 do not prove that an agent edits better. Existing
localization and harm oracles are circular if they grade context with internal
retrieval scores. A trustworthy downstream experiment needs executable outcomes
and controls before it varies context.

This substrate follows the real-repository spirit of
[SWE-bench](https://arxiv.org/abs/2310.06770) and the process-oriented context
measurements in [ContextBench](https://arxiv.org/abs/2602.05892), while remaining
small enough for local, deterministic development.

## Task Contract

Each task must declare:

- stable task ID and schema version;
- repository path and exact base revision;
- task text with contamination metadata;
- gold patch, explicit wrong patch, and touched files/hunks;
- judge kind and runner-owned command-policy identifier or assertion definition;
- hidden evidence that must never enter future context arms;
- timeout and allowlisted environment keys.

Expected control outcomes are canonical and cannot be overridden by task data.
Validation fails closed on unknown fields, missing controls, ambiguous revisions,
unsafe paths, raw shell commands, task-defined executables, unbounded output, and
hidden-evidence leaks.

## Isolation And Safety Contract

1. Resolve the repository and require a readable Git object database. The source
   worktree may be dirty; the runner records its user-visible state and must not
   alter it.
2. Create a unique worktree under `/tmp` at the declared base revision.
3. Fingerprint the live checkout before execution: HEAD OID, SHA-256 of the
   worktree index file, and sorted path/type/content digests for every path from
   `git ls-files --cached --others --exclude-standard`. This covers clean and
   already-dirty tracked files plus non-ignored untracked files.
4. Apply only the selected control patch inside the disposable worktree.
5. Resolve a runner-owned command policy and spawn its executable directly,
   never through a shell.
6. Build a minimal child environment from explicitly allowed keys; do not pass
   credentials, tokens, agent sockets, or arbitrary parent variables.
7. Enforce timeout and output limits and terminate the process tree on timeout.
8. Remove the worktree in `finally`, then prove the live user-state fingerprint
   is unchanged. Ignore Git's shared `.git/worktrees` administration metadata
   and ignored/generated files; neither is part of the live-checkout invariant.

This is **not** a hostile-code sandbox. It is suitable only for repositories and
judge commands trusted by the operator. Untrusted historical code requires a
container or microVM backend in a later phase.

### Command Policy

Tasks reference a policy ID; they never supply an executable path. Each
runner-owned policy fixes an absolute executable or trusted PATH name, required
argument prefix, forbidden flags, maximum argument count, environment keys,
timeout ceiling, and output ceiling. The initial built-in policy permits only a
scoped Node test invocation. It rejects shell executables and interpreter-eval
forms such as `sh -c`, `bash -c`, `node -e`, and equivalent flags. Supporting
another ecosystem requires a reviewed policy addition, not task data.

## Control Matrix

| Condition | Expected result | Purpose |
| --- | --- | --- |
| pre-patch | fail | judge detects the historical bug |
| gold patch | pass | known fix satisfies the judge |
| no-op | fail | empty-patch execution does not accidentally alter/fix the tree |
| wrong patch | fail | explicit cleanly-applicable unrelated edit is rejected |
| repeated gold | same outcome | determinism check |

Any control mismatch makes the task invalid; it is never scored as an agent
failure or success. The matrix is code-owned and task manifests cannot change
these expectations.

## Scoring

The contract report records:

- valid/invalid task and structured reason;
- judge exit, timeout, duration, and bounded output digest;
- repeated-run agreement;
- patch locality and unnecessary files;
- control matrix results;
- placeholders for future agent tokens, cost, and context-use telemetry.

## Future Context Arms

Only after the substrate passes:

- no supplied context;
- FTS, BM25F, and tunable agentic-grep baselines;
- current structural context pack;
- candidate validity-aware context pack;
- oracle/gold context and wrong/shuffled context controls.

Future context comparisons must either lock file reads to supplied context or
include explicit self-search baselines. Hidden tests/assertions and gold patches
must never enter agent prompts.

## Acceptance And Kill Criteria

Substrate acceptance:

- synthetic positive control passes the full matrix;
- malformed, traversal, live-checkout, timeout, output-limit, environment, and
  flaky-control fixtures fail closed;
- success and failure leave the live checkout unchanged;
- dirty-file and untracked-file fixtures detect same-status content mutation;
- generated artifacts remain under `/tmp`.

Future quality claims require a calibration/holdout split, power or
minimum-detectable-effect analysis, paired outcomes, pre-registered
non-inferiority/superiority margins, and contamination diagnostics. A 20-40 task
set is an engineering smoke unless that analysis says otherwise.

## Implementation Boundary

The substrate lives under `benchmarks/task-success/` and is reached by a
benchmark-only CLI. It adds no production dependency, runtime database
migration, MCP tool, product command, or public API.

Implementation order and rollback points are maintained in
[`current-roadmap.md`](current-roadmap.md).
