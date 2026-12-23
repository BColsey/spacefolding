import assert from 'node:assert/strict';
import { codeExcerpt } from '../../src/core/code-excerpt.js';
import { estimateTokens } from '../../src/providers/token-estimator.js';
import type { ContextChunk } from '../../src/types/index.js';
import type { ContextArmAgentPayload } from '../context-arms/index.js';
import { prefixControl, selectWholeFiles } from '../pack-coverage.js';

export const budget = 1024;
export const arms = ['empty', 'text', 'structural', 'files', 'prefix', 'reversed', 'window'] as const;
export type Arm = typeof arms[number];
type Context = ContextArmAgentPayload['context'];
type Selection = {
  chunks: ContextChunk[];
  retrieval: { chunkId: string }[];
  totalTokens: number;
  targetBudget: number;
};

// Only feed this function an index built from the reviewed commit. Unlike
// arbitrary external corpus entries, these chunks can be checked against
// the exact ingester output, including any imports prepended during splitting.
export function select(query: string, files: Map<string, string>, originals: Map<string, ContextChunk>, result: Selection) {
  assert.equal(result.targetBudget, budget);
  const pool = result.retrieval.map(({ chunkId }) => {
    const original = originals.get(chunkId);
    assert.ok(original?.path && files.has(original.path));
    return original;
  }).filter(c => !c.metadata.split);
  const remaining = new Set(pool.map(c => c.id));
  assert.equal(remaining.size, pool.length);
  const prefix: Context = [];
  const packed = result.chunks.map(chunk => {
    const id = chunk.metadata.compressedFrom ?? chunk.id;
    assert.ok(typeof id === 'string' && remaining.delete(id));
    const original = originals.get(id)!;
    const { path, text } = chunk;
    assert.ok(path && path === original.path && text && estimateTokens(text) === chunk.tokensEstimate);
    if (id === chunk.id) {
      assert.equal(text, original.text);
      prefix.push({ path, text });
    } else {
      assert.equal(chunk.id, id + '__compressed');
      const body = text.replace(/^\[…\]\n/, '').replace(/\n\[…\]$/, '');
      assert.ok(body && ('\n' + original.text + '\n').includes('\n' + body + '\n'));
      const head = prefixControl(original.text, chunk.tokensEstimate);
      if (head) prefix.push({ path, text: head });
    }
    return { path, text };
  });
  assert.equal(packed.reduce((n, c) => n + estimateTokens(c.text), 0), result.totalTokens);
  const whole = selectWholeFiles(files, pool, budget).selected;
  const window: Context = [];
  const top = pool[0]?.path;
  if (top) {
    const source = files.get(top)!;
    const text = estimateTokens(source) <= budget ? source : codeExcerpt(query, source, budget);
    if (text) window.push({ path: top, text });
  }
  return { packed, prefix, whole, window, candidates: pool.map(c => c.path!) };
}

export function project(payload: ContextArmAgentPayload, context: Context) {
  assert.deepEqual(payload.context, []);
  const { id, text } = payload.task;
  assert.ok(context.length <= 10 && context.reduce((n, item) => n + estimateTokens(item.text), 0) <= budget);
  // An allowlist, not object spread. Never serialize the evaluator audit,
  // sources of unselected chunks, scores, patch metadata or task revision.
  const projected: ContextArmAgentPayload = {
    schemaVersion: 1, dryRun: true, task: { schemaVersion: 1, id, text },
    context: context.map(({ path, text }) => ({ path, text })),
  };
  return projected;
}
