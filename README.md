<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/wordmark/lockup-light.svg">
    <img src="brand/wordmark/lockup-dark.svg" width="468" height="124" alt="space folding, a tool by nebnet">
  </picture>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/License-FSL--1.1--ALv2-blueviolet?style=flat-square" alt="Functional Source License (FSL-1.1-ALv2): free for non-competing use, converts to Apache-2.0 after 2 years" />
</p>

<p align="center">
  <strong>The local-first context-engineering engine and evaluation harness for coding agents.</strong><br />
  Find the right files before an agent edits, then test context-management claims without fooling yourself.
</p>

<p align="center">
  <em>Source-available under FSL-1.1-ALv2 (free for internal, research, and non-competing use; commercial license for Competing Use; auto-converts to Apache-2.0 two years after each release). Modeled on sqlite-vec v0.1.0.</em>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> |
  <a href="#how-it-works">How It Works</a> |
  <a href="#core-surfaces">Surfaces</a> |
  <a href="#evidence-pipeline">Evidence Pipeline</a> |
  <a href="#large-repository-benchmarks">Benchmarks</a> |
  <a href="#documentation">Docs</a> |
  <a href="#development">Development</a>
</p>

---

## What Spacefolding Does

Spacefolding has two roles:

- As a **tool**, it is a local-first context engine that indexes a repository and
  returns prompt-ready files, symbols, and snippets through CLI, MCP, and an
  optional web inspector.
- As a **research instrument**, it is a realism-gated evaluation harness for
  agent-context claims: commit-derived drafts, five-control task qualification,
  retained outcome ledgers, longitudinal controls, blinded context arms,
  paired-bootstrap CIs, positive controls, and explicit promotion/kill criteria.

The goal is a tool that coding agents use. For now the direction is
research-first. The engine remains useful local infrastructure, but the
defensible contribution is the methodology for stress-testing claims such as
"rerankers reliably improve code localization" or
"long context obviates retrieval." The [roadmap](docs/ROADMAP.md) owns the
implementation order and evidence gates; the [claims index](CLAIMS.md) records
the scope and limitations of existing benchmark claims.

## Non-goals

The tagline above — *the local-first context-engineering engine and evaluation harness for
coding agents* — is the **frozen positioning statement**. Spacefolding is deliberately NOT a
general graph/state platform. The following are explicit non-goals **unless a benchmark
proves the feature improves a coding-agent task**:

- Typed graph DSL / `.pg`-style schema language
- Cluster serving / multi-node coordination
- Branch/merge graph state and history
- Enterprise / Cedar-style ABAC access control
- Multimodal lakehouse / `s3://` object-storage graphs

The [roadmap](docs/ROADMAP.md) maintains this scope and the gates for adding
new capabilities.

## Getting useful code into a prompt

Spacefolding ranks files and snippets before an agent edits. It combines
paths, symbols, references, SQLite full-text search and embeddings without
requiring a compiler index. The default providers run locally. Optional LLM
compression sends selected context to the configured endpoint.

Use it when the repository is too large for an agent to scan reliably, when
keyword search is too brittle, or when you want an MCP/local workflow that keeps
codebase context on your machine.

With a small budget, the default packer first keeps complete chunks that fit.
It can spend the remaining space on matching source lines from oversized code.
After indexing, try `node dist/main.js retrieve --query fillBudget --max-tokens 1024 --format pack`.
For a single exact name, the packer tries to keep the whole function. Use a
question such as `where does fillBudget run` to search for surrounding usage.
The [retrieval guide](docs/concepts/retrieval-pipeline.md#what-fits-in-a-pack)
explains how to trace clipped text to its source and what the estimate covers.

The [benchmark results](#large-repository-benchmarks) distinguish ranking a
file first, returning the relevant lines, and solving an issue. The reported
GPU ranking results use a different model and reranker from the local defaults.

| Problem | Spacefolding response |
| --- | --- |
| The repo is larger than the model context window. | Index the repo once, then retrieve only the files and chunks that match the current task. |
| Keyword search misses code because names are indirect. | Use paths, symbols, references, FTS, vectors, and dependency signals together. |
| The agent needs exact source snippets. | Keep full chunks that fit and use spare capacity for matching lines of oversized code. |

| If you ask an agent to... | Spacefolding is useful when it can... |
| --- | --- |
| Fix a bug in unfamiliar code. | Put the likely owning files and symbols in front of the agent before it guesses. |
| Add a feature across a large repo. | Retrieve the interfaces, implementations, and related references that define the pattern. |
| Explain a subsystem. | Return a compact trail of source files instead of forcing the agent to scan the whole tree. |

## How It Works

Retrieval and routing share the SQLite index. Retrieval builds a pack for
one query. Routing scores items against a task and can store a summary.
A retrieval request can run directly on a fresh index.

```mermaid
flowchart LR
  inputs[Project files] --> ingest[Classify and split]
  ingest --> index[(SQLite index)]
  index --> rank[Rank for a query]
  rank --> budget[Select full chunks]
  budget --> pack[Context pack]
  budget -->|Spare capacity| excerpt[Excerpts or summaries]
  excerpt --> pack
  index --> score[Score for a task]
  score --> routing[Store routing decisions]
  score -->|Warm items| summary[Store a summary]
```

| Operation | Labels | Meaning |
| --- | --- | --- |
| Retrieve | `hot`, `warm` | Both contain complete indexed chunks. The `hot` label signals more dependency links. |
| Retrieve | `compressed` | An excerpt or summary with a link back to the indexed chunk. |
| Score | `hot`, `warm`, `cold` | Task-specific routing decisions. The index retains the source chunks in all three cases. |

## Quick Start

The package is not on npm yet, so install from a checkout. To use it in Claude Code:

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

The [integration guide](docs/integration-guide.md) covers the server without the plugin.
To try the command line in the checkout:

```bash
node dist/main.js ingest-project .
node dist/main.js retrieve --query "how does routing work"
node dist/main.js retrieve --query "fix auth timeout" --format pack
```

Or use Docker. On Linux it cannot open its database on a fresh clone yet, so use the
steps above there:

```bash
git clone https://github.com/BColsey/spacefolding.git
cd spacefolding
cp .env.example .env
chmod 600 .env
printf 'SF_HTTP_TOKEN=%s\n' "$(openssl rand -hex 32)" >> .env
docker compose up --build
```

Verify the container:

```bash
docker compose exec spacefolding node dist/main.js health
```

Use Node.js 22.17.0 to match the full test suite. The CLI and MCP server
also passed clean-install checks on Linux x64 with Node 20.19, 24 and 26.
Node 20 can require a [native SQLite build](docs/tutorials/quick-start.md#option-b-local-nodejs).

For the full setup path, see the [quick-start tutorial](docs/tutorials/quick-start.md).

## Core Surfaces

```mermaid
flowchart TB
  db[(SQLite + vectors + FTS5)]
  cli[CLI]
  mcp[MCP server]
  web[Web UI]
  agent[Coding agent]
  human[Developer]

  human --> cli
  cli --> db
  agent --> mcp
  mcp --> db
  human --> web
  web --> db
```

| Surface | Use it when | Start here |
| --- | --- | --- |
| CLI | You want local ingestion, retrieval, exports, or benchmarks. | [CLI reference](docs/reference/cli.md) |
| MCP server | You want Claude Code or another MCP client to call Spacefolding as tools. | [Claude Code integration](docs/integration-guide.md) |
| Web UI | You want to see how a pack spends its budget and compare excerpts with the indexed source. | [Configuration](docs/configuration.md#web-ui) |
| Benchmarks | You want to evaluate retrieval quality, token efficiency, or a pre-registered context claim. | [Run benchmarks](docs/howto/run-benchmarks.md) |

## Feature Map

| Area | Highlights |
| --- | --- |
| Retrieval | Structural, vector, text, hybrid, and graph strategies with focused/broad/exhaustive modes |
| Chunking | Code, Markdown, and plain-text splitting with overlap and parent-child links |
| Embeddings | Local ONNX, CUDA-backed Python subprocess, or deterministic fallback |
| Compression | Deterministic, local, OpenAI-compatible LLM, or LLMLingua providers |
| Storage | SQLite persistence, FTS5, vector index cache, code symbols, and dependencies |
| Integration | Docker, CLI, stdio/SSE MCP transport, web inspector, import/export |
| Evaluation | Commit-derived drafts, executable qualification, blinded context arms, an [offline editing pilot](benchmarks/edit-pilot/README.md), retained ledgers and promotion gates |

## Evidence Pipeline

From a source checkout, Spacefolding includes a benchmark-only pipeline for
testing whether a context strategy helps a coding agent without turning
synthetic plumbing into a product claim:

```text
Git commits → curator drafts → executable qualification → retained evidence
            → longitudinal controls → blinded context arms → promotion decision
```

Generate candidate drafts from an operator-trusted repository:

```bash
npm run benchmark:generate-task-success-drafts -- \
  --repo "$PWD" \
  --output /tmp/task-success-drafts.json \
  --max-commits 200 \
  --limit 50
```

Drafts cannot be qualified directly. A curator must supply an explicit wrong
patch and deterministic judge, review contamination, and build a strict task
dataset. Qualify and retain that complete funnel with:

```bash
npm run --silent benchmark:qualify-task-success -- \
  --dataset /tmp/curated-task-success.json \
  --pretty > /tmp/task-success-qualification.json

npm run benchmark:retain-task-success -- \
  --dataset /tmp/curated-task-success.json \
  --qualification-report /tmp/task-success-qualification.json \
  --qualified-dataset-out /tmp/qualified-task-success.json \
  --ledger-out /tmp/task-success-qualification-ledger.json \
  --manifest-out /tmp/task-success-qualification-manifest.json
```

The retention step preserves accepted, rejected, invalid, indeterminate,
safety, and unrun outcomes. Zero accepted tasks or any safety violation writes
the ledger and abort manifest but no qualified dataset.

To see how much useful source reaches the client, run the
[pack coverage diagnostic](docs/howto/run-benchmarks.md#measure-source-coverage).
It rebuilds pre-fix indexes and checks whether the returned text contains
complete source regions. This is a separate question from file ranking and
whether an agent can solve the task.

The next benchmark-only layers provide:

| Layer | Current role |
| --- | --- |
| Longitudinal evaluator | Replays base, validity-aware, absent, shuffled, future-evidence, and repeatability controls against an exact input. |
| Context-arm materializer | Produces byte-budgeted `agentPayloads` separately from the evaluator-only audit; it has no CLI or model invocation. |
| Promotion gate | Evaluates paired holdout outcomes under frozen task-success, context-cost, and patch-locality thresholds. |

Run the longitudinal and promotion CLIs after preparing their versioned inputs:

```bash
npm run benchmark:evaluate-validity-longitudinal -- \
  --input /tmp/longitudinal-validity-input.json \
  --out /tmp/longitudinal-validity-report.json

npm run benchmark:promotion-gate -- \
  --input /tmp/promotion-gate-input.json \
  --out /tmp/promotion-gate-report.json
```

> **What the tests show.** On the [21 calibration tasks](benchmarks/task-success/calibration/qualification-funnel.json),
> a local 7B model using literal replacements produced 11 applicable edits
> with text retrieval and 11 with structural retrieval. Neither condition
> passed a task, even though every control
> reproduced. See the [editing results and limits](benchmarks/edit-pilot/README.md#literal-edit-results).
> These are familiar tasks. Claims about improved coding outcomes or cost
> require a separate holdout. Promotion `eligible` means protocol eligibility only.

See [run benchmarks](docs/howto/run-benchmarks.md) for schemas, exit codes,
trust boundaries, and the complete workflow. See the
[roadmap](docs/ROADMAP.md) for implementation priorities and evidence gates.
These are repository-development commands. A packed build intentionally
excludes benchmark sources.

## Large Repository Benchmarks

These benchmarks check which files rank first and how much of the relevant
code reaches the agent.

### Looking up a function or method by name

At a limit of 1,024 estimated content tokens, Space Folding returned the
complete definition in **832 of 1,371 exact-name lookups**, up from
[827 in the previous benchmark](https://github.com/BColsey/spacefolding/releases/tag/benchmark-definition-recovery-b766e10).
The five gains shortened seven supporting excerpts by 96 nonblank lines
in total. Every earlier hit remained intact. On two fresh projects,
pandas improved from 495 to 504 of 792 and Angular stayed at 148 of 267.
This offline test measures context coverage only. Whether the extra code
helps an agent make better edits remains open.

[Download the report, CSVs and verification archive](https://github.com/BColsey/spacefolding/releases/tag/benchmark-definition-margins-28b47c9)
or [replay the benchmark](docs/howto/run-benchmarks.md#replay-direct-name-lookups).

### Search time and response checks

The [local timing report](https://github.com/BColsey/spacefolding/releases/tag/benchmark-reader-replay-488752c)
compares two builds on TypeScript, Django, Rust and VS Code. All 464
paired responses matched. Median time for later VS Code path searches
fell by 19.1% and 23.4% on two indexes. The deterministic TypeScript
results changed direction on the rebuild. See the [measurements and same-build control](benchmarks/ENGINEERING-LOG.md#paired-reader-replay)
or [run the comparison offline](docs/howto/run-benchmarks.md#compare-two-reader-builds-offline).

### File ranking in the historical GPU configuration

The [frozen report](benchmarks/FROZEN-CLAIM.md) covers 100 commit-derived
tasks per repository at depth 200. It used `Salesforce/SFR-Embedding-Code-400M_R`
and the keyword reranker, which is now opt-in. Compared with FTS5, structural
retrieval placed a target file first **23 percentage points more often on
Django** and **11 points more often on TypeScript**. The paired 95% intervals
excluded zero. The three-point difference on Rust was inconclusive. BM25F
placed a target first more often on Django and Rust.

### Source in the final pack

The [source coverage report](benchmarks/PACK-COVERAGE.md) checks the text
that survives selection on pre-fix revisions of four projects. With local
structural retrieval and a limit of 1,024 estimated content tokens, the pack
delivered a complete annotated region on **54 of 250 issues**, up from 31
on the earlier build. With adaptive defaults the change from 116 to 118
was inconclusive.

At 1,024, the new pack's full chunks alone reached 32 issues. Spending
the excerpt allowance on leading lines reached 50. The difference from
leading lines was inconclusive and varied by project. Text search reached
65 with the same packer. These measurements do not establish patch quality
or agent cost. For a strict input limit, [count the formatted prompt](docs/concepts/retrieval-pipeline.md#check-the-final-prompt-size).

### Historical corpus compression experiment

In the historical LLMLingua-2 experiment, compressing the corpus **before**
retrieval crossed the loss threshold in four of 15 configurations
(TypeScript at 10×, Rust at 2×, 5× and 10×). The new selector runs **after**
retrieval and keeps the indexed source. The historical narrative and per-cell
manifest live in
[`benchmarks/COMPRESSION-CLAIM.md`](benchmarks/COMPRESSION-CLAIM.md) and
[`benchmarks/claims/compression-losslessness.json`](benchmarks/claims/compression-losslessness.json).
The retained aggregate specification covers the full 15-cell grid, but its 27
raw `/tmp` evaluation artifacts are not retained in the repository. Claim
registry integrity therefore passes with an explicit warning that the historical
evidence is not certified.

### Structural vs keyword recall (secondary signal)

Held-out tasks are generated from real files in large repositories outside this
project. Each task has a known target file. Retrieval methods are scored by how
early that target appears in the ranked list:

| Metric | What it means for an agent |
| --- | --- |
| R@10 | The needed file appears somewhere in the first 10 retrieved paths. |
| NDCG@10 | The needed file appears high in the first 10, not buried near the bottom. |
| MRR | The first correct hit appears early. A score near 1 means rank 1. |

An earlier snapshot from May 27, 2026 reported top-ten hits against a
simple keyword control on three sets of 60 tasks. The generated inputs and
outputs were temporary files, so these counts remain historical.

- Combined: 139 / 180 with structural retrieval, compared with 35 / 180 for
  keyword search.
- Django: 53 / 60 with structural retrieval, compared with 16 / 60 for keyword
  search.
- Spring Framework: 48 / 60 with structural retrieval, compared with 14 / 60 for
  keyword search.
- Rust: 38 / 60 with structural retrieval, compared with 5 / 60 for keyword
  search.

A larger Kibana retry tested a 1.8 GB checkout with 63,399 supported source
files and 222,701 extracted symbols. In that 20-task structural run, every
target file appeared in the first 10 results, with the first correct file
usually near the top.

See [large repository held-out results](benchmarks/LARGE-REPO-HELDOUT.md) for
the full tables, commands, and caveats.

## Documentation

| Reader goal | Document |
| --- | --- |
| Start from scratch. | [Quick-start tutorial](docs/tutorials/quick-start.md) |
| Decide whether Spacefolding fits. | [Why Spacefolding](docs/concepts/why-spacefolding.md) |
| Follow the implementation order and evidence gates. | [Roadmap](docs/ROADMAP.md) |
| Understand executable task qualification. | [Task-success contract](docs/reference/task-success-contract.md) |
| Understand validity-aware temporal context. | [Validity-aware context reference](docs/reference/validity-aware-context.md) |
| Run task qualification, longitudinal controls, promotion gates, or a realism-gated claim evaluation. | [Run benchmarks](docs/howto/run-benchmarks.md) |
| Understand the model. | [How Spacefolding works](docs/concepts/how-spacefolding-works.md) |
| Tune retrieval behavior. | [Retrieval pipeline](docs/concepts/retrieval-pipeline.md) |
| Use command-line commands. | [CLI reference](docs/reference/cli.md) |
| Integrate with Claude Code. | [Claude Code integration](docs/integration-guide.md) |
| Look up MCP tools. | [MCP tools reference](docs/reference/mcp-tools.md) |
| Configure providers and ports. | [Configuration reference](docs/configuration.md) |
| See the live index of falsifiable claims (pre-registered kill criteria, verdicts). | [Claims index](CLAIMS.md) |
| Navigate everything. | [Documentation index](docs/index.md) |

## Development

Use Node `22.17.0` for the full test suite. The benchmark judge checks this
exact version. With nvm, run `nvm use` from the checkout before installing
dependencies. On a fresh checkout, `npm ci` installs the locked versions.

```bash
npm run build
npm run lint
npm run lint:benchmarks
npm run claims:check
npm test
npm run smoke:package
```

The [benchmark guide](docs/howto/run-benchmarks.md) covers acceptance
criteria and replay commands. See [file localization](benchmarks/COMMIT-DERIVED-FINDINGS.md)
for ranked paths and [source coverage](benchmarks/PACK-COVERAGE.md)
for the code that reaches a pack.

## Contributing, Security, License

See [CONTRIBUTING.md](CONTRIBUTING.md) for development workflow and [SECURITY.md](SECURITY.md) for vulnerability reporting.

Spacefolding is **source-available (not open source)** under the
[Functional Source License 1.1, ALv2](LICENSE) (FSL-1.1-ALv2): free for
internal, educational, research, and non-competing use; **a commercial license
is required for any Competing Use** (substituting for, or offering similar
functionality as, a product or service). FSL auto-converts to Apache-2.0 two
years after each release. The vector-store layer is modeled on
[sqlite-vec v0.1.0](https://github.com/asg017/sqlite-vec). See
[LICENSING.md](LICENSING.md) for details and how to obtain a commercial license.
