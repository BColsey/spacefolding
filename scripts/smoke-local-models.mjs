/** Exercise the three local ONNX providers without allowing silent fallback. */
import assert from 'node:assert/strict';
import { env } from '@huggingface/transformers';
import { LocalEmbeddingProvider } from '../dist/providers/local-embedding.js';
import { LocalCompressionProvider } from '../dist/providers/local-compression.js';
import { CrossEncoderRerankerProvider } from '../dist/providers/cross-encoder-reranker.js';

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--download')) {
  throw new Error('Run node scripts/smoke-local-models.mjs [--download]');
}
env.allowRemoteModels = args[0] === '--download';
process.env.COMPRESSION_PROVIDER = 'local';

const embedding = new LocalEmbeddingProvider('Xenova/bge-small-en-v1.5');
const generator = new LocalCompressionProvider('Xenova/flan-t5-small');
const reranker = new CrossEncoderRerankerProvider({ modelId: 'Xenova/ms-marco-MiniLM-L-6-v2' });
try {
  const vector = await embedding.embed('A network protocol');
  assert.equal(vector.length, 384);
  assert.ok(Math.abs(Math.hypot(...vector) - 1) < 1e-5, 'Expected a normalized embedding');

  const task = { text: 'Which transport protocol is tested?' };
  const input = [{ id: 'synthetic', type: 'fact', text: 'The protocol under test is HTTP. The server runs locally.' }];
  const result = await generator.compress(task, input);
  const [generated, ...extract] = result.summary.split('\n\n');
  assert.ok(generated.trim() && extract[0] === 'Task: ' + task.text, 'Local generation fell back');
  assert.deepEqual(result.retainedFacts, ['The protocol under test is HTTP.', 'The server runs locally.']);

  const ranking = await reranker.rerank('what is a network protocol?', [
    'The meal is hot.',
    'A network protocol defines the rules computers follow to exchange data.',
  ]);
  assert.deepEqual(ranking.map(r => r.index), [1, 0]);
  assert.ok(ranking.every(r => r.reason === 'cross-encoder relevance' && Number.isFinite(r.score)),
    'Cross-encoder fell back');
  assert.ok(ranking[0].score > ranking[1].score);
  console.log(JSON.stringify({ offline: !env.allowRemoteModels, dimensions: vector.length,
    generated: true, reranked: ranking.map(r => r.index) }));
} finally {
  embedding.close();
  generator.close();
  reranker.close();
}
