import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { parseChunkLimit } from '../src/core/chunk-limit.js';
import {
  corpusCompressionManifestDetails,
  type CorpusCompressionConfig,
  type CorpusCompressionManifestDetails,
} from './corpus-compression.js';

import type { RuntimeArtifactSet } from './runtime-artifacts.js';
import type { CorpusIdentity, EmbeddingCompleteness, ImplementationIdentity } from './input-identity.js';

export interface StrategyMetadata {
  baseStrategy: string;
  rerankerMode: 'production-default' | 'none' | 'deterministic' | 'cross-encoder' | 'oracle' | 'not-applicable';
  /** Which in-pipe reranker ran for rerankerMode 'production-default' (manifest provenance). */
  productionReranker?: 'none' | 'deterministic';
  candidateWindow?: number;
  provider?: string;
  modelId?: string;
  fallbackDetected?: boolean;
  maxDocChars?: number;
}

export interface BenchmarkRetrievalConfiguration {
  depth: number;
  strategies: Record<string, StrategyMetadata>;
  rerankerMaxWorkers: number;
  grepBudget: number;
  grepRounds: number;
}

export interface BenchmarkRunIdentity {
  formatVersion: 2;
  datasetSha256: string;
  snapshotSha256: string | null;
  corpus: CorpusIdentity;
  implementation: ImplementationIdentity;
  indexing: BenchmarkIndexingConfiguration;
  retrieval: BenchmarkRetrievalConfiguration;
}
export interface BenchmarkIndexingConfiguration {
  runtimeArtifacts?: RuntimeArtifactSet;
  compressorRuntime: { cudaVisibleDevices: string | null; llmLinguaCudaVisibleDevices: string | null; hfHome: string | null; hfHubCache: string | null; pythonPath: string | null };
  embedding: BenchmarkEmbeddingManifest;
  chunking: { maxTokens: number; overlapTokens: number; strategy: string; treeSitter: string | null };
  maxChunks: number;
  embeddingRuntime: { modelCachePath: string | null; gpuTrustRemoteCode: boolean | null; cudaVisibleDevices: string | null };
  structural: { disableAstSubprocess: boolean; python: string; embeddingPython: string };
}

export function resolveIndexingConfiguration(env: NodeJS.ProcessEnv = process.env): BenchmarkIndexingConfiguration {
  return {
    embedding: resolveEmbeddingManifest('benchmark', env),
    compressorRuntime: { cudaVisibleDevices: env.CUDA_VISIBLE_DEVICES ?? null,
      llmLinguaCudaVisibleDevices: env.LLMLINGUA_CUDA_VISIBLE_DEVICES ?? null,
      hfHome: env.HF_HOME ?? null, hfHubCache: env.HF_HUB_CACHE ?? env.HUGGINGFACE_HUB_CACHE ?? null,
      pythonPath: env.PYTHONPATH ?? null },
    chunking: {
      maxTokens: Number(env.CHUNK_MAX_TOKENS ?? 2000),
      overlapTokens: Number(env.CHUNK_OVERLAP_TOKENS ?? 200),
      strategy: env.CHUNK_STRATEGY ?? 'auto',
      treeSitter: env.CHUNK_TREE_SITTER ?? null,
    },
    maxChunks: parseChunkLimit(env.MAX_CHUNKS),
    embeddingRuntime: {
      cudaVisibleDevices: (env.BENCH_EMBEDDING ?? '').toLowerCase() === 'gpu' ? env.CUDA_VISIBLE_DEVICES ?? null : null,
      modelCachePath: (env.BENCH_EMBEDDING ?? '').toLowerCase() === 'local'
        ? resolve(env.MODEL_PATH || join(env.XDG_CACHE_HOME ? resolve(env.XDG_CACHE_HOME) : join(homedir(), '.cache'), 'spacefolding', 'models')) : null,
      gpuTrustRemoteCode: (env.BENCH_EMBEDDING ?? '').toLowerCase() === 'gpu'
        ? !['0', 'false', 'False', ''].includes(env.GPU_EMBEDDING_TRUST_REMOTE_CODE ?? '1') : null,
    },
    structural: { disableAstSubprocess: env.SPACEFOLDING_DISABLE_AST_SUBPROCESS === '1',
      python: env.PYTHON ?? 'python3', embeddingPython: env.PYTHON_PATH ?? 'python3' },
  };
}

export function benchmarkEmbeddingStorageIdentity(embedding: BenchmarkEmbeddingManifest): string {
  if (embedding.regime === 'gpu') return `gpu:${embedding.modelId}:normalized-v1:${embedding.device}:${embedding.seed ?? ''}`;
  if (embedding.regime === 'local') return `local:${embedding.modelId}:mean-normalized-fp32-v1`;
  return 'deterministic:deterministic:v1';
}

export type BenchmarkEmbeddingRegime = 'deterministic' | 'local' | 'gpu';

export interface BenchmarkGitState {
  available: boolean;
  root: string | null;
  commit: string;
  branch: string;
  dirty: boolean | null;
}

export interface BenchmarkDatasetMetadata {
  codebase?: string;
  generatedAt?: string;
  sourceFileCount?: number;
  taskCount?: number;
  commitsScanned?: number;
  generator?: unknown;
}

export interface BenchmarkEmbeddingManifest {
  source: 'benchmark' | 'production';
  providerEnv: string;
  requestedProvider: string;
  regime: BenchmarkEmbeddingRegime;
  provider: string;
  modelId: string;
  device: string | null;
  deterministic: boolean;
  seed: string | null;
}

export interface BenchmarkCacheManifest {
  enabled: boolean;
  dir: string | null;
  key: string | null;
  hit: boolean | null;
}

export interface BenchmarkReportManifest {
  schemaVersion: 1 | 2;
  provenanceStatus: 'verified-inputs' | 'historical-unverified';
  identity?: BenchmarkRunIdentity;
  embeddingCompleteness?: EmbeddingCompleteness;
  generatedAt: string;
  runtime: {
    nodeVersion: string;
    platform: string;
    arch: string;
  };
  cli: Record<string, unknown>;
  dataset: {
    path: string;
    metadata: BenchmarkDatasetMetadata | null;
  };
  corpus: {
    path: string;
    git: BenchmarkGitState;
    snapshot: {
      enabled: boolean;
      path: string | null;
    };
    compression: {
      enabled: boolean;
      rate: number | null;
      provider: CorpusCompressionManifestDetails['provider'];
      modelId: string | null;
      useLlmLingua2: boolean | null;
      runtimeArtifacts?: RuntimeArtifactSet;
    };
  };
  embedding: BenchmarkEmbeddingManifest;
  cache: BenchmarkCacheManifest;
}

function gitCwd(path: string): string {
  const resolved = resolve(path);
  try {
    if (existsSync(resolved) && statSync(resolved).isFile()) return dirname(resolved);
  } catch {
    return dirname(resolved);
  }
  return resolved;
}

function git(path: string, args: string[]): string | null {
  const result = spawnSync('git', ['-C', gitCwd(path), ...args], { encoding: 'utf-8' });
  if (result.status !== 0) return null;
  return result.stdout.trim();
}

export function buildBenchmarkGitState(path: string): BenchmarkGitState {
  const root = git(path, ['rev-parse', '--show-toplevel']);
  if (!root) {
    return {
      available: false,
      root: null,
      commit: 'unknown',
      branch: 'unknown',
      dirty: null,
    };
  }

  const status = git(path, ['status', '--porcelain']);
  return {
    available: true,
    root,
    commit: git(path, ['rev-parse', 'HEAD']) ?? 'unknown',
    branch: git(path, ['rev-parse', '--abbrev-ref', 'HEAD']) ?? 'unknown',
    dirty: status === null ? null : status.length > 0,
  };
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function optionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function readBenchmarkDatasetMetadata(datasetPath: string, input?: Buffer): BenchmarkDatasetMetadata | null {
  try {
    const parsed = JSON.parse(input ? input.toString('utf-8') : readFileSync(datasetPath, 'utf-8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const tasks = record.tasks;
    const metadata: BenchmarkDatasetMetadata = {
      codebase: optionalString(record, 'codebase'),
      generatedAt: optionalString(record, 'generated_at'),
      sourceFileCount: optionalNumber(record, 'source_file_count'),
      commitsScanned: optionalNumber(record, 'commits_scanned'),
      taskCount: optionalNumber(record, 'task_count') ?? (Array.isArray(tasks) ? tasks.length : undefined),
      generator: record.generator,
    };
    return metadata;
  } catch {
    return null;
  }
}

export function resolveEmbeddingManifest(
  source: 'benchmark' | 'production',
  env: NodeJS.ProcessEnv = process.env
): BenchmarkEmbeddingManifest {
  const providerEnv = source === 'benchmark' ? 'BENCH_EMBEDDING' : 'EMBEDDING_PROVIDER';
  const requestedProvider = (env[providerEnv] ?? 'deterministic').toLowerCase();
  const regime: BenchmarkEmbeddingRegime =
    requestedProvider === 'gpu' ? 'gpu' : requestedProvider === 'local' ? 'local' : 'deterministic';
  const modelId = regime === 'gpu'
    ? env.GPU_EMBEDDING_MODEL ?? 'Salesforce/SFR-Embedding-Code-400M_R'
    : regime === 'local'
      ? env.EMBEDDING_MODEL ?? 'Xenova/bge-small-en-v1.5'
      : 'deterministic-hash';

  return {
    source,
    providerEnv,
    requestedProvider,
    regime,
    provider: regime,
    modelId,
    device: regime === 'gpu' ? env.GPU_EMBEDDING_DEVICE ?? 'cuda' : null,
    deterministic: regime === 'deterministic',
    seed: regime === 'gpu' ? env.GPU_EMBEDDING_SEED || null : null,
  };
}

export function buildBenchmarkReportManifest(input: {
  generatedAt: string;
  datasetPath: string;
  datasetBytes?: Buffer;
  corpusPath: string;
  corpusSnapshotPath: string | null;
  corpusCompression?: CorpusCompressionConfig | null;
  compressionRuntimeArtifacts?: RuntimeArtifactSet;
  identity?: BenchmarkRunIdentity;
  embeddingCompleteness?: EmbeddingCompleteness;
  cli: Record<string, unknown>;
  embedding: BenchmarkEmbeddingManifest;
  cache: BenchmarkCacheManifest;
}): BenchmarkReportManifest {
  return {
    schemaVersion: input.identity ? 2 : 1,
    provenanceStatus: input.identity ? 'verified-inputs' : 'historical-unverified',
    identity: input.identity,
    embeddingCompleteness: input.embeddingCompleteness,
    generatedAt: input.generatedAt,
    runtime: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    cli: input.cli,
    dataset: {
      path: input.datasetPath,
      metadata: readBenchmarkDatasetMetadata(input.datasetPath, input.datasetBytes),
    },
    corpus: {
      path: input.corpusPath,
      git: buildBenchmarkGitState(input.corpusPath),
      snapshot: {
        enabled: input.corpusSnapshotPath !== null,
        path: input.corpusSnapshotPath,
      },
      compression: { ...corpusCompressionManifestDetails(input.corpusCompression ?? null),
        ...(input.compressionRuntimeArtifacts ? { runtimeArtifacts: input.compressionRuntimeArtifacts } : {}) },
    },
    embedding: input.embedding,
    cache: input.cache,
  };
}
