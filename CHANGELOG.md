# Changelog

All notable changes to Spacefolding are documented here. This project adheres to
[Semantic Versioning](https://semver.org/) once it reaches 1.0.

## [Unreleased]

### The plugin installs from a checkout (2026-12-27)

- After `npm ci` and `npm run build`, `claude plugin install spacefolding --marketplace
  /path/to/spacefolding --scope local` installs the plugin in your project, server
  included. The commands in the old guides did not work.
- The hooks and `init` run this checkout directly and never start `npx`.
- `init` writes the full path of the current Node, keeps the other settings of
  an existing entry and stops if `.mcp.json` is damaged. It used to overwrite such a
  file. The `--local` option is gone because that form is now the only one.

### Agents get code (2026-12-27)

- `get_context_for_task` and `retrieve_context` now return one Markdown text block:
  up to ten matching files in rank order, then code from the best matches. In Claude
  Code they used to show the model file names and scores without any code, because it
  reads `structuredContent` instead of the text. That field and the `sf://` links,
  which nothing could open, are gone.
- The default reply is at most 8,000 characters. On 364 requests over Django, Superset,
  Spring and Kubernetes each one contained code and the longest had 7,477. Set
  `maxTokens` for a full pack.
- `retrieve_context` returns JSON only with `format: "json"`. Its `explain` and `score`
  options are gone. On 1,830 chunks `explain` returned about 171,000 tokens.
- A long document that does not fit is now shown as an excerpt. Every pack used to show
  a placeholder that named the file instead.
- The server tells the agent what is indexed, when to use it and when plain text search
  is better.

### Ignored and private files stay out (2026-12-27)

- `ingest <folder>` and the MCP tool's directory mode now follow `.gitignore`. They
  used to store ignored files, including `.env`. If you ran either on a folder with
  secrets, delete the database file, rotate the keys and index again.
- Every command reads the rules from the Git root, so they also apply in a subfolder.
  A folder you name is indexed even if Git ignores it.
- `.env` files, private keys and files with common credential names, such as `.npmrc`
  and `id_ed25519`, are left out, tracked or not. Templates such as `.env.example` stay.
- A file that matches an ignore rule is left out even if Git tracks it.
- Files with NUL bytes, such as most PDFs and binaries, are skipped. A folder with 130,000 files no
  longer stops the scan with an error.

### Large projects and no-model mode (2026-12-27)

- `MAX_CHUNKS` now defaults to 100,000 instead of 10,000. The old limit dropped 5,186
  of 8,006 files in VS Code while reporting none as skipped. All of them now stay.
  Rerun `ingest-project` on any project that had passed the old limit.
- The search caches hold ten times as much. The default query on VS Code fell from 3.8
  to 1.8 seconds with the same answers and less memory. Django did not change.
- `EMBEDDING_PROVIDER=none` runs the default ranker without a model or a download.
  An unknown value is now an error. It used to select the default model silently.

### Stored notes removed (2026-12-27)

- Spacefolding now indexes files only. The MCP tools `get_relevant_memory` and
  `ingest_context` are gone, and so is the `item` mode of `ingest` with its
  `content`, `source` and `language` parameters. `ingest` requires a `path` and
  refuses text. The CLI option `ingest --source`, which had no effect, is gone too.
- Use `get_context_for_task` or `retrieve_context` instead of `get_relevant_memory`.
- `get_relevant_memory` ran the ordinary search, so saved notes competed with code.
  With the default model it found 13 of 16 notes beside 659 chunks of code and 11 of
  16 beside 3,271. Without a model it found one of ten beside Django's code and
  none beside Superset's.
- Notes that an earlier build saved can still appear in results. When an index passes
  `MAX_CHUNKS`, its oldest entries are deleted, and notes can be
  among them. Back up the database if you need them.

### Search performance (2026-12-24)

- Adjacent chunks reuse path scores. SQLite can skip impossible symbol
  matches. On large indexes the reader can retain a bounded vocabulary
  between searches. Writes invalidate it. Existing indexes need no migration.
- The [offline replay](docs/howto/run-benchmarks.md#compare-two-reader-builds-offline)
  checks each response before reporting timings. The
  [paired results](benchmarks/ENGINEERING-LOG.md#paired-reader-replay) include first
  searches, later calls and a same-build control.

### Extra reads after the pack (2026-12-24)

- A [read-policy comparison](benchmarks/PACK-COVERAGE.md#which-extra-reads-recover-a-reference)
  tested whether smaller follow-up reads recover more evidence than whole
  files at the same extra allowance. With local BGE structural search on
  the 250 public issues, query excerpts showed a complete reference on
  114 to 117 issues against 89 for whole files at 4,096 extra estimated
  tokens (paired 95% interval +4.4 to +15.6 points). Whole files showed
  every reference on more issues, 40 against 26 to 27, and kept that lead
  up to 16,384 tokens. Excerpts added three times the items and examined
  fifteen times the source. On the
  [21 calibration tasks](benchmarks/edit-pilot/README.md#do-smaller-reads-recover-more),
  where every literal match must be visible, smaller reads completed no
  more tasks at 4,096 tokens and whole files led from 8,192. No editor ran
  and no default changed.

### Follow-up source reads (2026-12-24)

- The [editing pilot](benchmarks/edit-pilot/README.md#what-can-another-file-read-recover)
  now measures how much extra source a client would read to find the
  literal text of a reviewed fix. With 4,096 extra estimated content
  tokens, reading whole files in order exposed every match on two of
  21 calibration tasks for each retrieval method. No editor ran here.

### Direct name lookups (2026-12-24)

- If a complete definition still does not fit, the packer can now locate
  repeated calls by their surrounding lines and try different cuts to
  later excerpts. The [paired replay](benchmarks/PACK-COVERAGE.md#fitting-a-definition-on-retry)
  gained five definitions at 1,024 estimated tokens. Seven supporting
  excerpts got shorter. The retry needs no model or index rebuild.
- Existing indexes can now return complete generic functions and multiline
  methods in JavaScript and TypeScript even when the index missed the
  declaration. The [follow-up replay](benchmarks/PACK-COVERAGE.md#recovering-missing-ranges)
  found 29 more complete definitions at 1,024 estimated content tokens.
  Selected chunks stayed in order and 22 supporting excerpts got shorter.

### Editing evaluation (2026-12-23)

- Added a [local model trial](benchmarks/edit-pilot/README.md#literal-edit-results)
  with separated prompts, isolated tests and controls on 21 familiar tasks.
  Only the leading-lines control passed a task using literal replacements.
  The [engineering log](benchmarks/ENGINEERING-LOG.md#calibration-decision) records what this
  leaves unresolved before an independent comparison.
- [Numbered line edits](benchmarks/edit-pilot/README.md#numbered-edit-results)
  produced no passes in 63 attempts with the same source selections.
  A separate [location report](benchmarks/edit-pilot/README.md#where-did-the-edits-land)
  verifies the recorded changes and compares them to the reviewed files,
  lines and insertion points without running the candidate again.
- Added [paired operator controls](benchmarks/edit-pilot/README.md#operator-results)
  to check whether an editor can make a named correction and leave an
  already-correct file alone. These checks run entirely in memory.
- On 16 other files, [asking the editor to choose](benchmarks/edit-pilot/README.md#does-an-explicit-choice-prevent-unnecessary-edits)
  preserved the same 14 repairs and avoided two unnecessary changes.
  Five clean files still changed. The format remains experimental.

### Retrieval (2026-12-23)

- For a [single function or method name](docs/PATTERN-compress-overflow.md#direct-name-lookups),
  the default packer tries to include its complete indexed definition.
  Full chunks and result order stay intact. New indexing also handles
  multiline Python signatures and braces in JavaScript and TypeScript
  parameters, strings and line comments more accurately.
- Selecting the cross-encoder without naming a checkpoint now reads
  the legacy tokenizer and model from the local cache only. Set an
  [explicit model ID](docs/configuration.md#local-reranking) to allow
  the first download. The benchmark follows the same rule.
- Ranking, focused retrieval and profiling now stop before scoring if
  the benchmark index lost a file or a piece of a split file. The
  [benchmark guide](docs/howto/run-benchmarks.md#profile-indexing-and-search)
  covers peak memory and separate timings for first and later queries.
  Benchmark workers only load the source fields their baseline needs.
- Large [deterministic searches](docs/concepts/retrieval-pipeline.md#repeated-deterministic-queries)
  can reuse repeated reference names even when the full symbol cache
  would exceed its limit. Prose queries skip a redundant lookup.
- Fixed [focused benchmark decisions](docs/howto/run-benchmarks.md#check-acceptance)
  near a cutoff. A rounding error could turn a tie into a win or make a
  rate exactly at the required minimum fail.
- Deterministic retrieval streams the source once for lexical and structural
  scoring. It reads fewer symbol fields and splits identifiers on demand.
  Repeated reference targets share the substring lookup. Each occurrence
  still contributes to ranking in the same order.
- [Reranker comparisons](docs/reference/benchmark-provenance.md#reranker-comparisons)
  now verify that both runs saw the same chunks and replay their scores.
  Symbol ablations reject missing query variants before indexing.
- Concurrent indexing could replace source after a query ranked it. A
  [single retrieval](docs/concepts/retrieval-pipeline.md#concurrent-file-updates)
  now captures the ranked text and dependency hints together. Embedding
  and reranking run outside the database transaction.
- The optional reranker now receives exact path and symbol matches even
  when the displayed explanations are full. The ordinary symbol bonus
  applies to direct identifier lookups. Reranking remains off by default.
- Deterministic structural ranking reads one snapshot even when a writer
  commits during a query. Repeated searches can reuse prepared symbols and
  references [until the index changes](docs/concepts/retrieval-pipeline.md#repeated-deterministic-queries).

### Installation, project scans and inspection (2026-12-23)

- Help, health and deterministic commands now skip local inference setup
  and work with an unavailable model cache. The CLI loads servers and the
  watcher only when requested.
- Updated the existing SQLite driver to 12.11.1 for Node 26 compatibility.
  Node 20 users may need [native build tools](docs/tutorials/quick-start.md#option-b-local-nodejs).
  The database schema and JSON export format are unchanged by this update.
- Project scans read ownership metadata before loading source. Explicit
  legacy adoption assigns all files in one transaction and stops on a
  concurrent change. Unchanged scans preserve symbol and reference IDs.
- Scans and watchers now apply selection rules relative to the chosen
  project. A matching symlink in the launch directory no longer hides a
  file. Scans reuse compiled ignore rules and distinguish `**.ts` from
  `**/*.ts`. They skip special files and recheck paths before reading.
- Git ignore rules now handle bracket expressions and escaped spaces.
  An unreadable rule file skips its directory and defers cleanup until
  the next complete scan. Direct CLI ingestion also skips named pipes.
- POSIX filenames containing literal backslashes could overwrite a nested
  file's index entry. Scans, watchers and edit hooks now exclude ambiguous
  names. [Rename affected files and rescan](docs/configuration.md#index-ownership-and-rebuilding).
- The optional [Tree-sitter extractor](docs/configuration.md) uses installed
  grammars without fetching them. Consecutive parses can share a Python
  interpreter. A missing grammar falls back for that language.
- MCP scoring and compression load the requested chunks. Statistics no
  longer pull every source body into memory.
- The inspector and offline judge run as unprivileged users even when the
  Docker build starts from a private checkout. Historical retrieval probes
  now isolate and clean up their temporary databases.

### Local model reliability (2026-12-22)

- Pipeline shutdown now releases embedding, generation and reranking models
  after active inference completes. Concurrent requests share one load.
  A failed embedding or generation load can retry after 30 seconds.
- Optional compression and reranking warn once when falling back. The
  [configuration guide](docs/configuration.md#local-reranking) gives working
  examples with explicit checkpoints. The default settings are unchanged.

### Snapshot consistency (2026-12-22)

- JSON export takes a consistent snapshot, protects the database and its
  sidecars from accidental overwrite, and replaces the destination only
  after writing the complete file.
- Imports validate the input and merge atomically. Reimporting unchanged
  text preserves vectors and full-text matches. The upgrade checks for
  stale search entries left by older imports and repairs affected indexes.
- SQLite schema version 7 indexes duplicate lookups by path and content hash.
  Opening and importing now apply migrations atomically and reject databases
  from newer builds. JSON exports remain at version 6.
- Simultaneous submissions of the same file or message recheck identity
  under the SQLite write lock. Concurrent callers receive the same IDs
  without duplicating chunks or embedding work.
- File updates save chunks and containment links together. A delayed file
  update, parser or embedder that encounters a newer source reports a
  conflict and preserves the newer work.
- **Data-loss fix.** A malformed `MAX_CHUNKS` value could cause ingestion to
  delete every chunk without a dependency link. Ingestion now rejects invalid
  settings before writing. Unset the variable to use the default of 10,000.
- At capacity, SQLite selects the oldest unlinked IDs in one query. A write
  transaction rechecks the count and protects both ends of each link. When
  all older entries are linked, the new item stays available to the caller.
- Embedding backfills now validate a full batch before saving any vectors,
  detect concurrent text changes and check the result before reporting success.
  Rerun the command after an interruption to fill the remaining gaps and
  remove obsolete split-preview vectors.
- Repeated ingestion now matches complete inputs and returns the original
  child IDs for split files and conversations. Reimporting a damaged split
  restores missing children and preserves surviving IDs. Refreshing a file
  leaves other versions of the same path alone.
- The index stores a split snapshot and its containment links in one
  transaction. User-created graph edges can no longer transfer instruction
  metadata to unrelated memories.

### Test runner and replay (2026-12-22)

- Updated the development runner to Vitest 4.1.12 after all 105 calibration
  controls reproduced the previous outcomes and test event digests.
  The archived Vitest 4.1.9 results remain verifiable. Run
  [the calibration replay](docs/howto/run-benchmarks.md#3-qualify-every-curated-task)
  to check the new policy without changing the original evidence.
- Commit mining tests now create their own Git history so they also run
  in a shallow checkout.

### Source coverage under tight retrieval budgets (2026-12-22)

- The default packer can return query-focused excerpts of oversized code
  using the existing compressed tier and original chunk IDs. Full chunks
  keep their selection order. All summaries use the same content estimator.
- Fixed repeated budget charges, repeated overlap, lost punctuation and imports,
  broken Unicode boundaries, and non-advancing splits at high overlap.
  The splitter checks the full numeric value of each size setting.
  Language detection now recognizes code without common keywords. Use a
  fresh index to apply the new boundaries and types to unchanged files.
- Indexing falls back to the built-in parser when an optional extractor
  exits before it reads the input.
- Search streams narrower SQLite rows and reuses repeated reference names
  within a query. Vector compatibility checks and searches use one snapshot
  during concurrent model updates. Sparse retrieval loads ordered reference
  names per chunk and can fall back to the full records on older SQLite builds.
- The deterministic embedding provider reads each normalized input once
  and produces the same vectors as existing indexes.
- MCP resource links for excerpts point to the stored source. Concise and
  detailed responses share one symbol lookup per returned chunk.
- Set a token limit in the web inspector, see the returned lines alongside
  their indexed source and page through matching chunks.
- Added [source coverage diagnostics](docs/howto/run-benchmarks.md#measure-source-coverage)
  for the calibration set, four ContextBench projects and four Git histories.
  The public replay compares excerpts with complete chunks, leading lines
  and whole files, including issues with no source match.
- Spacefolding's own project scan and Docker build context skip benchmark
  checkouts under the top-level `corpora/` directory. You can still index
  a checkout directly.
- After a successful build, remove obsolete JavaScript and declarations when
  their source maps identify a deleted TypeScript module. This keeps removed
  modules out of packages and benchmark fingerprints.
- Updated the MCP SDK's transitive Hono dependency from 4.13.23 to
  4.13.28 in the lockfile to address
  [GHSA-fchq-xxfc-3c5m](https://github.com/advisories/GHSA-fchq-xxfc-3c5m).
  The frozen judge still uses Vitest 4.1.9.

### Retrieval hot path and default reranker (2026-12-04)

- The keyword-overlap reranker is no longer installed by default; set
  `RERANKER_PROVIDER=deterministic` or `cross-encoder` to opt in. Measured with the
  harness's `production-default` arms (`BENCH_PIPELINE_RERANKER` unset vs
  `deterministic`, frozen self-corpus snapshot, depth 200, n=19): with the `local`
  bge-small model the in-pipe reranker cut `structural` Hits@1 from 0.316 to 0.053
  and recall@10 from 0.860 to 0.597 (top-10 reordered in 19/19 tasks), with the same
  pattern for `text` and `hybrid`; on deterministic embeddings it is unreachable for
  `structural` and cut `text` recall@10 from 0.851 to 0.632. An earlier entry called
  it a no-op; that comparison never reached the reranker. GPU-regime effect: pending
  (see `benchmarks/FROZEN-CLAIM.md`).
- The published benchmark tables were produced with that reranker in-pipe.
  `BENCH_PIPELINE_RERANKER=deterministic` restores the configuration for the
  `production-default` arms, the ten harm/legitimacy/fusion/ablation scripts pin it
  via `benchmarks/published-config.ts`, and strategy metadata now records
  `productionReranker`. The deterministic blocking baseline was re-pinned (only
  the `fts` row moved, to 0.850877 / 0.368421).
- `searchByVector` runs its embedding-compatibility scan once per model,
  dimensions, and database data version instead of on every query; local writes
  reset it. The scan was O(chunks) — tens of milliseconds per query at 10k–50k
  chunks in a local micro-benchmark.
- Documented `RERANKER_PROVIDER`, `RERANKER_MODEL`, `GPU_EMBEDDING_SEED`,
  `LLMLINGUA_RPC_TIMEOUT_MS`, and `SF_SESSION_START_MAX_FILES`.

### Dependency security update (2026-12-04)

- Updated `@modelcontextprotocol/sdk` 1.29.0 → 1.32.2 and
  `@huggingface/transformers` 4.1.0 → 4.3.2 within their declared ranges and applied
  `npm audit fix` (transitive only; no `--force`): production vulnerabilities went
  from 15 (2 critical, 9 high) to 0. Verified by build, type checks, the full suite,
  and `smoke:package` / `smoke:install`.
- Pinned `vitest` to exactly `4.1.9`. The frozen task-success judge
  (`vitest-4.1.9-node-22.17.0-v1`) fails closed on any other runner version — 11
  judge tests fail on 4.1.12 — so an exact pin stops `npm update`/`audit fix` from
  silently breaking it, mirroring the exact Node pin in `.nvmrc`. Two moderate
  dev-only advisories in vitest 4.1.9's mock-server API therefore remain; fixing
  them requires requalifying the judge on a new version.

### Brand (2026-12-02)

- Space Folding joined the Nebnet brand system. The README header is now the
  "space folding, a tool by nebnet" lockup (light and dark lettering via
  `prefers-color-scheme`); the gradient badge logo and the decorative Docker,
  MCP and issues badges are gone, and the FSL badge stays. The brand guide,
  tokens, wordmarks, the living point-cloud mark and its rendered stills live
  in `brand/`. The web inspector takes the Nebnet tokens and self-hosted fonts.

### Roadmap consolidation (2026-09-09)

- Consolidated project priorities and evidence gates in [docs/ROADMAP.md](docs/ROADMAP.md).
  Removed competing plans and next-step documents, updated navigation, and
  retained executable task-success and validity-aware contracts as references.

### Evidence-pipeline plumbing (2026-07-11)

- Added commit-derived task-success draft generation. Drafts bind parent/fix
  revisions and gold patches but require curator-owned wrong patches,
  deterministic judges, and contamination review before they can become strict
  task datasets.
- Added retained qualification ledgers and manifests. Every source task and
  outcome remains visible; zero accepted tasks or any safety violation produces
  the full ledger plus an abort manifest, no qualified dataset, and a non-zero
  exit.
- Added the longitudinal validity evaluator, dry-run context-arm materializer,
  and promotion-gate CLI. Agent payloads are separated from evaluator audits,
  and promotion `eligible` means protocol eligibility only.
- Added npm scripts and runnable documentation for draft generation,
  qualification retention, longitudinal evaluation, and promotion checks. The
  context-arm surface remains an importable library and has no CLI.
- Hardened benchmark credibility checks: grep comparisons now require identical
  finite task evidence, compression verdicts require the exact LLMLingua-2
  realism path and a retained 15-cell aggregate specification, and completed
  claims surface unretained-evidence diagnostics.

All new manifests, audits, and reports use `empiricalClaimMade: false` where
defined. This plumbing includes no real curated task set, real longitudinal or
paired agent/model run, production integration, or new novelty/outperformance
claim.

### Executable task qualification (2026-07-10)

- Added a strict benchmark-only task schema, bounded shell-free process runner,
  independent no-hardlink Git clones, source fingerprints, and full checkout
  snapshots. (`769d3a4`, `6e8336e`, `4dade2f`, `f7b9fa9`, `7d1ae22`)
- Added exact Node 22.17.0 structured-event judges and bounded file assertions.
  Node summaries travel over a runner-owned control descriptor; zero, skipped,
  todo-only, cancelled, load-failure, mutated-checkout, malformed-summary, and
  runtime-mismatch cases fail closed. (`843180e`)
- Added the five-control qualification runner and JSON CLI: pre-patch, gold,
  untouched no-op, wrong patch, and repeated gold each run in a fresh clone.
  Reports distinguish accepted, rejected, input-invalid, indeterminate, and
  safety-violation outcomes. (`9d77f4c`)

### Validity-aware context experiment (2026-07-10)

- Added a benchmark-only, default-off evidence-anchor schema, deterministic
  recall-condition derivation, and bounded validity-aware reranker over a locked
  candidate pool. The experiment preserves base rankings for rollback and makes
  no retrieval-quality or task-success claim pending longitudinal evaluation.
  (`fa76604`)

### Research governance (2026-07-10)

- Consolidated implementation authority, reduced stale root plans to
  compatibility pointers, and added a strict claim registry integrity check to
  CI. (`7b242c9`) The pointers have since been removed; current priorities live
  in the [roadmap](docs/ROADMAP.md).

### Paper #2 — compression losslessness (2026-07-04)

- **Compression-losslessness claim DEBUNKED.** Pre-retrieval LLMLingua-2 corpus compression is NOT lossless-enough for commit-level code retrieval: 4 of 15 (regime × rate) cells hit the pre-registered KILL criterion (typescript@10x, rust@2x/5x/10x). Manifest: `benchmarks/claims/compression-losslessness.json`; narrative: `benchmarks/COMPRESSION-CLAIM.md`; claim index `CLAIMS.md`. (c61f9cb)

### v1 cross-compressor pilot (2026-07-08)

- **v1 perplexity KV-cache shim for transformers >=4.44.** Pinned the v1 perplexity compressor to `gpt2` and added a KV-cache shim so it runs under transformers >=4.44. (e7b0f2f)
- **v1 cross-compressor pilot generalizes the debunk.** LLMLingua v1 perplexity compression (gpt2) on v2-KILL cells reproduces and strengthens the debunk: rust@5x-v1 KILLED (delta-R@10 -0.300) and django@5x-v1 KILLED (-0.299) where v2 survived — v1 is strictly worse than v2 for code retrieval. Subset pilot (2 of 4 KILL cells), NOT the full claim; the full 15-cell grid is ingestion-bound (~multi-day) and remains a separate decision. (17a3e7d)

### Claims index + non-goals (2026-07-08)

- **Claims index + frozen non-goals.** Added `CLAIMS.md` at repo root as a live index of falsifiable context-management claims (status/verdict). Documented the frozen non-goals: Spacefolding is deliberately not a general graph/state platform unless a benchmark proves a feature helps a coding-agent task. (a21df3e)
- `benchmarks/RESULTS.md` and `benchmarks/E2E-RESULTS.md` are now RETIRED redirects; current commit-derived findings live in `benchmarks/COMMIT-DERIVED-FINDINGS.md`.

### Tests

- **Optional-runtime provider smoke tests.** Cover the gpu and LLMLingua providers' reject-when-runtime-absent paths and the cross-encoder fallback, so the suite stays offline-capable. (01830fe, hardened d82ae53)

### Publish positioning (D5)

- **Launch positioning (D5).** README now leads with the durable top-1-localization edge (not grep efficiency), names context rot, states the local-first x invisible-plugin x structural+vector triple, frames the license as source-available FSL-1.1-ALv2 (converts to Apache-2.0 in 2y, modeled on sqlite-vec v0.1.0), and pins the honest no-universal-winner caveat. Taglines converged across README, CLAUDE.md, docs/index.md, package.json.

### Packaging & hardening

- **Publishable npm package.** `package.json` now declares `engines.node >=20.19.0` (the actual runtime floor) and ships the three runtime Python sidecars (`scripts/gpu-embedder.py`, `scripts/llmlingua-compressor.py`, `scripts/structural-indexer.py`) in the `files` allowlist — without bundling `src/`, `tests/`, or `benchmarks/`. Added `npm run smoke:package` (pack → install-from-tarball → verify the bin, the sidecars, and that no source/tests/benchmarks leak into the tarball) alongside the existing `smoke:install`. The Node floor is reflected in README, the quick-start tutorial, and `plugin/README.md`.
- **Sidecar paths survive packaging.** `gpu-embedding.ts` and `llmlingua-compression.ts` resolve their Python scripts via `fileURLToPath(new URL('...', import.meta.url))` instead of a bare relative path / `.pathname`, so the sidecars are found from an installed `node_modules/spacefolding` (and on Windows).
- **Compose defaults to localhost-bound ports.** `docker-compose.yml` publishes ports on `${SPACEFOLDING_BIND_HOST:-127.0.0.1}` instead of all interfaces; set `SPACEFOLDING_BIND_HOST=0.0.0.0` only for intentional LAN exposure. Documented in `docs/configuration.md` and the quick-start.
- **CLI no longer swallows unknown commands into `serve`.** `src/main.ts` guards `program.parse` behind an `isMainEntry()` realpath check (so importing the module has no side effects) and `normalizeArgsForDefaultCommand` prepends `serve` only for a genuinely empty invocation — an unknown command now errors (`unknown command '<x>'`) instead of silently starting the server. `src/cli/index.ts` adds the matching argument error, and the `watch` command now calls `assertIngestAllowed(watchPath)` so it refuses a path outside `SF_INGEST_ROOTS` before starting a watcher.

### Retrieval credibility & correctness (Phase 0)

- **Removed benchmark contamination.** Deleted the hardcoded `TERM_EXPANSIONS` /
  `PHRASE_EXPANSIONS` query-expansion tables in `src/core/retriever.ts` that mapped
  generic English words to this repository's own symbol names (e.g. `auth`/`401` →
  `scorer`, `router`; `embedding providers` → `EmbeddingProvider`). These inflated
  in-repo benchmark scores (train-on-test) and added noise on any other codebase.
  Sparse query terms now derive solely from the query (tokens, identifiers,
  split-identifier parts, and conservative stems). The four unit tests that asserted
  the contaminated behavior were removed.
- **Corpus-derived query expansion (WS0.2).** The principled replacement for those
  deleted tables: a query term is expanded to the actual code symbols in the indexed
  corpus that share its morphological stem (e.g. `scoring` → corpus symbols
  `scorer`/`score`), so expansion generalizes to any repository instead of matching only
  this project's names. Symbols are fetched once via the shared structural cache (no extra
  scan). On the in-repo deterministic E2E benchmark this recovered focused recall
  0.767 → 0.800 with ranking unchanged (structural R@10 0.873, Hits@1 0.526); the remaining
  gap to the legacy 0.95 threshold is the removed contamination (thresholds pending
  recalibration — see CI note).
- **Fixed a corrupting stemmer** that turned `string` → `str` and `bytes` → `byt`
  (added a code-word denylist and a minimum-stem-length guard).
- **Unified embedding-quality detection.** Added an `EmbeddingQuality` tier to the
  `EmbeddingProvider` interface and all providers; the retriever now reads it instead
  of a `constructor.name` check that broke under minification and disagreed with the
  query planner's env-var path.
- **Weighted Reciprocal Rank Fusion (RRF) replaces min-max score fusion.** The hybrid
  retriever previously min-max normalized each source's raw scores and summed
  `normalizedScore × weight`. That was not scale-free: a source whose raw scores
  happened to span a wider range dominated regardless of agreement (cosine ~0..1,
  BM25 negative log-odds, and structural integers are incommensurate). Fusion is now
  rank-based: a chunk at 1-based rank `r` in a source contributes `weight / (60 + r)`,
  accumulated across sources (`src/core/retriever.ts`). The per-source `sourceScores`
  breakdown now reports each source's RRF contribution and `final` is their sum. Added
  an **absolute relevance floor applied before ranking** — vector results below cosine
  0.2 and structural/dependency results with score ≤ 0 are dropped, so when no source
  has an above-floor hit `retrieve()` returns `[]` instead of top-K noise (FTS/BM25
  presence is kept as its own relevance signal). The exact-identifier structural boost
  and the reranker's exact-structural / reranker-score contributions were rescaled to
  the RRF magnitude so they promote without overwhelming multi-source agreement.
  Benchmark (deterministic embeddings, in-repo dataset): structural held/improved
  (NDCG@10 0.720→0.726, MRR 0.689→0.697, Hits@1 0.526, Hits@5 0.895, R@10 0.873
  unchanged); BM25 is a standalone lexical baseline unaffected by the fusion path.

### Embedding model

- **Code-specific embedding model is now the recommended high-quality default.** The
  `gpu` provider (Python `sentence-transformers` sidecar, `src/providers/gpu-embedding.ts`)
  now defaults to `Salesforce/SFR-Embedding-Code-400M_R` (open weights, strong on code
  retrieval, CPU-feasible) instead of the general `Alibaba-NLP/gte-modernbert-base`.
  Updated in `getDefaultEmbeddingModel()` (`src/cli/index.ts`), the orchestrator's
  `defaultEmbeddingModelForProvider()` (`src/pipeline/orchestrator.ts`), the
  `GpuEmbeddingProvider` constructor default, and the `GPU_EMBEDDING_MODEL` docs/comments.
  This runs **locally** on GPU or CPU (`GPU_EMBEDDING_DEVICE=cpu`).
- The transformers.js `local` default is **unchanged** (`Xenova/bge-small-en-v1.5`) and
  documented as the lightweight, zero-dependency ONNX fallback; the highest-quality
  local-first path is `EMBEDDING_PROVIDER=gpu` with the code model. No model is downloaded
  in CI/tests (the deterministic provider is used there), so the test suite stays offline.

### Benchmark methodology

- Added a **file-level Okapi BM25 baseline** (`--strategy bm25`, k1=1.5, b=0.75) so
  retrieval is graded against a real lexical baseline, not just binary keyword presence.
- Added **Hits@1 / Hits@5** metrics — the meaningful metrics when a task has a single
  gold file.
- Removed the fabricated `T01` dataset task (an "authentication / 401 / login flow"
  query with no corresponding code in this repository).
- Unified E2E token accounting to use `DeterministicTokenEstimator` on both sides of the
  savings comparison (was `words × 1.3` vs the estimator).
- Added an **additive report manifest** (`benchmarks/manifest.ts`) embedded in every `evaluate.ts` and `e2e-benchmark.ts` report — corpus git state (commit/branch/dirty), dataset metadata, the embedding regime/provider/model resolved from `BENCH_EMBEDDING` vs `EMBEDDING_PROVIDER`, and the cache key + hit/miss — so a saved report is self-describing for reproducibility. The dataset generators (`generate-commit-tasks`, `generate-heldout`) also stamp a `generator` block (name + seed + params). Existing `provenance` is preserved alongside.

### Continuous integration

- Added `.github/workflows/ci.yml`: a blocking **build + lint + test** job on every push
  and PR, plus a **non-blocking** acceptance-benchmark job that runs the offline
  deterministic retrieval gate (`evaluate.ts` + `e2e-benchmark.ts` + `check-acceptance.ts`)
  and uploads the JSON as an artifact.
- **Honest gate status:** the retrieval *ranking* gate passes (structural still beats
  keyword on R@10/NDCG@10/MRR after RRF). The E2E *focused-retrieval* thresholds
  (recall ≥ 0.95, precision ≥ 0.35) currently fail (~0.77 recall) — these thresholds were
  reverse-engineered from the OLD system while the hardcoded query-expansion contamination
  was still inflating in-repo recall. Removing the contamination exposed the real number.
  The E2E job is therefore non-blocking until the thresholds are re-derived on a calibration
  split with commit-derived ground truth (WS0.1/WS0.6). Thresholds were **not** lowered to
  force a pass.

### Bug fixes

- The embedded web inspector no longer crashes the MCP server process on `EADDRINUSE`;
  it logs and disables itself instead (`src/web/server.ts`).
- `ingest_context.type` is now a JSON-Schema enum instead of free-form text.
- Intent detection uses word-boundary matching only — dropped substring false positives
  (e.g. "show" matching "how", "prefix" matching "fix").

### Docs

- Added a phased roadmap with execution status, since consolidated into the
  [roadmap](docs/ROADMAP.md).
- `benchmarks/RESULTS.md` flagged: existing numbers pre-date the contamination removal
  and BM25 baseline and must be regenerated.
