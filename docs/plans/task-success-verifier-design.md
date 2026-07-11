# Task-Success Executable Contract

> **Status:** benchmark substrate implemented 2026-07-10; real candidate
> generation and qualification remain pending. This contract does not claim that
> Spacefolding improves agent pass@1.

## Decision

Qualify every task in fresh **independent disposable clones** using one of two
deterministic judge contracts:

- exact scoped Node test targets under a runner-owned policy; or
- deterministic bounded file/content assertions.

This phase does not call an LLM agent. It determines whether tasks are isolated,
reproducible, and capable of distinguishing the historical bug from its gold fix.

## Why This Comes First

Retrieval Recall@K and Hits@1 do not prove that an agent edits better. Existing
localization and harm oracles become circular when they grade context with the
same retrieval signals being optimized. A downstream experiment needs executable
outcomes and negative controls before it varies context.

The design follows the real-repository spirit of
[SWE-bench](https://arxiv.org/abs/2310.06770) and the process-oriented context
measurements in [ContextBench](https://arxiv.org/abs/2602.05892), while keeping
the first implementation deterministic and locally inspectable.

## Task Contract

Each task declares:

- stable task ID and schema version;
- operator-trusted repository path and exact full base revision;
- task text with contamination metadata;
- gold patch, explicit wrong patch, touched files, and hunks;
- judge kind and runner-owned policy ID or assertion definition;
- hidden evidence that future context arms must never receive;
- timeout, output bound, fixed-environment allowlist, and reproducibility data.

Expected outcomes are code-owned. Strict parsing rejects unknown fields, missing
controls, ambiguous revisions, unsafe paths, raw shell commands, task-defined
executables, unbounded output, and declared hidden-evidence leaks.

## Isolation And Attestation

For each control the runner:

1. resolves the exact revision and fingerprints the source checkout's HEAD,
   index, tracked files, and non-ignored untracked files;
2. creates a private `git clone --no-hardlinks --no-checkout`, removes its remote,
   rejects alternates/shallow state, and checks out the exact revision;
3. applies only the selected gold or wrong patch; pre-patch and no-op remain
   untouched base clones;
4. records the exact changed-path set and a full checkout snapshot, including
   ignored/generated paths, directories, symlinks, modes, and content;
5. runs the judge, records a second snapshot and changed-path set, and rejects
   any semantic or mutation-state change;
6. revokes the active-clone capability, removes the clone, and proves the source
   checkout fingerprint is unchanged.

Only the clone's top-level `.git` is excluded from checkout snapshots. Runner
scratch directories are outside the clone and separately removed. Neither is
represented as hostile-code containment.

## Node Test Policy

The initial command policy is versioned as `node-test-22.17.0-v1` and requires
exact Node `22.17.0`. A task supplies only unique safe test paths that exactly
match its declared scope. The runner selects `process.execPath` and fixed flags;
there is no shell, evaluator flag, task-selected executable, or inherited secret
environment.

A runner-owned custom reporter consumes Node's structured test events and
cross-checks per-file and aggregate summaries, outer completions, terminal pairs,
suite failures, cancellations, load failures, zero/skipped/todo-only runs, exit
status, and arithmetic invariants. It sends one bounded JSON result through a
runner-owned descriptor separate from stdout/stderr. Missing, malformed,
oversized, inconsistent, or runtime-mismatched summaries fail closed.

Stdout/stderr are counted and hashed under a shared output bound. The process
runner uses a POSIX process group, timeout, TERM/KILL drain, and post-exit group
confirmation. Random repository and HOME/TMP paths are normalized out of the
structured event digest.

## File Assertion Policy

File assertions use strict AND semantics and support bounded `exists`,
`not-exists`, `contains`, `not-contains`, exact text, and SHA-256 checks. Unsafe
paths, symlinks, non-regular files, invalid UTF-8, oversized files, and read races
are invalid rather than failures.

## Five-Control Matrix

| Condition | Expected | Preparation |
| --- | --- | --- |
| pre-patch | fail | untouched fresh base clone |
| gold | pass | exact gold patch |
| no-op | fail | second untouched fresh base clone |
| wrong | fail | explicit cleanly applicable wrong patch |
| repeated gold | pass and same signature | new clone with exact gold patch |

The repeated signature includes outcome, reason, stable process status,
structured events/assertions, and pre-judge semantic checkout state. It excludes
duration, random paths, and raw output bytes.

## Classification And Reporting

The JSON report uses these dataset classifications and exits:

| Classification | Exit | Meaning |
| --- | ---: | --- |
| accepted | 0 | every control matched and repeated gold agreed |
| rejected | 1 | valid execution exposed a control mismatch or nondeterminism |
| input-invalid | 2 | schema, repository, patch, or preparation was not valid evidence |
| indeterminate | 3 | judge/runtime/infrastructure could not produce a valid outcome |
| safety-violation | 4 | checkout/source preservation or cleanup failed |

Judge-invalid controls remain in the report as `indeterminate`; they are never
filtered out or converted to agent failure/success. A safety violation stops the
dataset immediately. Reports include exact runtime/policy identities and declare
`trustedRepositoryOnly: true` and `hostileCodeSandbox: false`.

Run qualification with:

```sh
npm run benchmark:qualify-task-success -- --dataset /absolute/path/tasks.json
```

## Trust Boundary

This is not a hostile-code sandbox. Operator-trusted code can still access the
same host UID, `/proc`, external paths, or deliberately detach outside ordinary
process-group assumptions. Untrusted repositories or future agent-written tests
require a container/cgroup, microVM, or equivalent supervisor. The current
contract makes false success difficult inside its declared boundary; it does not
claim OS isolation.

## Acceptance And Remaining Work

Implemented controls cover success/failure, malformed policies, unsafe paths,
zero/skipped/todo/load cases, suite hooks, test timeouts, signals, output bounds,
environment stripping, forged filesystem summaries, cross-target mutation,
ignored/generated mutation, repeatability, and dirty-source preservation.

Still required before an agent-quality claim:

1. commit-derived candidate generation;
2. a curated real task set with retained qualification funnel;
3. calibration/holdout split and minimum detectable effect;
4. contamination diagnostics and retained report hashes;
5. explicit context arms with self-search controlled;
6. machine-derived verdict under pre-registered superiority/non-inferiority and
   patch-locality gates.

## Implementation Boundary And Rollback

All code lives under `benchmarks/task-success/` plus tests and benchmark scripts.
It adds no production dependency, database migration, MCP tool, product command,
or runtime public API. Removing the benchmark CLI/modules rolls the substrate
back without affecting indexed data or product behavior.

Implementation order remains in [`current-roadmap.md`](current-roadmap.md).
