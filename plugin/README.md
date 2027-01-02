# Spacefolding — Claude Code Plugin

> **Local codebase context engine for coding agents.** Fold infinite context space into what fits in your prompt window.

This plugin adds the [Spacefolding](https://github.com/BColsey/spacefolding) MCP server and its hooks to Claude Code, so your repo is **indexed automatically** and the index is **kept fresh** as you edit — with zero manual tool calls.

The MCP server is the **engine**. This plugin starts it and adds the hooks that drive it from a real session.

## What it does

- **MCP server**: gives Claude `get_context_for_task`, `retrieve_context` and `ingest`.
- **SessionStart** (`startup|resume|clear`): on a fresh session, auto-indexes the project (or notes that an index exists) and tells Claude which tools to call.
- **PostToolUse** (`Edit|Write`): re-indexes the one edited file within seconds via Spacefolding's chunk-preserving re-ingest. Chunk keys stay aligned with the watcher, so edits update in place.
- **PreCompact** (`manual|auto`): re-injects an index-state note after compaction, so awareness survives.
- **Skill** (`retrieve-context`): teaches Claude when to pull task context from the index instead of grepping.

## Install

The package is not on npm yet, so install from a checkout. You need Node.js 20.19 or
later, with 22.17 recommended.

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

- Keep the checkout where it is. The plugin runs `dist/main.js` from it.
- `node` must be the same major version that ran `npm ci`, because the SQLite module is
  built for one. After changing Node, run `npm ci` again.
- The first index downloads an embedding model of about 130 MB. Start Claude Code with
  `EMBEDDING_PROVIDER=none` to work without a model.
- To remove it: `claude plugin uninstall spacefolding --scope local` and
  `claude plugin marketplace remove spacefolding`, then delete `data/spacefolding.db`
  in your project.

## Security model — `SF_INGEST_ROOTS`

Spacefolding **never** indexes paths outside an explicit allowlist. This is the trust boundary, enforced by every hook:

- The process working directory (cwd) is **always** allowed — the frictionless local default is "index the repo you launched from."
- Add more roots with the `SF_INGEST_ROOTS` environment variable (colon-separated, relative entries resolve against cwd):
  ```bash
  export SF_INGEST_ROOTS="/Users/me/monorepo:/Users/me/shared-libs"
  ```

A `PostToolUse` edit to a file outside the roots is logged and **skipped** — it never reaches the index. Symlinks are never followed. `node_modules`, `.git`, and `dist` are always ignored, along with binary files, `.env` files, private keys and whatever your `.gitignore` excludes.

## Configuration

| Env var | Default | Purpose |
|---------|---------|---------|
| `DB_PATH` | `./data/spacefolding.db` | Per-project SQLite index location |
| `SF_INGEST_ROOTS` | (cwd only) | Additional allowed ingest roots |
| `SF_SESSION_START_MAX_FILES` | `20000` | Above this, SessionStart skips bulk auto-index |
| `EMBEDDING_PROVIDER` | `local` | `local` (a small model), `none` (no model), `gpu` or `deterministic` (for tests) |

See the [full configuration guide](https://github.com/BColsey/spacefolding/blob/main/docs/configuration.md).

## How retrieval works

The `retrieve-context` skill defaults to **task-scoped** retrieval:

```
get_context_for_task("fix the off-by-one in the budget allocator")
```

This plans the query, runs **hybrid retrieval** and returns the matching files in rank order with code from the best matches, in at most 8,000 characters. For an explicit query, use `retrieve_context({ query: "..." })` directly.

## License

SEE LICENSE IN [LICENSE](https://github.com/BColsey/spacefolding/blob/main/LICENSE).
