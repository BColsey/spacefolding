---
title: Configuration Reference
description: Environment variables, providers, retrieval defaults, routing weights, Docker, and web UI settings for Spacefolding.
last_updated: 2026-12-27
review_schedule: quarterly
owner: maintainers
doc_type: reference
---

# Configuration Reference

Spacefolding is configured with environment variables. The default Docker setup reads `.env` and persists data under `./data`.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `production` in Docker | Node runtime environment. |
| `DB_PATH` | `./data/spacefolding.db` | SQLite database path. |
| `MODEL_PATH` | `$XDG_CACHE_HOME/spacefolding/models` (or `$HOME/.cache/spacefolding/models`); `/app/data/models` in Docker | Shared local lookup and downloaded-model cache directory. |
| `EMBEDDING_PROVIDER` | `local` | `local`, `gpu`, `none` or `deterministic`. Any other value is an error. |
| `EMBEDDING_MODEL` | `Xenova/bge-small-en-v1.5` | HuggingFace model ID for local (transformers.js/ONNX) embeddings. Lightweight general-English fallback. |
| `GPU_EMBEDDING_MODEL` | `Salesforce/SFR-Embedding-Code-400M_R` | Sentence-transformer model for the `gpu` provider. Defaults to a code-specific model; accepts any sentence-transformers model id. |
| `GPU_EMBEDDING_DEVICE` | `cuda` | PyTorch device for GPU embeddings. |
| `GPU_EMBEDDING_SEED` | unset | Best-effort determinism seed (`torch`/`cuda`/`cudnn`) for the `gpu` provider. Narrows but does not eliminate run-to-run variance; publishable numbers need mean ± CI over seeded runs. |
| `PYTHON_PATH` | `python3` | Python executable for GPU embeddings and LLMLingua. |
| `PYTHON` | `python3` | Python executable for structural-index subprocesses. |
| `RERANKER_PROVIDER` | unset (off) | Optional second-stage reranker applied to the fused top-20: `deterministic` (keyword overlap) or `cross-encoder`. Off by default since 2026-12-04: the keyword-overlap reranker measurably degrades ranking wherever it runs (with the `local` bge-small model on the frozen self-corpus, `structural` Hits@1 0.053 with it vs 0.316 without; deterministic `text` recall@10 0.632 vs 0.851) and is unreachable for `structural` on deterministic embeddings. Unrecognised values are ignored with a warning. |
| `RERANKER_MODEL` | `Xenova/bge-reranker-v2-m3` (cache only) | For `cross-encoder`, set an explicit single-logit checkpoint to allow a download. See [local reranking](#local-reranking). |
| `COMPRESSION_PROVIDER` | `deterministic` | `deterministic`, `local`, `llm`, or `llmlingua`. |
| `COMPRESSION_MODEL` | `Xenova/bge-small-en-v1.5` | The legacy value is an embedder. For generation, set a [local compression](#local-compression) model explicitly. |
| `LLM_COMPRESSION_ENDPOINT` | unset | OpenAI-compatible chat completions endpoint. |
| `LLM_COMPRESSION_API_KEY` | unset | API key for LLM compression. |
| `LLM_COMPRESSION_MODEL` | unset | Model name for LLM compression. |
| `LLM_COMPRESSION_MAX_TOKENS` | `500` | Max response tokens for LLM compression. |
| `LLM_COMPRESSION_HEADERS` | unset | JSON object of extra request headers. |
| `LLMLINGUA_MODEL` | `microsoft/llmlingua-2-xlm-roberta-large-meetingbank` | LLMLingua model ID. |
| `LLMLINGUA_USE_V2` | `true` | Use LLMLingua-2 token-classifier mode. Set `false` with a v1 causal-LM `LLMLINGUA_MODEL` for v1-family replication. |
| `LLMLINGUA_RATE` | `0.5` | Target token compression rate. |
| `LLMLINGUA_RPC_TIMEOUT_MS` | `300000` | Per-request timeout for the LLMLingua Python sidecar. |
| `CHUNK_MAX_TOKENS` | `2000` | Positive integer. Target size of a child in estimated content tokens before overlap. |
| `CHUNK_OVERLAP_TOKENS` | `200` | Nonnegative integer. Prefix a child with up to this much of its predecessor and a clipping marker. Use `0` to disable overlap. |
| `CHUNK_STRATEGY` | `auto` | `auto`, `recursive`, `code`, or `markdown`. |
| `CHUNK_TREE_SITTER` | unset | Set to `1` for tree-sitter-backed code chunking when available. |
| `SPACEFOLDING_DISABLE_AST_SUBPROCESS` | unset | Set to `1` to disable AST subprocess indexing. |
| `SF_SESSION_START_MAX_FILES` | `20000` | Projects larger than this skip bulk auto-indexing in the `session-start` hook; call the `ingest` tool, or run `ingest-project`. |
| `WEB_PORT` | `0` | Web UI port. `0` disables the web UI. |
| `WEB_HOST` | `127.0.0.1` | Web UI bind address. Non-loopback binding requires `SF_HTTP_TOKEN`. |
| `SPACEFOLDING_BIND_HOST` | `127.0.0.1` in Compose | Host interface for Docker-published ports. Set `0.0.0.0` only when you intentionally want LAN exposure. |
| `TRANSPORT` | `stdio` | MCP transport: `stdio` or `sse`. |
| `PORT` | `3000` | SSE transport port. |
| `SSE_HOST` | `127.0.0.1` | SSE bind address. Non-loopback binding requires `SF_HTTP_TOKEN`. |
| `SF_HTTP_TOKEN` | unset | Shared HTTP bearer token; also the inspector's Basic-auth password for username `spacefolding`. Required for non-loopback binds. Never put it in a URL. |
| `SF_HTTP_ALLOWED_HOSTS` | unset | Comma-separated additional HTTP hostnames, without ports. Loopback IPs and `localhost` are always accepted. |
| `MAX_CHUNKS` | `100000` | Positive decimal integer. Ingestion evicts the oldest unlinked chunks first. Linked chunks and the current insert can keep the count above this target. Invalid values stop ingestion before writes. |
| `SF_INGEST_ROOTS` | unset | Colon-separated absolute paths the ingest tools may read from, in addition to the working directory. Security boundary — see [Security: ingest-root allowlist](#security-ingest-root-allowlist). |

## Security: ingest-root allowlist

The ingest entry points (`ingest_project`, `ingest_directory`, and the `ingest` /
`ingest-project` CLI commands) only read from an explicit set of **allowed roots**.
This prevents an agent (or injected context) from ingesting arbitrary absolute
paths such as `~/.ssh` or `/etc`.

Allowed roots:

1. The process working directory (always — the frictionless local default is
   "ingest the repo you launched from").
2. Any colon-separated path in `SF_INGEST_ROOTS` (relative entries resolve against
   the working directory).

The check resolves symlinks (`realpath`) and rejects `..` traversal, so a link or
relative path that escapes every root is still refused. To index a directory
outside the working tree, add it explicitly:

```sh
export SF_INGEST_ROOTS=/path/to/other/repo
```

Denials exit non-zero (CLI, exit code 2) or return an `isError` response naming the
allowed roots (MCP). The orchestrator itself remains a trusted internal API and is
not re-checked by this boundary.

## Index ownership and rebuilding

Opening or importing a database upgrades it to SQLite schema version 7 in
one transaction. The new index narrows duplicate checks by path and content
hash. It leaves chunk IDs, stored text and the version 6 JSON export format
unchanged. On upgrade from versions 5 and 6, Spacefolding also checks the
full-text index against the stored text and rebuilds it if a legacy import
left stale entries. Allow time and disk space on first open. Older versions of
Spacefolding can overwrite the schema version. Before rolling back, stop
writers and restore a backup made with the earlier build.

File updates prepare the replacement outside SQLite, including every section
of an instruction file. A single transaction checks the previous version
and publishes the chunks and their links. If another process changed the
source, reread the current file before retrying. Embeddings and symbols
are computed separately and checked against the stored source before use.

Retrieval uses the current packer immediately, including for an existing index.
The splitter and file classifier run at ingestion. Unchanged files can reuse
their old chunks even after these rules change. Supported programming
languages now identify code even in a file without a typical keyword, such
as a Python constants module. To update all existing boundaries and types,
ingest into a fresh database. Keep the original if it holds notes that an
earlier build saved. This build cannot save new ones.

```sh
node dist/main.js --db ./data/rebuilt.db ingest-project .
node dist/main.js --db ./data/rebuilt.db retrieve --query "where does fillBudget run" --format pack
```

In this repository, the root `.gitignore` excludes the benchmark checkouts
under `corpora/`. A successful root sync can remove files previously indexed
from there as part of Spacefolding. To search a benchmark project, ingest
its own directory as the project root. A separate database keeps those
results out of Spacefolding queries. Other projects can use the name
`corpora` without any special handling.

Project ingestion synchronizes current files within a canonical project root.
Changed files replace old chunk trees; removed or newly excluded files leave the
index. If any files/directories are unreadable, missing-file cleanup is withheld
rather than treating unreadability as deletion. Scan cleanup preserves rows added
or changed after that scan began. Per-file writes are not an OS-level transaction
with the source tree: serialize writers for the same file/root rather than running
overlapping scans/hooks/watchers that update the same file.

Initial project ingestion, watcher updates and edit hooks apply file filters
relative to the project root. A parent directory named `tests` or an
unrelated symlink in the launch directory has no effect. Scans skip symlinks
and special files such as named pipes. If a link replaces a file or its
parent between enumeration and reading, rerun the scan after the tree settles.

On POSIX systems, rename files and subdirectories that contain a literal
backslash before indexing them. The index uses both slash styles as path
separators, so \`src\\value.ts\` would overwrite \`src/value.ts\`. Scans, edit
hooks and watcher events exclude those ambiguous names. After upgrading,
rescan the project to restore any affected entries from the source tree.

Project selection supports nested `.gitignore` files and negation. For
example, `src/**.ts` matches TypeScript files directly under `src`, while
`src/**/*.ts` also matches subdirectories. Bracket patterns such as
`log[0-9].ts` and `log[[:digit:]].ts` match a single digit. An unclosed
bracket or a final unpaired backslash makes that rule ineffective. Leading
spaces and escaped trailing spaces are literal. A nested rule cannot
re-include an excluded parent. The scanner reads rules once per directory
per walk. See Git's [pattern format](https://git-scm.com/docs/gitignore#_pattern_format).
The rules come from the Git root, so they also apply when you index a subfolder. An
ignored folder is indexed only if you name it, and then only its own rules count.
`.git/info/exclude` applies too, except in a linked worktree. Git's global excludes do
not. A nested repository follows its own rules. A file that matches a rule is left out
even if Git tracks it. If you index an ignored folder by name into a project's index,
the next `ingest-project` of that project removes it again.

`ingest`, `ingest-project`, `watch`, the hooks and the MCP tools all follow these rules.
They also leave out `.env` files, private keys and files with common credential names
such as `.npmrc`, even if Git tracks them. Templates such as `.env.example` stay.

If the scanner cannot read a regular `.gitignore`, it skips that directory
and its descendants. Other directories can still update. The scan reports
one skip per unreadable rule file and keeps existing entries until cleanup
can run safely. Restore read access and rerun `ingest-project`.

Use `--include-tests`, `--include-benchmarks` and `--no-docs` to control
the file categories. The index persists each project's selection for edit
hooks. Use the same overrides when starting the watcher.

Old indexes may contain relative file paths without project ownership. They are
not safe to assign automatically. Back up the database while Spacefolding is
stopped. Prefer a fresh database and re-ingest.
Only if **all** unscoped relative file chunks belong to one known project, assert
that ownership explicitly:

```sh
node dist/main.js --db ./data/spacefolding.db ingest-project . --adopt-legacy-files
```

The flag assigns all such legacy file chunks to this root in one transaction.
If another writer changes the legacy files during the directory walk, adoption
stops without assigning any of them. Check ownership before retrying. After
adoption, synchronization proceeds file by file.
Do not use it on an index mixing unidentified projects. MCP ingestion deliberately
does not offer automatic adoption. Absolute-path items and text that an earlier
build stored without reading a file are not adopted. Fresh CLI/MCP filesystem
ingestion receives project ownership.

Vector search requires matching model/encoding identities and dimensions, with a
complete backfill. After switching provider/model, or upgrading from an older
identity format, run:

```sh
EMBEDDING_PROVIDER=local node dist/main.js backfill-embeddings
```

Hybrid retrieval can fall back to lexical/structural results with a diagnostic;
vector-only retrieval fails explicitly until repaired. Changing weights in place
under an unchanged model ID requires an explicit rebuild; model names do not
certify checkpoint bytes.

## Embedding Providers

> **Highest-quality local-first path:** set `EMBEDDING_PROVIDER=gpu` with the default
> code-specific model (`Salesforce/SFR-Embedding-Code-400M_R`). It runs locally via a
> Python `sentence-transformers` sidecar — on CUDA when available, or on CPU with
> `GPU_EMBEDDING_DEVICE=cpu` (the default code model is small enough to be CPU-feasible).
> The `local` provider's `Xenova/bge-small-en-v1.5` is the lightweight, in-process ONNX
> fallback (general English, no Python required) used when you want zero extra
> dependencies.
>
> **Quality evidence limitation:** historical retrieval comparisons were specific
> to the `gpu` SFR code-model regime, not the default local BGE model. Their missing
> raw artifacts are not certified by current tests or claim-registry validation.
> Successful local-model inference proves functionality, not comparative quality.
> Re-establish any quality advantage with retained, configuration-matched evidence. See
> [`benchmarks/MODEL-VERIFICATION.md`](../benchmarks/MODEL-VERIFICATION.md),
> [`benchmarks/FROZEN-CLAIM.md`](../benchmarks/FROZEN-CLAIM.md), and
> [`benchmarks/GPU-REPRODUCTION.md`](../benchmarks/GPU-REPRODUCTION.md).

### Local Embeddings

Local embeddings use Transformers.js and ONNX in the Node process. The default
[BGE Small](https://huggingface.co/Xenova/bge-small-en-v1.5) checkpoint is a
general English model. The first download needs network access. After that,
the same cache can serve offline requests without Python.

Spacefolding loads the inference runtime and creates the model cache when
you request a local model or run `download-model`. Help, database health
checks and deterministic retrieval work without a writable model cache.
Use `node scripts/smoke-local-models.mjs` after building to verify that all
three [tested local models](howto/run-benchmarks.md#run-the-standard-quality-gate)
are available offline. A successful health check only verifies the index.

The CLI's `download-model` command fetches the embedding model. The optional
[generator](#local-compression) and [reranker](#local-reranking) below
require separate checkpoints. Their examples opt into downloads on first
use if the selected weights are missing. Leave the providers at their
defaults to avoid either download. To preload all three tested checkpoints
in a source checkout, use the same `MODEL_PATH` for both commands.

```bash
node scripts/smoke-local-models.mjs --download
node scripts/smoke-local-models.mjs
```

To run with the default embedding model alone, use the CLI.

```bash
export EMBEDDING_PROVIDER=local
export EMBEDDING_MODEL=Xenova/bge-small-en-v1.5
node dist/main.js download-model
node dist/main.js serve
```

Common local models

| Model | Approximate size | Use |
| --- | ---: | --- |
| `Xenova/bge-small-en-v1.5` | 130 MB | Default local model. |
| `Xenova/all-MiniLM-L6-v2` | 80 MB | Smaller and faster. |
| `Xenova/gte-small` | 130 MB | General-purpose alternative. |

If a local embedding or generation model fails to load, concurrent requests
share the failure. A request after 30 seconds can retry. Closing a pipeline
stops new model work and schedules ONNX disposal after active calls finish.

### Local reranking

Reranking is off by default. Selecting `RERANKER_PROVIDER=cross-encoder`
alone checks the local cache for the legacy model. A missing or blank
`RERANKER_MODEL` keeps both tokenizer and weights offline. If either is
missing, Spacefolding warns and falls back to deterministic reranking.

Setting both variables below allows a first-use download of
[MS MARCO MiniLM](https://huggingface.co/Xenova/ms-marco-MiniLM-L-6-v2)
(about 91 MB of FP32 weights). Its ONNX model returns one relevance score
per query and passage. An anonymous request for the legacy model ID in
the table returned HTTP 401 during testing. Choose a checkpoint you can load.

```bash
RERANKER_PROVIDER=cross-encoder \
RERANKER_MODEL=Xenova/ms-marco-MiniLM-L-6-v2 \
node dist/main.js serve
```

If loading or scoring fails, or the model returns anything other than one
finite logit per pair, the provider warns once on stderr and uses deterministic
reranking for the rest of its lifetime. Restart after fixing the configuration.

### GPU / Sidecar Embeddings (recommended high-quality path)

The `gpu` provider uses a Python subprocess and `sentence-transformers`. It is the
recommended high-quality path and defaults to a code-specific model,
`Salesforce/SFR-Embedding-Code-400M_R` (open weights, strong on code retrieval). The
model runs locally — no cloud access — on GPU or CPU.

```bash
pip install sentence-transformers torch
# GPU:
EMBEDDING_PROVIDER=gpu \
GPU_EMBEDDING_MODEL=Salesforce/SFR-Embedding-Code-400M_R \
GPU_EMBEDDING_DEVICE=cuda \
node dist/main.js serve

# CPU-only (no GPU required; the default code model is small enough to be CPU-feasible):
EMBEDDING_PROVIDER=gpu \
GPU_EMBEDDING_DEVICE=cpu \
node dist/main.js serve
```

The subprocess communicates with the Node process over JSON-RPC on stdin/stdout. Failed children reject pending work and restart on the next request; finite CLI operations close their sidecars. The
first run downloads the model into the HuggingFace cache (multi-hundred-MB), so it is
not used in CI/tests — the deterministic provider is used there instead.
The npm package ships the runtime Python sidecar scripts; Python model packages
remain optional user-installed dependencies.

### No Model

```bash
EMBEDDING_PROVIDER=none node dist/main.js serve
```

This mode runs the default ranker on text and code structure alone. It downloads
nothing and stores no vectors, so the `vector` strategy finds nothing in it. Compared with the default model it ranked commit text
and name lookups slightly better and short questions about behaviour worse. The
[roadmap](ROADMAP.md#7-choose-the-default-model) has the measurements.

### Deterministic Fallback

```bash
EMBEDDING_PROVIDER=deterministic node dist/main.js serve
```

This mode uses hash-based vectors and a different ranker. It exists for tests and CI. To work without a model, use `none`.

## Embedding Backfill

Run backfill after switching embedding providers or models:

```bash
node dist/main.js backfill-embeddings
EMBEDDING_PROVIDER=local node dist/main.js backfill-embeddings --model Xenova/bge-small-en-v1.5
```

Embeddings are persisted in `chunk_embeddings`. The vector index is a derived cache that can be rebuilt from stored embeddings.

## Compression Providers

### Deterministic Compression

```bash
COMPRESSION_PROVIDER=deterministic node dist/main.js serve
```

This is the default. It extracts constraints, facts, and code signatures without model calls.

### Local Compression

```bash
COMPRESSION_PROVIDER=local \
COMPRESSION_MODEL=Xenova/flan-t5-small \
node dist/main.js serve
```

[FLAN-T5 Small](https://huggingface.co/Xenova/flan-t5-small) is a tested
`text2text-generation` checkpoint (about 374 MB of FP32 weights). The generated
summary precedes the extracted facts, constraints and code references. This
can increase the total size. On a failed or empty generation, the provider
keeps the extracted summary and warns once on stderr. The legacy BGE value
cannot generate text and goes straight to that fallback without a download.

### LLM Compression

Use any OpenAI-compatible chat completions endpoint:

```bash
COMPRESSION_PROVIDER=llm \
LLM_COMPRESSION_ENDPOINT=https://api.openai.com/v1/chat/completions \
LLM_COMPRESSION_API_KEY=sk-... \
LLM_COMPRESSION_MODEL=gpt-4o-mini \
node dist/main.js serve
```

If required LLM settings are missing or the API call fails, Spacefolding falls back to deterministic compression.

### LLMLingua Compression

```bash
pip install llmlingua
COMPRESSION_PROVIDER=llmlingua \
LLMLINGUA_MODEL=microsoft/llmlingua-2-xlm-roberta-large-meetingbank \
LLMLINGUA_USE_V2=true \
LLMLINGUA_RATE=0.5 \
node dist/main.js serve
```

LLMLingua is optional and only needed for token-level compression experiments. The
default uses LLMLingua-2. For v1-family replication, set `LLMLINGUA_USE_V2=false`
and choose a causal-LM checkpoint through `LLMLINGUA_MODEL`.

## Retrieval Defaults

`retrieve_context` and CLI `retrieve` use adaptive planning when the caller does not specify a strategy or token budget.

| Setting | Default behavior |
| --- | --- |
| Mode | `focused` |
| Strategies | `structural`, `hybrid`, `vector`, `text`, or `graph` |
| Focused targets | 6k narrow, 13k moderate, 18k broad |
| Broad targets | 16k narrow, 28k moderate, 40k broad |
| Exhaustive target | Caller hard budget |
| Graph hops | `0` unless `strategy` is `graph` or `maxHops` is provided |

See [retrieval pipeline](./concepts/retrieval-pipeline.md) for the full selection model.

### Optional local syntax parsing

Spacefolding can extract symbols from TypeScript, JavaScript, Python, Rust,
Go and Java with Tree-sitter. The default installation also works with the
built-in regular expressions. To use Tree-sitter, set `PYTHON` to the
interpreter with the language pack installed. `PYTHON_PATH` controls other
providers.

This example uses Python 3.12 and the
[2.2.0 language pack](https://pypi.org/project/tree-sitter-language-pack/2.2.0/).
Run the download once as the account that will run Spacefolding. Select only
the languages you need.

```bash
python3.12 -m venv "$HOME/.local/share/spacefolding-parser"
export PYTHON="$HOME/.local/share/spacefolding-parser/bin/python"
"$PYTHON" -m pip install tree-sitter-language-pack==2.2.0 tree-sitter==0.27.0
"$PYTHON" -c 'from tree_sitter_language_pack import Pack; Pack.default().download(["typescript", "python"])'
```

Indexing uses the [cache-only API](https://github.com/xberg-io/tree-sitter-language-pack/blob/main/docs-site/src/content/docs/reference/api-python.md#language_cache_only).
An uncached language uses the regular expressions. Other cached languages
remain available. Restart the process after adding a missing grammar.
Spacefolding also supports the module-level cache in 1.29.0 and the bundled
parsers in [0.13.0](https://pypi.org/project/tree-sitter-language-pack/0.13.0/).
The benchmark fingerprint includes the versioned external grammar cache
when applicable. Changing those files can invalidate a saved benchmark.

When indexing consecutive files, the pipeline keeps one Python interpreter
open for up to a second between calls. It parses each chunk afresh.
Overlapping calls use separate processes. A stalled parser times out and
indexing continues with regular expressions. Closing the pipeline also
closes its interpreter.

Set `SPACEFOLDING_DISABLE_AST_SUBPROCESS=1` to force the built-in extractor.
The separate `CHUNK_TREE_SITTER=1` option lets the chunker use syntax
boundaries when the parser is available.

## Chunking

```bash
CHUNK_MAX_TOKENS=2000
CHUNK_OVERLAP_TOKENS=200
CHUNK_STRATEGY=auto
CHUNK_TREE_SITTER=1
```

| Strategy | Behavior |
| --- | --- |
| `auto` | Detect code, Markdown, or plain text. |
| `code` | Split at code-oriented boundaries; can use tree-sitter when enabled. |
| `markdown` | Split at heading boundaries. |
| `recursive` | Split by paragraph, sentence, then words. |

## Web UI

Enter a query, choose a mode and select **Retrieve**. Leave **Token limit**
empty for the adaptive budget or enter a positive integer. The bar shows
how much of the target each returned chunk uses, in pack order. Blue marks
full chunks and violet marks compressed content. The totals estimate source
and summary text only.

Expand a result to see the returned text and ranking details. For a
compressed result, **Compare with indexed chunk** shows the stored source.
The same ID appears near the top of **Indexed chunks**. Select it to see
dependencies. The table shows 50 rows per page. **Refresh** reloads the
index and clears the current selection.

The web UI starts with the MCP server when `WEB_PORT` is greater than `0`.
Both HTTP surfaces validate Host/Origin and reject cross-origin browser requests.
Native defaults bind to loopback. SSE startup failures fail explicitly; they do
not silently switch transport.

```bash
WEB_PORT=8080 WEB_HOST=127.0.0.1 node dist/main.js serve
```

Docker binds the inspector to `0.0.0.0` inside the container, but publishes it on
host loopback by default. Generate `SF_HTTP_TOKEN` privately in `.env` before
starting Compose (see the [quick start](tutorials/quick-start.md)). Open
`http://127.0.0.1:8080` and use username `spacefolding` with that token as the
password. API/MCP clients can send `Authorization: Bearer <token>` instead.

Remote binding is an explicit opt-in: set the bind address, token, and any
additional hostname in `SF_HTTP_ALLOWED_HOSTS`. Keep published ports on loopback
behind a trusted TLS/authentication proxy for access beyond the machine; do not
send Basic credentials or bearer tokens over an untrusted plaintext connection.

## MCP Transport

Default stdio transport:

```bash
TRANSPORT=stdio node dist/main.js serve
```

SSE transport:

```bash
TRANSPORT=sse PORT=3000 node dist/main.js serve
```

Use stdio for Claude Code local tool integration. Use SSE when a client needs HTTP transport.

## Routing Weights

Routing weights are defined as `DEFAULT_ROUTING_CONFIG` in `src/core/router.ts` and applied via `src/cli/index.ts`:

```json
{
  "routing": {
    "weights": {
      "semantic": 0.3,
      "constraint": 0.25,
      "recency": 0.2,
      "redundancy": 0.1,
      "dependency": 0.15
    },
    "thresholds": {
      "hot": 0.7,
      "warm": 0.4
    }
  }
}
```

| Weight | Meaning |
| --- | --- |
| `semantic` | Similarity to the current task. |
| `constraint` | Priority boost for hard requirements and instructions. |
| `recency` | Freshness boost with decay. |
| `redundancy` | Penalty for repeated information. |
| `dependency` | Boost for chunks linked to important context. |

The hot tier is capped to prevent runaway promotion.

## Docker Compose

The included Compose file persists data and model cache under `./data`:

```yaml
services:
  spacefolding:
    build: .
    volumes:
      - ./data:/app/data
      - ./workspace:/workspace:ro
    ports:
      - "${SPACEFOLDING_BIND_HOST:-127.0.0.1}:3000:3000"
      - "${SPACEFOLDING_BIND_HOST:-127.0.0.1}:8080:8080"
    environment:
      - DB_PATH=/app/data/spacefolding.db
      - MODEL_PATH=/app/data/models
      - EMBEDDING_PROVIDER=local
      - WEB_PORT=8080
      - WEB_HOST=0.0.0.0
      - SF_HTTP_TOKEN=${SF_HTTP_TOKEN:?Set SF_HTTP_TOKEN in .env}
```

## See Also

- [Quick-start tutorial](./tutorials/quick-start.md)
- [CLI reference](./reference/cli.md)
- [Claude Code integration](./integration-guide.md)
