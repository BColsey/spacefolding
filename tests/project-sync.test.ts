import { afterEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { FileWatcher } from '../src/core/watcher.js';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { countProjectFiles, PipelineOrchestrator } from '../src/pipeline/orchestrator.js';
import { SQLiteRepository } from '../src/storage/repository.js';
import { ContextScorer } from '../src/core/scorer.js';
import { ContextRouter, DEFAULT_ROUTING_CONFIG } from '../src/core/router.js';
import { ContextIngester } from '../src/core/ingester.js';
import { estimateTokens } from '../src/providers/token-estimator.js';
import { DeterministicEmbeddingProvider } from '../src/providers/deterministic-embedding.js';
import { DeterministicCompressionProvider } from '../src/providers/deterministic-compression.js';
import { SimpleDependencyAnalyzer } from '../src/providers/dependency-analyzer.js';
import { StructuralIndexer } from '../src/providers/structural-indexer.js';

const fixtures: Array<{ root: string; pipeline: PipelineOrchestrator }> = [];
function connect(root: string) {
  const storage = new SQLiteRepository(join(root, 'index.db'));
  const embedding = new DeterministicEmbeddingProvider();
  const ingester = new ContextIngester(estimateTokens);
  const pipeline = new PipelineOrchestrator(storage, new ContextScorer(DEFAULT_ROUTING_CONFIG, embedding),
    new ContextRouter(DEFAULT_ROUTING_CONFIG), new DeterministicCompressionProvider(), new SimpleDependencyAnalyzer(),
    ingester, embedding);
  return { pipeline, storage, embedding, ingester };
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'sf-project-sync-'));
  const { pipeline, storage, embedding, ingester } = connect(root);
  const project = join(root, 'project');
  mkdirSync(project);
  fixtures.push({root, pipeline});
  return {root, project, pipeline, storage, embedding, ingester};
}
afterEach(() => { for (const {root,pipeline} of fixtures.splice(0)) { pipeline.close(); rmSync(root,{recursive:true,force:true}); } });

describe('file publication across writers', () => {
  it('keeps structure IDs and the reader snapshot stable across unchanged project scans', async () => {
    const { project, root, pipeline, storage } = fixture();
    const reader = connect(root);
    vi.stubEnv('SPACEFOLDING_DISABLE_AST_SUBPROCESS', '1');
    try {
      const code = Array.from({ length: 270 }, (_, i) => 'export function compute' + i + '() { return load' + i + '(); }').join('\n');
      writeFileSync(join(project, 'service.ts'), code);
      writeFileSync(join(project, 'single.ts'), 'export function greet() { return hello(); }');
      await pipeline.ingestProject(project);
      const symbols = storage.getAllCodeSymbols();
      const references = storage.getAllCodeReferences();
      expect(symbols.length).toBeGreaterThan(1);
      expect(references.length).toBeGreaterThan(1);
      expect(storage.getChunkCount()).toBeGreaterThan(2);
      const version = reader.storage.pragma('data_version');
      await pipeline.ingestProject(project);
      expect(reader.storage.pragma('data_version')).toBe(version);
      expect(storage.getAllCodeSymbols()).toEqual(symbols);
      expect(storage.getAllCodeReferences()).toEqual(references);
      await pipeline.ingestProject(project, { includeDocs: false });
      expect(reader.storage.getProjectOptions(project)?.includeDocs).toBe(false);
      expect(reader.storage.pragma('data_version')).not.toBe(version);
    } finally { reader.pipeline.close(); vi.unstubAllEnvs(); }
  });

  it('repairs stale fields and missing rows on identical source while respecting explicit IDs', async () => {
    const { pipeline, storage } = fixture();
    const source = 'export function current() { return other(); }';
    const refresh = () => pipeline.reingestFile('current.ts', source);
    const { chunks: [id] } = await refresh();
    const symbols = storage.getCodeSymbols(id);
    const references = storage.getCodeReferences(id);
    expect(symbols.length).toBeGreaterThan(0);
    expect(references.length).toBeGreaterThan(0);
    storage.storeCodeStructure(id, symbols.map(s => ({ ...s, id: 'explicit-' + s.id })), references);
    await refresh();
    expect(storage.getCodeSymbols(id)[0].id).toBe('explicit-' + symbols[0].id);
    storage.storeCodeStructure(id, symbols.map(s => ({ ...s, signature: 'stale signature' })), references);
    await refresh();
    expect(storage.getCodeSymbols(id)[0].signature).toBe(symbols[0].signature);
    storage.storeCodeStructure(id, symbols, references.map(r => ({ ...r, metadata: { backend: 'obsolete' } })));
    await refresh();
    expect(storage.getCodeReferences(id)[0].metadata).toEqual(references[0].metadata);
    storage.storeCodeStructure(id, symbols, []);
    await refresh();
    expect(storage.getCodeReferences(id).map(r => r.target)).toEqual(references.map(r => r.target));
    storage.deleteCodeStructure(id);
    await refresh();
    expect(storage.getCodeSymbols(id).map(s => s.name)).toEqual(symbols.map(s => s.name));
  });

  it('keeps the previous instruction file when a later section fails to parse', async () => {
    const { project, pipeline, storage, ingester } = fixture();
    const sync = (text: string) => pipeline.reingestFile('AGENTS.md', text, undefined, undefined, project);
    await sync('# Security\nNever expose secrets.\n# Build\nRun the original tests.');
    const before = storage.getAllChunks();
    const parse = ingester.ingestFileAsync.bind(ingester);
    vi.spyOn(ingester, 'ingestFileAsync').mockImplementationOnce(parse)
      .mockRejectedValueOnce(new Error('section failed'));
    await expect(sync('# Setup\nInstall tools.\n# Build\nRun changed tests.')).rejects.toThrow('section failed');
    expect(storage.getAllChunks()).toEqual(before);
    expect(storage.searchByText('install')).toEqual([]);
  });

  it('deduplicates repeated headings and restores missing children without losing surviving section IDs', async () => {
    const { project, pipeline, storage } = fixture();
    const section = '# Security\n' + 'Never expose a password in a log.\n'.repeat(1100);
    const other = '# Build\nRun the tests.';
    const sync = (rest: string) => pipeline.reingestFile('AGENTS.md',
      [section, section, rest].join('\n'), undefined, undefined, project);
    await sync(other);
    const records = storage.getAllChunks();
    expect(records.filter(c => !c.parentId)).toHaveLength(2);
    const parent = records.find(c => c.metadata.split)!;
    const [lost, saved] = storage.splitChildren(parent);
    storage.deleteChunk(lost.id);
    const repaired = await sync(other);
    expect(repaired.createdChunks).toBe(1);
    expect(repaired.chunks).toContain(parent.id);
    expect(repaired.chunks).toContain(saved.id);
    const children = storage.splitChildren(parent);
    expect(children).toHaveLength(Number(parent.metadata.childCount));
    expect(children.every(c => c.metadata.instructionCategory === 'security')).toBe(true);
    expect(storage.getDependencies(parent.id)).toHaveLength(children.length);
    expect((await sync(other)).changed).toBe(false);
  });

  it.each(['short note', 'a full paragraph.\n'.repeat(2400)])('leaves an unchanged text file read-only (%#)', async text => {
    const { root, pipeline } = fixture();
    const before = await pipeline.reingestFile('notes.txt', text);
    const reader = new Database(join(root, 'index.db'), { readonly: true });
    const version = () => reader.pragma('data_version', { simple: true });
    try {
      const start = version();
      const same = await pipeline.reingestFile('notes.txt', text);
      expect(same.changed).toBe(false);
      expect(new Set(same.chunks)).toEqual(new Set(before.chunks));
      expect(version()).toBe(start);
      await pipeline.reingestFile('notes.txt', text + 'edit');
      expect(version()).not.toBe(start);
    } finally { reader.close(); }
  });

  it('rejects a slow split after another connection has published a newer file', async () => {
    const { root, pipeline, ingester, storage } = fixture();
    const other = connect(root);
    try {
      await pipeline.reingestFile('notes.txt', 'original');
      const parse = ingester.ingestFileAsync.bind(ingester);
      vi.spyOn(ingester, 'ingestFileAsync').mockImplementationOnce(async (...args) => {
        const parsed = await parse(...args);
        await other.pipeline.reingestFile('notes.txt', 'newer revision');
        return parsed;
      });
      await expect(pipeline.reingestFile('notes.txt', 'older revision')).rejects.toThrow(/changed during/i);
      expect(storage.queryChunks({ path: 'notes.txt' }).map(c => c.text)).toEqual(['newer revision']);
    } finally { other.pipeline.close(); }
  });

  it('rolls back a failed file replacement, including the previous vector and full-text rows', async () => {
    const { pipeline, storage } = fixture();
    const before = await pipeline.reingestFile('notes.txt', 'originalSentinel');
    const id = before.chunks[0];
    const vector = storage.getEmbedding(id);
    vi.spyOn(storage, 'storeDependency').mockImplementationOnce(() => { throw new Error('failed link'); });
    await expect(pipeline.reingestFile('notes.txt', 'longReplacement\n'.repeat(2500))).rejects.toThrow('failed link');
    expect(storage.getAllChunks().map(c => c.id)).toEqual([id]);
    expect(storage.getEmbedding(id)).toEqual(vector);
    expect(storage.searchByText('originalSentinel')).toHaveLength(1);
    expect(storage.searchByText('longReplacement')).toHaveLength(0);
  });

  it.each(['ingest', 'batch'])('prevents stale %s embeddings from replacing a newer vector', async mode => {
    const { root, pipeline, embedding, storage } = fixture();
    const other = connect(root);
    try {
      vi.spyOn(embedding, 'embed').mockImplementationOnce(async () => {
        const original = other.storage.getAllChunks()[0];
        other.storage.storeChunk({ ...original, text: 'replacement', metadata: {} });
        other.storage.storeEmbedding(original.id, [0, 1], 'new');
        return [1, 0];
      });
      const operation = mode === 'ingest' ? pipeline.ingest('conversation', 'original') :
        pipeline.processContext({ text: 'question' }, [{
          id: 'test', text: 'original', type: 'fact', source: 'test', tokensEstimate: 2, timestamp: 1, childrenIds: [], metadata: {},
        }]);
      await expect(operation).rejects.toThrow(/changed during/i);
      const saved = storage.getAllChunks()[0];
      expect(saved.text).toBe('replacement');
      expect(storage.getEmbedding(saved.id)).toEqual({ embedding: [0, 1], model: 'new' });
    } finally { other.pipeline.close(); }
  });

  it.each([true, false])('discards stale parser results even after parser failure (success=%s)', async succeeds => {
    const { root, pipeline, storage } = fixture();
    const other = connect(root);
    const extract = StructuralIndexer.prototype.extract;
    const spy = vi.spyOn(StructuralIndexer.prototype, 'extract').mockImplementationOnce(async function (
      this: StructuralIndexer, ...args
    ) {
      const original = other.storage.getAllChunks()[0];
      other.storage.storeChunk({ ...original, text: 'export function newer() {}', metadata: {} });
      other.storage.storeCodeStructure(original.id, [{
        name: 'newer', normalizedName: 'newer', kind: 'function', startLine: 1, endLine: 1,
        path: original.path, language: original.language, isExported: true, metadata: {},
      }], []);
      if (!succeeds) throw new Error('parser failed');
      return extract.apply(this, args);
    });
    try {
      await expect(pipeline.ingest('file', 'export function stale() {}', 'code', 'x.ts')).rejects.toThrow(/changed during/i);
      expect(storage.getAllCodeSymbols().map(s => s.name)).toEqual(['newer']);
    } finally { spy.mockRestore(); other.pipeline.close(); }
  });
});

describe('split snapshot identity', () => {
  const path = 'notes.txt';
  const text = Array.from({ length: 800 }, (_, i) => 'Section ' + i + ' contains a distinct project note.').join('\n');

  it.each([
    { kind: 'conversation', content: 'Some notes.', filename: undefined },
    { kind: 'small file', content: 'A small file.', filename: path },
    { kind: 'split file', content: text, filename: path },
  ])('publishes a concurrent $kind once across two connections', async ({ content, filename }) => {
    const a = fixture();
    const b = connect(a.root);
    try {
      const calls = [a, b].map(conn => vi.spyOn(conn.embedding, 'embed'));
      const items = await Promise.all([a, b, b, a].map(conn => conn.pipeline.ingest(
        filename ? 'file' : 'conversation', content, 'reference', filename,
      )));
      const first = items[0];
      for (const item of items) {
        expect(item.id).toBe(first.id);
        expect(item.childrenIds).toEqual(first.childrenIds);
      }
      expect(items[1]).not.toBe(first);
      expect(items[1].metadata).not.toBe(first.metadata);
      const size = first.childrenIds.length;
      if (content === text) expect(size).toBeGreaterThan(1);
      expect(a.storage.getChunkCount()).toBe(size + 1);
      expect(calls.reduce((n, spy) => n + spy.mock.calls.length, 0)).toBe(size || 1);
      expect(b.storage.getDependencies(first.id)).toHaveLength(size);
    } finally { b.pipeline.close(); }
  });

  it('keeps concurrent submissions separate across project, path and content', async () => {
    const { pipeline, project, storage } = fixture();
    const items = await Promise.all([
      pipeline.ingest('file', 'A', 'reference', path),
      pipeline.ingest('file', 'A', 'reference', path, undefined, project),
      pipeline.ingest('file', 'B', 'reference', path),
      pipeline.ingest('file', 'A', 'reference', 'other.txt'),
      pipeline.ingest('conversation', 'A', 'reference'),
    ]);
    expect(new Set(items.map(item => item.id)).size).toBe(items.length);
    expect(storage.getChunkCount()).toBe(items.length);
  });

  it('stores a whole file separately when its bytes equal a child of an older snapshot', async () => {
    const { pipeline, storage } = fixture();
    const parent = await pipeline.ingest('file', text, 'reference', path);
    expect(parent.childrenIds.length).toBeGreaterThan(1);
    const child = storage.getChunk(parent.childrenIds[0])!;
    const whole = await pipeline.ingest('file', child.text, 'reference', path);
    expect(whole.parentId).toBeUndefined();
    expect(whole.id).not.toBe(child.id);
    expect((await pipeline.ingest('file', child.text, 'reference', path)).id).toBe(whole.id);
    expect(storage.getChunk(child.id)?.parentId).toBe(parent.id);
  });

  it('refreshes language only on the matching tree when multiple versions share a path', async () => {
    const { pipeline, storage } = fixture();
    const first = await pipeline.ingest('file', text, 'reference', path, 'text');
    const other = await pipeline.ingest('file', 'preserve this version', 'reference', path, 'text');
    const again = await pipeline.ingest('file', text, 'reference', path, 'markdown');
    expect(again.id).toBe(first.id);
    expect(again.childrenIds).toEqual(first.childrenIds);
    expect(storage.getChunk(first.childrenIds[0])?.language).toBe('markdown');
    expect(storage.getChunk(other.id)?.language).toBe('text');
  });

  it('restores a missing child without refreshing or removing another snapshot', async () => {
    const { pipeline, storage } = fixture();
    const first = await pipeline.ingest('file', text, 'reference', path);
    const other = await pipeline.ingest('file', 'preserve this version', 'reference', path);
    storage.storeDependency({ fromId: first.childrenIds[1], toId: other.id, type: 'references', weight: 0.4 });
    storage.deleteChunk(first.childrenIds[0]);
    const repaired = await pipeline.ingest('file', text, 'reference', path);
    expect(repaired.id).toBe(first.id);
    expect(repaired.childrenIds).toHaveLength(first.childrenIds.length);
    expect(repaired.childrenIds.slice(1)).toEqual(first.childrenIds.slice(1));
    expect(storage.getDependencies(other.id)).toHaveLength(1);
    expect(storage.getChunk(other.id)?.text).toBe('preserve this version');
    const rows = storage.queryChunks({ path });
    expect(rows).toHaveLength(first.childrenIds.length + 2);
    expect(rows.filter(c => c.parentId).every(c => c.parentId === repaired.id)).toBe(true);
    expect((await pipeline.ingest('file', text, 'reference', path)).id).toBe(repaired.id);
  });

  it('returns the original child IDs for a repeated split conversation', async () => {
    const { pipeline } = fixture();
    const first = await pipeline.ingest('conversation', text);
    const again = await pipeline.ingest('conversation', text);
    expect(first.childrenIds.length).toBeGreaterThan(1);
    expect(again.childrenIds).toEqual(first.childrenIds);
  });

  it('rolls back a split snapshot when linking a child fails', async () => {
    const { pipeline, storage } = fixture();
    vi.spyOn(storage, 'storeDependency').mockImplementationOnce(() => { throw new Error('write failed'); });
    await expect(pipeline.ingest('file', text, 'reference', path)).rejects.toThrow('write failed');
    expect(storage.getChunkCount()).toBe(0);
    const retry = await pipeline.ingest('file', text, 'reference', path);
    expect(retry.childrenIds.length).toBeGreaterThan(1);
    expect(storage.getDependencies(retry.id)).toHaveLength(retry.childrenIds.length);
  });

  it('does not overwrite a competing repair with a stale snapshot', async () => {
    const { pipeline, storage, root } = fixture();
    const first = await pipeline.ingest('file', text, 'reference', path);
    storage.deleteChunk(first.childrenIds[0]);
    const parent = storage.getChunk(first.id)!;
    const children = storage.splitChildren(parent);
    const writer = new SQLiteRepository(join(root, 'index.db'));
    try {
      writer.storeChunk({ ...children[0], text: 'concurrent update' });
    } finally {
      writer.close();
    }
    expect(() => storage.storeSnapshotTree(parent, [], { parent, children })).toThrow('changed during repair');
    expect(storage.getChunk(children[0].id)?.text).toBe('concurrent update');
  });

  it('does not transfer instruction metadata over a user-supplied graph edge', async () => {
    const { project, pipeline, storage } = fixture();
    writeFileSync(join(project, 'AGENTS.md'), '# Build\nRun the tests.');
    await pipeline.ingestProject(project);
    const [instructions] = storage.queryChunks({ path: 'AGENTS.md' });
    const note = await pipeline.ingest('conversation', 'independent memory');
    storage.storeDependency({ fromId: instructions.id, toId: note.id, type: 'contains', weight: 1 });
    await pipeline.ingestProject(project);
    expect(storage.getChunk(note.id)).toEqual(note);
    expect(storage.getDependencies(note.id)).toHaveLength(1);
  });
});

describe('eviction guard', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('never returns an already-evicted item when older chunks are linked', async () => {
    const { project, pipeline, storage } = fixture();
    vi.stubEnv('MAX_CHUNKS', '2');
    const first = await pipeline.ingest('conversation', 'first memory');
    const second = await pipeline.ingest('conversation', 'second memory');
    storage.storeDependency({ fromId: first.id, toId: second.id, type: 'references', weight: 1 });
    const next = await pipeline.ingest('conversation', 'must survive');
    expect(storage.getChunk(next.id)?.text).toBe('must survive');
    writeFileSync(join(project, 'notes.txt'), 'more recent');
    const { chunks } = await pipeline.ingestDirectory(project);
    expect(storage.getChunk(next.id)).toBeNull();
    expect(storage.getChunk(chunks[0])?.text).toBe('more recent');
    expect(storage.getDependencies(first.id)).toHaveLength(1);
    expect(storage.getChunkCount()).toBe(3);
  });

  it.each(['', '   ', 'no', '0', '-3', '1GB', '1.5', '1e2', '0x10', '9007199254740992'])(
    'rejects MAX_CHUNKS=%j before inserting, updating or pruning any rows', async value => {
      const { project, pipeline, storage } = fixture();
      await pipeline.ingest('conversation', 'unrelated memory');
      writeFileSync(join(project, 'old.ts'), 'existing file');
      await pipeline.ingestProject(project);
      unlinkSync(join(project, 'old.ts'));
      const before = storage.getAllChunks();
      vi.stubEnv('MAX_CHUNKS', value);
      await expect(pipeline.ingest('file', 'new entry', 'reference', 'other.md')).rejects.toThrow('MAX_CHUNKS');
      await expect(pipeline.reingestFile('old.ts', 'changed', undefined, undefined, project)).rejects.toThrow('MAX_CHUNKS');
      await expect(pipeline.ingestProject(project)).rejects.toThrow('MAX_CHUNKS');
      await expect(pipeline.ingestDirectory(project)).rejects.toThrow('MAX_CHUNKS');
      expect(storage.getAllChunks()).toEqual(before);
    },
  );
});

describe('project synchronization', () => {
  it('replaces modified files and removes deleted files without deleting memories', async () => {
    const {project,pipeline,storage} = fixture();
    const file = join(project,'app.ts');
    await pipeline.ingest('conversation','Keep this decision.','fact');
    writeFileSync(file,'export const staleSentinel = true;');
    await pipeline.ingestProject(project);
    writeFileSync(file,'export const currentSentinel = true;');
    await pipeline.ingestProject(project);
    expect(storage.queryChunks({path:'app.ts'}).map(c=>c.text)).toEqual(['export const currentSentinel = true;']);
    expect(storage.searchByText('staleSentinel',10)).toEqual([]);
    unlinkSync(file);
    await pipeline.ingestProject(project);
    expect(storage.queryChunks({path:'app.ts'})).toEqual([]);
    expect(pipeline.getAllChunks().map(c=>c.text)).toEqual(['Keep this decision.']);
  });

  it('isolates identical paths and content in different project roots', async () => {
    const {root,project,pipeline,storage} = fixture();
    const other=join(root,'other'); mkdirSync(other);
    writeFileSync(join(project,'app.ts'),'export const commonValue = true;');
    writeFileSync(join(other,'app.ts'),'export const commonValue = true;');
    await pipeline.ingestProject(project); await pipeline.ingestProject(other);
    expect(storage.queryChunks({path:'app.ts'})).toHaveLength(2);
    unlinkSync(join(project,'app.ts')); await pipeline.ingestProject(project);
    expect(storage.queryChunks({path:'app.ts'})).toMatchObject([{metadata:{projectRoot:other}}]);
  });

  it('repairs mixed-version trees when one stored version already matches', async () => {
    const {pipeline,storage} = fixture();
    await pipeline.ingest('file','old version','code','app.ts');
    await pipeline.ingest('file','current version','code','app.ts');
    const result=await pipeline.reingestFile('app.ts','current version','code');
    expect(result.deletedChunks).toBe(1);
    expect(storage.queryChunks({path:'app.ts'}).map(c=>c.text)).toEqual(['current version']);
  });

  it('keeps instruction sections current and preserves their constraint classification', async () => {
    const {project,pipeline,storage}=fixture();
    writeFileSync(join(project,'AGENTS.md'),'# Security\nNever commit secrets.\n\n# Build\nRun the old command.');
    await pipeline.ingestProject(project);
    writeFileSync(join(project,'AGENTS.md'),'# Security\nNever commit secrets.\n\n# Build\nRun the new command.');
    await pipeline.ingestProject(project);
    const chunks=storage.queryChunks({path:'AGENTS.md'});
    expect(chunks).toHaveLength(2);
    expect(chunks.some(c=>c.type==='constraint' && c.text.includes('Never commit secrets'))).toBe(true);
    expect(chunks.some(c=>c.text.includes('old command'))).toBe(false);
  });

  it.each(['ingestDirectory', 'ingestProject'] as const)(
    '%s skips a file if its parent becomes a link after enumeration',
    async method => {
      const {root, project, pipeline} = fixture();
      const source = join(project, 'src');
      const other = join(root, 'other');
      mkdirSync(source);
      mkdirSync(other);
      for (const name of ['one.ts', 'two.ts']) {
        writeFileSync(join(source, name), 'export const original = 1;');
        writeFileSync(join(other, name), 'export const other = 2;');
      }
      // The first file has been read. Ingestion yields before reading the second.
      const scan = pipeline[method](project);
      renameSync(source, join(root, 'moved'));
      symlinkSync(other, source, 'junction');
      expect(await scan).toMatchObject({files: 2, skipped: 1});
      expect(pipeline.getAllChunks().map(c => c.text)).toEqual(['export const original = 1;']);
    },
  );

  it.skipIf(process.platform === 'win32')('never waits for a writer when a named pipe looks like source or ignore rules', () => {
    const {project} = fixture();
    execFileSync('mkfifo', [join(project, '.gitignore'), join(project, 'stream.ts')]);
    writeFileSync(join(project, 'real.ts'), 'export const value = 1;');
    // Bound this check outside the scanner so a blocking synchronous open cannot wedge the suite.
    execFileSync(process.execPath, [
      '--import', 'tsx', 'tests/fixtures/scan-pipes.mjs', project,
    ], {timeout: 10_000, killSignal: 'SIGKILL'});
  }, 12_000);

  it('applies test exclusions only inside the selected root', async () => {
    const {root, pipeline} = fixture();
    const project = join(root, 'tests', 'example');
    mkdirSync(join(project, 'fixtures'), {recursive:true});
    for (const path of ['main.ts', 'main.spec.ts', 'fixtures/example.ts']) {
      writeFileSync(join(project, path), 'export const example = 1;');
    }
    expect(countProjectFiles(project)).toBe(1);
    expect(countProjectFiles(project, {includeTests:true})).toBe(3);
    await pipeline.ingestProject(project);
    expect(pipeline.getAllChunks().map(c => c.path)).toEqual(['main.ts']);
  });

  it('keeps watching and indexing project files shadowed by a link in the launch directory', async () => {
    const {root, project, pipeline, storage} = fixture();
    const launch = join(root, 'launch');
    mkdirSync(launch);
    mkdirSync(join(project, 'src'));
    symlinkSync(project, join(launch, 'src'), 'junction');
    const file = join(project, 'src/service.ts');
    writeFileSync(file, 'export const value = 1;');
    await pipeline.ingestProject(project);
    const before = storage.getAllChunks();
    expect(before).toHaveLength(1);

    // Run the watcher in a separate process so the test runner never changes directory.
    execFileSync(process.execPath, [
      '--import', 'tsx', 'tests/fixtures/launch-watcher.mjs', launch, project, join(root, 'index.db'), before[0].id,
    ], {timeout: 12_000, env: {...process.env, EMBEDDING_PROVIDER: 'deterministic', COMPRESSION_PROVIDER: 'deterministic',
      RERANKER_PROVIDER: '', SPACEFOLDING_DISABLE_AST_SUBPROCESS: '1'}});
    expect(storage.getAllChunks().map(c => c.text)).toEqual(['export const value = 2;']);
  }, 15_000);

  it.skipIf(process.platform === 'win32')('keeps a literal backslash from aliasing a nested file in either scan', async () => {
    const { project, pipeline, storage } = fixture();
    mkdirSync(join(project, 'src'));
    const nested = join(project, 'src', 'value.ts');
    writeFileSync(nested, 'export const current = true;');
    writeFileSync(join(project, 'src\\value.ts'), 'export const unrelated = true;');
    const sub = join(project, 'src\\lib');
    mkdirSync(sub);
    writeFileSync(join(sub, 'other.ts'), 'export const unrelated = true;');
    expect(countProjectFiles(project)).toBe(1);
    const { chunks } = await pipeline.ingestProject(project);
    expect(chunks).toHaveLength(1);
    expect((await pipeline.ingestDirectory(project)).chunks).toEqual(chunks);
    expect((await pipeline.ingestDirectory(sub, undefined, project)).chunks).toEqual([]);
    expect(storage.getAllChunks()).toMatchObject([{ id: chunks[0], path: 'src/value.ts', text: 'export const current = true;' }]);
    unlinkSync(nested);
    await pipeline.ingestProject(project);
    expect(storage.getChunkCount()).toBe(0);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps existing entries but does not read new source under unreadable ignore rules',
    async () => {
      const { project, pipeline, storage } = fixture();
      const child = join(project, 'child');
      mkdirSync(child);
      const rules = join(child, '.gitignore');
      writeFileSync(rules, 'private.ts\n');
      writeFileSync(join(child, 'old.ts'), 'export const old = true;');
      await pipeline.ingestProject(project);
      unlinkSync(join(child, 'old.ts'));
      writeFileSync(join(child, 'private.ts'), 'export const excluded = true;');
      writeFileSync(join(child, 'new.ts'), 'export const child = true;');
      writeFileSync(join(project, 'other.ts'), 'export const other = true;');
      const paths = () => storage.getAllChunks().map(c => c.path).sort();
      chmodSync(rules, 0);
      try {
        expect(countProjectFiles(project)).toBe(1);
        expect(await pipeline.ingestProject(project)).toMatchObject({ files: 1, skipped: 1 });
        expect(paths()).toEqual(['child/old.ts', 'other.ts']);
      } finally { chmodSync(rules, 0o600); }
      expect(await pipeline.ingestProject(project)).toMatchObject({ files: 2, skipped: 0 });
      expect(paths()).toEqual(['child/new.ts', 'other.ts']);
    },
  );

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'withholds cleanup when the ignore file becomes unreadable after enumeration',
    async () => {
      const { project, pipeline, storage } = fixture();
      const rules = join(project, '.gitignore');
      const old = join(project, 'old.ts');
      writeFileSync(rules, '*.private.ts\n');
      writeFileSync(old, 'export const old = true;');
      await pipeline.ingestProject(project);
      unlinkSync(old);
      writeFileSync(join(project, 'current.ts'), 'export const current = true;');
      const reingest = pipeline.reingestFile.bind(pipeline);
      vi.spyOn(pipeline, 'reingestFile').mockImplementationOnce((...args) => {
        chmodSync(rules, 0);
        return reingest(...args);
      });
      try {
        expect(await pipeline.ingestProject(project)).toMatchObject({ files: 1, skipped: 1 });
        expect(storage.getAllChunks().map(c => c.path).sort()).toEqual(['current.ts', 'old.ts']);
      } finally { chmodSync(rules, 0o600); }
      await pipeline.ingestProject(project);
      expect(storage.getAllChunks().map(c => c.path)).toEqual(['current.ts']);
    },
  );

  it('removes the old children when a source file replaces a directory', async () => {
    const { project, pipeline, storage } = fixture();
    const path = join(project, 'feature.ts');
    mkdirSync(path);
    writeFileSync(join(path, 'old.ts'), 'export const old = true;');
    await pipeline.ingestProject(project);
    expect(storage.getAllChunks().map(c => c.path)).toEqual(['feature.ts/old.ts']);
    rmSync(path, { recursive: true });
    writeFileSync(path, 'export const current = true;');
    expect(await pipeline.ingestProject(project)).toMatchObject({ files: 1, skipped: 0 });
    expect(storage.getAllChunks().map(c => c.path)).toEqual(['feature.ts']);
  });

  it('uses nested gitignore rules, negation and anchored path matching', async () => {
    const {project,pipeline}=fixture();
    mkdirSync(join(project,'nested'));
    writeFileSync(join(project,'.gitignore'),'private.ts\n/root-only.ts\n*.generated.ts\n!keep.generated.ts\n');
    writeFileSync(join(project,'nested','.gitignore'),'child.ts\n');
    for(const path of ['private.ts','root-only.ts','skip.generated.ts','keep.generated.ts','nested/root-only.ts','nested/child.ts','nested/public.ts']) {
      writeFileSync(join(project,path),'export const fixtureValue = true;');
    }
    await pipeline.ingestProject(project);
    expect(pipeline.getAllChunks().map(c=>c.path).sort()).toEqual(['keep.generated.ts','nested/public.ts','nested/root-only.ts']);
  });

  it('reconciles watcher restarts and rule changes without resurrecting old content', async () => {
    const {project,pipeline,storage}=fixture();
    const file=join(project,'app.ts');
    writeFileSync(file,'export const oldWatcherValue = true;');
    await pipeline.ingestProject(project);
    writeFileSync(file,'export const currentWatcherValue = true;');
    const watcher=new FileWatcher(project,pipeline);
    try {
      await watcher.start();
      expect(storage.queryChunks({path:'app.ts'}).map(c=>c.text)).toEqual(['export const currentWatcherValue = true;']);
      writeFileSync(join(project,'.gitignore'),'app.ts\n');
      await vi.waitFor(()=>expect(storage.queryChunks({path:'app.ts'})).toHaveLength(0),{timeout:4000});
      unlinkSync(join(project,'.gitignore'));
      await vi.waitFor(()=>expect(storage.queryChunks({path:'app.ts'})).toHaveLength(1),{timeout:4000});
    } finally { await watcher.stop(); }
    unlinkSync(file);
    const restarted=new FileWatcher(project,pipeline);
    try { await restarted.start(); expect(storage.queryChunks({path:'app.ts'})).toEqual([]); }
    finally { await restarted.stop(); }
  });

  it('rolls back all ownership assignments if a later legacy row cannot be updated', async () => {
    const { root, project, pipeline, storage } = fixture();
    for (const name of ['first', 'second', 'third']) {
      const path = name + '.ts';
      const text = 'export const ' + name + ' = true;';
      writeFileSync(join(project, path), text);
      await pipeline.reingestFile(path, text);
    }
    const before = storage.getAllChunks();
    const reader = new Database(join(root, 'index.db'));
    try {
      reader.exec(`CREATE TRIGGER fail_adoption BEFORE UPDATE ON chunks WHEN old.path = 'second.ts'
        BEGIN SELECT RAISE(ABORT, 'interrupted ownership change'); END`);
      await expect(pipeline.ingestProject(project, {}, true)).rejects.toThrow('interrupted ownership change');
      expect(storage.getAllChunks()).toEqual(before);
      expect(reader.prepare("SELECT count(*) FROM chunks WHERE json_extract(metadata, '$.projectRoot') IS NOT NULL").pluck().get()).toBe(0);
      reader.exec('DROP TRIGGER fail_adoption');
      await pipeline.ingestProject(project, {}, true);
      expect(storage.getAllChunks().map(c => c.metadata.projectRoot)).toEqual([project, project, project]);
      expect(storage.searchByText('first').map(c => c.chunkId)).toEqual([before[0].id]);
    } finally { reader.close(); }
  });

  it.each(['claimed', 'inserted', 'removed'])('rejects a stale legacy set when another writer %s a file', async change => {
    const { root, project, pipeline, storage } = fixture();
    const other = connect(root);
    try {
      await pipeline.reingestFile('first.ts', 'export const first = 1;');
      await pipeline.reingestFile('second.ts', 'export const second = 2;');
      const { legacy } = storage.projectFileSnapshot(project);
      expect(legacy).toHaveLength(2);
      const newer = { ...legacy[1], text: 'export const current = 3;', metadata: { projectRoot: join(root, 'other') } };
      if (change === 'claimed') other.storage.storeChunk(newer);
      if (change === 'inserted') await other.pipeline.reingestFile('new.ts', 'export const added = 4;');
      if (change === 'removed') other.storage.deleteChunk(legacy[1].id);
      const expected = other.storage.getAllChunks();
      expect(() => storage.adoptLegacyFiles(project, legacy)).toThrow(/changed during/i);
      expect(storage.getAllChunks()).toEqual(expected);
    } finally { other.pipeline.close(); }
  });

  it('scans file ownership without loading unrelated source or conversations', async () => {
    const { root, project, pipeline, storage } = fixture();
    const other = join(root, 'other');
    mkdirSync(other);
    await pipeline.ingest('conversation', 'unrelated');
    await pipeline.ingest('file', 'deliberate snapshot', 'code', 'inline.ts');
    await pipeline.reingestFile(join(root, 'absolute.ts'), 'unscoped absolute file');
    await pipeline.reingestFile('other.ts', 'unrelated project', undefined, undefined, other);
    const current = await pipeline.reingestFile('removed.ts', 'old', undefined, undefined, project);
    const before = storage.getAllChunks();
    const fullScan = vi.spyOn(storage, 'getAllChunks');
    const selected = vi.spyOn(storage, 'getSelectedChunks');
    await pipeline.ingestProject(project);
    expect(fullScan).not.toHaveBeenCalled();
    expect(selected.mock.calls.flatMap(([ids]) => ids)).toEqual(current.chunks);
    expect(storage.getAllChunks()).toEqual(before.filter(row => !current.chunks.includes(row.id)));
  });

  it.each([undefined, null, '.'])('requires explicit ownership before migrating legacy relative file chunks (root=%s)', async legacyRoot => {
    const {project,pipeline,storage}=fixture();
    const legacy = await pipeline.ingest('file','old legacy data','code','app.ts');
    const metadata = { ...legacy.metadata };
    delete metadata.fileSnapshot;
    if (legacyRoot !== undefined) metadata.projectRoot = legacyRoot;
    storage.storeChunk({ ...legacy, metadata });
    writeFileSync(join(project,'app.ts'),'export const migratedValue = true;');
    await expect(pipeline.ingestProject(project)).rejects.toThrow(/legacy|unscoped/i);
    expect(storage.queryChunks({path:'app.ts'})[0].text).toBe('old legacy data');
    await pipeline.ingestProject(project,{},true);
    expect(storage.queryChunks({path:'app.ts'})).toMatchObject([{text:'export const migratedValue = true;',metadata:{projectRoot:project}}]);
  });
});
