import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileWatcher } from '../src/core/watcher.js';
import { mkdtempSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PipelineOrchestrator } from '../src/pipeline/orchestrator.js';
import { SQLiteRepository } from '../src/storage/repository.js';
import { ContextScorer } from '../src/core/scorer.js';
import { ContextRouter, DEFAULT_ROUTING_CONFIG } from '../src/core/router.js';
import { ContextIngester } from '../src/core/ingester.js';
import { estimateTokens } from '../src/providers/token-estimator.js';
import { DeterministicEmbeddingProvider } from '../src/providers/deterministic-embedding.js';
import { DeterministicCompressionProvider } from '../src/providers/deterministic-compression.js';
import { SimpleDependencyAnalyzer } from '../src/providers/dependency-analyzer.js';

const fixtures: Array<{ root: string; pipeline: PipelineOrchestrator }> = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'sf-project-sync-'));
  const storage = new SQLiteRepository(join(root, 'index.db'));
  const embedding = new DeterministicEmbeddingProvider();
  const pipeline = new PipelineOrchestrator(storage, new ContextScorer(DEFAULT_ROUTING_CONFIG, embedding),
    new ContextRouter(DEFAULT_ROUTING_CONFIG), new DeterministicCompressionProvider(), new SimpleDependencyAnalyzer(),
    new ContextIngester(estimateTokens), embedding);
  const project = join(root, 'project');
  mkdirSync(project);
  fixtures.push({root, pipeline});
  return {root, project, pipeline, storage};
}
afterEach(() => { for (const {root,pipeline} of fixtures.splice(0)) { pipeline.close(); rmSync(root,{recursive:true,force:true}); } });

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
