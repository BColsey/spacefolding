import Database from 'better-sqlite3';
import {
  closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, renameSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { ContextChunk, DependencyLink, ExportData } from '../../types/index.js';
import { SQLiteRepository, type CompressionCacheRow } from '../../storage/repository.js';

// A derived SQLite index does not change the portable JSON format.
const EXPORT_VERSION = 6;

interface ExportFile extends ExportData {
  compressionCache: CompressionCacheRow[];
}

interface ChunkRow {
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

function checkDestination(dbPath: string, outputPath: string): void {
  const destination = lstatSync(outputPath, { throwIfNoEntry: false, bigint: true });
  if (destination && !destination.isFile()) throw new Error('Refusing to export over a link or non-file.');

  const database = realpathSync(dbPath);
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const path = database + suffix;
    const source = destination && statSync(path, { throwIfNoEntry: false, bigint: true });
    if (path === outputPath || (source && destination && source.dev === destination.dev && source.ino === destination.ino)) {
      throw new Error('Refusing to export over the active database or a SQLite sidecar.');
    }
  }
  if (destination) {
    const file = openSync(outputPath, 'r');
    try {
      const header = Buffer.alloc(16);
      readSync(file, header);
      if (header.toString() === 'SQLite format 3\0') throw new Error('Refusing to export over a SQLite database.');
    } finally { closeSync(file); }
  }
}

export async function exportState(dbPath: string, outputPath: string): Promise<void> {
  const db = new Database(dbPath, { readonly: true });
  try {
    mkdirSync(dirname(outputPath), { recursive: true });
    const directory = realpathSync(dirname(outputPath));
    const destination = join(directory, basename(outputPath));
    checkDestination(dbPath, destination);
    // Read one snapshot even while a hook or server updates the database.
    const data = db.transaction((): ExportFile => ({
      version: EXPORT_VERSION,
      exportedAt: Date.now(),
      chunks: (db.prepare('SELECT * FROM chunks').all() as ChunkRow[]).map(rowToChunk),
      dependencies: db.prepare('SELECT * FROM dependencies').all() as DependencyLink[],
      compressionCache: db.prepare('SELECT * FROM compression_cache').all() as CompressionCacheRow[],
    }))();

    // Stage on the same filesystem. An interrupted or failed write leaves
    // the previous export intact, even on a full disk.
    const staging = mkdtempSync(join(directory, '.spacefolding-export-'));
    try {
      const temp = join(staging, 'state.json');
      writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx', flush: true });
      renameSync(temp, destination);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  } finally {
    db.close();
  }
}

function stringArrayJson(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every(item => typeof item === 'string');
  } catch { return false; }
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function readState(input: string): Partial<ExportFile> {
  let data: Partial<ExportFile>;
  try {
    data = JSON.parse(input);
  } catch {
    throw new Error('Invalid Spacefolding export JSON.');
  }
  // Older exports may omit the version or contain only some collections.
  const keys = ['chunks', 'dependencies', 'compressionCache'] as const;
  if (!data || !keys.some(key => Array.isArray(data[key]))
      || keys.some(key => data[key] !== undefined && !Array.isArray(data[key]))) {
    throw new Error('Invalid Spacefolding export. Expected arrays of chunks, dependencies or cached summaries.');
  }
  if (data.version !== undefined && (!Number.isSafeInteger(data.version) || data.version < 1 || data.version > EXPORT_VERSION)) {
    throw new Error('Unsupported Spacefolding export version.');
  }
  for (const [index, chunk] of (data.chunks ?? []).entries()) {
    if (!chunk || !nonEmpty(chunk.id) || !nonEmpty(chunk.type) || typeof chunk.source !== 'string'
        || typeof chunk.text !== 'string' || !Number.isFinite(chunk.timestamp)
        || !Number.isFinite(chunk.tokensEstimate) || chunk.tokensEstimate < 0
        || [chunk.path, chunk.language, chunk.parentId].some(v => v != null && typeof v !== 'string')
        || (chunk.metadata != null && (typeof chunk.metadata !== 'object' || Array.isArray(chunk.metadata)))) {
      throw new Error(`Invalid chunk at index ${index}.`);
    }
    chunk.metadata ??= {};
  }
  for (const [index, link] of (data.dependencies ?? []).entries()) {
    if (!link || !nonEmpty(link.fromId) || !nonEmpty(link.toId) || !nonEmpty(link.type) || !Number.isFinite(link.weight)) {
      throw new Error(`Invalid dependency at index ${index}.`);
    }
  }
  for (const [index, entry] of (data.compressionCache ?? []).entries()) {
    if (!entry || !nonEmpty(entry.id) || typeof entry.taskText !== 'string' || typeof entry.summary !== 'string'
        || !Number.isFinite(entry.timestamp)
        || ![entry.retainedFacts, entry.retainedConstraints, entry.sourceChunkIds].every(stringArrayJson)) {
      throw new Error(`Invalid cached summary at index ${index}.`);
    }
  }
  return data;
}

export async function importState(dbPath: string, inputPath: string): Promise<void> {
  const data = readState(readFileSync(inputPath, 'utf8'));
  const repository = new SQLiteRepository(dbPath);
  try {
    repository.mergeState(data.chunks ?? [], data.dependencies ?? [], data.compressionCache ?? []);
  } finally {
    repository.close();
  }
}

function rowToChunk(row: ChunkRow): ContextChunk {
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
