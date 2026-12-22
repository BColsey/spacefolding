import { describe, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQLiteRepository } from '../src/storage/repository.js';

const chunk = (id: string) => ({ id, source: 'file', type: 'code' as const, text: id, timestamp: 1, tokensEstimate: 1, childrenIds: [], metadata: {} });

describe('vector model compatibility', () => {
  it('searches the same snapshot it validated when a model switch races index loading', () => {
    const path = join(tmpdir(), `sf-vector-race-${process.pid}-${Date.now()}.db`);
    const reader = new SQLiteRepository(path);
    const writer = new SQLiteRepository(path);
    try {
      for (const id of ['a', 'b']) reader.storeChunk(chunk(id));
      reader.storeEmbeddingsMany([{ chunkId: 'a', embedding: [1, 0] }, { chunkId: 'b', embedding: [0, 1] }], 'old');
      const load = reader.initVectorIndex.bind(reader);
      vi.spyOn(reader, 'initVectorIndex').mockImplementationOnce(dimensions => {
        // Commit between the compatibility check and actual vector reads.
        writer.storeEmbeddingsMany([{ chunkId: 'a', embedding: [0, 1] }, { chunkId: 'b', embedding: [1, 0] }], 'new');
        load(dimensions);
      });
      expect(reader.searchByVector([1, 0], 2, 'old')[0].chunkId).toBe('a');
      expect(() => reader.searchByVector([1, 0], 2, 'old')).toThrow(/backfill|reindex/i);
      expect(reader.searchByVector([1, 0], 2, 'new')[0].chunkId).toBe('b');
    } finally {
      writer.close();
      reader.close();
      for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
    }
  });

  it('rejects model changes and partial backfills even when dimensions match', () => {
    const repo = new SQLiteRepository(':memory:');
    try {
      for (const id of ['a', 'b']) repo.storeChunk(chunk(id));
      repo.storeEmbedding('a',[1,0],'model-A'); repo.storeEmbedding('b',[0,1],'model-A');
      expect(repo.searchByVector([1,0],2,'model-A')).toHaveLength(2);
      expect(()=>repo.searchByVector([1,0],2,'model-B')).toThrow(/backfill|reindex/i);
      repo.storeEmbedding('a',[0,1],'model-B');
      expect(()=>repo.searchByVector([1,0],2,'model-B')).toThrow(/backfill|reindex/i);
      // The write must also invalidate the earlier 'model-A is complete' verdict.
      expect(()=>repo.searchByVector([1,0],2,'model-A')).toThrow(/backfill|reindex/i);
      repo.storeEmbedding('b',[1,0],'model-B');
      expect(repo.searchByVector([1,0],2,'model-B')[0].chunkId).toBe('b');
      repo.storeChunk(chunk('missing'));
      expect(()=>repo.searchByVector([1,0],2,'model-B')).toThrow(/backfill|reindex/i);
    } finally { repo.close(); }
  });

  it('scans the corpus once per (model, dimensions) until a local write invalidates it', () => {
    const repo = new SQLiteRepository(':memory:');
    try {
      for (const id of ['a', 'b']) { repo.storeChunk(chunk(id)); repo.storeEmbedding(id,[1,0],'m'); }
      for (let i = 0; i < 5; i++) expect(repo.searchByVector([1,0],2,'m')).toHaveLength(2);
      expect(repo.getVectorCompatScanCount()).toBe(1);
      // Deleting a chunk together with its embedding keeps the index complete;
      // the invalidation just forces a re-scan rather than serving a stale verdict.
      repo.deleteChunk('b');
      expect(repo.searchByVector([1,0],2,'m').map(r => r.chunkId)).toEqual(['a']);
      expect(repo.getVectorCompatScanCount()).toBe(2);
      repo.deleteChunk('a');
      expect(repo.searchByVector([1,0],2,'m')).toHaveLength(0);
      expect(repo.getVectorCompatScanCount()).toBe(3);
    } finally { repo.close(); }
  });

  it('re-scans when another connection writes to the same database file', () => {
    const path = join(tmpdir(), `sf-vector-compat-${process.pid}-${Date.now()}.db`);
    const reader = new SQLiteRepository(path);
    const writer = new SQLiteRepository(path);
    try {
      for (const id of ['a', 'b']) { reader.storeChunk(chunk(id)); reader.storeEmbedding(id,[1,0],'m'); }
      expect(reader.searchByVector([1,0],2,'m')).toHaveLength(2);
      expect(reader.getVectorCompatScanCount()).toBe(1);
      // Same-connection write path is covered above; this commit bumps data_version on `reader`.
      writer.storeChunk(chunk('from-other-process'));
      expect(()=>reader.searchByVector([1,0],2,'m')).toThrow(/backfill|reindex/i);
      expect(reader.getVectorCompatScanCount()).toBe(2);
      writer.storeEmbedding('from-other-process',[1,0],'m');
      expect(reader.searchByVector([1,0],5,'m').map(r => r.chunkId).sort()).toEqual(['a','b','from-other-process']);
    } finally {
      writer.close(); reader.close();
      for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
    }
  });
});
