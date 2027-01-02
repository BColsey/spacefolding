---
title: Documentation Index
description: A task-oriented map of Spacefolding documentation.
last_updated: 2026-09-09
review_schedule: quarterly
owner: maintainers
doc_type: reference
---

# Documentation Index

> **The local-first context-engineering engine and evaluation harness for coding agents.**

Start here when you know what you want to do but not which file has the answer.

## Choose a Path

| Goal | Read |
| --- | --- |
| Install and try Spacefolding. | [Quick-start tutorial](./tutorials/quick-start.md) |
| Understand when Spacefolding is useful. | [Why Spacefolding](./concepts/why-spacefolding.md) |
| Follow project priorities and evidence gates. | [Roadmap](./ROADMAP.md) |
| Understand executable task qualification. | [Task-success executable contract](./reference/task-success-contract.md) |
| Understand validity-aware temporal context. | [Validity-aware context reference](./reference/validity-aware-context.md) |
| Track falsifiable claims and verdicts. | [Claims index](../CLAIMS.md) |
| Understand hot/warm/cold routing. | [How Spacefolding works](./concepts/how-spacefolding-works.md) |
| Understand focused retrieval. | [Retrieval pipeline](./concepts/retrieval-pipeline.md) |
| Connect Claude Code. | [Claude Code integration](./integration-guide.md) |
| Look up CLI commands. | [CLI reference](./reference/cli.md) |
| Look up MCP tools. | [MCP tools reference](./reference/mcp-tools.md) |
| Tune environment variables. | [Configuration reference](./configuration.md) |
| Review the code layout. | [Architecture reference](./reference/architecture.md) |
| Generate drafts, retain qualification, or run longitudinal/promotion plumbing. | [Run benchmarks](./howto/run-benchmarks.md) |

## Documentation Sets

### Tutorials

- [Quick-start tutorial](./tutorials/quick-start.md) - Install, ingest a project, retrieve context, and inspect state.

### How-To Guides

- [Claude Code integration](./integration-guide.md) - Configure Spacefolding as an MCP server for Claude Code.
- [Run benchmarks](./howto/run-benchmarks.md) - Build, test, generate curator drafts, retain qualification, and run benchmark protocol CLIs.

### Reference

- [CLI reference](./reference/cli.md) - Commands, options, and examples.
- [MCP tools reference](./reference/mcp-tools.md) - Tool names, inputs, and common call patterns.
- [Configuration reference](./configuration.md) - Environment variables, providers, routing weights, Docker, and web UI.
- [Architecture reference](./reference/architecture.md) - Source tree, runtime surfaces, and persistence components.
- [Benchmark provenance and compression decisions](./reference/benchmark-provenance.md) - Manifest v2, content/runtime cache identities, observations, and explicit non-inferiority decisions.
- [Task-success executable contract](./reference/task-success-contract.md) - Draft generation, qualification, judges, and retained evidence.
- [Validity-aware temporal context](./reference/validity-aware-context.md) - Benchmark-only anchors, reranking, longitudinal controls, context arms, and promotion protocol.

### Concepts

- [Why Spacefolding](./concepts/why-spacefolding.md) - Audience, search comparison, benchmark meaning, and current proof boundaries.
- [How Spacefolding works](./concepts/how-spacefolding-works.md) - Context lifecycle, routing tiers, scoring, and storage.
- [Retrieval pipeline](./concepts/retrieval-pipeline.md) - Query planning, strategies, modes, and token budgets.

## Research And Benchmark Artifacts

The [roadmap](./ROADMAP.md) is the sole source of implementation priorities and
evidence gates. Benchmark result snapshots live under `benchmarks/` because they
are point-in-time measurements rather than implementation plans:

- [Claims index](../CLAIMS.md) - live index of falsifiable context-management claims with pre-registered kill criteria.
- [Engineering log](../benchmarks/ENGINEERING-LOG.md) - performance, replay and calibration measurements that used to sit in the roadmap.
- [Frozen retrieval claim (Paper #1)](../benchmarks/FROZEN-CLAIM.md) - structural hybrid scoped to django+typescript; fails rust; no universal winner.
- [Compression-losslessness claim (Paper #2)](../benchmarks/COMPRESSION-CLAIM.md) - Historical DEBUNK label; underlying generated artifacts are unretained and not independently certified.
- [Current commit-derived findings](../benchmarks/COMMIT-DERIVED-FINDINGS.md) - django/typescript/rust, fair depth=200, BM25F baseline, paired-bootstrap CIs, symbol-removed ablation (supersedes the retired RESULTS.md / E2E-RESULTS.md).
- [Agentic grep head-to-head](../benchmarks/GREP-HEADTOHEAD.md) - public scale/token-efficiency comparison and its limits.
- [Acceptance gate](../benchmarks/ACCEPTANCE.md)
- [Held-out datasets](../benchmarks/HELDOUT.md)
- [Large repository held-out snapshot](../benchmarks/LARGE-REPO-HELDOUT.md)
- [Academic comparison](../benchmarks/ACADEMIC-COMPARISON.md)

The [qualification funnel](../benchmarks/task-success/calibration/qualification-funnel.json)
records how 21 real tasks passed the controls. The [local editing pilot](../benchmarks/edit-pilot/README.md)
uses those tasks for calibration. It cannot support a holdout claim.
The longitudinal and promotion examples remain synthetic. Validity-aware
context stays experimental.

Historical benchmark snapshots retained for traceability:

- [Retired model comparison](../benchmarks/MODEL-COMPARISON.md) - contaminated self-corpus model-selection snapshot; superseded by [Model verification](../benchmarks/MODEL-VERIFICATION.md).
- [Ablation study](../benchmarks/ABLATION.md)
- [GPU ablation](../benchmarks/ABLATION-GPU.md)
- [Real embeddings ablation](../benchmarks/ABLATION-REAL-EMBEDDINGS.md)
- [Retired benchmark results](../benchmarks/RESULTS.md)
- [Retired E2E results](../benchmarks/E2E-RESULTS.md)
