import type {
  CodeReference,
  CodeSymbol,
  ContextChunk,
  ContextFilter,
  ContextTier,
  ProjectSelectionOptions,
  DependencyLink,
  CompressionResult,
  StructuralQuery,
  StructuralSearchResult,
} from '../types/index.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { initializeDatabase } from './schema.js';
import type { VectorIndex } from './vector-index.js';
import { BruteForceVectorIndex, tryCreateSqliteVecIndex, VEC_META_TABLE } from './vector-index.js';

/** @internal Only the fields that affect sparse ranking and term expansion. */
export type SearchSymbol = Pick<CodeSymbol, 'chunkId' | 'name' | 'kind' | 'signature' | 'isExported'>;

export class SQLiteRepository {
  private db: Database.Database;
  private readonly chunks: ReturnType<typeof prepareChunkStatements>;
  private vectorIndex: VectorIndex | null = null;
  private vectorDataVersion = -1;
  // searchByVector's compatibility scan joins every chunk against its embedding,
  // so it is cached per (model, dimensions, data_version) and reset by local writes
  // instead of running O(chunks) work on every query.
  private embeddingCompatCheck: { model: string; dimensions: number; dataVersion: number } | null = null;
  private vectorCompatScans = 0;
  /** @internal */
  private structuralRevision?: { writes: number; version: number };

  constructor(dbPath: string = './data/spacefolding.db') {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    try {
      initializeDatabase(this.db);
      this.chunks = prepareChunkStatements(this.db);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  getProjectOptions(root: string): ProjectSelectionOptions | null {
    const row = this.db.prepare('SELECT options FROM project_indexes WHERE root = ?').get(root) as { options: string } | undefined;
    if (!row) return null;
    const options = JSON.parse(row.options) as ProjectSelectionOptions;
    if (['includeDocs', 'includeTests', 'includeBenchmarks'].some(key => typeof options[key as keyof ProjectSelectionOptions] !== 'boolean')) {
      throw new Error('Stored project selection is invalid; re-run ingest-project with explicit options.');
    }
    return options;
  }

  setProjectOptions(root: string, options: ProjectSelectionOptions): void {
    this.db.prepare(`INSERT INTO project_indexes(root, options) VALUES (?, ?)
      ON CONFLICT(root) DO UPDATE SET options = excluded.options
      WHERE project_indexes.options IS NOT excluded.options`).run(root, JSON.stringify(options));
  }

  /** @internal A rollback can undo both a vector mutation and a lazy vec0 table build. */
  private clearVectorCache(): void {
    this.vectorIndex = null;
    this.vectorDataVersion = -1;
    this.embeddingCompatCheck = null;
  }

  private writeChunks<T>(write: () => T): T {
    try {
      return this.db.transaction(write).immediate();
    } catch (error) {
      // SQLite can roll back a deletion, but the in-memory vector cache cannot.
      this.clearVectorCache();
      throw error;
    }
  }

  /** @internal Check asynchronous index results under the same lock used to publish them. */
  writeForCurrentChunks(chunks: ContextChunk[], write: () => void): void {
    this.writeChunks(() => {
      for (const chunk of chunks) {
        const saved = this.getChunk(chunk.id);
        if (!saved || saved.text !== chunk.text || saved.path !== chunk.path || saved.language !== chunk.language
            || saved.parentId !== chunk.parentId || saved.metadata.split !== chunk.metadata.split) {
          throw new Error('Chunk changed during indexing. Read the current source and retry.');
        }
      }
      write();
    });
  }

  /** @internal Capture the pre-walk rows in one read transaction. Inspect
   * ownership without loading unrelated projects' source or conversations. */
  projectFileSnapshot(root: string): { owned: ContextChunk[]; legacy: ContextChunk[] } {
    return this.db.transaction(() => {
      const { owned, legacy } = projectFileIds(this.db, root);
      return { owned: this.getSelectedChunks(owned), legacy: this.getSelectedChunks(legacy) };
    })();
  }

  /** @internal A successful directory walk may have taken long enough for
   * another writer to edit, delete or claim one of these files. */
  adoptLegacyFiles(root: string, legacy: ContextChunk[]): ContextChunk[] {
    if (!legacy.length) return [];
    return this.writeChunks(() => {
      // Check the whole set. A newly inserted child must not be left unowned.
      const current = this.getSelectedChunks(projectFileIds(this.db, root).legacy);
      if (!isDeepStrictEqual(current, legacy)) {
        throw new Error('Legacy files changed during indexing. Check ownership and retry.');
      }
      for (const chunk of current) {
        chunk.metadata.projectRoot = root;
        this.storeChunk(chunk);
      }
      return current;
    });
  }

  /** @internal Project scans cannot adopt unscoped snapshots implicitly. */
  fileChunks(path: string, projectRoot?: string): ContextChunk[] {
    const chunks = (this.chunks.byPath.all(path) as Row[]).map(rowToChunk);
    if (projectRoot !== undefined && chunks.some(chunk => chunk.source === 'file' && isLegacyFile(chunk.metadata))) {
      throw new Error('Legacy unscoped file chunks require a fresh database or ingest-project --adopt-legacy-files after backup.');
    }
    return chunks.filter(chunk => chunk.source === 'file' && (projectRoot === undefined
      ? typeof chunk.metadata.projectRoot !== 'string' || !isAbsolute(chunk.metadata.projectRoot)
      : chunk.metadata.projectRoot === projectRoot));
  }

  /** @internal Replace one file and its containment edges as a single state change. */
  replaceFileChunks(path: string, projectRoot: string | undefined, before: ContextChunk[], next: ContextChunk[]): number {
    return this.writeChunks(() => {
      if (!isDeepStrictEqual(this.fileChunks(path, projectRoot), before)) {
        throw new Error('File changed during indexing. Read the current file and retry.');
      }
      const kept = new Set(next.map(chunk => chunk.id));
      const previous = new Map(before.map(chunk => [chunk.id, chunk]));
      const stale = before.filter(chunk => !kept.has(chunk.id));
      for (const chunk of stale) this.deleteChunk(chunk.id);
      for (const chunk of next) {
        // Children are represented by parentId on disk. A no-op UPDATE would
        // still fire both sides of the FTS update trigger.
        const prior = previous.get(chunk.id);
        if (prior && isDeepStrictEqual(prior, { ...chunk, childrenIds: [] })) continue;
        this.storeChunk(chunk);
      }
      for (const parent of next) {
        if (!parent.metadata.split) continue;
        for (const id of parent.childrenIds) {
          if (previous.has(parent.id) && previous.has(id)) continue;
          this.storeDependency({ fromId: parent.id, toId: id, type: 'contains', weight: 1 });
        }
      }
      return stale.length;
    });
  }

  /** Delete only rows that still equal the pre-scan snapshot, atomically against other writers. */
  deleteUnchangedChunks(chunks: ContextChunk[]): number {
    if (chunks.length === 0) return 0;
    return this.writeChunks(() => {
      let deleted = 0;
      for (const chunk of chunks) {
        if (!isDeepStrictEqual(this.getChunk(chunk.id), chunk)) continue;
        this.deleteChunk(chunk.id);
        deleted++;
      }
      return deleted;
    });
  }

  /** @internal Keep both endpoints of every link and the item being returned to the caller. */
  evictUnlinkedChunks(limit: number, keepId?: string): void {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid eviction limit');
    if (this.getChunkCount() <= limit) return;
    this.writeChunks(() => {
      // Recheck after acquiring the write lock. A concurrent writer may have
      // removed chunks or linked a candidate since the cheap size check.
      const count = this.getChunkCount() - limit;
      if (count <= 0) return;
      const victims = this.db.prepare(`
        SELECT c.id FROM chunks c
        WHERE c.id IS NOT ?
          AND NOT EXISTS (SELECT 1 FROM dependencies d WHERE d.fromId = c.id)
          AND NOT EXISTS (SELECT 1 FROM dependencies d WHERE d.toId = c.id)
        ORDER BY c.timestamp, c.rowid
        LIMIT ?
      `).pluck().all(keepId ?? null, count) as string[];
      for (const id of victims) this.deleteChunk(id);
    });
  }

  /** Read a connection-level PRAGMA value (e.g. 'busy_timeout'). Diagnostics/tests. */
  pragma(name: string): unknown {
    return this.db.pragma(name, { simple: true });
  }

  /** Initialise the vector index. Tries sqlite-vec first, falls back to in-memory brute-force. */
  initVectorIndex(dimensions: number = 384): void {
    this.vectorDataVersion = this.db.pragma('data_version', { simple: true }) as number;
    // Try sqlite-vec extension
    const vecIndex = tryCreateSqliteVecIndex(this.db, dimensions);
    if (vecIndex) {
      this.vectorIndex = vecIndex;
      return;
    }

    // Fallback: in-memory brute-force cache hydrated from existing embeddings
    const bfIndex = new BruteForceVectorIndex(dimensions);
    bfIndex.loadFromDb(this.db);
    this.vectorIndex = bfIndex;
  }

  storeChunk(chunk: ContextChunk): void {
    const existing = this.chunks.previous.get(chunk.id) as Pick<Row, 'text' | 'path' | 'language'> | undefined;
    const textChanged = existing !== undefined && existing.text !== chunk.text;

    this.chunks.upsert.run(
      chunk.id, chunk.source, chunk.type, chunk.text, chunk.timestamp, chunk.path ?? null,
      chunk.language ?? null, chunk.tokensEstimate, chunk.parentId ?? null, JSON.stringify(chunk.metadata)
    );

    if (textChanged) this.deleteEmbedding(chunk.id);
    if (existing && (textChanged || existing.path !== (chunk.path ?? null) || existing.language !== (chunk.language ?? null))) {
      this.deleteCodeStructure(chunk.id);
    }
    // A chunk stored without an embedding makes the index incomplete until backfilled.
    this.embeddingCompatCheck = null;
  }

  getChunk(id: string): ContextChunk | null {
    const row = this.chunks.byId.get(id) as Row | undefined;
    return row ? rowToChunk(row) : null;
  }

  queryChunks(filter: ContextFilter): ContextChunk[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filter.source !== undefined) {
      clauses.push('c.source = ?');
      params.push(filter.source);
    }
    if (filter.type !== undefined) {
      clauses.push('c.type = ?');
      params.push(filter.type);
    }
    if (filter.path !== undefined) {
      clauses.push('c.path = ?');
      params.push(filter.path);
    }
    if (filter.textContains !== undefined) {
      clauses.push('c.text LIKE ?');
      params.push(`%${filter.textContains}%`);
    }
    if (filter.tier !== undefined) {
      clauses.push(`EXISTS (
        SELECT 1
        FROM routing_history rh
        WHERE rh.chunkId = c.id
          AND rh.id = (
            SELECT rh2.id
            FROM routing_history rh2
            WHERE rh2.chunkId = c.id
            ORDER BY rh2.timestamp DESC, rh2.id DESC
            LIMIT 1
          )
          AND rh.tier = ?
      )`);
      params.push(filter.tier);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT c.* FROM chunks c ${where}`)
      .all(...params) as Row[];
    return rows.map(rowToChunk);
  }

  getAllChunks(): ContextChunk[] {
    const rows = this.db.prepare('SELECT * FROM chunks').all() as Row[];
    return rows.map(rowToChunk);
  }

  /** @internal Match a set of IDs in the same order as filtering a table scan.
   * A single bound array avoids a variable limit and gives all rows one snapshot. */
  getSelectedChunks(ids: readonly string[]): ContextChunk[] {
    if (!ids.length) return [];
    const rows = this.chunks.byIds.all(JSON.stringify(ids)) as Row[];
    return rows.map(rowToChunk);
  }

  deleteChunk(id: string): void {
    this.deleteCodeStructure(id);
    this.deleteEmbedding(id);
    this.db.prepare('DELETE FROM chunks WHERE id = ?').run(id);
    this.removeAllDependenciesForChunk(id);
    this.embeddingCompatCheck = null;
  }

  storeDependency(link: DependencyLink): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO dependencies (fromId, toId, type, weight)
         VALUES (?, ?, ?, ?)`
      )
      .run(link.fromId, link.toId, link.type, link.weight);
  }

  removeDependency(fromId: string, toId: string, type: DependencyLink['type']): void {
    this.db
      .prepare('DELETE FROM dependencies WHERE fromId = ? AND toId = ? AND type = ?')
      .run(fromId, toId, type);
  }

  removeAllDependenciesForChunk(chunkId: string): void {
    this.db
      .prepare('DELETE FROM dependencies WHERE fromId = ? OR toId = ?')
      .run(chunkId, chunkId);
  }

  /** @internal The display tier needs only a third distinct incident edge.
   * Stop there even for hubs, and count a self-link just once. */
  hotChunkIds(ids: readonly string[]): Set<string> {
    if (!ids.length) return new Set();
    const rows = this.chunks.hotIds.all(JSON.stringify(ids)) as string[];
    return new Set(rows);
  }

  getDependencies(chunkId: string): DependencyLink[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM dependencies WHERE fromId = ? OR toId = ?'
      )
      .all(chunkId, chunkId) as DepRow[];
    return rows.map((r) => ({
      fromId: r.fromId,
      toId: r.toId,
      type: r.type as DependencyLink['type'],
      weight: r.weight,
    }));
  }

  storeRoutingDecision(
    chunkId: string,
    tier: ContextTier,
    score: number,
    reasons: string[],
    taskText: string
  ): void {
    this.db
      .prepare(
        `INSERT INTO routing_history (chunkId, tier, score, reasons, taskText, timestamp)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(chunkId, tier, score, JSON.stringify(reasons), taskText, Date.now());
  }

  storeCompression(result: CompressionResult & { id: string; taskText: string }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO compression_cache (id, taskText, summary, retainedFacts, retainedConstraints, sourceChunkIds, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        result.id,
        result.taskText,
        result.summary,
        JSON.stringify(result.retainedFacts),
        JSON.stringify(result.retainedConstraints),
        JSON.stringify(result.sourceChunkIds),
        Date.now()
      );
  }

  getCompression(id: string): CompressionResult | null {
    const row = this.db
      .prepare('SELECT * FROM compression_cache WHERE id = ?')
      .get(id) as CompressionCacheRow | undefined;
    if (!row) return null;
    return {
      summary: row.summary,
      retainedFacts: JSON.parse(row.retainedFacts),
      retainedConstraints: JSON.parse(row.retainedConstraints),
      sourceChunkIds: JSON.parse(row.sourceChunkIds),
    };
  }

  getChunkCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) as count FROM chunks').get() as {
      count: number;
    };
    return row.count;
  }

  /** @internal One snapshot with no body or metadata decoding. MIN(rowid)
   * preserves the previous first-seen order for equal token totals. */
  chunkStatsByFile() {
    return this.db.prepare(`
      SELECT COALESCE(path, source) AS path, COUNT(*) AS chunkCount,
        TOTAL(tokensEstimate) AS tokensEstimate, MIN(timestamp) AS oldest, MAX(timestamp) AS newest
      FROM chunks GROUP BY COALESCE(path, source)
      ORDER BY tokensEstimate DESC, MIN(rowid)
    `).iterate() as Iterable<{
      path: string; chunkCount: number; tokensEstimate: number; oldest: number; newest: number;
    }>;
  }

  /** @internal Import one validated snapshot through the same update path as ingestion. */
  mergeState(chunks: ContextChunk[], dependencies: DependencyLink[], cache: CompressionCacheRow[]): void {
    this.writeChunks(() => {
      for (const chunk of chunks) this.storeChunk(chunk);
      for (const link of dependencies) this.storeDependency(link);
      const insert = this.db.prepare(`
        INSERT OR REPLACE INTO compression_cache
          (id, taskText, summary, retainedFacts, retainedConstraints, sourceChunkIds, timestamp)
        VALUES (?, ?, ?, ?, ?, ?, ?)`);
      for (const entry of cache) {
        insert.run(entry.id, entry.taskText, entry.summary, entry.retainedFacts, entry.retainedConstraints,
          entry.sourceChunkIds, entry.timestamp);
      }
    });
  }

  /** Only a root can represent a complete input, even if a child has identical bytes. */
  findChunkByContentHash(contentHash: string, path?: string, projectRoot?: string): ContextChunk | null {
    const rows = this.chunks.byHash.iterate(path ?? null, contentHash) as Iterable<Row>;
    for (const row of rows) {
      try {
        const meta = JSON.parse(row.metadata);
        if (meta.contentHash === contentHash && meta.projectRoot === projectRoot) return rowToChunk(row);
      } catch { continue; }
    }
    return null;
  }

  /** @internal Actual children, independent of user-editable graph links. */
  splitChildren(parent: ContextChunk): ContextChunk[] {
    const rows = this.db.prepare('SELECT * FROM chunks WHERE path IS ? AND parentId = ? AND source = ?')
      .all(parent.path ?? null, parent.id, parent.source) as Row[];
    return rows.map(rowToChunk).filter(c => c.metadata.projectRoot === parent.metadata.projectRoot)
      .sort((a, b) => Number(a.metadata.splitIndex) - Number(b.metadata.splitIndex));
  }

  /** @internal Read the root and its actual children from one SQLite snapshot. */
  findSnapshot(contentHash: string, path?: string, projectRoot?: string) {
    return this.db.transaction(() => {
      const parent = this.findChunkByContentHash(contentHash, path, projectRoot);
      if (!parent) return null;
      const children = parent.metadata.split ? this.splitChildren(parent) : [];
      const complete = !parent.metadata.split || (children.length === parent.metadata.childCount
        && children.every((c, i) => c.metadata.splitIndex === i));
      return { parent, children, complete };
    })();
  }

  /** @internal Publish one complete input, or return the snapshot another writer published first. */
  storeSnapshotTree(parent: ContextChunk, children: ContextChunk[], repair?: { parent: ContextChunk; children: ContextChunk[] }) {
    return this.writeChunks(() => {
      if (repair) {
        if (!isDeepStrictEqual(this.getChunk(parent.id), repair.parent)
          || !isDeepStrictEqual(this.splitChildren(repair.parent), repair.children)) {
          throw new Error('Snapshot changed during repair. Retry ingestion.');
        }
        const kept = new Set(children.map(c => c.id));
        for (const child of repair.children) if (!kept.has(child.id)) this.deleteChunk(child.id);
      } else {
        // Splitting ran outside the write lock. Check again before inserting.
        const { contentHash, projectRoot } = parent.metadata;
        if (typeof contentHash !== 'string') throw new Error('Missing snapshot content hash');
        const existing = this.findSnapshot(contentHash, parent.path, typeof projectRoot === 'string' ? projectRoot : undefined);
        if (existing) return existing;
      }
      this.storeChunk(parent);
      for (const child of children) {
        this.storeChunk(child);
        this.storeDependency({ fromId: parent.id, toId: child.id, type: 'contains', weight: 1 });
      }
      return null;
    });
  }

  // ── Structural Code Index ─────────────────────────────────────

  /** @internal Compare the new parse under the source write guard. Extractors
   * allocate new UUIDs on every call, so compare only the stored fields. */
  refreshCodeStructure(chunk: ContextChunk, symbols: CodeSymbol[], references: CodeReference[]): void {
    this.writeForCurrentChunks([chunk], () => {
      if (sameRows(this.chunks.symbols.iterate(chunk.id), symbols, symbolValues)
          && sameRows(this.chunks.references.iterate(chunk.id), references, referenceValues)) return;
      this.storeCodeStructure(chunk.id, symbols, references);
    });
  }

  storeCodeStructure(chunkId: string, symbols: CodeSymbol[], references: CodeReference[]): void {
    this.db.transaction(() => {
      this.deleteCodeStructure(chunkId);
      for (const symbol of symbols) {
        this.chunks.insertSymbol.run(symbol.id ?? randomUUID(), chunkId, ...symbolValues(symbol));
      }
      for (const reference of references) {
        this.chunks.insertReference.run(reference.id ?? randomUUID(), chunkId, ...referenceValues(reference));
      }
    })();
  }

  deleteCodeStructure(chunkId: string): void {
    this.db.prepare('DELETE FROM code_symbols WHERE chunkId = ?').run(chunkId);
    this.db.prepare('DELETE FROM code_references WHERE chunkId = ?').run(chunkId);
  }

  /** @internal Skip a write transaction when there is no stale structure to remove. */
  clearStaleStructure(chunk: ContextChunk): void {
    if (!this.chunks.hasStructure.get(chunk.id, chunk.id)) return;
    this.writeForCurrentChunks([chunk], () => this.deleteCodeStructure(chunk.id));
  }

  getCodeSymbols(chunkId: string): CodeSymbol[] {
    const rows = this.db
      .prepare('SELECT * FROM code_symbols WHERE chunkId = ? ORDER BY startLine, name')
      .all(chunkId) as CodeSymbolRow[];
    return rows.map(rowToCodeSymbol);
  }

  /** @internal Distinguish a missing range from a second definition hidden by topK. */
  definitionRanges(name: string) {
    return this.db.prepare(`
      SELECT chunkId, name, startLine, endLine FROM code_symbols
      WHERE normalizedName = ? AND name = ? AND kind IN ('function', 'method')
      LIMIT 2
    `).all(name.toLowerCase(), name) as Pick<CodeSymbolRow, 'chunkId' | 'name' | 'startLine' | 'endLine'>[];
  }

  /** @internal Bound the ambiguity check without loading or scoring additional source. */
  mentionIds(name: string, limit: number) {
    return this.db.prepare(`
      SELECT chunks.id FROM chunks_fts JOIN chunks ON chunks.rowid = chunks_fts.rowid
      WHERE chunks_fts MATCH ?
      LIMIT ?
    `).pluck().all('"' + name.replaceAll('"', '""') + '"', limit) as string[];
  }

  getCodeReferences(chunkId: string): CodeReference[] {
    const rows = this.db
      .prepare('SELECT * FROM code_references WHERE chunkId = ? ORDER BY startLine, target')
      .all(chunkId) as CodeReferenceRow[];
    return rows.map(rowToCodeReference);
  }

  getAllCodeSymbols(): CodeSymbol[] {
    const rows = this.db
      .prepare('SELECT * FROM code_symbols ORDER BY path, startLine, name')
      .all() as CodeSymbolRow[];
    return rows.map(rowToCodeSymbol);
  }

  /** @internal Keep the order of getAllCodeSymbols for tied stem expansions. */
  searchSymbols(): SearchSymbol[] {
    const rows = this.db.prepare(`
      SELECT chunkId, name, kind, signature, isExported
      FROM code_symbols ORDER BY path, startLine, name
    `).raw().iterate() as Iterable<[string, string, CodeSymbol['kind'], string | null, number]>;
    const symbols: SearchSymbol[] = [];
    for (const [chunkId, name, kind, signature, isExported] of rows) {
      symbols.push({ chunkId, name, kind, signature: signature ?? undefined, isExported: isExported === 1 });
    }
    return symbols;
  }

  getAllCodeReferences(): CodeReference[] {
    const rows = this.db
      .prepare('SELECT * FROM code_references ORDER BY path, startLine, target')
      .all() as CodeReferenceRow[];
    return rows.map(rowToCodeReference);
  }

  /** @internal Sparse scoring needs only target names. Preserve the order
   * within each chunk so the first matching explanation stays the same. */
  referenceTargetsByChunk(): Map<string, string[]> {
    const rows = this.db.prepare(`
      SELECT chunkId, json_group_array(target ORDER BY path, startLine, target) AS targets
      FROM code_references GROUP BY chunkId
    `).iterate() as Iterable<{ chunkId: string; targets: string }>;
    const targets = new Map<string, string[]>();
    for (const row of rows) targets.set(row.chunkId, JSON.parse(row.targets));
    return targets;
  }

  /** @internal Keep candidate scores and their source rows on the same snapshot.
   * A caller's existing transaction may later roll back. Never reuse or publish
   * derived data from it. Version tokens are unique to this open connection. */
  withRetrievalSnapshot<T>(read: (revision?: object) => T): T {
    if (this.db.inTransaction) return read();
    try {
      return this.db.transaction(() => {
        // Read main to establish the snapshot before any search. data_version
        // detects other connections, total_changes() detects this one's writes.
        const next = this.db.prepare(`SELECT total_changes() AS writes, data_version AS version
          FROM main.sqlite_schema, pragma_data_version LIMIT 1`).get() as { writes: number; version: number };
        if (this.structuralRevision?.writes !== next.writes || this.structuralRevision.version !== next.version) {
          this.structuralRevision = next;
        }
        return read(this.structuralRevision);
      })();
    } catch (error) {
      this.clearVectorCache();
      throw error;
    }
  }

  hasCodeStructure(): boolean {
    const row = this.db
      .prepare('SELECT COUNT(*) as count FROM code_symbols')
      .get() as { count: number };
    return row.count > 0;
  }

  searchByStructure(query: StructuralQuery, topK: number = 50): StructuralSearchResult[] {
    const scores = new Map<string, StructuralSearchResult>();
    const identifierParts = new Set(query.identifierParts);
    const exactIdentifiers = new Set(
      query.identifiers
        .map((identifier) => normalizeSearchTerm(identifier))
        .filter((identifier) => identifier.length > 2)
    );
    const pathTokens = new Set(query.pathTokens);
    const queryPathParts = new Set([
      ...query.identifierParts,
      ...query.tokens.map((token) => normalizeSearchTerm(token)).filter((token) => token.length > 2),
    ]);
    const quotedTerms = new Set(query.quotedTerms.map((term) => normalizeSearchTerm(term)));
    for (const term of quotedTerms) {
      if (term.length > 2) exactIdentifiers.add(term);
    }

    const lowercaseExactCue = /\b(find|where|locate|show|contains|defined|grep|which\s+file)\b/i.test(query.raw);
    const strongExactIdentifiers = new Set(
      query.identifiers
        .filter((identifier) =>
          /[a-z0-9][A-Z]/.test(identifier) ||
          identifier.includes('_') ||
          /^[A-Z]{2,}$/.test(identifier) ||
          /^[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*$/.test(identifier) ||
          (lowercaseExactCue && /^[a-z][a-z0-9_$]{5,}$/.test(identifier))
        )
        .map((identifier) => normalizeSearchTerm(identifier))
        .filter((identifier) => identifier.length > 2)
    );
    for (const identifier of exactIdentifiers) {
      if (lowercaseExactCue && /^[a-z][a-z0-9_$]{5,}$/.test(identifier)) {
        strongExactIdentifiers.add(identifier);
      }
    }
    const partialIdentifierTerms = new Set(
      [
        ...query.identifierParts.map((part) => normalizeSearchTerm(part)),
        ...exactIdentifiers,
      ].filter((part) => part.length > 2)
    );

    const addScore = (
      chunkId: string,
      structuralScore: number,
      dependencyBoost: number,
      reason: string,
      flags?: { symbolExact?: boolean; pathExact?: boolean }
    ) => {
      if (structuralScore <= 0 && dependencyBoost <= 0) return;
      const existing = scores.get(chunkId) ?? {
        chunkId,
        score: 0,
        structuralScore: 0,
        dependencyBoost: 0,
        reasons: [],
        symbolExact: false,
        pathExact: false,
      };
      existing.structuralScore += structuralScore;
      existing.dependencyBoost = Math.min(0.12, existing.dependencyBoost + dependencyBoost);
      // Typed match flags are set independently of the reason string, which is
      // capped at 6 entries — so an exact match is never silently lost to the cap.
      if (flags?.symbolExact) existing.symbolExact = true;
      if (flags?.pathExact) existing.pathExact = true;
      if (!existing.reasons.includes(reason) && existing.reasons.length < 6) {
        existing.reasons.push(reason);
      }
      existing.score = existing.structuralScore + existing.dependencyBoost;
      scores.set(chunkId, existing);
    };

    const pathRows = this.db
      .prepare(`SELECT id, path FROM chunks WHERE path IS NOT NULL AND path != ''`)
      .iterate() as Iterable<{ id: string; path: string }>;
    // Adjacent chunks from one file share path evidence. Give each its own
    // reasons array before adding chunk-specific symbols and references.
    let previous: { id: string; path: string } | undefined;
    for (const row of pathRows) {
      if (row.path === previous?.path) {
        const prior = scores.get(previous.id);
        if (prior) scores.set(row.id, { ...prior, chunkId: row.id, reasons: [...prior.reasons] });
        continue;
      }
      previous = row;
      const lowerPath = row.path.toLowerCase();
      const lowerPathStem = lowerPath.replace(/\.[^.]+$/, '');
      const basename = lowerPath.split('/').pop() ?? lowerPath;
      const basenameStem = basename.replace(/\.[^.]+$/, '');
      const basenameParts = splitSearchIdentifier(basenameStem);

      for (const fragment of query.pathFragments) {
        const lowerFragment = fragment.toLowerCase();
        if (lowerPath === lowerFragment || lowerPath.endsWith(`/${lowerFragment}`)) {
          addScore(row.id, 3.2, 0, `path exact match: ${fragment}`, { pathExact: true });
        } else if (lowerPathStem === lowerFragment || lowerPathStem.endsWith(`/${lowerFragment}`)) {
          addScore(row.id, 2.6, 0, `path stem exact match: ${fragment}`);
        } else if (basenameStem === lowerFragment || basename === lowerFragment) {
          addScore(row.id, 2.4, 0, `filename exact match: ${fragment}`);
        } else if (basename.includes(lowerFragment)) {
          addScore(row.id, 1.8, 0, `filename match: ${fragment}`);
        } else if (lowerPath.includes(lowerFragment)) {
          addScore(row.id, 1.1, 0, `path fragment match: ${fragment}`);
        }
      }

      for (const token of pathTokens) {
        if (token.length > 1 && lowerPath.includes(token)) {
          addScore(row.id, 0.12, 0, `path token match: ${token}`);
        }
      }

      for (const part of queryPathParts) {
        if (part.length <= 2) continue;
        if (basename.includes(part)) {
          addScore(row.id, 0.5, 0, `filename token match: ${part}`);
        } else if (lowerPath.includes(part)) {
          addScore(row.id, 0.25, 0, `path token match: ${part}`);
        } else if (basenameParts.some((basenamePart) => commonPrefixLength(part, basenamePart) >= 4)) {
          addScore(row.id, 0.28, 0, `filename fuzzy match: ${part}`);
        }
      }

      for (const ext of query.extensions) {
        if (lowerPath.endsWith(`.${ext}`)) {
          addScore(row.id, 0.08, 0, `extension match: .${ext}`);
        }
      }
    }

    const parts = [...identifierParts];
    const checkParts = parts.length <= 16 && parts.every(part => /^[a-z0-9]+$/.test(part));
    // Every ASCII match needs a literal substring. Keep aliases and names
    // with multibyte characters or NULs for the full JS check. SQLite's
    // lower() only folds ASCII. Replay survivors in insertion order for ties.
    const symbolTerms = checkParts ? [...new Set([...parts, ...exactIdentifiers, ...quotedTerms])] : [];
    const symbolFilter = symbolTerms.length <= 16 ? symbolTerms : [];
    const symbolWhere = symbolFilter.length ? ` WHERE normalizedName != lower(name)
      OR length(CAST(name AS BLOB)) != length(name)
      OR ${symbolFilter.map(() => 'instr(normalizedName, ?)').join(' OR ')} ORDER BY rowid` : '';
    const symbolRows = this.db
      .prepare('SELECT chunkId, name, normalizedName, kind, isExported FROM code_symbols' + symbolWhere)
      .iterate(...symbolFilter) as Iterable<Pick<CodeSymbolRow, 'chunkId' | 'name' | 'normalizedName' | 'kind' | 'isExported'>>;
    for (const row of symbolRows) {
      const normalizedName = row.normalizedName;
      if (strongExactIdentifiers.has(normalizedName)) {
        const contractBoost = row.kind === 'interface' || row.kind === 'type' ? 0.8 : 0.3;
        addScore(row.chunkId, (row.isExported ? 5.6 : 5.2) + contractBoost, 0, `symbol strong exact match: ${row.name}`);
        continue;
      }
      if (exactIdentifiers.has(normalizedName) || quotedTerms.has(normalizedName)) {
        const contractBoost = row.kind === 'interface' || row.kind === 'type' ? 0.4 : 0;
        addScore(row.chunkId, (row.isExported ? 3.4 : 3.1) + contractBoost, 0, `symbol exact match: ${row.name}`, { symbolExact: true });
        continue;
      }

      // The splitter only adds separators and folds case. An ASCII part
      // must occur in the lowercased original name, even for stored aliases.
      let overlap = 0;
      const name = checkParts && parts.length ? row.name.toLowerCase() : '';
      if (!checkParts || parts.some(part => name.includes(part))) {
        for (const part of splitSearchIdentifier(row.name)) {
          if (identifierParts.has(part)) overlap++;
        }
      }
      if (overlap > 0) {
        addScore(
          row.chunkId,
          Math.min(0.75, overlap * 0.25) + (row.isExported ? 0.05 : 0),
          0,
          `symbol token match: ${row.name}`
        );
      }

      for (const identifier of partialIdentifierTerms) {
        if (identifier.length > 4 && normalizedName.includes(identifier)) {
          const partialScore = strongExactIdentifiers.has(identifier) ? 0.75 : 0.4;
          addScore(row.chunkId, partialScore, 0, `symbol partial match: ${row.name}`);
        }
      }
    }

    // Every scoring branch requires a literal substring. Let SQLite discard
    // misses before materializing rows in JS. Bound the SQL expression size
    // and use the same streaming scan for unusually long queries.
    const terms = [...new Set([...exactIdentifiers, ...identifierParts])].filter(t => t.length > 2);
    const filter = terms.length <= 16 ? terms : [];
    // Check each distinct target once. LIMIT -1 keeps SQLite from moving
    // the predicate below DISTINCT. Gather only rowids from the target index,
    // then replay all matching rows in the original score and reason order.
    const where = filter.length ? ` WHERE rowid IN (
      SELECT rowid FROM code_references WHERE normalizedTarget IN (
        SELECT normalizedTarget FROM (SELECT DISTINCT normalizedTarget FROM code_references LIMIT -1)
        WHERE ${filter.map(() => 'instr(normalizedTarget, ?)').join(' OR ')}
      )
    ) ORDER BY rowid` : '';
    // This cursor can yield many occurrences per target. Stream tuples to
    // avoid creating a named row object per occurrence.
    const referenceRows = terms.length ? this.db
      .prepare('SELECT chunkId, target, normalizedTarget FROM code_references' + where)
      .raw().iterate(...filter) as Iterable<[string, string, string]> : [];
    const scoreReference = (chunkId: string, target: string, normalizedTarget: string) => {
      for (const identifier of exactIdentifiers) {
        if (identifier.length <= 2) continue;
        if (normalizedTarget === identifier) {
          if (strongExactIdentifiers.has(identifier)) {
            addScore(chunkId, 1.4, 0.1, `direct reference strong exact match: ${target}`);
          } else {
            addScore(chunkId, 0.7, 0.08, `direct reference exact match: ${target}`);
          }
        } else if (identifier.length > 4 && normalizedTarget.includes(identifier)) {
          if (strongExactIdentifiers.has(identifier)) {
            addScore(chunkId, 0.5, 0.05, `direct reference strong partial match: ${target}`);
          } else {
            addScore(chunkId, 0.22, 0.03, `direct reference partial match: ${target}`);
          }
        }
      }
      for (const part of identifierParts) {
        if (part.length > 2 && normalizedTarget.includes(part)) {
          addScore(chunkId, 0.08, 0.02, `reference token boost: ${target}`);
        }
      }
    };
    for (const [chunkId, target, normalizedTarget] of referenceRows) {
      scoreReference(chunkId, target, normalizedTarget);
    }

    // addScore keeps the total current and only inserts positive hits.
    return [...scores.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  }

  // ── Vector Store ──────────────────────────────────────────

  storeEmbedding(chunkId: string, embedding: number[], model: string): void {
    this.storeEmbeddingsMany([{ chunkId, embedding }], model);
  }

  private invalidatePersistedVectorIndex(): void {
    const exists = this.db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(VEC_META_TABLE);
    if (exists) this.db.prepare(`DELETE FROM ${VEC_META_TABLE} WHERE key IN ('dimension', 'count')`).run();
  }

  storeEmbeddingsMany(items: Array<{ chunkId: string; embedding: number[] }>, model: string): void {
    if (items.length === 0) return;
    const dim = items[0].embedding.length;
    if (dim === 0 || items.some(item => item.embedding.length !== dim ||
      !item.embedding.every(value => Number.isFinite(value) && Number.isFinite(Math.fround(value))))) {
      throw new Error('Embedding batch must contain finite vectors with matching nonzero dimensions');
    }
    const insert = this.chunks.putVector;
    try {
      this.db.transaction(() => {
        const now = Date.now();
        for (const item of items) insert.run(item.chunkId, Buffer.from(new Float32Array(item.embedding).buffer), model, dim, now);
        if (this.vectorIndex) {
          if (this.vectorIndex.dimensions() !== dim) this.initVectorIndex(dim);
          else this.vectorIndex.addMany(items);
        } else {
          // A backfill-only connection must not leave another process's persisted vec0 cache valid.
          this.invalidatePersistedVectorIndex();
        }
      })();
      this.embeddingCompatCheck = null;
    } catch (error) {
      this.clearVectorCache();
      throw error;
    }
  }

  private deleteEmbedding(chunkId: string): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM chunk_embeddings WHERE chunkId = ?').run(chunkId);
      if (this.vectorIndex) this.vectorIndex.remove(chunkId);
      else this.invalidatePersistedVectorIndex();
    })();
    this.embeddingCompatCheck = null;
  }

  getEmbedding(chunkId: string): { embedding: number[]; model: string } | null {
    const row = this.db
      .prepare('SELECT embedding, model, dimensions FROM chunk_embeddings WHERE chunkId = ?')
      .get(chunkId) as EmbRow | undefined;
    if (!row) return null;
    const float32 = new Float32Array(row.embedding.buffer, row.embedding.byteOffset, row.dimensions);
    return { embedding: Array.from(float32), model: row.model };
  }

  /** Vector similarity search via the ANN index (sqlite-vec, or in-memory brute-force initialized by initVectorIndex). */
  searchByVector(queryEmbedding: number[], topK: number = 50, model?: string): { chunkId: string; score: number }[] {
    if (queryEmbedding.length === 0) return [];
    // The compatibility verdict, lazy index load and search must see the same
    // snapshot. A hook can replace the model on another connection mid-query.
    return this.db.transaction(() => this.searchVectorSnapshot(queryEmbedding, topK, model))();
  }

  private searchVectorSnapshot(queryEmbedding: number[], topK: number, model?: string) {
    const dataVersion = this.db.pragma('data_version', { simple: true }) as number;
    if (model !== undefined) {
      const cached = this.embeddingCompatCheck;
      // Re-scan only when the model/dimensions change or any connection wrote since
      // the last scan (local mutators null the cache; other processes bump data_version).
      if (!cached || cached.model !== model || cached.dimensions !== queryEmbedding.length || cached.dataVersion !== dataVersion) {
        this.vectorCompatScans += 1;
        const incompatible = this.db.prepare(`
          SELECT 1 FROM chunks c LEFT JOIN chunk_embeddings e ON e.chunkId = c.id
          WHERE (e.chunkId IS NULL AND COALESCE(json_extract(c.metadata, '$.split'), 0) != 1)
             OR (e.chunkId IS NOT NULL AND (e.model != ? OR e.dimensions != ?))
          LIMIT 1
        `).get(model, queryEmbedding.length);
        if (incompatible) throw new Error('Vector index is incompatible or incomplete; run backfill-embeddings with the current provider/model before vector search.');
        this.embeddingCompatCheck = { model, dimensions: queryEmbedding.length, dataVersion };
      }
    }
    if (!this.vectorIndex || this.vectorIndex.dimensions() !== queryEmbedding.length || dataVersion !== this.vectorDataVersion) {
      this.initVectorIndex(queryEmbedding.length);
    }
    return this.vectorIndex!.search(queryEmbedding, topK);
  }

  /** Check if embeddings exist for a model */
  hasEmbeddings(model?: string): boolean {
    if (model) {
      const row = this.db
        .prepare('SELECT COUNT(*) as count FROM chunk_embeddings WHERE model = ?')
        .get(model) as { count: number };
      return row.count > 0;
    }
    const row = this.db.prepare('SELECT COUNT(*) as count FROM chunk_embeddings').get() as { count: number };
    return row.count > 0;
  }

  /** @internal Do not attach a vector computed outside SQLite to a newer version of its source. */
  storeBackfillBatch(items: Array<{ chunkId: string; text: string; embedding: number[] }>, model: string): void {
    if (!items.length) return;
    this.writeChunks(() => {
      const previous = this.db.prepare(`
        SELECT e.dimensions FROM chunk_embeddings e JOIN chunks c ON c.id = e.chunkId
        WHERE e.model = ? AND COALESCE(json_extract(c.metadata, '$.split'), 0) != 1 LIMIT 1
      `).pluck().get(model);
      if (previous !== undefined && previous !== items[0].embedding.length) {
        throw new Error('Vector dimensions changed for the same model. This batch was not saved.');
      }
      const matches = this.db.prepare(`
        SELECT 1 FROM chunks WHERE id = ? AND text = ?
          AND COALESCE(json_extract(metadata, '$.split'), 0) != 1
      `);
      for (const { chunkId, text } of items) {
        if (!matches.get(chunkId, text)) {
          throw new Error('Source changed during backfill. This batch was not saved. Rerun backfill-embeddings.');
        }
      }
      this.storeEmbeddingsMany(items, model);
    });
  }

  /** @internal Confirm completion against one snapshot, including concurrent inserts.
   * Earlier CLI versions embedded parent previews. Discard only those derived vectors.
   */
  finishBackfill(model: string): void {
    this.writeChunks(() => {
      const counts = this.db.prepare(`
        SELECT COUNT(*) AS total, COUNT(e.chunkId) AS ready, COUNT(DISTINCT e.dimensions) AS dimensions
        FROM chunks c LEFT JOIN chunk_embeddings e ON c.id = e.chunkId AND e.model = ?
        WHERE COALESCE(json_extract(c.metadata, '$.split'), 0) != 1
      `).get(model) as { total: number; ready: number; dimensions: number };
      if (counts.total !== counts.ready) {
        throw new Error('The index changed during backfill. Rerun backfill-embeddings to finish.');
      }
      if (counts.dimensions > 1) throw new Error('Mixed embedding dimensions. Reindex using a single model.');
      const previews = this.db.prepare(`
        SELECT c.id FROM chunks c JOIN chunk_embeddings e ON c.id = e.chunkId
        WHERE json_extract(c.metadata, '$.split') = 1
      `).pluck().all() as string[];
      for (const id of previews) this.deleteEmbedding(id);
    });
  }

  /** Split parents are previews and never require embeddings. */
  getChunksWithoutEmbeddings(model: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT c.id FROM chunks c
         WHERE COALESCE(json_extract(c.metadata, '$.split'), 0) != 1 AND NOT EXISTS (
           SELECT 1 FROM chunk_embeddings e WHERE e.chunkId = c.id AND e.model = ?
         )`
      )
      .all(model) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  /**
   * Number of times the derived vec0 cache has been (re)built. Used by tests and
   * ops to confirm the index is reused — not rebuilt — across reopenings at a
   * constant dimension. Returns 0 when sqlite-vec is unavailable (the in-memory
   * brute-force fallback has no persistence to reuse).
   */
  getVectorIndexRebuildCount(): number {
    try {
      const row = this.db
        .prepare(`SELECT value FROM ${VEC_META_TABLE} WHERE key = 'rebuildCount'`)
        .get() as { value: string } | undefined;
      return row ? Number(row.value) : 0;
    } catch {
      return 0;
    }
  }

  /** Number of embedding-compatibility scans run by searchByVector on this connection (tests/ops). */
  getVectorCompatScanCount(): number {
    return this.vectorCompatScans;
  }

  // ── Full-Text Search ───────────────────────────────────────

  /** BM25-ranked text search using FTS5 */
  searchByText(query: string, topK: number = 50): { chunkId: string; score: number }[] {
    // Tokenize: lowercase, strip punctuation, remove stop words
    const stopWords = new Set([
      'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her',
      'was', 'one', 'our', 'out', 'has', 'have', 'from', 'been', 'were', 'will',
      'would', 'could', 'should', 'than', 'then', 'into', 'when', 'where', 'which',
      'their', 'that', 'this', 'with', 'does', 'how', 'what', 'why', 'who', 'its',
    ]);
    const words = query
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !stopWords.has(w));
    if (words.length === 0) return [];

    // Build safe FTS5 OR query with quoted terms
    const ftsQuery = words.map((w) => `"${w}"`).join(' OR ');

    try {
      const rows = this.db
        .prepare(
          `SELECT rowid, rank
           FROM chunks_fts
           WHERE chunks_fts MATCH ?
           ORDER BY rank
           LIMIT ?`
        )
        .all(ftsQuery, topK) as Array<{ rowid: number; rank: number }>;

      if (rows.length === 0) return [];

      // Convert FTS5 rowid back to chunk ID
      const chunkRows = this.db
        .prepare('SELECT id, rowid FROM chunks WHERE rowid IN (' + rows.map(() => '?').join(',') + ')')
        .all(...rows.map((r) => r.rowid)) as Array<{ id: string; rowid: number }>;

      const rowidToId = new Map(chunkRows.map((r) => [r.rowid, r.id]));

      return rows
        .map((r) => ({
          chunkId: rowidToId.get(r.rowid) ?? '',
          score: -r.rank, // FTS5 rank is negative BM25, negate for positive score
        }))
        .filter((r) => r.chunkId !== '');
    } catch {
      // FTS5 might not support the query syntax
      return [];
    }
  }

  /** Deterministic lexical fallback over chunk text and paths. */
  searchByLexical(query: string, topK: number = 50): { chunkId: string; score: number }[] {
    return this.scanLexical(query, topK);
  }

  /** @internal Visit every chunk during the text scan, including lexical misses.
   * The deterministic ranker can score that same row before releasing its text. */
  scanLexical(
    query: string,
    topK: number,
    visit?: (chunk: Pick<ContextChunk, 'id' | 'path' | 'text' | 'metadata'>, lower?: string) => void
  ): { chunkId: string; score: number }[] {
    const stopWords = new Set([
      'that', 'this', 'with', 'from', 'does', 'have', 'been', 'were', 'will',
      'would', 'could', 'should', 'than', 'then', 'into', 'when', 'where',
      'which', 'their',
    ]);
    const terms = query
      .toLowerCase()
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .filter((term) => term.length > 3 && !stopWords.has(term));
    const uniqueTerms = [...new Set(terms)];
    if (!uniqueTerms.length && !visit) return [];

    const rows = this.db
      .prepare(visit ? 'SELECT id, text, path, metadata FROM chunks' : 'SELECT id, text, path FROM chunks')
      .iterate() as Iterable<Pick<Row, 'id' | 'text' | 'path' | 'metadata'>>;

    const scored: { chunkId: string; score: number }[] = [];
    for (const chunk of rows) {
      const text = uniqueTerms.length ? chunk.text.toLowerCase() : undefined;
      visit?.({
        id: chunk.id,
        text: chunk.text,
        path: chunk.path ?? undefined,
        metadata: JSON.parse(chunk.metadata),
      }, text);
      if (text === undefined) continue;
      const path = (chunk.path ?? '').toLowerCase();
      let score = 0;
      for (const term of uniqueTerms) {
        // A path hit already earns the shared text-or-path points.
        if (path.includes(term)) score += 5;
        else if (text.includes(term)) score += 2;
      }
      if (score > 0) scored.push({ chunkId: chunk.id, score });
    }

    return scored
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  }

  close(): void {
    this.structuralRevision = undefined;
    this.db.close();
  }
}

function projectFileIds(db: Database.Database, root: string) {
  const owned: string[] = [];
  const legacy: string[] = [];
  const rows = db.prepare(`SELECT id, path, metadata FROM chunks
    WHERE source = 'file' AND path IS NOT NULL ORDER BY rowid`).iterate() as
    Iterable<{ id: string; path: string; metadata: string }>;
  for (const row of rows) {
    const metadata: ContextChunk['metadata'] = JSON.parse(row.metadata);
    if (metadata.projectRoot === root) owned.push(row.id);
    else if (!isAbsolute(row.path) && isLegacyFile(metadata)) legacy.push(row.id);
  }
  return { owned, legacy };
}

function isLegacyFile(metadata: ContextChunk['metadata']): boolean {
  return metadata.fileSnapshot !== true
    && (typeof metadata.projectRoot !== 'string' || !isAbsolute(metadata.projectRoot));
}

// Use the exact same column order and null handling for comparison and insertion.
function symbolValues(s: CodeSymbol) {
  return [s.path ?? '', s.language ?? '', s.name, s.normalizedName, s.kind, s.signature ?? null,
    s.startLine, s.endLine, s.isExported ? 1 : 0, JSON.stringify(s.metadata ?? {})];
}

function referenceValues(r: CodeReference) {
  return [r.path ?? '', r.language ?? '', r.target, r.normalizedTarget, r.kind,
    r.startLine, r.endLine, JSON.stringify(r.metadata ?? {})];
}

function sameRows<T>(stored: Iterable<unknown>, incoming: T[], values: (value: T) => unknown[]): boolean {
  let i = 0;
  for (const row of stored) {
    if (i >= incoming.length || !Array.isArray(row)) return false;
    const fields = values(incoming[i++]);
    if (fields.length !== row.length || fields.some((value, j) => value !== row[j])) return false;
  }
  return i === incoming.length;
}

/** Bounded, connection-local statements for the operations repeated per chunk. */
function prepareChunkStatements(db: Database.Database) {
  const symbol = 'path, language, name, normalizedName, kind, signature, startLine, endLine, isExported, metadata';
  const reference = 'path, language, target, normalizedTarget, kind, startLine, endLine, metadata';
  return {
    symbols: db.prepare(`SELECT ${symbol} FROM code_symbols WHERE chunkId = ? ORDER BY rowid`).raw(),
    references: db.prepare(`SELECT ${reference} FROM code_references WHERE chunkId = ? ORDER BY rowid`).raw(),
    insertSymbol: db.prepare(`INSERT INTO code_symbols (id, chunkId, ${symbol}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    insertReference: db.prepare(`INSERT INTO code_references (id, chunkId, ${reference}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    byId: db.prepare('SELECT * FROM chunks WHERE id = ?'),
    byIds: db.prepare(`SELECT * FROM chunks
      WHERE id IN (SELECT value FROM json_each(?) WHERE type = 'text')
      ORDER BY rowid`),
    hotIds: db.prepare(`
      SELECT ids.value FROM json_each(?) AS ids WHERE EXISTS (
        SELECT 1 FROM dependencies
        WHERE fromId = ids.value OR toId = ids.value
        LIMIT 1 OFFSET 2
      )
    `).pluck(),
    byPath: db.prepare('SELECT * FROM chunks WHERE path = ?'),
    byHash: db.prepare(`SELECT * FROM chunks WHERE path IS ? AND parentId IS NULL
      AND json_valid(metadata) AND json_extract(metadata, '$.contentHash') = ?`),
    previous: db.prepare('SELECT text, path, language FROM chunks WHERE id = ?'),
    upsert: db.prepare(`
      INSERT INTO chunks (id, source, type, text, timestamp, path, language, tokensEstimate, parentId, metadata)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        source = excluded.source, type = excluded.type, text = excluded.text,
        timestamp = excluded.timestamp, path = excluded.path, language = excluded.language,
        tokensEstimate = excluded.tokensEstimate, parentId = excluded.parentId, metadata = excluded.metadata`),
    putVector: db.prepare(`INSERT OR REPLACE INTO chunk_embeddings (chunkId, embedding, model, dimensions, timestamp)
      VALUES (?, ?, ?, ?, ?)`),
    hasStructure: db.prepare(`SELECT 1 WHERE EXISTS (SELECT 1 FROM code_symbols WHERE chunkId = ?)
      OR EXISTS (SELECT 1 FROM code_references WHERE chunkId = ?)`),
  };
}

// Internal row types
interface Row {
  id: string;
  source: string;
  type: string;
  text: string;
  timestamp: number;
  path: string | null;
  language: string | null;
  tokensEstimate: number;
  parentId: string | null;
  metadata: string;
}

interface DepRow {
  fromId: string;
  toId: string;
  type: string;
  weight: number;
}

/** @internal */
export interface CompressionCacheRow {
  id: string;
  taskText: string;
  summary: string;
  retainedFacts: string;
  retainedConstraints: string;
  sourceChunkIds: string;
  timestamp: number;
}

interface EmbRow {
  chunkId: string;
  embedding: Buffer;
  model: string;
  dimensions: number;
}

interface CodeSymbolRow {
  id: string;
  chunkId: string;
  path: string;
  language: string;
  name: string;
  normalizedName: string;
  kind: string;
  signature: string | null;
  startLine: number;
  endLine: number;
  isExported: number;
  metadata: string;
}

interface CodeReferenceRow {
  id: string;
  chunkId: string;
  path: string;
  language: string;
  target: string;
  normalizedTarget: string;
  kind: string;
  startLine: number;
  endLine: number;
  metadata: string;
}

function rowToChunk(row: Row): ContextChunk {
  return {
    id: row.id,
    source: row.source,
    type: row.type as ContextChunk['type'],
    text: row.text,
    timestamp: row.timestamp,
    path: row.path ?? undefined,
    language: row.language ?? undefined,
    tokensEstimate: row.tokensEstimate,
    parentId: row.parentId ?? undefined,
    childrenIds: [],
    metadata: JSON.parse(row.metadata),
  };
}

function rowToCodeSymbol(row: CodeSymbolRow): CodeSymbol {
  return {
    id: row.id,
    chunkId: row.chunkId,
    path: row.path || undefined,
    language: row.language || undefined,
    name: row.name,
    normalizedName: row.normalizedName,
    kind: row.kind as CodeSymbol['kind'],
    signature: row.signature ?? undefined,
    startLine: row.startLine,
    endLine: row.endLine,
    isExported: row.isExported === 1,
    metadata: JSON.parse(row.metadata),
  };
}

function rowToCodeReference(row: CodeReferenceRow): CodeReference {
  return {
    id: row.id,
    chunkId: row.chunkId,
    path: row.path || undefined,
    language: row.language || undefined,
    target: row.target,
    normalizedTarget: row.normalizedTarget,
    kind: row.kind as CodeReference['kind'],
    startLine: row.startLine,
    endLine: row.endLine,
    metadata: JSON.parse(row.metadata),
  };
}

function normalizeSearchTerm(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_$]/g, '');
}

function splitSearchIdentifier(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_$./:-]+/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter((part) => part.length > 1);
}

function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let count = 0;
  while (count < max && a[count] === b[count]) count++;
  return count;
}
