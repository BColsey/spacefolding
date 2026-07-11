import type { RetrievalResult } from '../../src/core/retriever.js';

export const EVIDENCE_ANCHOR_SCHEMA_VERSION = 1 as const;
export const RECALL_CONTEXT_SCHEMA_VERSION = 1 as const;

export const VALIDITY_AWARE_INPUT_LIMITS = Object.freeze({
  maxAnchors: 10_000,
  maxCandidates: 10_000,
  maxCandidateTextBytes: 2 * 1024 * 1024,
  maxTotalCandidateTextBytes: 64 * 1024 * 1024,
  maxQueryBytes: 8 * 1024,
  maxStatePaths: 512,
  maxSymbols: 4_096,
  maxReasons: 256,
  maxReasonBytes: 8 * 1024,
  maxUnknownReasons: 32,
});

export type EvidenceInvalidationCondition =
  | 'source-file-changed'
  | 'span-changed'
  | 'symbol-removed'
  | 'revision-changed'
  | 'branch-changed'
  | 'test-command-changed'
  | 'error-changed';

export interface EvidenceSpanV1 {
  symbol: string;
  startLine: number;
  endLine: number;
  spanTextSha256?: string;
}

export interface EvidenceTestObservationV1 {
  commandSha256: string;
  outcome: 'pass' | 'fail';
}

/**
 * Immutable conditions recorded when a piece of evidence was observed.
 *
 * `chunkTextSha256` protects the evidence record itself. The optional source
 * and span hashes are separate because a split chunk is not byte-identical to
 * its source file, and a source file can change while an anchored span remains
 * valid.
 */
export interface EvidenceAnchorV1 {
  schemaVersion: typeof EVIDENCE_ANCHOR_SCHEMA_VERSION;
  anchorId: string;
  chunkId: string;
  corpusId: string;
  revision: string;
  branch: string | null;
  path: string;
  chunkTextSha256: string;
  sourceFileSha256?: string;
  span?: EvidenceSpanV1;
  observedAtMs: number;
  taskId?: string;
  sessionId?: string;
  test?: EvidenceTestObservationV1;
  errorSha256?: string;
  invalidatesOn: EvidenceInvalidationCondition[];
}

/**
 * Versioned sidecar rather than production `ContextChunk.metadata`. Object
 * keys are chunk ids and must exactly equal each nested anchor's `chunkId`.
 */
export interface EvidenceAnchorSidecarV1 {
  schemaVersion: typeof EVIDENCE_ANCHOR_SCHEMA_VERSION;
  anchorsByChunkId: Record<string, EvidenceAnchorV1>;
}

/** The immutable chunk fields required to validate an anchor. */
export interface AnchorCandidateChunk {
  id: string;
  corpusId: string;
  path?: string;
  text: string;
}

export type RecallCue =
  | 'current'
  | 'before'
  | 'after'
  | 'recent'
  | 'path'
  | 'symbol'
  | 'branch'
  | 'test'
  | 'error'
  | 'upgrade'
  | 'regression';

export type TemporalRecallCondition =
  | { mode: 'unknown' }
  | { mode: 'current' }
  | { mode: 'before'; atMs: number }
  | { mode: 'after'; atMs: number }
  | { mode: 'recent'; sinceMs: number };

/**
 * Explicit, caller-supplied repository state. No field is derived from the
 * wall clock or inherited process state.
 */
export interface RecallEnvironmentV1 {
  schemaVersion: typeof RECALL_CONTEXT_SCHEMA_VERSION;
  corpusId: string;
  revision: string;
  branch: string | null;
  asOfMs: number;
  currentPath?: string;
  sourceFileSha256ByPath: Record<string, string>;
  /** path -> symbol -> current span hash */
  symbolsByPath: Record<string, Record<string, string>>;
  taskId?: string;
  sessionId?: string;
  testCommandSha256?: string;
  errorSha256?: string;
}

/** Deterministically induced conditions used by the experimental reranker. */
export interface RecallContextV1 extends RecallEnvironmentV1 {
  query: string;
  temporal: TemporalRecallCondition;
  requestedBranch?: string;
  requestedTestOutcome?: 'pass' | 'fail';
  activePaths: string[];
  activeSymbols: string[];
  cues: RecallCue[];
  unknownReasons: string[];
}

export interface ValidityRerankCandidate {
  chunk: AnchorCandidateChunk;
  /** Preserved by identity; the experiment never mutates its base fields. */
  result: RetrievalResult;
}

export type ValidityStatus =
  | 'compatible'
  | 'unknown'
  | 'incompatible'
  | 'invalidated';

export interface ValidityDiagnostic {
  chunkId: string;
  status: ValidityStatus;
  signal: -1 | -0.5 | 0 | 1;
  matched: string[];
  conflicts: string[];
  invalidations: string[];
  baseRank: number;
  finalRank: number;
  rankScore: number;
}

export type ValidityRerankConfig =
  | { enabled: false }
  | {
      enabled: true;
      candidateWindow: number;
      /** Bounded contribution on the reciprocal-rank scale. */
      weight: number;
    };

export interface ValidityRerankOutput {
  ranked: ValidityRerankCandidate[];
  diagnostics: ValidityDiagnostic[];
}
