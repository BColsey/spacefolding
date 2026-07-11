# Spacefolding Concept Validity vs. Omnigraph

> **Date:** 2026-07-06 · **Status:** historical decision input, superseded by
> [`current-roadmap.md`](current-roadmap.md) · **Purpose:** decide whether
> Spacefolding is still a valid concept after comparing it to Omnigraph's public
> docs, and define the smallest evidence-gathering path before more build-out.

## 1. Honest Verdict

**Spacefolding is valid only if it is positioned narrowly: a local-first
code-repo context engine plus falsifiable evaluation harness for coding agents.**

It is **not** valid as a broad graph/state platform competitor to Omnigraph.
Omnigraph's documented center of gravity is a lakehouse-native graph engine for
context assembly and agent coordination: typed graph schemas, query language,
branching/history, multimodal search, object-storage deployment, clusters, and
Cedar policy. Competing directly there would turn Spacefolding into a weaker,
narrower graph database.

The defensible Spacefolding idea is different:

- put the right code files/symbols/snippets in front of a coding agent quickly,
  locally, and with low operational burden;
- measure whether context-management claims actually hold on commit-derived code
  tasks;
- publish scoped, falsifiable results rather than broad platform claims.

The concept is therefore valid as a **coding-agent context/evaluation layer**,
not as a **general agent state/graph substrate**.

## 2. What Omnigraph Changes

Omnigraph raises the bar for any claim that Spacefolding is "the graph for agent
context." Its public docs describe:

- a graph engine built for context assembly and agent operational state;
- typed `.pg` node/edge schemas with constraints, indexes, vectors, and embedding
  metadata;
- `.gq` queries with match/traversal plus search functions such as nearest, BM25,
  and RRF;
- branch/create/load/merge workflows across the whole graph;
- local directory and `s3://` object-storage backed graphs/clusters;
- Cedar ABAC enforced in-engine for graph actions.

That means Spacefolding should stop chasing platform-parity features such as
typed graph DSLs, cluster serving, branch/merge state management, Cedar-style
enterprise policy, and multimodal lakehouse storage unless a benchmark proves
one of those features improves the coding-agent task.

## 3. Decision Matrix

| Dimension | Better default | Why |
|---|---|---|
| Immediate local repo context for coding agents | Spacefolding | Already built around source files, symbols, MCP, and low-friction local use. |
| Falsifiable evaluation of context claims | Spacefolding | Claim manifests, commit-derived tasks, realism gates, paired CIs, ablations. |
| General graph/state platform | Omnigraph | Typed schema, query language, branching/history, object storage, clusters. |
| Enterprise access control | Omnigraph | Cedar policy and actor/audit model are first-class. |
| Multimodal / lakehouse context assembly | Omnigraph | Lance/object-storage architecture and general graph model fit this better. |
| Coding-agent workflow integration | Spacefolding | CLI/MCP/invisible-plugin path is narrower and easier to adopt locally. |
| Long-term shared agent coordination | Omnigraph | Branches, commits, merge, server, and cluster model are closer to that job. |

**Do not compete directly** on graph infrastructure, schema/query language,
cluster deployment, object-storage scale, enterprise policy, or general
coordination. Compare only where the user outcome is coding-agent context quality,
local time-to-value, and evaluation trust.

## 4. Next Steps

### Step 1 — Freeze The Positioning Claim

Write one short positioning statement and reject any feature that does not serve
it:

> Spacefolding is a local-first codebase context and evaluation layer for coding
> agents. It optimizes and tests what context to give an agent before it edits.

**Gate:** the README, research handoff, and future plans must stop implying a
general graph platform.  
**Stop criterion:** if the target claim requires typed graph schema, cluster
serving, branch/merge state, or enterprise policy to be credible, the project is
trying to become Omnigraph and should pause.

### Step 2 — Build An Omnigraph-Like Baseline Spec, Not A Clone

Define a competitor baseline as capabilities, not implementation:

- typed graph entities and edges;
- BM25/vector/RRF-style retrieval;
- graph traversal over typed relationships;
- branch-aware state;
- server/object-storage deployment;
- policy-aware access.

For the first pass, implement no new engine. Use the spec to design fair
head-to-head questions:

- Can Spacefolding retrieve the right files better for code-edit tasks?
- Does typed graph traversal help on cross-file tasks?
- Does branch/history matter for coding-agent context freshness?
- Does policy-aware retrieval matter for local single-user workflows?

**Gate:** every comparison maps to an existing benchmark or one minimal new
benchmark.  
**Stop criterion:** if the baseline work becomes "build our own Omnigraph," stop
and switch to a documented comparison only.

### Step 3 — Run A Context Assembly Bakeoff

Use the existing harness where possible:

- same repos: django, typescript, rust;
- same commit-derived tasks;
- same embedding regime and token budget;
- same retrieval depth and paired-bootstrap reporting;
- same positive control discipline.

Compare:

- Spacefolding structural retrieval;
- best lexical baseline already in the harness, especially BM25F;
- an Omnigraph-like graph baseline where typed edges/traversal are simulated from
  repo symbols and dependencies;
- optional "agent reads grep/BM25 output" baseline for operational realism.

Metrics:

- Recall@10 and Hits@1;
- tokens to first correct file;
- query latency;
- index/build time;
- setup complexity;
- reproducibility cost.

**Gate:** Spacefolding must show either a statistically defensible task-quality
win, or equivalent quality with materially lower local operational burden.  
**Stop criterion:** if Spacefolding loses on repo-local coding tasks and has no
cost/UX advantage, stop engine work and keep only the evaluation harness.

### Step 4 — Validate End-To-End Agent Utility

Retrieval-localization is not enough to prove product value. Add a small
task-success verifier before making stronger claims:

- choose 20-40 commit-derived tasks where the patch can be judged automatically;
- feed agents context from each retrieval condition under the same token budget;
- measure pass/fail, patch locality, unnecessary edits, and time/cost;
- keep retrieval metrics as diagnostics, not the final product claim.

**Gate:** context improvements must translate into better task success or lower
cost at equal success.  
**Stop criterion:** if retrieval gains do not improve edit success, position
Spacefolding as a research harness and diagnostic tool, not an agent-performance
product.

### Step 5 — Prototype Only One Omnigraph-Inspired Delta

Pick the single highest-risk feature that might invalidate the current design:

1. typed graph queries over repo symbols;
2. branch-aware context snapshots;
3. policy-aware retrieval;
4. richer graph traversal for cross-file tasks.

Recommended first prototype: **branch-aware context snapshots**, because it is
closest to coding-agent workflow and least likely to become a full graph DSL.

**Gate:** prototype behind an experimental flag and benchmark before/after.  
**Rollback:** delete the prototype if it adds complexity without improving task
success, retrieval quality, freshness, or explainability.

### Step 6 — Decide: Keep, Pivot, Or Stop

After the bakeoff and one prototype, write a decision memo:

- **Keep:** Spacefolding wins repo-local coding-agent outcomes or trust/UX enough
  to justify continued work.
- **Narrow:** Spacefolding becomes an evaluation/claim lab that can test engines
  like Omnigraph rather than compete with them.
- **Integrate:** Spacefolding becomes a repo-code adapter/eval layer that could
  sit on top of Omnigraph storage.
- **Stop:** no measurable retrieval, task-success, UX, or evaluation advantage.

Required evidence for "Keep":

- at least one statistically defended win;
- at least one failed hypothesis documented honestly;
- a cost estimate versus the Omnigraph-like baseline;
- a clear non-goal list that prevents platform creep.

## 5. Concept Validity Tests

| Claim | Valid if... | Invalid if... |
|---|---|---|
| Spacefolding is useful for coding agents | It improves file localization, edit success, or cost under local workflows. | It only duplicates generic graph search. |
| Spacefolding is differentiated | Its evaluation harness or local code workflow is something Omnigraph users would still need. | Differentiation depends on weaker versions of Omnigraph platform features. |
| Spacefolding should keep building engine features | New features move benchmark/task-success metrics. | New features are parity checkboxes against Omnigraph. |
| Spacefolding should publish research | Claims are pre-registered, scoped, and backed by realism gates. | Results require broad claims like "better context engine" without task-level proof. |

## 6. Immediate Recommended Work

1. Finish the LLMLingua v1 cross-compressor replication already planned, because
   it strengthens Paper #2 regardless of product positioning.
2. Write a short `CLAIMS.md` index of completed and pending claim manifests.
3. Draft the task-success verifier plan as a separate high-cost substrate decision.
4. Define the Omnigraph-like baseline spec in one page, with no implementation.
5. Run one retrieval bakeoff that includes BM25F, Spacefolding structural, and the
   minimum graph-traversal baseline.

If those steps do not produce a sharper, measurable advantage, do not expand the
engine. Keep the meta-evaluation program and stop chasing platform scope.

## 7. Sources Checked

- Omnigraph overview: https://www.omnigraph.dev/docs
- Omnigraph schema language: https://www.omnigraph.dev/docs/schema
- Omnigraph query language: https://www.omnigraph.dev/docs/queries-search/queries
- Omnigraph quickstart / branch workflow: https://www.omnigraph.dev/docs/getting-started/quickstart
- Omnigraph deployment: https://www.omnigraph.dev/docs/getting-started/deployment
- Omnigraph Cedar policy: https://www.omnigraph.dev/docs/operations/policy
- Spacefolding research handoff: `docs/RESEARCH-HANDOFF.md`
- Spacefolding frozen retrieval claim: `benchmarks/FROZEN-CLAIM.md`
- Spacefolding compression claim: `benchmarks/COMPRESSION-CLAIM.md`
