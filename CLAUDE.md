# Spacefolding — Claude Code Integration

> **The local-first context-engineering engine for coding agents.**

Spacefolding is an MCP server that manages context for coding agents. It ingests, scores, routes, and compresses context into three tiers: hot (verbatim), warm (compressed), cold (kept in the index only). Includes hybrid RAG retrieval (vector + FTS5 + graph) and auto-chunking for oversized files.

## Quick Setup

```json
{
  "mcpServers": {
    "spacefolding": {
      "command": "node",
      "args": ["/path/to/spacefolding/dist/main.js", "serve"]
    }
  }
}
```

First-time: run `node dist/main.js download-model` to get the embedding model.

📖 **Full integration guide:** [docs/integration-guide.md](docs/integration-guide.md)
⚙️ **Configuration:** [docs/configuration.md](docs/configuration.md)

## Tool Summary

| Tool | What it does |
|------|-------------|
| `get_context_for_task` | **Start here.** Returns the files a task is about, in rank order, and code from the best matches. If nothing is indexed yet, pass `rootPath` to index that project first |
| `retrieve_context` | The same search for a specific query, with an optional JSON reply for programs |
| `ingest` | Index a project or folder inside the working directory or `SF_INGEST_ROOTS` |

Replies stay under 8,000 characters. Set `maxTokens` for more code, up to about 8,000
tokens: Claude Code saves longer replies to a file instead of showing them.

## When to use it

Use it when you do not know where to look: which files an issue touches, how a feature
works, where a behaviour is implemented. For an exact name, string or path, plain text
search is faster. The index can lag behind the disk, so read a file before you edit it.
