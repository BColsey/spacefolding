import { describe, expect, it } from 'vitest';
import { sha256Text } from '../benchmarks/validity-aware/anchor-schema.js';
import {
  deriveRecallContext,
  validateRecallEnvironment,
} from '../benchmarks/validity-aware/conditions.js';
import type { RecallEnvironmentV1 } from '../benchmarks/validity-aware/types.js';
import { VALIDITY_AWARE_INPUT_LIMITS } from '../benchmarks/validity-aware/types.js';

const REVISION = 'a'.repeat(40);
const AS_OF = Date.parse('2026-07-11T00:00:00.000Z');
const FILE_HASH = sha256Text('current file contents');
const SPAN_HASH = sha256Text('currentValue span');
const TEST_HASH = sha256Text('npm test -- current.test.ts');
const ERROR_HASH = sha256Text('TypeError: currentValue');

function environment(overrides: Partial<RecallEnvironmentV1> = {}): RecallEnvironmentV1 {
  return {
    schemaVersion: 1,
    corpusId: 'fixture-repo',
    revision: REVISION,
    branch: 'main',
    asOfMs: AS_OF,
    currentPath: 'src/current.ts',
    sourceFileSha256ByPath: { 'src/current.ts': FILE_HASH },
    symbolsByPath: { 'src/current.ts': { currentValue: SPAN_HASH } },
    taskId: 'task-1',
    sessionId: 'session-1',
    testCommandSha256: TEST_HASH,
    errorSha256: ERROR_HASH,
    ...overrides,
  };
}

describe('validity-aware recall conditions', () => {
  it('derives only explicit before/after timestamps and is deterministic', () => {
    const beforeQuery = 'show evidence before:2026-07-01T00:00:00.000Z for src/current.ts';
    const afterQuery = 'show evidence after:2026-07-01T00:00:00.000Z for currentValue';

    const beforeA = deriveRecallContext(beforeQuery, environment());
    const beforeB = deriveRecallContext(beforeQuery, environment());
    const after = deriveRecallContext(afterQuery, environment());

    expect(beforeA).toEqual(beforeB);
    expect(beforeA.temporal).toEqual({
      mode: 'before',
      atMs: Date.parse('2026-07-01T00:00:00.000Z'),
    });
    expect(beforeA.cues).toEqual(expect.arrayContaining(['before', 'path']));
    expect(beforeA.activePaths).toEqual(['src/current.ts']);
    expect(after.temporal).toEqual({
      mode: 'after',
      atMs: Date.parse('2026-07-01T00:00:00.000Z'),
    });
    expect(after.activeSymbols).toEqual(['currentValue']);
  });

  it('uses the supplied as-of timestamp for a bounded recent window', () => {
    const context = deriveRecallContext('show recent:7d failures', environment());

    expect(context.temporal).toEqual({
      mode: 'recent',
      sinceMs: AS_OF - 7 * 24 * 60 * 60 * 1000,
    });
    expect(context.cues).toEqual(expect.arrayContaining(['recent', 'error']));
  });

  it('derives an explicit requested test outcome without consulting an evaluator label', () => {
    const failed = deriveRecallContext('inspect the failed test', environment());
    const passed = deriveRecallContext('inspect the passing test', environment());
    const ambiguous = deriveRecallContext('compare passing and failing tests', environment());

    expect(failed.requestedTestOutcome).toBe('fail');
    expect(passed.requestedTestOutcome).toBe('pass');
    expect(ambiguous.requestedTestOutcome).toBeUndefined();
    expect(ambiguous.unknownReasons).toContain('test outcome cue is ambiguous');
  });

  it('treats ambiguous natural-language temporal cues as unknown', () => {
    const plain = deriveRecallContext('what happened before the upgrade', environment());
    const conflicting = deriveRecallContext(
      'compare current behavior before:2026-07-01T00:00:00.000Z',
      environment(),
    );

    expect(plain.temporal).toEqual({ mode: 'unknown' });
    expect(plain.cues).not.toContain('before');
    expect(plain.unknownReasons).toContain('before cue requires an explicit UTC timestamp');
    expect(conflicting.temporal).toEqual({ mode: 'unknown' });
    expect(conflicting.unknownReasons).toContain('multiple temporal cues are ambiguous');
  });

  it('activates only exact known path/symbol and explicit branch cues', () => {
    const context = deriveRecallContext(
      'current file currentValue on branch:feature/validity',
      environment(),
    );

    expect(context.activePaths).toEqual(['src/current.ts']);
    expect(context.activeSymbols).toEqual(['currentValue']);
    expect(context.requestedBranch).toBe('feature/validity');
    expect(context.cues).toEqual(expect.arrayContaining(['current', 'path', 'symbol', 'branch']));

    const nearMatch = deriveRecallContext(
      'inspect src/current.tsx and currentValueExtra',
      environment(),
    );
    expect(nearMatch.activePaths).toEqual([]);
    expect(nearMatch.activeSymbols).toEqual([]);
  });

  it('returns no active cues for a query without deterministic signals', () => {
    const context = deriveRecallContext('explain the implementation', environment());

    expect(context.temporal).toEqual({ mode: 'unknown' });
    expect(context.activePaths).toEqual([]);
    expect(context.activeSymbols).toEqual([]);
    expect(context.cues).toEqual([]);
    expect(context.unknownReasons).toEqual([]);
  });

  it('does not activate test/error fingerprints when the explicit environment lacks them', () => {
    const context = deriveRecallContext(
      'debug the failed test and error',
      environment({ testCommandSha256: undefined, errorSha256: undefined }),
    );

    expect(context.cues).not.toContain('test');
    expect(context.cues).not.toContain('error');
    expect(context.unknownReasons).toEqual(expect.arrayContaining([
      'test cue has no explicit test-command fingerprint',
      'error cue has no explicit error fingerprint',
    ]));
  });

  it('rejects malformed explicit repository state instead of inferring replacements', () => {
    const malformed = {
      ...environment(),
      revision: 'short',
      sourceFileSha256ByPath: { '../escape.ts': 'f'.repeat(16) },
      unexpected: true,
    };

    const result = validateRecallEnvironment(malformed);
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(expect.arrayContaining([
      'recall environment: unknown field unexpected',
      'recall environment.revision must be a lowercase full Git object id',
      'recall environment.sourceFileSha256ByPath key "../escape.ts" must be a safe POSIX path',
      'recall environment.sourceFileSha256ByPath.../escape.ts must be a lowercase full SHA-256 digest',
    ]));
    expect(() => deriveRecallContext('current', malformed as RecallEnvironmentV1)).toThrow(
      'recall environment.revision must be a lowercase full Git object id',
    );
  });

  it('rejects future temporal cutoffs and bounded-input violations', () => {
    const future = deriveRecallContext(
      'after:2027-01-01T00:00:00.000Z',
      environment(),
    );
    expect(future.temporal).toEqual({ mode: 'unknown' });
    expect(future.unknownReasons).toContain('invalid explicit after timestamp');

    expect(() => deriveRecallContext(
      'x'.repeat(VALIDITY_AWARE_INPUT_LIMITS.maxQueryBytes + 1),
      environment(),
    )).toThrow(`query exceeds ${VALIDITY_AWARE_INPUT_LIMITS.maxQueryBytes} bytes`);
    expect(validateRecallEnvironment(environment({ corpusId: '../other' })).errors).toContain(
      'recall environment.corpusId must be a stable 1-128 character identifier',
    );

    const repeatedInvalid = deriveRecallContext(
      'before:2026-99-99T00:00:00.000Z before:2026-99-99T00:00:00.000Z',
      environment(),
    );
    expect(repeatedInvalid.unknownReasons).toEqual(['invalid explicit before timestamp']);

    const sourceFileSha256ByPath = Object.fromEntries(
      Array.from({ length: 257 }, (_, index) => [`src/source-${index}.ts`, FILE_HASH]),
    );
    const symbolsByPath = Object.fromEntries(
      Array.from({ length: 256 }, (_, index) => [`src/symbol-${index}.ts`, {}]),
    );
    expect(validateRecallEnvironment(environment({
      currentPath: undefined,
      sourceFileSha256ByPath,
      symbolsByPath,
    })).errors).toContain(
      `recall environment state must contain at most ${VALIDITY_AWARE_INPUT_LIMITS.maxStatePaths} unique paths`,
    );
  });
});
