import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  corpusCompressionManifestDetails,
  type CorpusCompressionConfig,
  type CorpusCompressionManifestDetails,
} from './corpus-compression.js';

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
}

export interface BenchmarkCacheManifest {
  enabled: boolean;
  dir: string | null;
  key: string | null;
  hit: boolean | null;
}

export interface BenchmarkReportManifest {
  schemaVersion: 1;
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

export function readBenchmarkDatasetMetadata(datasetPath: string): BenchmarkDatasetMetadata | null {
  try {
    const parsed = JSON.parse(readFileSync(datasetPath, 'utf-8')) as unknown;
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
  };
}

export function buildBenchmarkReportManifest(input: {
  generatedAt: string;
  datasetPath: string;
  corpusPath: string;
  corpusSnapshotPath: string | null;
  corpusCompression: CorpusCompressionConfig | null;
  cli: Record<string, unknown>;
  embedding: BenchmarkEmbeddingManifest;
  cache: BenchmarkCacheManifest;
}): BenchmarkReportManifest {
  return {
    schemaVersion: 1,
    generatedAt: input.generatedAt,
    runtime: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    cli: input.cli,
    dataset: {
      path: input.datasetPath,
      metadata: readBenchmarkDatasetMetadata(input.datasetPath),
    },
    corpus: {
      path: input.corpusPath,
      git: buildBenchmarkGitState(input.corpusPath),
      snapshot: {
        enabled: input.corpusSnapshotPath !== null,
        path: input.corpusSnapshotPath,
      },
      compression: corpusCompressionManifestDetails(input.corpusCompression),
    },
    embedding: input.embedding,
    cache: input.cache,
  };
}
