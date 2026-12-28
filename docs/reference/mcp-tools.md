---
title: MCP Tools Reference
description: Reference for Spacefolding MCP tool names, inputs, outputs, and common workflows.
last_updated: 2026-12-27
review_schedule: quarterly
owner: maintainers
doc_type: reference
---

# MCP Tools Reference

Spacefolding advertises **3 canonical MCP tools** (what `ListTools` returns) to keep the on-the-wire surface token-cheap. **Nine older tool names remain callable as aliases** for backward compatibility — each keeps its own dedicated handler with its original output shape; they are simply not advertised. Existing integrations that call `ingest_project`, `score_context`, `explain_routing`, etc. continue to work unchanged via `CallTool`.

The source of truth for tool schemas is `src/mcp/server.ts`.

## Tool Inventory

The 3 canonical (advertised) tools:

| Tool | Purpose |
| --- | --- |
| `get_context_for_task` | One-call default. Indexes `rootPath` first if nothing is indexed and the path is allowed, then returns the matching files and code from the best matches. |
| `retrieve_context` | The same search (structural / vector / text / graph) for a specific query, with an optional JSON reply for programs. |
| `ingest` | Index files. `mode: auto \| project \| directory`. Indexes a path tree inside the server's working directory or `SF_INGEST_ROOTS`. |

## Common Workflow

The default one-call flow uses `get_context_for_task`; explicit ingest + retrieve is shown for when you want separate steps.

```mermaid
sequenceDiagram
  participant Agent
  participant Spacefolding
  Agent->>Spacefolding: get_context_for_task(task, rootPath?)
  note over Spacefolding: empty index + allowed rootPath -> ingest project
  Spacefolding-->>Agent: ranked files + code from the best matches
```

Explicit-step alternative:

```mermaid
sequenceDiagram
  participant Agent
  participant Spacefolding
  Agent->>Spacefolding: ingest(path)
  Agent->>Spacefolding: retrieve_context(query, strategy, mode)
  Spacefolding-->>Agent: ranked files + code from the best matches
```

## get_context_for_task

The composite one-call default. If the index is empty:

- with an allowed `rootPath` (inside the server's working directory or `SF_INGEST_ROOTS`): ingests that project first, then retrieves;
- with no `rootPath`: returns an empty-index self-heal hint suggesting the canonical `ingest` tool;
- with any other `rootPath`: refused.

See [replies](#replies) for what comes back.

```json
{
  "task": "Fix retrieval budget overflow in the focused pipeline",
  "rootPath": "/path/to/project",
  "strategy": "structural",
  "mode": "focused"
}
```

| Parameter | Required | Default | Description |
| --- | --- | --- | --- |
| `task` | Yes | — | The task to gather context for (used as the retrieval query). String. |
| `rootPath` | No | — | Project root to ingest first if the index is empty. Must be inside the server's working directory or `SF_INGEST_ROOTS`. |
| `maxTokens` | No | Short reply | Ask for more code: a limit on estimated chunk content, including excerpts. Formatting and diagnostics are extra. |
| `strategy` | No | Adaptive | `structural`, `hybrid`, `vector`, `text`, or `graph`. |
| `mode` | No | `focused` | Retrieval selection mode: `focused`, `broad`, or `exhaustive`. |
| `topK` | No | Adaptive | Max retrieval candidates before selection and token budgeting. |
| `returnLimit` | No | `topK` | Max scored candidates to consider after retrieval and before token budgeting. |
| `maxHops` | No | Strategy-dependent | Max dependency-graph traversal hops (default `1` for `graph` strategy, `0` otherwise; disabled unless requested). |

## retrieve_context

Structural, vector and text retrieval for a specific query.

```json
{
  "query": "where does focused retrieval set target budgets",
  "strategy": "structural",
  "mode": "focused"
}
```

| Parameter | Required | Default | Description |
| --- | --- | --- | --- |
| `query` | Yes | — | Task-shaped search query. |
| `maxTokens` | No | Short reply | Ask for more code: a limit on estimated chunk content, including excerpts. Formatting and diagnostics are extra. With `format: json` the default is adaptive. |
| `strategy` | No | Adaptive | `structural`, `hybrid`, `vector`, `text`, or `graph`. (`structural` when code symbols are indexed, otherwise adaptive on embedding provider.) |
| `mode` | No | `focused` | `focused` (compact high-confidence), `broad` (more coverage), or `exhaustive` (legacy breadth). |
| `topK` | No | Adaptive | Retrieval candidates before selection. |
| `returnLimit` | No | `topK` | Scored candidates considered before budget fill. |
| `maxHops` | No | Strategy-dependent | Graph traversal hops (default `1` for `graph`, `0` otherwise; disabled unless requested). |
| `format` | No | `pack` | `pack` returns Markdown. `json` returns every field, for programs. |
| `response_format` | No | `detailed` | With `format: json`: `detailed` includes diagnostics. `concise` returns the ID, path, type, text, tier and display name per chunk. |

### Replies

Both retrieval tools return one text block and nothing else. Claude Code shows the
model `structuredContent` instead of the text when a reply has both, so earlier builds
delivered file names without code.

- **By default** the reply is Markdown of at most 8,000 characters: up to ten matching
  files in rank order, then code from the best matches, cut to fit.
- **With `maxTokens`** it is a full context pack within that limit, with the reason for
  each chunk and what was left out. Above about 8,000 tokens a pack can pass 50,000
  characters. Claude Code then saves it to a file and shows the model only the path.
- **With `format: json`** (`retrieve_context` only) it is JSON, for programs.

Detailed JSON uses `tier: "compressed"` for both excerpts and summaries.
`compressedFrom` identifies the indexed source. An excerpt can include a
`[…]` line on either side. Its symbol name comes from a visible indexed
signature when available. See [what fits in a pack](../concepts/retrieval-pipeline.md#what-fits-in-a-pack)
for the estimation rule and an example.

### Enforce a limit in an MCP client

If your client controls the text sent to the model, it can keep diagnostics
locally and send a compact list of path and text pairs. Request
`format: json` with `response_format: concise`, check that the call succeeded
and parse the JSON in the text block. Use its `chunks` array.

The following Python example tries each returned chunk in order. It counts
the exact serialized string after adding an entry, including escaped quotes,
newlines and paths. Supply the target tokenizer's ordinary text encoder,
such as `encoding.encode_ordinary` in [tiktoken](https://github.com/openai/tiktoken).

```python
import json

def fit_context(chunks, encode, limit):
    selected = []
    payload = None
    for chunk in chunks:
        item = [chunk.get("path") or chunk["id"], chunk["text"]]
        candidate = json.dumps(selected + [item], ensure_ascii=False, separators=(",", ":"))
        if len(encode(candidate)) <= limit:
            selected.append(item)
            payload = candidate
    return payload
```

Send the returned string as is. A large entry can be skipped even if it
ranks first. If the function returns `None` for a nonempty result, try
one more retrieval with a smaller `maxTokens`, for example half the first
request. Check that result against the **same** final limit. A smaller
request can fit more entries but lose relevant code. See the
[measured tradeoff](../../benchmarks/PACK-COVERAGE.md#what-survives-a-strict-client-limit).

Count the prompt, tools and message framing separately. This check only
bounds the returned string. It cannot constrain a host that forwards the
entire MCP result automatically.

## ingest

Indexes files. `mode` selects the behavior:

- `auto` (the default): index `path` as a project (via project-marker detection) or a plain directory.
- `project`: index a project tree — source plus README/docs, env examples, config, and agent instruction files.
- `directory`: bulk-index a directory tree (skips `node_modules`, `.git`, `dist`, `.next`, `.cache`, files that are not text, and [whatever Git ignores](../configuration.md#index-ownership-and-rebuilding)).

The path must be inside the server's working directory or a folder in `SF_INGEST_ROOTS`.
Other paths are refused, and so is a call that sends text to store.

```json
{
  "mode": "project",
  "path": "/path/to/project",
  "includeDocs": true,
  "includeTests": false,
  "includeBenchmarks": false
}
```

| Parameter | Required | Default | Description |
| --- | --- | --- | --- |
| `mode` | No | `auto` | `auto`, `project`, or `directory`. |
| `path` | Yes | — | Absolute path to ingest. |
| `type` | No | — | `directory` mode: sets one chunk type on all files except agent rule files such as `CLAUDE.md`. One of the [Chunk Types](#chunk-types) enum. |
| `includeDocs` | No | `true` | `project` mode: include `docs/**/*.md` and README files. |
| `includeTests` | No | `false` | `project` mode: include test/spec files and test directories. |
| `includeBenchmarks` | No | `false` | `project` mode: include benchmark directories. |

Project-marker detection (`auto` mode) treats a directory as a project root if it contains any of: `package.json`, `.git`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `pom.xml`, `tsconfig.json`, or `CLAUDE.md`.

## Legacy tool aliases

Ten names are registered in the legacy tool map and remain **fully callable via `CallTool`** — each has its own dedicated handler and preserves its pre-collapse output shape byte-for-byte, so existing integrations, scripts, and docs that reference them do not break. Nine of these are **legacy-only aliases** (not advertised in `ListTools`); the remaining one (`retrieve_context`) is also part of the 3-tool canonical surface advertised above.

| Legacy name | Maps to / behavior |
| --- | --- |
| `ingest_project` | Still callable; project ingest with `includeDocs` / `includeTests` / `includeBenchmarks`. Canonical equivalent: `ingest` with `mode: "project"`. |
| `ingest_directory` | Still callable; bulk directory ingest. Canonical equivalent: `ingest` with `mode: "directory"`. |
| `retrieve_context` | Still callable; **is** a canonical tool (also advertised). |
| `score_context` | Still callable; score + route chunks into hot/warm/cold. (No canonical fold.) |
| `explain_routing` | Still callable; per-chunk tier/score/reason explanation. (No canonical fold.) |
| `compress_context` | Still callable; compress specified chunks into a structured summary. (No canonical fold — keep using the alias.) |
| `iterative_retrieve` | Still callable; multi-round retrieval with query expansion. (No canonical fold — keep using the alias.) |
| `update_context_graph` | Still callable; add/remove dependency links. (No canonical fold — keep using the alias.) |
| `list_context` | Still callable; show ingested chunk counts, token totals, per-file breakdown. (No canonical fold — keep using the alias.) |
| `delete_context` | Still callable; delete chunks by ID. (No canonical fold — keep using the alias.) |

The empty-index self-heal hint (returned by `retrieve_context` / `get_context_for_task` against an empty index) now suggests the canonical `ingest` tool.

## Chunk Types

Spacefolding detects the type of each file, but never `summary` or `background`. In
`directory` mode, `type` sets one of these values on all files except agent rule files:

| Type | Use |
| --- | --- |
| `constraint` | Hard requirements and rules. |
| `instruction` | Instructions, such as sections of agent rule files. |
| `code` | Source code. |
| `diff` | Git diffs and patches. |
| `log` | Error logs and command output. |
| `reference` | Documentation and API references. |
| `summary` | Summaries. |
| `background` | General project context. |
| `fact` | General factual context. |
