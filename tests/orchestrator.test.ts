import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PipelineOrchestrator } from '../src/pipeline/orchestrator.js';
import { ContextScorer } from '../src/core/scorer.js';
import { ContextRouter, DEFAULT_ROUTING_CONFIG } from '../src/core/router.js';
import { ContextIngester } from '../src/core/ingester.js';
import { codeExcerpt } from '../src/core/code-excerpt.js';
import type { ChunkingConfig } from '../src/core/chunker.js';
import { estimateTokens } from '../src/providers/token-estimator.js';
import { DeterministicEmbeddingProvider } from '../src/providers/deterministic-embedding.js';
import { DeterministicCompressionProvider } from '../src/providers/deterministic-compression.js';
import { SimpleDependencyAnalyzer } from '../src/providers/dependency-analyzer.js';
import { SQLiteRepository } from '../src/storage/repository.js';
import type { CodeSymbol, CompressionProvider, DependencyLink, EmbeddingProvider, RerankerProvider } from '../src/types/index.js';

let dbCounter = 0;
const dbPaths: string[] = [];
const projectDirs: string[] = [];
const originalDisableAst = process.env.SPACEFOLDING_DISABLE_AST_SUBPROCESS;

function createTestPipeline(
  chunkingConfig?: ChunkingConfig,
  embeddingProvider?: EmbeddingProvider,
  compressor: CompressionProvider = new DeterministicCompressionProvider(),
  reranker?: RerankerProvider,
): {
  pipeline: PipelineOrchestrator;
  dbPath: string;
  storage: SQLiteRepository;
} {
  dbCounter += 1;
  const dbPath = join(tmpdir(), `spacefolding-orchestrator-${Date.now()}-${dbCounter}.db`);
  dbPaths.push(dbPath);

  const storage = new SQLiteRepository(dbPath);
  const tokenEstimator = estimateTokens;
  const resolvedEmbeddingProvider = embeddingProvider ?? new DeterministicEmbeddingProvider();

  return {
    dbPath,
    storage,
    pipeline: new PipelineOrchestrator(
      storage,
      new ContextScorer(DEFAULT_ROUTING_CONFIG, resolvedEmbeddingProvider),
      new ContextRouter(DEFAULT_ROUTING_CONFIG),
      compressor,
      new SimpleDependencyAnalyzer(),
      new ContextIngester(tokenEstimator, chunkingConfig),
      resolvedEmbeddingProvider,
      undefined,
      reranker,
    ),
  };
}

function functionBlock(name: string, word: string): string {
  const rows = Array.from({ length: 48 }, (_, index) => `    '${word}-${index}',`);
  return `export function ${name}() {\n  return [\n${rows.join('\n')}\n  ].join(' ');\n}`;
}

function compactFunctionBlock(name: string, word: string): string {
  const rows = Array.from({ length: 8 }, (_, index) => `    '${word}-${index}',`);
  return `export function ${name}() {\n  return [\n${rows.join('\n')}\n  ].join(' ');\n}`;
}

function createProjectDir(files: Record<string, string>): string {
  dbCounter += 1;
  const dir = join(tmpdir(), `spacefolding-orchestrator-project-${Date.now()}-${dbCounter}`);
  projectDirs.push(dir);
  for (const [filePath, content] of Object.entries(files)) {
    const fullPath = join(dir, filePath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content);
  }
  return dir;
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
  for (const dbPath of dbPaths) {
    if (existsSync(dbPath)) unlinkSync(dbPath);
  }
  for (const dir of projectDirs) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

describe('PipelineOrchestrator', () => {
  it('returns the source and tier from the snapshot used to score a deterministic match', async () => {
    const { pipeline, dbPath, storage } = createTestPipeline();
    const writer = new SQLiteRepository(dbPath);
    try {
      const chunk = await pipeline.ingest('file', 'export const SignalCounter = 1;', 'code', 'src/x.ts');
      const link = { type: 'references' as const, weight: 1 };
      storage.storeDependency({ fromId: chunk.id, toId: 'a', ...link });
      storage.storeDependency({ fromId: 'b', toId: chunk.id, ...link });
      storage.storeDependency({ fromId: chunk.id, toId: chunk.id, ...link });
      const before = await pipeline.retrieve('SignalCounter', 1024, { strategy: 'structural' });
      expect(before.chunks[0].text).toBe(chunk.text);
      expect(before.tiers.get(chunk.id)).toBe('hot');

      const lexical = storage.scanLexical.bind(storage);
      vi.spyOn(storage, 'scanLexical').mockImplementationOnce((query, topK, visit) => {
        const hits = lexical(query, topK, visit);
        writer.storeChunk({ ...chunk, text: 'export const Other = 2;' });
        writer.removeAllDependenciesForChunk(chunk.id);
        return hits;
      });

      expect(await pipeline.retrieve('SignalCounter', 1024, { strategy: 'structural' })).toEqual(before);
      const next = await pipeline.retrieve('Other', 1024, { strategy: 'structural' });
      expect(next.chunks[0].text).toBe('export const Other = 2;');
      expect(next.tiers.get(chunk.id)).toBe('warm');
    } finally {
      writer.close();
      pipeline.close();
    }
  });

  it('starts all search reads after an asynchronous query embedding finishes', async () => {
    const embed = vi.fn(async () => [1, 0]);
    const { pipeline, dbPath } = createTestPipeline(undefined, {
      quality: 'local', embed, embedBatch: async texts => texts.map(() => [1, 0]),
    });
    const writer = new SQLiteRepository(dbPath);
    try {
      const old = await pipeline.ingest('file', 'export function SignalCounter() {}', 'code', 'src/x.ts');
      const query = () => pipeline.retrieve('SignalCounter', 1024, { strategy: 'structural' });
      expect((await query()).retrieval[0].sources).toContain('structural');
      embed.mockClear().mockImplementationOnce(async () => {
        await Promise.resolve();
        writer.deleteChunk(old.id);
        return [1, 0];
      });
      const changed = await query();
      expect(embed).toHaveBeenCalledTimes(1);
      expect(changed.chunks).toEqual([]);
      expect(changed.retrieval).toEqual([]);
    } finally {
      writer.close();
      pipeline.close();
    }
  });

  it('returns the same documents the reranker saw even if a writer reuses the ID', async () => {
    let replace: () => void;
    const rerank = vi.fn(async (_query: string, _docs: string[]) => {
      await Promise.resolve();
      replace();
      return [{ index: 0, score: 0.7, reason: 'match' }];
    });
    const { pipeline, dbPath, storage } = createTestPipeline(undefined, undefined, undefined, { rerank });
    const writer = new SQLiteRepository(dbPath);
    try {
      const chunk = await pipeline.ingest('file', 'export const oldSetting = true;', 'code', 'src/x.ts');
      const replacement = 'export const newSetting = false;';
      replace = () => writer.storeChunk({ ...chunk, text: replacement });
      const result = await pipeline.retrieve('oldSetting', 1024, { strategy: 'text' });
      expect(rerank).toHaveBeenCalledWith('oldSetting', [`src/x.ts\n${chunk.text}`]);
      expect(result.retrieval[0].reasons.join(' ')).toContain('reranker match');
      expect(storage.getChunk(chunk.id)?.text).toBe(replacement);
      expect(result.chunks[0].text).toBe(chunk.text);
    } finally {
      writer.close();
      pipeline.close();
    }
  });

  it('discards a lazily built vector cache after a later read aborts the snapshot', async () => {
    const { pipeline, storage } = createTestPipeline(undefined, {
      quality: 'local', embed: async () => [1, 0], embedBatch: async texts => texts.map(() => [1, 0]),
    });
    try {
      const chunk = await pipeline.ingest('file', 'export const setting = true;', 'code', 'src/x.ts');
      const load = vi.spyOn(storage, 'initVectorIndex');
      vi.spyOn(storage, 'getSelectedChunks').mockImplementationOnce(() => { throw new Error('interrupted'); });
      const search = () => pipeline.retrieve('setting', 1024, { strategy: 'vector' });
      await expect(search()).rejects.toThrow('interrupted');
      expect((await search()).chunks.map(c => c.id)).toEqual([chunk.id]);
      expect(load).toHaveBeenCalledTimes(2);
    } finally {
      pipeline.close();
    }
  });

  it('counts distinct incident links once when reading display tiers', () => {
    const { pipeline, storage } = createTestPipeline();
    try {
      for (const [fromId, toId] of [['hub', 'hub'], ['x', 'hub'], ['mid', 'hub'], ['mid', 'mid']]) {
        storage.storeDependency({ fromId, toId, type: 'references', weight: 1 });
      }
      expect(storage.hotChunkIds([])).toEqual(new Set());
      expect(storage.hotChunkIds(['x', 'hub', 'hub', 'mid', 'none'])).toEqual(new Set(['hub']));
    } finally {
      pipeline.close();
    }
  });

  it('removeDependencies deletes links from storage', () => {
    const { pipeline } = createTestPipeline();
    const link: DependencyLink = {
      fromId: 'chunk-a',
      toId: 'chunk-b',
      type: 'references',
      weight: 0.7,
    };

    pipeline.addDependencies([link]);
    expect(pipeline.getDependencies('chunk-a')).toHaveLength(1);

    pipeline.removeDependencies([link]);
    expect(pipeline.getDependencies('chunk-a')).toHaveLength(0);

    pipeline.close();
  });

  it('getSymbolsForChunk resolves a chunk id to its code symbols', async () => {
    const { pipeline } = createTestPipeline();
    try {
      const chunk = await pipeline.ingest('file', 'function resolveMe() { return 1; }', 'code', 'src/resolve.ts', 'typescript');
      const symbols = pipeline.getSymbolsForChunk(chunk.id);
      expect(Array.isArray(symbols)).toBe(true);
      for (const s of symbols) {
        expect(typeof s.name).toBe('string');
      }
    } finally {
      pipeline.close();
    }
  });

  it('getSymbolsForChunk returns [] for an unknown chunk id', () => {
    const { pipeline } = createTestPipeline();
    try {
      expect(pipeline.getSymbolsForChunk('does-not-exist')).toEqual([]);
    } finally {
      pipeline.close();
    }
  });

  it('preserves explicit type override when ingesting a file path', async () => {
    const { pipeline } = createTestPipeline();

    const chunk = await pipeline.ingest(
      'file',
      'Plain text that should not be auto-classified as code',
      'reference',
      'docs/reference.txt',
      'markdown'
    );

    expect(chunk.type).toBe('reference');
    expect(chunk.path).toBe('docs/reference.txt');

    pipeline.close();
  });

  it('infers supported language for project TypeScript files and stores symbols', async () => {
    const dir = createProjectDir({
      'src/app.ts': 'export function runApp() { return true; }',
    });
    const { pipeline, storage } = createTestPipeline();

    const result = await pipeline.ingestProject(dir, { includeDocs: false });
    const chunk = pipeline.getAllChunks().find((stored) => stored.path === 'src/app.ts');

    expect(result.codeFiles).toBe(1);
    expect(chunk?.language).toBe('typescript');
    expect(storage.getCodeSymbols(chunk!.id).map((symbol) => symbol.name)).toContain('runApp');

    pipeline.close();
  });

  it('does not follow project symlinks into external source trees', async () => {
    const dir = createProjectDir({
      'src/app.ts': 'export function runApp() { return true; }',
    });
    dbCounter += 1;
    const external = join(tmpdir(), `spacefolding-orchestrator-private-${Date.now()}-${dbCounter}`);
    projectDirs.push(external);
    mkdirSync(external, { recursive: true });
    writeFileSync(join(external, 'private.ts'), 'export function PrivateProjectSymbol() { return true; }');
    symlinkSync(external, join(dir, 'src', 'linked-private'), 'dir');
    const { pipeline, storage } = createTestPipeline();

    const result = await pipeline.ingestProject(dir, { includeDocs: false });
    const chunks = pipeline.getAllChunks();

    expect(result.codeFiles).toBe(1);
    expect(chunks.map((chunk) => chunk.path)).toEqual(['src/app.ts']);
    expect(storage.getAllCodeSymbols().map((symbol) => symbol.name)).toEqual(['runApp']);
    expect(JSON.stringify(chunks)).not.toContain('PrivateProjectSymbol');

    pipeline.close();
  });

  it('normalizes file paths across ingest, structure, and re-ingest', async () => {
    const { pipeline, storage } = createTestPipeline();
    const rawPath = '.\\src\\feature\\.\\service.ts';
    const alternateRawPath = 'src/feature/../feature/service.ts';
    const normalizedPath = 'src/feature/service.ts';
    const content = 'export function runService() { return true; }';

    const chunk = await pipeline.ingest('file', content, 'code', rawPath, 'TypeScript');
    const result = await pipeline.reingestFile(alternateRawPath, content, 'code');
    const chunksForPath = pipeline.getAllChunks().filter((stored) => stored.path === normalizedPath);
    const symbolsForPath = storage.getAllCodeSymbols().filter((symbol) => symbol.path === normalizedPath);

    expect(chunk.path).toBe(normalizedPath);
    expect(chunk.language).toBe('typescript');
    expect(result).toMatchObject({
      path: normalizedPath,
      changed: false,
      chunks: [chunk.id],
      reusedChunks: 1,
      createdChunks: 0,
      deletedChunks: 0,
      totalChunks: 1,
    });
    expect(pipeline.getAllChunks().some((stored) => stored.path === rawPath)).toBe(false);
    expect(chunksForPath.map((stored) => stored.id)).toEqual([chunk.id]);
    expect(symbolsForPath.map((symbol) => symbol.name)).toEqual(['runService']);
    expect(symbolsForPath.map((symbol) => symbol.language)).toEqual(['typescript']);

    pipeline.close();
  });

  it('applies project context metadata to deduplicated split children', async () => {
    const readme = `# Demo\n\n${'Project documentation context for retrieval. '.repeat(80)}`;
    const dir = createProjectDir({ 'README.md': readme });
    const { pipeline, storage } = createTestPipeline({
      maxTokens: 60,
      overlapTokens: 0,
      strategy: 'markdown',
    });

    await pipeline.ingest('file', readme, 'reference', 'README.md');
    // Simulate pre-ownership rows rather than newly labelled inline snapshots.
    for (const chunk of pipeline.getAllChunks()) {
      delete chunk.metadata.fileSnapshot;
      storage.storeChunk(chunk);
    }
    const beforeChildren = pipeline.getAllChunks()
      .filter((chunk) => chunk.path === 'README.md' && chunk.parentId);
    expect(beforeChildren.length).toBeGreaterThan(0);
    expect(beforeChildren.every((chunk) => chunk.metadata.projectContext === undefined)).toBe(true);

    await pipeline.ingestProject(dir, {}, true);
    const afterChildren = pipeline.getAllChunks()
      .filter((chunk) => chunk.path === 'README.md' && chunk.parentId);

    expect(afterChildren).toHaveLength(beforeChildren.length);
    expect(afterChildren.every((chunk) => chunk.metadata.projectContext === true)).toBe(true);
    expect(afterChildren.every((chunk) => chunk.metadata.projectContextKind === 'documentation')).toBe(true);

    pipeline.close();
  });

  it('counts unreadable project files as skipped', async () => {
    const dir = createProjectDir({
      'src/unreadable.ts': 'export function hidden() { return true; }',
    });
    const unreadablePath = join(dir, 'src/unreadable.ts');
    const { pipeline } = createTestPipeline();

    chmodSync(unreadablePath, 0o000);
    try {
      const result = await pipeline.ingestProject(dir, { includeDocs: false });

      expect(result.files).toBe(1);
      expect(result.skipped).toBe(1);
      expect(result.chunks).toEqual([]);
      expect(result.codeFiles).toBe(0);
    } finally {
      chmodSync(unreadablePath, 0o600);
      pipeline.close();
    }
  });

  it('counts unreadable nested directories as skipped during directory ingest', async () => {
    const dir = createProjectDir({
      'src/readable.ts': 'export function readable() { return true; }',
    });
    const unreadableDir = join(dir, 'blocked');
    mkdirSync(unreadableDir, { recursive: true });
    writeFileSync(join(unreadableDir, 'hidden.ts'), 'export function hidden() { return true; }');
    const { pipeline } = createTestPipeline();

    chmodSync(unreadableDir, 0o000);
    try {
      const result = await pipeline.ingestDirectory(dir);

      expect(result.files).toBe(1);
      expect(result.skipped).toBe(1);
      expect(result.chunks).toHaveLength(1);
    } finally {
      chmodSync(unreadableDir, 0o700);
      pipeline.close();
    }
  });

  it('counts unreadable nested directories as skipped during project ingest', async () => {
    const dir = createProjectDir({
      'src/readable.ts': 'export function readableProject() { return true; }',
    });
    const unreadableDir = join(dir, 'blocked');
    mkdirSync(unreadableDir, { recursive: true });
    writeFileSync(join(unreadableDir, 'hidden.ts'), 'export function hiddenProject() { return true; }');
    const { pipeline } = createTestPipeline();

    chmodSync(unreadableDir, 0o000);
    try {
      const result = await pipeline.ingestProject(dir, { includeDocs: false });

      expect(result.files).toBe(1);
      expect(result.skipped).toBe(1);
      expect(result.chunks).toHaveLength(1);
      expect(result.codeFiles).toBe(1);
    } finally {
      chmodSync(unreadableDir, 0o700);
      pipeline.close();
    }
  });

  it('does not treat storage failures during project ingest as skipped files', async () => {
    const dir = createProjectDir({
      'src/app.ts': 'export function runApp() { return true; }',
    });
    const { pipeline, storage } = createTestPipeline();
    const storeError = new Error('database write failed');
    const storeSpy = vi.spyOn(storage, 'storeChunk').mockImplementation(() => {
      throw storeError;
    });

    try {
      await expect(pipeline.ingestProject(dir, { includeDocs: false })).rejects.toThrow(storeError);
    } finally {
      storeSpy.mockRestore();
      pipeline.close();
    }
  });

  it('keeps chunk, FTS, and structure when embedding provider extraction fails', async () => {
    const embeddingProvider: EmbeddingProvider = {
      embed: vi.fn().mockRejectedValue(new Error('embedding provider unavailable')),
      embedBatch: vi.fn().mockResolvedValue([]),
    };
    const { pipeline, storage } = createTestPipeline(undefined, embeddingProvider);

    const chunk = await pipeline.ingest(
      'file',
      "export function providerFallback() { return 'provider fallback marker'; }",
      'code',
      'src/provider-fallback.ts'
    );

    expect(storage.getChunk(chunk.id)).not.toBeNull();
    expect(storage.getEmbedding(chunk.id)).toBeNull();
    expect(storage.searchByText('provider fallback marker', 10).map((row) => row.chunkId))
      .toContain(chunk.id);
    expect(storage.getCodeSymbols(chunk.id).map((symbol) => symbol.name))
      .toEqual(['providerFallback']);

    pipeline.close();
  });

  it('propagates embedding storage failures instead of silently dropping vector indexing', async () => {
    const { pipeline, storage } = createTestPipeline();
    const path = 'src/embedding-write.ts';
    const writeError = new Error('embedding table write failed');
    const storeSpy = vi.spyOn(storage, 'storeEmbedding').mockImplementation(() => {
      throw writeError;
    });

    try {
      await expect(pipeline.ingest(
        'file',
        "export function embeddingWrite() { return 'embedding write marker'; }",
        'code',
        path
      )).rejects.toThrow(writeError);

      const stored = storage.queryChunks({ path })[0];
      expect(stored).toBeDefined();
      expect(storage.searchByText('embedding write marker', 10).map((row) => row.chunkId))
        .toContain(stored!.id);
    } finally {
      storeSpy.mockRestore();
      pipeline.close();
    }
  });

  it('propagates code structure storage failures while keeping chunk, FTS, and embeddings visible', async () => {
    const { pipeline, storage } = createTestPipeline();
    const path = 'src/structure-write.ts';
    const writeError = new Error('code structure table write failed');
    const storeSpy = vi.spyOn(storage, 'storeCodeStructure').mockImplementation(() => {
      throw writeError;
    });

    try {
      await expect(pipeline.ingest(
        'file',
        "export function structureWrite() { return 'structure write marker'; }",
        'code',
        path
      )).rejects.toThrow(writeError);

      const stored = storage.queryChunks({ path })[0];
      expect(stored).toBeDefined();
      expect(storage.getEmbedding(stored!.id)).not.toBeNull();
      expect(storage.searchByText('structure write marker', 10).map((row) => row.chunkId))
        .toContain(stored!.id);
      expect(storage.getCodeSymbols(stored!.id)).toEqual([]);
    } finally {
      storeSpy.mockRestore();
      pipeline.close();
    }
  });

  it('clears stale structure for unsupported files on deduplicated ingest', async () => {
    const { pipeline, storage } = createTestPipeline();
    const markdown = '# Notes\n\nNo structural code should remain here.';
    const chunk = await pipeline.ingest('file', markdown, 'reference', 'docs/notes.md');
    const staleSymbol: CodeSymbol = {
      id: 'stale-symbol',
      chunkId: chunk.id,
      path: 'docs/notes.md',
      language: 'markdown',
      name: 'stale',
      normalizedName: 'stale',
      kind: 'function',
      signature: 'stale()',
      startLine: 1,
      endLine: 1,
      isExported: false,
      metadata: {},
    };
    storage.storeCodeStructure(chunk.id, [staleSymbol], []);
    expect(storage.getCodeSymbols(chunk.id)).toHaveLength(1);

    const deduped = await pipeline.ingest('file', markdown, 'reference', 'docs/notes.md');

    expect(deduped.id).toBe(chunk.id);
    expect(deduped.language).toBe('markdown');
    expect(storage.getCodeSymbols(chunk.id)).toEqual([]);

    pipeline.close();
  });

  it('refreshes supported file structure on re-ingest without appending duplicates', async () => {
    const { pipeline, storage } = createTestPipeline();
    const path = 'src/service.ts';

    const first = await pipeline.ingest(
      'file',
      'export function buildService() { return true; }',
      'code',
      path
    );
    expect(storage.getCodeSymbols(first.id).map((symbol) => symbol.name)).toEqual(['buildService']);

    const result = await pipeline.reingestFile(
      path,
      'export class Service {}\nexport interface ServiceContract {}',
      'code'
    );
    const currentSymbols = storage.getAllCodeSymbols()
      .filter((symbol) => symbol.path === path)
      .map((symbol) => `${symbol.kind}:${symbol.name}`)
      .sort();

    expect(result.changed).toBe(true);
    expect(currentSymbols).toEqual(['class:Service', 'interface:ServiceContract']);
    expect(currentSymbols).not.toContain('function:buildService');

    pipeline.close();
  });

  it('reports unchanged file re-ingest without duplicating chunks or structure', async () => {
    const { pipeline, storage } = createTestPipeline();
    const path = 'src/unchanged.ts';
    const content = 'export function unchangedService() { return true; }';

    const first = await pipeline.ingest('file', content, 'code', path);
    const result = await pipeline.reingestFile(path, content, 'code');
    const chunksForPath = pipeline.getAllChunks().filter((chunk) => chunk.path === path);
    const symbolsForPath = storage.getAllCodeSymbols()
      .filter((symbol) => symbol.path === path)
      .map((symbol) => symbol.name);

    expect(result).toMatchObject({
      path,
      changed: false,
      chunks: [first.id],
      reusedChunks: 1,
      createdChunks: 0,
      deletedChunks: 0,
      totalChunks: 1,
    });
    expect(chunksForPath.map((chunk) => chunk.id)).toEqual([first.id]);
    expect(symbolsForPath).toEqual(['unchangedService']);

    pipeline.close();
  });

  it('removes stale split children from storage, embeddings, dependencies, FTS, and code structure', async () => {
    const { pipeline, storage } = createTestPipeline({
      maxTokens: 80,
      overlapTokens: 0,
      strategy: 'code',
    });
    const embeddingProvider = new DeterministicEmbeddingProvider();
    const path = 'src/reingest-target.ts';
    const stableAlpha = functionBlock('stableAlpha', 'alpha');
    const oldMutable = functionBlock('oldMutable', 'old');
    const newMutable = functionBlock('newMutable', 'new');
    const stableBeta = functionBlock('stableBeta', 'beta');

    await pipeline.ingest(
      'file',
      [stableAlpha, oldMutable, stableBeta].join('\n\n'),
      'code',
      path
    );
    const before = pipeline.getAllChunks().filter((chunk) => chunk.path === path);
    const reusableChild = before.find((chunk) => !chunk.metadata.split && chunk.text.includes('stableAlpha'));
    const staleChild = before.find((chunk) => !chunk.metadata.split && chunk.text.includes('oldMutable'));

    expect(reusableChild).toBeDefined();
    expect(staleChild).toBeDefined();
    expect(storage.getEmbedding(reusableChild!.id)).not.toBeNull();
    expect(storage.getEmbedding(staleChild!.id)).not.toBeNull();
    expect(storage.getCodeSymbols(staleChild!.id).map((symbol) => symbol.name)).toContain('oldMutable');
    expect(storage.getDependencies(staleChild!.id).some((link) => link.type === 'contains')).toBe(true);

    storage.initVectorIndex(384);
    const staleQuery = await embeddingProvider.embed(staleChild!.text);
    expect(storage.searchByVector(staleQuery, 20).map((result) => result.chunkId)).toContain(staleChild!.id);

    const result = await pipeline.reingestFile(
      path,
      [stableAlpha, newMutable, stableBeta].join('\n\n'),
      'code'
    );
    const after = pipeline.getAllChunks().filter((chunk) => chunk.path === path);
    const afterIds = new Set(after.map((chunk) => chunk.id));
    const parent = after.find((chunk) => chunk.metadata.split);
    const childIds = after
      .filter((chunk) => chunk.parentId === parent?.id)
      .map((chunk) => chunk.id)
      .sort();
    const containsIds = parent
      ? storage.getDependencies(parent.id)
        .filter((link) => link.type === 'contains' && link.fromId === parent.id)
        .map((link) => link.toId)
        .sort()
      : [];

    expect(result.changed).toBe(true);
    expect(result.reusedChunks).toBeGreaterThanOrEqual(2);
    expect(afterIds.has(reusableChild!.id)).toBe(true);
    expect(storage.getEmbedding(reusableChild!.id)).not.toBeNull();
    expect(storage.searchByVector(await embeddingProvider.embed(reusableChild!.text), 20).map((row) => row.chunkId))
      .toContain(reusableChild!.id);
    expect(storage.getChunk(staleChild!.id)).toBeNull();
    expect(storage.getEmbedding(staleChild!.id)).toBeNull();
    expect(storage.getDependencies(staleChild!.id)).toEqual([]);
    expect(storage.getCodeSymbols(staleChild!.id)).toEqual([]);
    expect(storage.getCodeReferences(staleChild!.id)).toEqual([]);
    expect(storage.searchByVector(staleQuery, 50).map((row) => row.chunkId)).not.toContain(staleChild!.id);
    expect(storage.searchByText('oldMutable', 20).map((row) => row.chunkId)).not.toContain(staleChild!.id);
    expect(containsIds).toEqual(childIds);
    expect(containsIds).not.toContain(staleChild!.id);

    pipeline.close();
  });

  it('removes stale split tree indexes when changed content no longer splits', async () => {
    const { pipeline, storage } = createTestPipeline({
      maxTokens: 80,
      overlapTokens: 0,
      strategy: 'code',
    });
    const embeddingProvider = new DeterministicEmbeddingProvider();
    const path = 'src/shrinking-reingest.ts';

    await pipeline.ingest(
      'file',
      [
        functionBlock('oldLargeAlpha', 'alpha'),
        functionBlock('oldLargeBeta', 'beta'),
      ].join('\n\n'),
      'code',
      path
    );
    const before = pipeline.getAllChunks().filter((chunk) => chunk.path === path);
    const staleParent = before.find((chunk) => chunk.metadata.split);
    const staleChild = before.find((chunk) => !chunk.metadata.split && chunk.text.includes('oldLargeAlpha'));

    expect(staleParent).toBeDefined();
    expect(staleChild).toBeDefined();
    expect(storage.getEmbedding(staleChild!.id)).not.toBeNull();
    expect(storage.getDependencies(staleParent!.id).map((link) => link.toId)).toContain(staleChild!.id);
    expect(storage.getCodeSymbols(staleChild!.id).map((symbol) => symbol.name)).toContain('oldLargeAlpha');

    storage.initVectorIndex(384);
    const staleQuery = await embeddingProvider.embed(staleChild!.text);
    expect(storage.searchByVector(staleQuery, 20).map((result) => result.chunkId)).toContain(staleChild!.id);

    const result = await pipeline.reingestFile(
      path,
      'export function smallReplacement() { return true; }',
      'code'
    );
    const after = pipeline.getAllChunks().filter((chunk) => chunk.path === path);

    expect(result).toMatchObject({
      path,
      changed: true,
      reusedChunks: 0,
      createdChunks: 1,
      deletedChunks: before.length,
      totalChunks: 1,
    });
    expect(after).toHaveLength(1);
    expect(after[0].metadata.split).toBeUndefined();
    expect(after[0].parentId).toBeUndefined();
    expect(storage.getCodeSymbols(after[0].id).map((symbol) => symbol.name)).toEqual(['smallReplacement']);
    expect(storage.getEmbedding(after[0].id)).not.toBeNull();

    for (const stale of before) {
      expect(storage.getChunk(stale.id)).toBeNull();
      expect(storage.getEmbedding(stale.id)).toBeNull();
      expect(storage.getDependencies(stale.id)).toEqual([]);
      expect(storage.getCodeSymbols(stale.id)).toEqual([]);
      expect(storage.getCodeReferences(stale.id)).toEqual([]);
    }
    expect(storage.searchByVector(staleQuery, 50).map((row) => row.chunkId)).not.toContain(staleChild!.id);
    expect(storage.searchByText('oldLargeAlpha', 20).map((row) => row.chunkId)).not.toContain(staleChild!.id);

    pipeline.close();
  });

  it('focused retrieval excludes split metadata parent chunks', async () => {
    const { pipeline } = createTestPipeline({
      maxTokens: 80,
      overlapTokens: 0,
      strategy: 'code',
    });
    const path = 'src/focused-parent.ts';

    await pipeline.ingest(
      'file',
      [
        compactFunctionBlock('findParentNeedle', 'needle'),
        compactFunctionBlock('otherFeature', 'other'),
        compactFunctionBlock('thirdFeature', 'third'),
      ].join('\n\n'),
      'code',
      path
    );

    const parent = pipeline.getAllChunks()
      .find((chunk) => chunk.path === path && chunk.metadata.split);
    const result = await pipeline.retrieve('findParentNeedle needle', 1_000, {
      strategy: 'text',
      mode: 'focused',
      topK: 10,
    });
    const returnedIds = result.chunks.map((chunk) => chunk.id);

    expect(parent).toBeDefined();
    expect(result.chunks.length).toBeGreaterThan(0);
    expect(returnedIds).not.toContain(parent!.id);
    expect(result.chunks.every((chunk) => !chunk.metadata.split)).toBe(true);

    pipeline.close();
  });

  it('focused retrieval reports dropped candidate reasons', async () => {
    const { pipeline } = createTestPipeline();

    for (let index = 0; index < 5; index++) {
      await pipeline.ingest(
        'shared-source',
        `shared needle ranking candidate ${index}`,
        'reference'
      );
    }

    const result = await pipeline.retrieve('shared needle ranking', 10_000, {
      strategy: 'text',
      mode: 'focused',
      topK: 10,
      returnLimit: 10,
    });

    expect(result.dropped.length).toBeGreaterThan(0);
    expect(result.selectionPolicy.droppedCandidates).toBe(result.dropped.length);
    expect(result.dropped.some((drop) => drop.reason.includes('per-path'))).toBe(true);

    pipeline.close();
  });

  it('uses dependency count for display without displacing a higher-ranked match', async () => {
    const { pipeline, storage } = createTestPipeline();
    try {
      const first = await pipeline.ingest('one', 'needle one', 'fact');
      const linked = await pipeline.ingest('two', 'needle two', 'fact');
      pipeline.addDependencies(['a', 'b', 'c'].map(toId => ({
        fromId: linked.id, toId, type: 'references', weight: 1,
      })));
      vi.spyOn(storage, 'searchByText').mockReturnValue([
        { chunkId: first.id, score: 2 }, { chunkId: linked.id, score: 1 },
      ]);
      vi.spyOn(storage, 'searchByLexical').mockReturnValue([]);
      const reads = vi.spyOn(storage, 'getDependencies');
      const tight = await pipeline.retrieve('needle', first.tokensEstimate, { strategy: 'text' });
      expect(tight.chunks.map(c => c.id)).toEqual([first.id]);
      expect(tight.tiers.get(first.id)).toBe('warm');
      expect(reads).not.toHaveBeenCalled(); // No full dependency lists for display hints.
      const ample = await pipeline.retrieve('needle', 100, { strategy: 'text' });
      expect(ample.chunks.map(c => c.id)).toEqual([first.id, linked.id]);
      expect(ample.tiers.get(linked.id)).toBe('hot');
    } finally {
      pipeline.close();
    }
  });

  it('does not replace an explicitly supplied compressor and counts its dense output against the budget', async () => {
    const summary = 'x'.repeat(401);
    const compress = vi.fn().mockResolvedValue({ summary, retainedFacts: [], retainedConstraints: [], sourceChunkIds: [] });
    const { pipeline } = createTestPipeline(undefined, undefined, { compress });
    try {
      await pipeline.ingest('file', functionBlock('needle', 'padding'), 'code', 'src/app.ts');
      const tight = await pipeline.retrieve('needle', 100, { strategy: 'text' });
      expect(tight.chunks).toEqual([]);
      expect(tight.omitted).toHaveLength(1);
      const exact = await pipeline.retrieve('needle', 101, { strategy: 'text' });
      expect(exact.chunks[0].text).toBe(summary);
      expect(exact.totalTokens).toBe(estimateTokens(summary));
      expect(exact.utilization).toBe(1);
      expect(compress).toHaveBeenCalledTimes(2);
    } finally {
      pipeline.close();
    }
  });

  it('returns source from a Rust file whose expressions contain no generic code keywords', async () => {
    const { pipeline } = createTestPipeline();
    try {
      const text = '// unrelated context\n'.repeat(50) + 'pub fn double_price(x: i32) -> i32 { x * 2 }';
      const original = await pipeline.ingest('file', text, undefined, 'src/pricing.rs');
      const result = await pipeline.retrieve('double_price', 40, { strategy: 'text' });
      expect(result.chunks).toHaveLength(1);
      expect(result.chunks[0].text).toContain('pub fn double_price');
      expect(result.chunks[0].metadata.compressedFrom).toBe(original.id);
    } finally {
      pipeline.close();
    }
  });

  it('keeps the full selection and uses only spare capacity for source', async () => {
    const { pipeline } = createTestPipeline();
    try {
      const large = await pipeline.ingest('file', functionBlock('needle', 'padding'), 'code', 'src/large.ts');
      const small = await pipeline.ingest('file', 'needle();', 'code', 'src/small.ts');
      const result = await pipeline.retrieve('needle', 110, { strategy: 'text' });
      expect(result.chunks.map(c => c.id)).toEqual([small.id, large.id + '__compressed']);
      expect(result.chunks[1].text).toContain('function needle()');
      expect(result.totalTokens).toBeLessThanOrEqual(110);
      expect(result.omitted).toEqual([]);
      expect(result.compressed).toHaveLength(1);
      expect(pipeline.getAllChunks()).toHaveLength(2);
      const spare = await pipeline.retrieve('needle', 45, { strategy: 'text' });
      expect(spare.chunks.map(c => c.id)).toEqual([small.id]);
      expect(spare.omitted.map(c => c.chunkId)).toEqual([large.id]);
    } finally {
      pipeline.close();
    }
  });

  it('keeps a named definition through its last line without replacing a complete chunk', async () => {
    const { pipeline, storage } = createTestPipeline();
    try {
      const body = functionBlock('normalizeSettings', 'option');
      const padding = '// separate helpers\n'.repeat(75);
      const source = padding + body + '\n' + padding;
      const target = await pipeline.ingest('file', source, 'code', 'src/settings.ts');
      const caller = await pipeline.ingest('file', 'normalizeSettings();', 'code', 'src/init.ts');
      const excerpt = `[…]\n${body}\n[…]`;
      const allowance = estimateTokens(excerpt);
      expect(codeExcerpt('normalizeSettings', source, allowance)).not.toContain(body);
      for (const query of ['normalizeSettings', '"normalizeSettings"', '`normalizeSettings`']) {
        const result = await pipeline.retrieve(query, caller.tokensEstimate + allowance, { strategy: 'structural' });
        expect(result.chunks.map(c => c.text)).toEqual([caller.text, excerpt]);
        expect(result.chunks[1].metadata.compressedFrom).toBe(target.id);
        expect(result.compressed).toEqual([{ chunkId: target.id, summary: excerpt, tokensEstimate: allowance }]);
        expect(result.totalTokens).toBe(caller.tokensEstimate + allowance);
        expect(result.omitted).toEqual([]);
      }
      expect(storage.getChunk(target.id)?.text).toBe(source);
    } finally {
      pipeline.close();
    }
  });

  it('recovers a missing generic range from the same snapshot without changing the stored index', async () => {
    const { pipeline, dbPath, storage } = createTestPipeline();
    const writer = new SQLiteRepository(dbPath);
    try {
      const name = 'normalize$Options';
      const body = functionBlock(name, 'item').replace('()', '<T>(source: T)');
      const padding = '// unrelated\n'.repeat(75);
      const source = padding + body + '\n' + padding;
      const chunk = await pipeline.ingest('file', source, 'code', 'src/options.ts');
      expect(storage.definitionRanges(name)).toEqual([]);
      const excerpt = '[…]\n' + body + '\n[…]';
      const budget = estimateTokens(excerpt);
      const options = { strategy: 'structural' as const, topK: 1 };
      const lookup = () => pipeline.retrieve(name, budget, options);
      const ordinary = codeExcerpt(name, source, budget);
      expect(ordinary).not.toContain(body);
      const ids = storage.mentionIds.bind(storage);
      vi.spyOn(storage, 'mentionIds').mockImplementationOnce((query, limit) => {
        writer.storeChunk({ ...chunk, id: 'second', path: 'src/other.ts' });
        return ids(query, limit);
      });
      const result = await lookup();
      expect(result.chunks.map(c => c.text)).toEqual([excerpt]);
      expect(result.compressed).toEqual([{ chunkId: chunk.id, summary: excerpt, tokensEstimate: budget }]);
      expect(result.totalTokens).toBe(budget);
      expect(storage.definitionRanges(name)).toEqual([]);
      expect((await lookup()).chunks[0].text).toBe(ordinary);
      writer.deleteChunk('second');
      expect((await lookup()).chunks[0].text).toBe(excerpt);
    } finally {
      writer.close();
      pipeline.close();
    }
  });

  it('recovers an unindexed multiline method only for an unambiguous direct name', async () => {
    const { pipeline, storage } = createTestPipeline();
    try {
      const body = functionBlock('checkEntry', 'item').replace('export function checkEntry()', '  checkEntry(\n    item: string,\n  )');
      const padding = '  // unrelated\n'.repeat(75);
      const source = 'class Store {\n' + padding + body + '\n' + padding + '}';
      await pipeline.ingest('file', source, 'code', 'src/store.ts');
      const limit = estimateTokens('[…]\n' + body + '\n[…]');
      const ids = vi.spyOn(storage, 'mentionIds');
      const retrieve = (query: string) => pipeline.retrieve(query, limit, { strategy: 'text' });
      expect((await retrieve('who calls checkEntry')).chunks[0].text).not.toContain(body);
      expect(ids).not.toHaveBeenCalled();
      expect((await retrieve('"checkEntry"')).chunks[0].text).toContain(body);
      expect(storage.getAllCodeSymbols().some(s => s.name === 'checkEntry')).toBe(false);
      await pipeline.ingest('file', source, 'code', 'src/other.ts');
      expect((await retrieve('checkEntry')).chunks.every(c => !c.text.includes(body))).toBe(true);
    } finally {
      pipeline.close();
    }
  });

  it('preserves the ordinary window for prose, ambiguous names and an oversized definition', async () => {
    const { pipeline } = createTestPipeline();
    try {
      const body = functionBlock('normalizeSettings', 'option');
      const source = '// unrelated\n'.repeat(150) + body + '\n' + '// unrelated\n'.repeat(150);
      await pipeline.ingest('file', source, 'code', 'src/a.ts');
      const budget = estimateTokens(body) + 10;
      const check = async (query: string, limit = budget) => {
        const result = await pipeline.retrieve(query, limit, { strategy: 'structural', topK: 1 });
        expect(result.chunks[0].text).toBe(codeExcerpt(query, source, limit));
        expect(result.totalTokens).toBeLessThanOrEqual(limit);
      };
      await check('where is normalizeSettings called');
      await check('normalizesettings');
      await check('normalizeSettings', estimateTokens(body) - 1);
      await pipeline.ingest('file', source, 'code', 'src/b.ts');
      await check('normalizeSettings');
    } finally {
      pipeline.close();
    }
  });

  it('makes room for a large definition while keeping the caller, the same IDs and the original source', async () => {
    const { pipeline, storage } = createTestPipeline();
    try {
      const body = functionBlock('normalizeSettings', 'one_really_long_configuration_option');
      const pad = '// other helpers\n'.repeat(140);
      const source = pad + body + '\n' + pad;
      const calls = 'const first = normalizeSettings();\nconst second = normalizeSettings();';
      const fn = await pipeline.ingest('file', source, 'code', 'src/settings.ts');
      const use = await pipeline.ingest('file', pad + calls + '\n' + pad, 'code', 'src/use.ts');
      // Keep ranking fixed so this test checks packing only.
      vi.spyOn(storage, 'searchByText').mockReturnValue([
        { chunkId: fn.id, score: 2 }, { chunkId: use.id, score: 1 },
      ]);
      vi.spyOn(storage, 'searchByLexical').mockReturnValue([]);
      const limit = 800;
      expect(estimateTokens(body)).toBeGreaterThan(limit / 2);
      const result = await pipeline.retrieve('normalizeSettings', limit, { strategy: 'text' });
      expect(result.chunks.map(c => c.metadata.compressedFrom)).toEqual([fn.id, use.id]);
      expect(result.chunks[0].text).toContain(body);
      expect(result.chunks[1].text).toContain(calls);
      expect(result.chunks[1].tokensEstimate).toBeGreaterThanOrEqual(64);
      expect(result.totalTokens).toBeLessThanOrEqual(limit);
      expect(result.totalTokens).toBe(result.chunks.reduce((sum, c) => sum + estimateTokens(c.text), 0));
      expect(result.utilization).toBe(result.totalTokens / limit);
      expect(result.compressed).toEqual(result.chunks.map(c => ({
        chunkId: c.metadata.compressedFrom, summary: c.text, tokensEstimate: estimateTokens(c.text),
      })));
      expect(storage.getChunk(fn.id)?.text).toBe(source);

      // Insufficient margin to keep the call site. Neither excerpt should change.
      const tight = await pipeline.retrieve('normalizeSettings', estimateTokens(body) + 20, { strategy: 'text' });
      expect(tight.chunks[0].text).toBe(codeExcerpt('normalizeSettings', source, 384));
      expect(tight.chunks[1].text).toBe(codeExcerpt('normalizeSettings', use.text,
        tight.budget - tight.chunks[0].tokensEstimate));
    } finally {
      pipeline.close();
    }
  });

  it('captures definition lines with the source before an asynchronous rerank', async () => {
    let replace: () => void;
    const rerank = async () => {
      await Promise.resolve();
      replace();
      return [{ index: 0, score: 1, reason: 'match' }];
    };
    const { pipeline, dbPath } = createTestPipeline(undefined, undefined, undefined, { rerank });
    const writer = new SQLiteRepository(dbPath);
    try {
      const body = functionBlock('normalizeSettings', 'option');
      const pad = '// more source\n'.repeat(100);
      const target = await pipeline.ingest('file', pad + body + '\n' + pad, 'code', 'src/settings.ts');
      replace = () => writer.deleteChunk(target.id);
      const result = await pipeline.retrieve('normalizeSettings', estimateTokens(body) + 10, { strategy: 'text' });
      expect(writer.getChunk(target.id)).toBeNull();
      expect(result.chunks[0].text).toContain(body);
    } finally {
      writer.close();
      pipeline.close();
    }
  });

  it('supports tiny first excerpts and never returns a second copy of a full chunk in later rounds', async () => {
    const { pipeline } = createTestPipeline();
    try {
      const chunk = await pipeline.ingest('file', functionBlock('needle', 'padding'), 'code', 'src/app.ts');
      const tiny = await pipeline.retrieve('needle', 30, { strategy: 'text' });
      expect(tiny.chunks[0].text).toContain('function needle()');
      expect(tiny.totalTokens).toBeLessThanOrEqual(30);
      const rounds = await pipeline.iterativeRetrieve('needle', 3, chunk.tokensEstimate + 90, { strategy: 'text' });
      expect(rounds.rounds).toHaveLength(1);
      expect(rounds.finalChunks.map(c => c.id)).toEqual([chunk.id]);
      expect(rounds.totalTokens).toBe(chunk.tokensEstimate);
    } finally {
      pipeline.close();
    }
  });

  it('wires explicit graph strategy through retrieval without requiring maxHops', async () => {
    const { pipeline } = createTestPipeline();

    for (let index = 0; index < 12; index++) {
      await pipeline.ingest(
        `graph-${index}`,
        `graph retrieval candidate ${index}`,
        'reference'
      );
    }

    const allChunks = pipeline.getAllChunks();
    const target = allChunks[0];
    const seed = allChunks[allChunks.length - 1];
    pipeline.addDependencies([{
      fromId: seed.id,
      toId: target.id,
      type: 'references',
      weight: 1,
    }]);

    const result = await pipeline.retrieve('dependency graph', 10_000, {
      strategy: 'graph',
      mode: 'focused',
      topK: 5,
    });
    const graphResult = result.retrieval.find((retrieval) => retrieval.chunkId === target.id);

    expect(result.plan.strategy).toBe('graph');
    expect(result.plan.maxHops).toBe(1);
    expect(graphResult?.sources).toContain('graph');
    expect(graphResult?.sourceScores?.graph).toBeGreaterThan(0);
    expect(result.chunks.map((chunk) => chunk.id)).toContain(target.id);

    pipeline.close();
  });

  it('keeps policy target budget separate from expanded effective budget', async () => {
    const { pipeline } = createTestPipeline({
      maxTokens: 30_000,
      overlapTokens: 0,
      strategy: 'recursive',
    });
    const largeNeedleChunk = (label: string) => `needle ${label}\n${'x '.repeat(14_000)}`;

    for (const label of ['alpha', 'beta', 'gamma']) {
      await pipeline.ingest(label, largeNeedleChunk(label), 'reference');
    }

    const result = await pipeline.retrieve('find exact needle', 50_000, {
      strategy: 'text',
      mode: 'focused',
      topK: 3,
      returnLimit: 3,
    });

    expect(result.selectionPolicy.mode).toBe('focused');
    expect(result.selectionPolicy.targetBudget).toBe(6_000);
    expect(result.selectionPolicy.effectiveBudget).toBeGreaterThan(result.selectionPolicy.targetBudget);
    expect(result.targetBudget).toBe(result.selectionPolicy.effectiveBudget);
    expect(result.totalTokens).toBeLessThanOrEqual(result.targetBudget);

    pipeline.close();
  });

  it('groups file stats by path or source with first-seen ties, without loading chunk bodies', () => {
    const { storage, pipeline } = createTestPipeline();
    try {
      const save = (id: string, timestamp: number, tokensEstimate: number, path?: string) => storage.storeChunk({
        id, timestamp, tokensEstimate, path, source: 'conversation', type: 'fact',
        text: 'context ' + id, metadata: {}, childrenIds: [],
      });
      const scan = vi.spyOn(storage, 'getAllChunks');
      save('first', 40, 5, 'z.ts');
      save('second', 10, 1);
      save('third', 90, 6, 'a.ts');
      save('fourth', 70, 1, 'z.ts');
      save('fifth', 60, 8, 'conversation');
      save('sixth', 20, 0, '');
      expect(pipeline.getStats()).toEqual({
        totalChunks: 6, totalTokensEstimate: 21, oldestTimestamp: 10, newestTimestamp: 90,
        files: [
          { path: 'conversation', chunkCount: 2, tokensEstimate: 9 },
          { path: 'z.ts', chunkCount: 2, tokensEstimate: 6 },
          { path: 'a.ts', chunkCount: 1, tokensEstimate: 6 },
          { path: '', chunkCount: 1, tokensEstimate: 0 },
        ],
      });
      expect(scan).not.toHaveBeenCalled();
    } finally { pipeline.close(); }
  });

  it('distinguishes an epoch timestamp from an empty index', () => {
    const { storage, pipeline } = createTestPipeline();
    try {
      storage.storeChunk({ id: 'epoch', source: 'conversation', type: 'fact', text: 'start',
        timestamp: 0, tokensEstimate: 2, metadata: {}, childrenIds: [] });
      expect(pipeline.getStats()).toMatchObject({ oldestTimestamp: 0, newestTimestamp: 0 });
      storage.deleteChunk('epoch');
      expect(pipeline.getStats()).toMatchObject({ oldestTimestamp: null, newestTimestamp: null });
    } finally { pipeline.close(); }
  });

  it('reads a large ID set once in row order without coercing missing IDs', () => {
    const { storage, pipeline } = createTestPipeline();
    try {
      const ids = ['last-by-name', 'quoted"\n\\id', 'λ', '01', '1', 'a'];
      for (const id of ids) storage.storeChunk({
        id, text: id, timestamp: 1234, type: 'fact', source: 'conversation',
        childrenIds: [], metadata: {}, tokensEstimate: 2,
      });
      const wanted = [...ids].reverse().filter(id => id !== '1');
      const large = [...wanted, ...Array.from({ length: 40_000 }, (_, i) => 'missing-' + i), ...wanted];
      expect(storage.getSelectedChunks(large)).toEqual(storage.getAllChunks().filter(c => wanted.includes(c.id)));
      expect(storage.getSelectedChunks([])).toEqual([]);
    } finally { pipeline.close(); }
  });

  it('hydrates only the vector shortlist and includes newly submitted chunks', async () => {
    const { storage, pipeline } = createTestPipeline();
    try {
      const chunks = Array.from({ length: 53 }, (_, i) => ({
        id: 'id-' + i, text: 'note ' + i, timestamp: 1234, type: 'fact' as const, source: 'conversation',
        childrenIds: [], metadata: {}, tokensEstimate: 2,
      }));
      for (const chunk of chunks.slice(0, -1)) storage.storeChunk(chunk);
      const scan = vi.spyOn(storage, 'getAllChunks');
      vi.spyOn(storage, 'searchByVector').mockReturnValue([
        { chunkId: chunks[11].id, score: 1 }, { chunkId: chunks[5].id, score: 0.9 },
      ]);
      const result = await pipeline.processContext({ text: 'note' }, [chunks[52]]);
      expect(Object.keys(result.scores)).toEqual(['id-5', 'id-11', 'id-52']);
      expect(scan).not.toHaveBeenCalled();
    } finally { pipeline.close(); }
  });

  it('processContext returns empty tiers when storage has no chunks', async () => {
    const { pipeline } = createTestPipeline();

    await expect(pipeline.processContext({ text: 'Nothing to score' })).resolves.toEqual({
      hot: [],
      warm: [],
      cold: [],
      scores: {},
      reasons: {},
    });

    pipeline.close();
  });
});
