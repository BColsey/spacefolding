# Spacefolding — Claude Code Integration

> **The local-first context-engineering engine for coding agents.**

Spacefolding is an MCP server that manages context for coding agents. It ingests, scores, routes, and compresses context into three tiers: hot (verbatim), warm (compressed), cold (kept in the index only). Includes hybrid RAG retrieval (vector + FTS5 + graph) and auto-chunking for oversized files.

## Quick Setup

```json
{
  "mcpServers": {
    "spacefolding": {
      "command": "node",
      "args": ["/path/to/spacefolding/dist/main.js", "serve"],
      "env": {
        "DB_PATH": "/path/to/spacefolding/data/spacefolding.db",
        "MODEL_PATH": "/path/to/spacefolding/data/models"
      }
    }
  }
}
```

First-time: run `node dist/main.js download-model` to get the embedding model.

📖 **Full integration guide:** [docs/integration-guide.md](docs/integration-guide.md)
⚙️ **Configuration:** [docs/configuration.md](docs/configuration.md)

## Tool Summary

Spacefolding advertises **3 canonical tools** (token-efficient surface). Nine older tool names (`ingest_project`, `score_context`, `explain_routing`, etc.) remain callable as aliases via `CallTool` for backward compatibility — each keeps its own handler and original output shape, they are just not advertised in `ListTools`.

| Tool | What it does |
|------|-------------|
| `get_context_for_task` | **One-call default.** Ensures the index is populated (ingests `rootPath` if empty + allowed), then retrieves + packs task context into the token budget |
| `retrieve_context` | **Hybrid RAG retrieval** — vector + FTS5 + graph, with token budget. Optional `explain` / `score` flags fold routing explanation and hot/warm/cold scoring into the response |
| `ingest` | **Index files** — `mode: auto \| project \| directory`. Indexes a path tree inside the working directory or `SF_INGEST_ROOTS` |

## Recommended Flow

```
1. get_context_for_task(task, rootPath?)  # one-call default; auto-ingests if index empty, then retrieves+packs
2. retrieve_context(query, ...)            # explicit hybrid RAG with token budget
                                           # in Claude Code pass format="pack", maxTokens=8000: other replies show no code there yet
3. ingest(...)                             # explicit ingest: project or directory path
```

Alias migration cheatsheet: `ingest_project`/`ingest_directory` → `ingest` (project/directory); `score_context` → `retrieve_context` with `score: true`; `explain_routing` → `retrieve_context` with `explain: true`; `compress_context`, `iterative_retrieve`, `update_context_graph`, `list_context`, `delete_context` keep their dedicated behavior (call by legacy name).
