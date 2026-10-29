import { createHash } from 'node:crypto';
import type { VitestJudgeSummary } from './vitest-policy.js';
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { TextDecoder } from 'node:util';
import {
  captureDisposableCheckoutSnapshot,
  type CheckoutSnapshot,
} from './checkout-snapshot.js';
import { resolveActiveDisposableWorktree } from './git-worktree.js';
import { runBoundedProcess, type BoundedProcessResult } from './process-runner.js';
import { isSafeRepoRelativePath, NODE_TEST_POLICY_ENV_KEYS, TASK_SUCCESS_LIMITS } from './schema.js';
import type {
  FileAssertion,
  FileAssertionJudge,
  ScopedCommandJudge,
  TaskExecutionLimits,
  TaskJudge,
  VitestJudge,
} from './types.js';

export type JudgeOutcome = 'pass' | 'fail' | 'invalid';

export type JudgeReasonCode =
  | 'assertion_failed'
  | 'assertion_file_too_large'
  | 'assertion_invalid_utf8'
  | 'assertion_io_error'
  | 'assertion_path_missing'
  | 'assertion_path_non_regular'
  | 'assertion_path_symlink'
  | 'assertion_path_unsafe'
  | 'judge_all_tests_skipped'
  | 'judge_checkout_inactive'
  | 'judge_checkout_mutated'
  | 'judge_configuration_invalid'
  | 'judge_event_limit'
  | 'judge_execution_invalid'
  | 'judge_infrastructure_error'
  | 'judge_isolation_error'
  | 'judge_only_todo'
  | 'judge_output_limit'
  | 'judge_passed'
  | 'judge_runtime_unsupported'
  | 'judge_scratch_cleanup_failed'
  | 'judge_signaled'
  | 'judge_spawn_error'
  | 'judge_stream_invalid'
  | 'judge_summary_invalid'
  | 'judge_summary_mismatch'
  | 'judge_summary_missing'
  | 'judge_target_missing'
  | 'judge_target_non_regular'
  | 'judge_target_symlink'
  | 'judge_target_unsafe'
  | 'judge_test_cancelled'
  | 'judge_test_load_failure'
  | 'judge_tests_failed'
  | 'judge_timed_out'
  | 'judge_zero_tests';

export interface JudgeProcessSummary {
  status: BoundedProcessResult['status'];
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdoutBytes: number;
  stderrBytes: number;
  outputBytes: number;
  stdoutSha256: string;
  stderrSha256: string;
}

export interface NodeTestJudgeCounts {
  actual: number;
  executed: number;
  passed: number;
  failed: number;
  skipped: number;
  todo: number;
  suites: number;
  failedSuites: number;
  cancelled: number;
  loadFailures: number;
}

export interface NodeTestFileDiagnostic {
  path: string;
  outcome: 'pass' | 'fail' | 'invalid';
  signal: string | null;
  counts: Omit<NodeTestJudgeCounts, 'loadFailures'>;
}

export type NodeTestInvalidReason =
  | 'all-skipped'
  | 'cancelled'
  | 'event-limit'
  | 'event-inconsistent'
  | 'load-failure'
  | 'only-todo'
  | 'signal'
  | 'summary-inconsistent'
  | 'zero-tests';

export interface NodeTestJudgeSummary {
  schemaVersion: 1;
  policyVersion: 'node-test-22.17.0-v1';
  nodeVersion: '22.17.0';
  classification: 'pass' | 'fail' | 'invalid';
  invalidReason: NodeTestInvalidReason | null;
  counts: NodeTestJudgeCounts;
  files: NodeTestFileDiagnostic[];
  eventDigest: string;
  nodeSummarySuccess: boolean;
}

export interface FileAssertionResult {
  path: string;
  operator: FileAssertion['operator'];
  outcome: JudgeOutcome;
  reasonCode: JudgeReasonCode;
}

export interface JudgeResult {
  outcome: JudgeOutcome;
  reasonCode: JudgeReasonCode;
  durationMs: number;
  process: JudgeProcessSummary | null;
  assertions: FileAssertionResult[];
  nodeTestSummary: NodeTestJudgeSummary | null;
  vitestSummary?: VitestJudgeSummary;
}

type PathProblem = 'missing' | 'non-regular' | 'symlink' | 'unsafe' | 'io-error';

interface SafeFile { absolutePath: string; stat: Stats }
interface PathInspection { file?: SafeFile; problem?: PathProblem }
interface JudgeScratch {
  privateRoot: string;
  childRoot: string;
  home: string;
  temp: string;
  reporterPath: string;
}

export const NODE_TEST_POLICY_VERSION = 'node-test-22.17.0-v1' as const;
export const NODE_TEST_RUNTIME_VERSION = '22.17.0' as const;
const MAX_ASSERTED_FILE_BYTES = TASK_SUCCESS_LIMITS.maxPatchBytes;
const MAX_NODE_SUMMARY_BYTES = 64 * 1024;
const SHA256 = /^[0-9a-f]{64}$/;
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const ALLOWED_ENV_KEYS = new Set<string>(NODE_TEST_POLICY_ENV_KEYS);
const INVALID_REASONS = new Set<NodeTestInvalidReason>([
  'all-skipped', 'cancelled', 'event-limit', 'event-inconsistent', 'load-failure',
  'only-todo', 'signal', 'summary-inconsistent', 'zero-tests',
]);

function createReporterSource(
  targets: readonly { absolutePath: string; label: string }[],
  root: string,
  runnerRoots: readonly { path: string; token: string }[],
): string {
  return String.raw`
import { createHash } from 'node:crypto';
import { writeSync } from 'node:fs';
import { resolve } from 'node:path';

const expected = ${JSON.stringify(targets)};
const normalizedRoots = ${JSON.stringify([{ path: root, token: '<repo>' }, ...runnerRoots])};
const MAX_EVENTS = 100000;

function emptyCounts() {
  return { actual: 0, executed: 0, passed: 0, failed: 0, skipped: 0, todo: 0,
    suites: 0, failedSuites: 0, cancelled: 0 };
}
function cancelled(data) {
  const type = String(data?.details?.error?.failureType ?? '').toLowerCase();
  return type.includes('cancel') || type.includes('abort') || type.includes('timeout');
}
function normalizeName(value) {
  if (typeof value !== 'string') return '';
  return normalizedRoots.reduce(
    (normalized, entry) => normalized.split(entry.path).join(entry.token),
    value,
  );
}
function validCount(value) { return Number.isSafeInteger(value) && value >= 0; }
function validSummary(data) {
  const counts = data?.counts;
  return data !== null && typeof data === 'object' && typeof data.success === 'boolean'
    && counts !== null && typeof counts === 'object'
    && ['tests','failed','passed','cancelled','skipped','todo','topLevel','suites']
      .every((key) => validCount(counts[key]));
}

export default async function* taskSuccessReporter(source) {
  const states = new Map(expected.map((entry) => [entry.absolutePath, {
    entry,
    counts: emptyCounts(),
    terminals: new Map(),
    completions: new Map(),
    terminalOrdinals: new Map(),
    completionOrdinals: new Map(),
    outerComplete: null,
    outerTerminal: null,
    summaries: [],
    suiteFailures: 0,
  }]));
  const aggregateSummaries = [];
  const eventHash = createHash('sha256');
  let terminalEvents = 0;
  let inconsistent = false;
  let eventLimit = false;

  for await (const event of source) {
    if (event.type === 'test:stdout' || event.type === 'test:stderr') {
      yield String(event.data?.message ?? '');
      continue;
    }
    if (event.type === 'test:summary') {
      if (typeof event.data?.file === 'string') {
        const state = states.get(resolve(event.data.file));
        if (!state) inconsistent = true;
        else state.summaries.push(event.data);
      } else aggregateSummaries.push(event.data);
      continue;
    }
    if (!['test:complete','test:pass','test:fail'].includes(event.type)) continue;
    const data = event.data;
    const file = typeof data?.file === 'string' ? resolve(data.file) : '';
    const state = states.get(file);
    if (!state) { inconsistent = true; continue; }
    const outer = data.name === file && data.nesting === 0;
    if (outer) {
      if (event.type === 'test:complete') {
        if (state.outerComplete) inconsistent = true;
        else if (data.details?.type !== 'test' || typeof data.details?.passed !== 'boolean') {
          inconsistent = true;
        } else {
          state.outerComplete = {
            passed: data.details.passed,
            signal: typeof data.details?.error?.signal === 'string' ? data.details.error.signal : null,
          };
        }
      } else {
        if (state.outerTerminal) inconsistent = true;
        else state.outerTerminal = event.type === 'test:pass' ? 'pass' : 'fail';
      }
      continue;
    }

    const kind = data?.details?.type === 'suite' ? 'suite' : 'test';
    const baseKey = JSON.stringify([
      normalizeName(data?.name),
      data?.nesting,
      data?.line,
      data?.column,
      kind,
    ]);
    const ordinals = event.type === 'test:complete' ? state.completionOrdinals : state.terminalOrdinals;
    const ordinal = ordinals.get(baseKey) ?? 0;
    ordinals.set(baseKey, ordinal + 1);
    const key = baseKey + '#' + ordinal;
    if (event.type === 'test:complete') {
      if (state.completions.has(key)) inconsistent = true;
      else state.completions.set(key, {
        passed: data.details?.passed === true,
        skip: Boolean(data.skip),
        todo: Boolean(data.todo),
        cancelled: cancelled(data),
      });
      continue;
    }

    terminalEvents += 1;
    if (terminalEvents > MAX_EVENTS) { eventLimit = true; continue; }
    if (state.terminals.has(key)) { inconsistent = true; continue; }
    const status = event.type === 'test:pass' ? 'pass' : 'fail';
    state.terminals.set(key, { status, skip: Boolean(data.skip), todo: Boolean(data.todo), cancelled: cancelled(data) });
    if (kind === 'suite') {
      state.counts.suites += 1;
      if (status === 'fail' && !cancelled(data)) {
        state.suiteFailures += 1;
        state.counts.failedSuites += 1;
      }
    } else {
      state.counts.actual += 1;
      if (data.skip) state.counts.skipped += 1;
      else if (data.todo) state.counts.todo += 1;
      else if (status === 'fail' && cancelled(data)) state.counts.cancelled += 1;
      else if (status === 'fail') { state.counts.executed += 1; state.counts.failed += 1; }
      else { state.counts.executed += 1; state.counts.passed += 1; }
    }
    eventHash.update(JSON.stringify({ file: state.entry.label, kind, name: normalizeName(data.name), status,
      skip: Boolean(data.skip), todo: Boolean(data.todo), cancelled: cancelled(data) }) + '\n');
  }

  const totals = { ...emptyCounts(), loadFailures: 0 };
  const files = [];
  let signals = 0;
  let summaryInconsistent = false;
  let zeroFile = false;
  let skippedFile = false;
  let todoFile = false;
  let failureEvents = 0;

  for (const entry of expected) {
    const state = states.get(entry.absolutePath);
    if (!state.outerComplete) inconsistent = true;
    if (state.outerTerminal && state.outerComplete
      && (state.outerTerminal === 'pass') !== state.outerComplete.passed) inconsistent = true;
    if (state.terminals.size !== state.completions.size) inconsistent = true;
    for (const [key, terminal] of state.terminals) {
      const complete = state.completions.get(key);
      if (!complete || (terminal.status === 'pass') !== complete.passed
        || terminal.skip !== complete.skip || terminal.todo !== complete.todo
        || terminal.cancelled !== complete.cancelled) inconsistent = true;
    }
    if (state.summaries.length !== 1 || !validSummary(state.summaries[0])) summaryInconsistent = true;
    else {
      const counts = state.summaries[0].counts;
      if (counts.tests !== state.counts.actual || counts.passed !== state.counts.passed
        || counts.failed !== state.counts.failed || counts.skipped !== state.counts.skipped
        || counts.todo !== state.counts.todo || counts.suites !== state.counts.suites
        || counts.cancelled !== state.counts.cancelled) summaryInconsistent = true;
    }
    const signal = state.outerComplete?.signal ?? null;
    if (signal) { signals += 1; }
    const fileFailures = state.counts.failed + state.suiteFailures;
    failureEvents += fileFailures;
    const loadFailure = state.outerComplete?.passed === false && fileFailures === 0
      && state.counts.actual === 0 && !signal;
    if (loadFailure) totals.loadFailures += 1;
    if (state.counts.actual === 0) zeroFile = true;
    else if (state.counts.executed === 0 && state.counts.skipped > 0) skippedFile = true;
    else if (state.counts.executed === 0 && state.counts.todo > 0) todoFile = true;
    for (const key of ['actual','executed','passed','failed','skipped','todo','suites','failedSuites','cancelled']) {
      totals[key] += state.counts[key];
    }
    files.push({
      path: entry.label,
      outcome: signal || loadFailure || !state.outerComplete
        ? 'invalid'
        : fileFailures > 0
          ? 'fail'
          : state.counts.cancelled > 0
            ? 'invalid'
            : state.outerComplete.passed ? 'pass' : 'fail',
      signal,
      counts: state.counts,
    });
  }

  let aggregate = null;
  if (aggregateSummaries.length === 1 && validSummary(aggregateSummaries[0])) aggregate = aggregateSummaries[0];
  else summaryInconsistent = true;
  if (aggregate) {
    const counts = aggregate.counts;
    if (counts.tests !== totals.actual || counts.passed !== totals.passed || counts.failed !== totals.failed
      || counts.skipped !== totals.skipped || counts.todo !== totals.todo || counts.suites !== totals.suites
      || counts.cancelled !== totals.cancelled) summaryInconsistent = true;
    const expectedSuccess = failureEvents === 0 && totals.cancelled === 0
      && totals.loadFailures === 0 && signals === 0;
    if (aggregate.success !== expectedSuccess) summaryInconsistent = true;
  }

  let classification = 'invalid';
  let invalidReason = null;
  if (signals > 0) invalidReason = 'signal';
  else if (eventLimit) invalidReason = 'event-limit';
  else if (inconsistent) invalidReason = 'event-inconsistent';
  else if (totals.loadFailures > 0) invalidReason = 'load-failure';
  else if (zeroFile) invalidReason = 'zero-tests';
  else if (skippedFile) invalidReason = 'all-skipped';
  else if (todoFile) invalidReason = 'only-todo';
  else if (summaryInconsistent) invalidReason = 'summary-inconsistent';
  else if (failureEvents > 0) classification = 'fail';
  else if (totals.cancelled > 0) invalidReason = 'cancelled';
  else if (totals.executed > 0) classification = 'pass';
  else invalidReason = 'zero-tests';

  eventHash.update(JSON.stringify({ classification, counts: totals, files }) + '\n');
  const result = {
    schemaVersion: 1,
    policyVersion: ${JSON.stringify(NODE_TEST_POLICY_VERSION)},
    nodeVersion: ${JSON.stringify(NODE_TEST_RUNTIME_VERSION)},
    classification,
    invalidReason,
    counts: totals,
    files,
    eventDigest: eventHash.digest('hex'),
    nodeSummarySuccess: aggregate?.success === true,
  };
  try {
    const encoded = Buffer.from(JSON.stringify(result), 'utf8');
    if (encoded.length > 65536) throw new Error('summary too large');
    let offset = 0;
    while (offset < encoded.length) {
      const written = writeSync(3, encoded, offset, encoded.length - offset);
      if (written < 1) throw new Error('summary write stalled');
      offset += written;
    }
  } catch {
    // The supervisor treats a missing or malformed control frame as invalid.
  }
}
`;
}

function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function inspectSafeFile(root: string, path: string): PathInspection {
  if (!isSafeRepoRelativePath(path)) return { problem: 'unsafe' };
  const absolutePath = resolve(root, path);
  if (!isWithin(root, absolutePath) || absolutePath === root) return { problem: 'unsafe' };
  let current = root;
  const segments = path.split('/');
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) return { problem: 'symlink' };
      if (index < segments.length - 1 && !stat.isDirectory()) return { problem: 'non-regular' };
      if (index === segments.length - 1) {
        if (!stat.isFile()) return { problem: 'non-regular' };
        return { file: { absolutePath, stat } };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { problem: 'missing' };
      return { problem: 'io-error' };
    }
  }
  return { problem: 'unsafe' };
}

function commandPathReason(problem: PathProblem): JudgeReasonCode {
  if (problem === 'missing') return 'judge_target_missing';
  if (problem === 'non-regular') return 'judge_target_non_regular';
  if (problem === 'symlink') return 'judge_target_symlink';
  if (problem === 'unsafe') return 'judge_target_unsafe';
  return 'judge_infrastructure_error';
}

function assertionPathReason(problem: PathProblem): JudgeReasonCode {
  if (problem === 'missing') return 'assertion_path_missing';
  if (problem === 'non-regular') return 'assertion_path_non_regular';
  if (problem === 'symlink') return 'assertion_path_symlink';
  if (problem === 'unsafe') return 'assertion_path_unsafe';
  return 'assertion_io_error';
}

export function summarizeProcess(value: BoundedProcessResult): JudgeProcessSummary {
  return {
    status: value.status,
    exitCode: value.exitCode,
    signal: value.signal,
    stdoutBytes: value.stdoutBytes,
    stderrBytes: value.stderrBytes,
    outputBytes: value.outputBytes,
    stdoutSha256: value.stdoutSha256,
    stderrSha256: value.stderrSha256,
  };
}

export function result(
  startedAt: number,
  outcome: JudgeOutcome,
  reasonCode: JudgeReasonCode,
  options: {
    process?: JudgeProcessSummary | null;
    assertions?: FileAssertionResult[];
    nodeTestSummary?: NodeTestJudgeSummary | null;
    vitestSummary?: VitestJudgeSummary;
  } = {},
): JudgeResult {
  return {
    outcome,
    reasonCode,
    durationMs: performance.now() - startedAt,
    process: options.process ?? null,
    assertions: options.assertions ?? [],
    nodeTestSummary: options.nodeTestSummary ?? null,
    ...(options.vitestSummary ? { vitestSummary: options.vitestSummary } : {}),
  };
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function validExecution(execution: TaskExecutionLimits, fileAssertion: boolean): boolean {
  if (typeof execution !== 'object' || execution === null || Array.isArray(execution)) return false;
  const value = execution as unknown as Record<string, unknown>;
  return hasExactKeys(value, ['timeoutMs', 'maxOutputBytes', 'envAllowlist'])
    && Number.isSafeInteger(execution.timeoutMs) && execution.timeoutMs >= 100
    && execution.timeoutMs <= TASK_SUCCESS_LIMITS.maxTimeoutMs
    && Number.isSafeInteger(execution.maxOutputBytes) && execution.maxOutputBytes >= 1024
    && execution.maxOutputBytes <= TASK_SUCCESS_LIMITS.maxOutputBytes
    && Array.isArray(execution.envAllowlist)
    && execution.envAllowlist.length <= NODE_TEST_POLICY_ENV_KEYS.length
    && new Set(execution.envAllowlist).size === execution.envAllowlist.length
    && execution.envAllowlist.every((key) => typeof key === 'string' && ALLOWED_ENV_KEYS.has(key))
    && (!fileAssertion || execution.envAllowlist.length === 0);
}

function validCommandJudge(judge: ScopedCommandJudge): boolean {
  if (typeof judge !== 'object' || judge === null || Array.isArray(judge)) return false;
  const value = judge as unknown as Record<string, unknown>;
  return hasExactKeys(value, ['kind', 'policyId', 'args', 'scope'])
    && judge.kind === 'scoped-command' && judge.policyId === 'node-test'
    && Array.isArray(judge.args) && judge.args.length > 0
    && judge.args.length <= TASK_SUCCESS_LIMITS.maxCommandArgs
    && new Set(judge.args).size === judge.args.length
    && Array.isArray(judge.scope) && judge.scope.length === judge.args.length
    && judge.args.every((arg, index) => arg === judge.scope[index]
      && isSafeRepoRelativePath(arg) && !arg.startsWith('-')
      && /\.(?:test|spec)\.(?:js|mjs|cjs)$/.test(arg));
}

function validAssertion(assertion: FileAssertion): boolean {
  if (typeof assertion !== 'object' || assertion === null || Array.isArray(assertion)) return false;
  if (!isSafeRepoRelativePath(assertion.path)) return false;
  if (assertion.operator === 'exists' || assertion.operator === 'not-exists') {
    return hasExactKeys(assertion as unknown as Record<string, unknown>, ['path', 'operator']);
  }
  return ['contains', 'not-contains', 'equals', 'sha256'].includes(assertion.operator)
    && hasExactKeys(assertion as unknown as Record<string, unknown>, ['path', 'operator', 'value'])
    && 'value' in assertion && typeof assertion.value === 'string'
    && Buffer.byteLength(assertion.value) <= TASK_SUCCESS_LIMITS.maxAssertionValueBytes
    && (!['contains', 'not-contains'].includes(assertion.operator) || assertion.value.length > 0)
    && (assertion.operator !== 'sha256' || SHA256.test(assertion.value));
}

export function createPrivateRoot(prefix: string): string {
  const root = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  chmodSync(root, 0o700);
  return root;
}

function createScratch(targets: readonly { absolutePath: string; label: string }[], root: string): JudgeScratch {
  const privateRoot = createPrivateRoot('spacefolding-judge-private-');
  let childRoot: string | undefined;
  try {
    childRoot = createPrivateRoot('spacefolding-judge-child-');
    const home = join(childRoot, 'home');
    const temp = join(childRoot, 'tmp');
    mkdirSync(home, { mode: 0o700 });
    mkdirSync(temp, { mode: 0o700 });
    const reporterPath = join(privateRoot, 'reporter.mjs');
    writeFileSync(reporterPath, createReporterSource(targets, root, [
      { path: privateRoot, token: '<runner-private>' },
      { path: childRoot, token: '<runner-child>' },
    ]), {
      encoding: 'utf8', flag: 'wx', mode: 0o600,
    });
    const stat = lstatSync(reporterPath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Reporter is not a regular file');
    return { privateRoot, childRoot, home, temp, reporterPath };
  } catch (error) {
    try { rmSync(privateRoot, { recursive: true, force: true }); } catch { /* Preserve setup error. */ }
    if (childRoot) try { rmSync(childRoot, { recursive: true, force: true }); } catch { /* Preserve setup error. */ }
    throw error;
  }
}

function readBoundedFile(file: SafeFile, maximum: number): Buffer | undefined {
  if (file.stat.size > maximum) return undefined;
  const noFollow = 'O_NOFOLLOW' in fsConstants
    ? (fsConstants as typeof fsConstants & { O_NOFOLLOW: number }).O_NOFOLLOW : 0;
  let fd: number | undefined;
  try {
    fd = openSync(file.absolutePath, fsConstants.O_RDONLY | noFollow);
    const before = fstatSync(fd);
    if (!before.isFile() || before.dev !== file.stat.dev || before.ino !== file.stat.ino || before.size > maximum) {
      return undefined;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    while (true) {
      const remaining = maximum + 1 - total;
      if (remaining <= 0) return undefined;
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, remaining));
      const count = readSync(fd, chunk, 0, chunk.length, null);
      if (count === 0) break;
      total += count;
      chunks.push(chunk.subarray(0, count));
    }
    const after = fstatSync(fd);
    if (!after.isFile() || before.dev !== after.dev || before.ino !== after.ino
      || before.size !== after.size || before.mtimeMs !== after.mtimeMs) return undefined;
    return Buffer.concat(chunks, total);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function boundedInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 1_000_000;
}

function parseSummary(bytes: Buffer, expectedPaths: readonly string[]): NodeTestJudgeSummary | undefined {
  if (bytes.length < 1 || bytes.length > MAX_NODE_SUMMARY_BYTES) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(UTF8.decode(bytes)); } catch { return undefined; }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const value = parsed as Record<string, unknown>;
  if (!hasExactKeys(value, ['schemaVersion','policyVersion','nodeVersion','classification','invalidReason',
    'counts','files','eventDigest','nodeSummarySuccess'])) return undefined;
  if (value.schemaVersion !== 1 || value.policyVersion !== NODE_TEST_POLICY_VERSION
    || value.nodeVersion !== NODE_TEST_RUNTIME_VERSION || !['pass','fail','invalid'].includes(value.classification as string)
    || typeof value.eventDigest !== 'string' || !SHA256.test(value.eventDigest)
    || typeof value.nodeSummarySuccess !== 'boolean' || !Array.isArray(value.files)
    || typeof value.counts !== 'object' || value.counts === null || Array.isArray(value.counts)) return undefined;
  const counts = value.counts as Record<string, unknown>;
  const countKeys = ['actual','executed','passed','failed','skipped','todo','suites','failedSuites','cancelled','loadFailures'];
  if (!hasExactKeys(counts, countKeys) || !countKeys.every((key) => boundedInteger(counts[key]))) return undefined;
  if (value.files.length !== expectedPaths.length) return undefined;
  const files: NodeTestFileDiagnostic[] = [];
  for (const [index, raw] of value.files.entries()) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
    const file = raw as Record<string, unknown>;
    if (!hasExactKeys(file, ['path','outcome','signal','counts']) || file.path !== expectedPaths[index]
      || !['pass','fail','invalid'].includes(file.outcome as string)
      || (file.signal !== null && typeof file.signal !== 'string')
      || typeof file.counts !== 'object' || file.counts === null || Array.isArray(file.counts)) return undefined;
    const fileCounts = file.counts as Record<string, unknown>;
    const fileKeys = ['actual','executed','passed','failed','skipped','todo','suites','failedSuites','cancelled'];
    if (!hasExactKeys(fileCounts, fileKeys) || !fileKeys.every((key) => boundedInteger(fileCounts[key]))) return undefined;
    const typedFileCounts = fileCounts as unknown as Omit<NodeTestJudgeCounts, 'loadFailures'>;
    if (
      typedFileCounts.actual !== typedFileCounts.passed + typedFileCounts.failed
        + typedFileCounts.skipped + typedFileCounts.todo + typedFileCounts.cancelled
      || typedFileCounts.executed !== typedFileCounts.passed + typedFileCounts.failed
      || typedFileCounts.failedSuites > typedFileCounts.suites
    ) return undefined;
    files.push(file as unknown as NodeTestFileDiagnostic);
  }
  const classification = value.classification as NodeTestJudgeSummary['classification'];
  if (classification === 'invalid') {
    if (typeof value.invalidReason !== 'string' || !INVALID_REASONS.has(value.invalidReason as NodeTestInvalidReason)) {
      return undefined;
    }
  } else if (value.invalidReason !== null) return undefined;
  const typed = counts as unknown as NodeTestJudgeCounts;
  if (typed.actual !== typed.passed + typed.failed + typed.skipped + typed.todo + typed.cancelled
    || typed.executed !== typed.passed + typed.failed
    || typed.failedSuites > typed.suites) return undefined;
  const summed = files.reduce((total, file) => ({
    actual: total.actual + file.counts.actual,
    executed: total.executed + file.counts.executed,
    passed: total.passed + file.counts.passed,
    failed: total.failed + file.counts.failed,
    skipped: total.skipped + file.counts.skipped,
    todo: total.todo + file.counts.todo,
    suites: total.suites + file.counts.suites,
    failedSuites: total.failedSuites + file.counts.failedSuites,
    cancelled: total.cancelled + file.counts.cancelled,
  }), {
    actual: 0,
    executed: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    todo: 0,
    suites: 0,
    failedSuites: 0,
    cancelled: 0,
  });
  for (const key of ['actual','executed','passed','failed','skipped','todo','suites','failedSuites','cancelled'] as const) {
    if (summed[key] !== typed[key]) return undefined;
  }
  if (typed.loadFailures > files.length) return undefined;
  if (classification === 'pass' && (
    typed.executed < 1 || typed.failed !== 0 || typed.loadFailures !== 0
    || value.nodeSummarySuccess !== true || files.some((file) => file.outcome !== 'pass')
  )) return undefined;
  if (classification === 'fail' && (
    typed.failed + typed.failedSuites < 1 || value.nodeSummarySuccess !== false
    || !files.some((file) => file.outcome === 'fail')
  )) return undefined;
  return {
    schemaVersion: 1,
    policyVersion: NODE_TEST_POLICY_VERSION,
    nodeVersion: NODE_TEST_RUNTIME_VERSION,
    classification,
    invalidReason: value.invalidReason as NodeTestInvalidReason | null,
    counts: typed,
    files,
    eventDigest: value.eventDigest,
    nodeSummarySuccess: value.nodeSummarySuccess,
  };
}

function reasonForInvalid(summary: NodeTestJudgeSummary): JudgeReasonCode {
  if (summary.invalidReason === 'zero-tests') return 'judge_zero_tests';
  if (summary.invalidReason === 'all-skipped') return 'judge_all_tests_skipped';
  if (summary.invalidReason === 'only-todo') return 'judge_only_todo';
  if (summary.invalidReason === 'load-failure') return 'judge_test_load_failure';
  if (summary.invalidReason === 'signal') return 'judge_signaled';
  if (summary.invalidReason === 'cancelled') return 'judge_test_cancelled';
  if (summary.invalidReason === 'event-limit') return 'judge_event_limit';
  return 'judge_stream_invalid';
}

async function evaluateCommand(
  judge: ScopedCommandJudge,
  root: string,
  execution: TaskExecutionLimits,
  startedAt: number,
): Promise<JudgeResult> {
  if (!validCommandJudge(judge)) return result(startedAt, 'invalid', 'judge_configuration_invalid');
  if (process.versions.node !== NODE_TEST_RUNTIME_VERSION || process.platform === 'win32') {
    return result(startedAt, 'invalid', 'judge_runtime_unsupported');
  }
  for (const target of judge.args) {
    const inspected = inspectSafeFile(root, target);
    if (!inspected.file) return result(startedAt, 'invalid', commandPathReason(inspected.problem ?? 'io-error'));
  }
  const targets = judge.args.map((label) => ({ absolutePath: resolve(root, label), label }));
  let checkoutBefore: CheckoutSnapshot;
  try {
    checkoutBefore = captureDisposableCheckoutSnapshot(root);
  } catch {
    return result(startedAt, 'invalid', 'judge_infrastructure_error');
  }
  let scratch: JudgeScratch;
  try { scratch = createScratch(targets, root); } catch { return result(startedAt, 'invalid', 'judge_infrastructure_error'); }

  let processResult: BoundedProcessResult | undefined;
  let judged: JudgeResult;
  let checkoutMutated = false;
  try {
    processResult = await runBoundedProcess({
      executable: process.execPath,
      args: ['--test', '--test-concurrency=1', '--experimental-test-isolation=process',
        `--test-reporter=${scratch.reporterPath}`, ...targets.map((target) => target.absolutePath)],
      cwd: root,
      environment: { homeDir: scratch.home, tempDir: scratch.temp, allowlist: execution.envAllowlist },
      timeoutMs: execution.timeoutMs,
      maxOutputBytes: execution.maxOutputBytes,
      controlOutputMaxBytes: MAX_NODE_SUMMARY_BYTES,
    });
    const processSummary = summarizeProcess(processResult);
    if (processResult.status === 'timed-out') judged = result(startedAt, 'invalid', 'judge_timed_out', { process: processSummary });
    else if (processResult.status === 'output-limit') judged = result(startedAt, 'invalid', 'judge_output_limit', { process: processSummary });
    else if (processResult.status === 'signaled') judged = result(startedAt, 'invalid', 'judge_signaled', { process: processSummary });
    else if (processResult.status === 'spawn-error') {
      const isolation = ['ENOTSUP','EPERM','EBUSY'].includes(processResult.spawnError?.code ?? '');
      judged = result(startedAt, 'invalid', isolation ? 'judge_isolation_error' : 'judge_spawn_error', {
        process: processSummary,
      });
    } else if (processResult.status === 'control-limit') {
      judged = result(startedAt, 'invalid', 'judge_summary_invalid', { process: processSummary });
    } else if (processResult.status !== 'exited' && processResult.status !== 'nonzero') {
      judged = result(startedAt, 'invalid', 'judge_infrastructure_error', { process: processSummary });
    } else {
      const summary = processResult.controlOutput
        ? parseSummary(processResult.controlOutput, judge.args)
        : undefined;
      if (!processResult.controlOutput) {
        judged = result(startedAt, 'invalid', 'judge_summary_missing', { process: processSummary });
      } else if (!summary) {
        judged = result(startedAt, 'invalid', 'judge_summary_invalid', { process: processSummary });
      } else if (summary.classification === 'invalid') {
        judged = result(startedAt, 'invalid', reasonForInvalid(summary), { process: processSummary, nodeTestSummary: summary });
      } else {
        const expectedStatus = summary.classification === 'pass' ? 'exited' : 'nonzero';
        const expectedExit = summary.classification === 'pass' ? 0 : 1;
        if (processResult.status !== expectedStatus || processResult.exitCode !== expectedExit) {
          judged = result(startedAt, 'invalid', 'judge_summary_mismatch', { process: processSummary, nodeTestSummary: summary });
        } else judged = result(startedAt, summary.classification,
          summary.classification === 'pass' ? 'judge_passed' : 'judge_tests_failed',
          { process: processSummary, nodeTestSummary: summary });
      }
    }
  } catch {
    judged = result(startedAt, 'invalid', 'judge_infrastructure_error', {
      process: processResult ? summarizeProcess(processResult) : null,
    });
  }
  try {
    const checkoutAfter = captureDisposableCheckoutSnapshot(root);
    checkoutMutated = checkoutBefore.semanticSha256 !== checkoutAfter.semanticSha256
      || checkoutBefore.mutationSha256 !== checkoutAfter.mutationSha256;
  } catch {
    checkoutMutated = true;
  }
  let cleanupFailed = false;
  for (const scratchRoot of [scratch.privateRoot, scratch.childRoot]) {
    try {
      rmSync(scratchRoot, { recursive: true, force: true });
    } catch {
      cleanupFailed = true;
    }
  }
  if (cleanupFailed) {
    return result(startedAt, 'invalid', 'judge_scratch_cleanup_failed', {
      process: judged.process, nodeTestSummary: judged.nodeTestSummary,
    });
  }
  if (checkoutMutated) {
    return result(startedAt, 'invalid', 'judge_checkout_mutated', {
      process: judged.process,
      nodeTestSummary: judged.nodeTestSummary,
    });
  }
  return judged;
}

function evaluateAssertion(root: string, assertion: FileAssertion): FileAssertionResult {
  const inspected = inspectSafeFile(root, assertion.path);
  if (!inspected.file) {
    if (inspected.problem === 'missing' && assertion.operator === 'not-exists') {
      return { path: assertion.path, operator: assertion.operator, outcome: 'pass', reasonCode: 'judge_passed' };
    }
    return { path: assertion.path, operator: assertion.operator,
      outcome: inspected.problem === 'missing' ? 'fail' : 'invalid',
      reasonCode: assertionPathReason(inspected.problem ?? 'io-error') };
  }
  if (assertion.operator === 'exists' || assertion.operator === 'not-exists') {
    const passed = assertion.operator === 'exists';
    return { path: assertion.path, operator: assertion.operator, outcome: passed ? 'pass' : 'fail',
      reasonCode: passed ? 'judge_passed' : 'assertion_failed' };
  }
  const bytes = readBoundedFile(inspected.file, MAX_ASSERTED_FILE_BYTES);
  if (!bytes) return { path: assertion.path, operator: assertion.operator, outcome: 'invalid',
    reasonCode: inspected.file.stat.size > MAX_ASSERTED_FILE_BYTES ? 'assertion_file_too_large' : 'assertion_io_error' };
  if (!('value' in assertion) || typeof assertion.value !== 'string') {
    return { path: assertion.path, operator: assertion.operator, outcome: 'invalid', reasonCode: 'judge_configuration_invalid' };
  }
  let passed: boolean;
  if (assertion.operator === 'sha256') passed = createHash('sha256').update(bytes).digest('hex') === assertion.value;
  else {
    let text: string;
    try { text = UTF8.decode(bytes); } catch {
      return { path: assertion.path, operator: assertion.operator, outcome: 'invalid', reasonCode: 'assertion_invalid_utf8' };
    }
    if (assertion.operator === 'contains') passed = text.includes(assertion.value);
    else if (assertion.operator === 'not-contains') passed = !text.includes(assertion.value);
    else passed = text === assertion.value;
  }
  return { path: assertion.path, operator: assertion.operator, outcome: passed ? 'pass' : 'fail',
    reasonCode: passed ? 'judge_passed' : 'assertion_failed' };
}

function evaluateFileJudge(judge: FileAssertionJudge, root: string, startedAt: number): JudgeResult {
  if (typeof judge !== 'object' || judge === null || Array.isArray(judge)
    || !hasExactKeys(judge as unknown as Record<string, unknown>, ['kind','assertions'])
    || !Array.isArray(judge.assertions) || judge.assertions.length < 1 || judge.assertions.length > 32
    || !judge.assertions.every(validAssertion)) return result(startedAt, 'invalid', 'judge_configuration_invalid');
  const assertions = judge.assertions.map((assertion) => evaluateAssertion(root, assertion));
  const invalid = assertions.find((assertion) => assertion.outcome === 'invalid');
  if (invalid) return result(startedAt, 'invalid', invalid.reasonCode, { assertions });
  if (assertions.some((assertion) => assertion.outcome === 'fail')) {
    return result(startedAt, 'fail', 'assertion_failed', { assertions });
  }
  return result(startedAt, 'pass', 'judge_passed', { assertions });
}

export async function evaluateTaskJudge(
  judge: TaskJudge,
  worktreePath: string,
  execution: TaskExecutionLimits,
): Promise<JudgeResult> {
  const startedAt = performance.now();
  let root: string;
  try { root = resolveActiveDisposableWorktree(worktreePath); } catch {
    return result(startedAt, 'invalid', 'judge_checkout_inactive');
  }
  const kind = typeof judge === 'object' && judge !== null && !Array.isArray(judge)
    ? (judge as { kind?: unknown }).kind : undefined;
  if (kind !== 'scoped-command' && kind !== 'file-assertion' && kind !== 'vitest') {
    return result(startedAt, 'invalid', 'judge_configuration_invalid');
  }
  if (!validExecution(execution, kind === 'file-assertion')) {
    return result(startedAt, 'invalid', 'judge_execution_invalid');
  }
  if (kind === 'vitest') {
    return (await import('./vitest-judge.js')).evaluateVitestJudge(judge as VitestJudge, root, execution, startedAt);
  }
  return kind === 'scoped-command'
    ? evaluateCommand(judge as ScopedCommandJudge, root, execution, startedAt)
    : evaluateFileJudge(judge as FileAssertionJudge, root, startedAt);
}
