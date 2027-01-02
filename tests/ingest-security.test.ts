import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMCPServer } from '../src/mcp/server.js';
import { buildCLI } from '../src/cli/index.js';
import { isPrivateFile } from '../src/core/watch-paths.js';
import { SQLiteRepository } from '../src/storage/repository.js';
import { PipelineOrchestrator } from '../src/pipeline/orchestrator.js';
import { ContextScorer } from '../src/core/scorer.js';
import { ContextRouter, DEFAULT_ROUTING_CONFIG } from '../src/core/router.js';
import { ContextIngester } from '../src/core/ingester.js';
import { estimateTokens } from '../src/providers/token-estimator.js';
import { DeterministicEmbeddingProvider } from '../src/providers/deterministic-embedding.js';
import { DeterministicCompressionProvider } from '../src/providers/deterministic-compression.js';
import { SimpleDependencyAnalyzer } from '../src/providers/dependency-analyzer.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runReindex, createDefaultHookDeps } from '../src/cli/commands/hooks.js';
import { tmpdir } from 'node:os';

interface CallResult {
  isError?: boolean;
  text: string;
}

function createTestPipeline(): { pipeline: PipelineOrchestrator; dbPath: string } {
  const dbPath = join(tmpdir(), `sf-security-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  const storage = new SQLiteRepository(dbPath);
  const tokenEstimator = estimateTokens;
  const embeddingProvider = new DeterministicEmbeddingProvider();
  const pipeline = new PipelineOrchestrator(
    storage,
    new ContextScorer(DEFAULT_ROUTING_CONFIG, embeddingProvider),
    new ContextRouter(DEFAULT_ROUTING_CONFIG),
    new DeterministicCompressionProvider(),
    new SimpleDependencyAnalyzer(),
    new ContextIngester(tokenEstimator),
    embeddingProvider
  );
  return { pipeline, dbPath };
}

async function callIngestTool(
  pipeline: PipelineOrchestrator,
  name: string,
  args: Record<string, unknown>
): Promise<CallResult> {
  const server = createMCPServer(pipeline);
  const client = new Client({ name: 'sf-security-test', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const response = await client.callTool({ name, arguments: args });
    const textItem = response.content.find((item) => item.type === 'text');
    return { isError: response.isError, text: textItem?.text ?? '' };
  } finally {
    await client.close();
    await server.close();
  }
}

const tempDirs: string[] = [];

function track<T extends string>(dir: T): T {
  tempDirs.push(dir);
  return dir;
}

// commander keeps _exitCallback per-Command; set it on the whole tree so a
// subcommand's cmd.error() throws (instead of process.exit) under test.
function exitOverrideTree(program: Command): void {
  program.exitOverride();
  for (const sub of program.commands) exitOverrideTree(sub);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('ingest-root allowlist — MCP boundary', () => {
  it('ingest_directory refuses a path outside the allowed roots', async () => {
    const { pipeline, dbPath } = createTestPipeline();
    try {
      const allowed = track(mkdtempSync(join(tmpdir(), 'sf-mcp-allow-')));
      const secret = track(mkdtempSync(join(tmpdir(), 'sf-mcp-secret-')));
      writeFileSync(join(secret, 'id_rsa'), 'TOPSECRET');
      process.env.SF_INGEST_ROOTS = allowed;

      const result = await callIngestTool(pipeline, 'ingest_directory', { path: secret });

      expect(result.isError).toBe(true);
      expect(result.text).toContain('outside the allowed roots');
    } finally {
      delete process.env.SF_INGEST_ROOTS;
      pipeline.close();
      rmSync(dbPath, { force: true });
    }
  });

  it('ingest_project refuses a path outside the allowed roots', async () => {
    const { pipeline, dbPath } = createTestPipeline();
    try {
      const allowed = track(mkdtempSync(join(tmpdir(), 'sf-mcp-allow-')));
      const secret = track(mkdtempSync(join(tmpdir(), 'sf-mcp-secret-')));
      process.env.SF_INGEST_ROOTS = allowed;

      const result = await callIngestTool(pipeline, 'ingest_project', { path: secret });

      expect(result.isError).toBe(true);
      expect(result.text).toContain('outside the allowed roots');
    } finally {
      delete process.env.SF_INGEST_ROOTS;
      pipeline.close();
      rmSync(dbPath, { force: true });
    }
  });

  it('ingest_directory succeeds for a path under an allowed root', async () => {
    const { pipeline, dbPath } = createTestPipeline();
    try {
      const allowed = track(mkdtempSync(join(tmpdir(), 'sf-mcp-ok-')));
      mkdirSync(join(allowed, 'src'), { recursive: true });
      writeFileSync(join(allowed, 'src', 'index.ts'), 'export const ok = true;');
      process.env.SF_INGEST_ROOTS = allowed;

      const result = await callIngestTool(pipeline, 'ingest_directory', { path: allowed });

      expect(result.isError).toBeFalsy();
      const parsed = JSON.parse(result.text) as { files?: number };
      expect(parsed.files).toBeGreaterThanOrEqual(1);
    } finally {
      delete process.env.SF_INGEST_ROOTS;
      pipeline.close();
      rmSync(dbPath, { force: true });
    }
  });
});

describe('ingest-root allowlist — CLI boundary', () => {
  it.skipIf(process.platform === 'win32')('skips a file that would overwrite another file under the same storage key', async () => {
    const root = track(mkdtempSync(join(tmpdir(), 'sf-cli-keys-')));
    const db = join(root, 'index.db');
    const original = join(root, 'src', 'item.ts');
    const alias = join(root, 'src\\item.ts');
    mkdirSync(join(root, 'src'));
    writeFileSync(original, 'export const current = true;');
    writeFileSync(alias, 'export const other = true;');
    vi.stubEnv('SF_INGEST_ROOTS', root);
    vi.stubEnv('EMBEDDING_PROVIDER', 'deterministic');
    vi.stubEnv('SPACEFOLDING_DISABLE_AST_SUBPROCESS', '1');
    try {
      for (const file of [original, alias]) {
        await buildCLI().parseAsync(['node', 'spacefolding', '--db', db, 'ingest', file]);
      }
      const index = new SQLiteRepository(db);
      try {
        expect(index.getAllChunks()).toMatchObject([{ path: 'src/item.ts', text: 'export const current = true;' }]);
      } finally { index.close(); }
    } finally { vi.unstubAllEnvs(); }
  });

  it('ingest command refuses a path outside the allowed roots', async () => {
    const allowed = track(mkdtempSync(join(tmpdir(), 'sf-cli-allow-')));
    const secret = track(mkdtempSync(join(tmpdir(), 'sf-cli-secret-')));
    writeFileSync(join(secret, 'id_rsa'), 'TOPSECRET');
    const dbPath = join(track(mkdtempSync(join(tmpdir(), 'sf-cli-db-'))), 'spacefolding.db');
    const previous = process.env.SF_INGEST_ROOTS;
    process.env.SF_INGEST_ROOTS = allowed;
    try {
      const cli = buildCLI();
      exitOverrideTree(cli);
      await expect(
        cli.parseAsync(['node', 'spacefolding', '--db', dbPath, 'ingest', secret])
      ).rejects.toThrow(/outside the allowed roots/);
    } finally {
      if (previous === undefined) delete process.env.SF_INGEST_ROOTS;
      else process.env.SF_INGEST_ROOTS = previous;
    }
  });

  it('ingest-project command refuses a path outside the allowed roots', async () => {
    const allowed = track(mkdtempSync(join(tmpdir(), 'sf-cli-allow-')));
    const secret = track(mkdtempSync(join(tmpdir(), 'sf-cli-secret-')));
    const dbPath = join(track(mkdtempSync(join(tmpdir(), 'sf-cli-db-'))), 'spacefolding.db');
    const previous = process.env.SF_INGEST_ROOTS;
    process.env.SF_INGEST_ROOTS = allowed;
    try {
      const cli = buildCLI();
      exitOverrideTree(cli);
      await expect(
        cli.parseAsync(['node', 'spacefolding', '--db', dbPath, 'ingest-project', secret])
      ).rejects.toThrow(/outside the allowed roots/);
    } finally {
      if (previous === undefined) delete process.env.SF_INGEST_ROOTS;
      else process.env.SF_INGEST_ROOTS = previous;
    }
  });

  it('watch command refuses a path outside the allowed roots before starting a watcher', async () => {
    const allowed = track(mkdtempSync(join(tmpdir(), 'sf-cli-allow-')));
    const secret = track(mkdtempSync(join(tmpdir(), 'sf-cli-secret-')));
    const dbPath = join(track(mkdtempSync(join(tmpdir(), 'sf-cli-db-'))), 'spacefolding.db');
    const previous = process.env.SF_INGEST_ROOTS;
    process.env.SF_INGEST_ROOTS = allowed;
    try {
      const cli = buildCLI();
      exitOverrideTree(cli);
      await expect(
        cli.parseAsync(['node', 'spacefolding', '--db', dbPath, 'watch', secret])
      ).rejects.toThrow(/outside the allowed roots/);
    } finally {
      if (previous === undefined) delete process.env.SF_INGEST_ROOTS;
      else process.env.SF_INGEST_ROOTS = previous;
    }
  });
});

describe('files that must stay out of the index', () => {
  const root = mkdtempSync(join(tmpdir(), 'sf-ignored-'));
  const put = (path: string, text: string | Buffer) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  execFileSync('git', ['init', '-q', root]);
  put('.gitignore', '*.secret.ts\n/notes/\n/packages/api/local.ts\n');
  put('.git/info/exclude', 'mine.ts\n');
  for (const dir of ['', 'config/', 'packages/api/', 'notes/']) {
    put(`${dir}app.ts`, `export const place = ${JSON.stringify(dir)};`);
    put(`${dir}keys.secret.ts`, 'export const key = "IGNORED";');
    put(`${dir}mine.ts`, 'export const key = "EXCLUDED";');
    put(`${dir}.env`, 'KEY=TRACKED');
    put(`${dir}server.pem`, 'TRACKED PRIVATE KEY');
    put(`${dir}.env.example`, 'KEY=');
    put(`${dir}manual.pdf`, Buffer.from([37, 80, 68, 70, 0, 1, 2]));
  }
  put('packages/api/local.ts', 'export const key = "IGNORED";');
  put('packages/api/build/kept.ts', 'export const tracked = true;');

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const stored = async (run: (pipeline: PipelineOrchestrator, dbPath: string) => Promise<unknown>) => {
    const { pipeline, dbPath } = createTestPipeline();
    try {
      await run(pipeline, dbPath);
      return pipeline.getStats().files.map(file => file.path).sort();
    } finally { pipeline.close(); rmSync(dbPath, { force: true }); }
  };

  it.each([
    ['the repository', '', ['.env.example', '.gitignore', 'app.ts', 'config/.env.example', 'config/app.ts',
      'packages/api/.env.example', 'packages/api/app.ts', 'packages/api/build/kept.ts']],
    ['a subfolder, with rules from the Git root', 'config', ['.env.example', 'app.ts']],
    ['a nested package, with an anchored rule', 'packages/api', ['.env.example', 'app.ts', 'build/kept.ts']],
    // The caller chose this folder, so the rule that ignores it does not apply.
    ['an ignored folder that was named', 'notes', ['.env.example', 'app.ts', 'keys.secret.ts', 'mine.ts']],
  ])('directory mode on %s', async (_, folder, expected) => {
    expect(await stored(p => p.ingestDirectory(join(root, folder)))).toEqual(expected);
  });

  it('stores nothing that Git ignores', async () => {
    const paths = await stored(p => p.ingestDirectory(root));
    let ignored = '';
    try { ignored = execFileSync('git', ['-C', root, 'check-ignore', '--no-index', ...paths], { encoding: 'utf8' }); }
    catch (error) { expect((error as { status: number }).status).toBe(1); } // 1: none is ignored
    expect(ignored).toBe('');
  });

  it('uses the rules of a nested repository, not those around it', async () => {
    const outer = mkdtempSync(join(tmpdir(), 'sf-nested-'));
    try {
      const inner = join(outer, 'dep');
      mkdirSync(join(inner, 'lib'), { recursive: true });
      for (const repo of [outer, inner]) execFileSync('git', ['init', '-q', repo]);
      writeFileSync(join(outer, '.gitignore'), 'lib/\n');
      writeFileSync(join(inner, '.git/info/exclude'), 'mine.ts\n');
      for (const name of ['lib/core.ts', 'mine.ts']) writeFileSync(join(inner, name), 'export const a = 1;');
      expect(await stored(p => p.ingestDirectory(outer))).toEqual(['.gitignore', 'dep/lib/core.ts']);
    } finally { rmSync(outer, { recursive: true, force: true }); }
  });

  it('knows the usual names of private files and their templates', () => {
    for (const name of ['.env', '.env.local', '.env~', '.envrc', 'prod.env', 'id_ed25519_sk', 'id_rsa.bak', 'key.ppk', 'tls.key', 'credentials', 'client_secret_1.json']) {
      expect(isPrivateFile(`some/${name}`), name).toBe(true);
    }
    for (const name of ['.env.example', 'example.env', '.env.sample', 'env.ts', 'environment.ts', 'credentials.ts', 'keyboard.ts', 'identity.go']) {
      expect(isPrivateFile(`some/${name}`), name).toBe(false);
    }
  });

  it('project mode applies the rules above a nested package', async () => {
    expect(await stored(p => p.ingestProject(join(root, 'packages/api')))).toEqual(['.env.example', 'app.ts']);
  });

  it('the edit hook applies them in a session started in a subfolder', async () => {
    const cwd = join(root, 'packages/api');
    const run = (file: string) => stored((pipeline) => runReindex({ cwd, tool_input: { file_path: join(cwd, file) } }, {
      ...createDefaultHookDeps(), logError: () => {}, openPipeline: async () => Object.assign(Object.create(pipeline), { close() {} }),
    }));
    expect(await run('app.ts')).toEqual(['app.ts']);
    expect(await run('local.ts')).toEqual([]);
    expect(await run('mine.ts')).toEqual([]);
  });

  it('reads the rules of a linked worktree, where .git is a file', async () => {
    const tree = mkdtempSync(join(tmpdir(), 'sf-worktree-'));
    try {
      writeFileSync(join(tree, '.git'), 'gitdir: /nowhere\n');
      writeFileSync(join(tree, '.gitignore'), 'private.ts\n');
      mkdirSync(join(tree, 'src'));
      for (const name of ['private.ts', 'public.ts']) writeFileSync(join(tree, 'src', name), 'export const a = 1;');
      expect(await stored(p => p.ingestDirectory(join(tree, 'src')))).toEqual(['public.ts']);
    } finally { rmSync(tree, { recursive: true, force: true }); }
  });

  it('the CLI says why a folder has nothing to index', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const home = mkdtempSync(join(tmpdir(), 'sf-home-'));
    vi.stubEnv('SF_INGEST_ROOTS', home);
    vi.stubEnv('EMBEDDING_PROVIDER', 'deterministic');
    try {
      execFileSync('git', ['init', '-q', home]);
      writeFileSync(join(home, '.gitignore'), '*\n!*/\n');
      mkdirSync(join(home, 'proj'));
      writeFileSync(join(home, 'proj/app.ts'), 'export const a = 1;');
      await buildCLI().parseAsync(['node', 'spacefolding', '--db', join(home, 'x.db'), 'ingest-project', join(home, 'proj')]);
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/Nothing was indexed.*ignore rules of .*sf-home-/));
    } finally { log.mockRestore(); vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); }
  });

  it.each(['.env', 'manual.pdf'])('the CLI skips %s even when it is named', async name => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { dbPath, pipeline } = createTestPipeline();
    vi.stubEnv('SF_INGEST_ROOTS', root);
    vi.stubEnv('EMBEDDING_PROVIDER', 'deterministic');
    try {
      await buildCLI().parseAsync(['node', 'spacefolding', '--db', dbPath, 'ingest', join(root, name)]);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Skipped'));
      expect(pipeline.getChunkCount()).toBe(0);
    } finally { log.mockRestore(); vi.unstubAllEnvs(); pipeline.close(); rmSync(dbPath, { force: true }); }
  });
});
