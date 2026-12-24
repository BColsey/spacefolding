import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SQLiteRepository } from '../src/storage/repository.js';
import {
  StructuralIndexer,
  extractStructureFallback,
  normalizeIdentifier,
  recoverJsDefinition,
} from '../src/providers/structural-indexer.js';
import { parseStructuralQuery } from '../src/core/query-planner.js';
import { PipelineOrchestrator } from '../src/pipeline/orchestrator.js';
import { ContextScorer } from '../src/core/scorer.js';
import { ContextRouter, DEFAULT_ROUTING_CONFIG } from '../src/core/router.js';
import { ContextIngester } from '../src/core/ingester.js';
import { estimateTokens } from '../src/providers/token-estimator.js';
import { DeterministicEmbeddingProvider } from '../src/providers/deterministic-embedding.js';
import { DeterministicCompressionProvider } from '../src/providers/deterministic-compression.js';
import { SimpleDependencyAnalyzer } from '../src/providers/dependency-analyzer.js';

let dbCounter = 0;
const dbPaths: string[] = [];
const originalDisableAst = process.env.SPACEFOLDING_DISABLE_AST_SUBPROCESS;

function testDbPath(): string {
  dbCounter++;
  const path = join(tmpdir(), `spacefolding-structural-${Date.now()}-${dbCounter}.db`);
  dbPaths.push(path);
  return path;
}

function createTestPipeline(): PipelineOrchestrator {
  const storage = new SQLiteRepository(testDbPath());
  const tokenEstimator = estimateTokens;
  const embeddingProvider = new DeterministicEmbeddingProvider();
  return new PipelineOrchestrator(
    storage,
    new ContextScorer(DEFAULT_ROUTING_CONFIG, embeddingProvider),
    new ContextRouter(DEFAULT_ROUTING_CONFIG),
    new DeterministicCompressionProvider(),
    new SimpleDependencyAnalyzer(),
    new ContextIngester(tokenEstimator),
    embeddingProvider
  );
}

beforeEach(() => {
  process.env.SPACEFOLDING_DISABLE_AST_SUBPROCESS = '1';
});

afterEach(() => {
  if (originalDisableAst === undefined) {
    delete process.env.SPACEFOLDING_DISABLE_AST_SUBPROCESS;
  } else {
    process.env.SPACEFOLDING_DISABLE_AST_SUBPROCESS = originalDisableAst;
  }
});

afterAll(() => {
  for (const path of dbPaths) {
    if (existsSync(path)) unlinkSync(path);
  }
});

describe('missing JavaScript and TypeScript definition ranges', () => {
  const code = (text: string, id = 'source', language = 'typescript') => ({
    id, text, type: 'code' as const, language,
  });

  it('skips overloads and matches a generic implementation with nested constraints', () => {
    const source = [
      'export function select<T>(source: T[]): T;',
      'export function select<T extends { id: string }, U = Map<string, T>>(',
      '  source: T[],',
      '  transform: (value: T) => U,',
      '): U {',
      '  return transform(source[0]);',
      '}',
      'export function next() {}',
    ].join('\r\n');
    expect(recoverJsDefinition('select', [code(source)])).toEqual({
      chunkId: 'source', name: 'select', startLine: 2, endLine: 7,
    });
  });

  it('ignores type and callback braces, comments and strings in typed methods', () => {
    const source = [
      'class Loader {',
      '  public async read<T extends Record<string, () => unknown>>(',
      '    options: { key: string; fallback: T },',
      '    convert = (data: T) => ({ data, label: ")" }),',
      '  ): Promise<T> {',
      '    /* } */ return convert(options.fallback).data;',
      '  }',
      '  store(item: { key: string; value: number }): void {',
      '    save(item);',
      '  }',
      '}',
    ].join('\n');
    expect(recoverJsDefinition('read', [code(source)])).toMatchObject({ startLine: 2, endLine: 7 });
    expect(recoverJsDefinition('store', [code(source)])).toMatchObject({ startLine: 8, endLine: 10 });
  });

  it.each(['typescript', 'javascript'])('distinguishes multiline %s methods from calls', language => {
    const source = [
      'class Loader {',
      '  async read(',
      '    value = defaultValue(), // ) {',
      '    name = ")",',
      '  ) {',
      '    send(',
      '      value,',
      '      () => { process(name); },',
      '    );',
      '    other()',
      '    { useValue(); }',
      '  }',
      '}',
    ].join('\n');
    const chunks = [code(source, 'file', language)];
    expect(recoverJsDefinition('read', chunks)).toMatchObject({ startLine: 2, endLine: 12 });
    for (const name of ['send', 'other', 'defaultValue']) {
      expect(recoverJsDefinition(name, chunks)).toBeUndefined();
    }
  });

  it('finds the body after object, generic, array and union return types', () => {
    for (const result of [
      '{ ids: T[] }', 'Promise<{\n  ok: boolean\n}>', 'T[] | undefined', 'T & { id: string }', '(n: number) => T',
    ]) {
      const text = `function test<T>(arg: T): ${result} {\n  throw new Error();\n}`;
      expect(recoverJsDefinition('test', [code(text)])).toMatchObject({
        startLine: 1, endLine: text.split('\n').length,
      });
      expect(recoverJsDefinition('test', [code('test<T>(item: T): ' + result + ';')])).toBeUndefined();
    }
  });

  it('declines a second embedded or truncated body and an uncertain closing brace', () => {
    const body = 'function test<T>(arg: T) {\n  return arg;\n}';
    for (const text of [
      'class Loader { test<T>(item: T) {\n    return item;\n  }\n}',
      'function test<U>(item: U) {\n  return item;',
      'test(\n  value: string,',
    ]) {
      expect(recoverJsDefinition('test', [code(body), code(text, 'other')])).toBeUndefined();
    }
    const regex = 'function test<T>(arg: T) {\n  if (arg) {\n    check(/[}]/);\n  }\n  return arg;\n}';
    expect(recoverJsDefinition('test', [code(regex)])).toBeUndefined();
    expect(recoverJsDefinition('test', [code(regex.replace('[}]', '[a-z]{2,}'))])).toMatchObject({ endLine: 6 });
  });

  it('declines incomplete, ambiguous and unsupported sources', () => {
    const body = 'function test<T>(value: T) {\n  return value;\n}';
    for (const text of [
      'test<T>(value);', 'test<T>(key: T): { result: T };',
      'test<T>(key: T): Promise<{ result: T }>;', 'function test<T>(',
      'function test<T>(arg: T) {', 'test(\n  callback,\n);',
      '/*\n' + body + '\n*/', 'const example = `\n' + body + '\n`;',
      body + '\n' + body, body + ' '.repeat(32768), body + '\ntest();'.repeat(32),
      'function test<T>(' + ' '.repeat(4096) + 'value: T) {}',
    ]) {
      expect(recoverJsDefinition('test', [code(text)])).toBeUndefined();
    }
    expect(recoverJsDefinition('test', [code(body), code(body, 'other')])).toBeUndefined();
    expect(recoverJsDefinition('test', [code(body, 'sample', 'python')])).toBeUndefined();
    expect(recoverJsDefinition('test', [code(body), code('def test(): pass', 'sample', 'python')])).toBeUndefined();
    expect(recoverJsDefinition('Test', [code(body)])).toBeUndefined();
  });
});

describe('structural extraction fallback', () => {
  it.each(['typescript', 'javascript'])('keeps %s parameters and comments out of the body boundary', language => {
    const source = [
      'export function normalize(',
      '  { value } = {},',
      '  fallback = () => ({ key: "}" }),',
      ') {',
      '  // Example: });',
      '  const close = "}";',
      '  return value || fallback();',
      '}',
      'export function sibling() {}',
    ].join('\n');
    const { symbols } = extractStructureFallback(source, language);
    expect(symbols.find(s => s.name === 'normalize')).toMatchObject({ startLine: 1, endLine: 8 });
    expect(symbols.find(s => s.name === 'sibling')).toMatchObject({ startLine: 9, endLine: 9 });
  });

  it('includes the body after a multiline Python signature closes at the original indent', () => {
    const source = [
      'class Session:',
      '    async def renew(',
      '        self,',
      '        key,',
      '    ) -> bool:',
      '        return await self.write(key)',
      '    def read(self):',
      '        return self.key',
    ].join('\r\n');
    const { symbols } = extractStructureFallback(source, 'python');
    expect(symbols.find(s => s.name === 'renew')).toMatchObject({ startLine: 2, endLine: 6 });
    expect(symbols.find(s => s.name === 'read')).toMatchObject({ startLine: 7, endLine: 8 });
  });

  const python = process.env.PYTHON || 'python3';
  const havePython = spawnSync(python, ['-c', 'import sys; sys.exit(sys.version_info < (3, 10))']).status === 0;
  it.runIf(havePython).each(['bundled', 'module-cache', 'pack-cache'])(
    'uses the packaged extractor with a %s language pack, without fetching grammars', async mode => {
      const dir = mkdtempSync(join(tmpdir(), 'sf-parser-'));
      const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir);
      try {
        vi.stubEnv('PYTHON', python);
        vi.stubEnv('PYTHONPATH', dir);
        vi.stubEnv('SPACEFOLDING_DISABLE_AST_SUBPROCESS', '0');
        mkdirSync(join(dir, 'scripts'));
        writeFileSync(join(dir, 'scripts', 'structural-indexer.py'), '# Unrelated project file\n');
        writeFileSync(join(dir, 'tree_sitter.py'), `
from types import SimpleNamespace
class Parser:
    def __init__(self, grammar):
        assert grammar == "python"
    def parse(self, text):
        assert isinstance(text, bytes)
        return SimpleNamespace(root_node=SimpleNamespace(type="module", children=[]))
`);
        const bundled = 'def get_parser(name): return Parser(name)';
        const lookup = mode === 'module-cache' ? 'get_language_cache_only = cached' : `
class Pack:
    @staticmethod
    def default(): return Pack()
    language_cache_only = staticmethod(cached)
`;
        writeFileSync(join(dir, 'tree_sitter_language_pack.py'), `
from tree_sitter import Parser
def cached(name):
    if name != "python": raise ValueError("uncached language")
    return name
def get_parser(name): raise AssertionError("automatic download")
${mode === 'bundled' ? bundled : lookup}
`);
        const indexer = new StructuralIndexer();
        const miss = await indexer.extract('export function test() {}', 'typescript');
        expect(miss.backend).toBe('regex-fallback');
        const hit = await indexer.extract('def example():\n    pass', 'python');
        expect(hit.backend).toBe('tree-sitter');
        expect(hit.symbols.map(s => s.name)).toContain('example');
      } finally {
        cwd.mockRestore();
        vi.unstubAllEnvs();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  function parserFixture() {
    const dir = mkdtempSync(join(tmpdir(), 'sf-parser-'));
    vi.stubEnv('PYTHON', python);
    vi.stubEnv('PYTHONPATH', dir);
    vi.stubEnv('SPACEFOLDING_DISABLE_AST_SUBPROCESS', '0');
    writeFileSync(join(dir, 'tree_sitter_language_pack.py'), `
import atexit, os, time
from pathlib import Path
from types import SimpleNamespace
def event(kind):
    with Path(__file__).with_name("events").open("a") as log:
        print(f"{os.getpid()} {kind}", file=log)
event("start")
atexit.register(event, "exit")
def parse(text):
    event("parse")
    if b"timeout" in text: time.sleep(30)
    if b"crash" in text: os._exit(1)
    if b"wrong_id" in text: print('{"id":"other","result":{}}', flush=True)
    return SimpleNamespace(root_node=SimpleNamespace(type="module", children=[]))
def get_parser(name):
    if name != "python": raise ValueError("missing")
    return SimpleNamespace(parse=parse)
`);
    return {
      events: () => readFileSync(join(dir, 'events'), 'utf8').trim().split('\n').map(s => s.split(' ')[1]),
      cleanup: () => {
        vi.unstubAllEnvs();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  }

  it.runIf(havePython)('reuses a parser across files, keeps parsing edits and closes it with the pipeline', async () => {
    const { events, cleanup } = parserFixture();
    const pipeline = createTestPipeline();
    try {
      await pipeline.reingestFile('missing.ts', 'export const missing = 1;');
      for (const name of ['first', 'second', 'third']) {
        const file = name === 'second' ? 'other.py' : 'main.py';
        const { chunks: [id] } = await pipeline.reingestFile(file, `# é\n\ndef ${name}():\n    pass\n`);
        expect(pipeline.getSymbolsForChunk(id)).toMatchObject([{ name, path: file, metadata: { backend: 'tree-sitter' } }]);
      }
      expect(events()).toEqual(['start', 'parse', 'parse', 'parse']);
    } finally {
      pipeline.close();
      try { await vi.waitFor(() => expect(events().at(-1)).toBe('exit')); }
      finally { cleanup(); }
    }
  });

  it.runIf(havePython)('isolates overlapping parses and retires an idle worker', async () => {
    const { events, cleanup } = parserFixture();
    const indexer = new StructuralIndexer({ reuseSubprocess: true });
    try {
      const names = ['one', 'two'];
      const results = await Promise.all(names.map(name => indexer.extract(`def ${name}(): pass`, 'python', name)));
      for (const [i, result] of results.entries()) {
        expect(result.backend).toBe('tree-sitter');
        expect(result.symbols).toMatchObject([{ name: names[i], path: names[i] }]);
      }
      await vi.waitFor(() => expect(events().filter(e => e === 'exit')).toHaveLength(2), { timeout: 4000 });
      expect((await indexer.extract('def later(): pass', 'python')).backend).toBe('tree-sitter');
      expect(events().filter(e => e === 'start')).toHaveLength(3);
    } finally {
      indexer.close();
      try { await vi.waitFor(() => expect(events().at(-1)).toBe('exit')); }
      finally { cleanup(); }
    }
  });

  it.runIf(havePython).each(['timeout', 'crash', 'wrong_id'])('discards a failed parser after %s', async failure => {
    const { events, cleanup } = parserFixture();
    const indexer = new StructuralIndexer({ reuseSubprocess: true, timeoutMs: 1000 });
    try {
      expect((await indexer.extract('def first(): pass', 'python')).backend).toBe('tree-sitter');
      const failed = await indexer.extract(`def ${failure}(): pass`, 'python');
      expect(failed.backend).toBe('regex-fallback');
      expect(failed.symbols.map(s => s.name)).toEqual([failure]);
      expect((await indexer.extract('def later(): pass', 'python')).backend).toBe('regex-fallback');
      expect(events()).toEqual(['start', 'parse', 'parse']);
    } finally { indexer.close(); cleanup(); }
  });

  it('keeps indexing when the optional extractor exits before reading a large request', async () => {
    // Node rejects the Python script at startup without reading stdin. Use
    // more data than the OS pipe can buffer to exercise a pending write.
    vi.stubEnv('PYTHON', process.execPath);
    vi.stubEnv('SPACEFOLDING_DISABLE_AST_SUBPROCESS', '0');
    try {
      const indexer = new StructuralIndexer();
      const source = 'export function recover() {}\n//' + 'x'.repeat(1_500_000);
      const result = await indexer.extract(source, 'typescript', 'src/recovery.ts');
      expect(result.backend).toBe('regex-fallback');
      expect(result.symbols.map(s => s.name)).toEqual(['recover']);
      const next = await indexer.extract('export function next() {}', 'typescript');
      expect(next.symbols.map(s => s.name)).toEqual(['next']);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('extracts TypeScript symbols and imports', () => {
    const result = extractStructureFallback(
      "import { Router } from './router';\nexport function authenticate(token: string) {\n  return token;\n}\nclass LoginService {}",
      'typescript',
      'src/auth/login.ts'
    );
    expect(result.symbols.map((s) => [s.kind, s.name])).toEqual([
      ['function', 'authenticate'],
      ['class', 'LoginService'],
    ]);
    expect(result.references[0].target).toBe('./router');
  });

  it('extracts exported TypeScript symbols, methods, normalized imports, and calls', () => {
    const result = extractStructureFallback(
      [
        "import { verifyToken } from './AuthTokens';",
        'export function authenticate(token: Token): Result {',
        '  return verifyToken(token);',
        '}',
        'class LoginService extends BaseService implements AuthService {',
        '  public login(user: User) {',
        '    return authenticate(user.token);',
        '  }',
        '}',
        "export { LoginService as Service } from './services';",
      ].join('\n'),
      'typescript',
      'src/auth/login.ts'
    );

    expect(result.symbols).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: 'authenticate',
        kind: 'function',
        isExported: true,
        normalizedName: 'authenticate',
      }),
      expect.objectContaining({ name: 'login', kind: 'method' }),
    ]));

    expect(result.references).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'import',
        target: './AuthTokens',
        normalizedTarget: normalizeIdentifier('./AuthTokens'),
      }),
      expect.objectContaining({ kind: 'export', target: 'authenticate' }),
      expect.objectContaining({ kind: 'call', target: 'verifyToken' }),
      expect.objectContaining({ kind: 'inheritance', target: 'BaseService' }),
      expect.objectContaining({ kind: 'inheritance', target: 'AuthService' }),
    ]));
  });

  it('does not index local TypeScript variables as structural symbols', () => {
    const result = extractStructureFallback(
      [
        'export function summarizeChunks() {',
        '  const chunk = { count: 1 };',
        '  return chunk.count;',
        '}',
        'const topLevelHelper = () => true;',
      ].join('\n'),
      'typescript',
      'src/summary.ts'
    );

    expect(result.symbols.map((symbol) => [symbol.kind, symbol.name])).toEqual([
      ['function', 'summarizeChunks'],
      ['function', 'topLevelHelper'],
    ]);
  });

  it('extracts JavaScript CommonJS references', () => {
    const result = extractStructureFallback(
      "const api = require('./api');\nmodule.exports = function createServer() {}",
      'javascript',
      'server.js'
    );
    expect(result.references.map((r) => r.target)).toContain('./api');
  });

  it('extracts Python symbols and imports', () => {
    const result = extractStructureFallback(
      'from auth.tokens import verify\nclass LoginService:\n    pass\n\ndef authenticate(token):\n    return verify(token)\n',
      'python',
      'auth/login.py'
    );
    expect(result.symbols.map((s) => s.name)).toEqual(['LoginService', 'authenticate']);
    expect(result.references[0].target).toBe('auth.tokens');
  });

  it('extracts Rust symbols and uses', () => {
    const result = extractStructureFallback(
      'use crate::auth::Token;\npub struct LoginService {}\npub fn authenticate(token: Token) -> bool { true }\n',
      'rust',
      'src/auth.rs'
    );
    expect(result.symbols.map((s) => [s.kind, s.name])).toEqual([
      ['struct', 'LoginService'],
      ['function', 'authenticate'],
    ]);
    expect(result.references[0].target).toBe('crate::auth::Token');
  });

  it('extracts Go symbols and imports', () => {
    const result = extractStructureFallback(
      'package auth\n\nimport "context"\n\ntype LoginService struct {}\nfunc Authenticate(ctx context.Context) bool { return true }\n',
      'go',
      'auth/login.go'
    );
    expect(result.symbols.map((s) => s.name)).toEqual(['LoginService', 'Authenticate']);
    expect(result.references[0].target).toBe('context');
  });

  it('extracts Java symbols and imports', () => {
    const result = extractStructureFallback(
      'import com.example.Token;\npublic class LoginService {\n  public boolean authenticate(Token token) { return true; }\n}\n',
      'java',
      'src/LoginService.java'
    );
    expect(result.symbols.map((s) => [s.kind, s.name])).toEqual([
      ['class', 'LoginService'],
      ['method', 'authenticate'],
    ]);
    expect(result.references[0].target).toBe('com.example.Token');
  });

  it('returns no symbols for empty, malformed, or unsupported source without throwing', () => {
    expect(extractStructureFallback('', 'typescript').symbols).toEqual([]);
    expect(() => extractStructureFallback('export function ( {', 'typescript')).not.toThrow();
    expect(extractStructureFallback('export function ( {', 'typescript').symbols).toEqual([]);
    expect(extractStructureFallback('export function authenticate() {}', 'markdown').symbols).toEqual([]);
  });

  it('degrades unsupported languages through the StructuralIndexer without throwing', async () => {
    const indexer = new StructuralIndexer({ disableSubprocess: true });

    await expect(indexer.extract('export function authenticate() {}', 'markdown', 'docs/auth.md'))
      .resolves.toEqual({
        symbols: [],
        references: [],
        backend: 'regex-fallback',
      });
  });
});

describe('structural index repository', () => {
  it('loads ordered reference names per chunk and reflects replacements and removals', () => {
    const repo = new SQLiteRepository(':memory:');
    try {
      for (const id of ['first', 'second', 'no-references']) {
        repo.storeChunk({ id, text: id, source: 'file', type: 'code', timestamp: 1,
          tokensEstimate: 1, childrenIds: [], metadata: {} });
      }
      const reference = (target: string, startLine: number, path = 'src/lib.ts') => ({
        path, target, normalizedTarget: target.toLowerCase(), kind: 'call' as const, startLine,
        endLine: startLine, metadata: { extra: 'retained' },
      });
      repo.storeCodeStructure('first', [], [
        reference('later', 6), reference('zero', 3), reference('alpha', 3),
        reference('alpha', 3), reference('quoted "🔑"', 4, 'src/earlier.ts'),
      ]);
      repo.storeCodeStructure('second', [], [reference('alpha', 1)]);
      const targets = repo.referenceTargetsByChunk();
      expect(targets.get('first')).toEqual(['quoted "🔑"', 'alpha', 'alpha', 'zero', 'later']);
      expect(targets.has('no-references')).toBe(false);
      const full = repo.getAllCodeReferences();
      for (const [id, names] of targets) {
        expect(names).toEqual(full.filter(r => r.chunkId === id).map(r => r.target));
      }
      repo.storeCodeStructure('first', [], [reference('changed', 1)]);
      repo.deleteChunk('second');
      expect(repo.referenceTargetsByChunk()).toEqual(new Map([['first', ['changed']]]));
      expect(repo.getCodeReferences('first')[0].metadata).toEqual({ extra: 'retained' });
    } finally {
      repo.close();
    }
  });

  it('persists, replaces, and cascades code symbols and references', () => {
    const repo = new SQLiteRepository(testDbPath());
    const chunk = {
      id: 'chunk-1',
      source: 'file',
      type: 'code' as const,
      text: 'export function authenticate() {}',
      timestamp: Date.now(),
      path: 'src/auth/login.ts',
      language: 'typescript',
      tokensEstimate: 5,
      childrenIds: [],
      metadata: {},
    };
    repo.storeChunk(chunk);

    const first = extractStructureFallback(chunk.text, chunk.language, chunk.path);
    repo.storeCodeStructure(chunk.id, first.symbols, first.references);
    expect(repo.getCodeSymbols(chunk.id).map((s) => s.name)).toEqual(['authenticate']);

    const second = extractStructureFallback('export class LoginService {}', chunk.language, chunk.path);
    repo.storeCodeStructure(chunk.id, second.symbols, second.references);
    expect(repo.getCodeSymbols(chunk.id).map((s) => s.name)).toEqual(['LoginService']);

    repo.deleteChunk(chunk.id);
    expect(repo.getCodeSymbols(chunk.id)).toEqual([]);
    repo.close();
  });

  it('prioritizes exact path, symbol, and reference matches in structural search', () => {
    const repo = new SQLiteRepository(testDbPath());
    const now = Date.now();
    for (const chunk of [
      {
        id: 'exact-path',
        source: 'file',
        type: 'code' as const,
        text: 'export class HybridRetriever {}',
        timestamp: now,
        path: 'src/core/retriever.ts',
        language: 'typescript',
        tokensEstimate: 20,
        childrenIds: [],
        metadata: {},
      },
      {
        id: 'same-filename',
        source: 'file',
        type: 'code' as const,
        text: 'export class LegacyRetriever {}',
        timestamp: now,
        path: 'src/legacy/retriever.ts',
        language: 'typescript',
        tokensEstimate: 20,
        childrenIds: [],
        metadata: {},
      },
      {
        id: 'repository',
        source: 'file',
        type: 'code' as const,
        text: 'export class SQLiteRepository {}',
        timestamp: now,
        path: 'src/storage/repository.ts',
        language: 'typescript',
        tokensEstimate: 20,
        childrenIds: [],
        metadata: {},
      },
      {
        id: 'consumer',
        source: 'file',
        type: 'code' as const,
        text: 'const repo: RepositoryContract = createRepository();',
        timestamp: now,
        path: 'src/core/consumer.ts',
        language: 'typescript',
        tokensEstimate: 20,
        childrenIds: [],
        metadata: {},
      },
    ]) {
      repo.storeChunk(chunk);
    }
    repo.storeCodeStructure('repository', [
      {
        id: 'repository:SQLiteRepository',
        chunkId: 'repository',
        path: 'src/storage/repository.ts',
        language: 'typescript',
        name: 'SQLiteRepository',
        normalizedName: 'sqliterepository',
        kind: 'class',
        signature: 'SQLiteRepository',
        startLine: 1,
        endLine: 1,
        isExported: true,
        metadata: {},
      },
    ], []);
    repo.storeCodeStructure('consumer', [], [
      {
        id: 'consumer:RepositoryContract',
        chunkId: 'consumer',
        path: 'src/core/consumer.ts',
        language: 'typescript',
        target: 'RepositoryContract',
        normalizedTarget: 'repositorycontract',
        kind: 'import',
        startLine: 1,
        endLine: 1,
        metadata: {},
      },
    ]);

    const pathResults = repo.searchByStructure(parseStructuralQuery('src/core/retriever.ts'), 5);
    expect(pathResults[0].chunkId).toBe('exact-path');
    expect(pathResults[0].reasons).toContain('path exact match: src/core/retriever.ts');

    const symbolResults = repo.searchByStructure(parseStructuralQuery('SQLiteRepository'), 5);
    expect(symbolResults[0].chunkId).toBe('repository');
    expect(symbolResults[0].reasons.some((reason) =>
      reason === 'symbol exact match: SQLiteRepository'
      || reason === 'symbol strong exact match: SQLiteRepository'
    )).toBe(true);

    const referenceResults = repo.searchByStructure(parseStructuralQuery('RepositoryContract'), 5);
    expect(referenceResults[0].chunkId).toBe('consumer');
    expect(referenceResults[0].reasons.some((reason) =>
      reason === 'direct reference exact match: RepositoryContract'
      || reason === 'direct reference strong exact match: RepositoryContract'
    )).toBe(true);
    expect(referenceResults[0].dependencyBoost).toBeGreaterThan(0);
    // Force the long-query fallback and compare every score and reason with
    // the SQLite substring prefilter, including partial and split names.
    for (const term of ['RepositoryContract', 'contrac', 'otherContract', 'unrelated', 'it']) {
      const short = parseStructuralQuery(term);
      const extra = Array.from({ length: 20 }, (_, i) => `unused${i}`);
      const long = { ...short, identifierParts: [...short.identifierParts, ...extra] };
      expect(repo.searchByStructure(short)).toEqual(repo.searchByStructure(long));
    }
    repo.close();
  });

  it('scores path-only and shared lexical matches once with stable tie ordering', () => {
    const repo = new SQLiteRepository(':memory:');
    try {
      for (const [id, text, path] of [
        ['path', 'no match', 'src/needle.ts'], ['both', 'Needle', 'needle.ts'],
        ['body', 'needle', 'src/main.ts'], ['miss', 'other', 'readme.md'],
      ]) {
        repo.storeChunk({ id, path, text, source: 'file', type: 'code', timestamp: 1, tokensEstimate: 1,
          childrenIds: [], metadata: {} });
      }
      expect(repo.searchByLexical('needle NEEDLE')).toEqual([
        { chunkId: 'path', score: 5 }, { chunkId: 'both', score: 5 }, { chunkId: 'body', score: 2 },
      ]);
      expect(repo.searchByLexical('needle', 1)).toEqual([{ chunkId: 'path', score: 5 }]);
    } finally {
      repo.close();
    }
  });
});

describe('structural retrieval integration', () => {
  it('keeps duplicate file contents at different paths', async () => {
    const pipeline = createTestPipeline();
    const content = 'export function sharedHelper() { return true; }';
    const first = await pipeline.ingest('file', content, 'code', 'src/a/shared.ts', 'typescript');
    const second = await pipeline.ingest('file', content, 'code', 'src/b/shared.ts', 'typescript');
    expect(first.id).not.toBe(second.id);
    expect(pipeline.getAllChunks().filter((chunk) => chunk.path?.endsWith('shared.ts'))).toHaveLength(2);
    pipeline.close();
  });

  it('ranks structural symbol matches above unrelated lexical matches', async () => {
    const pipeline = createTestPipeline();
    await pipeline.ingest(
      'file',
      'export function authenticate(token: string) { return token.length > 0; }',
      'code',
      'src/auth/login.ts',
      'typescript'
    );
    await pipeline.ingest(
      'file',
      '// authenticate authenticate authenticate\nexport function unrelated() { return false; }',
      'code',
      'src/noise/comments.ts',
      'typescript'
    );

    const result = await pipeline.retrieve('find authenticate implementation', 10_000, {
      strategy: 'structural',
      topK: 5,
    });

    expect(result.chunks[0].path).toBe('src/auth/login.ts');
    expect(result.retrieval[0].sources).toContain('structural');
    pipeline.close();
  });

  it('ranks exact local declarations for contains-file lookup queries', async () => {
    const pipeline = createTestPipeline();
    await pipeline.ingest(
      'file',
      [
        'function parseAtom(block: string) {',
        "  const title = (extractTag(block, 'title') ?? '').trim();",
        '  return { title };',
        '}',
      ].join('\n'),
      'code',
      'src/connectors/arxiv.ts',
      'typescript'
    );
    await pipeline.ingest(
      'file',
      [
        'export interface Task {',
        '  title: string;',
        '}',
        'export function render(task: Task) {',
        '  return `${task.title} ${task.title}`;',
        '}',
      ].join('\n'),
      'code',
      'src/supervisor/tasks.ts',
      'typescript'
    );

    const result = await pipeline.retrieve('which file contains title', 10_000, {
      strategy: 'structural',
      mode: 'exhaustive',
      topK: 5,
    });

    expect(result.chunks[0].path).toBe('src/connectors/arxiv.ts');
    expect(result.retrieval[0].reasons).toEqual(expect.arrayContaining([
      expect.stringContaining('sparse exact identifier declaration: title'),
    ]));
    pipeline.close();
  });
});
