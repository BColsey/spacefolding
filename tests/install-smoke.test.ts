import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const execute = promisify(execFile);
const match = '[WARM] abc12345 chunker.ts ~34 tokens (structural+vector+fts)';

describe.skipIf(process.platform === 'win32')('local install smoke test', () => {
  let root: string;
  let scratch: string;
  let db: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'sf-smoke-'));
    scratch = join(root, 'scratch space');
    db = join(scratch, 'custom.db');
    for (const dir of [scratch, join(root, 'dist'), join(root, 'scripts')]) mkdirSync(dir);
    copyFileSync('scripts/smoke-install.sh', join(root, 'scripts/smoke-install.sh'));
    // Exercise the actual shell script without depending on a model download.
    writeFileSync(join(root, 'dist/main.js'), `
      const fs = require('node:fs');
      const env = process.env;
      if (env.EMBEDDING_PROVIDER !== 'local' || env.EMBEDDING_MODEL !== 'Xenova/bge-small-en-v1.5' ||
          env.COMPRESSION_PROVIDER !== 'deterministic' || env.RERANKER_PROVIDER) process.exit(9);
      if (process.argv[2] === 'download-model') process.exit(0);
      const file = process.argv[3];
      if (process.argv[4] === 'ingest-project') {
        fs.writeFileSync(file, 'index');
        fs.writeFileSync(file + '-wal', 'wal');
        fs.appendFileSync('paths', file + '\\n');
      } else if (process.argv[4] === 'retrieve') {
        if (fs.readFileSync(file, 'utf8') !== 'index') process.exit(8);
        console.log(env.RESULT);
        process.exit(Number(env.STATUS));
      } else process.exit(7);
    `);
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const run = (overrides: NodeJS.ProcessEnv = {}) => execute('bash', ['scripts/smoke-install.sh'], {
    cwd: root, env: {
      ...process.env, EMBEDDING_MODEL: 'other', RERANKER_PROVIDER: 'cross-encoder', COMPRESSION_PROVIDER: 'llm',
      TMPDIR: scratch, SMOKE_DB: '', RESULT: match, STATUS: '0', ...overrides,
    },
  });

  it('isolates concurrent runs and removes temporary files', async () => {
    await Promise.all([run(), run()]);
    const paths = readFileSync(join(root, 'paths'), 'utf8').trim().split('\n');
    expect(new Set(paths).size).toBe(2);
    expect(paths.every(file => file.startsWith(scratch + '/'))).toBe(true);
    expect(readdirSync(scratch)).toEqual([]);
  });

  it('refuses existing databases, SQLite sidecars and dangling links', async () => {
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      writeFileSync(db + suffix, 'existing');
      await expect(run({ SMOKE_DB: db })).rejects.toMatchObject({ stderr: expect.stringContaining('Refusing') });
      expect(readFileSync(db + suffix, 'utf8')).toBe('existing');
      rmSync(db + suffix);
    }
    symlinkSync('missing', db);
    await expect(run({ SMOKE_DB: db })).rejects.toMatchObject({ stderr: expect.stringContaining('Refusing') });
    expect(readdirSync(scratch)).toEqual(['custom.db']);
  });

  it.each([
    [match.replace('chunker.ts', 'tree-sitter-chunker.ts'), '0'],
    [match.replace('vector+', ''), '0'],
    ['  Import from chunker.ts', '0'],
    [match, '1'],
  ])('rejects an invalid result and preserves unrelated files (%s, exit %s)', async (RESULT, STATUS) => {
    writeFileSync(db + '-backup', 'unrelated');
    await expect(run({ SMOKE_DB: db, RESULT, STATUS })).rejects.toMatchObject({ code: 1 });
    expect(readdirSync(scratch)).toEqual(['custom.db-backup']);
    expect(readFileSync(db + '-backup', 'utf8')).toBe('unrelated');
  });
});
