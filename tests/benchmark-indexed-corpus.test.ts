import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { baselineInputs, inspectIndexedCorpus } from '../benchmarks/indexed-corpus.js';
import { createBenchmarkSqliteArtifact } from '../benchmarks/temp-artifacts.js';
import {
  CREATE_TABLE_CHUNKS, CREATE_TABLE_CODE_REFERENCES, CREATE_TABLE_CODE_SYMBOLS,
} from '../src/storage/schema.js';

function fixture(check: (db: Database.Database, path: string) => void) {
  const file = createBenchmarkSqliteArtifact('inventory-test');
  const db = new Database(file.path);
  try {
    db.pragma('journal_mode = WAL');
    for (const query of [CREATE_TABLE_CHUNKS, CREATE_TABLE_CODE_REFERENCES, CREATE_TABLE_CODE_SYMBOLS]) db.exec(query);
    const insert = db.prepare(`INSERT INTO chunks (id, path, parentId, metadata, tokensEstimate, source, type, text, timestamp)
      VALUES (?, ?, ?, ?, 20, 'file', 'code', 'contents', 0)`);
    // Child rows may precede their parent and arrive in any order.
    insert.run('b1', 'b.ts', 'b', JSON.stringify({ splitIndex: 1, splitTotal: 2 }));
    insert.run('a', 'a.ts', null, '{}');
    insert.run('b0', 'b.ts', 'b', JSON.stringify({ splitIndex: 0, splitTotal: 2 }));
    insert.run('b', 'b.ts', null, JSON.stringify({ split: true, childCount: 2 }));
    check(db, file.path);
  } finally {
    db.close();
    file.cleanup();
  }
}

describe('benchmark corpus inventory', () => {
  const paths = ['a.ts', 'b.ts'];

  it('reads only the requested fields and restarts an interrupted stream in insertion order', () => {
    fixture((_, path) => {
      const baseline = baselineInputs(path);
      const expected = [
        { id: 'b1', path: 'b.ts' }, { id: 'a', path: 'a.ts' },
        { id: 'b0', path: 'b.ts' }, { id: 'b', path: 'b.ts' },
      ];
      expect(baseline.paths()).toEqual(expected);
      for (const row of baseline.rows) {
        expect(row).toEqual({ ...expected[0], text: 'contents' });
        break;
      }
      expect([...baseline.rows]).toEqual(expected.map(row => ({ ...row, text: 'contents' })));
      expect([...baseline.rows]).toHaveLength(4);
    });
  });

  it('counts every chunk but checks embeddings only for leaves in row order', () => {
    fixture((db, path) => {
      expect(inspectIndexedCorpus(path, paths)).toEqual({
        chunks: 4, totalTokensEstimate: 80, symbols: 0, refs: 0,
        leaves: [{ id: 'b1' }, { id: 'a' }, { id: 'b0' }],
      });
      expect(() => inspectIndexedCorpus(path, [...paths, 'a.ts'])).toThrow('duplicate input');
      expect(() => inspectIndexedCorpus(path, [])).toThrow('no input');
      expect(db.prepare('SELECT COUNT(*) FROM chunks').pluck().get()).toBe(4);
    });
  });

  it.each([
    ['whole-file eviction', "DELETE FROM chunks WHERE id = 'a'"],
    ['same file count but a substituted path', "UPDATE chunks SET path = 'c.ts' WHERE id = 'a'"],
    ['an extra root for another path', "UPDATE chunks SET path = 'b.ts' WHERE id = 'a'"],
    ['unrelated content under the same path', "UPDATE chunks SET source = 'conversation' WHERE id = 'a'"],
    ['a lost child', "DELETE FROM chunks WHERE id = 'b1'"],
    ['an orphan', "UPDATE chunks SET parentId = NULL WHERE id = 'b1'"],
    ['a different parent', "UPDATE chunks SET parentId = 'a' WHERE id = 'b1'"],
    ['a child under the wrong file', "UPDATE chunks SET path = 'a.ts' WHERE id = 'b1'"],
    ['a repeated ordinal', "UPDATE chunks SET metadata = json_set(metadata, '$.splitIndex', 0) WHERE id = 'b1'"],
    ['a gap', "UPDATE chunks SET metadata = json_set(metadata, '$.splitIndex', 2) WHERE id = 'b1'"],
    ['a stale total', "UPDATE chunks SET metadata = json_set(metadata, '$.childCount', 3) WHERE id = 'b'"],
  ])('rejects %s even after reading a complete index', (_, change) => {
    fixture((db, path) => {
      expect(inspectIndexedCorpus(path, paths).chunks).toBe(4);
      db.exec(change);
      expect(() => inspectIndexedCorpus(path, paths)).toThrow(/Incomplete benchmark index.*MAX_CHUNKS/);
    });
  });
});
