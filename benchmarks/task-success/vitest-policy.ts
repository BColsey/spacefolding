import { createHash } from 'node:crypto';
import { isSafeRepoRelativePath } from './paths.js';
import type { VitestJudge } from './types.js';
import type { NodeTestFileDiagnostic, NodeTestJudgeCounts } from './judges.js';
export const VITEST_POLICY_VERSION = 'vitest-4.1.12-node-22.17.0-v1' as const;
export const VITEST_RUNTIME_VERSION = '4.1.12' as const;
export const VITEST_NODE_VERSION = '22.17.0' as const;
// Recorded policies can be read and attested. Only the current one may run.
export const VITEST_RUNTIMES = Object.freeze({
  'vitest-4.1.9-node-22.17.0-v1': '4.1.9',
  [VITEST_POLICY_VERSION]: VITEST_RUNTIME_VERSION,
} as const);
export type VitestPolicy = keyof typeof VITEST_RUNTIMES;
export type VitestRuntime = typeof VITEST_RUNTIMES[VitestPolicy];
export function isVitestPolicy(value: unknown): value is VitestPolicy {
  return typeof value === 'string' && Object.hasOwn(VITEST_RUNTIMES, value);
}

export const VITEST_LIMITS = { maxFiles: 16, maxFileBytes: 64 * 1024, maxTotalBytes: 256 * 1024, maxSummaryBytes: 64 * 1024 } as const;
const SHA256 = /^[a-f0-9]{64}$/;
const COUNT_KEYS = ['actual', 'executed', 'passed', 'failed', 'skipped', 'todo', 'suites', 'failedSuites', 'cancelled'] as const;
const INVALID_REASONS = ['zero-tests', 'all-skipped', 'only-todo', 'load-failure', 'framework-error', 'forbidden-options', 'pending', 'interrupted', 'event-inconsistent', 'event-limit', 'timed-out'] as const;
export type VitestInvalidReason = typeof INVALID_REASONS[number];
export interface VitestJudgeSummary {
  schemaVersion: 1;
  policyVersion: VitestPolicy;
  nodeVersion: typeof VITEST_NODE_VERSION;
  vitestVersion: VitestRuntime;
  runtimeSha256: string;
  classification: 'pass' | 'fail' | 'invalid';
  invalidReason: VitestInvalidReason | null;
  counts: NodeTestJudgeCounts;
  files: NodeTestFileDiagnostic[];
  eventDigest: string;
  runnerSuccess: boolean;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function exact(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
/** Only hidden test bytes and safe labels are task-controlled, never process/configuration authority. */
export function validateVitestJudge(value: unknown): value is VitestJudge {
  if (!record(value) || !exact(value, ['kind', 'policyId', 'tests']) || value.kind !== 'vitest'
    || !isVitestPolicy(value.policyId) || !Array.isArray(value.tests)
    || value.tests.length < 1 || value.tests.length > VITEST_LIMITS.maxFiles)
    return false;
  const paths = new Set<string>();
  let total = 0;
  for (const test of value.tests) {
    if (!record(test) || !exact(test, ['path', 'content', 'sha256']) || typeof test.path !== 'string'
      || !isSafeRepoRelativePath(test.path) || !/\.(test|spec)\.(ts|js|mjs|cjs)$/.test(test.path)
      || paths.has(test.path) || typeof test.content !== 'string' || test.content.trim().length === 0
      || typeof test.sha256 !== 'string' || !SHA256.test(test.sha256))
      return false;
    const bytes = Buffer.byteLength(test.content);
    total += bytes;
    if (bytes > VITEST_LIMITS.maxFileBytes || total > VITEST_LIMITS.maxTotalBytes
      || createHash('sha256').update(test.content).digest('hex') !== test.sha256)
      return false;
    paths.add(test.path);
  }
  return true;
}
function validCounts(value: unknown, aggregate: boolean): value is NodeTestJudgeCounts {
  const keys = aggregate ? [...COUNT_KEYS, 'loadFailures'] : COUNT_KEYS;
  if (!record(value) || !exact(value, keys) || !keys.every(key => Number.isSafeInteger(value[key]) && Number(value[key]) >= 0 && Number(value[key]) <= 100000))
    return false;
  return value.actual === Number(value.passed) + Number(value.failed) + Number(value.skipped) + Number(value.todo) + Number(value.cancelled)
    && value.executed === Number(value.passed) + Number(value.failed) && Number(value.failedSuites) <= Number(value.suites);
}
/** Shared by execution and retention; stdout and exit status alone are not a test result. */
export function parseVitestSummary(
  value: unknown, paths: readonly string[], policy: VitestPolicy = VITEST_POLICY_VERSION,
): VitestJudgeSummary | undefined {
  if (!record(value) || !exact(value, ['schemaVersion', 'policyVersion', 'nodeVersion', 'vitestVersion', 'runtimeSha256', 'classification', 'invalidReason', 'counts', 'files', 'eventDigest', 'runnerSuccess'])
    || value.schemaVersion !== 1 || value.policyVersion !== policy || value.nodeVersion !== VITEST_NODE_VERSION
    || value.vitestVersion !== VITEST_RUNTIMES[policy] || typeof value.runtimeSha256 !== 'string' || !SHA256.test(value.runtimeSha256)
    || typeof value.eventDigest !== 'string' || !SHA256.test(value.eventDigest) || typeof value.runnerSuccess !== 'boolean'
    || !['pass', 'fail', 'invalid'].includes(String(value.classification)) || !validCounts(value.counts, true)
    || !Array.isArray(value.files) || value.files.length !== paths.length)
    return undefined;
  if (value.classification === 'invalid' ? !INVALID_REASONS.includes(value.invalidReason as VitestInvalidReason) : value.invalidReason !== null)
    return undefined;
  const totals = Object.fromEntries(COUNT_KEYS.map(key => [key, 0])) as Record<typeof COUNT_KEYS[number], number>;
  for (const [i, file] of value.files.entries()) {
    if (!record(file) || !exact(file, ['path', 'outcome', 'signal', 'counts']) || file.path !== paths[i]
      || !['pass', 'fail', 'invalid'].includes(String(file.outcome)) || file.signal !== null || !validCounts(file.counts, false))
      return undefined;
    for (const key of COUNT_KEYS)
      totals[key] += file.counts[key];
    if (value.classification !== 'invalid' && (file.outcome === 'invalid' || file.counts.executed < 1 || file.counts.cancelled !== 0
      || file.counts.failedSuites !== 0 || (file.outcome === 'pass') !== (file.counts.failed === 0)))
      return undefined;
  }
  const aggregate = value.counts;
  if (!COUNT_KEYS.every(key => totals[key] === aggregate[key]) || aggregate.loadFailures > paths.length)
    return undefined;
  if (value.classification !== 'invalid' && (value.counts.loadFailures !== 0 || value.counts.cancelled !== 0 || value.counts.failedSuites !== 0))
    return undefined;
  if (value.classification === 'pass' && (!value.runnerSuccess || value.counts.failed !== 0 || value.counts.executed < 1
    || value.files.some(file => file.outcome !== 'pass')))
    return undefined;
  if (value.classification === 'fail' && (value.runnerSuccess || value.counts.failed < 1 || !value.files.some(file => file.outcome === 'fail')))
    return undefined;
  return value as unknown as VitestJudgeSummary;
}
