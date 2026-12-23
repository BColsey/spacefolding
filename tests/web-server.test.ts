import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { createWebRequestHandler } from '../src/web/server.js';
import type { PipelineOrchestrator } from '../src/pipeline/orchestrator.js';

type Handler = ReturnType<typeof createWebRequestHandler>;

interface CallResult {
  status: number | undefined;
  raw: string | undefined;
  json: () => unknown;
}

async function call(handler: Handler, method: string, url: string): Promise<CallResult> {
  const state: { status?: number; body?: string } = {};
  const res = {
    writeHead: (status: number) => {
      state.status = status;
    },
    end: (body: string) => {
      state.body = body;
    },
  };
  await handler({ method, url, headers: { host: '127.0.0.1' } }, res as never);
  return {
    status: state.status,
    raw: state.body,
    json: () => JSON.parse(state.body ?? 'null'),
  };
}

function stubPipeline(): PipelineOrchestrator {
  return {
    getAllChunks: vi.fn(() => [{ id: 'c1', path: 'src/a.ts' }]),
    getStats: vi.fn(() => ({ totalChunks: 1, totalTokensEstimate: 10, files: [] })),
    processContext: vi.fn(async () => ({ hot: [], warm: [], cold: [] })),
    getDependencies: vi.fn(() => ({ upstream: [], downstream: [] })),
    // A non-empty retrieve result so the /api/retrieve mapping (tiers.get,
    // retrieval-diagnostics join, compressedFrom, compressedSummaries) actually runs.
    retrieve: vi.fn(async () => ({
      chunks: [
        {
          id: 'c1',
          type: 'code',
          text: 'export const value = true;',
          path: 'src/a.ts',
          tokensEstimate: 5,
          metadata: { compressedFrom: 'c0' },
        },
      ],
      retrieval: [
        {
          chunkId: 'c1',
          sources: ['structural'],
          sourceScores: { final: 0.9 },
          reasons: ['exact-identifier'],
        },
      ],
      tiers: new Map([['c1', 'hot']]),
      totalTokens: 5,
      budget: 1000,
      hardBudget: 2000,
      targetBudget: 1000,
      utilization: 0.005,
      omitted: [{ reason: 'over-budget' }],
      dropped: [{ reason: 'below-floor' }],
      compressed: [{ chunkId: 'c0', tokensEstimate: 2 }],
      plan: { intent: 'code_search', strategy: 'structural' },
      selectionPolicy: { mode: 'focused' },
    })),
  } as unknown as PipelineOrchestrator;
}

describe('createWebRequestHandler', () => {
  it('serves the inspector HTML page at /', async () => {
    const { status, raw } = await call(createWebRequestHandler(stubPipeline()), 'GET', '/');
    expect(status).toBe(200);
    expect(raw).toContain('<html');
    expect(raw).toContain('Spacefolding Inspector');
    // TypeScript does not parse the program inside the HTML template.
    const scripts = [...raw!.matchAll(/<script>([\s\S]+?)<\/script>/g)];
    expect(scripts.length).toBeGreaterThan(0);
    for (const [, script] of scripts) {
      expect(() => new Script(script)).not.toThrow();
      for (const [, id] of script.matchAll(/byId\('([^']+)'\)/g)) {
        expect(raw).toContain(`id="${id}"`);
      }
    }
  });

  it('keeps the branded inspector offline and the retrieval controls intact', async () => {
    execFileSync(process.execPath, ['brand/inspector-page.mjs', '--check']);
    const { raw } = await call(createWebRequestHandler(stubPipeline()), 'GET', '/');
    expect(raw).toContain('space folding · a tool by nebnet');
    expect(raw).toContain('id="retrieve-budget"');
    expect(raw).toContain('Compare with indexed chunk');
    expect(raw).toContain('prefers-reduced-motion: reduce');
    expect(raw).toContain('SpaceFoldingLogo.mount');
    expect(raw).not.toMatch(/<(?:script|link|img)\b[^>]*(?:src|href)="(?:https?:)?\/\//i);
    const fonts = [...raw!.matchAll(/data:font\/woff2;base64,([^)]*)\)/g)].map(match => match[1]);
    expect(fonts).toEqual(['figtree', 'fraunces-italic', 'martian-mono'].map(
      name => readFileSync(`brand/fonts/${name}.woff2`, 'base64'),
    ));
  });

  it('returns all chunks at /api/chunks', async () => {
    const pipeline = stubPipeline();
    const { status, json } = await call(createWebRequestHandler(pipeline), 'GET', '/api/chunks');
    expect(status).toBe(200);
    expect(pipeline.getAllChunks).toHaveBeenCalledOnce();
    expect(json()).toEqual([{ id: 'c1', path: 'src/a.ts' }]);
  });

  it('returns stats at /api/stats', async () => {
    const pipeline = stubPipeline();
    const { status, json } = await call(createWebRequestHandler(pipeline), 'GET', '/api/stats');
    expect(status).toBe(200);
    expect(pipeline.getStats).toHaveBeenCalledOnce();
    expect(json()).toMatchObject({ totalChunks: 1 });
  });

  it('scores chunks at /api/score when a task is given', async () => {
    const pipeline = stubPipeline();
    const { status, json } = await call(
      createWebRequestHandler(pipeline),
      'GET',
      '/api/score?task=fix%20auth',
    );
    expect(status).toBe(200);
    expect(pipeline.processContext).toHaveBeenCalledWith({ text: 'fix auth' });
    expect(json()).toEqual({ hot: [], warm: [], cold: [] });
  });

  it('trims surrounding whitespace from the task at /api/score', async () => {
    const pipeline = stubPipeline();
    await call(createWebRequestHandler(pipeline), 'GET', '/api/score?task=%20%20fix%20auth%20%20');
    expect(pipeline.processContext).toHaveBeenCalledWith({ text: 'fix auth' });
  });

  it('rejects /api/score without a task with 400', async () => {
    const { status, json } = await call(createWebRequestHandler(stubPipeline()), 'GET', '/api/score');
    expect(status).toBe(400);
    expect(json()).toEqual({ error: 'Missing task query parameter' });
  });

  it('returns dependencies at /api/dependencies when an id is given', async () => {
    const pipeline = stubPipeline();
    const { status } = await call(createWebRequestHandler(pipeline), 'GET', '/api/dependencies?id=c1');
    expect(status).toBe(200);
    expect(pipeline.getDependencies).toHaveBeenCalledWith('c1');
  });

  it('rejects /api/dependencies without an id with 400', async () => {
    const { status, json } = await call(
      createWebRequestHandler(stubPipeline()),
      'GET',
      '/api/dependencies',
    );
    expect(status).toBe(400);
    expect(json()).toEqual({ error: 'Missing id query parameter' });
  });

  it('maps tiers, retrieval diagnostics, and compression into the /api/retrieve response', async () => {
    const pipeline = stubPipeline();
    const { status, json } = await call(
      createWebRequestHandler(pipeline),
      'GET',
      '/api/retrieve?query=how%20routing&mode=focused',
    );
    expect(status).toBe(200);
    expect(pipeline.retrieve).toHaveBeenCalledWith(
      'how routing',
      undefined,
      expect.objectContaining({ mode: 'focused' }),
    );
    const body = json() as Record<string, unknown>;
    const chunk = (body.chunks as Array<Record<string, unknown>>)[0];
    expect(chunk).toMatchObject({
      id: 'c1',
      tier: 'hot',
      compressedFrom: 'c0',
      retrievalSources: ['structural'],
      retrievalReasons: ['exact-identifier'],
    });
    expect(chunk.retrievalScores).toMatchObject({ final: 0.9 });
    expect(body).toMatchObject({ omittedCount: 1, droppedCount: 1, compressedCount: 1 });
    expect(body.compressedSummaries).toEqual([{ originalChunkId: 'c0', tokensEstimate: 2 }]);
  });

  it('rejects /api/retrieve without a query with 400', async () => {
    const { status, json } = await call(
      createWebRequestHandler(stubPipeline()),
      'GET',
      '/api/retrieve',
    );
    expect(status).toBe(400);
    expect(json()).toEqual({ error: 'Missing query parameter' });
  });

  it('rejects /api/retrieve with an invalid mode with 400', async () => {
    const { status, json } = await call(
      createWebRequestHandler(stubPipeline()),
      'GET',
      '/api/retrieve?query=x&mode=bogus',
    );
    expect(status).toBe(400);
    expect(json()).toEqual({ error: 'mode must be one of: focused, broad, exhaustive' });
  });

  it('rejects /api/retrieve with an invalid strategy with 400', async () => {
    const { status, json } = await call(
      createWebRequestHandler(stubPipeline()),
      'GET',
      '/api/retrieve?query=x&strategy=bogus',
    );
    expect(status).toBe(400);
    expect(json()).toEqual({ error: expect.stringContaining('strategy must be one of') });
  });

  it('rejects /api/retrieve with non-integer maxTokens or topK with 400', async () => {
    const maxTokens = await call(
      createWebRequestHandler(stubPipeline()),
      'GET',
      '/api/retrieve?query=x&maxTokens=abc',
    );
    expect(maxTokens.status).toBe(400);
    expect(maxTokens.json()).toEqual({ error: 'maxTokens must be a positive integer' });

    const topK = await call(
      createWebRequestHandler(stubPipeline()),
      'GET',
      '/api/retrieve?query=x&topK=abc',
    );
    expect(topK.status).toBe(400);
    expect(topK.json()).toEqual({ error: 'topK must be a positive integer' });
  });

  it('rejects a negative maxHops but accepts maxHops=0 at /api/retrieve', async () => {
    const blocked = await call(
      createWebRequestHandler(stubPipeline()),
      'GET',
      '/api/retrieve?query=x&maxHops=-1',
    );
    expect(blocked.status).toBe(400);
    expect(blocked.json()).toEqual({ error: 'maxHops must be a non-negative integer' });

    const allowed = await call(
      createWebRequestHandler(stubPipeline()),
      'GET',
      '/api/retrieve?query=x&maxHops=0',
    );
    expect(allowed.status).toBe(200);
  });

  it('returns 404 for an unknown path', async () => {
    const { status, json } = await call(
      createWebRequestHandler(stubPipeline()),
      'GET',
      '/api/unknown',
    );
    expect(status).toBe(404);
    expect(json()).toEqual({ error: 'Not found' });
  });

  it('returns 405 for non-GET methods', async () => {
    const { status, json } = await call(
      createWebRequestHandler(stubPipeline()),
      'POST',
      '/api/chunks',
    );
    expect(status).toBe(405);
    expect(json()).toEqual({ error: 'Method not allowed' });
  });

  it('returns 500 when the pipeline throws', async () => {
    const pipeline = stubPipeline();
    (pipeline as unknown as { getAllChunks: () => never }).getAllChunks = vi.fn(() => {
      throw new Error('boom');
    });
    const { status, json } = await call(createWebRequestHandler(pipeline), 'GET', '/api/chunks');
    expect(status).toBe(500);
    expect(json()).toEqual({ error: 'boom' });
  });
});
