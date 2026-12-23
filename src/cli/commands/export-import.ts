import Database from 'better-sqlite3';
import {
  closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, renameSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { ContextChunk, DependencyLink, ExportData } from '../../types/index.js';
import { initializeDatabase } from '../../storage/schema.js';

// A derived SQLite index does not change the portable JSON format.
const EXPORT_VERSION = 6;

interface CompressionCacheRow {
  id: string;
  taskText: string;
  summary: string;
  retainedFacts: string;
  retainedConstraints: string;
  sourceChunkIds: string;
  timestamp: number;
}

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

export async function importState(dbPath: string, inputPath: string): Promise<void> {
  const data = JSON.parse(readFileSync(inputPath, 'utf-8')) as Partial<ExportFile>;
  mkdirSync(dirname(dbPath), { recursive: true });

  const db = new Database(dbPath);
  try {
    initializeDatabase(db);

    const insertChunk = db.prepare(
      `INSERT OR REPLACE INTO chunks (id, source, type, text, timestamp, path, language, tokensEstimate, parentId, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertDependency = db.prepare(
      `INSERT OR REPLACE INTO dependencies (fromId, toId, type, weight)
       VALUES (?, ?, ?, ?)`
    );
    const insertCompression = db.prepare(
      `INSERT OR REPLACE INTO compression_cache (id, taskText, summary, retainedFacts, retainedConstraints, sourceChunkIds, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );

    for (const chunk of data.chunks ?? []) {
      insertChunk.run(
        chunk.id,
        chunk.source,
        chunk.type,
        chunk.text,
        chunk.timestamp,
        chunk.path ?? null,
        chunk.language ?? null,
        chunk.tokensEstimate,
        chunk.parentId ?? null,
        JSON.stringify(chunk.metadata ?? {})
      );
    }

    for (const dependency of data.dependencies ?? []) {
      insertDependency.run(
        dependency.fromId,
        dependency.toId,
        dependency.type,
        dependency.weight
      );
    }

    for (const entry of data.compressionCache ?? []) {
      insertCompression.run(
        entry.id,
        entry.taskText,
        entry.summary,
        entry.retainedFacts,
        entry.retainedConstraints,
        entry.sourceChunkIds,
        entry.timestamp
      );
    }
  } finally {
    db.close();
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
