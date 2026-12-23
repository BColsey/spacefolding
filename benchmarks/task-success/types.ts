export const TASK_SUCCESS_SCHEMA_VERSION = 1 as const;

export const TASK_SUCCESS_CONTROL_EXPECTATIONS = {
  prePatch: 'fail',
  gold: 'pass',
  noOp: 'fail',
  wrong: 'fail',
  repeatedGold: 'pass',
} as const;

export type TaskSuccessControlName = keyof typeof TASK_SUCCESS_CONTROL_EXPECTATIONS;
export type TaskSuccessExpectedOutcome =
  (typeof TASK_SUCCESS_CONTROL_EXPECTATIONS)[TaskSuccessControlName];

export interface TaskSuccessDataset {
  schemaVersion: typeof TASK_SUCCESS_SCHEMA_VERSION;
  tasks: TaskSuccessTask[];
}

export interface TaskSuccessTask {
  schemaVersion: typeof TASK_SUCCESS_SCHEMA_VERSION;
  id: string;
  repository: TaskRepository;
  task: TaskPrompt;
  goldPatch: TaskPatch;
  wrongPatch: TaskPatch;
  judge: TaskJudge;
  hiddenEvidence: HiddenEvidenceDeclaration;
  execution: TaskExecutionLimits;
  reproducibility: TaskReproducibility;
}

/** The only task fields future agent/context arms are allowed to receive. */
export interface TaskSuccessPublicTask {
  schemaVersion: typeof TASK_SUCCESS_SCHEMA_VERSION;
  id: string;
  text: string;
}

export interface TaskRepository {
  /** Absolute, lexically normalized path to the operator-trusted source checkout. */
  path: string;
  /** Full Git object ID. Resolution against the repository happens in the runner. */
  baseRevision: string;
}

export interface TaskPrompt {
  text: string;
  contamination: TaskContamination;
}

export interface TaskContamination {
  mentionsTouchedFiles: boolean;
  includesGoldPatch: boolean;
  includesJudgeEvidence: boolean;
}

export interface TaskPatch {
  format: 'git-unified-diff';
  content: string;
  sha256: string;
  touchedFiles: string[];
  hunks: TaskPatchHunk[];
}

export interface TaskPatchHunk {
  path: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
}

export type TaskJudge = ScopedCommandJudge | FileAssertionJudge | VitestJudge;

/** Hidden evaluator-owned tests, executed only by the separately versioned Vitest policy. */
export interface VitestJudge {
  kind: 'vitest';
  policyId: import('./vitest-policy.js').VitestPolicy;
  tests: Array<{ path: string; content: string; sha256: string }>;
}

/**
 * A task selects a runner-owned policy and supplies only scoped arguments.
 * It cannot select an executable or prepend interpreter flags.
 */
export interface ScopedCommandJudge {
  kind: 'scoped-command';
  policyId: 'node-test';
  args: string[];
  scope: string[];
}

export interface FileAssertionJudge {
  kind: 'file-assertion';
  assertions: FileAssertion[];
}

export type FileAssertion =
  | FilePresenceAssertion
  | FileContentAssertion;

export interface FilePresenceAssertion {
  path: string;
  operator: 'exists' | 'not-exists';
}

export interface FileContentAssertion {
  path: string;
  operator: 'contains' | 'not-contains' | 'equals' | 'sha256';
  value: string;
}

/** Every listed field is excluded from future agent/context-arm inputs. */
export interface HiddenEvidenceDeclaration {
  goldPatch: true;
  wrongPatch: true;
  judge: true;
  touchedHunks: true;
}

export interface TaskExecutionLimits {
  timeoutMs: number;
  maxOutputBytes: number;
  /** Keys only. Values come from the runner-owned command policy. */
  envAllowlist: string[];
}

export interface TaskReproducibility {
  source: 'synthetic' | 'commit-derived';
  /** Fix/source commit for mined tasks; null for synthetic fixtures. */
  sourceRevision: string | null;
  generator: string;
}

export interface TaskSuccessValidationResult {
  valid: boolean;
  errors: string[];
}
