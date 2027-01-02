import { Command } from 'commander';
import chalk from 'chalk';
import type { Server as HttpServer } from 'node:http';
import { SQLiteRepository } from '../storage/repository.js';
import { embeddingIdentity, PipelineOrchestrator } from '../pipeline/orchestrator.js';
import { ContextScorer } from '../core/scorer.js';
import { ContextRouter, DEFAULT_ROUTING_CONFIG } from '../core/router.js';
import { ContextIngester } from '../core/ingester.js';
import {
  enclosingRepository, hasLiteralBackslash, isPrivateFile, owningProjectRoot, projectRootFor, readTextFileForIngest, storagePathFor,
} from '../core/watch-paths.js';
import { estimateTokens } from '../providers/token-estimator.js';
import { DeterministicEmbeddingProvider } from '../providers/deterministic-embedding.js';
import { DeterministicCompressionProvider } from '../providers/deterministic-compression.js';
import { LocalCompressionProvider } from '../providers/local-compression.js';
import { LLMCompressionProvider } from '../providers/llm-compression.js';
import { LlmLinguaCompressionProvider, resolveLlmLinguaModel } from '../providers/llmlingua-compression.js';
import { SimpleDependencyAnalyzer } from '../providers/dependency-analyzer.js';
import { extractSymbols } from '../providers/symbol-extractor.js';
import { LocalEmbeddingProvider, downloadModel } from '../providers/local-embedding.js';
import { GpuEmbeddingProvider } from '../providers/gpu-embedding.js';
import { CrossEncoderRerankerProvider } from '../providers/cross-encoder-reranker.js';
import { DeterministicRerankerProvider } from '../providers/deterministic-reranker.js';
import { createIngestPolicy } from '../security/ingest-policy.js';
import { exportState, importState } from './commands/export-import.js';
import { lstatSync, readFileSync } from 'node:fs';
import { extname, relative } from 'node:path';
import { formatSourceScoreBreakdown } from '../core/retriever.js';
import { originalChunkId } from '../core/budget.js';
import { formatContextPack } from '../core/context-pack.js';
import type { EmbeddingProvider, EmbeddingQuality, RetrievalMode, RetrievalStrategy, RerankerProvider } from '../types/index.js';
import { RETRIEVAL_MODES, RETRIEVAL_STRATEGIES } from '../types/index.js';

type RerankerProviderName = 'cross-encoder' | 'deterministic' | 'none';
type RetrieveOutputFormat = 'summary' | 'pack';
const VALID_RETRIEVE_OUTPUT_FORMATS: RetrieveOutputFormat[] = ['summary', 'pack'];

interface EmbeddingProviderConfig {
  providerName: EmbeddingQuality;
  provider: EmbeddingProvider;
  model: string;
}

export interface ParsedRetrieveCommandOptions {
  query: string;
  maxTokens?: number;
  strategy?: RetrievalStrategy;
  mode?: RetrievalMode;
  topK?: number;
  returnLimit?: number;
  maxHops?: number;
  format: RetrieveOutputFormat;
}

function parseIntegerOption(
  value: unknown,
  flagName: string,
  options: { required?: boolean; allowZero?: boolean } = {}
): { value?: number; error?: string } {
  if (value === undefined || value === null || value === '') {
    return options.required ? { error: `${flagName} must be provided` } : {};
  }

  const text = String(value);
  if (!/^\d+$/.test(text)) {
    return { error: `${flagName} must be a ${options.allowZero ? 'non-negative' : 'positive'} integer` };
  }

  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || (!options.allowZero && parsed <= 0)) {
    return { error: `${flagName} must be a ${options.allowZero ? 'non-negative' : 'positive'} integer` };
  }

  return { value: parsed };
}

export function parseRetrieveCommandOptions(opts: Record<string, unknown>): {
  options?: ParsedRetrieveCommandOptions;
  error?: string;
} {
  const query = typeof opts.query === 'string' ? opts.query.trim() : '';
  if (!query) return { error: 'query must be a non-empty string' };

  const mode = opts.mode as RetrievalMode | undefined;
  if (mode && !RETRIEVAL_MODES.includes(mode)) {
    return { error: `Invalid mode "${mode}". Must be one of: ${RETRIEVAL_MODES.join(', ')}` };
  }

  const strategy = opts.strategy as RetrievalStrategy | undefined;
  if (strategy && !RETRIEVAL_STRATEGIES.includes(strategy)) {
    return { error: `Invalid strategy "${strategy}". Must be one of: ${RETRIEVAL_STRATEGIES.join(', ')}` };
  }

  const maxTokens = parseIntegerOption(opts.maxTokens, '--max-tokens');
  if (maxTokens.error) return { error: maxTokens.error };

  const topK = parseIntegerOption(opts.topK, '--top-k');
  if (topK.error) return { error: topK.error };

  const returnLimit = parseIntegerOption(opts.returnLimit, '--return-limit');
  if (returnLimit.error) return { error: returnLimit.error };

  const maxHops = parseIntegerOption(opts.maxHops, '--max-hops', { allowZero: true });
  if (maxHops.error) return { error: maxHops.error };

  const format = (opts.format ?? 'summary') as RetrieveOutputFormat;
  if (!VALID_RETRIEVE_OUTPUT_FORMATS.includes(format)) {
    return { error: `Invalid format "${format}". Must be one of: ${VALID_RETRIEVE_OUTPUT_FORMATS.join(', ')}` };
  }

  return {
    options: {
      query,
      maxTokens: maxTokens.value,
      strategy,
      mode,
      topK: topK.value,
      returnLimit: returnLimit.value,
      maxHops: maxHops.value,
      format,
    },
  };
}

function createCompressionProvider() {
  const provider = process.env.COMPRESSION_PROVIDER ?? 'deterministic';

  if (provider === 'llm') {
    const endpoint = process.env.LLM_COMPRESSION_ENDPOINT;
    const apiKey = process.env.LLM_COMPRESSION_API_KEY;
    const model = process.env.LLM_COMPRESSION_MODEL;
    if (!endpoint || !apiKey || !model) {
      console.error(
        chalk.yellow('Warning: COMPRESSION_PROVIDER=llm but missing LLM_COMPRESSION_ENDPOINT, LLM_COMPRESSION_API_KEY, or LLM_COMPRESSION_MODEL. Falling back to deterministic.')
      );
      return new DeterministicCompressionProvider();
    }
    return new LLMCompressionProvider({
      endpoint,
      apiKey,
      model,
      maxTokens: process.env.LLM_COMPRESSION_MAX_TOKENS
        ? parseInt(process.env.LLM_COMPRESSION_MAX_TOKENS, 10)
        : undefined,
      headers: process.env.LLM_COMPRESSION_HEADERS
        ? JSON.parse(process.env.LLM_COMPRESSION_HEADERS)
        : undefined,
    });
  }

  if (provider === 'local') {
    return new LocalCompressionProvider(process.env.COMPRESSION_MODEL ?? 'Xenova/bge-small-en-v1.5');
  }

  if (provider === 'llmlingua') {
    return new LlmLinguaCompressionProvider(
      resolveLlmLinguaModel(),
      process.env.PYTHON_PATH ?? 'python3',
      parseFloat(process.env.LLMLINGUA_RATE ?? '0.5'),
    );
  }

  return new DeterministicCompressionProvider();
}

export function getEmbeddingProviderName(): EmbeddingQuality {
  const provider = process.env.EMBEDDING_PROVIDER || 'local';
  if (provider === 'local' || provider === 'gpu' || provider === 'deterministic' || provider === 'none') return provider;
  // Falling back to the default would download a model nobody asked for.
  throw new Error(`EMBEDDING_PROVIDER must be local, gpu, deterministic or none, not ${JSON.stringify(provider)}`);
}

export function getRerankerProviderName(): RerankerProviderName {
  const provider = process.env.RERANKER_PROVIDER;
  if (provider === undefined || provider === '') return 'none';
  if (provider === 'cross-encoder' || provider === 'deterministic') return provider;
  // Off unless explicitly requested: the keyword-overlap reranker degrades ranking
  // wherever it runs (see CHANGELOG 2026-12-04), so a typo must not silently enable it —
  // nor silently disable a request.
  process.stderr?.write?.(
    `[spacefolding] ignoring RERANKER_PROVIDER=${JSON.stringify(provider)}: use 'deterministic' or 'cross-encoder' (reranker stays off)\n`,
  );
  return 'none';
}

function createRerankerProvider(): RerankerProvider | null {
  if (getRerankerProviderName() === 'cross-encoder') {
    return new CrossEncoderRerankerProvider({
      modelId: process.env.RERANKER_MODEL,
    });
  }
  if (getRerankerProviderName() === 'deterministic') return new DeterministicRerankerProvider();
  return null;
}

export function getDefaultEmbeddingModel(providerName: EmbeddingQuality = getEmbeddingProviderName()): string {
  if (providerName === 'gpu') {
    // Code-specific default for the high-quality path. Open weights, strong on
    // code retrieval, and CPU-feasible (set GPU_EMBEDDING_DEVICE=cpu).
    return process.env.GPU_EMBEDDING_MODEL ?? 'Salesforce/SFR-Embedding-Code-400M_R';
  }
  if (providerName === 'deterministic' || providerName === 'none') {
    return providerName;
  }
  return process.env.EMBEDDING_MODEL ?? 'Xenova/bge-small-en-v1.5';
}

function createEmbeddingProviderConfig(modelOverride?: string): EmbeddingProviderConfig {
  const providerName = getEmbeddingProviderName();
  // The default ranker on text and code structure alone: no model, no vectors.
  if (providerName === 'none') {
    return { providerName, model: 'none', provider: { quality: 'none', embed: async () => [], embedBatch: async texts => texts.map(() => []) } };
  }
  const model = providerName === 'deterministic'
    ? 'deterministic'
    : modelOverride ?? getDefaultEmbeddingModel(providerName);

  if (providerName === 'gpu') {
    return {
      providerName,
      model,
      provider: new GpuEmbeddingProvider(
        model,
        process.env.GPU_EMBEDDING_DEVICE ?? 'cuda',
      ),
    };
  }

  if (providerName === 'deterministic') {
    return {
      providerName,
      model,
      provider: new DeterministicEmbeddingProvider(),
    };
  }

  return {
    providerName,
    model,
    provider: new LocalEmbeddingProvider(model),
  };
}

export function createPipeline(dbPath: string): PipelineOrchestrator {
  const storage = new SQLiteRepository(dbPath);
  try {
    const tokenEstimator = estimateTokens;
    const embedding = createEmbeddingProviderConfig();
    const compressionProvider = createCompressionProvider();
    const dependencyAnalyzer = new SimpleDependencyAnalyzer();

    const scorer = new ContextScorer(DEFAULT_ROUTING_CONFIG, embedding.provider);
    const router = new ContextRouter(DEFAULT_ROUTING_CONFIG);
    const ingester = new ContextIngester(tokenEstimator);

    return new PipelineOrchestrator(
      storage,
      scorer,
      router,
      compressionProvider,
      dependencyAnalyzer,
      ingester,
      embedding.provider,
      embedding.model,
      createRerankerProvider(),
    );
  } catch (error) {
    // Provider construction is lazy, but a bad configuration can throw after
    // opening the database and before a caller receives a pipeline to close.
    storage.close();
    throw error;
  }
}

async function runDownloadModel(modelId: string): Promise<void> {
  try {
    await downloadModel(modelId);
    console.log(chalk.green('\n✓ Model downloaded successfully'));
  } catch (err) {
    console.error(chalk.red('Failed to download model:'), err);
    process.exit(1);
  }
}

function assertIngestAllowed(inputPath: string, cmd: Command): void {
  const denied = createIngestPolicy().assertAllowed(inputPath);
  if (denied) {
    // Hard stop (exitCode 2) — this is the trust boundary, not an advisory.
    cmd.error(chalk.red(denied), { exitCode: 2 });
  }
}

/** A green zero looks like success, so say why a folder may have nothing to index. */
function warnIfNothingIndexed(files: number, inputPath: string): void {
  if (files > 0) return;
  const root = projectRootFor(inputPath);
  const repository = enclosingRepository(root);
  console.log(chalk.yellow('Nothing was indexed. Project mode reads TypeScript, JavaScript, Python, Rust, Go and Java, plus docs and config.'
    + (repository === root ? '' : ` The ignore rules of ${repository} also apply here.`)));
}

function registerShutdown(pipeline: PipelineOrchestrator, webServer?: HttpServer): void {
  let closed = false;
  const shutdown = (signal: string) => {
    if (closed) return;
    closed = true;
    console.error(chalk.yellow(`Received ${signal}, shutting down Spacefolding...`));
    webServer?.close();
    pipeline.close();
    process.exit(0);
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

async function startServe(
  dbPath: string,
  transport: 'stdio' | 'sse',
  port: number
): Promise<void> {
  console.error(chalk.blue('Starting Spacefolding MCP server...'));
  const pipeline = createPipeline(dbPath);
  const webPort = parseInt(process.env.WEB_PORT ?? '0', 10);
  const webHost = process.env.WEB_HOST ?? '127.0.0.1';
  let webServer: HttpServer | undefined;
  try {
    const { startMCPServer } = await import('../mcp/server.js');
    if (Number.isFinite(webPort) && webPort > 0) {
      const { startWebServer } = await import('../web/server.js');
      webServer = startWebServer({ port: webPort, host: webHost, pipeline });
    }
    await startMCPServer(pipeline, { transport, port });
    registerShutdown(pipeline, webServer);
  } catch (error) {
    webServer?.close();
    pipeline.close();
    throw error;
  }
  console.error(
    chalk.green(
      `MCP server running (Spacefolding) on ${transport === 'sse' ? `SSE port ${port}` : 'stdio'}`
    )
  );
  if (webServer) {
    const shouldWarn = webHost === '127.0.0.1' || webHost === 'localhost' || webHost === '::1';
    console.error(chalk.green(`Spacefolding web UI running on http://${webHost}:${webPort}`));
    if (shouldWarn) {
      console.error(
        chalk.yellow('Web UI is bound to loopback. Remote binding requires SF_HTTP_TOKEN and a trusted TLS proxy.')
      );
    }
  }
}

export function buildCLI(): Command {
  const program = new Command();

  program
    .name('spacefolding')
    .description('Spacefolding — local codebase context engine for coding agents')
    .version('0.1.0')
    .option('--db <path>', 'Database path', process.env.DB_PATH ?? './data/spacefolding.db')
    .argument('[command]', 'Command to run')
    .action(async (command?: string) => {
      if (command) {
        program.error(`unknown command '${command}'`);
      }
      await startServe(
        program.opts().db,
        (process.env.TRANSPORT ?? 'stdio') as 'stdio' | 'sse',
        parseInt(process.env.PORT ?? '3000', 10)
      );
    });

  program
    .command('serve')
    .description('Start MCP server (default command)')
    .allowExcessArguments(true)
    .allowUnknownOption(true)
    .option('--transport <type>', 'Transport type: stdio or sse', process.env.TRANSPORT ?? 'stdio')
    .option('--port <number>', 'Port for SSE transport', process.env.PORT ?? '3000')
    .action(async (opts, cmd) => {
      const dbPath = cmd.parent?.opts().db ?? process.env.DB_PATH ?? './data/spacefolding.db';
      await startServe(dbPath, opts.transport as 'stdio' | 'sse', parseInt(opts.port, 10));
    });

  program
    .command('init')
    .description('Set up Spacefolding for this project: pre-warm the model + write .mcp.json')
    .action(async () => {
      const { runInit } = await import('./commands/init.js');
      await runInit();
    });

  program
    .command('ingest')
    .description('Ingest a file or directory')
    .argument('<path>', 'File or directory path to ingest')
    .option('--type <type>', 'Chunk type override')
    .action(async (inputPath, opts, cmd) => {
      assertIngestAllowed(inputPath, cmd);
      const dbPath = cmd.parent?.opts().db ?? process.env.DB_PATH ?? './data/spacefolding.db';
      const pipeline = createPipeline(dbPath);
      const root = owningProjectRoot(inputPath, createIngestPolicy().roots) ?? projectRootFor(process.cwd());

      try {
        const stat = lstatSync(inputPath);
        if (stat.isSymbolicLink()) {
          console.log(chalk.yellow(`Skipped symlink ${inputPath}`));
          return;
        }

        if (stat.isDirectory()) {
          const result = await pipeline.ingestDirectory(inputPath, opts.type, root);
          console.log(
            chalk.blue(
              `Ingested ${result.files} files (${result.chunks.length} chunks total, ${result.skipped} skipped)`
            )
          );
          warnIfNothingIndexed(result.files, inputPath);
        } else {
          if (!stat.isFile()) {
            console.log(chalk.yellow(`Skipped non-regular file ${inputPath}`));
            return;
          }
          const path = projectRootFor(inputPath);
          if (hasLiteralBackslash(relative(root, path))) {
            console.log(chalk.yellow(`Skipped ambiguous file name ${inputPath}`));
            return;
          }
          if (isPrivateFile(path)) {
            console.log(chalk.yellow(`Skipped private file ${inputPath}`));
            return;
          }
          const content = readTextFileForIngest(inputPath);
          if (content?.includes('\0')) {
            console.log(chalk.yellow(`Skipped ${inputPath}, which is not a text file`));
            return;
          }
          if (content === null) throw new Error(`Cannot safely read ${inputPath}. Check the path and its permissions.`);
          const result = await pipeline.reingestFile(storagePathFor(path, root), content, opts.type, undefined, root);
          console.log(chalk.green('✓'), result.chunks[0]?.slice(0, 8), inputPath, `(${result.totalChunks} chunks)`);
        }
      } finally {
        pipeline.close();
      }
    });

  program
    .command('ingest-project')
    .description('Ingest project source plus README, docs, env examples, config files, and agent instructions')
    .argument('<path>', 'Project directory path to ingest')
    .option('--no-docs', 'Skip README and docs/**/*.md project context')
    .option('--include-tests', 'Include test/spec files and test directories', false)
    .option('--include-benchmarks', 'Include benchmark directories', false)
    .option('--adopt-legacy-files', 'After backup, assign ALL unscoped relative file chunks to this project', false)
    .action(async (inputPath, opts, cmd) => {
      assertIngestAllowed(inputPath, cmd);
      const dbPath = cmd.parent?.opts().db ?? process.env.DB_PATH ?? './data/spacefolding.db';
      const pipeline = createPipeline(dbPath);
      try {
        const result = await pipeline.ingestProject(inputPath, {
          includeDocs: opts.docs,
          includeTests: opts.includeTests,
          includeBenchmarks: opts.includeBenchmarks,
        }, opts.adoptLegacyFiles);
        console.log(chalk.green('✓'), `Ingested ${result.files} project files`);
        console.log(
          chalk.gray(
            `${result.codeFiles} code files, ${result.projectContextFiles} project context files, ${result.chunks.length} chunks, ${result.skipped} skipped`
          )
        );
        warnIfNothingIndexed(result.files, inputPath);
      } finally {
        pipeline.close();
      }
    });

  program
    .command('score')
    .description('Score current context against a task')
    .requiredOption('--task <text>', 'Task description')
    .action(async (opts, cmd) => {
      const dbPath = cmd.parent?.opts().db ?? process.env.DB_PATH ?? './data/spacefolding.db';
      const pipeline = createPipeline(dbPath);
      try {
        const result = await pipeline.processContext({ text: opts.task });

        console.log(chalk.red('\n=== HOT ==='));
        for (const id of result.hot) {
          const score = result.scores[id]?.toFixed(3);
          console.log(`  ${chalk.red(id.slice(0, 8))} (${score})`);
        }

        console.log(chalk.yellow('\n=== WARM ==='));
        for (const id of result.warm) {
          const score = result.scores[id]?.toFixed(3);
          console.log(`  ${chalk.yellow(id.slice(0, 8))} (${score})`);
        }

        console.log(chalk.blue('\n=== COLD ==='));
        for (const id of result.cold) {
          const score = result.scores[id]?.toFixed(3);
          console.log(`  ${chalk.blue(id.slice(0, 8))} (${score})`);
        }

        console.log(
          chalk.gray(`\nTotals: ${result.hot.length} hot, ${result.warm.length} warm, ${result.cold.length} cold`)
        );
      } finally {
        pipeline.close();
      }
    });

  program
    .command('explain')
    .description('Explain routing decisions for a task')
    .requiredOption('--task <text>', 'Task description')
    .option('--chunk <id>', 'Explain a specific chunk')
    .action(async (opts, cmd) => {
      const dbPath = cmd.parent?.opts().db ?? process.env.DB_PATH ?? './data/spacefolding.db';
      const pipeline = createPipeline(dbPath);
      try {
        const { routing, summary } = await pipeline.explainRouting(
          { text: opts.task },
          opts.chunk
        );

        console.log(chalk.bold(summary));
        console.log();
        for (const decision of routing) {
          const tierColor =
            decision.tier === 'hot' ? chalk.red : decision.tier === 'warm' ? chalk.yellow : chalk.blue;
          console.log(
            tierColor(`[${decision.tier.toUpperCase()}]`),
            decision.chunkId.slice(0, 8),
            `score: ${decision.score.toFixed(3)}`
          );
          for (const reason of decision.reasons) {
            console.log(chalk.gray(`  → ${reason}`));
          }
        }
      } finally {
        pipeline.close();
      }
    });

  program
    .command('retrieve')
    .description('Retrieve relevant context using structural, vector, and FTS search')
    .requiredOption('--query <text>', 'Search query')
    .option('--max-tokens <number>', 'Max token budget (default: adaptive by query intent)')
    .option('--strategy <type>', 'Search strategy: structural, hybrid, vector, text, graph')
    .option('--mode <type>', 'Selection mode: focused, broad, exhaustive', 'focused')
    .option('--top-k <number>', 'Max retrieval candidates before selection and token budgeting (default: adaptive by query intent)')
    .option('--return-limit <number>', 'Max scored candidates to consider before token budgeting')
    .option('--max-hops <number>', 'Max graph traversal hops (default: 1 for graph strategy, 0 otherwise)')
    .option('--format <type>', 'Output format: summary or pack', 'summary')
    .action(async (opts, cmd) => {
      const dbPath = cmd.parent?.opts().db ?? process.env.DB_PATH ?? './data/spacefolding.db';
      const parsed = parseRetrieveCommandOptions(opts);
      if (parsed.error) {
        console.error(chalk.red(parsed.error));
        process.exit(1);
      }
      const retrieveOptions = parsed.options!;

      const pipeline = createPipeline(dbPath);
      try {
        const result = await pipeline.retrieve(retrieveOptions.query, retrieveOptions.maxTokens, {
          strategy: retrieveOptions.strategy,
          mode: retrieveOptions.mode,
          topK: retrieveOptions.topK,
          returnLimit: retrieveOptions.returnLimit,
          maxHops: retrieveOptions.maxHops,
        });

        if (retrieveOptions.format === 'pack') {
          console.log(formatContextPack({ query: retrieveOptions.query, ...result }));
          return;
        }

        console.log(chalk.bold(`Query: ${retrieveOptions.query}`));
        console.log(chalk.gray(
          `Intent: ${result.plan.intent} | Strategy: ${result.plan.strategy} | Mode: ${result.selectionPolicy.mode} | ` +
          `Tokens: ${result.totalTokens}/${result.targetBudget} target (${result.budget} hard cap)`
        ));
        console.log();

        const retrievalByChunk = new Map(result.retrieval.map((retrieval) => [retrieval.chunkId, retrieval]));
        for (const chunk of result.chunks) {
          const tier = result.tiers.get(chunk.id) ?? 'warm';
          const tierColor =
            tier === 'hot'
              ? chalk.red
              : tier === 'warm'
                ? chalk.yellow
                : tier === 'compressed'
                  ? chalk.magenta
                  : chalk.blue;
          const retrieval = retrievalByChunk.get(originalChunkId(chunk));
          console.log(
            tierColor(`[${tier.toUpperCase()}]`),
            chunk.id.slice(0, 8),
            chunk.path ?? chunk.type,
            `~${chunk.tokensEstimate} tokens`,
            retrieval ? `(${retrieval.sources.join('+')})` : ''
          );
          if (retrieval?.sourceScores) {
            console.log(chalk.gray(`  ${formatSourceScoreBreakdown(retrieval.sourceScores)}`));
          }
          const preview = chunk.text.slice(0, 120).replace(/\n/g, ' ');
          console.log(chalk.gray(`  ${preview}${chunk.text.length > 120 ? '…' : ''}`));
        }

        if (result.omitted.length > 0) {
          console.log(chalk.yellow(`\n${result.omitted.length} chunks omitted (budget full)`));
        }
        if (result.dropped.length > 0) {
          const reasons = result.dropped
            .slice(0, 3)
            .map((drop) => drop.reason)
            .join(', ');
          console.log(chalk.yellow(`${result.dropped.length} candidates dropped (${reasons})`));
        }
      } finally {
        pipeline.close();
      }
    });

  program
    .command('graph')
    .description('Inspect chunk dependency graph')
    .option('--chunk <id>', 'Show dependencies for a specific chunk')
    .action(async (opts, cmd) => {
      const dbPath = cmd.parent?.opts().db ?? process.env.DB_PATH ?? './data/spacefolding.db';
      const pipeline = createPipeline(dbPath);
      try {
        if (!opts.chunk) {
          console.log(chalk.yellow('Specify --chunk <id> to see dependencies'));
          return;
        }

        const deps = pipeline.getDependencies(opts.chunk);
        if (deps.length === 0) {
          console.log(chalk.gray('No dependencies found'));
          return;
        }

        for (const dep of deps) {
          const arrow = dep.fromId === opts.chunk ? '→' : '←';
          const otherId = dep.fromId === opts.chunk ? dep.toId : dep.fromId;
          console.log(
            `  ${arrow} ${otherId.slice(0, 8)} (${dep.type}, weight: ${dep.weight})`
          );
        }
      } finally {
        pipeline.close();
      }
    });

  program
    .command('watch')
    .description('Watch a path and ingest file changes automatically')
    .argument('<path>', 'Path to watch')
    .option('--no-docs', 'Skip README and docs project context')
    .option('--include-tests', 'Include tests', false)
    .option('--include-benchmarks', 'Include benchmarks', false)
    .action(async (watchPath, opts, cmd) => {
      assertIngestAllowed(watchPath, cmd);
      const { FileWatcher } = await import('../core/watcher.js');
      const dbPath = cmd.parent?.opts().db ?? process.env.DB_PATH ?? './data/spacefolding.db';
      const pipeline = createPipeline(dbPath);
      const watcher = new FileWatcher(watchPath, pipeline, { includeDocs: opts.docs, includeTests: opts.includeTests, includeBenchmarks: opts.includeBenchmarks });
      try { await watcher.start(); } catch (error) { pipeline.close(); throw error; }
      console.error(chalk.blue(`Watching ${watchPath} for changes...`));

      let closed = false;
      const shutdown = async (signal: string) => {
        if (closed) return;
        closed = true;
        console.error(chalk.yellow(`Received ${signal}, stopping watcher...`));
        await watcher.stop();
        pipeline.close();
        process.exit(0);
      };

      process.once('SIGTERM', () => shutdown('SIGTERM'));
      process.once('SIGINT', () => shutdown('SIGINT'));
    });

  program
    .command('export')
    .description('Export the index to a JSON file')
    .argument('<output-path>', 'Output JSON path')
    .action(async (outputPath, _opts, cmd) => {
      const dbPath = cmd.parent?.opts().db ?? process.env.DB_PATH ?? './data/spacefolding.db';
      await exportState(dbPath, outputPath);
      console.log(chalk.green(`Exported state to ${outputPath}`));
    });

  program
    .command('import')
    .description('Import an index from a JSON file')
    .argument('<input-path>', 'Input JSON path')
    .action(async (inputPath, _opts, cmd) => {
      const dbPath = cmd.parent?.opts().db ?? process.env.DB_PATH ?? './data/spacefolding.db';
      await importState(dbPath, inputPath);
      console.log(chalk.green(`Imported state from ${inputPath}`));
    });

  program
    .command('symbols')
    .description('Extract symbols from a source file')
    .argument('<path>', 'Source file path')
    .action((inputPath) => {
      const content = readFileSync(inputPath, 'utf-8');
      const symbols = extractSymbols(content, detectLanguage(inputPath), inputPath);

      if (symbols.length === 0) {
        console.log(chalk.yellow('No symbols found'));
        return;
      }

      for (const symbol of symbols) {
        console.log(`${symbol.kind}\t${symbol.name}\tline ${symbol.line}`);
      }
    });

  program
    .command('hook')
    .description('Claude Code hook entry points (SessionStart / PostToolUse / PreCompact)')
    .argument('<event>', 'Hook event: session-start | reindex | pre-compact')
    .allowExcessArguments(true)
    .allowUnknownOption(true)
    .action(async (event: string) => {
      const { cliSessionStart, cliReindex, cliPreCompact } = await import('./commands/hooks.js');
      if (event === 'session-start') {
        await cliSessionStart();
      } else if (event === 'reindex') {
        await cliReindex();
      } else if (event === 'pre-compact') {
        await cliPreCompact();
      } else {
        console.error(chalk.red(`Unknown hook event: ${event}`));
        console.error(chalk.gray('Valid events: session-start, reindex, pre-compact'));
        process.exit(1);
      }
    });

  program
    .command('download-model')
    .description('Download a local embedding model for offline use')
    .option('--model <id>', 'HuggingFace model ID', process.env.EMBEDDING_MODEL ?? 'Xenova/bge-small-en-v1.5')
    .action(async (opts) => {
      await runDownloadModel(opts.model);
    });

  program
    .command('health')
    .description('Health check')
    .action((_opts, cmd) => {
      const dbPath = cmd.parent?.opts().db ?? process.env.DB_PATH ?? './data/spacefolding.db';
      try {
        const pipeline = createPipeline(dbPath);
        try {
          console.log(JSON.stringify({ status: 'ok', chunks: pipeline.getChunkCount() }));
        } finally {
          pipeline.close();
        }
      } catch (err) {
        console.log(JSON.stringify({ status: 'error', message: String(err) }));
        process.exit(1);
      }
    });

  program
    .command('backfill-embeddings')
    .description('Backfill embeddings for chunks that lack them')
    .option('--model <model>', 'Embedding model/provider ID (default depends on EMBEDDING_PROVIDER)')
    .option('--batch-size <number>', 'Number of chunks to embed per batch', '50')
    .action(async (opts, cmd) => {
      const dbPath = cmd.parent?.opts().db ?? process.env.DB_PATH ?? './data/spacefolding.db';
      const { value: batchSize, error } = parseIntegerOption(opts.batchSize, '--batch-size', { required: true });
      if (batchSize === undefined) {
        console.error(chalk.red(error));
        process.exit(1);
      }

      const storage = new SQLiteRepository(dbPath);
      let embedding: EmbeddingProviderConfig | undefined;
      try {
        embedding = createEmbeddingProviderConfig(opts.model as string | undefined);
        if (embedding.providerName === 'none') {
          console.log(chalk.yellow('EMBEDDING_PROVIDER=none stores no embeddings. Nothing to do.'));
          return;
        }
        if (opts.model && embedding.providerName === 'deterministic' && opts.model !== embedding.model) {
          console.error(chalk.yellow(`Warning: EMBEDDING_PROVIDER=deterministic ignores --model ${opts.model}; storing as ${embedding.model}.`));
        }
        const model = embeddingIdentity(embedding.provider, embedding.model);

        const chunkIds = storage.getChunksWithoutEmbeddings(model);
        if (chunkIds.length === 0) {
          storage.finishBackfill(model);
          console.log(chalk.green('✓ All chunks already have embeddings'));
          return;
        }

        console.log(chalk.blue(`Found ${chunkIds.length} chunks without embeddings (model: ${model})`));

        let embedded = 0;
        let totalTokens = 0;
        let dimensions: number | undefined;

        for (let i = 0; i < chunkIds.length; i += batchSize) {
          const batchIds = chunkIds.slice(i, i + batchSize);
          const batchTexts: string[] = [];
          const validIds: string[] = [];

          for (const chunkId of batchIds) {
            const chunk = storage.getChunk(chunkId);
            if (chunk && !chunk.metadata.split) {
              batchTexts.push(chunk.text);
              validIds.push(chunkId);
              totalTokens += chunk.tokensEstimate;
            }
          }

          if (batchTexts.length === 0) continue;

          const embeddings = await embedding.provider.embedBatch(batchTexts);
          dimensions ??= embeddings[0]?.length;
          if (!dimensions || embeddings.length !== validIds.length
            || embeddings.some(vector => !Array.isArray(vector) || vector.length !== dimensions)) {
            throw new Error('Expected one non-empty vector of consistent dimensions per input. This batch was not saved.');
          }
          storage.storeBackfillBatch(validIds.map((chunkId, j) => ({
            chunkId, text: batchTexts[j], embedding: embeddings[j],
          })), model);
          embedded += validIds.length;

          console.log(chalk.green(`✓ Backfilled ${embedded}/${chunkIds.length} chunks (${totalTokens} tokens embedded)`));
        }

        storage.finishBackfill(model);
        console.log(chalk.green(`\nDone: ${embedded} chunks embedded (${totalTokens} tokens total)`));
      } finally {
        try {
          embedding?.provider.close?.();
        } finally {
          storage.close();
        }
      }
    });

  return program;
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  '.ts': 'typescript', '.tsx': 'typescript', '.js': 'javascript', '.jsx': 'javascript',
  '.py': 'python', '.rs': 'rust', '.go': 'go', '.java': 'java',
};

function detectLanguage(filePath: string): string | undefined {
  return LANGUAGE_BY_EXTENSION[extname(filePath).toLowerCase()];
}
