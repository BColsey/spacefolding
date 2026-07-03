import { describe, expect, it, vi } from 'vitest';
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
  await handler({ method, url }, res as never);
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
    retrieve: vi.fn(async () => ({
      chunks: [],
      retrieval: [],
      tiers: new Map(),
      totalTokens: 0,
      budget: 1000,
      hardBudget: 2000,
      targetBudget: 1000,
      utilization: 0,
      omitted: [],
      dropped: [],
      compressed: [],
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

  it('retrieves context at /api/retrieve with a valid query and mode', async () => {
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
    expect(json()).toMatchObject({ chunks: [], totalTokens: 0 });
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

  it('rejects /api/retrieve with a non-integer maxTokens with 400', async () => {
    const { status, json } = await call(
      createWebRequestHandler(stubPipeline()),
      'GET',
      '/api/retrieve?query=x&maxTokens=abc',
    );
    expect(status).toBe(400);
    expect(json()).toEqual({ error: 'maxTokens must be a positive integer' });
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
