---
title: Retrieval Pipeline
description: Explanation of Spacefolding query planning, retrieval strategies, selection modes, and token budgets.
last_updated: 2026-12-24
review_schedule: quarterly
owner: maintainers
doc_type: explanation
---

# Retrieval Pipeline

The retrieval pipeline turns a task-shaped query into a compact context bundle. It combines code-aware signals with token-budget selection.

## Pipeline

```mermaid
flowchart LR
  query[Query] --> plan[Intent and complexity planning]
  plan --> strategy[Choose strategy]
  strategy --> candidates[Retrieve candidates]
  candidates --> rank[Score and merge sources]
  rank --> select[Focused/broad/exhaustive selection]
  select --> budget[Budget fill]
  budget --> overflow[Use spare space for excerpts or summaries]
  overflow --> result[Chunks plus retrieval metadata]
```

## Fusion and relevance floor

Most strategies use weighted reciprocal rank fusion (RRF, k=60). A chunk at
1-based rank r in a source contributes weight/(60+r), summed across sources.
RRF is scale-free and replaced the earlier min-max score normalization. An
absolute relevance floor is applied per source before ranking: vector cosine
< 0.2 is dropped, structural/dependency scores <= 0 are dropped, and fts/graph
presence is kept as its own signal. Calibration numbers live in
[`benchmarks/FROZEN-CLAIM.md`](../../benchmarks/FROZEN-CLAIM.md).
With deterministic embeddings, `structural` uses lexical scores, paths, symbols
and references directly. It skips vector fusion and the optional reranker.

With local or GPU embeddings, [optional reranking](../configuration.md#local-reranking)
can adjust the order of the first 20 candidates. A scored structural match
gets a single bonus of 2/61 for an exact path. The same bonus applies to
an ordinary exact symbol match when the entire query is one identifier,
optionally quoted. A multiword question can mention a common function
name in passing. Strong identifier matches have their own scoring rule.
Missing or non-finite reranker scores leave the fused score unchanged.
Reranking is off by default.

### Concurrent file updates

The search reads scores, shortlisted source and dependency counts from one
SQLite snapshot. Query embedding finishes before those reads. Reranking,
budget selection and compression use the captured text after the read
transaction ends. A watcher can commit while a model is running. If a file
changes during reranking, that answer still contains the text the reranker
saw. A new query reads the updated index.

This guarantee covers one retrieval. A follow-up search or a separate
symbol lookup can observe a newer version. Before applying an edit, check
that its target still matches the working file.

### Repeated deterministic queries

The deterministic structural ranker can reuse prepared symbol names, signatures,
references and their search terms while that connection's index is
unchanged. It still computes each query's scores and reads current source.

The ranker scores lexical and structural evidence as each source row
arrives. Even a row without a text match can contribute a symbol or a
path. The reader keeps scores and reasons for matching rows, releases
the source text as it goes and fetches the selected chunks on the
same snapshot. It combines lexical, exact and sparse matches in that
order to preserve ties. When a target occurs many times, SQLite can
check the name once and retrieve each matching reference in row order.
Each occurrence still contributes its original weight. A successful
scan can skip the separate exact-match lookup when the query contains
neither a strong identifier nor a path fragment.

The exact lookup scores adjacent chunks of a file from the same path
evidence. Each chunk keeps its own reasons. For short lists of ASCII
terms, SQLite skips symbols that cannot match. Aliases, Unicode names
and embedded nulls still go through the JavaScript checks. Long queries
use the full scan. Matching rows retain their original order, including
ties and repeated references.

Reuse stops on writes from this process or another connection. A lookup
inside a caller's transaction bypasses reuse because its writes may roll
back. Incomplete metadata batches cannot populate the cache.

The full cache holds at most 100,000 combined symbol, reference and chunk
entries and three million UTF-16 code units of input fields. When a tree
exceeds that budget, the reader can keep a smaller index. It reads
per-chunk symbols and signatures again on the next search.

- The smaller index preserves distinct reference names in first-occurrence
  order per chunk. It allows 128,000 combined target names and chunk IDs,
  four million code units of those strings and 500,000 links. A single
  chunk with 100,000 or more reference rows rules it out.
- Alongside those references, the reader can keep the vocabulary used to
  expand query terms. A stem with one spelling needs a single string.
  Other spellings keep their insertion order. The vocabulary has a separate
  limit of 100,000 spellings. Input names can use up to three million code
  units, and the stems and spellings together have the same limit. When
  any limit is exceeded, the reader rebuilds the vocabulary on each search.

These limits control what the connection retains between searches. Every
eligible chunk is still scored. Close the pipeline to release the index.

## Query Planning

The planner detects intent and scope:

| Intent | Example query | Default budget ratio |
| --- | --- | ---: |
| `debug` | `fix the auth error` | 0.60 |
| `implement` | `add rate limiting` | 0.40 |
| `explain` | `how does routing work` | 0.30 |
| `code_search` | `where is ContextRouter` | 0.35 |
| `general` | `authentication context` | 0.50 |

Narrow queries receive a smaller effective budget. Broad queries receive a larger one. File paths, identifiers, and quoted terms also feed structural retrieval.

## Retrieval Strategies

| Strategy | What it uses | Best for |
| --- | --- | --- |
| `structural` | Paths, symbols, references, FTS, vector signals | Default codebase retrieval when symbols are indexed; the calibrated hybrid under a GPU code model |
| `hybrid` | Vector search plus FTS5 | Local embeddings that benefit from keyword support |
| `vector` | Embedding similarity | Embedding-only retrieval / debugging |
| `text` | FTS5 and lexical search | Deterministic embeddings or keyword-heavy tasks |
| `graph` | Dependency links | Explicit relationship traversal |

An explicit strategy wins. Otherwise the CLI and MCP use `structural` when the
index has code symbols. For indexes without symbols, the planner uses
`EMBEDDING_PROVIDER` to choose the default.

| Provider | Adaptive strategy |
| --- | --- |
| `gpu` | `structural` |
| `local` | `hybrid` |
| `none` | `hybrid`, without vectors |
| `deterministic` | `text` |

For `gpu` (a real code-embedding model), the calibrated `structural` hybrid is
competitive with the strongest lexical baselines on recall and beats FTS on top-1;
vector-only is strictly dominated by it on the commit-derived benchmark (no
universal winner — a correct path-aware BM25F leads top-1 on django/rust). See
[`benchmarks/FROZEN-CLAIM.md`](../../benchmarks/FROZEN-CLAIM.md).

## Selection Modes

| Mode | Target budgets by complexity | Selection behavior |
| --- | --- | --- |
| `focused` | 6k narrow, 13k moderate, 18k broad | Keeps high-confidence context with score thresholds and per-file caps. |
| `broad` | 16k narrow, 28k moderate, 40k broad | Widens coverage for ambiguous tasks. |
| `exhaustive` | Caller hard budget | Preserves raw breadth for manual inspection and ranking benchmarks. |

The first three candidates in focused mode and the first five in broad mode
can raise the target. The caller's `maxTokens` still caps that target. A high
rank alone does not guarantee that a large chunk fits.

## What fits in a pack

Spacefolding charges each returned chunk `ceil(text.length / 4)` estimated
tokens. JavaScript counts UTF-16 code units here. This estimate includes
clipping markers and overlap. Allow extra room for the prompt, formatting,
diagnostics, tool output and differences in the model's tokenizer.

1. The engine visits selected candidates in rank order and keeps each complete
   chunk that fits. A smaller chunk can fit after a larger one was skipped.
   A `hot` label based on dependencies does not move a chunk up the ranking.
2. With space left, it considers up to five omitted candidates in score order.
   The default deterministic compressor can return an excerpt around matching
   identifiers in code. It copies consecutive lines from the indexed chunk.
   A line containing `[…]` marks clipped text. A match can still fall outside
   the excerpt, and a chunk may already cover only part of a file.
3. A [direct name lookup](../PATTERN-compress-overflow.md#direct-name-lookups)
   can shift a clipped window to show a complete function or method. It can
   trim the edges of later code excerpts. If the first attempt fails, the
   packer can try different cuts while preserving lines that mention the
   name. All selected chunks stay in order. Other supporting lines may go
   missing, so use a question about callers when those lines matter.
4. An excerpt uses the existing `compressed` tier. Detailed JSON records the
   original ID in `compressedFrom`. Markdown shows it as **Original chunk**.
   A file reference can appear when no matching lines fit. Other configured
   compressors produce their own summaries. The engine checks the final size
   before including any of them.

Full indexed text stays available. To inspect a clipped function, narrow the
query to its identifier and increase the budget, or open the file directly.

## Example

```bash
node dist/main.js retrieve \
  --query "where does retrieve_context decide focused mode budgets" \
  --strategy structural \
  --mode focused \
  --max-tokens 1024 \
  --format pack
```

Expected output includes query intent, strategy, mode, target budget, hard budget, selected chunks, retrieval sources, and dropped-candidate counts.

## Check the final prompt size

For a hard input limit, count the text you will send with the target
model's tokenizer. A Markdown pack includes the query, chunk IDs, ranking
details and omission reasons. A long issue description alone can exceed
the requested content budget.

For example, with [tiktoken](https://github.com/openai/tiktoken) installed,
this checks the complete CLI output against a 2,048-token allowance using
`o200k_base`. The first run may download the encoding. Tokenization runs
locally. Use the encoding for your model and reserve space for the rest
of the conversation and tool definitions.

```sh
node dist/main.js retrieve --query "where does fillBudget run" \
  --max-tokens 1024 --format pack |
python3 -c '
import sys, tiktoken
pack = sys.stdin.buffer.read().decode("utf-8")
if not pack.strip():
    raise SystemExit("No context pack received")
count = len(tiktoken.get_encoding("o200k_base").encode_ordinary(pack))
print(count, "tokens in the Markdown pack")
if count > 2048:
    raise SystemExit("Reduce the query, candidate count or content budget")
'
```

## See Also

- [CLI reference](../reference/cli.md#retrieve)
- [MCP tools reference](../reference/mcp-tools.md#retrieve_context)
- [Run benchmarks](../howto/run-benchmarks.md)
