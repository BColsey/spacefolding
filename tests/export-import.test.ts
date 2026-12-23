import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { exportState, importState } from '../src/cli/commands/export-import.js';
import { SQLiteRepository } from '../src/storage/repository.js';

let root: string;
let file: string;
let output: string;
const chunk = {
  id: 'test', source: 'file', path: 'test.ts', type: 'code' as const, language: 'typescript',
  text: 'export const storedNeedle = true;', timestamp: 17, childrenIds: [], tokensEstimate: 8, metadata: {},
};
const link = { fromId: chunk.id, toId: 'other', type: 'references' as const, weight: 0.5 };
const cache = {
  id: 'cache', taskText: 'remember', summary: 'summary', timestamp: 123,
  retainedFacts: '["saved"]', retainedConstraints: '[]', sourceChunkIds: '["test"]',
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sf-export-'));
  file = join(root, 'index.db');
  output = join(root, 'saved.json');
  const repo = new SQLiteRepository(file);
  repo.storeChunk(chunk);
  repo.storeEmbedding(chunk.id, [1, 0], 'fixture');
  repo.storeCodeStructure(chunk.id, [{
    name: 'storedNeedle', normalizedName: 'storedneedle', kind: 'function', path: chunk.path,
    language: chunk.language, startLine: 1, endLine: 1, isExported: true, metadata: {},
  }], []);
  repo.close();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function verifySearch() {
  const db = new Database(file);
  try {
    db.exec("INSERT INTO chunks_fts(chunks_fts, rank) VALUES ('integrity-check', 1)");
  } finally { db.close(); }
}

describe('state import', () => {
  it('preserves unchanged vectors, symbols and full-text entries across repeated imports', async () => {
    await exportState(file, output);
    await importState(file, output);
    await importState(file, output);
    const repo = new SQLiteRepository(file);
    try {
      expect(repo.getEmbedding(chunk.id)?.embedding).toEqual([1, 0]);
      expect(repo.getCodeSymbols(chunk.id)).toHaveLength(1);
      expect(repo.searchByText('storedNeedle')).toHaveLength(1);
    } finally { repo.close(); }
    verifySearch();
  });

  it('replaces changed text, invalidates derived data and preserves link and cache contents', async () => {
    writeFileSync(output, JSON.stringify({
      chunks: [{ ...chunk, text: 'replacementNeedle' }, { ...chunk, id: 'other', text: 'other file' }],
      dependencies: [link], compressionCache: [cache],
    }));
    await importState(file, output);
    const repo = new SQLiteRepository(file);
    try {
      expect(repo.getEmbedding(chunk.id)).toBeNull();
      expect(repo.getCodeSymbols(chunk.id)).toEqual([]);
      expect(repo.getDependencies(chunk.id)).toEqual([link]);
      expect(repo.getCompression(cache.id)?.retainedFacts).toEqual(['saved']);
      expect(repo.searchByText('replacementNeedle')).toHaveLength(1);
      expect(repo.searchByText('storedNeedle')).toEqual([]);
    } finally { repo.close(); }
    verifySearch();
    await exportState(file, output);
    expect(JSON.parse(readFileSync(output, 'utf8')).compressionCache).toEqual([cache]);
  });

  it('invalidates symbols but keeps vectors on a path-only update', async () => {
    writeFileSync(output, JSON.stringify({ chunks: [{ ...chunk, path: 'renamed.ts' }] }));
    await importState(file, output);
    const repo = new SQLiteRepository(file);
    try {
      expect(repo.getCodeSymbols(chunk.id)).toEqual([]);
      expect(repo.getEmbedding(chunk.id)?.embedding).toEqual([1, 0]);
    } finally { repo.close(); }
    verifySearch();
  });

  it('rolls back every table including FTS on a late database error', async () => {
    const db = new Database(file);
    db.exec(`CREATE TRIGGER reject_cache BEFORE INSERT ON compression_cache
      BEGIN SELECT RAISE(ABORT, 'forced failure'); END`);
    db.close();
    writeFileSync(output, JSON.stringify({
      chunks: [{ ...chunk, text: 'rejected' }, { ...chunk, id: 'other' }],
      dependencies: [link], compressionCache: [cache],
    }));
    await expect(importState(file, output)).rejects.toThrow('forced failure');
    const repo = new SQLiteRepository(file);
    try {
      expect(repo.getAllChunks()).toEqual([chunk]);
      expect(repo.getEmbedding(chunk.id)?.embedding).toEqual([1, 0]);
      expect(repo.getCodeSymbols(chunk.id)).toHaveLength(1);
      expect(repo.getDependencies(chunk.id)).toEqual([]);
      expect(repo.getCompression(cache.id)).toBeNull();
      expect(repo.searchByText('rejected')).toEqual([]);
    } finally { repo.close(); }
    verifySearch();
  });

  it.each([
    null, {}, [], { chunks: {} }, { version: 99, chunks: [] },
    { chunks: [chunk, { ...chunk, text: 3 }] },
    { chunks: [{ ...chunk, metadata: 'bad' }] },
    { chunks: [chunk], dependencies: [{ ...link, toId: null }] },
    { compressionCache: [{ ...cache, retainedFacts: 'invalid json' }] },
    { compressionCache: [{ ...cache, retainedFacts: '[1]' }] },
  ])('rejects malformed state before opening an index (%#)', async data => {
    writeFileSync(output, JSON.stringify(data));
    const missing = join(root, 'not-created.db');
    await expect(importState(missing, output)).rejects.toThrow(/invalid|unsupported/i);
    expect(readdirSync(root)).not.toContain('not-created.db');
  });
});
describe('state export', () => {
  it.each(['', '-wal', '-shm', '-journal'])('protects the source database and sidecars (%s)', async suffix => {
    await expect(exportState(file, file + suffix)).rejects.toThrow(/refus/i);
    const repo = new SQLiteRepository(file);
    try { expect(repo.getChunk(chunk.id)).toEqual(chunk); } finally { repo.close(); }
  });

  it.skipIf(process.platform === 'win32')('protects directory aliases, hard links and symlinks', async () => {
    const alias = join(root, 'alias');
    symlinkSync(root, alias, 'dir');
    await expect(exportState(file, join(alias, 'index.db'))).rejects.toThrow(/refus/i);
    linkSync(file, output);
    await expect(exportState(file, output)).rejects.toThrow(/refus/i);
    symlinkSync(file, join(root, 'link'));
    await expect(exportState(file, join(root, 'link'))).rejects.toThrow(/refus/i);
    expect(readFileSync(file).subarray(0, 15).toString()).toBe('SQLite format 3');
  });

  it('replaces the complete export privately, retaining the portable version', async () => {
    const dir = join(root, 'exports');
    const destination = join(dir, 'backup.json');
    mkdirSync(dir);
    writeFileSync(destination, 'previous export', { mode: 0o644 });
    await exportState(file, destination);
    expect(JSON.parse(readFileSync(destination, 'utf8'))).toMatchObject({
      version: 6, chunks: [{ id: chunk.id, text: chunk.text }], dependencies: [], compressionCache: [],
    });
    if (process.platform !== 'win32') expect(statSync(destination).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(['backup.json']);
  });

  it('refuses to replace another SQLite database regardless of filename', async () => {
    new SQLiteRepository(output).close();
    const original = readFileSync(output);
    await expect(exportState(file, output)).rejects.toThrow(/refus/i);
    expect(readFileSync(output).equals(original)).toBe(true);
  });

  it('preserves an existing export if reading the snapshot fails', async () => {
    writeFileSync(output, 'previous export');
    const db = new Database(file);
    db.exec("UPDATE chunks SET metadata = '{'");
    db.close();
    await expect(exportState(file, output)).rejects.toThrow();
    expect(readFileSync(output, 'utf8')).toBe('previous export');
  });
});
