import * as http from 'node:http';
import { assertHttpBinding, httpPolicyOptions, validateHttpRequest, type HttpPolicyOptions } from '../security/http-policy.js';
import type { PipelineOrchestrator } from '../pipeline/orchestrator.js';
import { originalChunkId } from '../core/budget.js';
import type { RetrievalResult } from '../core/retriever.js';
import type { RetrievalMode, RetrievalStrategy } from '../types/index.js';
import { RETRIEVAL_MODES, RETRIEVAL_STRATEGIES } from '../types/index.js';
import { PAGE } from './inspector.js';

interface WebRequest {
  headers?: http.IncomingHttpHeaders;
  method?: string;
  url?: string;
}

interface WebResponse {
  writeHead(status: number, headers: http.OutgoingHttpHeaders): void;
  end(data: string): void;
}

function sendJson(res: WebResponse, status: number, data: unknown, headers: http.OutgoingHttpHeaders = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
}

function sendHtml(res: WebResponse, html: string): void {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

function parseRetrievalMode(value: string | null): { mode?: RetrievalMode; error?: string } {
  if (value === null || value === '') return {};
  if (RETRIEVAL_MODES.includes(value as RetrievalMode)) {
    return { mode: value as RetrievalMode };
  }
  return { error: `mode must be one of: ${RETRIEVAL_MODES.join(', ')}` };
}

function parseRetrievalStrategy(value: string | null): { strategy?: RetrievalStrategy; error?: string } {
  if (value === null || value === '') return {};
  if (RETRIEVAL_STRATEGIES.includes(value as RetrievalStrategy)) {
    return { strategy: value as RetrievalStrategy };
  }
  return { error: `strategy must be one of: ${RETRIEVAL_STRATEGIES.join(', ')}` };
}

function parseIntegerParam(
  value: string | null,
  name: string,
  options: { allowZero?: boolean } = {}
): { value?: number; error?: string } {
  if (value === null || value === '') return {};
  if (!/^\d+$/.test(value)) {
    return { error: `${name} must be a ${options.allowZero ? 'non-negative' : 'positive'} integer` };
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || (!options.allowZero && parsed <= 0)) {
    return { error: `${name} must be a ${options.allowZero ? 'non-negative' : 'positive'} integer` };
  }
  return { value: parsed };
}

function retrievalDiagnosticsByChunkId(retrieval: RetrievalResult[]): Map<string, RetrievalResult> {
  return new Map(retrieval.map((result) => [result.chunkId, result]));
}

export function createWebRequestHandler(pipeline: PipelineOrchestrator, options: HttpPolicyOptions = {}) {
  const policy = httpPolicyOptions(options);
  return async (req: WebRequest, res: WebResponse): Promise<void> => {
    const denied = validateHttpRequest(req.headers ?? {}, policy);
    if (denied) {
      sendJson(res, denied.status, { error: denied.error }, denied.status === 401 ? { 'WWW-Authenticate': 'Basic realm="Spacefolding"' } : {});
      return;
    }
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }

      if (url.pathname === '/') {
        sendHtml(res, PAGE);
        return;
      }

      if (url.pathname === '/api/chunks') {
        sendJson(res, 200, pipeline.getAllChunks());
        return;
      }

      if (url.pathname === '/api/stats') {
        sendJson(res, 200, pipeline.getStats());
        return;
      }

      if (url.pathname === '/api/score') {
        const task = url.searchParams.get('task')?.trim();
        if (!task) {
          sendJson(res, 400, { error: 'Missing task query parameter' });
          return;
        }
        sendJson(res, 200, await pipeline.processContext({ text: task }));
        return;
      }

      if (url.pathname === '/api/dependencies') {
        const chunkId = url.searchParams.get('id')?.trim();
        if (!chunkId) {
          sendJson(res, 400, { error: 'Missing id query parameter' });
          return;
        }
        sendJson(res, 200, pipeline.getDependencies(chunkId));
        return;
      }

      if (url.pathname === '/api/retrieve') {
        const query = url.searchParams.get('query')?.trim();
        if (!query) {
          sendJson(res, 400, { error: 'Missing query parameter' });
          return;
        }
        const mode = parseRetrievalMode(url.searchParams.get('mode'));
        if (mode.error) {
          sendJson(res, 400, { error: mode.error });
          return;
        }
        const strategy = parseRetrievalStrategy(url.searchParams.get('strategy'));
        if (strategy.error) {
          sendJson(res, 400, { error: strategy.error });
          return;
        }
        const maxTokens = parseIntegerParam(url.searchParams.get('maxTokens'), 'maxTokens');
        if (maxTokens.error) {
          sendJson(res, 400, { error: maxTokens.error });
          return;
        }
        const topK = parseIntegerParam(url.searchParams.get('topK'), 'topK');
        if (topK.error) {
          sendJson(res, 400, { error: topK.error });
          return;
        }
        const returnLimit = parseIntegerParam(url.searchParams.get('returnLimit'), 'returnLimit');
        if (returnLimit.error) {
          sendJson(res, 400, { error: returnLimit.error });
          return;
        }
        const maxHops = parseIntegerParam(url.searchParams.get('maxHops'), 'maxHops', { allowZero: true });
        if (maxHops.error) {
          sendJson(res, 400, { error: maxHops.error });
          return;
        }

        const result = await pipeline.retrieve(query, maxTokens.value, {
          strategy: strategy.strategy,
          mode: mode.mode,
          topK: topK.value,
          returnLimit: returnLimit.value,
          maxHops: maxHops.value,
        });
        const retrievalByChunk = retrievalDiagnosticsByChunkId(result.retrieval);
        sendJson(res, 200, {
          chunks: result.chunks.map((c) => ({
            id: c.id,
            type: c.type,
            text: c.text,
            path: c.path,
            tokensEstimate: c.tokensEstimate,
            tier: result.tiers.get(c.id) ?? 'warm',
            compressedFrom: c.metadata?.compressedFrom ?? undefined,
            retrievalSources: retrievalByChunk.get(originalChunkId(c))?.sources ?? [],
            retrievalScores: retrievalByChunk.get(originalChunkId(c))?.sourceScores ?? undefined,
            retrievalReasons: retrievalByChunk.get(originalChunkId(c))?.reasons ?? [],
          })),
          totalTokens: result.totalTokens,
          budget: result.budget,
          hardBudget: result.hardBudget,
          targetBudget: result.targetBudget,
          utilization: result.utilization,
          omittedCount: result.omitted.length,
          omitted: result.omitted,
          droppedCount: result.dropped.length,
          dropped: result.dropped,
          compressedCount: result.compressed.length,
          compressedSummaries: result.compressed.map((c) => ({
            originalChunkId: c.chunkId,
            tokensEstimate: c.tokensEstimate,
          })),
          plan: result.plan,
          selectionPolicy: result.selectionPolicy,
        });
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (error) {
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  };
}

export function startWebServer(options: {
  port: number;
  host?: string;
  pipeline: PipelineOrchestrator;
} & HttpPolicyOptions): http.Server {
  const policy = httpPolicyOptions(options);
  assertHttpBinding(options.host ?? '127.0.0.1', policy);
  const handler = createWebRequestHandler(options.pipeline, policy);
  const server = http.createServer((req, res) => {
    void handler(req, res);
  });
  const host = options.host ?? '127.0.0.1';

  // Without an 'error' listener, an async listen failure (e.g. EADDRINUSE when
  // WEB_PORT is already taken) surfaces as an uncaught exception. When the web
  // inspector is embedded in the MCP server process, that crashes the whole
  // server. Log and disable the inspector instead of taking the host down.
  server.on('error', (error: NodeJS.ErrnoException) => {
    const detail = error.code === 'EADDRINUSE'
      ? `port ${options.port} is already in use`
      : error.message ?? String(error);
    process.stderr.write(`Web inspector disabled: ${detail}\n`);
  });

  server.listen(options.port, host);
  return server;
}
