import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { PipelineOrchestrator } from '../pipeline/orchestrator.js';
import type { RetrievalMode, RetrievalStrategy } from '../types/index.js';
import { RETRIEVAL_MODES, RETRIEVAL_STRATEGIES } from '../types/index.js';
import { originalChunkId } from '../core/budget.js';
import { BRIEF_TOKENS, formatBriefReply, formatContextPack } from '../core/context-pack.js';
import { createIngestPolicy } from '../security/ingest-policy.js';
import { owningProjectRoot } from '../core/watch-paths.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { assertHttpBinding, httpPolicyOptions, validateHttpRequest, type HttpPolicyOptions } from '../security/http-policy.js';

const MAX_TASK_TEXT_LENGTH = 10_000;
const MAX_CHUNK_IDS = 1_000;

const VALID_STRATEGIES: readonly string[] = RETRIEVAL_STRATEGIES;
const VALID_MODES: readonly string[] = RETRIEVAL_MODES;
const VALID_RETRIEVE_FORMATS = ['json', 'pack'] as const;
const VALID_RESPONSE_FORMATS = ['concise', 'detailed'] as const;
const VALID_GRAPH_OPERATIONS = ['add', 'remove'] as const;
const VALID_DEPENDENCY_TYPES = ['references', 'defines', 'summarizes', 'overrides', 'contains'] as const;
/** The 9-value chunk-type enum shared by the canonical `ingest` schema and validateArgs. */
const VALID_INGEST_TYPES = ['fact', 'constraint', 'instruction', 'code', 'log', 'background', 'summary', 'diff', 'reference'] as const;
/** The 3-value ingest mode enum shared by the canonical `ingest` schema and validateArgs. */
const VALID_INGEST_MODES = ['auto', 'project', 'directory'] as const;

// ---- Shared input schemas (single-source-of-truth) -------------------------
// retrieve_context has ONE canonical schema. The legacy alias entry in
// TOOL_DEFINITIONS references this same object so the two definitions cannot
// drift.

const MAX_TOKENS_DESCRIPTION = 'Leave unset for a short reply of at most 8,000 characters. Set it to get more code. Above about 8,000 tokens, Claude Code saves the reply to a file instead of showing it.';

const RETRIEVE_CONTEXT_INPUT_SCHEMA = {
  type: 'object' as const,
  properties: {
    query: {
      type: 'string',
      description: 'Search query describing what context you need',
    },
    maxTokens: {
      type: 'number',
      description: MAX_TOKENS_DESCRIPTION,
    },
    strategy: {
      type: 'string',
      enum: RETRIEVAL_STRATEGIES,
      description: 'Retrieval strategy (default: structural when code symbols are indexed, otherwise adaptive based on embedding provider)',
    },
    mode: {
      type: 'string',
      enum: RETRIEVAL_MODES,
      description: 'Selection mode: focused returns compact high-confidence context, broad returns more coverage, exhaustive preserves legacy breadth',
    },
    topK: {
      type: 'number',
      description: 'Max retrieval candidates before selection and token budgeting (default: adaptive by query intent)',
    },
    returnLimit: {
      type: 'number',
      description: 'Max scored candidates to consider after retrieval and before token budgeting',
    },
    maxHops: {
      type: 'number',
      description: 'Max dependency graph traversal hops (default: 1 for graph strategy, 0 otherwise; graph traversal is disabled unless requested)',
    },
    format: {
      type: 'string',
      enum: VALID_RETRIEVE_FORMATS,
      description: 'pack (default) returns Markdown: the matching files in rank order, then code. json returns every field, for programs',
    },
    response_format: {
      type: 'string',
      enum: VALID_RESPONSE_FORMATS,
      description: 'With format json: detailed (default) includes scores and diagnostics; concise returns only id, path, type, text, tier and name per chunk.',
    },
  },
  required: ['query'],
};

export const TOOL_DEFINITIONS = [
  {
    name: 'score_context',
    description: 'Score and route context chunks into hot/warm/cold tiers for a given task',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object' as const,
      properties: {
        task: {
          type: 'object' as const,
          properties: {
            text: { type: 'string', description: 'The task description' },
            type: { type: 'string', description: 'Optional task type' },
            priority: { type: 'string', description: 'Optional priority' },
          },
          required: ['text'],
        },
        chunkIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional subset of chunk IDs to score',
        },
        maxTokens: {
          type: 'number',
          description: 'Max token budget for hot tier',
        },
      },
      required: ['task'],
    },
  },
  {
    name: 'compress_context',
    description: 'Compress warm-context chunks into a structured summary',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object' as const,
      properties: {
        task: {
          type: 'object' as const,
          properties: {
            text: { type: 'string' },
            type: { type: 'string' },
            priority: { type: 'string' },
          },
          required: ['text'],
        },
        chunkIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Chunk IDs to compress',
        },
      },
      required: ['task', 'chunkIds'],
    },
  },
  {
    name: 'update_context_graph',
    description: 'Add or remove dependency links in the context graph',
    annotations: { destructiveHint: true },
    inputSchema: {
      type: 'object' as const,
      properties: {
        chunkId: { type: 'string', description: 'The primary chunk ID' },
        operation: {
          type: 'string',
          enum: ['add', 'remove'],
          description: 'Whether to add or remove links',
        },
        dependencies: {
          type: 'array',
          items: {
            type: 'object' as const,
            properties: {
              fromId: { type: 'string' },
              toId: { type: 'string' },
              type: {
                type: 'string',
                enum: ['references', 'defines', 'summarizes', 'overrides', 'contains'],
              },
              weight: { type: 'number' },
            },
            required: ['fromId', 'toId', 'type'],
          },
        },
      },
      required: ['chunkId', 'operation', 'dependencies'],
    },
  },
  {
    name: 'explain_routing',
    description: 'Explain why context chunks were routed to hot/warm/cold for a given task',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object' as const,
      properties: {
        task: {
          type: 'object' as const,
          properties: {
            text: { type: 'string' },
            type: { type: 'string' },
            priority: { type: 'string' },
          },
          required: ['text'],
        },
        chunkId: {
          type: 'string',
          description: 'Optional specific chunk to explain',
        },
      },
      required: ['task'],
    },
  },
  {
    name: 'retrieve_context',
    description: 'Retrieve relevant context using focused structural/vector/text search with automatic budget control',
    annotations: { readOnlyHint: true },
    inputSchema: RETRIEVE_CONTEXT_INPUT_SCHEMA,
  },
  {
    name: 'iterative_retrieve',
    description: 'Multi-round iterative retrieval: retrieves context, expands query from results, re-retrieves for broader coverage',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object' as const,
      properties: {
        query: {
          type: 'string',
          description: 'Initial search query',
        },
        maxTokens: {
          type: 'number',
          description: 'Maximum total token budget across all rounds (default: 100000)',
        },
        rounds: {
          type: 'number',
          description: 'Number of retrieval iterations (default: 2)',
        },
        strategy: {
          type: 'string',
          enum: RETRIEVAL_STRATEGIES,
          description: 'Retrieval strategy per round (default: structural when code symbols are indexed, otherwise adaptive)',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'ingest_project',
    description: 'Ingest a project with source code plus README, docs, env examples, config files, and agent instructions',
    annotations: { destructiveHint: true },
    inputSchema: {
      type: 'object' as const,
      properties: {
        path: {
          type: 'string',
          description: 'Absolute path to project directory to ingest',
        },
        includeDocs: {
          type: 'boolean',
          description: 'Include docs/**/*.md and README files (default: true)',
        },
        includeTests: {
          type: 'boolean',
          description: 'Include test/spec files and test directories (default: false)',
        },
        includeBenchmarks: {
          type: 'boolean',
          description: 'Include benchmark directories (default: false)',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'ingest_directory',
    description: 'Ingest all files in a directory tree. Skips node_modules, .git, dist, and binary files.',
    annotations: { destructiveHint: true },
    inputSchema: {
      type: 'object' as const,
      properties: {
        path: {
          type: 'string',
          description: 'Absolute path to directory to ingest',
        },
        type: {
          type: 'string',
          description: 'Optional chunk type override for all files',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'list_context',
    description: 'Show what context has been ingested: chunk counts, token totals, per-file breakdown',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object' as const,
      properties: {},
    },
  },
  {
    name: 'delete_context',
    description: 'Delete specific context chunks by ID',
    annotations: { destructiveHint: true },
    inputSchema: {
      type: 'object' as const,
      properties: {
        chunkIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Chunk IDs to delete',
        },
      },
      required: ['chunkIds'],
    },
  },
];

/**
 * Canonical tool surface — what ListTools advertises to agents.
 *
 * Goal: a token-cheap surface (3 tools) instead of the historical 12. The 10
 * names in TOOL_DEFINITIONS are kept for backward compatibility: each remains
 * callable via CallTool through its own dedicated handler (output shapes
 * preserved); only the 3 canonical tools are advertised in ListTools.
 *
 * Canonical tools:
 *  - retrieve_context: focused retrieval.
 *  - ingest: unified ingest (project | directory | auto).
 *  - get_context_for_task: composite (ensure-ingested -> retrieve -> pack).
 */
export const CANONICAL_TOOL_DEFINITIONS = [
  // 1. retrieve_context (canonical copy; mirrors the alias in TOOL_DEFINITIONS).
  {
    name: 'retrieve_context',
    description: 'Search the indexed code with a question or a description. Returns the matching files in rank order and code from the best matches.',
    annotations: { readOnlyHint: true },
    inputSchema: RETRIEVE_CONTEXT_INPUT_SCHEMA,
  },
  // 2. ingest (unified).
  {
    name: 'ingest',
    description: 'Index a project or directory. By default (mode=auto) a path with a project marker such as package.json or .git is indexed as a project, any other path as a plain directory. Use mode=project|directory to be explicit. The path must be inside the server working directory or SF_INGEST_ROOTS.',
    annotations: { destructiveHint: true },
    inputSchema: {
      type: 'object' as const,
      properties: {
        mode: {
          type: 'string',
          enum: VALID_INGEST_MODES,
          description: 'Ingest mode (default: auto). project: source, docs, config and agent instructions. directory: every text file that no ignore rule matches, outside node_modules, .git, dist, .next and .cache.',
        },
        path: {
          type: 'string',
          description: 'Absolute path to ingest. Must be inside the server working directory or SF_INGEST_ROOTS.',
        },
        type: {
          type: 'string',
          enum: VALID_INGEST_TYPES,
          description: 'directory mode: optional chunk type for all files except agent rule files such as CLAUDE.md',
        },
        includeDocs: { type: 'boolean', description: 'project mode: include docs/**/*.md and README files (default: true)' },
        includeTests: { type: 'boolean', description: 'project mode: include test/spec files and test directories (default: false)' },
        includeBenchmarks: { type: 'boolean', description: 'project mode: include benchmark directories (default: false)' },
      },
      required: ['path'],
    },
  },
  // 3. get_context_for_task (composite).
  {
    name: 'get_context_for_task',
    description: 'Find the code a task is about. Returns the matching files in rank order and code from the best matches. If nothing is indexed yet, pass rootPath to index that project first.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object' as const,
      properties: {
        task: {
          type: 'string',
          description: 'The task to gather context for (used as the retrieval query).',
        },
        rootPath: {
          type: 'string',
          description: 'Optional project root to ingest first if the index is empty. Must be inside the server working directory or SF_INGEST_ROOTS.',
        },
        maxTokens: {
          type: 'number',
          description: MAX_TOKENS_DESCRIPTION,
        },
        strategy: {
          type: 'string',
          enum: RETRIEVAL_STRATEGIES,
          description: 'Retrieval strategy pass-through (default: structural when code symbols are indexed, otherwise adaptive).',
        },
        mode: {
          type: 'string',
          enum: RETRIEVAL_MODES,
          description: 'Selection mode pass-through.',
        },
        topK: {
          type: 'number',
          description: 'Max retrieval candidates before selection and token budgeting (default: adaptive by query intent).',
        },
        returnLimit: {
          type: 'number',
          description: 'Max scored candidates to consider after retrieval and before token budgeting.',
        },
        maxHops: {
          type: 'number',
          description: 'Max dependency graph traversal hops (default: 1 for graph strategy, 0 otherwise; graph traversal is disabled unless requested).',
        },
      },
      required: ['task'],
    },
  },
];

/**
 * Canonical names advertised by ListTools.
 */
export const CANONICAL_TOOL_NAMES = new Set(
  CANONICAL_TOOL_DEFINITIONS.map((tool) => tool.name)
);

/**
 * Gate set for CallTool: the union of canonical names AND all legacy aliases.
 * Every name in either list is callable (backward compatibility invariant).
 */
const TOOL_NAMES = new Set([
  ...CANONICAL_TOOL_NAMES,
  ...TOOL_DEFINITIONS.map((tool) => tool.name),
]);

// Legacy tool names are NOT folded through the canonical handlers. Each one
// keeps its OWN dedicated `case` branch in the dispatch switch below, so its
// exact output shape (and any pre-D4 behavior clients may depend on) is
// preserved byte-for-byte. They remain callable via CallTool (all are in the
// TOOL_NAMES union); they are simply no longer ADVERTISED in ListTools, which
// only surfaces the 3 canonical tools.

/** Claude Code shows this to the model at session start, and Codex reads the first 512 characters. */
export const INSTRUCTIONS =
  'Spacefolding searches an index of this project: TypeScript, JavaScript, Python, Rust, Go and Java source, docs and config. '
  + 'Use get_context_for_task when you do not know where to look, for example: which files does this issue touch, how does this feature work, where is this behaviour implemented. '
  + 'It returns the files to read and code from the best matches. '
  + 'For an exact name, string or path, plain text search is faster. '
  + 'The index can lag behind the disk, so read a file before you edit it.';

export function createMCPServer(pipeline: PipelineOrchestrator): Server {
  // Trust boundary: confine ingest paths to the configured roots (cwd +
  // SF_INGEST_ROOTS). Without this an agent could ingest arbitrary absolute
  // paths (e.g. ~/.ssh). See src/security/ingest-policy.ts.
  const ingestPolicy = createIngestPolicy();
  const server = new Server(
    { name: 'spacefolding', version: '0.1.0' },
    // Replies are text only: a client that sees structuredContent, such as Claude
    // Code, shows the model that instead of the text with the code.
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS }
  );

  // ListTools advertises ONLY the canonical surface. Legacy names stay callable
  // via CallTool (see TOOL_NAMES union + their dedicated `case` branches), they
  // are simply not advertised — keeping the advertised token cost low.
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: CANONICAL_TOOL_DEFINITIONS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    if (!TOOL_NAMES.has(name)) {
      return errorResponse(`Unknown tool: ${name}`);
    }

    const validationError = validateArgs(args as Record<string, unknown> | undefined, name);
    if (validationError) {
      return errorResponse(validationError);
    }

    try {
      switch (name) {
        case 'score_context': {
          const chunkIds = (args!.chunkIds as string[] | undefined)?.slice(0, MAX_CHUNK_IDS);
          const allowedChunkIds = chunkIds ? new Set(chunkIds) : undefined;
          const result = await pipeline.processContext(
            {
              ...(args!.task as { text: string; type?: string; priority?: string }),
              maxTokens: args!.maxTokens as number | undefined,
            } as { text: string; type?: string; priority?: string; maxTokens?: number },
            undefined,
            { chunkIds }
          );
          if (!allowedChunkIds) {
            return jsonResponse(result);
          }
          return jsonResponse({
            ...result,
            hot: result.hot.filter((id) => allowedChunkIds.has(id)),
            warm: result.warm.filter((id) => allowedChunkIds.has(id)),
            cold: result.cold.filter((id) => allowedChunkIds.has(id)),
            scores: Object.fromEntries(
              Object.entries(result.scores).filter(([chunkId]) => allowedChunkIds.has(chunkId))
            ),
            reasons: Object.fromEntries(
              Object.entries(result.reasons).filter(([chunkId]) => allowedChunkIds.has(chunkId))
            ),
          });
        }

        case 'compress_context': {
          const chunkIds = ((args!.chunkIds as string[]) ?? []).slice(0, MAX_CHUNK_IDS);
          const compression = await pipeline.compressChunks(
            args!.task as { text: string; type?: string; priority?: string },
            pipeline.getSelectedChunks(chunkIds)
          );
          return jsonResponse(compression);
        }

        case 'update_context_graph': {
          const deps = (args!.dependencies as Array<{
            fromId: string;
            toId: string;
            type: string;
            weight?: number;
          }>) ?? [];
          const links = deps.map((dependency) => ({
            fromId: dependency.fromId,
            toId: dependency.toId,
            type: dependency.type as 'references' | 'defines' | 'summarizes' | 'overrides' | 'contains',
            weight: dependency.weight ?? 0.5,
          }));
          if ((args!.operation as string) === 'add') {
            pipeline.addDependencies(links);
          } else {
            pipeline.removeDependencies(links);
          }
          return jsonResponse({ links: pipeline.getDependencies(args!.chunkId as string) });
        }

        case 'explain_routing': {
          const result = await pipeline.explainRouting(
            args!.task as { text: string; type?: string; priority?: string },
            args!.chunkId as string | undefined
          );
          return jsonResponse(result);
        }

        case 'retrieve_context': {
          const query = args!.query as string;
          if (pipeline.getChunkCount() === 0) {
            return jsonResponse(emptyIndexHint());
          }
          if (args!.format !== 'json') return contextReply(pipeline, query, args!);
          const result = await pipeline.retrieve(query, args!.maxTokens as number | undefined, retrievalOptions(args!));
          const entries = describeChunks(result, pipeline);
          return jsonResponse(args!.response_format === 'concise'
            ? buildConciseText(result, entries) : buildRetrieveResponseBody(result, entries));
        }

        case 'iterative_retrieve': {
          const query = args!.query as string;
          if (pipeline.getChunkCount() === 0) {
            return jsonResponse(emptyIndexHint());
          }
          const maxTokens = (args!.maxTokens as number | undefined) ?? 100_000;
          const rounds = (args!.rounds as number | undefined) ?? 2;
          const strategy = args!.strategy as RetrievalStrategy | undefined;

          const result = await pipeline.iterativeRetrieve(query, rounds, maxTokens, { strategy });
          return jsonResponse({
            rounds: result.rounds.map((r) => ({
              round: r.round,
              query: r.query,
              newChunkCount: r.newChunkCount,
              chunks: r.chunks.map((c) => ({
                id: c.id,
                type: c.type,
                text: c.text,
                path: c.path,
                tokensEstimate: c.tokensEstimate,
                tier: result.finalTiers.get(c.id) ?? 'warm',
              })),
            })),
            totalChunks: result.finalChunks.length,
            totalTokens: result.totalTokens,
            budget: result.budget,
          });
        }

        case 'ingest_project': {
          const dirPath = args!.path as string;
          if (typeof dirPath !== 'string' || dirPath.length === 0) {
            return errorResponse('path must be a non-empty string');
          }
          const ingestDenied = ingestPolicy.assertAllowed(dirPath);
          if (ingestDenied) {
            return errorResponse(ingestDenied);
          }
          const result = await pipeline.ingestProject(dirPath, {
            includeDocs: args!.includeDocs as boolean | undefined,
            includeTests: args!.includeTests as boolean | undefined,
            includeBenchmarks: args!.includeBenchmarks as boolean | undefined,
          });
          return jsonResponse(result);
        }

        case 'ingest_directory': {
          const dirPath = args!.path as string;
          if (typeof dirPath !== 'string' || dirPath.length === 0) {
            return errorResponse('path must be a non-empty string');
          }
          const ingestDenied = ingestPolicy.assertAllowed(dirPath);
          if (ingestDenied) {
            return errorResponse(ingestDenied);
          }
          const result = await pipeline.ingestDirectory(dirPath, args!.type as string | undefined, owningProjectRoot(dirPath, ingestPolicy.roots));
          return jsonResponse(result);
        }

        case 'list_context': {
          const stats = pipeline.getStats();
          return jsonResponse(stats);
        }

        case 'delete_context': {
          const chunkIds = ((args!.chunkIds as string[]) ?? []).slice(0, MAX_CHUNK_IDS);
          if (chunkIds.length === 0) {
            return errorResponse('chunkIds must be a non-empty array');
          }
          const deleted = pipeline.deleteChunks(chunkIds);
          return jsonResponse({ deleted });
        }

        // --- Canonical handlers (new in WS2.2 tool-surface collapse) ---

        case 'ingest': {
          const mode = (args!.mode as string | undefined) ?? 'auto';
          const pathArg = args!.path as string;
          const ingestDenied = ingestPolicy.assertAllowed(pathArg);
          if (ingestDenied) {
            return errorResponse(ingestDenied);
          }
          const looksLikeProject = mode === 'project'
            || (mode === 'auto' && hasProjectMarker(pathArg));
          if (looksLikeProject) {
            const result = await pipeline.ingestProject(pathArg, {
              includeDocs: args!.includeDocs as boolean | undefined,
              includeTests: args!.includeTests as boolean | undefined,
              includeBenchmarks: args!.includeBenchmarks as boolean | undefined,
            });
            return jsonResponse({ ...result, mode: 'project' });
          }
          const result = await pipeline.ingestDirectory(pathArg, args!.type as string | undefined, owningProjectRoot(pathArg, ingestPolicy.roots));
          return jsonResponse({ ...result, mode: 'directory' });
        }

        case 'get_context_for_task': {
          const task = args!.task as string;
          const rootPath = args!.rootPath as string | undefined;

          // Self-heal: if the index is empty, ingest first (only if a rootPath is
          // supplied AND it is within the allowed ingest roots). Never ingest
          // outside allowed roots.
          if (pipeline.getChunkCount() === 0) {
            if (typeof rootPath === 'string' && rootPath.length > 0) {
              const ingestDenied = ingestPolicy.assertAllowed(rootPath);
              if (ingestDenied) {
                return errorResponse(ingestDenied);
              }
              await pipeline.ingestProject(rootPath, {});
              // If ingest still left the index empty (e.g. empty dir), fall
              // through to the hint below rather than retrieving against 0.
              if (pipeline.getChunkCount() === 0) {
                return jsonResponse(emptyIndexHint());
              }
            } else {
              return jsonResponse(emptyIndexHint());
            }
          }

          return contextReply(pipeline, task, args!);
        }

        default:
          return errorResponse(`Unknown tool: ${name}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return errorResponse(message);
    }
  });

  return server;
}

function jsonResponse(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function textResponse(text: string) {
  return {
    content: [{ type: 'text' as const, text }],
  };
}

function errorResponse(message: string) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }],
    isError: true,
  };
}

function retrievalOptions(args: Record<string, unknown>) {
  return {
    strategy: args.strategy as RetrievalStrategy | undefined,
    mode: args.mode as RetrievalMode | undefined,
    topK: args.topK as number | undefined,
    returnLimit: args.returnLimit as number | undefined,
    maxHops: args.maxHops as number | undefined,
  };
}

/** Short by default, because a long reply costs more than it saves. Setting maxTokens asks for a full pack. */
async function contextReply(pipeline: PipelineOrchestrator, query: string, args: Record<string, unknown>) {
  const maxTokens = args.maxTokens as number | undefined;
  const result = await pipeline.retrieve(query, maxTokens ?? BRIEF_TOKENS, retrievalOptions(args));
  if (maxTokens !== undefined) return textResponse(formatContextPack({ query, ...result }));
  const rank = new Map(result.retrieval.map((r, index) => [r.chunkId, index]));
  const position = (chunk: { id: string }) => rank.get(chunk.id) ?? rank.size;
  // List every ranked file, also those whose code did not fit.
  const ranked = pipeline.getSelectedChunks([...rank.keys()]).sort((a, b) => position(a) - position(b));
  const files = new Set(ranked.flatMap(chunk => chunk.path ?? []));
  const chunks = result.chunks.map(chunk => ({ chunk, at: position({ id: originalChunkId(chunk) }) }))
    .sort((a, b) => a.at - b.at).map(({ chunk }) => chunk);
  return textResponse(formatBriefReply([...files], chunks));
}

function describeChunks(result: RetrieveResult, pipeline: PipelineOrchestrator) {
  const byId = new Map(result.retrieval.map(r => [r.chunkId, r]));
  return result.chunks.map(chunk => {
    const sourceId = originalChunkId(chunk);
    const symbols = pipeline.getSymbolsForChunk(sourceId);
    // The first declaration in an oversized chunk can be outside its excerpt.
    const symbol = sourceId === chunk.id ? symbols[0]
      : symbols.find(s => s.signature && chunk.text.includes(s.signature));
    const location = chunk.path ?? chunk.source;
    const name = symbol ? `${location}:${symbol.name}` : location || chunk.type;
    return { chunk, retrieval: byId.get(sourceId), name, tier: result.tiers.get(chunk.id) ?? 'warm' };
  });
}

type RetrieveEntries = ReturnType<typeof describeChunks>;

function buildConciseText(result: RetrieveResult, entries: RetrieveEntries): unknown {
  return {
    chunks: entries.map(({ chunk: c, tier, name }) => ({
      id: c.id,
      path: c.path,
      type: c.type,
      text: c.text,
      tier,
      name,
    })),
    totalTokens: result.totalTokens,
    budget: result.budget,
    hardBudget: result.hardBudget,
    utilization: result.utilization,
  };
}

/**
 * The shape returned by `pipeline.retrieve(...)`. Declared once here (derived
 * from the orchestrator method so it cannot drift).
 */
type RetrieveResult = Awaited<ReturnType<PipelineOrchestrator['retrieve']>>;

/** The full JSON reply of retrieve_context: every chunk plus retrieval diagnostics. */
function buildRetrieveResponseBody(result: RetrieveResult, entries: RetrieveEntries) {
  return {
    chunks: entries.map(({ chunk: c, tier, retrieval }) => ({
      id: c.id,
      type: c.type,
      text: c.text,
      path: c.path,
      tokensEstimate: c.tokensEstimate,
      tier,
      compressedFrom: c.metadata?.compressedFrom ?? undefined,
      retrievalSources: retrieval?.sources ?? [],
      retrievalScores: retrieval?.sourceScores,
      retrievalReasons: retrieval?.reasons ?? [],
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
  };
}

/**
 * Conservative heuristic used by the unified `ingest` tool in auto mode to
 * decide whether a directory should be ingested as a project (with docs/agent
 * instructions/context files) or as a plain directory tree. Only consulted in
 * auto mode; explicit mode=project|directory always wins.
 */
function hasProjectMarker(dirPath: string): boolean {
  // A directory containing any of these is treated as a project root. Note this
  // intentionally includes CLAUDE.md and similar agent-instruction files: a dir
  // that carries agent instructions is a project root, not a plain data tree.
  const markers = [
    'package.json',
    '.git',
    'pyproject.toml',
    'Cargo.toml',
    'go.mod',
    'pom.xml',
    'tsconfig.json',
    'CLAUDE.md',
  ];
  return markers.some((marker) => existsSync(join(dirPath, marker)));
}

/**
 * Self-healing response returned when an agent retrieves against an empty index.
 * Replaces the bare empty envelope with an actionable hint, so the agent learns
 * to ingest first instead of treating silence as "nothing matched".
 *
 * The hint names the canonical `ingest` tool (the only ingest tool an agent
 * sees post-collapse), since ListTools advertises just the 3 canonical tools.
 */
function emptyIndexHint() {
  return {
    hint:
      'The Spacefolding index is empty — no context has been ingested yet. Call the ingest tool with a project or directory path to index a codebase first; retrieve_context / get_context_for_task will then return relevant chunks.',
    empty: true,
    suggestedTools: ['ingest'],
    chunks: [] as unknown[],
  };
}

export function validateArgs(args: Record<string, unknown> | undefined, toolName?: string): string | undefined {
  if (!args) {
    if (!toolName) {
      return 'Missing tool arguments';
    }
    args = {};
  }

  if (toolName === 'retrieve_context' || toolName === 'iterative_retrieve') {
    if (typeof args.query !== 'string' || args.query.trim().length === 0) {
      return 'query must be a non-empty string';
    }
  }

  if (toolName === 'retrieve_context' && args.format !== undefined) {
    if (!VALID_RETRIEVE_FORMATS.includes(args.format as typeof VALID_RETRIEVE_FORMATS[number])) {
      return `format must be one of: ${VALID_RETRIEVE_FORMATS.join(', ')}`;
    }
  }

  if (toolName === 'retrieve_context' && args.response_format !== undefined) {
    if (!VALID_RESPONSE_FORMATS.includes(args.response_format as typeof VALID_RESPONSE_FORMATS[number])) {
      return `response_format must be one of: ${VALID_RESPONSE_FORMATS.join(', ')}`;
    }
  }

  if (
    toolName === 'score_context' ||
    toolName === 'compress_context' ||
    toolName === 'explain_routing'
  ) {
    if (!args.task || typeof args.task !== 'object') {
      return 'task must be an object with text string';
    }
  }

  // Ignoring old note arguments would report success, and their `type` would relabel every file under `path`.
  if (toolName === 'ingest' && (args.content || args.text)) {
    return 'ingest indexes files and no longer stores text. Remove content, text and the type meant for them';
  }

  if (toolName === 'ingest' || toolName === 'ingest_project' || toolName === 'ingest_directory') {
    if (typeof args.path !== 'string' || args.path.trim().length === 0) {
      return 'path must be a non-empty string';
    }
  }

  // Canonical tools (WS2.2).
  if (toolName === 'ingest') {
    if (args.mode !== undefined && !VALID_INGEST_MODES.includes(args.mode as typeof VALID_INGEST_MODES[number])) {
      return `mode must be one of: ${VALID_INGEST_MODES.join(', ')}`;
    }
    if (args.type !== undefined && !VALID_INGEST_TYPES.includes(args.type as typeof VALID_INGEST_TYPES[number])) {
      return `type must be one of: ${VALID_INGEST_TYPES.join(', ')}`;
    }
  }

  if (toolName === 'get_context_for_task') {
    if (typeof args.task !== 'string' || args.task.trim().length === 0) {
      return 'task must be a non-empty string';
    }
    if (args.task.length > MAX_TASK_TEXT_LENGTH) {
      return `task exceeds ${MAX_TASK_TEXT_LENGTH} characters`;
    }
  }

  if (toolName === 'compress_context' || toolName === 'delete_context') {
    if (!Array.isArray(args.chunkIds) || args.chunkIds.length === 0) {
      return 'chunkIds must be a non-empty array';
    }
  }

  if (toolName === 'update_context_graph') {
    if (typeof args.chunkId !== 'string' || args.chunkId.trim().length === 0) {
      return 'chunkId must be a non-empty string';
    }
    if (!VALID_GRAPH_OPERATIONS.includes(args.operation as typeof VALID_GRAPH_OPERATIONS[number])) {
      return `operation must be one of: ${VALID_GRAPH_OPERATIONS.join(', ')}`;
    }
    if (!Array.isArray(args.dependencies) || args.dependencies.length === 0) {
      return 'dependencies must be a non-empty array';
    }
    for (const [index, dependency] of args.dependencies.entries()) {
      if (!dependency || typeof dependency !== 'object' || Array.isArray(dependency)) {
        return `dependencies[${index}] must be an object`;
      }
      const link = dependency as Record<string, unknown>;
      if (typeof link.fromId !== 'string' || link.fromId.trim().length === 0) {
        return `dependencies[${index}].fromId must be a non-empty string`;
      }
      if (typeof link.toId !== 'string' || link.toId.trim().length === 0) {
        return `dependencies[${index}].toId must be a non-empty string`;
      }
      if (!VALID_DEPENDENCY_TYPES.includes(link.type as typeof VALID_DEPENDENCY_TYPES[number])) {
        return `dependencies[${index}].type must be one of: ${VALID_DEPENDENCY_TYPES.join(', ')}`;
      }
      if (link.weight !== undefined && (typeof link.weight !== 'number' || !Number.isFinite(link.weight))) {
        return `dependencies[${index}].weight must be a finite number`;
      }
    }
  }

  if (args.query !== undefined) {
    if (typeof args.query !== 'string' || args.query.trim().length === 0) {
      return 'query must be a non-empty string';
    }
  }

  const task = args.task;
  if (task && typeof task === 'object') {
    const taskText = (task as { text?: unknown }).text;
    if (typeof taskText !== 'string') {
      return 'task.text must be a string';
    }
    if (taskText.length > MAX_TASK_TEXT_LENGTH) {
      return `task.text exceeds ${MAX_TASK_TEXT_LENGTH} characters`;
    }
  }

  if (typeof args.path === 'string' && args.path.length > 4096) {
    return `path exceeds 4096 characters`;
  }

  if (args.chunkIds !== undefined) {
    if (!Array.isArray(args.chunkIds)) {
      return 'chunkIds must be an array';
    }
    if (args.chunkIds.length > MAX_CHUNK_IDS) {
      return `chunkIds exceeds ${MAX_CHUNK_IDS} entries`;
    }
    if (!args.chunkIds.every((chunkId) => typeof chunkId === 'string' && chunkId.length > 0)) {
      return 'chunkIds must contain non-empty strings';
    }
  }

  if (args.maxTokens !== undefined) {
    if (
      typeof args.maxTokens !== 'number' ||
      !Number.isSafeInteger(args.maxTokens) ||
      args.maxTokens <= 0
    ) {
      return 'maxTokens must be a positive integer';
    }
  }

  for (const key of ['topK', 'returnLimit'] as const) {
    if (args[key] !== undefined) {
      if (typeof args[key] !== 'number' || !Number.isSafeInteger(args[key]) || args[key] <= 0) {
        return `${key} must be a positive integer`;
      }
    }
  }

  if (args.rounds !== undefined) {
    if (typeof args.rounds !== 'number' || !Number.isSafeInteger(args.rounds) || args.rounds <= 0) {
      return 'rounds must be a positive integer';
    }
  }

  if (args.maxHops !== undefined) {
    if (typeof args.maxHops !== 'number' || !Number.isSafeInteger(args.maxHops) || args.maxHops < 0) {
      return 'maxHops must be a non-negative integer';
    }
  }

  if (args.strategy !== undefined) {
    if (!VALID_STRATEGIES.includes(args.strategy as string)) {
      return `strategy must be one of: ${VALID_STRATEGIES.join(', ')}`;
    }
  }

  if (args.mode !== undefined && toolName !== 'ingest') {
    // Note: `ingest` has its own `mode` param (auto/project/directory),
    // validated above against VALID_INGEST_MODES. The retrieval-mode enum here
    // applies to retrieve_context / iterative_retrieve / get_context_for_task.
    if (!VALID_MODES.includes(args.mode as string)) {
      return `mode must be one of: ${VALID_MODES.join(', ')}`;
    }
  }

  return undefined;
}

export async function startSSEServer(
  pipeline: PipelineOrchestrator,
  options: HttpPolicyOptions & { port?: number; host?: string } = {},
): Promise<import('node:http').Server> {
  const [{ createServer: createHttpServer }, { SSEServerTransport }] = await Promise.all([
    import('node:http'), import('@modelcontextprotocol/sdk/server/sse.js'),
  ]);
  const host = options.host ?? process.env.SSE_HOST ?? '127.0.0.1';
  const policy = httpPolicyOptions(options);
  assertHttpBinding(host, policy);
  const transports = new Map<string, { transport: InstanceType<typeof SSEServerTransport>; server: Server }>();
  const httpServer = createHttpServer(async (req, res) => {
    const denied = validateHttpRequest(req.headers, policy);
    if (denied) { res.writeHead(denied.status).end(denied.error); return; }
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/sse') {
        const server = createMCPServer(pipeline);
        const transport = new SSEServerTransport('/messages', res);
        transports.set(transport.sessionId, { transport, server });
        transport.onclose = () => { transports.delete(transport.sessionId); };
        await server.connect(transport);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/messages') {
        const entry = transports.get(url.searchParams.get('sessionId') ?? '');
        if (!entry) { res.writeHead(404).end('Unknown SSE session'); return; }
        await entry.transport.handlePostMessage(req, res);
        return;
      }
      res.writeHead(404).end('Not found');
    } catch (error) {
      if (!res.headersSent) res.writeHead(500);
      res.end('SSE transport error');
      console.error('SSE transport error:', error);
    }
  });
  httpServer.on('close', () => {
    for (const { server } of transports.values()) void server.close().catch(error => console.error('SSE close failed:', error));
    transports.clear();
  });
  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(options.port ?? 3000, host, () => {
      httpServer.off('error', reject);
      resolve();
    });
  });
  return httpServer;
}

export async function startMCPServer(
  pipeline: PipelineOrchestrator,
  options?: { port?: number; transport?: 'stdio' | 'sse' },
): Promise<Server> {
  if (options?.transport === 'sse') {
    const httpServer = await startSSEServer(pipeline, options);
    const server = createMCPServer(pipeline);
    server.close = async () => {
      httpServer.closeAllConnections();
      await new Promise<void>((resolve, reject) => httpServer.close(error => error ? reject(error) : resolve()));
    };
    console.error('Spacefolding SSE server listening on', httpServer.address());
    return server;
  }
  const server = createMCPServer(pipeline);
  await server.connect(new StdioServerTransport());
  return server;
}
