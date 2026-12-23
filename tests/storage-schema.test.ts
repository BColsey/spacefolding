import { afterAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SQLiteRepository } from '../src/storage/repository.js';
import { CURRENT_VERSION, MIGRATIONS } from '../src/storage/schema.js';
import { exportState, importState } from '../src/cli/commands/export-import.js';

let dbCounter = 0;
const dbPaths: string[] = [];

function testDbPath(): string {
  dbCounter++;
  const path = join(tmpdir(), `spacefolding-storage-schema-${Date.now()}-${dbCounter}.db`);
  dbPaths.push(path);
  return path;
}

afterAll(() => {
  for (const path of dbPaths) {
    for (const candidate of [path, `${path}-wal`, `${path}-shm`]) {
      if (existsSync(candidate)) unlinkSync(candidate);
    }
  }
});

describe('storage schema migrations', () => {
  it('indexes v6 snapshot hashes without rewriting chunks or losing their scope', () => {
    const file = testDbPath();
    const db = new Database(file);
    for (const migration of MIGRATIONS.filter(m => m.version <= 6)) {
      for (const statement of migration.up) db.exec(statement);
    }
    const insert = db.prepare(`INSERT INTO chunks (id, source, type, text, timestamp, parentId, path, metadata)
      VALUES (?, 'conversation', 'fact', 'migration fixture', 1, ?, ?, ?)`);
    const meta = { contentHash: 'same' };
    insert.run('malformed', null, null, '{');
    insert.run('explicit-null', null, null, JSON.stringify({ ...meta, projectRoot: null }));
    insert.run('child', 'root', null, JSON.stringify(meta));
    insert.run('root', null, null, JSON.stringify(meta));
    insert.run('file', null, 'a', JSON.stringify(meta));
    insert.run('project', null, 'a', JSON.stringify({ ...meta, projectRoot: '/project' }));
    db.pragma('user_version = 6');
    db.close();

    const repo = new SQLiteRepository(file);
    try {
      expect(repo.findChunkByContentHash('same')?.id).toBe('root');
      expect(repo.findChunkByContentHash('same', 'a')?.id).toBe('file');
      expect(repo.findChunkByContentHash('same', 'a', '/project')?.id).toBe('project');
      expect(repo.findChunkByContentHash('other')).toBeNull();
      expect(repo.getChunkCount()).toBe(6);
    } finally { repo.close(); }
    const check = new Database(file, { readonly: true });
    try {
      expect(check.pragma('user_version', { simple: true })).toBe(7);
      expect(check.pragma('index_list(chunks)')).toContainEqual(expect.objectContaining({ name: 'idx_snapshot_hash' }));
      expect(check.prepare('SELECT metadata FROM chunks WHERE id = ?').pluck().get('malformed')).toBe('{');
    } finally { check.close(); }
  });

  it('leaves newer databases untouched on both open and import', async () => {
    const file = testDbPath();
    const input = testDbPath();
    const db = new Database(file);
    db.pragma(`user_version = ${CURRENT_VERSION + 1}`);
    db.close();
    const source = testDbPath();
    new SQLiteRepository(source).close();
    await exportState(source, input);
    expect(() => new SQLiteRepository(file)).toThrow(/newer/i);
    await expect(importState(file, input)).rejects.toThrow(/newer/i);
    const check = new Database(file, { readonly: true });
    try {
      expect(check.pragma('user_version', { simple: true })).toBe(CURRENT_VERSION + 1);
      expect(check.prepare('SELECT name FROM sqlite_master').all()).toEqual([]);
    } finally { check.close(); }
  });

  it('rolls back all schema updates when migration fails', () => {
    const file = testDbPath();
    const db = new Database(file);
    db.exec('CREATE TABLE chunks (id TEXT PRIMARY KEY)');
    db.close();
    expect(() => new SQLiteRepository(file)).toThrow(/column/i);
    const check = new Database(file, { readonly: true });
    try {
      expect(check.pragma('user_version', { simple: true })).toBe(0);
      expect(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all()).toEqual(['chunks']);
    } finally { check.close(); }
  });

  it('repairs stale full-text rows left by legacy JSON imports', () => {
    const file = testDbPath();
    const db = new Database(file);
    for (const migration of MIGRATIONS.filter(m => m.version <= 6)) {
      for (const statement of migration.up) db.exec(statement);
    }
    db.pragma('user_version = 6');
    db.pragma('recursive_triggers = OFF');
    const replace = db.prepare(`INSERT OR REPLACE INTO chunks (id, source, type, text, timestamp)
      VALUES ('same-id', 'file', 'reference', ?, 1)`);
    replace.run('removedterm');
    replace.run('keptterm');
    const integrity = "INSERT INTO chunks_fts(chunks_fts, rank) VALUES ('integrity-check', 1)";
    expect(() => db.exec(integrity)).toThrow();
    db.close();

    const repo = new SQLiteRepository(file);
    try {
      expect(repo.searchByText('keptterm')).toHaveLength(1);
      expect(repo.searchByText('removedterm')).toEqual([]);
    } finally { repo.close(); }
    const check = new Database(file);
    try {
      check.exec(integrity);
      expect(check.prepare('SELECT text FROM chunks').pluck().all()).toEqual(['keptterm']);
    } finally { check.close(); }
  });

  it('backfills FTS rows when upgrading a database with existing chunks', () => {
    const dbPath = testDbPath();
    const db = new Database(dbPath);
    db.pragma('foreign_keys = ON');

    for (const migration of MIGRATIONS.filter((migration) => migration.version <= 2)) {
      for (const stmt of migration.up) db.exec(stmt);
    }

    db.prepare(
      `INSERT INTO chunks (id, source, type, text, timestamp, path, language, tokensEstimate, parentId, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'chunk-before-fts',
      'file',
      'code',
      'export function migrationNeedle() { return true; }',
      Date.now(),
      'src/migration.ts',
      'typescript',
      8,
      null,
      '{}'
    );

    for (const migration of MIGRATIONS.filter((migration) => migration.version > 2 && migration.version <= 4)) {
      for (const stmt of migration.up) db.exec(stmt);
    }
    db.pragma('user_version = 4');
    db.close();

    const repo = new SQLiteRepository(dbPath);
    expect(repo.searchByText('migrationNeedle', 5).map((result) => result.chunkId))
      .toContain('chunk-before-fts');
    repo.close();
  });
});

describe('FTS5 external-content integrity (delete + VACUUM)', () => {
  // Regression for the rowid/content_rowid corruption class: chunks_fts is an
  // external-content table (content='chunks', content_rowid='rowid'), and the
  // chunks rowid is implicit (id is TEXT PRIMARY KEY, not an INTEGER PRIMARY KEY
  // alias). A VACUUM that renumbers implicit rowids would detach FTS rows from
  // their chunks. This asserts FTS stays correct across a delete + VACUUM cycle.
  it('keeps FTS results correct after deleting a chunk and vacuuming', () => {
    const dbPath = testDbPath();
    const repo = new SQLiteRepository(dbPath);
    const store = (id: string, text: string, path: string) =>
      repo.storeChunk({
        id,
        source: 'test',
        type: 'code',
        text,
        timestamp: Date.now(),
        path,
        tokensEstimate: 4,
        childrenIds: [],
        metadata: {},
      });

    store('alpha', 'export function alphaNeedle() { return 1; }', 'src/alpha.ts');
    store('beta', 'export function betaNeedle() { return 2; }', 'src/beta.ts');
    store('gamma', 'export function gammaNeedle() { return 3; }', 'src/gamma.ts');

    expect(repo.searchByText('alphaNeedle', 5).map((r) => r.chunkId)).toContain('alpha');
    expect(repo.searchByText('betaNeedle', 5).map((r) => r.chunkId)).toContain('beta');
    expect(repo.searchByText('gammaNeedle', 5).map((r) => r.chunkId)).toContain('gamma');

    // Delete through the repo (fires the FTS delete trigger), then VACUUM on a
    // separate connection to simulate a maintenance compaction.
    repo.deleteChunk('beta');
    repo.close();

    const db = new Database(dbPath);
    db.pragma('foreign_keys = ON');
    db.exec('VACUUM');
    db.close();

    const reopened = new SQLiteRepository(dbPath);
    expect(reopened.searchByText('betaNeedle', 5).map((r) => r.chunkId)).not.toContain('beta');
    expect(reopened.searchByText('alphaNeedle', 5).map((r) => r.chunkId)).toContain('alpha');
    expect(reopened.searchByText('gammaNeedle', 5).map((r) => r.chunkId)).toContain('gamma');
    reopened.close();
  });
});

describe('SQLiteRepository busy_timeout (hook/server concurrency)', () => {
  it('sets PRAGMA busy_timeout=5000 on the repo connection so the re-index hook process does not throw SQLITE_BUSY against the live server connection', () => {
    const dbPath = testDbPath();
    const repo = new SQLiteRepository(dbPath);
    // Assert on the repository's OWN connection. busy_timeout is connection-
    // local (not persisted to the file), so a separate probe connection could
    // only ever observe its own value — this assertion is what actually proves
    // the constructor set it.
    expect(repo.pragma('busy_timeout')).toBe(5000);
    // Smoke: the repo is fully usable after the pragma (no open-time failure).
    expect(repo.getAllChunks()).toEqual([]);
    repo.close();
  });
});
