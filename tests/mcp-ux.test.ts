import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { formatBriefReply } from '../src/core/context-pack.js';
import { createMCPServer, TOOL_DEFINITIONS, validateArgs } from '../src/mcp/server.js';
import { SQLiteRepository } from '../src/storage/repository.js';
import { PipelineOrchestrator } from '../src/pipeline/orchestrator.js';
import { ContextScorer } from '../src/core/scorer.js';
import { ContextRouter, DEFAULT_ROUTING_CONFIG } from '../src/core/router.js';
import { ContextIngester } from '../src/core/ingester.js';
import { estimateTokens } from '../src/providers/token-estimator.js';
import { DeterministicEmbeddingProvider } from '../src/providers/deterministic-embedding.js';
import { DeterministicCompressionProvider } from '../src/providers/deterministic-compression.js';
import { SimpleDependencyAnalyzer } from '../src/providers/dependency-analyzer.js';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';

function createEmptyPipeline() {
  const dbPath = join(tmpdir(), `sf-mcpux-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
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
  return { pipeline, dbPath, storage };
}

async function callTool(
  pipeline: PipelineOrchestrator,
  name: string,
  args: Record<string, unknown>
): Promise<{ isError?: boolean; text: string; structuredContent?: Record<string, unknown>; content: Array<Record<string, unknown>> }> {
  const server = createMCPServer(pipeline);
  const client = new Client({ name: 'sf-mcpux-test', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const response = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
    const textItem = response.content.find(item => item.type === 'text');
    return {
      isError: response.isError,
      text: textItem?.text ?? '',
      structuredContent: response.structuredContent,
      content: response.content,
    };
  } finally {
    await client.close();
    await server.close();
  }
}

/** Queries the advertised ListTools surface (what an agent actually sees). */
async function listAdvertisedTools(
  pipeline: PipelineOrchestrator
): Promise<{ name: string; annotations?: Record<string, unknown> }[]> {
  const server = createMCPServer(pipeline);
  const client = new Client({ name: 'sf-mcpux-list-test', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await client.listTools();
    return result.tools.map((t) => ({ name: t.name, annotations: t.annotations as Record<string, unknown> | undefined }));
  } finally {
    await client.close();
    await server.close();
  }
}

describe('MCP tool annotations (readOnlyHint / destructiveHint)', () => {
  it('marks the read-only retrieval and inspection tools readOnlyHint=true', () => {
    const readOnly = [
      'retrieve_context',
      'iterative_retrieve',
      'explain_routing',
      'list_context',
    ];
    for (const name of readOnly) {
      const tool = TOOL_DEFINITIONS.find((def) => def.name === name);
      expect(tool, `tool ${name} should exist`).toBeDefined();
      expect(tool?.annotations?.readOnlyHint).toBe(true);
    }
  });

  it('marks delete_context destructiveHint=true', () => {
    const tool = TOOL_DEFINITIONS.find((def) => def.name === 'delete_context');
    expect(tool?.annotations?.destructiveHint).toBe(true);
  });

  it('does not mark the mutating ingest tools as read-only', () => {
    const mutating = ['ingest_project', 'ingest_directory'];
    for (const name of mutating) {
      const tool = TOOL_DEFINITIONS.find((def) => def.name === name);
      expect(tool?.annotations?.readOnlyHint).not.toBe(true);
    }
  });
});

describe('MCP indexed reads', () => {
  it('scores and compresses only existing selected rows, once, in storage order', async () => {
    const { pipeline, storage, dbPath } = createEmptyPipeline();
    try {
      const a = await pipeline.ingest('conversation', 'first sample', 'fact');
      await pipeline.ingest('conversation', 'unrequested sample', 'fact');
      const b = await pipeline.ingest('conversation', 'second sample', 'fact');
      const scan = vi.spyOn(storage, 'getAllChunks');
      const task = { text: 'sample' };
      const args = { task, chunkIds: [b.id, 'unknown', a.id, b.id] };
      const scored = JSON.parse((await callTool(pipeline, 'score_context', args)).text);
      const compressed = JSON.parse((await callTool(pipeline, 'compress_context', args)).text);
      expect(Object.keys(scored.scores)).toEqual([a.id, b.id]);
      expect(compressed.sourceChunkIds).toEqual([a.id, b.id]);
      for (const chunkIds of [[], ['missing']]) {
        const empty = await callTool(pipeline, 'score_context', { task, chunkIds });
        expect(JSON.parse(empty.text)).toEqual({ hot: [], warm: [], cold: [], scores: {}, reasons: {} });
      }
      expect(scan).not.toHaveBeenCalled();
    } finally { pipeline.close(); rmSync(dbPath, { force: true }); }
  });

  it('checks for an empty index without building per-file statistics or loading every row', async () => {
    const { pipeline, storage, dbPath } = createEmptyPipeline();
    try {
      const stats = vi.spyOn(pipeline, 'getStats');
      const scan = vi.spyOn(storage, 'getAllChunks');
      const query = 'lookupmarker';
      const empty = await callTool(pipeline, 'retrieve_context', { query });
      expect(JSON.parse(empty.text).empty).toBe(true);
      const item = await pipeline.ingest('conversation', 'lookupmarker reference', 'fact');
      const found = await callTool(pipeline, 'retrieve_context', { query, strategy: 'text', format: 'json' });
      expect(JSON.parse(found.text).chunks[0].id).toBe(item.id);
      expect(stats).not.toHaveBeenCalled();
      expect(scan).not.toHaveBeenCalled();
    } finally { pipeline.close(); rmSync(dbPath, { force: true }); }
  });
});

describe('MCP empty-index self-heal hint', () => {
  it('retrieve_context on an empty index returns an ingest hint instead of a bare envelope', async () => {
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      expect(pipeline.getStats().totalChunks).toBe(0);
      const result = await callTool(pipeline, 'retrieve_context', { query: 'anything relevant' });
      const parsed = JSON.parse(result.text) as Record<string, unknown>;
      expect(parsed.empty).toBe(true);
      expect(String(parsed.hint)).toMatch(/ingest/i);
      expect(Array.isArray(parsed.suggestedTools)).toBe(true);
      // Post-collapse the agent only sees the 3 canonical tools, so the hint
      // must steer to the canonical `ingest` tool (not the legacy names).
      expect((parsed.suggestedTools as unknown[])).toContain('ingest');
      expect((parsed.suggestedTools as unknown[])).not.toContain('ingest_project');
      expect((parsed.suggestedTools as unknown[])).not.toContain('ingest_directory');
    } finally {
      pipeline.close();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      void dbPath;
    }
  });

  it('iterative_retrieve on an empty index returns an ingest hint', async () => {
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      const result = await callTool(pipeline, 'iterative_retrieve', {
        query: 'anything relevant',
      });
      const parsed = JSON.parse(result.text) as Record<string, unknown>;
      expect(parsed.empty).toBe(true);
      expect(String(parsed.hint)).toMatch(/ingest/i);
      expect(Array.isArray(parsed.suggestedTools)).toBe(true);
    } finally {
      pipeline.close();
      void dbPath;
    }
  });
});

describe('MCP destructive annotations on mutating tools', () => {
  it('marks path-ingest and graph-mutating tools destructiveHint=true', () => {
    const destructive = ['ingest_project', 'ingest_directory', 'update_context_graph'];
    for (const name of destructive) {
      const tool = TOOL_DEFINITIONS.find((def) => def.name === name);
      expect(tool, `tool ${name} should exist`).toBeDefined();
      expect(tool?.annotations?.destructiveHint).toBe(true);
    }
  });
});

describe('canonical tool-surface collapse (WS2.2)', () => {
  it('ListTools advertises exactly the 3 canonical tools', async () => {
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      const advertised = await listAdvertisedTools(pipeline);
      const names = advertised.map((t) => t.name).sort();
      expect(names).toEqual(['get_context_for_task', 'ingest', 'retrieve_context']);
    } finally {
      pipeline.close();
      void dbPath;
    }
  });

  it('does NOT advertise any legacy-only name', async () => {
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      const advertised = await listAdvertisedTools(pipeline);
      const names = new Set(advertised.map((t) => t.name));
      const legacy = [
        'score_context', 'compress_context', 'update_context_graph',
        'explain_routing', 'iterative_retrieve', 'ingest_project', 'ingest_directory',
        'list_context', 'delete_context',
      ];
      for (const name of legacy) {
        expect(names.has(name), `legacy ${name} should NOT be advertised`).toBe(false);
      }
    } finally {
      pipeline.close();
      void dbPath;
    }
  });

  it('canonical tools carry correct annotations', async () => {
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      const advertised = await listAdvertisedTools(pipeline);
      const byName = Object.fromEntries(advertised.map((t) => [t.name, t.annotations]));
      expect(byName.retrieve_context?.readOnlyHint).toBe(true);
      expect(byName.get_context_for_task?.readOnlyHint).toBe(true);
      expect(byName.ingest?.destructiveHint).toBe(true);
    } finally {
      pipeline.close();
      void dbPath;
    }
  });
});

describe('legacy tool-name aliases remain callable via CallTool', () => {
  // Highest-priority invariant: every remaining old name must still work.
  const legacyNames = [
    'score_context', 'compress_context', 'update_context_graph',
    'explain_routing', 'retrieve_context', 'iterative_retrieve',
    'ingest_project', 'ingest_directory', 'list_context', 'delete_context',
  ];

  it('TOOL_NAMES gate accepts every legacy name (not rejected as Unknown tool)', async () => {
    // Minimal-but-valid args per tool, so each name passes the TOOL_NAMES gate
    // AND arg validation, reaches its dedicated handler, and is proven
    // dispatched (response is NOT the "Unknown tool" gate-rejection). Some
    // handlers succeed, some return arg-validation errors — both are fine; the
    // invariant under test is gate-acceptance + dispatch, not handler success.
    const allowed = mkdtempSync(join(tmpdir(), 'sf-alias-allow-'));
    writeFileSync(join(allowed, 'probe.ts'), 'export const probe = 1;');
    const prevRoots = process.env.SF_INGEST_ROOTS;
    process.env.SF_INGEST_ROOTS = allowed;
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      await pipeline.ingest('file', 'function aliasInvariant() { return true; }', 'code', 'src/alias.ts', 'typescript');
      const minimalArgs: Record<string, Record<string, unknown>> = {
        retrieve_context: { query: 'alias probe' },
        iterative_retrieve: { query: 'alias probe' },
        explain_routing: { task: { text: 'alias probe' } },
        score_context: { task: { text: 'alias probe' } },
        ingest_project: { path: allowed },
        ingest_directory: { path: allowed },
        list_context: {},
        delete_context: { chunkIds: ['nonexistent-chunk-id'] },
        compress_context: { task: { text: 'alias probe' }, chunkIds: ['nonexistent-chunk-id'] },
        update_context_graph: {
          chunkId: 'alias-probe-chunk',
          operation: 'add',
          dependencies: [{ fromId: 'a', toId: 'b', type: 'references' }],
        },
      };
      for (const name of legacyNames) {
        const args = minimalArgs[name];
        const result = await callTool(pipeline, name, args);
        // The defining assertion: the name was recognized + dispatched. An
        // unrecognized name returns { error: "Unknown tool: <name>" }.
        expect(result.text, `${name} must NOT be rejected as Unknown tool`).not.toContain('Unknown tool');
      }
    } finally {
      if (prevRoots === undefined) delete process.env.SF_INGEST_ROOTS;
      else process.env.SF_INGEST_ROOTS = prevRoots;
      pipeline.close();
      rmSync(dbPath, { force: true });
      rmSync(allowed, { recursive: true, force: true });
    }
  });

  it.each([
    ['definitely_not_a_tool', {}],
    ['get_relevant_memory', { task: { text: 'a saved note' } }],
    ['ingest_context', { source: 'conversation', text: 'a note to save' }],
  ])('rejects %s as Unknown tool', async (name, args) => {
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      const result = await callTool(pipeline, name, args);
      const parsed = JSON.parse(result.text) as Record<string, unknown>;
      expect(result.isError).toBe(true);
      expect(String(parsed.error)).toContain('Unknown tool');
    } finally {
      pipeline.close();
      void dbPath;
    }
  });
});

describe('unified ingest tool', () => {
  it.each([
    [{ content: 'Must preserve existing CLI flags' }, 'no longer stores text'],
    [{ text: 'Must preserve existing CLI flags' }, 'no longer stores text'],
    [{ path: process.cwd(), type: 'constraint', content: 'Must preserve existing CLI flags' }, 'no longer stores text'],
    [{ mode: 'item', path: process.cwd() }, 'mode must be one of: auto, project, directory'],
    [{}, 'path must be a non-empty string'],
    [{ path: '   ' }, 'path must be a non-empty string'],
    [{ path: process.cwd(), type: 'note' }, 'type must be one of: fact'],
  ])('refuses %j and stores nothing', async (args, message) => {
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      const result = await callTool(pipeline, 'ingest', args);
      expect(result.isError).toBe(true);
      expect(result.text).toContain(message);
      expect(pipeline.getStats().totalChunks).toBe(0);
    } finally {
      pipeline.close();
      rmSync(dbPath, { force: true });
    }
  });

  it('directory mode ingests an allowed path tree', async () => {
    const allowed = mkdtempSync(join(tmpdir(), 'sf-ingest-allow-'));
    writeFileSync(join(allowed, 'a.ts'), 'export const a = 1;');
    const { pipeline, dbPath } = createEmptyPipeline();
    const prevRoots = process.env.SF_INGEST_ROOTS;
    process.env.SF_INGEST_ROOTS = allowed;
    try {
      const result = await callTool(pipeline, 'ingest', { mode: 'directory', path: allowed, type: 'reference', content: '' });
      const parsed = JSON.parse(result.text) as Record<string, unknown>;
      expect(result.isError).not.toBe(true);
      expect(parsed.mode).toBe('directory');
      expect(pipeline.getAllChunks().map((chunk) => chunk.type)).toEqual(['reference']);
    } finally {
      if (prevRoots === undefined) delete process.env.SF_INGEST_ROOTS;
      else process.env.SF_INGEST_ROOTS = prevRoots;
      pipeline.close();
      rmSync(dbPath, { force: true });
      rmSync(allowed, { recursive: true, force: true });
    }
  });

  it('path modes refuse a path outside the allowed roots', async () => {
    const allowed = mkdtempSync(join(tmpdir(), 'sf-ingest-allow-'));
    const secret = mkdtempSync(join(tmpdir(), 'sf-ingest-secret-'));
    writeFileSync(join(secret, 'id_rsa'), 'TOPSECRET');
    const { pipeline, dbPath } = createEmptyPipeline();
    const prevRoots = process.env.SF_INGEST_ROOTS;
    process.env.SF_INGEST_ROOTS = allowed;
    try {
      const result = await callTool(pipeline, 'ingest', { mode: 'directory', path: secret });
      expect(result.isError).toBe(true);
      expect(result.text).toContain('outside the allowed roots');
      expect(pipeline.getStats().totalChunks).toBe(0);
    } finally {
      if (prevRoots === undefined) delete process.env.SF_INGEST_ROOTS;
      else process.env.SF_INGEST_ROOTS = prevRoots;
      pipeline.close();
      rmSync(dbPath, { force: true });
      rmSync(allowed, { recursive: true, force: true });
      rmSync(secret, { recursive: true, force: true });
    }
  });
});

describe('get_context_for_task composite', () => {
  it('empty index + no rootPath returns the self-heal hint', async () => {
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      expect(pipeline.getStats().totalChunks).toBe(0);
      const result = await callTool(pipeline, 'get_context_for_task', { task: 'anything' });
      const parsed = JSON.parse(result.text) as Record<string, unknown>;
      expect(parsed.empty).toBe(true);
      expect(String(parsed.hint)).toMatch(/ingest/i);
    } finally {
      pipeline.close();
      void dbPath;
    }
  });

  it('empty index + allowed rootPath ingests then retrieves', async () => {
    const allowed = mkdtempSync(join(tmpdir(), 'sf-gcft-allow-'));
    writeFileSync(join(allowed, 'feature.ts'), 'export function compositeFeature() { return "ready"; }');
    const { pipeline, dbPath } = createEmptyPipeline();
    const prevRoots = process.env.SF_INGEST_ROOTS;
    process.env.SF_INGEST_ROOTS = allowed;
    try {
      expect(pipeline.getStats().totalChunks).toBe(0);
      const result = await callTool(pipeline, 'get_context_for_task', {
        task: 'composite feature',
        rootPath: allowed,
      });
      expect(result.text).toContain('1. feature.ts');
      expect(result.text).toContain('function compositeFeature()');
    } finally {
      if (prevRoots === undefined) delete process.env.SF_INGEST_ROOTS;
      else process.env.SF_INGEST_ROOTS = prevRoots;
      pipeline.close();
      rmSync(dbPath, { force: true });
      rmSync(allowed, { recursive: true, force: true });
    }
  });

  it('empty index + disallowed rootPath is refused (never ingests outside roots)', async () => {
    const allowed = mkdtempSync(join(tmpdir(), 'sf-gcft-allow-'));
    const secret = mkdtempSync(join(tmpdir(), 'sf-gcft-secret-'));
    writeFileSync(join(secret, 'id_rsa'), 'TOPSECRET');
    const { pipeline, dbPath } = createEmptyPipeline();
    const prevRoots = process.env.SF_INGEST_ROOTS;
    process.env.SF_INGEST_ROOTS = allowed;
    try {
      const result = await callTool(pipeline, 'get_context_for_task', {
        task: 'anything',
        rootPath: secret,
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain('outside the allowed roots');
      expect(pipeline.getStats().totalChunks).toBe(0);
    } finally {
      if (prevRoots === undefined) delete process.env.SF_INGEST_ROOTS;
      else process.env.SF_INGEST_ROOTS = prevRoots;
      pipeline.close();
      rmSync(dbPath, { force: true });
      rmSync(allowed, { recursive: true, force: true });
      rmSync(secret, { recursive: true, force: true });
    }
  });

  it('populated index retrieves without re-ingesting', async () => {
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      await pipeline.ingest('file', 'function alreadyIngested() { return true; }', 'code', 'src/pop.ts', 'typescript');
      const before = pipeline.getStats().totalChunks;
      const result = await callTool(pipeline, 'get_context_for_task', { task: 'already ingested' });
      expect(result.text).toContain('function alreadyIngested()');
      // No re-ingest: chunk count unchanged.
      expect(pipeline.getStats().totalChunks).toBe(before);
    } finally {
      pipeline.close();
      void dbPath;
    }
  });

  it('passes topK/returnLimit/maxHops through to retrieve (no validation error)', async () => {
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      await pipeline.ingest('file', 'function parityParams() { return 1; }', 'code', 'src/pp.ts', 'typescript');
      const result = await callTool(pipeline, 'get_context_for_task', {
        task: 'parity params',
        topK: 5,
        returnLimit: 3,
        maxHops: 0,
      });
      expect(result.isError).not.toBe(true);
      expect(result.text).toContain('function parityParams()');
    } finally {
      pipeline.close();
      void dbPath;
    }
  });
});

describe('unified ingest mode selection', () => {
  it.each([
    ['directory', undefined, []],
    ['project', undefined, ['package.json']],
    ['project', 'project', []],
    ['directory', 'directory', ['package.json']],
  ])('indexes a folder as a %s for mode %j and project markers %j', async (expected, mode, markers) => {
    const allowed = mkdtempSync(join(tmpdir(), 'sf-ingest-auto-'));
    writeFileSync(join(allowed, 'a.ts'), 'export const a = 1;');
    for (const marker of markers) writeFileSync(join(allowed, marker), '{}');
    const { pipeline, dbPath } = createEmptyPipeline();
    const prevRoots = process.env.SF_INGEST_ROOTS;
    process.env.SF_INGEST_ROOTS = allowed;
    try {
      const result = await callTool(pipeline, 'ingest', { path: allowed, mode });
      expect(result.isError).not.toBe(true);
      const parsed = JSON.parse(result.text) as Record<string, unknown>;
      expect(parsed.mode).toBe(expected);
      expect(pipeline.getStats().totalChunks).toBeGreaterThan(0);
    } finally {
      if (prevRoots === undefined) delete process.env.SF_INGEST_ROOTS;
      else process.env.SF_INGEST_ROOTS = prevRoots;
      pipeline.close();
      rmSync(dbPath, { force: true });
      rmSync(allowed, { recursive: true, force: true });
    }
  });
});

describe('server handshake', () => {
  it('sends short instructions and claims no structured content', async () => {
    const { pipeline, dbPath } = createEmptyPipeline();
    const server = createMCPServer(pipeline);
    const client = new Client({ name: 'sf-cap-test', version: '0.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const sent = vi.spyOn(serverTransport, 'send');
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      expect(client.getInstructions()).toContain('get_context_for_task');
      // Codex reads only the first 512 characters.
      expect(client.getInstructions()!.length).toBeLessThanOrEqual(512);
      const init = sent.mock.calls.find(([message]) => 'result' in message && 'capabilities' in message.result);
      expect(init?.[0]).toMatchObject({ result: { capabilities: { tools: {} } } });
      expect(JSON.stringify(init?.[0])).not.toContain('structuredContent');
    } finally {
      await client.close();
      await server.close();
      pipeline.close();
      rmSync(dbPath, { force: true });
    }
  });
});

describe('retrieval replies', () => {
  const source = 'export function unrelated() {}\n' + '// filler\n'.repeat(100)
    + 'export function resetCache() { return true; }';

  const calls: Array<[string, Record<string, unknown>]> = [
    ['get_context_for_task', { task: 'resetCache' }],
    ['get_context_for_task', { task: 'resetCache', maxTokens: 80 }],
    ['retrieve_context', { query: 'resetCache' }],
    ['retrieve_context', { query: 'resetCache', maxTokens: 80 }],
    ['retrieve_context', { query: 'resetCache', format: 'pack' }],
    ['retrieve_context', { query: 'resetCache', format: 'json' }],
    ['retrieve_context', { query: 'resetCache', format: 'json', response_format: 'concise' }],
  ];
  // Claude Code shows the model structuredContent instead of the text, so any
  // of it hides the code.
  it.each(calls)('%s %j is one text block that contains the code', async (name, args) => {
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      await pipeline.ingest('file', source, 'code', 'src/cache.ts', 'typescript');
      const reply = await callTool(pipeline, name, args);
      expect(reply.structuredContent).toBeUndefined();
      expect(reply.content.map(block => block.type)).toEqual(['text']);
      expect(reply.text).toContain('export function resetCache() { return true; }');
      expect(reply.text).toContain('src/cache.ts');
    } finally { pipeline.close(); rmSync(dbPath, { force: true }); }
  });

  it('keeps the default reply under 8,000 characters and lists files whose code did not fit', async () => {
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      for (let i = 0; i < 14; i++) {
        await pipeline.ingest('file', `export function ledger${i}() {\n${`  postLedgerEntry(${i}); // ledger entry\n`.repeat(90)}}`, 'code', `src/ledger${i}.ts`, 'typescript');
      }
      const reply = await callTool(pipeline, 'get_context_for_task', { task: 'how is a ledger entry posted' });
      expect(reply.text.length).toBeLessThanOrEqual(8_000);
      const listed = [...reply.text.matchAll(/^\d+\. (src\/ledger\d+\.ts)$/gm)].map(m => m[1]);
      const shown = [...reply.text.matchAll(/^### (.+)$/gm)].map(m => m[1]);
      expect(listed.length).toBeGreaterThan(new Set(shown).size);
      expect(listed.length).toBeLessThanOrEqual(10);
      // Code follows the order of the list.
      expect(shown).toEqual([...shown].sort((a, b) => listed.indexOf(a) - listed.indexOf(b)));
      expect(shown[0]).toBe(listed[0]);
      const longer = await callTool(pipeline, 'get_context_for_task', { task: 'how is a ledger entry posted', maxTokens: 6_000 });
      expect(longer.text.length).toBeGreaterThan(8_000);
    } finally { pipeline.close(); rmSync(dbPath, { force: true }); }
  });

  it('shows part of a long document, never a placeholder', async () => {
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      const lines = Array.from({ length: 160 }, (_, i) => `Paragraph ${i} of the manual describes unrelated furniture.`);
      lines[120] = 'To install the plugin, run the marketplace command.';
      await pipeline.ingest('file', lines.join('\n'), 'reference', 'docs/manual.md', 'markdown');
      const { text } = await callTool(pipeline, 'get_context_for_task', { task: 'install the plugin' });
      expect(text).toContain('To install the plugin, run the marketplace command.');
      expect(text).not.toContain('From 1 chunks');
    } finally { pipeline.close(); rmSync(dbPath, { force: true }); }
  });

  it('keeps code in the reply when paths are long, and says so when none fits', () => {
    const chunk = (path: string, text: string) => ({ id: path, source: 'file', type: 'code' as const, path, text, timestamp: 0, tokensEstimate: 0, childrenIds: [], metadata: {} });
    const paths = Array.from({ length: 10 }, (_, i) => `${'nested/'.repeat(28)}file${i}.ts`);
    const reply = formatBriefReply(paths, paths.map(path => chunk(path, 'x'.repeat(5_990))));
    expect(reply.length).toBeLessThanOrEqual(8_000);
    expect(reply).toContain('x'.repeat(5_990));
    expect(reply).toContain(`1. ${paths[0]}`);
    expect(formatBriefReply(['bundle.js'], [])).toContain('No part of them fits a short reply');
  });

  it('says so when nothing matches', async () => {
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      await pipeline.ingest('file', source, 'code', 'src/cache.ts', 'typescript');
      expect((await callTool(pipeline, 'retrieve_context', { query: 'zzqx', strategy: 'text' })).text).toContain('Nothing in the index matches');
    } finally { pipeline.close(); rmSync(dbPath, { force: true }); }
  });

  it('delivers the same source excerpt as JSON, concise JSON and a Markdown pack', async () => {
    const { pipeline, dbPath } = createEmptyPipeline();
    try {
      const original = await pipeline.ingest('file', source, 'code', 'src/cache.ts', 'typescript');
      const args = { query: 'resetCache', strategy: 'text', maxTokens: 80 };
      const parsed = JSON.parse((await callTool(pipeline, 'retrieve_context', { ...args, format: 'json' })).text);
      expect(parsed.chunks).toHaveLength(1);
      const [chunk] = parsed.chunks;
      expect(chunk).toMatchObject({
        compressedFrom: original.id, tier: 'compressed', retrievalSources: ['fts'], path: original.path,
      });
      expect(chunk.text).toMatch(/^\[…\]\n/);
      expect(parsed.totalTokens).toBe(estimateTokens(chunk.text));
      expect(parsed.totalTokens).toBeLessThanOrEqual(args.maxTokens);
      expect(parsed).toHaveProperty('selectionPolicy');
      const concise = JSON.parse((await callTool(pipeline, 'retrieve_context', { ...args, format: 'json', response_format: 'concise' })).text);
      expect(concise.chunks[0]).toMatchObject({ name: 'src/cache.ts:resetCache', text: chunk.text });
      expect(concise).not.toHaveProperty('selectionPolicy');
      const pack = await callTool(pipeline, 'retrieve_context', args);
      expect(pack.text).toContain(chunk.text);
      expect(pack.text).toContain('Original chunk: `' + original.id + '`');
      expect(pipeline.getAllChunks().map(c => c.text)).toEqual([source]);
    } finally { pipeline.close(); rmSync(dbPath, { force: true }); }
  });

  it('rejects an invalid response_format', () => {
    expect(validateArgs({ query: 'x', response_format: 'verbose' }, 'retrieve_context')).toMatch(/response_format must be one of/);
  });
});
