---
title: Claude Code Integration
description: How to configure Spacefolding as an MCP server for Claude Code.
last_updated: 2026-12-27
review_schedule: quarterly
owner: maintainers
doc_type: howto
---

# Claude Code Integration

Use this guide to connect Claude Code to Spacefolding through the Model Context Protocol.

## Install from a checkout (recommended)

The package is not on npm yet. You need Node.js 20.19 or later, with 22.17 recommended.

```bash
git clone https://github.com/BColsey/spacefolding.git
cd spacefolding
npm ci
npm run build
```

Then, inside the project you want to search:

```bash
claude plugin install spacefolding --marketplace /path/to/spacefolding --scope local
```

Start Claude Code in that project. The plugin starts the server, indexes the project at
session start and updates the index when Claude edits a file. See the
[plugin README](../plugin/README.md) for what each part does and how to remove it.

Keep the checkout where it is, and use the Node major version that ran `npm ci`. The
SQLite module is built for one major version.

## Connect only the MCP server

To use the tools without the hooks, run this inside your project instead:

```bash
node /path/to/spacefolding/dist/main.js init
```

It downloads the embedding model into a cache that all projects share, and adds an entry
to `.mcp.json` with the full paths of your Node and of the checkout. Those paths fit this
machine only, so keep the file out of Git. Running it again keeps the entry's other settings,
such as `env`. It stops without changing anything if `.mcp.json` is damaged.

- `DB_PATH` defaults to `./data/spacefolding.db`, so each project has its own index.
- `MODEL_PATH` defaults to `${XDG_CACHE_HOME:-$HOME/.cache}/spacefolding/models`.
- Set `EMBEDDING_PROVIDER` to `none` in the entry's `env` to work without a model.

### Manual configuration (advanced)

You can also add Spacefolding without `init`, via `claude mcp add` or by
hand-editing `.mcp.json`:

```bash
claude mcp add spacefolding -- node /path/to/spacefolding/dist/main.js serve
```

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

To pre-fetch the model without `init` (e.g. for offline use or GPU priming), the
`download-model` subcommand is still available:

```bash
node dist/main.js download-model
```

## Docker Setup

Start the container:

```bash
docker compose up --build
```

Configure Claude Code to execute the server inside the running container:

```json
{
  "mcpServers": {
    "spacefolding": {
      "command": "docker",
      "args": [
        "compose",
        "-f",
        "/path/to/spacefolding/docker-compose.yml",
        "exec",
        "-T",
        "spacefolding",
        "node",
        "dist/main.js",
        "serve"
      ]
    }
  }
}
```

Download the local model inside the container:

```bash
docker compose exec spacefolding node dist/main.js download-model
```

## Recommended Agent Workflow

```mermaid
sequenceDiagram
  participant Claude
  participant Spacefolding
  Claude->>Spacefolding: get_context_for_task(task, rootPath)
  note over Spacefolding: empty index + allowed rootPath -> ingest project
  Spacefolding-->>Claude: ranked files + code from the best matches
  Claude->>Spacefolding: retrieve_context(query)
  Spacefolding-->>Claude: the same for a follow-up question
```

1. Use `get_context_for_task` as the one-call default. It ingests an allowed
   `rootPath` when the index is empty, then returns the matching files and code
   from the best matches.
2. Use `ingest` when you want explicit control over project or directory
   ingestion.
3. Use `retrieve_context` for focused follow-up context during implementation.
   Set `maxTokens`, up to about 8,000, when you need more code. Claude Code saves
   longer replies to a file instead of showing them.

The older tool names (`ingest_project`, `score_context`,
`explain_routing`, and others) remain callable as aliases via `CallTool` with
their original output shapes for backward compatibility; they are simply not
advertised in `ListTools`.

## First Tool Calls

One-call default:

```json
{
  "task": "Fix retrieval budget overflow in the focused pipeline",
  "rootPath": "/path/to/project",
  "strategy": "structural",
  "mode": "focused"
}
```

Explicit project ingest:

```json
{
  "mode": "project",
  "path": "/path/to/project",
  "includeDocs": true,
  "includeTests": false,
  "includeBenchmarks": false
}
```

Retrieve context:

```json
{
  "query": "how does routing decide hot warm and cold tiers",
  "mode": "focused",
  "strategy": "structural",
  "maxTokens": 8000
}
```

## Optional Web UI

Expose the web UI while serving MCP:

```bash
WEB_PORT=8080 WEB_HOST=127.0.0.1 node dist/main.js serve
```

Open `http://127.0.0.1:8080` to inspect chunks and routing state.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Claude Code cannot start the server. | Confirm the `args` path points to `dist/main.js` and run `npm run build`. |
| The model is missing. | Run `node dist/main.js download-model` or the Docker equivalent. |
| The database is empty. | Call `get_context_for_task` with an allowed `rootPath`, call `ingest` with `mode: "project"`, or run `node dist/main.js ingest-project /path/to/project`. |
| Docker command fails. | Confirm the container is running with `docker compose ps`. |
| Web UI is unreachable. | Set `WEB_PORT` and ensure `WEB_HOST=0.0.0.0` when accessing through Docker. |

## See Also

- [MCP tools reference](./reference/mcp-tools.md)
- [Configuration reference](./configuration.md)
- [Quick-start tutorial](./tutorials/quick-start.md)
