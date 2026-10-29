# Code Context

## Result

Recommend the following **20 candidates for behavioral-judge development**, not qualification: D0006, D0012, D0019, D0020, D0025, D0028, D0029, D0032, D0034, D0036, D0038, D0039, D0040, D0043, D0044, D0045, D0046, D0047, D0049, D0050. Twelve are initially held choices; eight replace weak choices. Several are conditional/high-effort, especially D0032. No tests were run, dependencies installed, source/data modified, or qualification claimed.

The intake has 50 candidates, exactly 20 selected and held, zero accepted, qualificationExecuted=false. Preserve `node-test-22.17.0-v1` unchanged. Recommendations concern the separately versioned Node-22.17/Vitest-4.1.9 policy only.

## Files Retrieved

JSON was parsed through structured Node filters, not dumped wholesale. Gold patch evidence below uses **historical fix-side line ranges from unified hunk headers**, not current working-tree coordinates.

1. `benchmarks/task-success/calibration/spacefolding-drafts.json` — selected object fields, all 50 IDs/titles/touched paths; selected gold patches enumerated below. Physical JSON line ranges are not useful for these large embedded patch strings.
2. `benchmarks/task-success/calibration/intake-ledger.json` — metadata and selected candidate objects; all 20 selected entries have status `held`, reason `behavioral-judge-policy-unavailable`.
3. Historical base files read using `git show <candidate.repository.baseRevision>:<path>`: `src/providers/llmlingua-compression.ts` lines 1–90; `src/storage/vector-index.ts` lines 1–90; `src/core/retriever.ts` lines 1–90 at D0036 and D0050 bases; `src/mcp/server.ts` lines 1–90 at D0043 base; `src/cli/index.ts` lines 1–90 at D0044 base; `src/pipeline/orchestrator.ts` lines 1–90 at D0045 base; `src/web/server.ts` lines 1–90 at D0049 base.
4. Read-only `git show --format= --name-only <fix>` for D0006, D0019, D0025, D0028, D0029, D0032, D0034, D0038, D0039, D0040, D0046, D0047, D0050 to identify historical public test contamination. Test contents were not retrieved or copied.

## Key Code and Architecture

- `HybridRetriever` depends on a **type-only** repository import. Its runtime imports are query planner and structural indexer. Pass a structural storage fake and deterministic embedding provider to exercise real retrieval without opening SQLite. At D0036 base, `src/core/retriever.ts:62–89` establishes constructor and deterministic structural branch; exact class name `DeterministicEmbeddingProvider` selects that branch.
- MCP server imports SDK Server/transports/schemas, runtime retrieval enums, and a **type-only** orchestrator. Therefore `validateArgs` can be imported without constructing a real pipeline or loading an embedding model. Handler tests can use real in-memory SDK transports/client with a fake pipeline; do not assert private handler-map implementation details.
- `src/web/server.ts:1–3` at D0049 base has only Node HTTP runtime dependencies; pipeline/retriever imports are type-only. This is the cleanest direct-import boundary.
- Vector-index module runtime dependencies are Node module and deterministic cosine similarity; `better-sqlite3` is type-only (`src/storage/vector-index.ts:12–14` at D0020 base). Brute-force tests are dependency-light; sqlite-vec tests are not.
- CLI has broad eager imports, including repository, watcher, compression and embedding providers, MCP, and export/import (`src/cli/index.ts:1–27` at D0044 base). Parsing itself is simple, but importing it may require substantial historical dependency provision/mocking.
- Orchestrator imports `SQLiteRepository` as a runtime value plus scorer/router/ingester/budget/indexer (`src/pipeline/orchestrator.ts:15–37` at D0045 base). Use its real methods with narrow fakes; assess native SQLite loading even when a fake storage object is passed.
- `LlmLinguaCompressionProvider` has only Node child-process/url runtime imports (`src/providers/llmlingua-compression.ts:10–12` at D0012 base). Missing-executable regression requires no Python/model.

## Hidden evidence rules

For every recommendation, inject evaluator-owned Vitest files outside the public patch/task paths. Import the actual historical module from the candidate clone. Base and gold must use identical dependency provisioning and injected tests. Do not copy current source into historical clones. Missing imports/dependencies, collection failures, timeouts, or baseline syntax errors are infrastructure evidence, not the intended behavioral failure. Confirm expected base failure, gold success, and explicit-wrong-patch failure separately before any qualification decision.

Use runtime values, returned objects, calls at external collaborator boundaries, persisted state, or actual child/HTTP effects. No source-text/regex assertions, no snapshots of implementation text, no public tests patched into the task. Runtime error message checks are permissible but should accompany semantic assertions and not be the sole witness.

## Ranked candidate proposals

Effort: L = one small direct-import test; M = fixture/SDK/collaborator setup; H = native dependency or complex import/process boundary. Historical range citations below refer to each candidate's fix revision in the draft JSON. All wrong patches are distinct from gold and no-op.

### 1. D0049 — web retrieval option forwarding (L, strong replacement)

**Evidence:** fix `495dcd64`, `src/web/server.ts:141–163,225–260`. Adds strategy parsing, topK/returnLimit/maxHops validation and forwarding. Previously these options were silently ignored.

**Hidden assertion:** call real `createWebRequestHandler` with a fake pipeline and a request for `/api/retrieve?query=alpha&strategy=graph&topK=7&returnLimit=3&maxHops=0`. Supply a small valid retrieve-result fixture. Assert status 200 and captured `pipeline.retrieve` options equal the requested values. Table-test bad strategy, negative/fractional/unsafe integers, topK=0 rejected with 400 and no pipeline call; maxHops=0 accepted. Test omitted options remain undefined.

**Wrong patch:** parse all integers with the positive-only helper, rejecting zero hops; or validate strategy but omit it from the pipeline call.

**Imports/compatibility:** Node HTTP only at runtime; use response/request doubles implementing the handler's actual methods or ephemeral loopback HTTP with cleanup. No product DB/model.

**Contamination:** prompt says “Align web retrieval option handling” but gives no cases. Derive fixture values independently; fix history reveals exact option list. Calibration, not unseen evaluation.

### 2. D0043 — graph/compression argument validation (L, strong held choice)

**Evidence:** fix `1f005b56`, `src/mcp/server.ts:615–653`. Adds nonempty compression IDs, graph operation/type/endpoints/dependency-array validation, and finite optional weight.

**Hidden assertion:** import `validateArgs`; a valid graph edge with weight=0 must return undefined. Invalid operation, blank endpoint, nested array/nonobject edge, unknown edge type, NaN/Infinity/string weight, and empty dependencies must return a validation error. `compress_context` with valid task and empty IDs rejected; valid IDs accepted.

**Wrong patch:** reject `!weight` (incorrectly rejects zero), or validate only the first dependency. Include a valid first edge and invalid second edge.

**Imports/compatibility:** historical MCP SDK and runtime types module, no actual pipeline. At this base the exported factory is not yet available; direct validation avoids depending on later D0042 export.

**Contamination:** title names validation broadly; gold exposes enum values. Use repository's public contract, not copied public tests. Do not strengthen beyond gold (e.g. weight range [0,1] is not enforced).

### 3. D0012 — asynchronous compressor spawn error (L/M, strong held choice)

**Evidence:** fix `60dbc12c`, `src/providers/llmlingua-compression.ts:74–84`; base lines 32–83 starts a 60-second ready timer, listens for stderr/exit, but lacks an error listener.

**Hidden assertion:** exercise public compression operation with a valid chunk/task and a guaranteed nonexistent absolute python executable. Assert prompt rejection, no uncaught error, and no lingering ready timer. Prefer mocked `spawn` returning EventEmitter child with actual PassThrough streams; emit ENOENT after call and assert operation rejects and fake-timer pending count returns to baseline. A separately bounded real-child probe is an additional witness, not necessary Python execution.

**Wrong patch:** install an error listener that only logs/clears the timer, leaving the promise pending; or reject without clearing timeout. Await bounded rejection and check timer cleanup.

**Imports/compatibility:** Node only. Confirm public method signature before fixture construction. Restore timers/mocks; do not run a model or Python.

**Contamination:** prompt itself explains missing handler, ENOENT and expected rejection: high solution leakage. Keep flagged as calibration-only, not clean holdout.

### 4. D0019 — response-format validation, NOT concise output (L, narrow held choice)

**Evidence:** fix `7fb0af0b`, `src/mcp/server.ts:20–23,88–97,1050–1058`. Gold adds enum/schema and validation, but the assigned `responseFormat` local is not used to change output in this patch.

**Hidden assertion:** `validateArgs({query:'alpha',response_format:'brief'},'retrieve_context')` rejected; concise, detailed, and omitted accepted; numeric/null values rejected. This is executable input-contract behavior.

**Wrong patch:** accept every string or reject all supplied formats. Both positive and negative cases needed.

**Imports/compatibility:** same lightweight SDK-only validation route as D0043.

**Contamination:** title explicitly advertises accepted enum values. Do not write a concise-output test: that behavior belongs to a later commit and would fail this gold. Narrow claim must be reflected in task wording.

### 5. D0050 — graph traversal cap underfill (L/M, strong replacement)

**Evidence:** fix `f9ea73c6`, `src/core/retriever.ts:318–322`: `visited.size + nextFrontier.length` becomes `results.length + nextFrontier.length`. Seed nodes counted in visited should not consume expansion slots.

**Hidden assertion:** fake repository with several search seeds and disjoint dependencies; invoke public `retrieve` with graph strategy, explicit hop count and sufficiently large topK. Assert a connected neighbor formerly excluded appears. Add cycle/shared-neighbor fixture to assert no duplicate results and bounded breadth. Before finalizing exact expected counts, trace caller's computed maxChunks because the gold deliberately retains nextFrontier in the cap expression.

**Wrong patch:** remove cap entirely or replace it with `results.length` only; choose a wide star fixture that differentiates that patch from gold, not just a single edge.

**Imports/compatibility:** actual HybridRetriever, query planner/indexer runtime dependencies; fake storage/embedding avoids SQLite. No private method call required.

**Contamination:** compact commit title and one-line gold identify the counting defect. Historical `tests/retriever-ranking.test.ts` changed in fix; do not copy its graph fixture.

### 6. D0047 — explicit graph strategy defaults (M, strong replacement)

**Evidence:** fix `f8d9418a`, `src/core/retriever.ts:73–78`, `src/pipeline/orchestrator.ts:763–777`, `src/cli/index.ts:95–102`. Omitted hops default to one for graph, but explicit zero survives.

**Hidden assertion:** graph seed A linked to B: omitted hops includes B; explicit zero excludes B. Non-graph request with omitted hops does not gain graph expansion. Add orchestrator collaborator witness that explicit graph options forward maxHops=1 and explicit zero=0. CLI parser should preserve omitted undefined rather than inject zero.

**Wrong patch:** `options.maxHops || 1` enables graph despite explicit zero; or default one for every strategy.

**Imports/compatibility:** core-only first; orchestrator/CLI layers more expensive due eager imports. Avoid qualifying full cross-interface task from only a CLI parser assertion.

**Contamination:** fix changed interface/orchestrator/retriever-ranking tests; keep generated chain identifiers unlike historical fixtures. This candidate overlaps D0050 conceptually but is a separate base/defect.

### 7. D0036 — batch structural lookup without behavior loss (M, replacement)

**Evidence:** fix `7dbd54ad`, `src/core/retriever.ts:329–394,423–519`, `src/storage/repository.ts:357–367`. Adds request-local structural-data cache and bulk code references.

**Hidden assertion:** fake storage offers bulk symbols/references and per-chunk methods that throw if called. Deterministic structural retrieval across several chunks must return the intended symbol target, call each bulk method once, and call per-chunk lookups zero times. Separate storage variant with bulk lookup throwing must still retrieve via per-chunk fallbacks. Repeat a retrieval after changing bulk symbols to detect an incorrectly persistent cache.

**Wrong patch:** treat bulk failure as authoritative empty data; or cache across requests forever.

**Imports/compatibility:** actual retriever; type-only repository import. Construct deterministic provider identity intentionally. A fake call-count assertion measures external storage I/O behavior, not source text.

**Contamination:** task title also includes prose changes; focus public task on batching plus preservation. Historical ranking constants can otherwise reward self-corpus fixtures; use synthetic unrelated symbols.

### 8. D0039 — exact identifier ranking (M, held)

**Evidence:** fix `b24e9603`, `src/core/retriever.ts:527–635,973–1060`, `src/storage/repository.ts:366–415,484–540`. Exact whole identifiers, declarations and references gain weight; partial identifiers and path matching adjusted.

**Hidden assertion:** synthesize declaration of `QuartzDispatchRegistry`, a caller/reference, and a high-frequency partial-name distractor. Public structural retrieval for exact identifier should rank declaration ahead of partial distractor, with a separate lowercase locate query and quoted/path case. Use multiple symbols and control text lengths to avoid accidental lexical winner.

**Wrong patch:** boost every substring occurrence equally to exact declarations; include `QuartzDispatchRegistryLegacy` distractor to kill it. Another plausible wrong patch boosts references above definitions.

**Imports/compatibility:** fake-storage HybridRetriever gives cheap coverage of retriever changes; real repository test is needed to cover SQL scoring changes, adding better-sqlite3. Explicitly declare which surface is measured.

**Contamination:** touches historical structural-indexer tests and self-corpus ranking code. Avoid Spacefolding class names and hardcoded expected score constants; ranking relationships are better evidence.

### 9. D0034 — corpus-derived expansion (M, conditional held)

**Evidence:** fix `0e71a4f0`, `src/core/retriever.ts:345–354,446–525,909–1000`. Uses all indexed symbols to build a stem vocabulary; adds bounded lower-weight terms.

**Hidden assertion:** construct synthetic corpus where query inflection and actual symbol share a conservative stem but exact token does not match. Assert retrieval/ranking improvement for that symbol; change the corpus vocabulary and assert no old-symbol expansion survives. Choose words only after inspecting historical stemSparseTerm so the fixture truly exercises added expansion rather than existing stems.

**Wrong patch:** restore hardcoded query-to-Spacefolding-symbol mapping or cache first corpus vocabulary globally. Cross-corpus second invocation kills both.

**Imports/compatibility:** actual deterministic HybridRetriever, fake bulk symbol API. No model or DB necessary.

**Contamination:** prompt explicitly discusses removal of hardcoded train-on-test tables. This is the most contamination-sensitive ranking candidate; avoid project's own scoring/routing names and benchmark terms. No public test file was listed in its fix, but that does not prove uncontaminated history.

### 10. D0028 — empty iterative retrieval self-heal (M, held)

**Evidence:** fix `8c624906`, `src/mcp/server.ts:532–541`. Calls stats before iterative retrieval and returns empty-index hint.

**Hidden assertion:** real MCP call `iterative_retrieve` with zero stats returns parsed object `{empty:true,chunks:[],suggestedTools:[...]}` and does not call pipeline iterative retrieval. Nonempty index follows normal retrieval and does not claim index-empty. Do not assert hint prose.

**Wrong patch:** treat every empty search result as empty index, or unconditionally return hint even when index populated.

**Imports/compatibility:** MCP factory already exported at this revision; use real in-memory SDK client/server, fake pipeline and minimal normal-result fixture.

**Contamination:** historical `tests/mcp-ux.test.ts` changed; exact hint string is unnecessary and should not become evidence. At this revision suggested tools are legacy project/directory ingest, not later canonical ingest.

### 11. D0029 — empty retrieve/memory self-heal (M, replacement)

**Evidence:** fix `204e8e60`, `src/mcp/server.ts:417–426,479–488,628–646`. Adds guards to retrieve_context and get_relevant_memory; annotations alone are not the regression witness.

**Hidden assertion:** call both actual MCP handlers with stats totalChunks=0 and throwing retrieval/memory collaborators; both must return empty=true, empty chunks and nonempty suggestedTools without touching collaborators. Repeat with stats>0 to confirm ordinary empty search result is not mislabelled empty index.

**Wrong patch:** guard only retrieve_context, leaving memory path unchanged; tests cover both.

**Imports/compatibility:** SDK and type-only pipeline. Keep fixture shape aligned to this older response contract.

**Contamination:** overlaps D0028 and same public MCP UX test history. Distinct handlers, but do not present the pair as independent generalization evidence.

### 12. D0025 — composite diagnostics and ingest empty-content dispatch (M, held)

**Evidence:** fix `f4298271`, `src/mcp/server.ts:689–719,791–811,870–888,915–963,1056–1074`. Includes score-budget forwarding, composite retrieval options/diagnostics, and empty content handling.

**Hidden assertion:** call retrieve_context with score=true,maxTokens=321; assert processContext receives maxTokens. Call get_context_for_task on populated index with topK=7,returnLimit=3,maxHops=0; capture forwarding and inspect returned omitted/dropped/compressed diagnostics from nonempty fake data. For ingest auto with content='' and valid allowed fixture path, assert project/directory ingestion, not item ingestion.

**Wrong patch:** refactor response builder only, forget forwarding options; or repair validateArgs but leave handler's old content!==undefined branch.

**Imports/compatibility:** MCP SDK; temp path confined to existing ingest-root policy; must restore environment and avoid reading real repository. No need for DB/model.

**Contamination:** verbose prompt mentions the three defects. Public mcp-ux tests changed. Gold's `text` alias/auto interaction is not comprehensively repaired; do not require behavior absent from gold. Avoid expanding scope to all schema deduplication details.

### 13. D0020 — batch vector insertion semantics (L for fallback, H for native, held)

**Evidence:** fix `52243894`, `src/storage/vector-index.ts:179–222,275–285`. Adds addMany, SQL transactional insertion and mirrored count maintenance.

**Hidden assertion:** direct-import BruteForceVectorIndex: addMany with two IDs, replace an ID, search vectors and verify replacement and size=2. For native branch, non-null tryCreateSqliteVecIndex, addMany duplicate IDs, reopen, remove missing/existing IDs; size reflects unique entries. Batch containing a dimension mismatch must roll back preceding insertions and preserve count.

**Wrong patch:** implement addMany as Map append/counter += items.length; native variant loops single inserts without transaction, leaving partial batch after mismatch.

**Imports/compatibility:** fallback imports are cheap. Native needs historical better-sqlite3 and sqlite-vec; fail infrastructure validation if extension unavailable rather than silently skipping branch. This is an added API with clean executable semantics, not a preexisting-method bug; label accordingly.

**Contamination:** detailed title describes SQL batching and count goal. Fallback-only tests do not establish transaction/count improvements; cannot qualify the whole task on size smoke test alone.

### 14. D0044 — CLI omitted token budget (L logic/M imports, held)

**Evidence:** fix `44920ef7`, `src/cli/index.ts:38–45,85–103,443–450`. Removes forced 100000 default so adaptive budget can operate.

**Hidden assertion:** parseRetrieveCommandOptions({query:'alpha'}) produces maxTokens undefined; explicit '321' produces 321; '0','-1','1.5' rejected. Inspect built command option/default or exercise parseAsync with fake pipeline to ensure commander no longer injects 100000.

**Wrong patch:** always drop maxTokens, including explicit valid budget; positive case kills it.

**Imports/compatibility:** CLI's broad eager dependencies are the risk. Prefer narrow module mocks for unrelated imports, not fake parser implementation. Do not transplant parser out of historical module.

**Contamination:** title names default change; omission and explicit-value fixtures are straightforward but heavily suggested by gold. Text/help assertions alone are disallowed.

### 15. D0040 — symlink-safe CLI ingest and close (M/H, held)

**Evidence:** fix `b5ac5dd3`, `src/cli/index.ts:331–365,721–730`. lstat and symlink skip at input and recursion; finally closes pipeline.

**Hidden assertion:** run built CLI command against fixture directory containing normal file, file symlink and directory symlink to external sentinel file; capture fake pipeline.ingest calls and assert only normal file ingested. Root symlink is skipped. pipeline.close called on normal success, root skip and thrown read/ingest failure.

**Wrong patch:** lstat only root while recursive walker still follows links; or close only on successful branch.

**Imports/compatibility:** real commander plus mocked pipeline creation/dependencies or isolated deterministic CLI subprocess with explicit temporary DB. No actual source ingestion. POSIX symlinks available in intended Linux environment; platform condition must be explicit.

**Contamination:** tests/interface.test.ts changed; avoid copying file layouts. Security claim is skip-at-check behavior, not race-proof nofollow ingestion (gold does not solve TOCTOU).

### 16. D0045 — split incoming chunk indexing (M/H, held)

**Evidence:** fix `84a6a520`, `src/pipeline/orchestrator.ts:94–101,669–713`. Split parents stored without embeddings, leaves embedded, contains links deduplicated and validated.

**Hidden assertion:** real processContext with split parent P and leaves C1/C2; fake storage and embedding capture calls. Assert parent persisted but not embedded, leaves embedded, exactly P->C1/P->C2 contains links, and no link to absent target. Include reversed input ordering and existing parent with newly supplied child. Use simple fake scorer/router to finish public operation.

**Wrong patch:** skip parent entirely, losing parent storage and graph; or only create links declared on parent, missing child-only updates.

**Imports/compatibility:** orchestrator eager repository/indexer dependencies; fake storage must implement structure cleanup and later scoring access. No real model needed.

**Contamination:** prompt identifies split indexing but not edge cases. Assert external storage/embedding behavior, not private helper existence. Public hidden files must not be included in processContext newChunks corpus.

### 17. D0046 — unreadable nested ingest traversal (M/H, replacement)

**Evidence:** fix `f0121eaa`, `src/pipeline/orchestrator.ts:452–462,482–492,989–1027,1037–1086`. Nested readdir/lstat errors counted and skipped, root read failure still thrown.

**Hidden assertion:** mock only Node fs boundary to throw EACCES on a designated nested directory and ENOENT on a designated entry; real ingestDirectory and ingestProject continue ingesting readable sibling and report skipped counts. Root readdir EACCES rejects. Prefer this to chmod fixture: root execution can bypass permission bits.

**Wrong patch:** swallow root read failure too, returning empty success; or catch readdir but not lstat. Include both failures and both entry points.

**Imports/compatibility:** orchestrator setup as D0045; selective vi.mock node:fs preserving all other exports before module import. Do not mock walker itself.

**Contamination:** historical orchestrator tests changed. Error simulation is deterministic; label it collaborator-boundary coverage, not demonstrated OS permission behavior.

### 18. D0038 — selected scoring isolation / loopback binding (M/H, held)

**Evidence:** fix `f2069c2c`, `src/pipeline/orchestrator.ts:95–143`, `src/mcp/server.ts:362–389`, `src/web/server.ts:300–318`. Explicit chunk IDs filter candidates before scoring/routing; filtered result maps; web defaults loopback. Also contains CLI startup and identifier-ranking changes, so scope is broad.

**Hidden assertion:** real processContext with >50 chunks, explicit subset containing a non-top-50 chunk, fake scorer/router/storage: only selected chunks may be scored/routed/persisted; unknown-only and [] selection produce empty result. MCP score_context must forward selected IDs and exclude other score/reason keys. Separately create startWebServer({port:0,...}) and assert bound address is 127.0.0.1; explicit host honored; close listener.

**Wrong patch:** filter only returned hot/warm/cold arrays, allowing nonselected chunks to be routed/mutated; or bind 0.0.0.0 while changing log/help to loopback.

**Imports/compatibility:** core pipeline import heavy; web-only witness Node-only. Full draft has unrelated ranking/startup changes; qualify only with explicit task scope or expand evidence rather than silently accepting all behavior from one test.

**Contamination:** prompt and changed interface/retriever-ranking tests expose several expected fixes. Preserve prompt's unrelated requirements or clearly narrow curated task before acceptance.

### 19. D0006 — isolation boundary hardening (L narrow/M–H full, replacement)

**Evidence:** fix `f7b9fa92`, `benchmarks/task-success/process-runner.ts:111–127`, `benchmarks/task-success/git-worktree.ts:602–622,810–846`; process-runner also adds natural-descendant drain.

**Hidden assertion:** simplest clean regression: buildChildEnvironment with owned distinct temporary home/temp directories and allowlist=['TZ']; assert TZ='UTC', CI/NO_COLOR/LANG/LC_ALL absent, and parent secret absent. Empty allowlist selects no optional fixed keys. Separate applyControlPatch/collectWorktreeChanges calls on an ordinary non-owned repo must reject before mutation. Higher-effort extension: bounded Node leader exits leaving same-group delayed marker writer; promise settlement must mean descendant cannot later write marker.

**Wrong patch:** filter fixed keys but merge process.env afterward; or authorize any absolute existing repo rather than active runner-owned clone.

**Imports/compatibility:** process-runner is Node-only. Git helper needs system git and runner schema dependencies; POSIX process tests require outer evaluator bounds and cleanup. Tests create only disposable fixture repos, never mutate source repo metadata.

**Contamination:** directly related to judge infrastructure, with extensive historical task-success tests changed. Strong conceptual leakage and correlated evaluator implementation. Keep such a task separate from product-behavior conclusions. Narrow environment test alone does not attest the whole hardening patch.

### 20. D0032 — persistent vec0 reuse (H, conditional held)

**Evidence:** fix `ebba646b`, `src/storage/vector-index.ts:42–49,50–139`, `src/storage/repository.ts:647–670`. Removes unconditional vec0 drop/reload; dimension metadata determines rebuild.

**Hidden assertion:** real temporary SQLite DB with actual sqlite-vec, canonical embeddings and vec index: same-dimension reopen preserves search results and does not rebuild; dimension change rebuilds once and excludes incompatible embeddings. Observe actual SQL effects via SQLite trace/authorizer or stable persisted state, with rebuild count as supplementary evidence. A constant-return getVectorIndexRebuildCount fake must not satisfy the test. Populate canonical embeddings using that historical schema.

**Wrong patch:** never rebuild any existing vec table, even after dimension switch; or fake rebuild counter while retaining DROP/reload. Test dimension switch and actual SQL/table effects, not just new counter getter.

**Imports/compatibility:** requires historical better-sqlite3 Node-22 ABI and sqlite-vec platform binary. `tryCreateSqliteVecIndex` catches failures and returns null; do not silently fallback/skip and call it behavioral success. Without native provisioning, reject/hold rather than force acceptance.

**Contamination:** public storage-schema/vector-index tests changed. Title also claims FTS VACUUM integrity, but shown gold contains no corresponding FTS change; do not invent an FTS regression witness. Added getter by itself is not sufficient evidence.

## Initial choices to reject or replace

- **D0018** (`adda32ff`, orchestrator lines 467–484): adds getSymbolsForChunk wrapper with catch->[]. Executable API test possible, but no preexisting regression; lower value than recommendations above. Reject rather than count a missing-method failure as bug evidence.
- **D0021**: advertised structuredContent capability is metadata-only; prefer real emitted/consumed behavior from a later feature commit if separately curated. Not a clean behavioral regression here.
- **D0024** (`e42053a5`, repository lines 28–39): explicit busy_timeout=5000 may equal better-sqlite3's existing default. Do not claim base-fail/gold-pass without checking historical dependency behavior. PRAGMA or timing test could pass both; likely reject.
- **D0031**: ambient optional-dependency declaration only. Static typing fix, no real runtime behavior to test with Vitest assertions.
- **D0033**: benchmark file-level BM25F fairness rewrite is viable research behavior in principle but dependency-heavy evaluate.ts entrypoint, broad ranking semantics and self-evaluation contamination make it weaker for this first 20. Its full patch was not selectively reviewed here; held/defer, not a substantive defect finding.
- **D0041** (`bffcfd0a`, CLI line 446 and MCP line 214): description-only topK terminology changes; no changed execution behavior.
- **D0042** (`c0acad92`, MCP lines 336–343,753–790): exports/renames existing server factory for tests; behavior unchanged. Reject testability-only task.
- **D0008/D0023/D0004** inspected as alternatives but not selected: new bounded process runner, cross-encoder provider, checkout snapshot subsystem are added features. They can be specified behaviorally but add more new-API implementation work than regression curation. D0023 must never download a model during hidden evaluation. D0048 deletes unused rank-fusion helper and is also not a useful regression.

## Contamination and historical compatibility checklist

1. Draft flags `mentionsTouchedFiles:false` etc. are syntactic generator checks, not a completed contamination review. Prompt prose can contain implementation instructions without a filename; D0012 is the clearest example.
2. Fix commits frequently include public tests excluded by includeTests=false from gold. Excluding their diffs does not remove them from Git history. Agent access to fix commit objects/logs or calibration JSON containing the gold patch leaks the answer. Materialize source-only base clones with unavailable fix objects/artifacts for agent runs, or explicitly label exposed-history calibration.
3. Check base history too: older public tests may cover much of the target. Do not place hidden fixtures in tests that are copied into the public clone or ingested as project context. No holdout/generalization claim for this repository-derived calibration pool.
4. Freeze each candidate's base and source imports. Historical APIs differ: old MCP suggestedTools are legacy names; response_format validation precedes actual concise responses; graph defaults change over time; old vector interface lacks addMany. Current-tree helpers are not compatible evidence by assumption.
5. Dependency installation was not performed and historical manifests/lockfiles were not exhaustively inspected. The scout established source-level import boundaries, not actual Vitest 4.1.9 transform/SDK/native compatibility. Runner must resolve `.js` TypeScript import specifiers consistently and isolate mocks per candidate.
6. Full-commit scope versus a narrow regression matters for D0006, D0020, D0025, D0038, D0039. A curated task can state a narrower behavioral requirement, but should not claim comprehensive correctness of every gold hunk from a single witness.

## Start Here

Start with **D0049 `src/web/server.ts` at its declared base**, then D0043 validation and D0012 spawn-error handling. These offer the fastest genuine behavior witnesses with fewest runtime dependencies. Next build one reusable hidden MCP transport fixture and one fake-storage deterministic-retriever fixture, while keeping test evidence outside public task patches. Defer native D0032 until actual dependency compatibility is demonstrated.

## Validation and residual risks

Inspection only: structured Node JSON filtering and read-only `git show`. No tests, installs, qualification, source changes or data changes. Artifact written outside repository per runtime output contract. The exact regression fixtures, mutation-kill power, gold compatibility, dependency provisioning, timing cleanup, and contamination isolation remain unverified. Recommendations are ranked engineering proposals, not accepted tasks.

```acceptance-report
{
  "criteriaSatisfied": [{"id":"criterion-1","status":"satisfied","evidence":"Read-only 50-candidate inventory, 20 ranked behavioral proposals with explicit wrong patches, dependency risks, source hunk references, and rejected initial choices."}],
  "changedFiles": [],
  "testsAddedOrUpdated": [],
  "commandsRun": [{"command":"Structured Node filtering of calibration JSON and read-only git show of historical source/imports/changed paths","result":"passed","summary":"Inspected candidate metadata, selected gold patches, historical import boundaries and public test paths; no test execution."}],
  "validationOutput": ["50 candidates; 20 initially selected/held; 0 accepted; qualificationExecuted=false."],
  "residualRisks": ["No base/gold/wrong-patch tests executed; fixture proposals remain unverified.","Historical SDK/native dependency compatibility not established.","Calibration prompts and accessible fix history can leak solutions; ranking and judge-infrastructure tasks have additional correlated contamination.","D0032 requires native sqlite-vec evidence; D0024 may be behaviorally redundant with dependency defaults."],
  "diffSummary":"No repository changes; scout artifact only.",
  "reviewFindings":["Do not accept description-only D0041, test-factory export D0042, or declaration-only D0031 as behavioral regressions.","D0019 gold validates response_format but does not implement concise output."],
  "manualNotes":"Inspection evidence only. No qualification or test-pass claim. Artifact output is outside repository. Git staging state was not inspected or changed."
}
```
