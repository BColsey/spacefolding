import { describe, expect, it } from 'vitest';
import { SQLiteRepository } from '../src/storage/repository.js';

describe('vector model compatibility', () => {
  it('rejects model changes and partial backfills even when dimensions match', () => {
    const repo = new SQLiteRepository(':memory:');
    try {
      for (const id of ['a', 'b']) repo.storeChunk({id,source:'file',type:'code',text:id,timestamp:1,tokensEstimate:1,childrenIds:[],metadata:{}});
      repo.storeEmbedding('a',[1,0],'model-A'); repo.storeEmbedding('b',[0,1],'model-A');
      expect(repo.searchByVector([1,0],2,'model-A')).toHaveLength(2);
      expect(()=>repo.searchByVector([1,0],2,'model-B')).toThrow(/backfill|reindex/i);
      repo.storeEmbedding('a',[0,1],'model-B');
      expect(()=>repo.searchByVector([1,0],2,'model-B')).toThrow(/backfill|reindex/i);
      repo.storeEmbedding('b',[1,0],'model-B');
      expect(repo.searchByVector([1,0],2,'model-B')[0].chunkId).toBe('b');
      repo.storeChunk({id:'missing',source:'file',type:'code',text:'missing',timestamp:1,tokensEstimate:1,childrenIds:[],metadata:{}});
      expect(()=>repo.searchByVector([1,0],2,'model-B')).toThrow(/backfill|reindex/i);
    } finally { repo.close(); }
  });
});
