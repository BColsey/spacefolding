// One fresh Node process per trial. Only time the compiled retrieve() call.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';

const { entry, db, queries, warmups } = JSON.parse(readFileSync(0, 'utf8'));
globalThis.fetch = async () => { throw new Error('Reader replay is offline'); };
const local = process.env.EMBEDDING_PROVIDER === 'local';
if (local) {
  const { env } = await import('@huggingface/transformers');
  env.allowRemoteModels = false;
}
const { createPipeline } = await import(entry);
const pipeline = createPipeline(db);
const options = { strategy: 'structural', topK: 20, mode: 'focused' };
const retrieve = query => local ? pipeline.retrieve(query) : pipeline.retrieve(query, 4096, options);

async function heap() {
  await setImmediate();
  global.gc();
  global.gc();
  return process.memoryUsage().heapUsed;
}

async function measure(query) {
  const cpu = process.cpuUsage();
  const start = performance.now();
  const result = await retrieve(query);
  const ms = performance.now() - start;
  const { user, system } = process.cpuUsage(cpu);
  assert(result.retrieval.length && result.chunks.length, 'Empty result');
  assert(!result.retrieval.some(hit => hit.reasons.some(r => /(?:lookup|retrieval) unavailable:/.test(r))));
  if (local) assert(result.retrieval.some(hit => hit.sources.includes('vector')), 'Missing BGE results');
  const json = JSON.stringify(result, (_, value) =>
    value instanceof Map || value instanceof Set ? [...value] : value);
  return { ms, cpuMs: (user + system) / 1000, digest: createHash('sha256').update(json).digest('hex') };
}

try {
  for (const query of queries.slice(0, warmups)) await measure(query);
  const initial = await heap();
  const rows = [];
  for (const query of queries) rows.push(await measure(query));
  const heapDelta = await heap() - initial;
  const peakKiB = process.resourceUsage().maxRSS;
  console.log(JSON.stringify({ rows, heapDelta, peakKiB }));
} finally {
  pipeline.close();
}
