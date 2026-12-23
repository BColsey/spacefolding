import type Database from 'better-sqlite3';

export const CURRENT_VERSION = 7;

export const CREATE_TABLE_CHUNKS = `
CREATE TABLE IF NOT EXISTS chunks (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  type TEXT NOT NULL,
  text TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  path TEXT,
  language TEXT,
  tokensEstimate INTEGER NOT NULL DEFAULT 0,
  parentId TEXT,
  metadata TEXT NOT NULL DEFAULT '{}'
)`;

export const CREATE_TABLE_DEPENDENCIES = `
CREATE TABLE IF NOT EXISTS dependencies (
  fromId TEXT NOT NULL,
  toId TEXT NOT NULL,
  type TEXT NOT NULL,
  weight REAL NOT NULL DEFAULT 0.5,
  PRIMARY KEY (fromId, toId, type)
)`;

export const CREATE_TABLE_ROUTING_HISTORY = `
CREATE TABLE IF NOT EXISTS routing_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chunkId TEXT NOT NULL,
  tier TEXT NOT NULL,
  score REAL NOT NULL,
  reasons TEXT NOT NULL DEFAULT '[]',
  taskText TEXT NOT NULL,
  timestamp INTEGER NOT NULL
)`;

export const CREATE_TABLE_COMPRESSION_CACHE = `
CREATE TABLE IF NOT EXISTS compression_cache (
  id TEXT PRIMARY KEY,
  taskText TEXT NOT NULL,
  summary TEXT NOT NULL,
  retainedFacts TEXT NOT NULL DEFAULT '[]',
  retainedConstraints TEXT NOT NULL DEFAULT '[]',
  sourceChunkIds TEXT NOT NULL DEFAULT '[]',
  timestamp INTEGER NOT NULL
)`;

export const CREATE_INDEX_CHUNKS_SOURCE = `
CREATE INDEX IF NOT EXISTS idx_chunks_source ON chunks(source)`;

export const CREATE_INDEX_CHUNKS_TYPE = `
CREATE INDEX IF NOT EXISTS idx_chunks_type ON chunks(type)`;

export const CREATE_INDEX_CHUNKS_PATH = `
CREATE INDEX IF NOT EXISTS idx_chunks_path ON chunks(path)`;

// Keep malformed legacy metadata out of the index. Snapshot lookups use
// the same predicate so SQLite can seek even when every path is NULL.
const CREATE_INDEX_SNAPSHOT_HASH = `
CREATE INDEX IF NOT EXISTS idx_snapshot_hash ON chunks(path, json_extract(metadata, '$.contentHash'))
WHERE parentId IS NULL AND json_valid(metadata)`;

export const CREATE_INDEX_DEPS_FROM = `
CREATE INDEX IF NOT EXISTS idx_deps_from ON dependencies(fromId)`;

export const CREATE_INDEX_DEPS_TO = `
CREATE INDEX IF NOT EXISTS idx_deps_to ON dependencies(toId)`;

// Phase 1: Vector persistence
export const CREATE_TABLE_EMBEDDINGS = `
CREATE TABLE IF NOT EXISTS chunk_embeddings (
  chunkId TEXT PRIMARY KEY,
  embedding BLOB NOT NULL,
  model TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  FOREIGN KEY (chunkId) REFERENCES chunks(id) ON DELETE CASCADE
)`;

export const CREATE_INDEX_EMBEDDINGS_MODEL = `
CREATE INDEX IF NOT EXISTS idx_embeddings_model ON chunk_embeddings(model)`;

// Phase 2: Full-text search
export const CREATE_FTS_TABLE = `
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  text,
  path UNINDEXED,
  source UNINDEXED,
  type UNINDEXED,
  content='chunks',
  content_rowid='rowid'
)`;

export const CREATE_FTS_INSERT_TRIGGER = `
CREATE TRIGGER IF NOT EXISTS chunks_fts_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts(rowid, text, path, source, type)
  VALUES (new.rowid, new.text, new.path, new.source, new.type);
END`;

export const CREATE_FTS_DELETE_TRIGGER = `
CREATE TRIGGER IF NOT EXISTS chunks_fts_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text, path, source, type)
  VALUES ('delete', old.rowid, old.text, old.path, old.source, old.type);
END`;

export const CREATE_FTS_UPDATE_TRIGGER = `
CREATE TRIGGER IF NOT EXISTS chunks_fts_au AFTER UPDATE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text, path, source, type)
  VALUES ('delete', old.rowid, old.text, old.path, old.source, old.type);
  INSERT INTO chunks_fts(rowid, text, path, source, type)
  VALUES (new.rowid, new.text, new.path, new.source, new.type);
END`;

export const CREATE_INDEX_ROUTING_CHUNK = `
CREATE INDEX IF NOT EXISTS idx_routing_chunk ON routing_history(chunkId)`;

export const CREATE_INDEX_ROUTING_TIMESTAMP = `
CREATE INDEX IF NOT EXISTS idx_routing_timestamp ON routing_history(timestamp)`;

// Phase 3: Structural code index
export const CREATE_TABLE_CODE_SYMBOLS = `
CREATE TABLE IF NOT EXISTS code_symbols (
  id TEXT PRIMARY KEY,
  chunkId TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  normalizedName TEXT NOT NULL,
  kind TEXT NOT NULL,
  signature TEXT,
  startLine INTEGER NOT NULL,
  endLine INTEGER NOT NULL,
  isExported INTEGER NOT NULL DEFAULT 0,
  metadata TEXT NOT NULL DEFAULT '{}',
  FOREIGN KEY (chunkId) REFERENCES chunks(id) ON DELETE CASCADE
)`;

export const CREATE_TABLE_CODE_REFERENCES = `
CREATE TABLE IF NOT EXISTS code_references (
  id TEXT PRIMARY KEY,
  chunkId TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL,
  normalizedTarget TEXT NOT NULL,
  kind TEXT NOT NULL,
  startLine INTEGER NOT NULL,
  endLine INTEGER NOT NULL,
  metadata TEXT NOT NULL DEFAULT '{}',
  FOREIGN KEY (chunkId) REFERENCES chunks(id) ON DELETE CASCADE
)`;

export const CREATE_INDEX_CODE_SYMBOLS_CHUNK = `
CREATE INDEX IF NOT EXISTS idx_code_symbols_chunk ON code_symbols(chunkId)`;

export const CREATE_INDEX_CODE_SYMBOLS_PATH = `
CREATE INDEX IF NOT EXISTS idx_code_symbols_path ON code_symbols(path)`;

export const CREATE_INDEX_CODE_SYMBOLS_LANGUAGE = `
CREATE INDEX IF NOT EXISTS idx_code_symbols_language ON code_symbols(language)`;

export const CREATE_INDEX_CODE_SYMBOLS_NORMALIZED = `
CREATE INDEX IF NOT EXISTS idx_code_symbols_normalized ON code_symbols(normalizedName)`;

export const CREATE_INDEX_CODE_REFERENCES_CHUNK = `
CREATE INDEX IF NOT EXISTS idx_code_references_chunk ON code_references(chunkId)`;

export const CREATE_INDEX_CODE_REFERENCES_PATH = `
CREATE INDEX IF NOT EXISTS idx_code_references_path ON code_references(path)`;

export const CREATE_INDEX_CODE_REFERENCES_LANGUAGE = `
CREATE INDEX IF NOT EXISTS idx_code_references_language ON code_references(language)`;

export const CREATE_INDEX_CODE_REFERENCES_TARGET = `
CREATE INDEX IF NOT EXISTS idx_code_references_target ON code_references(normalizedTarget)`;

export const REBUILD_FTS_INDEX = `
INSERT INTO chunks_fts(chunks_fts) VALUES ('rebuild')`;

export interface Migration {
  version: number;
  up: string[];
}

export const CREATE_TABLE_PROJECT_INDEXES = `
CREATE TABLE IF NOT EXISTS project_indexes (
  root TEXT PRIMARY KEY,
  options TEXT NOT NULL
)`;

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    up: [
      CREATE_TABLE_CHUNKS,
      CREATE_TABLE_DEPENDENCIES,
      CREATE_TABLE_ROUTING_HISTORY,
      CREATE_TABLE_COMPRESSION_CACHE,
      CREATE_INDEX_CHUNKS_SOURCE,
      CREATE_INDEX_CHUNKS_TYPE,
      CREATE_INDEX_CHUNKS_PATH,
      CREATE_INDEX_DEPS_FROM,
      CREATE_INDEX_DEPS_TO,
    ],
  },
  {
    version: 2,
    up: [
      CREATE_TABLE_EMBEDDINGS,
      CREATE_INDEX_EMBEDDINGS_MODEL,
    ],
  },
  {
    version: 3,
    up: [
      CREATE_FTS_TABLE,
      CREATE_FTS_INSERT_TRIGGER,
      CREATE_FTS_DELETE_TRIGGER,
      CREATE_FTS_UPDATE_TRIGGER,
      CREATE_INDEX_ROUTING_CHUNK,
      CREATE_INDEX_ROUTING_TIMESTAMP,
    ],
  },
  {
    version: 4,
    up: [
      CREATE_TABLE_CODE_SYMBOLS,
      CREATE_TABLE_CODE_REFERENCES,
      CREATE_INDEX_CODE_SYMBOLS_CHUNK,
      CREATE_INDEX_CODE_SYMBOLS_PATH,
      CREATE_INDEX_CODE_SYMBOLS_LANGUAGE,
      CREATE_INDEX_CODE_SYMBOLS_NORMALIZED,
      CREATE_INDEX_CODE_REFERENCES_CHUNK,
      CREATE_INDEX_CODE_REFERENCES_PATH,
      CREATE_INDEX_CODE_REFERENCES_LANGUAGE,
      CREATE_INDEX_CODE_REFERENCES_TARGET,
    ],
  },
  {
    version: 5,
    up: [
      REBUILD_FTS_INDEX,
    ],
  },
  { version: 6, up: [CREATE_TABLE_PROJECT_INDEXES] },
  { version: 7, up: [CREATE_INDEX_SNAPSHOT_HASH] },
];

/** @internal Both CLI imports and normal opens must honor the same schema lock. */
export function initializeDatabase(db: Database.Database): void {
  const readVersion = () => {
    const version = db.pragma('user_version', { simple: true }) as number;
    if (version > CURRENT_VERSION) {
      throw new Error(`Database version ${version} is newer than this build supports (${CURRENT_VERSION}). Update Spacefolding.`);
    }
    return version;
  };

  db.pragma('busy_timeout = 5000');
  const version = readVersion();
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  if (version === CURRENT_VERSION) return;

  db.transaction(() => {
    // A hook or another server may have finished upgrading while we waited.
    const lockedVersion = readVersion();
    if (lockedVersion === CURRENT_VERSION) return;
    for (const migration of MIGRATIONS) {
      if (migration.version <= lockedVersion) continue;
      for (const statement of migration.up) db.exec(statement);
    }
    // Older imports used REPLACE. Its implicit deletes can bypass the FTS
    // delete trigger and leave entries for rowids that no longer exist.
    // Pre-v5 databases already rebuild FTS in migration 5.
    if (lockedVersion >= 5 && lockedVersion < 7) {
      const verify = "INSERT INTO chunks_fts(chunks_fts, rank) VALUES ('integrity-check', 1)";
      try {
        db.exec(verify);
      } catch (error) {
        if ((error as { code?: string }).code !== 'SQLITE_CORRUPT_VTAB' || !db.inTransaction) throw error;
        db.exec(REBUILD_FTS_INDEX);
        db.exec(verify);
      }
    }
    db.pragma(`user_version = ${CURRENT_VERSION}`);
  }).immediate();
}
