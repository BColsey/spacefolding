/** Generate exactly the reviewed calibration requests. No model or judge runs here. */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { estimateTokens } from '../../src/providers/token-estimator.js';
import { runContextArmExperiment, serializeContextArmAgentPayload, type ContextArmAgentPayload } from '../context-arms/index.js';
import { corpusCompressionManifestDetails } from '../corpus-compression.js';
import { canonicalJson, hashFile, measureEmbeddingCompleteness, readImplementationIdentity, sha256 } from '../input-identity.js';
import { benchmarkEmbeddingStorageIdentity, resolveIndexingConfiguration } from '../manifest.js';
import { baseSources, calibrationEmbedding, pipelineFor } from '../pack-coverage.js';
import { readRuntimeArtifacts } from '../runtime-artifacts.js';
import { calibrationInputs } from '../task-success/replay-calibration.js';
import type { TaskSuccessTask } from '../task-success/types.js';
import { arms, budget, project, select } from './selection.js';

export const root = fileURLToPath(new URL('../../', import.meta.url));

function publicPayload(task: TaskSuccessTask) {
  const { agentPayloads } = runContextArmExperiment({
    schemaVersion: 1, dataset: { schemaVersion: 1, tasks: [task] }, taskId: task.id, arms: ['no-context'],
    corpus: { corpusId: 'spacefolding', revision: task.repository.baseRevision },
    budget: { maxItems: 10, maxBytes: 65536 }, seed: 127, selfSearchPolicy: 'none', controlReferenceArm: null,
    validityConfig: { enabled: true, candidateWindow: 10, weight: 0.1 },
    allowedCorpus: [], lockedPool: [], validityState: null,
  });
  assert.equal(agentPayloads.length, 1);
  return agentPayloads[0];
}

export function request(payload: ContextArmAgentPayload) {
  return { text: payload.task.text, context: payload.context.map(({ path, text }) => ({ path, text })) };
}

export async function materialize() {
  Object.assign(process.env, {
    BENCH_EMBEDDING: 'local', EMBEDDING_MODEL: 'Xenova/bge-small-en-v1.5',
    SPACEFOLDING_DISABLE_AST_SUBPROCESS: '1', MAX_CHUNKS: '10000',
  });
  delete process.env.CHUNK_TREE_SITTER;
  const { data } = calibrationInputs();
  const implementation = await readImplementationIdentity(root);
  const inference = await hashFile(join(root, 'benchmarks/edit-pilot/infer.py'));
  const cache = new Map<string, string>();
  const embedding = await calibrationEmbedding();
  const indexing = resolveIndexingConfiguration();
  const runtime = async () => (await readRuntimeArtifacts(root, indexing, corpusCompressionManifestDetails(null), {})).indexing;
  const artifacts = await runtime();
  assert.ok(artifacts.complete && embedding.quality === 'local');
  const rows = [];
  const snapshots = [];
  for (const task of data.tasks) {
    const empty = publicPayload(task);
    const { id, text } = empty.task;
    const base = task.repository.baseRevision;
    const start = performance.now();
    const files = baseSources(base, cache, root);
    const { pipeline, storage } = pipelineFor(embedding);
    try {
      for (const [path, source] of files) await pipeline.ingest('file', source, undefined, path);
      const chunks = pipeline.getAllChunks();
      const vectors = measureEmbeddingCompleteness(chunks, id => storage.getEmbedding(id),
        benchmarkEmbeddingStorageIdentity(indexing.embedding));
      assert.ok(vectors.complete && new Set(chunks.map(c => c.path)).size === files.size);
      const originals = new Map(chunks.map(c => [c.id, c]));
      const indexMs = Math.round(performance.now() - start);
      const collect = async (strategy: 'text' | 'structural') => {
        const started = performance.now();
        const before = storage.vectorHits;
        const result = await pipeline.retrieve(text, budget, { strategy, topK: 10, mode: 'focused' });
        const retrieveMs = Math.round(performance.now() - started);
        assert.ok(!result.retrieval.some(r => r.reasons.some(s => s.includes('retrieval unavailable'))));
        assert.ok(strategy === 'text' || storage.vectorHits > before);
        return { ...select(text, files, originals, result), retrieveMs };
      };
      const current = await collect('structural');
      const lexical = await collect('text');
      const contexts = {
        empty: [], text: lexical.packed, structural: current.packed, files: current.whole,
        prefix: current.prefix, reversed: [...current.packed].reverse(), window: current.window,
      };
      snapshots.push({
        id, base, source: sha256(canonicalJson([...files])), vectors, indexMs,
        structuralMs: current.retrieveMs, textMs: lexical.retrieveMs,
        structuralPaths: current.candidates, textPaths: lexical.candidates,
      });
      for (const arm of arms) {
        const payload = project(empty, contexts[arm]);
        const body = request(payload);
        rows.push({
          id, arm, order: sha256(canonicalJson([127, id, arm])),
          payload: sha256(serializeContextArmAgentPayload(payload)),
          request: sha256(JSON.stringify(body)), body,
          estimated: body.context.reduce((n, c) => n + estimateTokens(c.text), 0),
        });
      }
    } finally {
      pipeline.close();
    }
  }
  assert.deepEqual(implementation, await readImplementationIdentity(root));
  assert.deepEqual(artifacts, await runtime());
  assert.equal(inference, await hashFile(join(root, 'benchmarks/edit-pilot/infer.py')));
  rows.sort((a, b) => a.order.localeCompare(b.order));
  const requests = rows.map(r => JSON.stringify(r.body) + '\n').join('');
  return {
    requests, rows, audit: {
      schemaVersion: 1, scope: 'calibration', implementation, inference, artifacts, snapshots,
      sha256: sha256(requests), rows: rows.map(({ body, ...rest }) => rest),
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 2);
  const { requests, audit } = await materialize();
  const dir = mkdtempSync('/tmp/spacefolding-pilot-');
  writeFileSync(join(dir, 'requests.jsonl'), requests, { flag: 'wx', mode: 0o600 });
  writeFileSync(join(dir, 'audit.json'), JSON.stringify(audit, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(dir);
}
