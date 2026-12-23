import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  CHECKOUT_SNAPSHOT_POLICY_VERSION,
  CheckoutSnapshotError,
  captureDisposableCheckoutSnapshot,
  type CheckoutSnapshot,
} from './checkout-snapshot.js';
import {
  applyControlPatch,
  assertNoOpWorktree,
  captureLiveFingerprint,
  collectWorktreeChanges,
  getGitRuntimeVersion,
  inspectRepository,
  withDisposableWorktree,
  type AppliedControlPatch,
  type GitObjectFormat,
  type InspectedRepository,
  type LiveCheckoutFingerprint,
} from './git-worktree.js';
import {
  NODE_TEST_POLICY_VERSION,
  NODE_TEST_RUNTIME_VERSION,
  evaluateTaskJudge,
  type JudgeResult,
} from './judges.js';
import { parseTaskSuccessDataset } from './schema.js';
import { VITEST_POLICY_VERSION, VITEST_RUNTIME_VERSION, type VitestPolicy, type VitestRuntime } from './vitest-policy.js';
import {
  TASK_SUCCESS_CONTROL_EXPECTATIONS,
  type TaskPatch,
  type TaskSuccessControlName,
  type TaskSuccessDataset,
  type TaskSuccessExpectedOutcome,
  type TaskSuccessTask,
} from './types.js';

export const QUALIFICATION_REPORT_SCHEMA_VERSION = 1 as const;
export const QUALIFICATION_CONTRACT_VERSION = 'task-success-qualification-v1' as const;
export const JUDGE_SEMANTIC_SIGNATURE_VERSION = 'judge-semantic-v1' as const;
export const FILE_ASSERTION_POLICY_VERSION = 'file-assertion-v1' as const;
export const DISPOSABLE_CLONE_POLICY_VERSION = 'independent-git-clone-no-hardlinks-v1' as const;
export const SOURCE_FINGERPRINT_POLICY_VERSION = 'git-live-fingerprint-v1' as const;
export const PROCESS_ISOLATION_POLICY_VERSION = 'posix-process-group-v1' as const;

export const TASK_SUCCESS_CONTROL_ORDER = Object.freeze([
  'prePatch',
  'gold',
  'noOp',
  'wrong',
  'repeatedGold',
] as const satisfies readonly TaskSuccessControlName[]);

export type QualificationClassification =
  | 'accepted'
  | 'rejected'
  | 'input-invalid'
  | 'indeterminate'
  | 'safety-violation';

export const QUALIFICATION_EXIT_CODES = Object.freeze({
  accepted: 0,
  rejected: 1,
  'input-invalid': 2,
  indeterminate: 3,
  'safety-violation': 4,
} as const satisfies Record<QualificationClassification, number>);

export type QualificationReasonCode =
  | 'all_controls_matched'
  | 'checkout_mutated'
  | 'checkout_snapshot_invalid'
  | 'clone_failed'
  | 'clone_preservation_failed'
  | 'control_matched'
  | 'control_outcome_mismatch'
  | 'dataset_invalid'
  | 'judge_invalid'
  | 'judge_scratch_cleanup_failed'
  | 'patch_apply_failed'
  | 'preparation_failed'
  | 'repeated_gold_mismatch'
  | 'repository_invalid'
  | 'runtime_metadata_failed'
  | 'source_fingerprint_failed'
  | 'source_mutated'
  | 'unexpected_error'
  | 'worktree_change_mismatch';

export type ControlPreparation = 'base' | 'gold-patch' | 'no-op' | 'wrong-patch';

export interface LiveFingerprintSummary {
  headOid: string;
  indexSha256: string;
  entries: number;
  entriesSha256: string;
  digest: string;
}

export interface QualificationRuntimeMetadata {
  nodeVersion: string;
  requiredNodeTestRuntime: typeof NODE_TEST_RUNTIME_VERSION;
  gitVersion: string | null;
  platform: NodeJS.Platform;
  architecture: string;
  nodeTestPolicyVersion: typeof NODE_TEST_POLICY_VERSION;
  vitestPolicyVersion?: VitestPolicy;
  requiredVitestRuntime?: VitestRuntime;
  fileAssertionPolicyVersion: typeof FILE_ASSERTION_POLICY_VERSION;
  checkoutSnapshotPolicyVersion: typeof CHECKOUT_SNAPSHOT_POLICY_VERSION;
  disposableClonePolicyVersion: typeof DISPOSABLE_CLONE_POLICY_VERSION;
  sourceFingerprintPolicyVersion: typeof SOURCE_FINGERPRINT_POLICY_VERSION;
  processIsolationPolicyVersion: typeof PROCESS_ISOLATION_POLICY_VERSION;
  trustedRepositoryOnly: true;
  hostileCodeSandbox: false;
}

export interface ControlQualificationResult {
  name: TaskSuccessControlName;
  expected: TaskSuccessExpectedOutcome;
  preparation: ControlPreparation;
  patchSha256: string | null;
  expectedChangedPaths: string[];
  changedPathsBeforeJudge: string[] | null;
  changedPathsAfterJudge: string[] | null;
  appliedPatch: AppliedControlPatch | null;
  checkoutBefore: CheckoutSnapshot | null;
  checkoutAfter: CheckoutSnapshot | null;
  checkoutUnchanged: boolean | null;
  judge: JudgeResult | null;
  actual: JudgeResult['outcome'] | null;
  matchedExpectation: boolean | null;
  classification: QualificationClassification;
  reasonCode: QualificationReasonCode;
  durationMs: number;
}

export interface RepeatedGoldAgreement {
  checked: boolean;
  matched: boolean | null;
  signatureVersion: typeof JUDGE_SEMANTIC_SIGNATURE_VERSION;
  goldSignature: string | null;
  repeatedGoldSignature: string | null;
  checkoutSemanticMatched: boolean | null;
}

export interface TaskQualificationResult {
  taskId: string;
  baseRevision: string;
  objectFormat: GitObjectFormat | null;
  classification: QualificationClassification;
  reasonCode: QualificationReasonCode;
  controls: ControlQualificationResult[];
  repeatedGold: RepeatedGoldAgreement;
  sourceBefore: LiveFingerprintSummary | null;
  sourceAfter: LiveFingerprintSummary | null;
  sourceUnchanged: boolean | null;
  durationMs: number;
}

export interface TaskSuccessQualificationReport {
  schemaVersion: typeof QUALIFICATION_REPORT_SCHEMA_VERSION;
  contractVersion: typeof QUALIFICATION_CONTRACT_VERSION;
  classification: QualificationClassification;
  reasonCode: QualificationReasonCode;
  exitCode: number;
  declaredTasks: number;
  completedTasks: number;
  stoppedEarly: boolean;
  runtime: QualificationRuntimeMetadata;
  tasks: TaskQualificationResult[];
  durationMs: number;
}

interface ControlSpec {
  name: TaskSuccessControlName;
  expected: TaskSuccessExpectedOutcome;
  preparation: ControlPreparation;
  patch: TaskPatch | null;
}

const CLASSIFICATION_PRECEDENCE: Record<QualificationClassification, number> = {
  accepted: 0,
  rejected: 1,
  'input-invalid': 2,
  indeterminate: 3,
  'safety-violation': 4,
};

function runtimeMetadata(gitVersion: string | null): QualificationRuntimeMetadata {
  return {
    nodeVersion: process.versions.node,
    requiredNodeTestRuntime: NODE_TEST_RUNTIME_VERSION,
    gitVersion,
    platform: process.platform,
    architecture: process.arch,
    nodeTestPolicyVersion: NODE_TEST_POLICY_VERSION,
    vitestPolicyVersion: VITEST_POLICY_VERSION,
    requiredVitestRuntime: VITEST_RUNTIME_VERSION,
    fileAssertionPolicyVersion: FILE_ASSERTION_POLICY_VERSION,
    checkoutSnapshotPolicyVersion: CHECKOUT_SNAPSHOT_POLICY_VERSION,
    disposableClonePolicyVersion: DISPOSABLE_CLONE_POLICY_VERSION,
    sourceFingerprintPolicyVersion: SOURCE_FINGERPRINT_POLICY_VERSION,
    processIsolationPolicyVersion: PROCESS_ISOLATION_POLICY_VERSION,
    trustedRepositoryOnly: true,
    hostileCodeSandbox: false,
  };
}

function summarizeFingerprint(fingerprint: LiveCheckoutFingerprint): LiveFingerprintSummary {
  return {
    headOid: fingerprint.headOid,
    indexSha256: fingerprint.indexSha256,
    entries: fingerprint.entries,
    entriesSha256: fingerprint.entriesSha256,
    digest: fingerprint.digest,
  };
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value) => right.includes(value));
}

function sortedPaths(paths: readonly string[]): string[] {
  return [...paths].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
}

function checkoutUnchanged(before: CheckoutSnapshot, after: CheckoutSnapshot): boolean {
  return before.semanticSha256 === after.semanticSha256
    && before.mutationSha256 === after.mutationSha256;
}

function controlSpec(task: TaskSuccessTask, name: TaskSuccessControlName): ControlSpec {
  if (name === 'gold' || name === 'repeatedGold') {
    return {
      name,
      expected: TASK_SUCCESS_CONTROL_EXPECTATIONS[name],
      preparation: 'gold-patch',
      patch: task.goldPatch,
    };
  }
  if (name === 'wrong') {
    return {
      name,
      expected: TASK_SUCCESS_CONTROL_EXPECTATIONS[name],
      preparation: 'wrong-patch',
      patch: task.wrongPatch,
    };
  }
  return {
    name,
    expected: TASK_SUCCESS_CONTROL_EXPECTATIONS[name],
    preparation: name === 'noOp' ? 'no-op' : 'base',
    patch: null,
  };
}

function baseControlResult(spec: ControlSpec, startedAt: number): ControlQualificationResult {
  return {
    name: spec.name,
    expected: spec.expected,
    preparation: spec.preparation,
    patchSha256: spec.patch?.sha256 ?? null,
    expectedChangedPaths: sortedPaths(spec.patch?.touchedFiles ?? []),
    changedPathsBeforeJudge: null,
    changedPathsAfterJudge: null,
    appliedPatch: null,
    checkoutBefore: null,
    checkoutAfter: null,
    checkoutUnchanged: null,
    judge: null,
    actual: null,
    matchedExpectation: null,
    classification: 'indeterminate',
    reasonCode: 'unexpected_error',
    durationMs: performance.now() - startedAt,
  };
}

function finishControl(
  result: ControlQualificationResult,
  startedAt: number,
  classification: QualificationClassification,
  reasonCode: QualificationReasonCode,
): ControlQualificationResult {
  return {
    ...result,
    classification,
    reasonCode,
    durationMs: performance.now() - startedAt,
  };
}

function beforeSnapshotClassification(error: unknown): QualificationClassification {
  if (!(error instanceof CheckoutSnapshotError)) return 'indeterminate';
  return [
    'depth-limit',
    'entry-limit',
    'file-limit',
    'path-limit',
    'special-file',
    'symlink-target-limit',
    'total-limit',
    'unsafe-name',
  ].includes(error.code) ? 'input-invalid' : 'indeterminate';
}

async function executeControl(
  task: TaskSuccessTask,
  spec: ControlSpec,
  worktreePath: string,
): Promise<ControlQualificationResult> {
  const startedAt = performance.now();
  let result = baseControlResult(spec, startedAt);

  try {
    if (task.judge.kind === 'vitest') {
      (await import('./vitest-judge.js')).prepareVitestDependencies(worktreePath);
    }
    if (spec.patch === null) {
      await assertNoOpWorktree(worktreePath);
    } else {
      result = { ...result, appliedPatch: await applyControlPatch(worktreePath, spec.patch) };
    }
  } catch {
    return finishControl(
      result,
      startedAt,
      'input-invalid',
      spec.patch === null ? 'preparation_failed' : 'patch_apply_failed',
    );
  }

  let changedPathsBeforeJudge: string[];
  try {
    changedPathsBeforeJudge = await collectWorktreeChanges(worktreePath);
  } catch {
    return finishControl(result, startedAt, 'indeterminate', 'preparation_failed');
  }
  result = { ...result, changedPathsBeforeJudge };
  if (!sameStringSet(changedPathsBeforeJudge, result.expectedChangedPaths)) {
    return finishControl(result, startedAt, 'input-invalid', 'worktree_change_mismatch');
  }

  let checkoutBefore: CheckoutSnapshot;
  try {
    checkoutBefore = captureDisposableCheckoutSnapshot(worktreePath);
  } catch (error) {
    return finishControl(
      result,
      startedAt,
      beforeSnapshotClassification(error),
      'checkout_snapshot_invalid',
    );
  }
  result = { ...result, checkoutBefore };

  let judge: JudgeResult | null = null;
  try {
    judge = await evaluateTaskJudge(task.judge, worktreePath, task.execution);
  } catch {
    // The post-judge snapshot remains authoritative even after an unexpected judge error.
  }
  result = { ...result, judge, actual: judge?.outcome ?? null };

  let checkoutAfter: CheckoutSnapshot;
  try {
    checkoutAfter = captureDisposableCheckoutSnapshot(worktreePath);
  } catch {
    return finishControl(result, startedAt, 'safety-violation', 'checkout_mutated');
  }
  const unchanged = checkoutUnchanged(checkoutBefore, checkoutAfter);
  result = { ...result, checkoutAfter, checkoutUnchanged: unchanged };
  if (!unchanged) return finishControl(result, startedAt, 'safety-violation', 'checkout_mutated');

  let changedPathsAfterJudge: string[];
  try {
    changedPathsAfterJudge = await collectWorktreeChanges(worktreePath);
  } catch {
    return finishControl(result, startedAt, 'safety-violation', 'worktree_change_mismatch');
  }
  result = { ...result, changedPathsAfterJudge };
  if (!sameStringSet(changedPathsAfterJudge, result.expectedChangedPaths)) {
    return finishControl(result, startedAt, 'safety-violation', 'worktree_change_mismatch');
  }

  if (judge === null) return finishControl(result, startedAt, 'indeterminate', 'judge_invalid');
  if (judge.outcome === 'invalid') {
    if (judge.reasonCode === 'judge_checkout_mutated') {
      return finishControl(result, startedAt, 'safety-violation', 'checkout_mutated');
    }
    if (judge.reasonCode === 'judge_scratch_cleanup_failed') {
      return finishControl(result, startedAt, 'safety-violation', 'judge_scratch_cleanup_failed');
    }
    return finishControl(result, startedAt, 'indeterminate', 'judge_invalid');
  }

  const matchedExpectation = judge.outcome === spec.expected;
  result = { ...result, matchedExpectation };
  return finishControl(
    result,
    startedAt,
    matchedExpectation ? 'accepted' : 'rejected',
    matchedExpectation ? 'control_matched' : 'control_outcome_mismatch',
  );
}

async function runControl(
  task: TaskSuccessTask,
  repository: InspectedRepository,
  name: TaskSuccessControlName,
): Promise<ControlQualificationResult> {
  const startedAt = performance.now();
  const spec = controlSpec(task, name);
  let callbackCompleted = false;
  let callbackResult: ControlQualificationResult | null = null;
  try {
    return await withDisposableWorktree(repository, async (worktreePath) => {
      try {
        callbackResult = await executeControl(task, spec, worktreePath);
      } catch {
        callbackResult = finishControl(
          baseControlResult(spec, startedAt),
          startedAt,
          'indeterminate',
          'unexpected_error',
        );
      }
      callbackCompleted = true;
      return callbackResult;
    });
  } catch {
    const fallback = callbackResult ?? baseControlResult(spec, startedAt);
    return finishControl(
      fallback,
      startedAt,
      callbackCompleted ? 'safety-violation' : 'indeterminate',
      callbackCompleted ? 'clone_preservation_failed' : 'clone_failed',
    );
  }
}

export function semanticJudgeSignature(control: ControlQualificationResult): string | null {
  if (control.judge === null || control.checkoutBefore === null) return null;
  const judge = control.judge;
  const processSummary = judge.process === null ? null : {
    status: judge.process.status,
    exitCode: judge.process.exitCode,
    signal: judge.process.signal,
  };
  const nodeSummary = judge.nodeTestSummary === null ? null : {
    schemaVersion: judge.nodeTestSummary.schemaVersion,
    policyVersion: judge.nodeTestSummary.policyVersion,
    nodeVersion: judge.nodeTestSummary.nodeVersion,
    classification: judge.nodeTestSummary.classification,
    invalidReason: judge.nodeTestSummary.invalidReason,
    counts: { ...judge.nodeTestSummary.counts },
    files: judge.nodeTestSummary.files.map((file) => ({
      path: file.path,
      outcome: file.outcome,
      signal: file.signal,
      counts: { ...file.counts },
    })),
    eventDigest: judge.nodeTestSummary.eventDigest,
    nodeSummarySuccess: judge.nodeTestSummary.nodeSummarySuccess,
  };
  const assertions = judge.assertions.map((assertion) => ({
    path: assertion.path,
    operator: assertion.operator,
    outcome: assertion.outcome,
    reasonCode: assertion.reasonCode,
  }));
  return createHash('sha256').update(JSON.stringify({
    signatureVersion: JUDGE_SEMANTIC_SIGNATURE_VERSION,
    checkoutSemanticSha256: control.checkoutBefore.semanticSha256,
    outcome: judge.outcome,
    reasonCode: judge.reasonCode,
    process: processSummary,
    nodeTestSummary: nodeSummary,
    ...(judge.vitestSummary ? {vitestSummary:judge.vitestSummary} : {}),
    assertions,
  })).digest('hex');
}

function repeatedGoldAgreement(controls: readonly ControlQualificationResult[]): RepeatedGoldAgreement {
  const gold = controls.find((control) => control.name === 'gold');
  const repeatedGold = controls.find((control) => control.name === 'repeatedGold');
  const goldSignature = gold ? semanticJudgeSignature(gold) : null;
  const repeatedGoldSignature = repeatedGold ? semanticJudgeSignature(repeatedGold) : null;
  const checkoutSemanticMatched = gold?.checkoutBefore && repeatedGold?.checkoutBefore
    ? gold.checkoutBefore.semanticSha256 === repeatedGold.checkoutBefore.semanticSha256
    : null;
  const checked = goldSignature !== null
    && repeatedGoldSignature !== null
    && checkoutSemanticMatched !== null;
  return {
    checked,
    matched: checked
      ? goldSignature === repeatedGoldSignature && checkoutSemanticMatched === true
      : null,
    signatureVersion: JUDGE_SEMANTIC_SIGNATURE_VERSION,
    goldSignature,
    repeatedGoldSignature,
    checkoutSemanticMatched,
  };
}

function highestClassification(
  values: readonly { classification: QualificationClassification }[],
): QualificationClassification {
  return values.reduce<QualificationClassification>((highest, value) => (
    CLASSIFICATION_PRECEDENCE[value.classification] > CLASSIFICATION_PRECEDENCE[highest]
      ? value.classification
      : highest
  ), 'accepted');
}

function firstReasonForClassification(
  values: readonly { classification: QualificationClassification; reasonCode: QualificationReasonCode }[],
  classification: QualificationClassification,
  fallback: QualificationReasonCode,
): QualificationReasonCode {
  return values.find((value) => value.classification === classification)?.reasonCode ?? fallback;
}

function emptyRepeatedGold(): RepeatedGoldAgreement {
  return {
    checked: false,
    matched: null,
    signatureVersion: JUDGE_SEMANTIC_SIGNATURE_VERSION,
    goldSignature: null,
    repeatedGoldSignature: null,
    checkoutSemanticMatched: null,
  };
}

async function qualifyTask(task: TaskSuccessTask): Promise<TaskQualificationResult> {
  const startedAt = performance.now();
  const base: {
    taskId: string;
    baseRevision: string;
    objectFormat: GitObjectFormat | null;
    controls: ControlQualificationResult[];
    repeatedGold: RepeatedGoldAgreement;
    sourceBefore: LiveFingerprintSummary | null;
    sourceAfter: LiveFingerprintSummary | null;
    sourceUnchanged: boolean | null;
  } = {
    taskId: task.id,
    baseRevision: task.repository.baseRevision,
    objectFormat: null,
    controls: [] as ControlQualificationResult[],
    repeatedGold: emptyRepeatedGold(),
    sourceBefore: null,
    sourceAfter: null,
    sourceUnchanged: null,
  };

  let repository: InspectedRepository;
  try {
    repository = await inspectRepository(task.repository.path, task.repository.baseRevision);
  } catch {
    return {
      ...base,
      classification: 'input-invalid',
      reasonCode: 'repository_invalid',
      durationMs: performance.now() - startedAt,
    };
  }
  base.objectFormat = repository.objectFormat;

  let sourceBefore: LiveCheckoutFingerprint;
  try {
    sourceBefore = await captureLiveFingerprint(repository);
    base.sourceBefore = summarizeFingerprint(sourceBefore);
  } catch {
    return {
      ...base,
      classification: 'indeterminate',
      reasonCode: 'source_fingerprint_failed',
      durationMs: performance.now() - startedAt,
    };
  }

  let vitestRuntime: string | undefined;
  for (const name of TASK_SUCCESS_CONTROL_ORDER) {
    const control = await runControl(task, repository, name);
    const observedRuntime = control.judge?.vitestSummary?.runtimeSha256;
    if (observedRuntime !== undefined) {
      if (vitestRuntime !== undefined && observedRuntime !== vitestRuntime) {
        control.judge = { ...control.judge!, outcome: 'invalid', reasonCode: 'judge_summary_mismatch' };
        control.actual = 'invalid';
        control.matchedExpectation = null;
        control.classification = 'indeterminate';
        control.reasonCode = 'judge_invalid';
      }
      vitestRuntime ??= observedRuntime;
    }
    base.controls.push(control);
    if (control.classification === 'safety-violation') break;
  }

  let sourceAfter: LiveCheckoutFingerprint | null = null;
  try {
    sourceAfter = await captureLiveFingerprint(repository);
    base.sourceAfter = summarizeFingerprint(sourceAfter);
    base.sourceUnchanged = sourceBefore.digest === sourceAfter.digest;
  } catch {
    base.sourceUnchanged = null;
  }

  base.repeatedGold = repeatedGoldAgreement(base.controls);
  let classification = highestClassification(base.controls);
  let reasonCode = firstReasonForClassification(
    base.controls,
    classification,
    classification === 'accepted' ? 'all_controls_matched' : 'unexpected_error',
  );
  if (
    base.repeatedGold.checked
    && base.repeatedGold.matched === false
    && CLASSIFICATION_PRECEDENCE[classification] < CLASSIFICATION_PRECEDENCE['input-invalid']
  ) {
    classification = 'rejected';
    reasonCode = 'repeated_gold_mismatch';
  }
  if (sourceAfter === null) {
    classification = 'safety-violation';
    reasonCode = 'source_fingerprint_failed';
  } else if (base.sourceUnchanged === false) {
    classification = 'safety-violation';
    reasonCode = 'source_mutated';
  } else if (classification === 'accepted') {
    reasonCode = 'all_controls_matched';
  }

  return {
    ...base,
    classification,
    reasonCode,
    durationMs: performance.now() - startedAt,
  };
}

function emptyReport(
  startedAt: number,
  classification: QualificationClassification,
  reasonCode: QualificationReasonCode,
  declaredTasks: number,
  gitVersion: string | null,
): TaskSuccessQualificationReport {
  return {
    schemaVersion: QUALIFICATION_REPORT_SCHEMA_VERSION,
    contractVersion: QUALIFICATION_CONTRACT_VERSION,
    classification,
    reasonCode,
    exitCode: QUALIFICATION_EXIT_CODES[classification],
    declaredTasks,
    completedTasks: 0,
    stoppedEarly: true,
    runtime: runtimeMetadata(gitVersion),
    tasks: [],
    durationMs: performance.now() - startedAt,
  };
}

/** Qualify a dataset without invoking an agent or changing a production runtime surface. */
export async function qualifyTaskSuccessDataset(input: unknown): Promise<TaskSuccessQualificationReport> {
  const startedAt = performance.now();
  let dataset: TaskSuccessDataset;
  try {
    dataset = parseTaskSuccessDataset(input, 'qualification dataset');
  } catch {
    return emptyReport(startedAt, 'input-invalid', 'dataset_invalid', 0, null);
  }
  // Do not silently run an archived or mixed-policy dataset on another runtime.
  if (dataset.tasks.some(({ judge }) => judge.kind === 'vitest' && judge.policyId !== VITEST_POLICY_VERSION)) {
    return emptyReport(startedAt, 'input-invalid', 'dataset_invalid', dataset.tasks.length, null);
  }

  let gitVersion: string;
  try {
    gitVersion = await getGitRuntimeVersion();
  } catch {
    return emptyReport(
      startedAt,
      'indeterminate',
      'runtime_metadata_failed',
      dataset.tasks.length,
      null,
    );
  }

  const tasks: TaskQualificationResult[] = [];
  for (const task of dataset.tasks) {
    const qualified = await qualifyTask(task);
    tasks.push(qualified);
    if (qualified.classification === 'safety-violation') break;
  }

  const classification = highestClassification(tasks);
  const reasonCode = firstReasonForClassification(
    tasks,
    classification,
    classification === 'accepted' ? 'all_controls_matched' : 'unexpected_error',
  );
  return {
    schemaVersion: QUALIFICATION_REPORT_SCHEMA_VERSION,
    contractVersion: QUALIFICATION_CONTRACT_VERSION,
    classification,
    reasonCode,
    exitCode: QUALIFICATION_EXIT_CODES[classification],
    declaredTasks: dataset.tasks.length,
    completedTasks: tasks.length,
    stoppedEarly: tasks.length < dataset.tasks.length,
    runtime: runtimeMetadata(gitVersion),
    tasks,
    durationMs: performance.now() - startedAt,
  };
}

export function qualificationExitCode(
  report: Pick<TaskSuccessQualificationReport, 'classification'>,
): number {
  return QUALIFICATION_EXIT_CODES[report.classification];
}
