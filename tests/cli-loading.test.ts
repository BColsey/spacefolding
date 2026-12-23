import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const loaded = vi.hoisted(() => new Set<string>());
vi.mock('@huggingface/transformers', () => { loaded.add('model'); return { env: {} }; });
vi.mock('../src/web/server.js', () => { loaded.add('web'); return {}; });
vi.mock('../src/mcp/server.js', () => {
  loaded.add('mcp');
  return { startMCPServer() { throw new Error('stop before serving'); } };
});
vi.mock('../src/core/watcher.js', () => {
  loaded.add('watch');
  return { FileWatcher: class { start() { throw new Error('stop before watching'); } } };
});

describe('command-specific imports', () => {
  let dir: string;
  beforeEach(() => {
    vi.resetModules();
    loaded.clear();
    dir = mkdtempSync(join(tmpdir(), 'sf-cli-load-'));
    vi.stubEnv('EMBEDDING_PROVIDER', 'local');
    vi.stubEnv('COMPRESSION_PROVIDER', 'local');
    vi.stubEnv('MODEL_PATH', join(dir, 'models'));
    vi.stubEnv('SF_INGEST_ROOTS', dir);
    vi.stubEnv('WEB_PORT', '0');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps help and health independent of the model, watcher and server libraries', async () => {
    const { buildCLI } = await import('../src/cli/index.js');
    expect(buildCLI().helpInformation()).toContain('backfill-embeddings');
    await buildCLI().parseAsync(['--db', join(dir, 'index.db'), 'health'], { from: 'user' });
    expect(console.log).toHaveBeenCalledWith(JSON.stringify({ status: 'ok', chunks: 0 }));
    expect([...loaded]).toEqual([]);
  });

  it.each(['serve', 'watch'])('loads only the requested service for %s', async command => {
    const { buildCLI } = await import('../src/cli/index.js');
    const args = command === 'serve' ? ['serve'] : ['watch', dir];
    await expect(buildCLI().parseAsync(['--db', join(dir, 'index.db'), ...args], { from: 'user' }))
      .rejects.toThrow(/stop before/);
    expect([...loaded]).toEqual([command === 'serve' ? 'mcp' : 'watch']);
  });
});
