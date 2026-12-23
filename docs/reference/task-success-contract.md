---
title: Task-Success Executable Contract
description: Schemas, controls, isolation, and retained evidence for the experimental task-success verifier.
last_updated: 2026-10-28
owner: maintainers
doc_type: reference
---

# Task-Success Executable Contract

The task-success verifier qualifies deterministic coding tasks in independent
disposable Git clones. It checks whether a judge distinguishes an unfixed base
revision, a gold fix, and explicit negative controls. It does not invoke an
agent or model, and qualification does not establish improved agent pass@1.

The implementation lives in
[`benchmarks/task-success/`](../../benchmarks/task-success/) and is excluded
from the published npm package. It adds no production database schema, MCP
tool, or product command. A reviewed, bounded real calibration set and its full
[qualification funnel](../../benchmarks/task-success/calibration/qualification-funnel.json)
are retained separately from the original draft intake. Qualification is not an
unseen holdout result or evidence of improved agent performance.

## Contents

- [Dataset schema](#dataset-schema)
- [Commit drafts](#commit-drafts)
- [Isolation and attestation](#isolation-and-attestation)
- [Judge policies](#judge-policies)
- [Five-control matrix](#five-control-matrix)
- [Classification and retained evidence](#classification-and-retained-evidence)
- [Trust boundary](#trust-boundary)

## Dataset Schema

[`types.ts`](../../benchmarks/task-success/types.ts) defines
`TaskSuccessDataset` as `{ schemaVersion: 1, tasks: TaskSuccessTask[] }`.
[`schema.ts`](../../benchmarks/task-success/schema.ts) validates each task:

| Field | Contract |
| --- | --- |
| `schemaVersion`, `id` | Version `1` and a stable task identity. |
| `repository` | Absolute normalized path to an operator-trusted checkout and a full base Git object ID. |
| `task` | Public task text and explicit contamination declarations. |
| `goldPatch`, `wrongPatch` | Unified diffs with SHA-256, exact touched-file lists, and hunk metadata. |
| `judge` | A scoped Node-test policy, separately versioned hidden Vitest tests, or bounded file assertions. |
| `hiddenEvidence` | `goldPatch`, `wrongPatch`, `judge`, and `touchedHunks` are all declared hidden. |
| `execution` | Bounded timeout/output and an allowlist of environment keys whose values are runner-owned. |
| `reproducibility` | Synthetic or commit-derived origin, source revision, and generator identity. |

`TaskSuccessPublicTask` contains only `schemaVersion`, `id`, and `text`.
Context payloads use this projection; patches, judges, and hidden evidence are
not public task fields.

Parsing rejects unknown fields, missing controls, ambiguous revisions, unsafe
paths, raw shell commands, task-defined executables, inconsistent patch metadata,
unbounded execution settings, and declared hidden-evidence leaks. Expected
control outcomes are defined by the runner, not supplied by task data.

The dataset limit is 64 MiB and 10,000 tasks; task text is limited to 32 KiB and
each patch to 2 MiB. Execution allows at most five minutes and 1 MiB of combined
stdout/stderr. The authoritative limits are `TASK_SUCCESS_LIMITS` in
[`schema.ts`](../../benchmarks/task-success/schema.ts).

## Commit Drafts

[`generate-commit-drafts.ts`](../../benchmarks/task-success/generate-commit-drafts.ts)
scans single-parent commits, records parent/fix identities and a gold patch, and
retains exclusion counts. Its output is a `task-success-commit-draft`, not an
executable `TaskSuccessDataset`. The generator writes only under `/tmp` and
refuses to overwrite an existing file.

A draft leaves the wrong patch, deterministic judge, and contamination review
to a curator. Qualification accepts only a complete dataset with an explicit
cleanly applicable wrong patch and reviewed task text, patches, judge scope,
history, and hidden evidence. Generation never certifies a task.

## Isolation And Attestation

[`git-worktree.ts`](../../benchmarks/task-success/git-worktree.ts) creates an
independent disposable clone for each control. The runner fingerprints the
source checkout's HEAD, index, tracked files, and non-ignored untracked files;
clones with `--no-hardlinks --no-checkout`; removes the remote; rejects alternate
object stores and shallow state; and checks out the exact revision.

Only the selected gold or wrong source patch is applied. Pre-patch and no-op
controls retain unpatched base code. The Vitest policy prepares the same
runner-owned dependency alias before patch/change attestation in every control;
no task-selected installation or repository script runs. Before and after the judge, the runner records
the exact changed-path set and a full checkout snapshot. It rejects both
semantic changes and mutation-state changes during judging.

[`checkout-snapshot.ts`](../../benchmarks/task-success/checkout-snapshot.ts)
covers ignored/generated entries, directories, symlinks, file modes, and
content. Only the clone's top-level `.git` is excluded. Runner scratch paths
are outside the clone and separately removed. On completion the runner revokes
the active-clone capability, removes the clone, and checks that the source
fingerprint is unchanged. That fingerprint describes the actual operator checkout
HEAD, which may be newer than a task's historical base. It is not incorrectly
required to equal that base: the disposable clone is independently checked out
at the exact declared base revision.

## Judge Policies

### Scoped Node Tests

The policy `node-test-22.17.0-v1` requires exact Node `22.17.0` on a supported
non-Windows platform. A task supplies unique safe test paths whose set exactly
matches the declared scope. The runner chooses `process.execPath` and fixed
flags. No shell, task-selected executable, interpreter flags, or inherited
secret environment is accepted.

A runner-owned reporter consumes Node's structured test events and cross-checks
per-file and aggregate summaries, outer completions, terminal pairs, suite
failures, cancellations, load failures, exit status, and arithmetic invariants.
Zero-test, skipped-only, and todo-only runs are invalid evidence. The reporter
sends bounded JSON through a runner-owned descriptor separate from stdout and
stderr; missing, malformed, oversized, inconsistent, or runtime-mismatched
summaries fail closed.

The process runner counts and hashes stdout/stderr under a shared limit. It
uses a POSIX process group, timeout, TERM/KILL drain, and post-exit group
confirmation. Random checkout and HOME/TMP paths are normalized out of the
structured event digest. See
[`judges.ts`](../../benchmarks/task-success/judges.ts) and
[`process-runner.ts`](../../benchmarks/task-success/process-runner.ts).

### Hidden Vitest Tests

The active policy `vitest-4.1.12-node-22.17.0-v1` requires exact Vitest
`4.1.12` and Node `22.17.0` on a supported non-Windows platform. The
runner also checks the versions and fingerprints of the installed Vitest
runner and mocker packages. The Node-test policy remains unchanged.

Both recorded Vitest 4.1.9 curation runs can still be parsed and checked
against their original ledgers. Qualification accepts only the current
policy. Retention requires agreement between the dataset, report and
individual observations on which policy ran. To run the reviewed tests
on the new framework, use the [calibration replay](../howto/run-benchmarks.md#3-qualify-every-curated-task).

A judge has `kind: "vitest"`, that exact `policyId`, and `tests`: safe unique
`.test`/`.spec` labels ending in `.ts`, `.js`, `.mjs`, or `.cjs`, each with its
`content` and matching SHA-256. Limits are 16 files, 64 KiB per file and 256 KiB
combined. These are evaluator-owned code, not public task fields. Judge configuration cannot select an executable, process arguments, Vite
config/plugins, global setup files, or inherited environment values. The reviewed
test bodies are still executable operator-trusted code, not a sandboxed language.

Tests live in private scratch outside the clone and import historical modules
through `@task/`. `inject('taskRoot')` returns the disposable source root when a
filesystem fixture is needed. Repository Vitest/Vite config, setup files, package
scripts, environment files and inherited secrets are not loaded. One isolated
fork runs at a time; retries, repeats, concurrency, `.only` and expected-failure
inversion are not accepted as behavioral evidence.

Dependencies come from the installed, lockfile-pinned runner, not a fresh
installation of each historical lockfile. Before attestation the runner creates
a `node_modules` alias in the active disposable clone, with a clone-local Git
exclude; it refuses a checkout-supplied dependency directory or alias. This
supports native modules and historical `createRequire` calls. The alias is part
of checkout snapshots and is removed with the clone. This is dependency
provisioning, **not** a read-only mount or hostile-code sandbox.

A runner-owned reporter reconciles selected files, collected tests, completion
events, counts, framework reason and process exit. Missing/malformed summaries,
zero-test/skipped-only/todo-only files, collection/hook errors, interruption,
timeouts, output limits and checkout mutation are invalid evidence. A bounded
frame uses descriptor 3 rather than trusting console output. Runtime fingerprints
cover the framework files, lockfile and policy implementation; they are checked
before/after execution and must agree across controls. Retention revalidates the
summary and derives repeated-gold signatures from the actual observations.

See [`vitest-policy.ts`](../../benchmarks/task-success/vitest-policy.ts) and
[`vitest-judge.ts`](../../benchmarks/task-success/vitest-judge.ts). Like the original
judge, this policy is for operator-trusted code. It is not authorization to run
untrusted agent patches on the host.

### File Assertions

File assertions use AND semantics and support `exists`, `not-exists`,
`contains`, `not-contains`, `equals`, and `sha256`. Unsafe paths, symlinks,
non-regular files, invalid UTF-8, oversized files, and read races are invalid
evidence rather than ordinary assertion failures.

## Five-Control Matrix

| Control | Expected outcome | Preparation |
| --- | --- | --- |
| `prePatch` | fail | Untouched fresh base clone. |
| `gold` | pass | Exact gold patch. |
| `noOp` | fail | Second untouched fresh base clone. |
| `wrong` | fail | Explicit cleanly applicable wrong patch. |
| `repeatedGold` | pass with the same signature | New clone with the exact gold patch. |

The repeated signature includes outcome, reason, stable process status,
structured events/assertions, and pre-judge semantic checkout state. It excludes
duration, random paths, and raw output bytes. Control order and aggregation are
defined in
[`qualification-runner.ts`](../../benchmarks/task-success/qualification-runner.ts).

## Classification And Retained Evidence

Qualification reports use these dataset classifications and CLI exits:

| Classification | Exit | Meaning |
| --- | ---: | --- |
| `accepted` | 0 | Every control matched and repeated gold agreed. |
| `rejected` | 1 | Valid execution exposed a control mismatch or nondeterminism. |
| `input-invalid` | 2 | Schema, repository, patch, or preparation was invalid. |
| `indeterminate` | 3 | Judge/runtime/infrastructure produced no valid outcome. |
| `safety-violation` | 4 | Checkout/source preservation or cleanup failed. |

Judge-invalid controls remain in the report as indeterminate outcomes. They
are not filtered out or counted as agent successes/failures. A safety violation
stops the dataset immediately. Reports contain runtime/policy identities and
declare `trustedRepositoryOnly: true` and `hostileCodeSandbox: false`.

[`retained-qualification.ts`](../../benchmarks/task-success/retained-qualification.ts)
cross-checks source bytes and report identities. Its ledger records every
declared source task, including rejected, invalid, indeterminate, safety, and
unrun outcomes. If no task is accepted or any safety violation occurs, the
retention CLI writes the ledger and an abort manifest, writes no qualified
dataset, and exits nonzero. Successful retention still declares
`empiricalClaimMade: false`.

Commands and retention-specific exits are documented in
[Run Benchmarks](../howto/run-benchmarks.md#run-the-task-success-qualification-pipeline).
The implemented contracts can be checked from a source checkout under Node
`22.17.0` with:

```bash
npx vitest run tests/task-success-schema.test.ts tests/task-success-qualification.test.ts tests/task-success-retained-qualification.test.ts tests/task-success-vitest.test.ts
```

## Trust Boundary

This runner is for operator-trusted repositories. It is not a hostile-code
sandbox: evaluated code runs under the same host UID and can access external
paths or `/proc`, or deliberately detach beyond ordinary process-group
assumptions. Disposable clones and mutation checks do not provide OS isolation.

Task qualification supplies executable controls for experiments. It does not
authenticate artifact custody, demonstrate better coding-agent outcomes, or
authorize production behavior changes. Future work is maintained only in the
[roadmap](../ROADMAP.md). Related benchmark payload and promotion contracts are
described in [Validity-Aware Context](validity-aware-context.md).
