import { describe, expect, it } from 'vitest';
import { DeterministicEmbeddingProvider } from '../src/providers/deterministic-embedding.js';

// Existing SQLite indexes were populated by applying this recurrence
// independently to each of the 384 seeds. Preserve every component exactly.
function previousEmbedding(input: string): number[] {
  const text = input.toLowerCase().replace(/[^\w\s]/g, '').replace(/\s+/g, ' ').trim();
  const vector = Array.from({ length: 384 }, (_, i) => {
    let hash = i * 7919 + 1;
    for (let j = 0; j < text.length; j++) hash = (Math.imul(31, hash) + text.charCodeAt(j)) | 0;
    return hash / 2147483647;
  });
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return vector.map(value => value / norm);
}

describe('deterministic embeddings', () => {
  it('preserves persisted vectors for empty, normalized and overflowing inputs', async () => {
    const inputs = ['', '💬 !', 'İD_42   MixedCase\n  input…', 'a', 'Foo.__init__(self, name)\n'.repeat(500)];
    const provider = new DeterministicEmbeddingProvider();
    expect(await provider.embedBatch(inputs)).toEqual(inputs.map(previousEmbedding));
  });
});
