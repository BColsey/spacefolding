import assert from 'node:assert/strict';
import { join } from 'node:path';
import { buildCLI, createPipeline } from '../../src/cli/index.ts';
import { createProjectIgnore, shouldIgnorePath } from '../../src/core/watch-paths.ts';

const root = process.argv[2];
const pipe = join(root, 'stream.ts');
assert.ok(shouldIgnorePath(pipe));
assert.ok(createProjectIgnore(root)(pipe));
Object.assign(process.env, {
  EMBEDDING_PROVIDER: 'deterministic', COMPRESSION_PROVIDER: 'deterministic',
  RERANKER_PROVIDER: '', SPACEFOLDING_DISABLE_AST_SUBPROCESS: '1',
});
for (const method of ['ingestProject', 'ingestDirectory']) {
  const pipeline = createPipeline(':memory:');
  try {
    const result = await pipeline[method](root);
    assert.equal(result.files, 1);
    assert.deepEqual(pipeline.getAllChunks().map(c => c.path), ['real.ts']);
  } finally {
    pipeline.close();
  }
}
process.env.SF_INGEST_ROOTS = root;
await buildCLI().parseAsync(['node', 'spacefolding', '--db', ':memory:', 'ingest', pipe]);
