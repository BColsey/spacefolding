import { createHash } from 'node:crypto';
import {
  DISPOSABLE_CLONE_POLICY_VERSION,
  FILE_ASSERTION_POLICY_VERSION,
  JUDGE_SEMANTIC_SIGNATURE_VERSION,
  PROCESS_ISOLATION_POLICY_VERSION,
  QUALIFICATION_CONTRACT_VERSION,
  QUALIFICATION_EXIT_CODES,
  QUALIFICATION_REPORT_SCHEMA_VERSION,
  SOURCE_FINGERPRINT_POLICY_VERSION,
  TASK_SUCCESS_CONTROL_ORDER,
  semanticJudgeSignature,
  type ControlQualificationResult,
  type QualificationClassification,
  type QualificationReasonCode,
  type TaskSuccessQualificationReport,
} from './qualification-runner.js';
import { CHECKOUT_SNAPSHOT_POLICY_VERSION } from './checkout-snapshot.js';
import { NODE_TEST_POLICY_VERSION, NODE_TEST_RUNTIME_VERSION } from './judges.js';
import { isVitestPolicy, parseVitestSummary, VITEST_RUNTIMES } from './vitest-policy.js';
import { parseTaskSuccessDataset } from './schema.js';
import {
  TASK_SUCCESS_CONTROL_EXPECTATIONS,
  TASK_SUCCESS_SCHEMA_VERSION,
  type TaskSuccessControlName,
  type TaskSuccessDataset,
  type TaskSuccessTask,
} from './types.js';

export const RETAINED_QUALIFICATION_SCHEMA_VERSION = 1 as const;
export const RETAINED_QUALIFICATION_PROTOCOL_VERSION =
  'task-success-retained-qualification-v1' as const;
export const RETAINED_QUALIFICATION_LEDGER_SCHEMA_VERSION = 1 as const;
export const RETAINED_QUALIFICATION_MANIFEST_SCHEMA_VERSION = 1 as const;

export type RetainedQualificationUnrunReason = 'qualification-stopped-early';
export type RetainedQualificationArtifactKind = 'qualified-dataset' | 'ledger';

/** Exact task-success input shape; retention metadata belongs in the ledger/manifest. */
export type RetainedQualifiedDataset = TaskSuccessDataset;

export interface RetainedQualificationSourceInput {
  path: string;
  rawBytes: string;
}

export interface RetainedQualificationSourceInputs {
  dataset: RetainedQualificationSourceInput;
  qualificationReport: RetainedQualificationSourceInput;
}

export interface RetainedQualificationLedgerEntry {
  taskId: string;
  originalIndex: number;
  qualificationTaskIndex: number | null;
  classification: QualificationClassification | null;
  reasonCode: QualificationReasonCode | null;
  accepted: boolean;
  retained: boolean;
  unrunReason: RetainedQualificationUnrunReason | null;
}

export interface RetainedQualificationLedger {
  schemaVersion: typeof RETAINED_QUALIFICATION_LEDGER_SCHEMA_VERSION;
  protocolVersion: typeof RETAINED_QUALIFICATION_PROTOCOL_VERSION;
  sourceTaskCount: number;
  retainedTaskCount: number;
  completedQualificationTasks: number;
  stoppedEarly: boolean;
  safetyViolationForcedEmpty: boolean;
  entries: RetainedQualificationLedgerEntry[];
}

export interface RetainedQualificationArtifactManifestEntry {
  kind: RetainedQualificationArtifactKind;
  path: string;
  bytes: number;
  sha256: string;
}

export interface RetainedQualificationManifest {
  schemaVersion: typeof RETAINED_QUALIFICATION_MANIFEST_SCHEMA_VERSION;
  protocolVersion: typeof RETAINED_QUALIFICATION_PROTOCOL_VERSION;
  empiricalClaimMade: false;
  retention: {
    status: 'qualified' | 'aborted-no-accepted-tasks' | 'aborted-safety-violation';
    retainedTaskCount: number;
    qualifiedDatasetPublished: boolean;
    safetyViolationForcedEmpty: boolean;
  };
  identities: {
    schema: {
      taskSuccessDataset: typeof TASK_SUCCESS_SCHEMA_VERSION;
      qualificationReport: typeof QUALIFICATION_REPORT_SCHEMA_VERSION;
      retainedQualification: typeof RETAINED_QUALIFICATION_SCHEMA_VERSION;
      ledger: typeof RETAINED_QUALIFICATION_LEDGER_SCHEMA_VERSION;
      manifest: typeof RETAINED_QUALIFICATION_MANIFEST_SCHEMA_VERSION;
    };
    control: {
      order: typeof TASK_SUCCESS_CONTROL_ORDER;
      expectations: typeof TASK_SUCCESS_CONTROL_EXPECTATIONS;
    };
    policy: {
      qualificationContractVersion: typeof QUALIFICATION_CONTRACT_VERSION;
      retainedQualificationProtocolVersion: typeof RETAINED_QUALIFICATION_PROTOCOL_VERSION;
      qualificationRuntimePolicies: Pick<
        TaskSuccessQualificationReport['runtime'],
        | 'nodeTestPolicyVersion'
        | 'vitestPolicyVersion'
        | 'requiredVitestRuntime'
        | 'fileAssertionPolicyVersion'
        | 'checkoutSnapshotPolicyVersion'
        | 'disposableClonePolicyVersion'
        | 'sourceFingerprintPolicyVersion'
        | 'processIsolationPolicyVersion'
        | 'trustedRepositoryOnly'
        | 'hostileCodeSandbox'
      >;
    };
    runtime: {
      qualification: TaskSuccessQualificationReport['runtime'];
      retention: {
        nodeVersion: string;
        platform: NodeJS.Platform;
        architecture: string;
      };
    };
  };
  source: {
    dataset: {
      path: string;
      bytes: number;
      sha256: string;
      taskCount: number;
      taskIdsSha256: string;
    };
    qualificationReport: {
      path: string;
      bytes: number;
      sha256: string;
      classification: QualificationClassification;
      reasonCode: QualificationReasonCode;
      exitCode: number;
      declaredTasks: number;
      completedTasks: number;
      stoppedEarly: boolean;
      taskIdsSha256: string;
    };
  };
  artifacts: RetainedQualificationArtifactManifestEntry[];
}

export interface RetainedQualificationBuild {
  qualifiedDataset: RetainedQualifiedDataset;
  ledger: RetainedQualificationLedger;
  manifestWithoutArtifacts: RetainedQualificationManifest;
}

export class RetainedQualificationError extends Error {
  constructor(
    readonly reasonCode: string,
    message: string,
  ) {
    super(message);
    this.name = 'RetainedQualificationError';
  }
}

export function stableJsonBytes(value: unknown): string {
  const canonicalize = (entry: unknown): unknown => {
    if (Array.isArray(entry)) return entry.map(canonicalize);
    if (typeof entry !== 'object' || entry === null) return entry;
    const source = entry as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort(
      (left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)),
    )) {
      sorted[key] = canonicalize(source[key]);
    }
    return sorted;
  };
  return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

export function sha256Bytes(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function artifactEntry(
  kind: RetainedQualificationArtifactKind,
  path: string,
  bytes: string,
): RetainedQualificationArtifactManifestEntry {
  return {
    kind,
    path,
    bytes: Buffer.byteLength(bytes, 'utf8'),
    sha256: sha256Bytes(bytes),
  };
}

export function withRetainedQualificationArtifacts(
  manifest: RetainedQualificationManifest,
  artifacts: readonly RetainedQualificationArtifactManifestEntry[],
): RetainedQualificationManifest {
  return {
    ...manifest,
    artifacts: [...artifacts],
  };
}

function taskIdsSha256(taskIds: readonly string[]): string {
  return sha256Bytes(stableJsonBytes(taskIds));
}

function fail(reasonCode: string, message: string): never {
  throw new RetainedQualificationError(reasonCode, message);
}

function parseSourceJson(rawBytes: string, label: string): unknown {
  try {
    return JSON.parse(rawBytes) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    fail('source_bytes_invalid', `${label} must contain valid JSON: ${detail}`);
  }
}

const SHA256 = /^[0-9a-f]{64}$/;
const FULL_GIT_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const CLASSIFICATIONS = new Set<QualificationClassification>(Object.keys(
  QUALIFICATION_EXIT_CODES,
) as QualificationClassification[]);
const REASON_CODES = new Set<QualificationReasonCode>([
  'all_controls_matched',
  'checkout_mutated',
  'checkout_snapshot_invalid',
  'clone_failed',
  'clone_preservation_failed',
  'control_matched',
  'control_outcome_mismatch',
  'dataset_invalid',
  'judge_invalid',
  'judge_scratch_cleanup_failed',
  'patch_apply_failed',
  'preparation_failed',
  'repeated_gold_mismatch',
  'repository_invalid',
  'runtime_metadata_failed',
  'source_fingerprint_failed',
  'source_mutated',
  'unexpected_error',
  'worktree_change_mismatch',
]);
const CLASSIFICATION_PRECEDENCE: Record<QualificationClassification, number> = {
  accepted: 0,
  rejected: 1,
  'input-invalid': 2,
  indeterminate: 3,
  'safety-violation': 4,
};

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail('qualification_report_invalid', `${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], label: string): void {
  const actual = Object.keys(value).sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
  const expected = [...keys].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    fail('qualification_report_invalid', `${label} must contain exactly: ${expected.join(', ')}`);
  }
}

function finiteDuration(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    fail('qualification_report_invalid', `${label} must be a finite non-negative number`);
  }
  return value;
}

function boundedInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    fail('qualification_report_invalid', `${label} must be a non-negative safe integer`);
  }
  return value as number;
}

function digest(value: unknown, label: string): string {
  if (typeof value !== 'string' || !SHA256.test(value)) {
    fail('qualification_report_invalid', `${label} must be a lowercase SHA-256 digest`);
  }
  return value;
}

function classification(value: unknown, label: string): QualificationClassification {
  if (typeof value !== 'string' || !CLASSIFICATIONS.has(value as QualificationClassification)) {
    fail('qualification_report_invalid', `${label} is not a qualification classification`);
  }
  return value as QualificationClassification;
}

function reasonCode(value: unknown, label: string): QualificationReasonCode {
  if (typeof value !== 'string' || !REASON_CODES.has(value as QualificationReasonCode)) {
    fail('qualification_report_invalid', `${label} is not a qualification reason code`);
  }
  return value as QualificationReasonCode;
}

function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    fail('qualification_report_invalid', `${label} must be a string array`);
  }
  if (new Set(value).size !== value.length) {
    fail('qualification_report_invalid', `${label} must not contain duplicates`);
  }
  return value as string[];
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

function expectedControl(task: TaskSuccessTask, name: TaskSuccessControlName): {
  expected: 'pass' | 'fail';
  preparation: 'base' | 'gold-patch' | 'no-op' | 'wrong-patch';
  patchSha256: string | null;
  changedPaths: string[];
} {
  const sorted = (paths: readonly string[]) => [...paths].sort(
    (left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)),
  );
  if (name === 'gold' || name === 'repeatedGold') {
    return {
      expected: TASK_SUCCESS_CONTROL_EXPECTATIONS[name],
      preparation: 'gold-patch',
      patchSha256: task.goldPatch.sha256,
      changedPaths: sorted(task.goldPatch.touchedFiles),
    };
  }
  if (name === 'wrong') {
    return {
      expected: TASK_SUCCESS_CONTROL_EXPECTATIONS[name],
      preparation: 'wrong-patch',
      patchSha256: task.wrongPatch.sha256,
      changedPaths: sorted(task.wrongPatch.touchedFiles),
    };
  }
  return {
    expected: TASK_SUCCESS_CONTROL_EXPECTATIONS[name],
    preparation: name === 'noOp' ? 'no-op' : 'base',
    patchSha256: null,
    changedPaths: [],
  };
}

function validateRuntime(value: unknown, dataset: TaskSuccessDataset): void {
  const runtime = record(value, 'qualification report.runtime');
  const vitest = dataset.tasks.some(({ judge }) => judge.kind === 'vitest')
    || Object.hasOwn(runtime, 'vitestPolicyVersion') || Object.hasOwn(runtime, 'requiredVitestRuntime');
  exactKeys(runtime, [
    'nodeVersion', 'requiredNodeTestRuntime', 'gitVersion', 'platform', 'architecture',
    'nodeTestPolicyVersion', 'fileAssertionPolicyVersion', 'checkoutSnapshotPolicyVersion',
    'disposableClonePolicyVersion', 'sourceFingerprintPolicyVersion',
    'processIsolationPolicyVersion', 'trustedRepositoryOnly', 'hostileCodeSandbox',
    ...(vitest ? ['vitestPolicyVersion', 'requiredVitestRuntime'] : []),
  ], 'qualification report.runtime');
  if (vitest && (!isVitestPolicy(runtime.vitestPolicyVersion)
    || runtime.requiredVitestRuntime !== VITEST_RUNTIMES[runtime.vitestPolicyVersion]
    || dataset.tasks.some(({ judge }) => judge.kind === 'vitest' && judge.policyId !== runtime.vitestPolicyVersion))) {
    fail('qualification_report_invalid', 'qualification report Vitest policy identity is invalid');
  }
  if (typeof runtime.nodeVersion !== 'string' || runtime.nodeVersion.length === 0) {
    fail('qualification_report_invalid', 'qualification report.runtime.nodeVersion is invalid');
  }
  if (runtime.requiredNodeTestRuntime !== NODE_TEST_RUNTIME_VERSION
    || runtime.nodeTestPolicyVersion !== NODE_TEST_POLICY_VERSION
    || runtime.fileAssertionPolicyVersion !== FILE_ASSERTION_POLICY_VERSION
    || runtime.checkoutSnapshotPolicyVersion !== CHECKOUT_SNAPSHOT_POLICY_VERSION
    || runtime.disposableClonePolicyVersion !== DISPOSABLE_CLONE_POLICY_VERSION
    || runtime.sourceFingerprintPolicyVersion !== SOURCE_FINGERPRINT_POLICY_VERSION
    || runtime.processIsolationPolicyVersion !== PROCESS_ISOLATION_POLICY_VERSION
    || runtime.trustedRepositoryOnly !== true
    || runtime.hostileCodeSandbox !== false) {
    fail('qualification_report_invalid', 'qualification report.runtime policy identity is invalid');
  }
  if (runtime.gitVersion !== null && (typeof runtime.gitVersion !== 'string' || runtime.gitVersion.length === 0)) {
    fail('qualification_report_invalid', 'qualification report.runtime.gitVersion is invalid');
  }
  if (typeof runtime.platform !== 'string' || runtime.platform.length === 0
    || typeof runtime.architecture !== 'string' || runtime.architecture.length === 0) {
    fail('qualification_report_invalid', 'qualification report.runtime platform identity is invalid');
  }
}

function validateFingerprint(value: unknown, label: string): Record<string, unknown> | null {
  if (value === null) return null;
  const fingerprint = record(value, label);
  exactKeys(fingerprint, ['headOid', 'indexSha256', 'entries', 'entriesSha256', 'digest'], label);
  if (typeof fingerprint.headOid !== 'string' || !FULL_GIT_OID.test(fingerprint.headOid)) {
    fail('qualification_report_invalid', `${label}.headOid is invalid`);
  }
  digest(fingerprint.indexSha256, `${label}.indexSha256`);
  boundedInteger(fingerprint.entries, `${label}.entries`);
  digest(fingerprint.entriesSha256, `${label}.entriesSha256`);
  digest(fingerprint.digest, `${label}.digest`);
  return fingerprint;
}

function validateCheckout(value: unknown, label: string): Record<string, unknown> | null {
  if (value === null) return null;
  const checkout = record(value, label);
  exactKeys(checkout, [
    'policyVersion', 'entries', 'regularFiles', 'directories', 'symlinks', 'logicalBytes',
    'semanticSha256', 'mutationSha256', 'excludedTopLevelGit',
  ], label);
  if (checkout.policyVersion !== CHECKOUT_SNAPSHOT_POLICY_VERSION || checkout.excludedTopLevelGit !== true) {
    fail('qualification_report_invalid', `${label} policy identity is invalid`);
  }
  for (const key of ['entries', 'regularFiles', 'directories', 'symlinks', 'logicalBytes']) {
    boundedInteger(checkout[key], `${label}.${key}`);
  }
  digest(checkout.semanticSha256, `${label}.semanticSha256`);
  digest(checkout.mutationSha256, `${label}.mutationSha256`);
  return checkout;
}

function validateJudge(value: unknown, task: TaskSuccessTask, expected: 'pass' | 'fail', label: string): void {
  const judge = record(value, label);
  const declaredJudge = task.judge;
  exactKeys(judge, ['outcome', 'reasonCode', 'durationMs', 'process', 'assertions', 'nodeTestSummary', ...(declaredJudge.kind === 'vitest' ? ['vitestSummary'] : [])], label);
  if (judge.outcome !== expected) fail('qualification_report_invalid', `${label}.outcome does not match control`);
  finiteDuration(judge.durationMs, `${label}.durationMs`);
  if (!Array.isArray(judge.assertions)) fail('qualification_report_invalid', `${label}.assertions must be an array`);

  if (declaredJudge.kind === 'file-assertion') {
    if (judge.process !== null || judge.nodeTestSummary !== null
      || judge.assertions.length !== declaredJudge.assertions.length) {
      fail('qualification_report_invalid', `${label} does not match the file-assertion policy`);
    }
    let failed = false;
    judge.assertions.forEach((entry, index) => {
      const assertion = record(entry, `${label}.assertions[${index}]`);
      exactKeys(assertion, ['path', 'operator', 'outcome', 'reasonCode'], `${label}.assertions[${index}]`);
      const declared = declaredJudge.assertions[index];
      if (!declared || assertion.path !== declared.path || assertion.operator !== declared.operator
        || !['pass', 'fail'].includes(assertion.outcome as string)) {
        fail('qualification_report_invalid', `${label}.assertions[${index}] does not match the task judge`);
      }
      if (assertion.reasonCode !== (assertion.outcome === 'pass' ? 'judge_passed' : 'assertion_failed')) {
        fail('qualification_report_invalid', `${label}.assertions[${index}].reasonCode is inconsistent`);
      }
      failed ||= assertion.outcome === 'fail';
    });
    if ((expected === 'pass' && failed) || (expected === 'fail' && !failed)) {
      fail('qualification_report_invalid', `${label}.assertions do not derive the judge outcome`);
    }
    if (judge.reasonCode !== (expected === 'pass' ? 'judge_passed' : 'assertion_failed')) {
      fail('qualification_report_invalid', `${label}.reasonCode does not derive from assertions`);
    }
    return;
  }

  if (judge.assertions.length !== 0) fail('qualification_report_invalid', `${label}.assertions must be empty`);
  const process = record(judge.process, `${label}.process`);
  exactKeys(process, [
    'status', 'exitCode', 'signal', 'stdoutBytes', 'stderrBytes', 'outputBytes',
    'stdoutSha256', 'stderrSha256',
  ], `${label}.process`);
  if (process.status !== (expected === 'pass' ? 'exited' : 'nonzero')
    || process.exitCode !== (expected === 'pass' ? 0 : 1) || process.signal !== null) {
    fail('qualification_report_invalid', `${label}.process does not derive the judge outcome`);
  }
  for (const key of ['stdoutBytes', 'stderrBytes', 'outputBytes']) {
    boundedInteger(process[key], `${label}.process.${key}`);
  }
  if (process.outputBytes !== (process.stdoutBytes as number) + (process.stderrBytes as number)) {
    fail('qualification_report_invalid', `${label}.process output byte accounting is inconsistent`);
  }
  digest(process.stdoutSha256, `${label}.process.stdoutSha256`);
  digest(process.stderrSha256, `${label}.process.stderrSha256`);

  if (declaredJudge.kind === 'vitest') {
    const summary = parseVitestSummary(judge.vitestSummary, declaredJudge.tests.map(test => test.path), declaredJudge.policyId);
    if (judge.nodeTestSummary !== null || !summary || summary.classification !== expected || summary.invalidReason !== null
      || judge.reasonCode !== (expected === 'pass' ? 'judge_passed' : 'judge_tests_failed')) {
      fail('qualification_report_invalid', `${label} does not derive the versioned Vitest outcome`);
    }
    return;
  }

  const summary = record(judge.nodeTestSummary, `${label}.nodeTestSummary`);
  exactKeys(summary, [
    'schemaVersion', 'policyVersion', 'nodeVersion', 'classification', 'invalidReason',
    'counts', 'files', 'eventDigest', 'nodeSummarySuccess',
  ], `${label}.nodeTestSummary`);
  if (summary.schemaVersion !== 1 || summary.policyVersion !== NODE_TEST_POLICY_VERSION
    || summary.nodeVersion !== NODE_TEST_RUNTIME_VERSION || summary.classification !== expected
    || summary.invalidReason !== null || summary.nodeSummarySuccess !== (expected === 'pass')) {
    fail('qualification_report_invalid', `${label}.nodeTestSummary does not derive the judge outcome`);
  }
  digest(summary.eventDigest, `${label}.nodeTestSummary.eventDigest`);
  const countKeys = [
    'actual', 'executed', 'passed', 'failed', 'skipped', 'todo', 'suites',
    'failedSuites', 'cancelled', 'loadFailures',
  ] as const;
  const counts = record(summary.counts, `${label}.nodeTestSummary.counts`);
  exactKeys(counts, countKeys, `${label}.nodeTestSummary.counts`);
  for (const key of countKeys) boundedInteger(counts[key], `${label}.nodeTestSummary.counts.${key}`);
  if (counts.executed !== (counts.passed as number) + (counts.failed as number)
    || counts.actual !== (counts.passed as number) + (counts.failed as number)
      + (counts.skipped as number) + (counts.todo as number) + (counts.cancelled as number)
    || (counts.failedSuites as number) > (counts.suites as number)) {
    fail('qualification_report_invalid', `${label}.nodeTestSummary count arithmetic is inconsistent`);
  }
  if (!Array.isArray(summary.files) || summary.files.length !== declaredJudge.args.length) {
    fail('qualification_report_invalid', `${label}.nodeTestSummary.files do not match task targets`);
  }
  const fileCountKeys = [
    'actual', 'executed', 'passed', 'failed', 'skipped', 'todo', 'suites',
    'failedSuites', 'cancelled',
  ] as const;
  const summed = {
    actual: 0,
    executed: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    todo: 0,
    suites: 0,
    failedSuites: 0,
    cancelled: 0,
  };
  let allFilesPassed = true;
  let someFileFailed = false;
  summary.files.forEach((entry, index) => {
    const file = record(entry, `${label}.nodeTestSummary.files[${index}]`);
    exactKeys(file, ['path', 'outcome', 'signal', 'counts'], `${label}.nodeTestSummary.files[${index}]`);
    if (file.path !== declaredJudge.args[index] || !['pass', 'fail', 'invalid'].includes(file.outcome as string)
      || (file.signal !== null && typeof file.signal !== 'string')) {
      fail('qualification_report_invalid', `${label}.nodeTestSummary.files[${index}] is invalid`);
    }
    const fileCounts = record(file.counts, `${label}.nodeTestSummary.files[${index}].counts`);
    exactKeys(fileCounts, fileCountKeys, `${label}.nodeTestSummary.files[${index}].counts`);
    for (const key of fileCountKeys) {
      boundedInteger(fileCounts[key], `${label}.nodeTestSummary.files[${index}].counts.${key}`);
    }
    if (fileCounts.executed !== (fileCounts.passed as number) + (fileCounts.failed as number)
      || fileCounts.actual !== (fileCounts.passed as number) + (fileCounts.failed as number)
        + (fileCounts.skipped as number) + (fileCounts.todo as number)
        + (fileCounts.cancelled as number)
      || (fileCounts.failedSuites as number) > (fileCounts.suites as number)) {
      fail(
        'qualification_report_invalid',
        `${label}.nodeTestSummary.files[${index}] count arithmetic is inconsistent`,
      );
    }
    for (const key of fileCountKeys) summed[key] += fileCounts[key] as number;
    allFilesPassed &&= file.outcome === 'pass';
    someFileFailed ||= file.outcome === 'fail';
  });
  for (const key of fileCountKeys) {
    if (summed[key] !== counts[key]) {
      fail('qualification_report_invalid', `${label}.nodeTestSummary file totals are inconsistent`);
    }
  }
  if ((counts.loadFailures as number) > summary.files.length) {
    fail('qualification_report_invalid', `${label}.nodeTestSummary load failures are inconsistent`);
  }
  if (expected === 'pass') {
    if ((counts.executed as number) < 1 || counts.failed !== 0 || counts.failedSuites !== 0
      || counts.cancelled !== 0 || counts.loadFailures !== 0 || !allFilesPassed) {
      fail('qualification_report_invalid', `${label}.nodeTestSummary cannot be a pass`);
    }
  } else if ((counts.failed as number) + (counts.failedSuites as number) < 1 || !someFileFailed) {
    fail('qualification_report_invalid', `${label}.nodeTestSummary cannot be a failure`);
  }
  if (judge.reasonCode !== (expected === 'pass' ? 'judge_passed' : 'judge_tests_failed')) {
    fail('qualification_report_invalid', `${label}.reasonCode does not derive from Node tests`);
  }
}

function validateControl(
  value: unknown,
  task: TaskSuccessTask,
  expectedName: TaskSuccessControlName,
  label: string,
): QualificationClassification {
  const control = record(value, label);
  exactKeys(control, [
    'name', 'expected', 'preparation', 'patchSha256', 'expectedChangedPaths',
    'changedPathsBeforeJudge', 'changedPathsAfterJudge', 'appliedPatch', 'checkoutBefore',
    'checkoutAfter', 'checkoutUnchanged', 'judge', 'actual', 'matchedExpectation',
    'classification', 'reasonCode', 'durationMs',
  ], label);
  const contract = expectedControl(task, expectedName);
  if (control.name !== expectedName || control.expected !== contract.expected
    || control.preparation !== contract.preparation || control.patchSha256 !== contract.patchSha256) {
    fail('qualification_report_invalid', `${label} is not bound to the source task control contract`);
  }
  const expectedPaths = stringArray(control.expectedChangedPaths, `${label}.expectedChangedPaths`);
  if (!sameStrings(expectedPaths, contract.changedPaths)) {
    fail('qualification_report_invalid', `${label}.expectedChangedPaths do not match the source patch`);
  }
  const changedBefore = control.changedPathsBeforeJudge === null
    ? null
    : stringArray(control.changedPathsBeforeJudge, `${label}.changedPathsBeforeJudge`);
  const changedAfter = control.changedPathsAfterJudge === null
    ? null
    : stringArray(control.changedPathsAfterJudge, `${label}.changedPathsAfterJudge`);
  let applied: Record<string, unknown> | null = null;
  if (control.appliedPatch !== null) {
    applied = record(control.appliedPatch, `${label}.appliedPatch`);
    exactKeys(applied, ['sha256', 'modifiedPaths'], `${label}.appliedPatch`);
    digest(applied.sha256, `${label}.appliedPatch.sha256`);
    stringArray(applied.modifiedPaths, `${label}.appliedPatch.modifiedPaths`);
    if (contract.patchSha256 === null || applied.sha256 !== contract.patchSha256
      || !sameStrings(applied.modifiedPaths as string[], contract.changedPaths)) {
      fail('qualification_report_invalid', `${label}.appliedPatch does not match the source patch`);
    }
  }
  const before = validateCheckout(control.checkoutBefore, `${label}.checkoutBefore`);
  const after = validateCheckout(control.checkoutAfter, `${label}.checkoutAfter`);
  const resultClassification = classification(control.classification, `${label}.classification`);
  const resultReason = reasonCode(control.reasonCode, `${label}.reasonCode`);
  finiteDuration(control.durationMs, `${label}.durationMs`);
  if (![null, 'pass', 'fail', 'invalid'].includes(control.actual as string | null)
    || ![true, false, null].includes(control.matchedExpectation as boolean | null)
    || ![true, false, null].includes(control.checkoutUnchanged as boolean | null)) {
    fail('qualification_report_invalid', `${label} has invalid outcome state`);
  }
  if (after !== null && before === null) {
    fail('qualification_report_invalid', `${label}.checkoutAfter requires checkoutBefore`);
  }
  if (before !== null && after !== null) {
    const unchanged = before.semanticSha256 === after.semanticSha256
      && before.mutationSha256 === after.mutationSha256;
    if (control.checkoutUnchanged !== unchanged) {
      fail('qualification_report_invalid', `${label}.checkoutUnchanged does not derive from snapshots`);
    }
  } else if (control.checkoutUnchanged !== null) {
    fail('qualification_report_invalid', `${label}.checkoutUnchanged requires both snapshots`);
  }
  if (changedAfter !== null && (before === null || after === null || control.checkoutUnchanged !== true)) {
    fail('qualification_report_invalid', `${label}.changedPathsAfterJudge requires an unchanged checkout`);
  }

  let judgeOutcome: 'pass' | 'fail' | 'invalid' | null = null;
  if (control.judge !== null) {
    const judge = record(control.judge, `${label}.judge`);
    if (!['pass', 'fail', 'invalid'].includes(judge.outcome as string)) {
      fail('qualification_report_invalid', `${label}.judge.outcome is invalid`);
    }
    judgeOutcome = judge.outcome as 'pass' | 'fail' | 'invalid';
    if (judgeOutcome === 'pass' || judgeOutcome === 'fail') {
      validateJudge(control.judge, task, judgeOutcome, `${label}.judge`);
    } else {
      exactKeys(judge, ['outcome', 'reasonCode', 'durationMs', 'process', 'assertions', 'nodeTestSummary'], `${label}.judge`);
      if (typeof judge.reasonCode !== 'string' || judge.reasonCode.length === 0
        || !Array.isArray(judge.assertions)) {
        fail('qualification_report_invalid', `${label}.judge invalid outcome evidence is malformed`);
      }
      finiteDuration(judge.durationMs, `${label}.judge.durationMs`);
      if (judge.process !== null) record(judge.process, `${label}.judge.process`);
      if (judge.nodeTestSummary !== null) record(judge.nodeTestSummary, `${label}.judge.nodeTestSummary`);
    }
  }
  if (control.actual !== judgeOutcome) {
    fail('qualification_report_invalid', `${label}.actual does not derive from the judge`);
  }

  const preparedPatch = contract.patchSha256 === null ? applied === null : applied !== null;
  const noLateEvidence = changedAfter === null && before === null && after === null
    && control.checkoutUnchanged === null && control.judge === null && control.actual === null
    && control.matchedExpectation === null;
  const fullyPrepared = preparedPatch && changedBefore !== null
    && sameStrings(changedBefore, contract.changedPaths);
  const fullStableJudgement = fullyPrepared && changedAfter !== null
    && sameStrings(changedAfter, contract.changedPaths) && before !== null && after !== null
    && control.checkoutUnchanged === true;

  if (resultClassification === 'accepted') {
    if (resultReason !== 'control_matched' || control.actual !== contract.expected
      || control.matchedExpectation !== true || control.checkoutUnchanged !== true
      || !fullStableJudgement || control.judge === null) {
      fail('qualification_report_invalid', `${label} cannot be an accepted control`);
    }
  } else if (resultClassification === 'rejected') {
    if (resultReason !== 'control_outcome_mismatch' || !fullStableJudgement
      || (control.actual !== 'pass' && control.actual !== 'fail')
      || control.actual === contract.expected || control.matchedExpectation !== false) {
      fail('qualification_report_invalid', `${label} cannot be a rejected control`);
    }
  } else if (resultClassification === 'input-invalid') {
    if (control.actual !== null || control.matchedExpectation !== null || !noLateEvidence) {
      fail('qualification_report_invalid', `${label} cannot be an input-invalid control`);
    }
    if (resultReason === 'patch_apply_failed' || resultReason === 'preparation_failed') {
      const expectedReason = contract.patchSha256 === null ? 'preparation_failed' : 'patch_apply_failed';
      if (resultReason !== expectedReason || applied !== null || changedBefore !== null) {
        fail('qualification_report_invalid', `${label} preparation failure evidence is inconsistent`);
      }
    } else if (resultReason === 'worktree_change_mismatch') {
      if (!preparedPatch || changedBefore === null || sameStrings(changedBefore, contract.changedPaths)) {
        fail('qualification_report_invalid', `${label} worktree mismatch evidence is inconsistent`);
      }
    } else if (resultReason === 'checkout_snapshot_invalid') {
      if (!fullyPrepared) {
        fail('qualification_report_invalid', `${label} snapshot failure evidence is inconsistent`);
      }
    } else {
      fail('qualification_report_invalid', `${label} has an impossible input-invalid reason`);
    }
  } else if (resultClassification === 'indeterminate') {
    if (control.matchedExpectation !== null) {
      fail('qualification_report_invalid', `${label} cannot match an indeterminate outcome`);
    }
    if (resultReason === 'clone_failed' || resultReason === 'unexpected_error') {
      if (applied !== null || changedBefore !== null || !noLateEvidence) {
        fail('qualification_report_invalid', `${label} early indeterminate evidence is inconsistent`);
      }
    } else if (resultReason === 'preparation_failed') {
      if (!preparedPatch || changedBefore !== null || !noLateEvidence) {
        fail('qualification_report_invalid', `${label} preparation evidence is inconsistent`);
      }
    } else if (resultReason === 'checkout_snapshot_invalid') {
      if (!fullyPrepared || !noLateEvidence) {
        fail('qualification_report_invalid', `${label} snapshot evidence is inconsistent`);
      }
    } else if (resultReason === 'judge_invalid') {
      if (!fullStableJudgement || (judgeOutcome !== null && judgeOutcome !== 'invalid')) {
        fail('qualification_report_invalid', `${label} invalid-judge evidence is inconsistent`);
      }
    } else {
      fail('qualification_report_invalid', `${label} has an impossible indeterminate reason`);
    }
  } else if (![
    'checkout_mutated',
    'worktree_change_mismatch',
    'judge_scratch_cleanup_failed',
    'clone_preservation_failed',
  ].includes(resultReason)) {
    fail('qualification_report_invalid', `${label} has an impossible safety-violation reason`);
  }
  return resultClassification;
}

function validateRepeatedGold(
  value: unknown,
  controls: readonly unknown[],
  accepted: boolean,
  label: string,
): Record<string, unknown> {
  const repeated = record(value, label);
  exactKeys(repeated, [
    'checked', 'matched', 'signatureVersion', 'goldSignature', 'repeatedGoldSignature',
    'checkoutSemanticMatched',
  ], label);
  if (repeated.signatureVersion !== JUDGE_SEMANTIC_SIGNATURE_VERSION
    || typeof repeated.checked !== 'boolean'
    || ![true, false, null].includes(repeated.matched as boolean | null)
    || ![true, false, null].includes(repeated.checkoutSemanticMatched as boolean | null)) {
    fail('qualification_report_invalid', `${label} has invalid fields`);
  }
  for (const key of ['goldSignature', 'repeatedGoldSignature'] as const) {
    if (repeated[key] !== null) digest(repeated[key], `${label}.${key}`);
  }
  const gold = controls[1] === undefined ? null : record(controls[1], `${label}.goldControl`);
  const repeatedControl = controls[4] === undefined
    ? null
    : record(controls[4], `${label}.repeatedGoldControl`);
  const goldCheckout = gold?.checkoutBefore === null || gold === null
    ? null
    : record(gold.checkoutBefore, `${label}.goldControl.checkoutBefore`);
  const repeatedCheckout = repeatedControl?.checkoutBefore === null || repeatedControl === null
    ? null
    : record(repeatedControl.checkoutBefore, `${label}.repeatedGoldControl.checkoutBefore`);
  const goldSignatureAvailable = gold !== null && gold.judge !== null && goldCheckout !== null;
  const repeatedSignatureAvailable = repeatedControl !== null
    && repeatedControl.judge !== null && repeatedCheckout !== null;
  if ((repeated.goldSignature !== null) !== goldSignatureAvailable
    || (repeated.repeatedGoldSignature !== null) !== repeatedSignatureAvailable) {
    fail('qualification_report_invalid', `${label} signatures do not derive from control evidence`);
  }
  const expectedCheckoutMatched = goldCheckout !== null && repeatedCheckout !== null
    ? goldCheckout.semanticSha256 === repeatedCheckout.semanticSha256
    : null;
  if (repeated.checkoutSemanticMatched !== expectedCheckoutMatched) {
    fail('qualification_report_invalid', `${label}.checkoutSemanticMatched does not derive from controls`);
  }
  const expectedChecked = goldSignatureAvailable && repeatedSignatureAvailable
    && expectedCheckoutMatched !== null;
  if (repeated.checked !== expectedChecked) {
    fail('qualification_report_invalid', `${label}.checked does not derive from controls`);
  }
  const expectedMatched = expectedChecked
    ? repeated.goldSignature === repeated.repeatedGoldSignature && expectedCheckoutMatched === true
    : null;
  if (repeated.matched !== expectedMatched) {
    fail('qualification_report_invalid', `${label}.matched does not derive from controls`);
  }
  if (accepted && (repeated.checked !== true || repeated.matched !== true
    || repeated.checkoutSemanticMatched !== true || repeated.goldSignature === null
    || repeated.goldSignature !== repeated.repeatedGoldSignature)) {
    fail('qualification_report_invalid', `${label} does not prove repeated-gold agreement`);
  }
  return repeated;
}

function validateTaskResult(value: unknown, task: TaskSuccessTask, label: string): QualificationClassification {
  const result = record(value, label);
  exactKeys(result, [
    'taskId', 'baseRevision', 'objectFormat', 'classification', 'reasonCode', 'controls',
    'repeatedGold', 'sourceBefore', 'sourceAfter', 'sourceUnchanged', 'durationMs',
  ], label);
  if (result.taskId !== task.id || result.baseRevision !== task.repository.baseRevision
    || !['sha1', 'sha256', null].includes(result.objectFormat as string | null)) {
    fail('qualification_report_invalid', `${label} is not bound to the source task`);
  }
  const resultClassification = classification(result.classification, `${label}.classification`);
  const resultReason = reasonCode(result.reasonCode, `${label}.reasonCode`);
  finiteDuration(result.durationMs, `${label}.durationMs`);
  if (!Array.isArray(result.controls) || result.controls.length > TASK_SUCCESS_CONTROL_ORDER.length) {
    fail('qualification_report_invalid', `${label}.controls is invalid`);
  }
  const controlClassifications = result.controls.map((control, index) => validateControl(
    control,
    task,
    TASK_SUCCESS_CONTROL_ORDER[index],
    `${label}.controls[${index}]`,
  ));
  const repeated = validateRepeatedGold(
    result.repeatedGold,
    result.controls,
    resultClassification === 'accepted',
    `${label}.repeatedGold`,
  );
  if (task.judge.kind === 'vitest' && resultClassification === 'accepted') {
    const controls = result.controls as ControlQualificationResult[];
    const runtimes = controls.map(control => control.judge?.vitestSummary?.runtimeSha256);
    if (new Set(runtimes).size !== 1 || runtimes[0] === undefined
      || repeated.goldSignature !== semanticJudgeSignature(controls[1])
      || repeated.repeatedGoldSignature !== semanticJudgeSignature(controls[4])) {
      fail('qualification_report_invalid', `${label} Vitest runtime/signatures do not derive from all five controls`);
    }
  }
  const sourceBefore = validateFingerprint(result.sourceBefore, `${label}.sourceBefore`);
  const sourceAfter = validateFingerprint(result.sourceAfter, `${label}.sourceAfter`);
  if (![true, false, null].includes(result.sourceUnchanged as boolean | null)) {
    fail('qualification_report_invalid', `${label}.sourceUnchanged is invalid`);
  }

  if (result.objectFormat === null) {
    if (resultClassification !== 'input-invalid' || resultReason !== 'repository_invalid'
      || result.controls.length !== 0 || sourceBefore !== null || sourceAfter !== null
      || result.sourceUnchanged !== null) {
      fail('qualification_report_invalid', `${label} is not a valid repository-inspection failure`);
    }
    return resultClassification;
  }

  const expectedObjectFormat = task.repository.baseRevision.length === 40 ? 'sha1' : 'sha256';
  if (result.objectFormat !== expectedObjectFormat) {
    fail('qualification_report_invalid', `${label}.objectFormat does not match the source revision`);
  }
  if (sourceBefore === null) {
    if (resultClassification !== 'indeterminate' || resultReason !== 'source_fingerprint_failed'
      || result.controls.length !== 0 || sourceAfter !== null || result.sourceUnchanged !== null) {
      fail('qualification_report_invalid', `${label} is not a valid source-fingerprint failure`);
    }
    return resultClassification;
  }
  // The operator checkout may be newer than the historical task base checked out in each clone.
  if ((sourceBefore.headOid as string).length !== task.repository.baseRevision.length) {
    fail('qualification_report_invalid', `${label}.sourceBefore uses a different Git object format`);
  }
  if (result.controls.length === 0) {
    fail('qualification_report_invalid', `${label} must contain an attempted control`);
  }
  const safetyControlIndex = controlClassifications.indexOf('safety-violation');
  if (safetyControlIndex !== -1 && safetyControlIndex !== result.controls.length - 1) {
    fail('qualification_report_invalid', `${label} continued controls after a safety violation`);
  }
  if (result.controls.length < TASK_SUCCESS_CONTROL_ORDER.length
    && safetyControlIndex !== result.controls.length - 1) {
    fail('qualification_report_invalid', `${label} has an impossible partial control sequence`);
  }

  if (sourceAfter === null) {
    if (resultClassification !== 'safety-violation' || resultReason !== 'source_fingerprint_failed'
      || result.sourceUnchanged !== null) {
      fail('qualification_report_invalid', `${label} does not derive from a failed final fingerprint`);
    }
    return resultClassification;
  }
  if ((sourceAfter.headOid as string).length !== task.repository.baseRevision.length) {
    fail('qualification_report_invalid', `${label}.sourceAfter uses a different Git object format`);
  }
  const sourceUnchanged = sourceBefore.digest === sourceAfter.digest;
  if (result.sourceUnchanged !== sourceUnchanged) {
    fail('qualification_report_invalid', `${label}.sourceUnchanged does not derive from fingerprints`);
  }
  if (!sourceUnchanged) {
    if (resultClassification !== 'safety-violation' || resultReason !== 'source_mutated') {
      fail('qualification_report_invalid', `${label} does not derive from source mutation`);
    }
    return resultClassification;
  }
  if (sourceBefore.headOid !== sourceAfter.headOid
    || sourceBefore.indexSha256 !== sourceAfter.indexSha256
    || sourceBefore.entries !== sourceAfter.entries
    || sourceBefore.entriesSha256 !== sourceAfter.entriesSha256) {
    fail('qualification_report_invalid', `${label} unchanged source fingerprints are inconsistent`);
  }

  let derivedClassification = controlClassifications.reduce<QualificationClassification>((current, entry) => (
    CLASSIFICATION_PRECEDENCE[entry] > CLASSIFICATION_PRECEDENCE[current] ? entry : current
  ), 'accepted');
  let derivedReason = (result.controls as Record<string, unknown>[]).find(
    (control) => control.classification === derivedClassification,
  )?.reasonCode as QualificationReasonCode | undefined;
  if (repeated.checked === true && repeated.matched === false
    && CLASSIFICATION_PRECEDENCE[derivedClassification]
      < CLASSIFICATION_PRECEDENCE['input-invalid']) {
    derivedClassification = 'rejected';
    derivedReason = 'repeated_gold_mismatch';
  } else if (derivedClassification === 'accepted') {
    derivedReason = 'all_controls_matched';
  }
  if (resultClassification !== derivedClassification || resultReason !== derivedReason) {
    fail('qualification_report_invalid', `${label} classification/reason do not derive from controls`);
  }
  return resultClassification;
}

function validateQualificationReport(
  dataset: TaskSuccessDataset,
  input: unknown,
): TaskSuccessQualificationReport {
  const report = record(input, 'qualification report');
  exactKeys(report, [
    'schemaVersion', 'contractVersion', 'classification', 'reasonCode', 'exitCode',
    'declaredTasks', 'completedTasks', 'stoppedEarly', 'runtime', 'tasks', 'durationMs',
  ], 'qualification report');
  if (report.schemaVersion !== QUALIFICATION_REPORT_SCHEMA_VERSION
    || report.contractVersion !== QUALIFICATION_CONTRACT_VERSION) {
    fail('qualification_report_invalid', 'qualification report schema/contract identity is invalid');
  }
  const reportClassification = classification(report.classification, 'qualification report.classification');
  const reportReason = reasonCode(report.reasonCode, 'qualification report.reasonCode');
  if (report.exitCode !== QUALIFICATION_EXIT_CODES[reportClassification]) {
    fail('qualification_report_invalid', 'qualification report.exitCode does not match classification');
  }
  const declared = boundedInteger(report.declaredTasks, 'qualification report.declaredTasks');
  const completed = boundedInteger(report.completedTasks, 'qualification report.completedTasks');
  if (declared !== dataset.tasks.length || completed > declared
    || !Array.isArray(report.tasks) || completed !== report.tasks.length
    || report.stoppedEarly !== (completed < declared)) {
    fail('qualification_report_invalid', 'qualification report task counts are inconsistent');
  }
  validateRuntime(report.runtime, dataset);
  finiteDuration(report.durationMs, 'qualification report.durationMs');
  const taskClassifications = report.tasks.map((taskResult, index) => validateTaskResult(
    taskResult,
    dataset.tasks[index],
    `qualification report.tasks[${index}]`,
  ));
  const highest = taskClassifications.reduce<QualificationClassification>((current, entry) => (
    CLASSIFICATION_PRECEDENCE[entry] > CLASSIFICATION_PRECEDENCE[current] ? entry : current
  ), 'accepted');
  if (completed === 0) {
    if (reportClassification !== 'indeterminate' || reportReason !== 'runtime_metadata_failed') {
      fail('qualification_report_invalid', 'an empty valid-dataset report must be a runtime-metadata failure');
    }
  } else {
    if (reportClassification !== highest) {
      fail('qualification_report_invalid', 'qualification report classification does not derive from tasks');
    }
    const first = (report.tasks as Record<string, unknown>[]).find(
      (task) => task.classification === highest,
    );
    if (!first || reportReason !== first.reasonCode) {
      fail('qualification_report_invalid', 'qualification report reasonCode does not derive from tasks');
    }
  }
  const safetyIndex = taskClassifications.indexOf('safety-violation');
  if (safetyIndex !== -1 && safetyIndex !== taskClassifications.length - 1) {
    fail('qualification_report_invalid', 'qualification report continued after a safety violation');
  }
  if (completed > 0 && completed < declared
    && taskClassifications[taskClassifications.length - 1] !== 'safety-violation') {
    fail(
      'qualification_report_invalid',
      'only a safety violation may stop qualification early',
    );
  }
  return input as TaskSuccessQualificationReport;
}

function hasSafetyViolation(report: TaskSuccessQualificationReport): boolean {
  return report.classification === 'safety-violation'
    || report.tasks.some((task) => task.classification === 'safety-violation')
    || report.tasks.some((task) => (
      task.controls.some((control) => control.classification === 'safety-violation')
    ));
}

function crossCheckQualificationReport(
  dataset: TaskSuccessDataset,
  report: TaskSuccessQualificationReport,
): void {
  if (dataset.schemaVersion !== TASK_SUCCESS_SCHEMA_VERSION) {
    fail('dataset_schema_mismatch', `dataset schemaVersion must be ${TASK_SUCCESS_SCHEMA_VERSION}`);
  }
  if (report.schemaVersion !== QUALIFICATION_REPORT_SCHEMA_VERSION) {
    fail(
      'qualification_schema_mismatch',
      `qualification report schemaVersion must be ${QUALIFICATION_REPORT_SCHEMA_VERSION}`,
    );
  }
  if (report.contractVersion !== QUALIFICATION_CONTRACT_VERSION) {
    fail(
      'qualification_contract_mismatch',
      `qualification report contractVersion must be ${QUALIFICATION_CONTRACT_VERSION}`,
    );
  }
  if (report.declaredTasks !== dataset.tasks.length) {
    fail(
      'declared_task_count_mismatch',
      `qualification report declaredTasks ${report.declaredTasks} does not match dataset tasks ${dataset.tasks.length}`,
    );
  }
  if (report.completedTasks !== report.tasks.length) {
    fail(
      'completed_task_count_mismatch',
      `qualification report completedTasks ${report.completedTasks} does not match report tasks ${report.tasks.length}`,
    );
  }
  if (report.completedTasks > report.declaredTasks) {
    fail('completed_task_count_invalid', 'qualification report completedTasks exceeds declaredTasks');
  }
  if (report.stoppedEarly && report.completedTasks >= report.declaredTasks) {
    fail('stopped_early_count_mismatch', 'stoppedEarly requires completedTasks to be less than declaredTasks');
  }
  if (!report.stoppedEarly && report.completedTasks !== report.declaredTasks) {
    fail('unstopped_count_mismatch', 'a non-stopped report must complete every declared task');
  }
  for (let index = 0; index < report.tasks.length; index++) {
    const expected = dataset.tasks[index]?.id;
    const actual = report.tasks[index].taskId;
    if (actual !== expected) {
      fail(
        'task_order_mismatch',
        `qualification report task ${index} has id ${actual}, expected ${expected ?? '<missing>'}`,
      );
    }
  }
}

export function buildRetainedQualification(
  dataset: TaskSuccessDataset,
  reportInput: unknown,
  sourceInputs: RetainedQualificationSourceInputs,
): RetainedQualificationBuild {
  const suppliedDataset = parseTaskSuccessDataset(dataset, 'retention dataset');
  const report = validateQualificationReport(suppliedDataset, reportInput);
  const sourceDataset = parseTaskSuccessDataset(
    parseSourceJson(sourceInputs.dataset.rawBytes, 'source dataset bytes'),
    'source dataset bytes',
  );
  const sourceReportInput = parseSourceJson(
    sourceInputs.qualificationReport.rawBytes,
    'source qualification report bytes',
  );
  validateQualificationReport(suppliedDataset, sourceReportInput);
  if (stableJsonBytes(sourceDataset) !== stableJsonBytes(suppliedDataset)) {
    fail('source_dataset_bytes_mismatch', 'source dataset bytes do not match the supplied dataset');
  }
  if (stableJsonBytes(sourceReportInput) !== stableJsonBytes(reportInput)) {
    fail(
      'source_qualification_report_bytes_mismatch',
      'source qualification report bytes do not match the supplied qualification report',
    );
  }
  dataset = suppliedDataset;
  crossCheckQualificationReport(dataset, report);

  const safetyViolationForcedEmpty = hasSafetyViolation(report);
  const retainedTasks: TaskSuccessTask[] = [];
  const entries = dataset.tasks.map<RetainedQualificationLedgerEntry>((task, index) => {
    const qualified = report.tasks[index];
    if (qualified === undefined) {
      if (!report.stoppedEarly) fail('missing_qualification_task', `missing qualification task for ${task.id}`);
      return {
        taskId: task.id,
        originalIndex: index,
        qualificationTaskIndex: null,
        classification: null,
        reasonCode: null,
        accepted: false,
        retained: false,
        unrunReason: 'qualification-stopped-early',
      };
    }

    const accepted = qualified.classification === 'accepted';
    const retained = accepted && !safetyViolationForcedEmpty;
    if (retained) retainedTasks.push(task);
    return {
      taskId: task.id,
      originalIndex: index,
      qualificationTaskIndex: index,
      classification: qualified.classification,
      reasonCode: qualified.reasonCode,
      accepted,
      retained,
      unrunReason: null,
    };
  });

  const datasetTaskIds = dataset.tasks.map((task) => task.id);
  const reportTaskIds = report.tasks.map((task) => task.taskId);
  const qualifiedDataset: RetainedQualifiedDataset = {
    schemaVersion: TASK_SUCCESS_SCHEMA_VERSION,
    tasks: retainedTasks,
  };
  if (retainedTasks.length > 0) {
    parseTaskSuccessDataset(qualifiedDataset, 'retained qualified dataset');
  }
  const ledger: RetainedQualificationLedger = {
    schemaVersion: RETAINED_QUALIFICATION_LEDGER_SCHEMA_VERSION,
    protocolVersion: RETAINED_QUALIFICATION_PROTOCOL_VERSION,
    sourceTaskCount: dataset.tasks.length,
    retainedTaskCount: retainedTasks.length,
    completedQualificationTasks: report.completedTasks,
    stoppedEarly: report.stoppedEarly,
    safetyViolationForcedEmpty,
    entries,
  };
  const qualificationRuntimePolicies = {
    nodeTestPolicyVersion: report.runtime.nodeTestPolicyVersion,
    ...(report.runtime.vitestPolicyVersion ? {vitestPolicyVersion:report.runtime.vitestPolicyVersion, requiredVitestRuntime:report.runtime.requiredVitestRuntime} : {}),
    fileAssertionPolicyVersion: report.runtime.fileAssertionPolicyVersion,
    checkoutSnapshotPolicyVersion: report.runtime.checkoutSnapshotPolicyVersion,
    disposableClonePolicyVersion: report.runtime.disposableClonePolicyVersion,
    sourceFingerprintPolicyVersion: report.runtime.sourceFingerprintPolicyVersion,
    processIsolationPolicyVersion: report.runtime.processIsolationPolicyVersion,
    trustedRepositoryOnly: report.runtime.trustedRepositoryOnly,
    hostileCodeSandbox: report.runtime.hostileCodeSandbox,
  };
  const manifestWithoutArtifacts: RetainedQualificationManifest = {
    schemaVersion: RETAINED_QUALIFICATION_MANIFEST_SCHEMA_VERSION,
    protocolVersion: RETAINED_QUALIFICATION_PROTOCOL_VERSION,
    empiricalClaimMade: false,
    retention: {
      status: safetyViolationForcedEmpty
        ? 'aborted-safety-violation'
        : retainedTasks.length === 0
          ? 'aborted-no-accepted-tasks'
          : 'qualified',
      retainedTaskCount: retainedTasks.length,
      qualifiedDatasetPublished: retainedTasks.length > 0,
      safetyViolationForcedEmpty,
    },
    identities: {
      schema: {
        taskSuccessDataset: TASK_SUCCESS_SCHEMA_VERSION,
        qualificationReport: QUALIFICATION_REPORT_SCHEMA_VERSION,
        retainedQualification: RETAINED_QUALIFICATION_SCHEMA_VERSION,
        ledger: RETAINED_QUALIFICATION_LEDGER_SCHEMA_VERSION,
        manifest: RETAINED_QUALIFICATION_MANIFEST_SCHEMA_VERSION,
      },
      control: {
        order: TASK_SUCCESS_CONTROL_ORDER,
        expectations: TASK_SUCCESS_CONTROL_EXPECTATIONS,
      },
      policy: {
        qualificationContractVersion: QUALIFICATION_CONTRACT_VERSION,
        retainedQualificationProtocolVersion: RETAINED_QUALIFICATION_PROTOCOL_VERSION,
        qualificationRuntimePolicies,
      },
      runtime: {
        qualification: report.runtime,
        retention: {
          nodeVersion: process.versions.node,
          platform: process.platform,
          architecture: process.arch,
        },
      },
    },
    source: {
      dataset: {
        path: sourceInputs.dataset.path,
        bytes: Buffer.byteLength(sourceInputs.dataset.rawBytes, 'utf8'),
        sha256: sha256Bytes(sourceInputs.dataset.rawBytes),
        taskCount: dataset.tasks.length,
        taskIdsSha256: taskIdsSha256(datasetTaskIds),
      },
      qualificationReport: {
        path: sourceInputs.qualificationReport.path,
        bytes: Buffer.byteLength(sourceInputs.qualificationReport.rawBytes, 'utf8'),
        sha256: sha256Bytes(sourceInputs.qualificationReport.rawBytes),
        classification: report.classification,
        reasonCode: report.reasonCode,
        exitCode: report.exitCode,
        declaredTasks: report.declaredTasks,
        completedTasks: report.completedTasks,
        stoppedEarly: report.stoppedEarly,
        taskIdsSha256: taskIdsSha256(reportTaskIds),
      },
    },
    artifacts: [],
  };

  return { qualifiedDataset, ledger, manifestWithoutArtifacts };
}
