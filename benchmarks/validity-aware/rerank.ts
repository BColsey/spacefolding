import {
  assertAnchorMatchesCandidate,
  isBoundedAnchorTimestamp,
  isSafePosixRepoPath,
  isStableEvidenceId,
} from './anchor-schema.js';
import { deriveRecallContext, validateRecallEnvironment } from './conditions.js';
import { isDeepStrictEqual } from 'node:util';
import { VALIDITY_AWARE_INPUT_LIMITS } from './types.js';
import type {
  EvidenceAnchorV1,
  RecallContextV1,
  RecallCue,
  ValidityDiagnostic,
  ValidityRerankCandidate,
  ValidityRerankConfig,
  ValidityRerankOutput,
  ValidityStatus,
} from './types.js';

const RANK_FUSION_K = 60;
const MAX_CANDIDATE_WINDOW = 200;
const MAX_VALIDITY_WEIGHT = 0.25;
const VALID_CUES = new Set<RecallCue>([
  'current',
  'before',
  'after',
  'recent',
  'path',
  'symbol',
  'branch',
  'test',
  'error',
  'upgrade',
  'regression',
]);

interface Assessment {
  status: ValidityStatus;
  signal: -1 | -0.5 | 0 | 1;
  matched: string[];
  conflicts: string[];
  invalidations: string[];
}

interface RankedRecord {
  candidate: ValidityRerankCandidate;
  baseRank: number;
  assessment: Assessment;
  rankScore: number;
}

function pushUnique(values: string[], value: string): void {
  if (!values.includes(value)) values.push(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertStringArray(value: unknown, label: string): asserts value is string[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    throw new Error(`${label} must be an array of strings`);
  }
  if (new Set(value).size !== value.length) throw new Error(`${label} must not contain duplicates`);
}

function assertRecallContext(context: RecallContextV1): void {
  const environment = {
    schemaVersion: context.schemaVersion,
    corpusId: context.corpusId,
    revision: context.revision,
    branch: context.branch,
    asOfMs: context.asOfMs,
    ...(context.currentPath !== undefined ? { currentPath: context.currentPath } : {}),
    sourceFileSha256ByPath: context.sourceFileSha256ByPath,
    symbolsByPath: context.symbolsByPath,
    ...(context.taskId !== undefined ? { taskId: context.taskId } : {}),
    ...(context.sessionId !== undefined ? { sessionId: context.sessionId } : {}),
    ...(context.testCommandSha256 !== undefined ? { testCommandSha256: context.testCommandSha256 } : {}),
    ...(context.errorSha256 !== undefined ? { errorSha256: context.errorSha256 } : {}),
  };
  const validation = validateRecallEnvironment(environment);
  if (!validation.valid) throw new Error(validation.errors.join('\n'));
  if (typeof context.query !== 'string') throw new Error('recall context.query must be a string');
  assertStringArray(context.activePaths, 'recall context.activePaths');
  if (context.activePaths.length > VALIDITY_AWARE_INPUT_LIMITS.maxStatePaths) {
    throw new Error('recall context.activePaths exceeds the path limit');
  }
  for (const path of context.activePaths) {
    if (!isSafePosixRepoPath(path)) throw new Error('recall context.activePaths must contain safe POSIX paths');
  }
  assertStringArray(context.activeSymbols, 'recall context.activeSymbols');
  if (context.activeSymbols.length > VALIDITY_AWARE_INPUT_LIMITS.maxSymbols) {
    throw new Error('recall context.activeSymbols exceeds the symbol limit');
  }
  assertStringArray(context.cues, 'recall context.cues');
  if (context.cues.length > VALID_CUES.size) throw new Error('recall context.cues exceeds the cue limit');
  if (!context.cues.every((cue) => VALID_CUES.has(cue as RecallCue))) {
    throw new Error('recall context.cues contains an unsupported cue');
  }
  assertStringArray(context.unknownReasons, 'recall context.unknownReasons');
  if (
    context.unknownReasons.length > VALIDITY_AWARE_INPUT_LIMITS.maxUnknownReasons
    || context.unknownReasons.some((reason) => Buffer.byteLength(reason) > VALIDITY_AWARE_INPUT_LIMITS.maxReasonBytes)
  ) throw new Error('recall context.unknownReasons exceeds bounded diagnostics');
  if (context.requestedBranch !== undefined && (
    context.requestedBranch.length === 0
    || context.requestedBranch.length > 255
    || /[\0-\x1f\x7f\\]/.test(context.requestedBranch)
  )) throw new Error('recall context.requestedBranch is invalid');

  const derived = deriveRecallContext(context.query, environment);
  if (!isDeepStrictEqual(context, derived)) {
    throw new Error('recall context must be exactly produced by deriveRecallContext');
  }

  switch (context.temporal.mode) {
    case 'unknown':
    case 'current':
      break;
    case 'before':
    case 'after':
      if (!isBoundedAnchorTimestamp(context.temporal.atMs)) {
        throw new Error(`recall context.temporal.${context.temporal.mode}.atMs is invalid`);
      }
      break;
    case 'recent':
      if (
        !isBoundedAnchorTimestamp(context.temporal.sinceMs)
        || context.temporal.sinceMs > context.asOfMs
      ) throw new Error('recall context.temporal.recent.sinceMs is invalid');
      break;
    default: {
      const unreachable: never = context.temporal;
      throw new Error(`unsupported temporal condition: ${String(unreachable)}`);
    }
  }
}

function assertConfig(config: ValidityRerankConfig): void {
  if (!config || typeof config !== 'object' || typeof config.enabled !== 'boolean') {
    throw new Error('validity rerank config must explicitly set enabled');
  }
  const keys = Object.keys(config);
  if (!config.enabled) {
    if (keys.length !== 1 || keys[0] !== 'enabled') {
      throw new Error('disabled validity rerank config may contain only enabled');
    }
    return;
  }
  const allowed = new Set(['enabled', 'candidateWindow', 'weight']);
  for (const key of keys) {
    if (!allowed.has(key)) throw new Error(`validity rerank config has unknown field ${key}`);
  }
  if (
    !Number.isSafeInteger(config.candidateWindow)
    || config.candidateWindow < 1
    || config.candidateWindow > MAX_CANDIDATE_WINDOW
  ) {
    throw new Error(`candidateWindow must be an integer in [1, ${MAX_CANDIDATE_WINDOW}]`);
  }
  if (!Number.isFinite(config.weight) || config.weight < 0 || config.weight > MAX_VALIDITY_WEIGHT) {
    throw new Error(`weight must be finite and in [0, ${MAX_VALIDITY_WEIGHT}]`);
  }
}

function assertBasePool(
  candidates: readonly ValidityRerankCandidate[],
  expectedCorpusId?: string,
): Map<string, ValidityRerankCandidate> {
  if (candidates.length > VALIDITY_AWARE_INPUT_LIMITS.maxCandidates) {
    throw new Error(`candidates must contain at most ${VALIDITY_AWARE_INPUT_LIMITS.maxCandidates} entries`);
  }
  const candidatesById = new Map<string, ValidityRerankCandidate>();
  const validSources = new Set(['structural', 'vector', 'fts', 'graph', 'dependency']);
  let totalTextBytes = 0;
  let poolCorpusId = expectedCorpusId;
  for (const [index, candidate] of candidates.entries()) {
    if (!isRecord(candidate) || !isRecord(candidate.chunk) || !isRecord(candidate.result)) {
      throw new Error(`candidates[${index}] must contain chunk and result objects`);
    }
    if (!isStableEvidenceId(candidate.chunk.id)) {
      throw new Error(`candidates[${index}].chunk.id must be a stable identifier`);
    }
    if (!isStableEvidenceId(candidate.chunk.corpusId)) {
      throw new Error(`candidate ${candidate.chunk.id} corpusId must be a stable identifier`);
    }
    poolCorpusId ??= candidate.chunk.corpusId;
    if (candidate.chunk.corpusId !== poolCorpusId) {
      throw new Error(
        expectedCorpusId === undefined
          ? `candidate ${candidate.chunk.id} corpusId does not match the locked pool`
          : `candidate ${candidate.chunk.id} corpusId does not match recall context`,
      );
    }
    if (candidate.chunk.path !== undefined && !isSafePosixRepoPath(candidate.chunk.path)) {
      throw new Error(`candidate ${candidate.chunk.id} path must be a safe POSIX path`);
    }
    if (typeof candidate.chunk.text !== 'string') {
      throw new Error(`candidate ${candidate.chunk.id} text must be a string`);
    }
    const textBytes = Buffer.byteLength(candidate.chunk.text);
    totalTextBytes += textBytes;
    if (textBytes > VALIDITY_AWARE_INPUT_LIMITS.maxCandidateTextBytes) {
      throw new Error(`candidate ${candidate.chunk.id} text exceeds the per-candidate byte limit`);
    }
    if (candidatesById.has(candidate.chunk.id)) {
      throw new Error(`candidate chunk id ${candidate.chunk.id} is duplicated`);
    }
    candidatesById.set(candidate.chunk.id, candidate);
    if (candidate.result.chunkId !== candidate.chunk.id) {
      throw new Error(`candidate ${candidate.chunk.id} result.chunkId does not match chunk.id`);
    }
    if (!Number.isFinite(candidate.result.score)) {
      throw new Error(`candidate ${candidate.chunk.id} base score must be finite`);
    }
    if (
      !Array.isArray(candidate.result.sources)
      || candidate.result.sources.length > validSources.size
      || !candidate.result.sources.every((source) => validSources.has(source))
      || new Set(candidate.result.sources).size !== candidate.result.sources.length
    ) throw new Error(`candidate ${candidate.chunk.id} sources are invalid`);
    if (
      !Array.isArray(candidate.result.reasons)
      || candidate.result.reasons.length > VALIDITY_AWARE_INPUT_LIMITS.maxReasons
      || !candidate.result.reasons.every((reason) => (
        typeof reason === 'string'
        && Buffer.byteLength(reason) <= VALIDITY_AWARE_INPUT_LIMITS.maxReasonBytes
      ))
    ) throw new Error(`candidate ${candidate.chunk.id} reasons are invalid`);
    if (candidate.result.sourceScores !== undefined) {
      const scores = candidate.result.sourceScores;
      const expected = ['structural', 'vector', 'fts', 'graph', 'dependency', 'final'] as const;
      if (
        !isRecord(scores)
        || Object.keys(scores).length !== expected.length
        || !expected.every((key) => Number.isFinite(scores[key]))
      ) throw new Error(`candidate ${candidate.chunk.id} sourceScores are invalid`);
    }
  }
  if (totalTextBytes > VALIDITY_AWARE_INPUT_LIMITS.maxTotalCandidateTextBytes) {
    throw new Error('candidate text exceeds the locked-pool byte limit');
  }
  return candidatesById;
}

function assertLockedPool(
  candidates: readonly ValidityRerankCandidate[],
  anchors: ReadonlyMap<string, EvidenceAnchorV1>,
  corpusId: string,
): void {
  const candidatesById = assertBasePool(candidates, corpusId);
  if (anchors.size > VALIDITY_AWARE_INPUT_LIMITS.maxAnchors) {
    throw new Error(`anchors must contain at most ${VALIDITY_AWARE_INPUT_LIMITS.maxAnchors} entries`);
  }
  const anchorIds = new Set<string>();
  for (const [chunkId, anchor] of anchors) {
    if (!candidatesById.has(chunkId)) {
      throw new Error(`anchor ${anchor.anchorId} is outside the locked candidate pool`);
    }
    if (anchorIds.has(anchor.anchorId)) throw new Error(`anchorId ${anchor.anchorId} is duplicated`);
    anchorIds.add(anchor.anchorId);
    const candidate = candidatesById.get(chunkId)!;
    assertAnchorMatchesCandidate(anchor, candidate.chunk);
  }
}

function compareTemporal(anchor: EvidenceAnchorV1, context: RecallContextV1, assessment: Assessment): void {
  switch (context.temporal.mode) {
    case 'unknown':
      return;
    case 'current':
      if (anchor.observedAtMs <= context.asOfMs) pushUnique(assessment.matched, 'observation-at-or-before-current-time');
      else pushUnique(assessment.conflicts, 'observation is after current as-of time');
      return;
    case 'before':
      if (anchor.observedAtMs < context.temporal.atMs) pushUnique(assessment.matched, 'observation-before-cutoff');
      else pushUnique(assessment.conflicts, 'observation is after requested before-cutoff');
      return;
    case 'after':
      if (anchor.observedAtMs >= context.temporal.atMs) pushUnique(assessment.matched, 'observation-after-cutoff');
      else pushUnique(assessment.conflicts, 'observation is before requested after-cutoff');
      return;
    case 'recent':
      if (anchor.observedAtMs >= context.temporal.sinceMs && anchor.observedAtMs <= context.asOfMs) {
        pushUnique(assessment.matched, 'observation-in-recent-window');
      } else {
        pushUnique(assessment.conflicts, 'observation is outside requested recent window');
      }
  }
}

function assessAnchor(anchor: EvidenceAnchorV1 | undefined, context: RecallContextV1): Assessment {
  const assessment: Assessment = {
    status: 'unknown',
    signal: 0,
    matched: [],
    conflicts: [],
    invalidations: [],
  };
  if (!anchor || context.cues.length === 0) return assessment;
  // In an as-of replay this record did not exist yet. Treat it exactly like an
  // absent anchor: even a negative penalty would leak future information into
  // the historical ordering.
  if (anchor.observedAtMs > context.asOfMs) return assessment;

  const cues = new Set(context.cues);
  const invalidatesOn = new Set(anchor.invalidatesOn);
  const currentStateCue = [
    'current',
    'path',
    'symbol',
    'test',
    'error',
    'upgrade',
    'regression',
  ].some((cue) => cues.has(cue as RecallCue));

  compareTemporal(anchor, context, assessment);

  if (context.activePaths.length > 0) {
    if (context.activePaths.includes(anchor.path)) pushUnique(assessment.matched, 'query-path');
    else pushUnique(assessment.conflicts, 'anchor path does not match query path');
  }
  if (context.activeSymbols.length > 0) {
    if (anchor.span && context.activeSymbols.includes(anchor.span.symbol)) {
      pushUnique(assessment.matched, 'query-symbol');
    } else {
      pushUnique(assessment.conflicts, 'anchor symbol does not match query symbol');
    }
  }

  let strongStateMatch = false;
  const currentSymbols = anchor.span ? context.symbolsByPath[anchor.path] : undefined;
  const currentSpanHash = anchor.span ? currentSymbols?.[anchor.span.symbol] : undefined;

  if (currentStateCue && anchor.span && currentSymbols !== undefined) {
    if (currentSpanHash === undefined) {
      if (invalidatesOn.has('symbol-removed')) {
        pushUnique(assessment.invalidations, 'anchored symbol is absent');
      } else {
        pushUnique(assessment.conflicts, 'anchored symbol is absent');
      }
    } else if (anchor.span.spanTextSha256) {
      if (currentSpanHash === anchor.span.spanTextSha256) {
        strongStateMatch = true;
        pushUnique(assessment.matched, 'span-text-hash');
      } else if (invalidatesOn.has('span-changed')) {
        pushUnique(assessment.invalidations, 'anchored span text changed');
      } else {
        pushUnique(assessment.conflicts, 'anchored span text changed');
      }
    } else {
      pushUnique(assessment.matched, 'symbol-present');
    }
  }

  if (currentStateCue && anchor.sourceFileSha256) {
    const currentSourceHash = context.sourceFileSha256ByPath[anchor.path];
    if (currentSourceHash) {
      if (currentSourceHash === anchor.sourceFileSha256) {
        strongStateMatch = true;
        pushUnique(assessment.matched, 'source-file-hash');
      } else if (invalidatesOn.has('source-file-changed')) {
        pushUnique(assessment.invalidations, 'source file changed');
      } else if (!strongStateMatch) {
        pushUnique(assessment.conflicts, 'source file changed');
      } else {
        pushUnique(assessment.matched, 'source changed outside matching anchored span');
      }
    }
  }

  const requestedBranch = cues.has('branch')
    ? context.requestedBranch
    : currentStateCue
      ? context.branch ?? undefined
      : undefined;
  const branchMismatch = requestedBranch !== undefined && anchor.branch !== requestedBranch;
  if (requestedBranch !== undefined && !branchMismatch) pushUnique(assessment.matched, 'branch');
  if (branchMismatch && invalidatesOn.has('branch-changed')) {
    pushUnique(assessment.invalidations, 'branch changed');
  }

  const revisionMismatch = currentStateCue && anchor.revision !== context.revision;
  if (currentStateCue && !revisionMismatch) pushUnique(assessment.matched, 'revision');
  if (revisionMismatch && invalidatesOn.has('revision-changed')) {
    pushUnique(assessment.invalidations, 'revision changed');
  }

  // Revision/branch drift is soft when content or span proves the evidence still
  // matches. Without such proof it remains incompatible, never hard-invalid.
  if (!strongStateMatch) {
    if (branchMismatch && !invalidatesOn.has('branch-changed')) {
      pushUnique(assessment.conflicts, 'branch differs without content proof');
    }
    if (revisionMismatch && !invalidatesOn.has('revision-changed')) {
      pushUnique(assessment.conflicts, 'revision differs without content proof');
    }
  }

  if (cues.has('test') && context.testCommandSha256) {
    if (!anchor.test) {
      pushUnique(assessment.conflicts, 'anchor has no test observation');
    } else if (anchor.test.commandSha256 === context.testCommandSha256) {
      if (
        context.requestedTestOutcome !== undefined
        && anchor.test.outcome !== context.requestedTestOutcome
      ) {
        pushUnique(assessment.conflicts, 'test outcome does not match query');
      } else {
        pushUnique(assessment.matched, 'test-command');
        if (context.requestedTestOutcome !== undefined) pushUnique(assessment.matched, 'test-outcome');
      }
    } else if (invalidatesOn.has('test-command-changed')) {
      pushUnique(assessment.invalidations, 'test command changed');
    } else {
      pushUnique(assessment.conflicts, 'test command changed');
    }
  }
  if (cues.has('error') && context.errorSha256) {
    if (!anchor.errorSha256) {
      pushUnique(assessment.conflicts, 'anchor has no error fingerprint');
    } else if (anchor.errorSha256 === context.errorSha256) {
      pushUnique(assessment.matched, 'error-fingerprint');
    } else if (invalidatesOn.has('error-changed')) {
      pushUnique(assessment.invalidations, 'error fingerprint changed');
    } else {
      pushUnique(assessment.conflicts, 'error fingerprint changed');
    }
  }
  if (anchor.taskId && context.taskId) {
    if (anchor.taskId === context.taskId) pushUnique(assessment.matched, 'task');
    else if (currentStateCue) pushUnique(assessment.conflicts, 'task differs');
  }
  if (anchor.sessionId && context.sessionId) {
    if (anchor.sessionId === context.sessionId) pushUnique(assessment.matched, 'session');
    else if (currentStateCue) pushUnique(assessment.conflicts, 'session differs');
  }

  if (assessment.invalidations.length > 0) {
    assessment.status = 'invalidated';
    assessment.signal = -1;
  } else if (assessment.conflicts.length > 0) {
    assessment.status = 'incompatible';
    assessment.signal = -0.5;
  } else if (assessment.matched.length > 0) {
    assessment.status = 'compatible';
    assessment.signal = 1;
  }
  return assessment;
}

function reciprocalRank(rank: number): number {
  return 1 / (RANK_FUSION_K + rank);
}

function disabledOutput(candidates: readonly ValidityRerankCandidate[]): ValidityRerankOutput {
  return {
    ranked: [...candidates],
    diagnostics: candidates.map((candidate, index) => ({
      chunkId: candidate.chunk.id,
      status: 'unknown',
      signal: 0,
      matched: [],
      conflicts: [],
      invalidations: [],
      baseRank: index + 1,
      finalRank: index + 1,
      rankScore: reciprocalRank(index + 1),
    })),
  };
}

export function rerankByValidity(input: {
  candidates: readonly ValidityRerankCandidate[];
  anchors: ReadonlyMap<string, EvidenceAnchorV1>;
  context: RecallContextV1;
  config: ValidityRerankConfig;
}): ValidityRerankOutput {
  assertConfig(input.config);
  if (!input.config.enabled) {
    assertBasePool(input.candidates);
    return disabledOutput(input.candidates);
  }
  assertRecallContext(input.context);
  assertLockedPool(input.candidates, input.anchors, input.context.corpusId);
  if (input.candidates.length === 0) return disabledOutput(input.candidates);

  const { candidateWindow, weight } = input.config;
  const windowSize = Math.min(candidateWindow, input.candidates.length);
  const records: RankedRecord[] = input.candidates.slice(0, windowSize).map((candidate, index) => {
    const baseRank = index + 1;
    const assessment = assessAnchor(input.anchors.get(candidate.chunk.id), input.context);
    return {
      candidate,
      baseRank,
      assessment,
      rankScore: reciprocalRank(baseRank)
        + weight * assessment.signal / (RANK_FUSION_K + 1),
    };
  });

  records.sort((left, right) =>
    right.rankScore - left.rankScore
    || left.baseRank - right.baseRank
    || (left.candidate.chunk.id < right.candidate.chunk.id
      ? -1
      : left.candidate.chunk.id > right.candidate.chunk.id ? 1 : 0)
  );

  const ranked = [
    ...records.map((record) => record.candidate),
    ...input.candidates.slice(windowSize),
  ];
  const finalRankById = new Map(ranked.map((candidate, index) => [candidate.chunk.id, index + 1]));
  const recordById = new Map(records.map((record) => [record.candidate.chunk.id, record]));

  const diagnostics: ValidityDiagnostic[] = input.candidates.map((candidate, index) => {
    const baseRank = index + 1;
    const record = recordById.get(candidate.chunk.id);
    return {
      chunkId: candidate.chunk.id,
      status: record?.assessment.status ?? 'unknown',
      signal: record?.assessment.signal ?? 0,
      matched: [...(record?.assessment.matched ?? [])],
      conflicts: [...(record?.assessment.conflicts ?? [])],
      invalidations: [...(record?.assessment.invalidations ?? [])],
      baseRank,
      finalRank: finalRankById.get(candidate.chunk.id) ?? baseRank,
      rankScore: record?.rankScore ?? reciprocalRank(baseRank),
    };
  });

  return { ranked, diagnostics };
}

export const VALIDITY_RERANK_LIMITS = Object.freeze({
  rankFusionK: RANK_FUSION_K,
  maxCandidateWindow: MAX_CANDIDATE_WINDOW,
  maxWeight: MAX_VALIDITY_WEIGHT,
});
