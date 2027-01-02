---
title: Quick-Start Tutorial
description: Install Spacefolding, ingest a project, and retrieve focused context.
last_updated: 2026-12-27
review_schedule: quarterly
owner: maintainers
doc_type: tutorial
---

# Quick-Start Tutorial

This tutorial gets Spacefolding running, indexes a project, and retrieves context for a coding task.

## What You Will Do

1. Start Spacefolding with Docker or local Node.js.
2. Download the default local embedding model.
3. Ingest the current project.
4. Retrieve focused context.
5. Inspect the running service.

## Prerequisites

- Docker with Compose and `openssl` for generating the HTTP token, or Node.js 20.19+ with npm.
- A checkout of this repository.

## Option A: Docker

On Linux the container cannot open its database on a fresh clone yet. Use
[Option B](#option-b-local-nodejs) there.

Clone and start the service:

```bash
git clone https://github.com/BColsey/spacefolding.git
cd spacefolding
cp .env.example .env
chmod 600 .env
printf 'SF_HTTP_TOKEN=%s\n' "$(openssl rand -hex 32)" >> .env
docker compose up --build
```

In another shell, verify the service:

```bash
docker compose exec spacefolding node dist/main.js health
```

Expected shape:

```json
{"status":"ok","chunks":0}
```

Download the default embedding model inside the container:

```bash
docker compose exec spacefolding node dist/main.js download-model
```

## Option B: Local Node.js

Use Node 22.17.0 for development and the full test suite. The SQLite
driver [added Node 26 binaries and retired Node 20 binaries](https://github.com/WiseLibs/better-sqlite3/releases/tag/v12.10.0).
On Node 20.19 or a platform without a matching binary, install the
[node-gyp prerequisites](https://github.com/nodejs/node-gyp#installation)
before running npm. On Linux these include Python, Make and a C++ compiler.

Install dependencies and build:

```bash
npm install
npm run build
```

Download the default embedding model:

```bash
node dist/main.js download-model
```

Check the local database:

```bash
node dist/main.js health
```

Expected shape:

```json
{"status":"ok","chunks":0}
```

## Ingest a Project

Use `ingest-project` for a codebase. It includes source, README files, docs, `.env.example`, common config files, and agent instruction files. Tests and benchmarks are skipped unless requested.

```bash
node dist/main.js ingest-project .
```

The output includes file counts, context file counts, chunk counts, and skipped files.
Re-running synchronizes that project's files, including deletions. Other projects
are preserved while the index stays under `MAX_CHUNKS`. For an older unscoped
index, back it up and follow [index ownership and rebuilding](../configuration.md#index-ownership-and-rebuilding).

## Retrieve Focused Context

Ask a task-shaped question:

```bash
node dist/main.js retrieve \
  --query "how does routing decide hot warm and cold context" \
  --mode focused
```

Expected shape:

```text
Query: how does routing decide hot warm and cold context
Intent: explain | Strategy: structural | Mode: focused | Tokens: ...

[WARM] ...
```

Use `--mode broad` when the task is ambiguous and `--mode exhaustive` when you want raw inspection up to the hard token limit.

## Enable the Web UI

Set `WEB_PORT` before serving:

```bash
WEB_PORT=8080 node dist/main.js serve
```

Open `http://127.0.0.1:8080` to inspect chunks and routing state.

Docker binds the web UI to localhost by default. To expose it on a LAN, start
Compose with `SPACEFOLDING_BIND_HOST=0.0.0.0 docker compose up --build`.

## Connect Claude Code

Once Spacefolding runs locally, configure it as an MCP server:

- [Claude Code integration](../integration-guide.md)
- [MCP tools reference](../reference/mcp-tools.md)

## Related Guides

- Read [how Spacefolding works](../concepts/how-spacefolding-works.md).
- Look up commands in the [CLI reference](../reference/cli.md).
- Tune providers in the [configuration reference](../configuration.md).
