// Run from an unrelated checkout with a symlink shadowing the project's src directory.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createPipeline } from '../../src/cli/index.ts';
import { FileWatcher } from '../../src/core/watcher.ts';

const [launch, project, db, original] = process.argv.slice(2);
process.chdir(launch);
const pipeline = createPipeline(db);
const watcher = new FileWatcher(project, pipeline);
try {
  await watcher.start();
  assert.deepEqual(pipeline.getAllChunks().map(chunk => chunk.id), [original]);
  const next = 'export const value = 2;';
  writeFileSync(join(project, 'src/service.ts'), next);
  const current = () => pipeline.getAllChunks().map(chunk => chunk.text);
  for (let i = 0; i < 80 && current()[0] !== next; i++) await delay(50);
  assert.deepEqual(current(), [next]);
} finally {
  await watcher.stop();
  pipeline.close();
}
