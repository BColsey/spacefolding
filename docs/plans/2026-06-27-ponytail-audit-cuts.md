# Ponytail Audit Cuts — Implementation Plan

> **Historical / executed.** The cuts were applied. The task sequence below is
> retained as an audit trail, not current implementation instruction. See
> [`current-roadmap.md`](current-roadmap.md).

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Apply ~660 lines of verified over-engineering cuts from the 2026-06-27 repo-wide ponytail audit (43 confirmed findings, deduplicated to 30 cuts), each landing green.

**Architecture:** 7 sequenced commits, lowest-risk-first. Every commit ends with `tsc --noEmit` clean and `npx vitest run` green. Cuts that touch the same file or share a dependency are ordered so later edits incorporate earlier ones (notably `scorer.ts` is rewritten by both C8 and C10; `AppConfig` is deleted by C17 so C8's cycle-hazardous retype is dropped). Two cuts (C10, C21) change symbols exported to `benchmarks/` via `await import('../dist/…')`, so they need a rebuild and benchmark-source edits.

**Tech Stack:** TypeScript (Node16/ESM, `strict`, no `noUnusedLocals`), vitest, `tsc --noEmit` as the lint gate, better-sqlite3 + sqlite-vec, @huggingface/transformers.

---

## How to use this plan

- **Adapted TDD.** These are deletions/refactors, not new features — there is no failing-test-first step. The safety net is the existing build + suite. Per task: (1) apply the exact edits, (2) `npx tsc --noEmit`, (3) `npx vitest run` (targeted file when noted), (4) commit. If `tsc` or `vitest` regresses, the edit is wrong — revert and re-check the call-site list.
- **Exactness is load-bearing.** Every edit was enumerated by one agent and independently re-grepped by a second. Items marked `⚠ FIX` are corrections the second agent caught — apply the corrected form, not the original. Line numbers were current as of 2026-06-27; if the file has drifted, re-anchor on the symbol text, not the number.
- **`benchmarks/` imports compiled output.** Benchmark scripts resolve collaborators via `await import('../dist/…')` (typed `any`, so `tsc` stays green), then run against the built `dist/`. For C10 and C21, run `npm run build` after editing benchmarks before executing them.
- **Exclude** `corpora/`, `node_modules/`, `dist/`, `data/`, `.git/` from all greps. `corpora/` is third-party benchmark fixtures, not project code.
- **Out of scope:** correctness bugs, security, performance (those route to a normal review). Several tempting cuts were *refuted* by the audit's adversarial pass — do not "also tidy" them (see **Do NOT cut** at the end).

## Cut summary

| ID | Cut | Tag | Risk | ~L | Commit |
|----|-----|-----|------|----|--------|
| C1 | delete `tests/seed-data.ts` | delete | low | 132 | 1 |
| C3 | delete `git-aware.ts` + `GitChange` type | delete | low | 80 | 1 |
| C11 | delete `ingestAndProcess()` + its test | delete | low | 14 | 1 |
| C12 | delete `providers/index.ts` barrel | delete | low | 13 | 1 |
| C13 | delete `findChunkByMetadata()` | delete | low | 12 | 1 |
| C19 | delete `resetTreeSitterChunker()` | delete | low | 6 | 1 |
| C20 | delete `classifyChunks()` export | delete | low | 5 | 1 |
| C27 | delete dead `plan.structuralQuery` field | delete | low | 2 | 1 |
| C5 | delete `config.example.json` + doc | delete | low | 34 | 2 |
| C17 | delete dead `AppConfig` interface | delete | low | 7 | 2 |
| C9 | delete unreachable `searchByVector` brute-force branch | delete | low | 15 | 2 |
| C15 | drop `LLMCompressionConfig.modelField/messagesField` | yagni | low | 8 | 2 |
| C16 | drop `USE_GPU` env + `describeTool()` wrapper | yagni | low | 7 | 2 |
| C25 | inline `current-version.ts` into `schema.ts` | yagni | low | 3 | 2 |
| C28 | drop `'semantic'` chunk-strategy alias | yagni | low | 2 | 2 |
| C29 | drop `StructuralIndexerOptions.python` field | yagni | low | 2 | 2 |
| C30 | cosmetic bundle (5 sub-cuts) | delete | low | 5 | 2 |
| C6 | dedup 4 helpers chunker↔tree-sitter-chunker | shrink | low | 49 | 3 |
| C14 | reuse `inferLanguageFromPath`, drop dup | delete | low | 11 | 3 |
| C18 | shrink `detectLanguage()` → Record lookup | shrink | low | 7 | 3 |
| C22 | inline `updateChunk()` → `storeChunk()` | shrink | low | 4 | 3 |
| C23 | drop inert `CrossEncoderPipeline` intersection | shrink | low | 4 | 3 |
| C24 | drop `VALID_/WEB_RETRIEVAL_*` aliases (cli+web) | shrink | low | 4 | 3 |
| C26 | shrink `findPythonScript()` triple probe | shrink | low | 3 | 3 |
| C4 | dedup dataset validators → `dataset-loaders.ts` | shrink | med | 78 | 3 |
| C7 | drop single-impl `StorageProvider` interface | yagni | low | 24 | 4 |
| C8 | drop `RoutingConfig/Weights/Thresholds` hierarchy | yagni | med | 18 | 5 |
| C21 | inline `createRepository()` factory | yagni | med | 5 | 6 |
| C10 | collapse `TokenEstimator` iface + class | yagni | med | 15 | 7 |

> Net ≈ **−660 lines, −0 deps**. No installed dependency becomes removable (every alt provider is a wired fallback; `web-tree-sitter-chunker` is a documented opt-in).

---

## Commit 1 — Pure dead-code deletes (zero call-site edits)

Each is a confirmed-no-importer deletion. Bundle into one commit or split — all independent.

### Task 1.1 — C1: delete `tests/seed-data.ts`  · delete · low · ~132 L

**Edits:**
- Delete the entire file `tests/seed-data.ts` (exports `getSeedChunks()`/`getSeedTask()`; no importer; vitest only loads `tests/**/*.test.ts` so it never ran).
- `⚠ FIX` (stale doc): `docs/plans/2026-06-24-quality-then-publish.md:41` — remove the sentence `A tests/seed-data.ts helper exists for fixtures.`

**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `chore(tests): delete dead seed-data fixture`

### Task 1.2 — C3: delete `git-aware.ts` + `GitChange`  · delete · low · ~80 L

**Edits:**
- Delete file `src/core/git-aware.ts` (75 L; `parseGitDiff`/`scoreGitChanges`/`getRecentGitChanges`; no importer, not in any barrel).
- `src/types/index.ts`: delete the blank separator at `:346` + the `GitChange` interface at `:347-351` (6 lines). Keep the blank before `ExportData`.

**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(core): delete dead git-aware.ts and unused GitChange type`

### Task 1.3 — C11: delete `ingestAndProcess()`  · delete · low · ~14 L

**Edits:**
- `src/pipeline/orchestrator.ts`: delete lines `:192-206` (the `/** Convenience: ingest text and run pipeline */` JSDoc + the `ingestAndProcess` method). Leave `processContext` (ends `:190`) and `getRelevantMemory` (starts `:208`).
- `tests/orchestrator.test.ts`: delete the `it('stores split ingestAndProcess chunks…')` block at `:410-447` (the sole consumer).

**Verify:** `npx tsc --noEmit && npx vitest run tests/orchestrator.test.ts`
**Commit:** `refactor(pipeline): remove dead PipelineOrchestrator.ingestAndProcess()`

### Task 1.4 — C12: delete `providers/index.ts` barrel  · delete · low · ~13 L

**Edits:**
- Delete file `src/providers/index.ts` (13 L, 12 re-exports, zero consumers — everyone imports the `.js` subpath directly).

**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(providers): delete unused index.ts barrel`

### Task 1.5 — C13: delete `findChunkByMetadata()`  · delete · low · ~12 L

**Edits:**
- `src/storage/repository.ts`: delete `:265-277` (the `/** Find a chunk by a key-value pair in its JSON metadata */` JSDoc + the `findChunkByMetadata` method). Keep sibling `findChunkByContentHash` at `:279` (live).

**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(storage): delete orphaned findChunkByMetadata()`

### Task 1.6 — C19: delete `resetTreeSitterChunker()`  · delete · low · ~6 L

**Edits:**
- `src/core/tree-sitter-chunker.ts`: delete `:24-29` (the `/** Reset state (for testing). */` JSDoc + `resetTreeSitterChunker`). Sibling `resetWebTreeSitterChunker` *is* called — leave it.

**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(chunker): delete dead resetTreeSitterChunker helper`

### Task 1.7 — C20: delete `classifyChunks()` export  · delete · low · ~5 L

**Edits:**
- `src/core/classifier.ts`: delete `:36-42` (blank + the `classifyChunks` one-liner + its JSDoc). Keep `classifyChunk` (singular).
- `src/core/index.ts:1`: `export { classifyChunk, classifyChunks } from './classifier.js';` → `export { classifyChunk } from './classifier.js';`

**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(core): remove unused classifyChunks barrel export`

### Task 1.8 — C27: delete dead `plan.structuralQuery`  · delete · low · ~2 L

**Edits:**
- `src/core/query-planner.ts`: delete the `structuralQuery: StructuralQuery;` field (`:13`); delete `const structuralQuery = parseStructuralQuery(query);` (`:266`); delete the `structuralQuery,` property (`:280`). Keep the `StructuralQuery` import on `:1` (still used by `parseStructuralQuery`).
- `tests/query-planner.test.ts`: delete the two assertions `:242` (`toHaveProperty('structuralQuery')`) and `:252` (`plan.structuralQuery`).

**Verify:** `npx tsc --noEmit && npx vitest run tests/query-planner.test.ts tests/rag.test.ts`
**Commit:** `refactor(query-planner): delete dead plan.structuralQuery field`

---

## Commit 2 — Dead exported surface, config, stubs (tiny, same shape)

### Task 2.1 — C5: delete `config.example.json`  · delete · low · ~34 L

**Edits:**
- Delete `config.example.json` (34 L; documents a schema with **no loader** — real routing config is `DEFAULT_ROUTING_CONFIG` in `src/core/router.ts:9`, the rest is env vars).
- `docs/configuration.md:276`: replace `Routing weights can be tuned through \`config.example.json\`:` with `Routing weights are defined as \`DEFAULT_ROUTING_CONFIG\` in \`src/core/router.ts\` and applied via \`src/cli/index.ts\`:` (keep the JSON block at `:278-293`).

**Verify:** `npx tsc --noEmit && npx vitest run && ! grep -rn "config.example" --include="*.md" --include="*.ts" . | grep -vE 'node_modules|/dist/|/corpora/|/.git/'`
**Commit:** `chore: delete unbacked config.example.json and fix dangling doc ref`

### Task 2.2 — C17: delete dead `AppConfig` interface  · delete · low · ~7 L  ⚠ LAND BEFORE C8

**Edits:**
- `src/types/index.ts`: delete `:330-337` (the `// --- App Configuration ---` comment + the `AppConfig` interface incl. its dead `routing: RoutingConfig` field). Keep the blank at `:338` as separator before `// --- Feature Types ---`.

This is what makes C8's edit #4 unnecessary (AppConfig.routing is gone with it).
**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(types): remove dead AppConfig interface`

### Task 2.3 — C9: delete unreachable `searchByVector` brute-force branch  · delete · low · ~15 L

**Edits:**
- `src/storage/repository.ts:18`: delete `import { cosineSimilarity } from '../providers/deterministic-embedding.js';` (the function stays live in `scorer.ts`/`vector-index.ts`; only this file's import dies).
- `src/storage/repository.ts`: replace the whole `searchByVector` method (`:649-672`) with:
```ts
searchByVector(queryEmbedding: number[], topK: number = 50): { chunkId: string; score: number }[] {
  if (queryEmbedding.length === 0) return [];
  if (!this.vectorIndex || this.vectorIndex.dimensions() !== queryEmbedding.length) {
    this.initVectorIndex(queryEmbedding.length);
  }
  return this.vectorIndex!.search(queryEmbedding, topK);
}
```
- `⚠ FIX` (stale JSDoc): the doc comment at `:648` says "otherwise falls back to brute-force" — replace the whole comment with `/** Vector similarity search via the ANN index (sqlite-vec, or in-memory brute-force initialized by initVectorIndex). */` so it no longer advertises a branch that's gone.

**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(storage): drop unreachable searchByVector brute-force fallback`

### Task 2.4 — C15: drop `LLMCompressionConfig.modelField/messagesField`  · yagni · low · ~8 L

**Edits** (all in `src/providers/llm-compression.ts`):
- Delete the two interface fields + JSDoc at `:19-22` (`modelField?: string;` / `messagesField?: string;`).
- Replace `:74-91` (class field type + ctor) dropping the two stored fields — `Required<Pick<…, 'endpoint'|'apiKey'|'model'|'maxTokens'>> & { headers: Record<string,string> }`, ctor assigns only those five.
- Replace `:120-128`: computed keys `[this.config.modelField]:` / `[this.config.messagesField]:` → plain `model:` / `messages:`.

(Sole caller `cli/index.ts:140` never sets the dropped fields; `headers` already covers custom-provider injection.)
**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(compression): drop unused modelField/messagesField from LLMCompressionConfig`

### Task 2.5 — C16: drop `USE_GPU` + `describeTool()` wrapper  · yagni · low · ~7 L

**Edits:**
- `src/mcp/server.ts`: delete `const USE_GPU = process.env.USE_GPU === '1';` (`:15`); delete the `describeTool` function + trailing blank (`:31-36`).
- Unwrap all 16 call sites — `description: describeTool('X')` → `description: 'X'` (for multi-line wrapped ones, collapse to one line). Line ranges: `138-140, 169, 194-196, 202, 218, 251-253, 277-279, 285-287, 315-317, 344-346, 365-367, 376-378, 412-414, 421-423, 463-465, 511-513`.
- `.env.example:29`: delete `USE_GPU=0`.
- `docs/configuration.md:45`: delete the `| \`USE_GPU\` | … |` table row.

(The default `USE_GPU=0` means the GPU-suffix branch never fired — descriptions are byte-identical to current client-visible output.)
**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(mcp): drop USE_GPU env knob and describeTool wrapper`

### Task 2.6 — C25: inline `current-version.ts` into `schema.ts`  · yagni · low · ~3 L

**Edits:**
- `src/storage/schema.ts:1`: replace `import { CURRENT_VERSION } from './current-version.js';` with `export const CURRENT_VERSION = 5;`
- `src/storage/schema.ts:235`: delete the now-dead `export { CURRENT_VERSION };` (and the preceding blank if it leaves a trailing blank).
- Delete file `src/storage/current-version.ts` (2 L). All downstream consumers import `CURRENT_VERSION` from `schema.js` unchanged.

**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(storage): inline current-version.ts into schema.ts`

### Task 2.7 — C28: drop `'semantic'` chunk-strategy alias  · yagni · low · ~2 L

**Edits** (`src/core/chunker.ts`):
- `:10`: `strategy: 'auto' | 'recursive' | 'code' | 'markdown' | 'semantic';` → `strategy: 'auto' | 'recursive' | 'code' | 'markdown';`
- `:187`: delete `case 'semantic':` (it falls through to `case 'recursive':`; `detectStrategy()` never returns `'semantic'`).

**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(chunker): drop dead 'semantic' strategy enum alias`

### Task 2.8 — C29: drop `StructuralIndexerOptions.python`  · yagni · low · ~2 L

**Edits** (`src/providers/structural-indexer.ts`):
- `:20`: delete `python?: string;` (all 3 instantiations omit it; `PYTHON` env already covers override).
- `:153`: `this.options.python ?? process.env.PYTHON ?? 'python3',` → `process.env.PYTHON ?? 'python3',`

**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(structural-indexer): drop unused python option field`

### Task 2.9 — C30: cosmetic bundle (5 sub-cuts)  · delete · low · ~5 L

> Sub-cut (a) `ContextScorer._tokenEstimator` is **omitted** — C10 removes `TokenEstimator` entirely (superset). Do not duplicate.

**Edits:**
- `src/pipeline/orchestrator.ts:918`: `for (const result of retrieval.slice(0, retrieval.length)) {` → `for (const result of retrieval) {` (identity slice).
- `src/types/index.ts:213`: delete `export declare function cosineSimilarity(a: number[], b: number[]): number;` (dead ambient stub; real impl at `providers/deterministic-embedding.ts:20`, which every caller imports). `⚠ FIX`: there is **no** comment directly above `:213` — do not delete the `// --- Provider Interfaces ---` comment below it.
- `src/cli/index.ts:30`: add `EmbeddingQuality` to the `import type { … } from '../types/index.js';`.
- `src/cli/index.ts:33`: delete `type EmbeddingProviderName = 'local' | 'gpu' | 'deterministic';` (verbatim dup of `EmbeddingQuality`).
- `⚠ FIX` (stale lines): the 3 usages are at **`:39`, `:166`, `:187`** (the audit's `41/168/189` were off by 2). Change `EmbeddingProviderName` → `EmbeddingQuality` at: `EmbeddingProviderConfig.providerName` field (`:39`), `getEmbeddingProviderName()` return type (`:166`), `getDefaultEmbeddingModel(providerName: …)` param (`:187`). `getEmbeddingProviderName()` on `:202` needs no edit.
- `src/core/watch-paths.ts:51`: `export function isSymlinkPath` → `function isSymlinkPath` (sole caller is `:72`, same file).
- `src/core/router.ts:24`: `constructor(private config: RoutingConfig = DEFAULT_ROUTING_CONFIG) {}` → drop the `= DEFAULT_ROUTING_CONFIG` default (all callers pass it explicitly). Low-value; harmless to skip if you prefer the ergonomic default.

**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor: drop dead stub/alias/param in cosmetic bundle`

---

## Commit 3 — Dedup & shrink (behavior-preserving)

### Task 3.1 — C6: dedup 4 helpers between chunker.ts ↔ tree-sitter-chunker.ts  · shrink · low · ~49 L

Canonicalize **all 4 in `tree-sitter-chunker.ts`** (the module `chunker.ts` already depends on), import into `chunker.ts`. (The audit hint's "put `applyOverlap` in chunker" would *create* a cycle — this direction avoids it.)

**Edits** (`src/core/tree-sitter-chunker.ts`):
- `:67`: add `export` to `findImportEnd`.
- `:358-361`: add `export` to `codePrefix`.
- `:363-368`: add `export` to `formatCodeChunk`.
- `:370-396`: replace the whole `applyOverlap` block (incl. its stale doc comment) with the exported version using the `[…]` (U+2026) marker — body identical to `chunker.ts`'s but with `export`.

**Edits** (`src/core/chunker.ts`):
- `:4`: extend the import — `import { applyOverlap, codePrefix, findImportEnd, formatCodeChunk, splitCodeWithTreeSitter } from './tree-sitter-chunker.js';`
- delete local `findImportEnd` (`:308-323`), local `codePrefix`+`formatCodeChunk` (`:444-454`), and the overlap section-header + local `applyOverlap` (`:497-523`).

**Verify:** `npx tsc --noEmit && npx vitest run tests/chunker.test.ts tests/web-tree-sitter-chunker.test.ts`
**Commit:** `refactor(chunker): dedup findImportEnd/codePrefix/formatCodeChunk/applyOverlap`

### Task 3.2 — C14: reuse `inferLanguageFromPath`, drop `languageFromPath()`  · delete · low · ~11 L

**Edits** (`src/core/context-pack.ts`):
- After `:2`, add `import { inferLanguageFromPath } from './ingester.js';`
- `:143`: `const candidate = chunk.language ?? languageFromPath(chunk.path);` → `const candidate = chunk.language ?? (chunk.path ? inferLanguageFromPath(chunk.path) : undefined);` (guard needed — canonical sig is `(filePath: string)`, `chunk.path` is optional).
- delete the stale-subset `languageFromPath()` (`:149-160` + one adjacent blank).

Strictly an improvement — `inferLanguageFromPath` recognizes 20 extensions vs the dup's 8.
**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(context-pack): drop languageFromPath dup, reuse canonical inferLanguageFromPath`

### Task 3.3 — C18: shrink `detectLanguage()` → Record lookup  · shrink · low · ~7 L

**Edits** (`src/cli/index.ts:765-774`): replace the if-chain with:
```ts
const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  '.ts': 'typescript', '.tsx': 'typescript', '.js': 'javascript', '.jsx': 'javascript',
  '.py': 'python', '.rs': 'rust', '.go': 'go', '.java': 'java',
};
function detectLanguage(filePath: string): string | undefined {
  return LANGUAGE_BY_EXTENSION[extname(filePath).toLowerCase()];
}
```
(`extname` already imported at `:27`; sole caller `:642` unchanged.)
**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(cli): shrink detectLanguage if-chain to Record lookup`

### Task 3.4 — C22: inline `updateChunk()` → `storeChunk()`  · shrink · low · ~4 L  ⚠ AFTER C7

**Edits:**
- `src/storage/repository.ts`: delete `updateChunk` (`:167-169` + trailing blank) — pure delegate to `storeChunk` (which already does `INSERT … ON CONFLICT DO UPDATE`).
- `src/pipeline/orchestrator.ts`: `this.storage.updateChunk(x)` → `this.storage.storeChunk(x)` at `:413`, `:809`, `:846`.
- `src/types/index.ts:251`: delete the `updateChunk(chunk: ContextChunk): void;` interface line. **Skip this if C7 (Task 4.1) already deleted the whole `StorageProvider` interface.**

**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(storage): inline updateChunk delegate into storeChunk`

### Task 3.5 — C23: drop inert `CrossEncoderPipeline` intersection  · shrink · low · ~4 L

**Edits** (`src/providers/cross-encoder-reranker.ts:10-14`): replace the 5-line type with:
```ts
type CrossEncoderPipeline = (inputs: [string, string]) => Promise<unknown>;
```
(File-private type; the `& { /* marker */ }` declared no members. The `as Promise<CrossEncoderPipeline>` cast at `:91` stays valid.)
**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(reranker): drop inert CrossEncoderPipeline intersection marker`

### Task 3.6 — C24: drop `VALID_/WEB_RETRIEVAL_*` aliases (cli + web)  · shrink · low · ~4 L

> **Do NOT** touch the twins in `src/mcp/server.ts:20-21` — their `readonly string[]` widening is load-bearing for `.includes(args.strategy as string)` (verified: removing them fails `tsc` with TS2345). cli/web are safe: their `.includes()` casts to the exact union.

**Edits** (`src/cli/index.ts`): delete the two aliases (`:36-37`); at `:87-93` use `RETRIEVAL_MODES`/`RETRIEVAL_STRATEGIES` directly (already imported `:31`).
**Edits** (`src/web/server.ts`): delete the two aliases (`:7-8`); at `:139-142` and `:147-150` use `RETRIEVAL_MODES`/`RETRIEVAL_STRATEGIES` directly (imported `:5`).

**Verify:** `npx tsc --noEmit && npx vitest run` (verifier confirmed exit 0 with both edits applied.)
**Commit:** `refactor(cli,web): drop redundant VALID_/WEB_RETRIEVAL_* aliases`

### Task 3.7 — C26: shrink `findPythonScript()` triple probe  · shrink · low · ~3 L

**Edits** (`src/providers/structural-indexer.ts:681-692`): replace with:
```ts
function findPythonScript(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(process.cwd(), 'scripts', 'structural-indexer.py'),
    join(here, '..', '..', 'scripts', 'structural-indexer.py'),
    join(here, '..', '..', '..', 'scripts', 'structural-indexer.py'),
  ];
  // ponytail: .find(existsSync) short-circuits on first hit, same order as the prior triple probe
  return candidates.find(existsSync) ?? null;
}
```
(All imports already present; sole caller `:145`.)
**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(structural-indexer): shrink findPythonScript triple probe`

### Task 3.8 — C4: dedup dataset validators → `benchmarks/dataset-loaders.ts`  · shrink · med · ~78 L

**Create** `benchmarks/dataset-loaders.ts` exporting `errorMessage`, `isRecord`, `requireStringField(label, task, field, index, datasetPath)`, `requireStringArrayField(label, …)`, plus aliases `requireTaskString`/`requireTaskStringArray` (= the field validators; the `label` arg preserves each script's error prefix). Full content is in the workflow transcript (`wy0ttyb1w` → cut C4 edits[0].detail) — copy verbatim.

**Per-file edits** (delete the local defs, add the import, pass the label at call sites):

| File | Delete local defs | `⚠ FIX` corrected range | Add import | Call-site label |
|------|-------------------|--------------------------|-----------|-----------------|
| `evaluate.ts` | errorMessage/isRecord/requireStringField/requireStringArrayField | `:406-442` (not 441) | all 4 | `'Benchmark'` at `:451,473-476` |
| `ablation.ts` | errorMessage/isRecord/requireTaskString/requireTaskStringArray | `:103-139` (not 134) | all 4 | `'Ablation'` at `:188-191` |
| `e2e-benchmark.ts` | errorMessage/isRecord/requireStringField (`:294-315`) + requireStringArrayField (`:323-336`); keep `optionalStringField` (`:317-321`) | as-is | all 4 | `'E2E'` at `:351-352,366` |
| `profile-retrieval.ts` | isRecord+requireTaskString (`:111-128`); errorMessage (`:151-153`) | as-is | errorMessage/isRecord/requireTaskString | `'Profiler'` at `:144-145` |
| `generate-tasks.ts` | errorMessage (`:419-421`) | as-is | errorMessage | — |
| `check-acceptance.ts` | errorMessage (`:124-126`); isRecord (`:128-130`) | as-is | errorMessage/isRecord | — |
| `compression-comparison.ts` | errorMessage/isRecord/requireTaskString/requireTaskStringArray | `:56-92` (not 90) | all 4 | `'Compression'` at `:109-112` |
| `claim-protocol.ts` | isRecord (`:100-102`) **only** (its requireText/requireTextArray have a different signature — leave them) | as-is | isRecord | — |

> The `⚠ FIX` ranges matter — the originals undercounted closing braces and would orphan stray `}`/`return` lines (compile break). `src/core/retriever.ts` has its *own* local `errorMessage` (different scope) — do not touch it.

**Verify:** `npx tsc --noEmit -p benchmarks/tsconfig.json 2>&1 | grep -vE 'TS6059|TS5097|TS6307' | grep -E 'evaluate|ablation|e2e-benchmark|profile-retrieval|generate-tasks|check-acceptance|compression-comparison|claim-protocol|dataset-loaders'` (no validator-related errors = pass), then `npx vitest run tests/benchmark-secondary-cli.test.ts`
**Commit:** `refactor(benchmarks): dedup dataset validators into dataset-loaders.ts`

---

## Commit 4 — Drop single-impl `StorageProvider` interface

### Task 4.1 — C7: drop `StorageProvider` interface  · yagni · low · ~24 L  ⚠ BEFORE C22

**Edits:**
- `src/types/index.ts`: delete the `StorageProvider` interface (`:246-269`). Keep one blank separator between `DependencyAnalyzer` and the `// --- MCP Tool Types ---` comment.
- `src/storage/repository.ts:11`: remove `StorageProvider,` from the `import type { … }` block.
- `src/storage/repository.ts:22`: `export class SQLiteRepository implements StorageProvider {` → `export class SQLiteRepository {`.

(Every consumer — orchestrator, retriever, tests, benchmarks — types against the concrete `SQLiteRepository`.)
**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(types): drop single-impl StorageProvider interface`

---

## Commit 5 — Drop `RoutingConfig/Weights/Thresholds` hierarchy

### Task 5.1 — C8: drop routing-config type hierarchy  · yagni · med · ~18 L  ⚠ AFTER C17; coordinate with C10

> **Drop the audit's "edit #4" entirely** (it would retype `AppConfig.routing` and triggers a *definite* `types↔router` import cycle). C17 already deleted `AppConfig`, so there is nothing to retype. Benchmark files resolve these symbols via `await import('../dist/…')` → typed `any` → not type-checked, no edit needed (noted for completeness).

**Edits:**
- `src/types/index.ts`: delete `:193-211` (the `// --- Routing Configuration ---` comment + `RoutingWeights`/`RoutingThresholds`/`RoutingConfig`). Leave one blank line before `export declare function cosineSimilarity`.
- `src/core/router.ts:1-24`: drop `RoutingConfig` from the type import; change `export const DEFAULT_ROUTING_CONFIG: RoutingConfig = {…}` → `export const DEFAULT_ROUTING_CONFIG = { weights: {…}, thresholds: {…} } as const;`; ctor param `RoutingConfig` → `typeof DEFAULT_ROUTING_CONFIG` (keep the `= DEFAULT_ROUTING_CONFIG` default or drop per C30 — your call).
- `src/core/scorer.ts:1-16`: drop `RoutingConfig` from the type import; add `import { DEFAULT_ROUTING_CONFIG } from '../core/router.js';` (value import — `typeof` needs the value in scope); ctor param `RoutingConfig` → `typeof DEFAULT_ROUTING_CONFIG`.

**⚠ If C10 (Task 7.1) will also land**: both rewrite `scorer.ts:1-16`. Sequence C8 *before* C10 and have C10's `scorer.ts` rewrite **carry forward** C8's `typeof DEFAULT_ROUTING_CONFIG` config param. All ~20 callers (cli + 8 tests) pass `DEFAULT_ROUTING_CONFIG` verbatim — no call-site edits; `tests/router.test.ts:115-118` reads `.weights/.thresholds` which exist identically on the `as const` literal.

**Verify:** `npx tsc --noEmit && npx vitest run`
**Commit:** `refactor(types): drop unused RoutingConfig/Weights/Thresholds hierarchy`

---

## Commit 6 — Inline `createRepository()` factory  (touches `benchmarks/`)

### Task 6.1 — C21: inline `createRepository()` into the ctor  · yagni · med · ~5 L

**Edits** (`src/storage/repository.ts`):
- Merge the idempotent, version-gated migration loop into the constructor (`:26-37`): after the existing pragma setup (`mkdirSync`, `new Database`, `journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=5000`), run:
```ts
// ponytail: migrations run at construction (was separate init() gated behind createRepository). Version-gated loop is idempotent.
const userVersion = this.db.pragma('user_version', { simple: true }) as number;
for (const migration of MIGRATIONS) {
  if (migration.version > userVersion) {
    for (const stmt of migration.up) { this.db.exec(stmt); }
  }
}
this.db.pragma(`user_version = ${CURRENT_VERSION}`);
```
- Delete the standalone `init()` method (`:44-54`) and the `createRepository()` factory (`:944-948`).
- `src/storage/index.ts:1`: `export { SQLiteRepository, createRepository } from './repository.js';` → `export { SQLiteRepository } from './repository.js';`

**Call-site edits** — pattern: swap import `createRepository` → `SQLiteRepository`; `createRepository(X)` → `new SQLiteRepository(X)`; `ReturnType<typeof createRepository>` → `SQLiteRepository`. Sites:
- `src/cli/index.ts` `:4, :234, :710`
- `tests/`: `vector-index.test.ts` (`:5, :24 [ReturnType], :43, :57, :73, :89, :119, :130, :140, :259`); `mcp-ux.test.ts` (`:5, :20`); `storage-schema.test.ts` (`:6, :59, :74, :106, :117`, and **delete** `repo.init();` at `:118`); `ingest-security.test.ts` (`:7, :27`); `orchestrator.test.ts` (`:14, :25 [ReturnType], :31`); `structural-indexer.test.ts` (`:5, :33, :215, :244`); `integration.test.ts` (`:2, :27`); `usability.test.ts` (`:2, :27`); `interface.test.ts` (`:7, :36, :354`)
- `benchmarks/` (resolve via `await import('../dist/storage/repository.js')` — **run `npm run build` first**): `scale-benchmark.ts` (`:18, :63, :85`); `harm-meter.ts` (`:25, :35`); `harm-realism.ts` (`:102, :112`); `fusion-sweep.ts` (`:163, :172`); `legitimacy-eval.ts` (`:24, :34`); `compression-comparison.ts` (`:163, :176`); `harm-multilang.ts` (`:50, :60`); `harm-policy.ts` (`:26, :36`); `profile-retrieval.ts` (`:206, :219`); `ablation.ts` (`:335, :367`); `e2e-benchmark.ts` (`:559, :599`); `evaluate.ts` (`:1777, :1787`); `harm-gate.ts` (`:29, :39`); `harm-learned.ts` (`:47, :57`); `harm-gate-2.ts` (`:21, :31`)
- **DO NOT touch** `tests/structural-indexer.test.ts:287` — that `createRepository()` is fixture *string text* inside a `storeChunk` payload.

**Verify:** `npx tsc --noEmit && npx vitest run && npm run build && grep -rn 'createRepository' --include='*.ts' . | grep -vE 'node_modules|/dist/|/corpora/|/.git/|structural-indexer.test.ts:287'` (expect "CLEAN").
**Commit:** `refactor(storage): inline createRepository factory into SQLiteRepository ctor`

---

## Commit 7 — Collapse `TokenEstimator`  (touches `benchmarks/`, coordinate with C8)

### Task 7.1 — C10: collapse `TokenEstimator` iface + class → `estimateTokens`  · yagni · med · ~15 L

The biggest cut. Replaces an interface + class + dead `estimateBatch` (one impl, one formula `Math.ceil(len/4)`) with a module helper. `~30` consumer params change type; `~12` construction sites drop `new …Estimator()`. **Supersedes C30(a).**

**Edits:**
- `src/providers/token-estimator.ts`: replace the whole file with:
```ts
// ponytail: was an interface + class + dead estimateBatch; one impl, one formula (len/4).
export const estimateTokens = (text: string): number =>
  text ? Math.ceil(text.length / 4) : 0;
```
- `src/types/index.ts`: delete the `TokenEstimator` interface (`:238-240`).
- `src/providers/index.ts:1`: `export { DeterministicTokenEstimator } from './token-estimator.js';` → `export { estimateTokens } from './token-estimator.js';`

**Type migration** — every `tokenEstimator: TokenEstimator` param → `tokenEstimator: (text: string) => number`; every `.estimate(x)` call → `(x)`:
- `src/core/chunker.ts`: drop `TokenEstimator` from the `:2` type import; change param type on `:33,56,97,119,179,200,211,273,395,432,466`; change `.estimate(...)` calls on `:138,151,213,225,230,284,410,416,435,439,477,482`.
- `src/core/tree-sitter-chunker.ts`: delete the `:1` type import; param type on `:44,111,172,216,255,292,307,341`; calls on `:185,224,232,270,276,295,299,320,326,348`.
- `src/core/web-tree-sitter-chunker.ts`: delete the `:4` type import; param on `:148`; adjust any `.estimate`.
- `src/core/ingester.ts`: drop `TokenEstimator` from `:3` import; ctor `private tokenEstimator: TokenEstimator` → `(text: string) => number` (`:72`); calls `:79,106,136,174,206,224`.
- `src/core/scorer.ts`: drop `TokenEstimator` from the `:6` import; **delete the `_tokenEstimator` ctor param** (`:12-16`) — and carry forward C8's `typeof DEFAULT_ROUTING_CONFIG` config param if C8 has landed.
- `src/cli/index.ts`: `:10` import `DeterministicTokenEstimator` → `estimateTokens`; `:235` `new DeterministicTokenEstimator()` → `estimateTokens` (bare fn ref); `:240` drop the 3rd arg to `new ContextScorer(…)`; `:242` `new ContextIngester(tokenEstimator)` unchanged.

**Tests** — `DeterministicTokenEstimator` → `estimateTokens` import; `new DeterministicTokenEstimator()` → `estimateTokens`; drop the 3rd arg from any `new ContextScorer(…)`; `.estimate(x)` → `(x)`: `tests/mcp-ux.test.ts` (`:10, :21`), `usability.test.ts` (`:7, :28`), `ingest-security.test.ts` (`:12, :28`), `orchestrator.test.ts` (`:10, :32`), `structural-indexer.test.ts` (`:16, :34`), `interface.test.ts` (`:12, :37`), `integration.test.ts` (`:7, :28`), `scorer.test.ts` (`:4` delete import; `:25` drop 3rd `ContextScorer` arg), `chunker.test.ts` (`:3, :5`; calls `:16,24,32,42,67,100,127,137,152`), `web-tree-sitter-chunker.test.ts` (`:8, :10`), `benchmark-evaluate.test.ts` (`:38` keep `.ts` ext; `:529`; `:536` `(t) => estimator.estimate(t)` → `estimator`).

**`benchmarks/`** (resolve via `await import('../dist/providers/token-estimator.js')` — **`npm run build` first**). Each: `const { DeterministicTokenEstimator } = await import(...)` → `const { estimateTokens } = await import(...)`; `new DeterministicTokenEstimator()` → `estimateTokens`; drop the 3rd arg from any `new ContextScorer(DEFAULT_ROUTING_CONFIG, embeddingProvider, tokenEstimator)`; any `.estimate(x)` → `(x)`. Sites:
`harm-policy.ts` (`:27, :37`), `fusion-sweep.ts` (`:164, :173, :176 [drop 3rd], :178`), `legitimacy-eval.ts` (`:25, :35`), `harm-realism.ts` (`:103, :113`), `harm-meter.ts` (`:26, :36`), `harm-multilang.ts` (`:51, :61`), `profile-retrieval.ts` (`:207, :220, :224 [drop 3rd], :228`), `compression-comparison.ts` (`:164, :177, :183 [drop 3rd], :187`), `harm-gate-2.ts` (`:22, :32`), `ablation.ts` (`:336, :368, :371 [drop 3rd], :375`), `evaluate.ts` (`:1778, :1788, :1792 [drop 3rd], :1794`; `:2237` `runtime.tokenEstimator.estimate(text)` → `runtime.tokenEstimator(text)`; `:304` widen field type `tokenEstimator: { estimate: (text: string) => number }` → `tokenEstimator: (text: string) => number`), `harm-gate.ts` (`:30, :40`), `harm-learned.ts` (`:48, :58`).
- `⚠ FIX` **name collision**: `benchmarks/e2e-benchmark.ts:277` already defines a module-local `function estimateTokens(text, estimator: TokenEstimatorLike)`. Either rename that local helper, or replace its call sites (`:633, :659`) with direct `tokenEstimator(content)` and delete the local fn + `TokenEstimatorLike` interface (`:268`). `e2e-benchmark.ts` import sites: `:560, :600, :603 [drop 3rd], :607`.

**Verify:** `npx tsc --noEmit && npx vitest run && npm run build`
**Commit:** `refactor(token-estimator): collapse interface+class into module helper estimateTokens`

---

## Do NOT cut (audit refuted these — live code)

For the implementer's awareness: these *looked* like cuts but the adversarial pass confirmed them live. Leave them alone.

- **`web-tree-sitter-chunker.ts`** — live opt-in (`CHUNK_TREE_SITTER=js`), statically imported by `chunker.ts`, documented deliberate second implementation.
- **`searchByLexical()`** — not a dup of `searchByText`: does path-term matching (FTS5 schema has `path UNINDEXED`) and is the index-independent deterministic fallback.
- **`server.ts:20-21` `VALID_STRATEGIES`/`VALID_MODES`** — `readonly string[]` widening is load-bearing for `.includes(args.strategy as string)`; removing fails `tsc` (TS2345).
- **SSE transport branch**, **`serve` subcommand**, **`NODE_ENV`**, **`getEmbedding()`**, **`isAllowed()`**, **`extractSymbols`/`symbol-extractor.ts`**, **`buildDeterministicFallback`**, **LlmLingua provider**, **`harm-gate.ts`** (research baseline), **`compression-comparison.ts`** (test-imported), **`searchByLexical`**, **`walkDir` dir-skip literal** (`PROJECT_SKIP_DIRS` is a 12-name superset → behavior change), **`DependencyAnalyzer`** (~20 sites, uniform DI pattern), **query-planner exports** (tests import all 5), **benchmark token-estimate formula** (`len/4` vs word-count — different, mirrors production).

---

## Notes for execution

- **Branch/worktree:** run on a fresh branch (`git switch -c chore/ponytail-audit-cuts`) or worktree; the plan's 7 commits are independently revertable.
- **If a line number has drifted**, re-anchor on the symbol text — every cut names the exact symbol.
- **Fastest payoff:** Commits 1–2 are zero-to-trivial risk and account for ~360 of the ~660 lines. Commit 3's dedups are mechanical. Commits 4–7 are the interface/factory collapses — each isolated, do them last and one at a time.
- **Source of truth for full per-call-site before/after:** the workflow transcript at `tasks/wy0ttyb1w.output` (cut-by-cut JSON). This plan is its synthesis with corrections applied.
