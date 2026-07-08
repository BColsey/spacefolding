# Omnigraph-like Competitor Baseline — Capability Spec (no implementation)

> Purpose: a fair head-to-head reference for what an Omnigraph-class engine brings to
> coding-agent context, used to **design bakeoff questions** — NOT a build, NOT a clone.
> Capabilities verified against omnigraph.dev on 2026-07-08.

## Why a spec, not a clone

Spacefolding's defensible layer is **local coding-agent context + falsifiable evaluation**
(see [`../../CLAIMS.md`](../../CLAIMS.md) + [`../RESEARCH-HANDOFF.md`](../RESEARCH-HANDOFF.md)).
Omnigraph's center of gravity is a lakehouse-native typed-graph platform. We compare only
where the user outcome is coding-agent context quality, local time-to-value, and evaluation
trust — and concede every platform-parity dimension Spacefolding has never invested in.

## Capability bullets (capabilities only — no implementation)

| # | Capability | Omnigraph source | Bakeoff question it tests |
|---|---|---|---|
| 1 | Typed `.pg` node/edge schema with `@range/@check/@key/@index` → BTree / inverted / `ivf_flat` (vector) indexes | `/docs/schema` | typed-graph retrieval vs untyped adjacency |
| 2 | `.gq` `match`/traversal + BM25 + vector KNN + **RRF** hybrid search | `/docs/queries-search/queries` | retrieval fusion quality |
| 3 | Graph traversal over typed relationships (hop-bounded) | `/docs/queries-search/queries` | cross-file task localization |
| 4 | Git-style `branch` + snapshot-backed history | `/docs/getting-started/quickstart` | context freshness vs revision drift |
| 5 | Local-dir + `s3://` object-storage graphs + `omnigraph-server --cluster` | `/docs/getting-started/deployment` | operational burden at scale |
| 6 | AWS Cedar ABAC enforced in-engine (branch-scope today; per-row query authority **not yet implemented**) | `/docs/operations/policy` | access control — likely irrelevant for single-user local |

## Fair head-to-head questions

1. Does Spacefolding retrieve the right files **better** for code-edit tasks? *(existing arm: structural)*
2. Does typed graph traversal help on **cross-file** tasks? *(needs a new graph arm — see below)*
3. Does branch/history matter for coding-agent **context freshness**?
4. Does policy-aware retrieval matter for **local single-user** workflows? *(expected: no)*

## What Spacefolding can reuse (precision note for the implementer)

Spacefolding has **no typed graph engine**. The reusable substrate is:

- `dependencies(fromId, toId, type, weight)` — an **untyped** adjacency table
  (`src/storage/schema.ts`), with a heuristic 5-enum `DependencyType`
  (references / defines / summarizes / overrides / contains).
- `code_symbols` / `code_references` from the structural indexer.
- `multiHopExpand` BFS (`src/core/retriever.ts:300-327`), currently **excluded** from the
  benchmark harness (`Exclude<RetrievalStrategy,'graph'>`) with graph weight `0` in fusion.

So any "graph-traversal baseline" = **simulate-from-symbols** (promote the adjacency edges +
symbols into a typed traversal arm), **not** adapt an existing engine. There is no typed
schema, no query language, and no branch/revision column (dependencies are single-revision,
overwrite-in-place).

## Gate

A graph bakeoff arm is its **own substrate decision**. This spec scopes it; do not start the
build until the owner funds it. If a quick read is wanted first, run **only the existing
arms** (structural vs bm25 vs fts vs vector) with zero new code.
