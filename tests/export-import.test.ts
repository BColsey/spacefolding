import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { exportState } from '../src/cli/commands/export-import.js';
import { SQLiteRepository } from '../src/storage/repository.js';

let root: string;
let file: string;
let output: string;
const chunk = {
  id: 'test', source: 'file', path: 'test.ts', type: 'code' as const, language: 'typescript',
  text: 'export const storedNeedle = true;', timestamp: 17, childrenIds: [], tokensEstimate: 8, metadata: {},
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sf-export-'));
  file = join(root, 'index.db');
  output = join(root, 'saved.json');
  const repo = new SQLiteRepository(file);
  repo.storeChunk(chunk);
  repo.storeEmbedding(chunk.id, [1, 0], 'fixture');
  repo.close();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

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
