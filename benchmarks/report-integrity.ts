/** Shape and execution checks shared by paired benchmark reports. */
import { isDeepStrictEqual } from 'node:util';
import { isRecord } from './dataset-loaders.js';
import type { BenchmarkRunIdentity } from './manifest.js';
import type { EmbeddingCompleteness } from './input-identity.js';

export interface ReportManifest {
  provenanceStatus?: string;
  identity?: BenchmarkRunIdentity;
  embeddingCompleteness?: EmbeddingCompleteness;
  schemaVersion?: number;
  generatedAt?: string;
  runtime?: unknown;
  cli?: Record<string, unknown>;
  dataset?: { path?: string; metadata?: unknown };
  corpus?: {
    path?: string;
    git?: unknown;
    snapshot?: unknown;
    compression?: {
      enabled?: boolean;
      rate?: number | null;
      provider?: string | null;
      modelId?: string | null;
      useLlmLingua2?: boolean | null;
      runtimeArtifacts?: unknown;
    };
  };
  embedding?: unknown;
  cache?: { enabled?: boolean; dir?: string | null; key?: string | null; hit?: boolean | null };
}
export interface ReportEnvelope {
  dataset?: string;
  corpus?: string;
  provenance?: {
    gitCommit?: string;
    gitBranch?: string;
    nodeVersion?: string;
    platform?: string;
    arch?: string;
    generatedAt?: string;
  };
  manifest?: ReportManifest;
}

export function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function validateV2Identity(manifest: ReportManifest, label: string): string[] {
  const errors: string[] = [];
  const fail = (field: string) => errors.push(`${label} manifest v2 ${field} is missing or invalid`);
  const digest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
  const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
  const identity = manifest.identity;
  if (!isRecord(identity) || identity.formatVersion !== 2) { fail('identity'); return errors; }
  if (manifest.provenanceStatus !== 'verified-inputs') fail('provenanceStatus');
  if (!digest(identity.datasetSha256)) fail('identity.datasetSha256');
  const snapshot = manifest.corpus?.snapshot;
  if (!isRecord(snapshot) || typeof snapshot.enabled !== 'boolean'
    || (snapshot.enabled ? !digest(identity.snapshotSha256) : identity.snapshotSha256 !== null)) fail('identity.snapshotSha256');
  if (!isRecord(identity.corpus) || !digest(identity.corpus.sha256)
    || !count(identity.corpus.fileCount) || !count(identity.corpus.bytes)) fail('identity.corpus');
  if (!isRecord(identity.implementation)
    || !['sourceSha256', 'runtimeSha256', 'lockfileSha256'].every((key) => digest((identity.implementation as unknown as Record<string, unknown>)[key]))) fail('identity.implementation');
  const indexing = identity.indexing;
  if (!isRecord(indexing) || !count(indexing.maxChunks) || !isRecord(indexing.chunking)
    || !count(indexing.chunking.maxTokens) || !count(indexing.chunking.overlapTokens)
    || !nonEmptyString(indexing.chunking.strategy)
    || !(indexing.chunking.treeSitter === null || typeof indexing.chunking.treeSitter === 'string')
    || !isRecord(indexing.structural) || typeof indexing.structural.disableAstSubprocess !== 'boolean'
    || !nonEmptyString(indexing.structural.python) || !nonEmptyString(indexing.structural.embeddingPython)
    || !isRecord(indexing.embeddingRuntime)
    || !(indexing.embeddingRuntime.modelCachePath === null || nonEmptyString(indexing.embeddingRuntime.modelCachePath))
    || !(indexing.embeddingRuntime.cudaVisibleDevices === null || typeof indexing.embeddingRuntime.cudaVisibleDevices === 'string')
    || !(indexing.embeddingRuntime.gpuTrustRemoteCode === null || typeof indexing.embeddingRuntime.gpuTrustRemoteCode === 'boolean')) fail('identity.indexing');
  const embedding = indexing?.embedding;
  if (!isRecord(embedding) || !['deterministic', 'local', 'gpu'].includes(embedding.regime)
    || !nonEmptyString(embedding.modelId) || !nonEmptyString(embedding.provider)
    || typeof embedding.deterministic !== 'boolean'
    || !(embedding.device === null || typeof embedding.device === 'string')
    || !(embedding.seed === null || typeof embedding.seed === 'string')
    || !isDeepStrictEqual(embedding, manifest.embedding)) fail('identity.indexing.embedding');
  const retrieval = identity.retrieval;
  if (!isRecord(retrieval) || !Number.isSafeInteger(retrieval.depth) || Number(retrieval.depth) < 20
    || !isRecord(retrieval.strategies) || Object.keys(retrieval.strategies).length === 0
    || !count(retrieval.rerankerMaxWorkers) || !count(retrieval.grepBudget) || !count(retrieval.grepRounds)) fail('identity.retrieval');
  if (isRecord(retrieval?.strategies)) {
    for (const config of Object.values(retrieval.strategies)) {
      if (!isRecord(config) || !nonEmptyString(config.baseStrategy) || !nonEmptyString(config.rerankerMode)
        || (config.rerankerMode === 'cross-encoder' && (!nonEmptyString(config.modelId)
          || !count(config.candidateWindow) || !count(config.maxDocChars) || typeof config.fallbackDetected !== 'boolean'))) fail('identity.retrieval.strategies');
    }
  }
  const vectors = manifest.embeddingCompleteness;
  if (!isRecord(vectors) || !(vectors.dimensions === null || (Number.isSafeInteger(vectors.dimensions) && Number(vectors.dimensions) > 0))
    || (vectors.complete === true && vectors.dimensions === null) || !count(vectors.eligibleChunks) || !count(vectors.storedVectors)
    || !count(vectors.missingVectors) || !count(vectors.incompatibleVectors)
    || vectors.storedVectors + vectors.missingVectors !== vectors.eligibleChunks
    || vectors.incompatibleVectors > vectors.storedVectors
    || vectors.complete !== (vectors.eligibleChunks > 0 && vectors.missingVectors === 0 && vectors.incompatibleVectors === 0)) fail('embeddingCompleteness');
  return errors;
}

export function validateReportEnvelope(
  report: ReportEnvelope,
  label: 'baseline' | 'candidate',
  historicalReplay = false,
): string[] {
  const invalidReasons: string[] = [];
  if (!nonEmptyString(report.dataset)) invalidReasons.push(`${label} report dataset identity is missing`);
  if (!nonEmptyString(report.corpus)) invalidReasons.push(`${label} report corpus identity is missing`);

  const provenance = report.provenance;
  if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) {
    invalidReasons.push(`${label} report run provenance is missing`);
  } else {
    for (const field of ['gitCommit', 'gitBranch', 'nodeVersion', 'platform', 'arch', 'generatedAt'] as const) {
      if (!nonEmptyString(provenance[field])) {
        invalidReasons.push(`${label} report provenance.${field} is missing`);
      }
    }
  }

  const manifest = report.manifest;
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    invalidReasons.push(`${label} manifest is missing`);
    return invalidReasons;
  }
  if (manifest.schemaVersion !== 2 && !(historicalReplay && manifest.schemaVersion === 1)) {
    invalidReasons.push(`${label} manifest schemaVersion must be 2 (v1 requires explicit historical replay)`);
  }
  if (manifest.schemaVersion === 2) invalidReasons.push(...validateV2Identity(manifest, label));
  if (!nonEmptyString(manifest.generatedAt)) invalidReasons.push(`${label} manifest generatedAt is missing`);
  if (!manifest.runtime || typeof manifest.runtime !== 'object' || Array.isArray(manifest.runtime)) {
    invalidReasons.push(`${label} manifest runtime provenance is missing`);
  }
  if (!manifest.cli || typeof manifest.cli !== 'object' || Array.isArray(manifest.cli)) {
    invalidReasons.push(`${label} manifest CLI provenance is missing`);
  }
  if (!manifest.dataset || typeof manifest.dataset !== 'object' || Array.isArray(manifest.dataset)
    || !nonEmptyString(manifest.dataset.path)) {
    invalidReasons.push(`${label} manifest dataset provenance is missing`);
  } else if (nonEmptyString(report.dataset) && manifest.dataset.path !== report.dataset) {
    invalidReasons.push(`${label} report dataset does not match its manifest dataset path`);
  }
  if (!manifest.corpus || typeof manifest.corpus !== 'object' || Array.isArray(manifest.corpus)
    || !nonEmptyString(manifest.corpus.path)) {
    invalidReasons.push(`${label} manifest corpus provenance is missing`);
  } else if (nonEmptyString(report.corpus) && manifest.corpus.path !== report.corpus) {
    invalidReasons.push(`${label} report corpus does not match its manifest corpus path`);
  }
  if (!manifest.corpus?.git || typeof manifest.corpus.git !== 'object' || Array.isArray(manifest.corpus.git)) {
    invalidReasons.push(`${label} manifest corpus Git provenance is missing`);
  }
  if (!manifest.corpus?.snapshot || typeof manifest.corpus.snapshot !== 'object'
    || Array.isArray(manifest.corpus.snapshot)) {
    invalidReasons.push(`${label} manifest corpus snapshot provenance is missing`);
  }
  if (!manifest.embedding || typeof manifest.embedding !== 'object' || Array.isArray(manifest.embedding)) {
    invalidReasons.push(`${label} manifest embedding provenance is missing`);
  }
  if (!manifest.cache || typeof manifest.cache !== 'object' || Array.isArray(manifest.cache)) {
    invalidReasons.push(`${label} manifest cache provenance is missing`);
  }
  return invalidReasons;
}

export function verifiedRuntimeArtifacts(value: unknown, required: string[]): boolean {
  if (!isRecord(value) || value.complete !== true || !isRecord(value.artifacts)) return false;
  const artifacts = value.artifacts;
  if (!required.every(key => isRecord(artifacts[key]) && artifacts[key].status === 'verified')) return false;
  return Object.values(artifacts).every(item => isRecord(item) &&
    ((item.status === 'verified' && typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256)) ||
      (item.status === 'not-applicable' && item.sha256 === null)));
}

export function compatibleVectorParticipation(execution: unknown, dimensions: unknown): boolean {
  return isRecord(execution) && execution.requested === true && execution.participated === true && execution.failures === 0
    && Number.isSafeInteger(execution.successes) && Number(execution.successes) >= 1 && execution.attempts === execution.successes
    && Array.isArray(execution.dimensions) && execution.dimensions.length === execution.successes
    && execution.dimensions.every(dimension => dimension === dimensions);
}
