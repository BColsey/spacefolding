import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  CONTEXT_ARM_LIMITS,
  runContextArmExperiment,
  serializeContextArmAgentPayload,
  validateContextArmExperimentInput,
  type ContextArmCorpusEntry,
  type ContextArmExperimentInput,
  type ContextArmExperimentResult,
  type ContextArmLockedPoolEntry,
  type NormalContextArmName,
} from '../benchmarks/context-arms/index.ts';
import type {
  TaskPatch,
  TaskSuccessDataset,
  TaskSuccessTask,
} from '../benchmarks/task-success/types.ts';

const REVISION = 'a'.repeat(40);
const OTHER_REVISION = 'b'.repeat(40);
const CORPUS_ID = 'context-fixture';

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function patch(newValue: string): TaskPatch {
  const path = 'src/add.ts';
  const content = [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    '@@ -1 +1 @@',
    '-export const result = "old";',
    `+export const result = "${newValue}";`,
    '',
  ].join('\n');
  return {
    format: 'git-unified-diff',
    content,
    sha256: sha256(content),
    touchedFiles: [path],
    hunks: [{ path, oldStart: 1, oldLines: 1, newStart: 1, newLines: 1 }],
  };
}

function fixtureTask(text = 'Fix addNumbers so it returns a sum.'): TaskSuccessTask {
  return {
    schemaVersion: 1,
    id: 'ctx-task',
    repository: {
      path: '/tmp/context-arm-fixture',
      baseRevision: REVISION,
    },
    task: {
      text,
      contamination: {
        mentionsTouchedFiles: false,
        includesGoldPatch: false,
        includesJudgeEvidence: false,
      },
    },
    goldPatch: patch('gold'),
    wrongPatch: patch('wrong'),
    judge: {
      kind: 'scoped-command',
      policyId: 'node-test',
      args: ['tests/secret.test.js'],
      scope: ['tests/secret.test.js'],
    },
    hiddenEvidence: {
      goldPatch: true,
      wrongPatch: true,
      judge: true,
      touchedHunks: true,
    },
    execution: {
      timeoutMs: 10_000,
      maxOutputBytes: 64 * 1024,
      envAllowlist: ['CI'],
    },
    reproducibility: {
      source: 'synthetic',
      sourceRevision: null,
      generator: 'context-arm-fixture',
    },
  };
}

function dataset(task = fixtureTask()): TaskSuccessDataset {
  return { schemaVersion: 1, tasks: [task] };
}

function corpusEntry(
  id: string,
  path: string,
  text: string,
  overrides: Partial<ContextArmCorpusEntry> = {},
): ContextArmCorpusEntry {
  const finalText = overrides.text ?? text;
  return {
    id,
    corpusId: CORPUS_ID,
    revision: REVISION,
    path,
    text: finalText,
    blobSha256: overrides.blobSha256 ?? sha256(finalText),
    mode: '100644',
    ...overrides,
  };
}

function lockedEntry(
  id: string,
  path: string,
  text: string,
  score: number,
  structural: number,
  overrides: Partial<ContextArmLockedPoolEntry> = {},
): ContextArmLockedPoolEntry {
  const base = corpusEntry(id, path, text, overrides);
  return {
    ...base,
    result: {
      chunkId: id,
      score,
      sources: [
        ...(structural > 0 ? ['structural' as const] : []),
        ...(score - structural > 0 ? ['fts' as const] : []),
      ],
      sourceScores: {
        structural,
        vector: 0,
        fts: score - structural,
        graph: 0,
        dependency: 0,
        final: score,
      },
      reasons: [`fixture score ${id}`],
    },
    ...overrides,
  };
}

function allowedCorpus(): ContextArmCorpusEntry[] {
  return [
    corpusEntry(
      'secret-judge',
      'tests/secret.test.js',
      'SECRET JUDGE SCOPE should never enter a normal agent payload.',
    ),
    corpusEntry('source-add', 'src/add.ts', 'export function addNumbers(a, b) { return a + b; }'),
    corpusEntry('notes-calendar', 'docs/calendar.md', 'Calendar planning notes.'),
  ];
}

function lockedPool(): ContextArmLockedPoolEntry[] {
  return [
    lockedEntry(
      'secret-locked',
      'tests/secret.test.js',
      'SECRET JUDGE CONTENT IN LOCKED POOL',
      1,
      1,
    ),
    lockedEntry('ref-a', 'src/a.ts', 'sum alpha', 0.9, 0.9),
    lockedEntry('ref-b', 'src/b.ts', 'sum bravo', 0.8, 0.8),
    lockedEntry('wrong-a', 'src/x.ts', 'zzzzzzzzz', 0.1, 0.1),
    lockedEntry('wrong-b', 'src/y.ts', 'yyyyyyyyy', 0.05, 0.05),
  ];
}

function experiment(overrides: Partial<ContextArmExperimentInput> = {}): ContextArmExperimentInput {
  return {
    schemaVersion: 1,
    dataset: dataset(),
    taskId: 'ctx-task',
    arms: [
      'no-context',
      'lexical-allowed-corpus',
      'structural-locked-pool',
      'validity-aware-locked-pool',
      'same-budget-shuffled-control',
      'same-budget-wrong-control',
    ],
    corpus: { corpusId: CORPUS_ID, revision: REVISION },
    budget: { maxItems: 2, maxBytes: 1024 },
    seed: 17,
    selfSearchPolicy: 'none',
    controlReferenceArm: 'structural-locked-pool',
    validityConfig: { enabled: true, candidateWindow: 4, weight: 0.1 },
    allowedCorpus: allowedCorpus(),
    lockedPool: lockedPool(),
    validityState: {
      environment: {
        schemaVersion: 1,
        corpusId: CORPUS_ID,
        revision: REVISION,
        branch: 'main',
        asOfMs: Date.parse('2026-07-11T00:00:00.000Z'),
        sourceFileSha256ByPath: {},
        symbolsByPath: {},
      },
      anchorSidecar: {
        schemaVersion: 1,
        anchorsByChunkId: {},
      },
    },
    ...overrides,
  };
}

function payloadFor(result: ContextArmExperimentResult, arm: NormalContextArmName) {
  const index = result.evaluatorAudit.runs.findIndex((run) => run.arm === arm);
  expect(index).toBeGreaterThanOrEqual(0);
  return result.agentPayloads[index];
}

describe('trusted offline context-arm boundary', () => {
  it('derives judge exclusions internally and separates blinded payloads from evaluator audit', () => {
    const input = experiment();
    const result = runContextArmExperiment(input);

    expect(validateContextArmExperimentInput(input)).toEqual({ valid: true, errors: [] });
    expect(result.agentPayloads).toHaveLength(result.evaluatorAudit.runs.length);
    expect(JSON.stringify(result.agentPayloads)).not.toMatch(
      /secret\.test|SECRET JUDGE|goldPatch|wrongPatch|judge|hiddenEvidence|same-budget|diagnostics|score|reasons/i,
    );
    expect(JSON.stringify(result.evaluatorAudit)).not.toContain('tests/secret.test.js');
    expect(result.evaluatorAudit.excludedJudgeScope).toMatchObject({ count: 1 });
    expect(result.evaluatorAudit.excludedJudgeScope).not.toHaveProperty('paths');
    expect(result.evaluatorAudit.lockedPool.count).toBe(4);
    expect(result.evaluatorAudit.empiricalClaimMade).toBe(false);

    result.evaluatorAudit.runs.forEach((audit, index) => {
      const bytes = Buffer.byteLength(serializeContextArmAgentPayload(result.agentPayloads[index]), 'utf8');
      expect(audit.agentPayloadBytes).toBe(bytes);
      expect(bytes).toBeLessThanOrEqual(input.budget.maxBytes);
      expect(result.agentPayloads[index]).not.toHaveProperty('arm');
      expect(result.agentPayloads[index]).not.toHaveProperty('manifest');
    });

    const structural = payloadFor(result, 'structural-locked-pool');
    const shuffled = payloadFor(result, 'same-budget-shuffled-control');
    const wrong = payloadFor(result, 'same-budget-wrong-control');
    expect(structural.context.map((item) => item.path)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(new Set(shuffled.context.map((item) => item.path))).toEqual(
      new Set(structural.context.map((item) => item.path)),
    );
    expect(shuffled.context).not.toEqual(structural.context);
    expect(wrong.context.map((item) => item.path)).toEqual(['src/x.ts', 'src/y.ts']);
    expect(new Set(wrong.context.map((item) => item.path))).toEqual(new Set(['src/x.ts', 'src/y.ts']));

    const referenceAudit = result.evaluatorAudit.runs.find((run) => run.arm === 'structural-locked-pool')!;
    for (const arm of ['same-budget-shuffled-control', 'same-budget-wrong-control'] as const) {
      const audit = result.evaluatorAudit.runs.find((run) => run.arm === arm)!;
      expect(audit.agentPayloadBytes).toBe(referenceAudit.agentPayloadBytes);
      expect(audit.selectedItemCount).toBe(referenceAudit.selectedItemCount);
      expect(audit.control).toMatchObject({
        referenceArm: 'structural-locked-pool',
        exactItemCountMatched: true,
        exactPayloadBytesMatched: true,
      });
    }
  });

  it('rejects prototype/accessor/cyclic inputs and contaminated full tasks', () => {
    const inherited = Object.create(experiment());
    expect(validateContextArmExperimentInput(inherited)).toMatchObject({ valid: false });
    expect(validateContextArmExperimentInput(inherited).errors.join('\n')).toMatch(/plain object|own data/i);

    const cyclic = experiment() as ContextArmExperimentInput & { cycle?: unknown };
    cyclic.cycle = cyclic;
    const cycleResult = validateContextArmExperimentInput(cyclic);
    expect(cycleResult.valid).toBe(false);
    expect(cycleResult.errors.join('\n')).toMatch(/cycles|shared object/i);

    const accessor = experiment() as ContextArmExperimentInput;
    Object.defineProperty(accessor, 'seed', { enumerable: true, get: () => 17 });
    expect(validateContextArmExperimentInput(accessor)).toMatchObject({ valid: false });

    const contaminatedDataset = structuredClone(dataset());
    contaminatedDataset.tasks[0].task.text = contaminatedDataset.tasks[0].goldPatch.content;
    const contaminated = validateContextArmExperimentInput(experiment({ dataset: contaminatedDataset }));
    expect(contaminated.valid).toBe(false);
    expect(contaminated.errors.join('\n')).toMatch(/exposes|hidden/i);

    const evaluatorArm = experiment({ arms: ['oracle-hidden-context' as NormalContextArmName] });
    expect(validateContextArmExperimentInput(evaluatorArm)).toMatchObject({ valid: false });
  });

  it('rejects unattested, pathless, symlink/gitlink, cross-revision, and non-finite entries', () => {
    const invalids: ContextArmExperimentInput[] = [];

    const symlink = experiment();
    symlink.allowedCorpus[0].mode = '120000' as ContextArmCorpusEntry['mode'];
    invalids.push(symlink);

    const gitlink = experiment();
    gitlink.lockedPool[0].mode = '160000' as ContextArmCorpusEntry['mode'];
    invalids.push(gitlink);

    const wrongHash = experiment();
    wrongHash.allowedCorpus[1].blobSha256 = '0'.repeat(64);
    invalids.push(wrongHash);

    const wrongRevision = experiment();
    wrongRevision.lockedPool[1].revision = OTHER_REVISION;
    invalids.push(wrongRevision);

    const pathless = experiment() as unknown as { lockedPool: Array<Record<string, unknown>> };
    delete pathless.lockedPool[1].path;
    invalids.push(pathless as unknown as ContextArmExperimentInput);

    const traversal = experiment();
    traversal.lockedPool[1].path = '../../outside-secret';
    invalids.push(traversal);

    const nonFinite = experiment();
    nonFinite.lockedPool[1].result.score = Number.POSITIVE_INFINITY;
    invalids.push(nonFinite);

    for (const value of invalids) {
      expect(validateContextArmExperimentInput(value).valid).toBe(false);
      expect(() => runContextArmExperiment(value)).toThrow();
    }
  });

  it('rejects hidden evidence and control labels even when blob attestations match', () => {
    const hiddenPatch = experiment();
    const text = hiddenPatch.dataset.tasks[0].goldPatch.content;
    hiddenPatch.allowedCorpus[1].text = text;
    hiddenPatch.allowedCorpus[1].blobSha256 = sha256(text);
    expect(validateContextArmExperimentInput(hiddenPatch).errors.join('\n')).toMatch(/hidden patch\/judge evidence/i);

    const controlLabel = experiment();
    controlLabel.lockedPool[1].text = 'same-budget-wrong-control';
    controlLabel.lockedPool[1].blobSha256 = sha256(controlLabel.lockedPool[1].text);
    expect(validateContextArmExperimentInput(controlLabel).errors.join('\n')).toMatch(/control label/i);
  });

  it('rejects exact hidden judge paths and distinctive added patch lines embedded in allowed text', () => {
    const judgePathLeak = experiment({
      arms: ['lexical-allowed-corpus'],
      controlReferenceArm: null,
      allowedCorpus: [corpusEntry(
        'judge-path-leak',
        'docs/hint.md',
        'For addNumbers, the evaluator runs tests/secret.test.js after the edit.',
      )],
      lockedPool: [],
      validityState: null,
    });
    expect(validateContextArmExperimentInput(judgePathLeak).errors.join('\n')).toMatch(
      /exact hidden judge path/i,
    );

    const goldLineLeak = experiment({
      arms: ['lexical-allowed-corpus'],
      controlReferenceArm: null,
      allowedCorpus: [corpusEntry(
        'gold-line-leak',
        'docs/hint.md',
        'Apply this answer exactly: export const result = "gold";',
      )],
      lockedPool: [],
      validityState: null,
    });
    expect(validateContextArmExperimentInput(goldLineLeak).errors.join('\n')).toMatch(
      /exact distinctive added control-patch line/i,
    );

    const benign = experiment({
      arms: ['lexical-allowed-corpus'],
      controlReferenceArm: null,
      allowedCorpus: [corpusEntry(
        'benign-language',
        'docs/review.md',
        'A review panel can judge results, and ordinary source files may contain braces like {}.',
      )],
      lockedPool: [],
      validityState: null,
    });
    expect(validateContextArmExperimentInput(benign)).toEqual({ valid: true, errors: [] });
  });

  it('fails closed when an id-level shuffle is identical at the serialized agent boundary', () => {
    const duplicateVisibleEntries = experiment({
      arms: ['structural-locked-pool', 'same-budget-shuffled-control'],
      controlReferenceArm: 'structural-locked-pool',
      allowedCorpus: [],
      lockedPool: [
        lockedEntry('duplicate-visible-a', 'src/duplicate.ts', 'same visible bytes', 0.9, 0.9),
        lockedEntry('duplicate-visible-b', 'src/duplicate.ts', 'same visible bytes', 0.8, 0.8),
      ],
      validityState: null,
    });

    const validation = validateContextArmExperimentInput(duplicateVisibleEntries);
    expect(validation.valid).toBe(false);
    expect(validation.errors.join('\n')).toMatch(/observably distinct serialized agent payload/i);
  });

  it('fails closed on impossible exact-byte controls and undersized payload budgets', () => {
    const impossible = experiment();
    impossible.lockedPool = impossible.lockedPool.filter((entry) => !entry.id.startsWith('wrong-'));
    expect(validateContextArmExperimentInput(impossible).errors.join('\n')).toMatch(/exact item count and payload bytes/i);

    const oneItemShuffle = experiment({ budget: { maxItems: 1, maxBytes: 1024 } });
    expect(validateContextArmExperimentInput(oneItemShuffle).errors.join('\n')).toMatch(/at least two selected/i);

    const zeroBudget = experiment({
      arms: ['no-context'],
      controlReferenceArm: null,
      allowedCorpus: [],
      lockedPool: [],
      validityState: null,
      budget: { maxItems: 0, maxBytes: 0 },
    });
    expect(validateContextArmExperimentInput(zeroBudget).errors.join('\n')).toMatch(/minimum .*blinded payload/i);
  });

  it('applies arm-specific query and aggregate corpus bounds before declaring input valid', () => {
    const longQueryDataset = dataset(fixtureTask('x'.repeat(VALIDITY_AWARE_INPUT_LIMIT_FOR_TEST())));
    const longQuery = experiment({ dataset: longQueryDataset });
    expect(validateContextArmExperimentInput(longQuery).errors.join('\n')).toMatch(/validity-aware task text exceeds/i);

    const hugeText = 'x'.repeat(CONTEXT_ARM_LIMITS.maxEntryBytes);
    const hugeAllowed = Array.from(
      { length: Math.floor(CONTEXT_ARM_LIMITS.maxTotalCorpusBytes / CONTEXT_ARM_LIMITS.maxEntryBytes) + 1 },
      (_, index) => corpusEntry(`huge-${index}`, `src/huge-${index}.js`, hugeText),
    );
    const aggregate = experiment({ allowedCorpus: hugeAllowed });
    expect(validateContextArmExperimentInput(aggregate).errors.join('\n')).toMatch(/aggregate text byte limit/i);
  });

  it('rejects out-of-domain and source-inconsistent retrieval scores', () => {
    const negative = experiment();
    negative.lockedPool[1].result.score = -0.01;
    negative.lockedPool[1].result.sourceScores!.final = -0.01;
    expect(validateContextArmExperimentInput(negative).errors.join('\n')).toMatch(/score must be in/i);

    const oversized = experiment();
    oversized.lockedPool[1].result.score = 1_000_001;
    oversized.lockedPool[1].result.sourceScores!.structural = 1_000_001;
    oversized.lockedPool[1].result.sourceScores!.final = 1_000_001;
    expect(validateContextArmExperimentInput(oversized).errors.join('\n')).toMatch(/score must be in/i);

    const mismatchedSource = experiment();
    mismatchedSource.lockedPool[1].result.sources = ['fts'];
    expect(validateContextArmExperimentInput(mismatchedSource).errors.join('\n')).toMatch(
      /sourceScores\.structural.*not declared in sources/i,
    );

    const componentExceedsFinal = experiment();
    componentExceedsFinal.lockedPool[1].result.sourceScores!.structural = 1;
    expect(validateContextArmExperimentInput(componentExceedsFinal).errors.join('\n')).toMatch(
      /sourceScores\.structural.*must not exceed.*final/i,
    );
  });

  it('accounts exact serialized payload bytes without reserializing the growing payload per candidate', () => {
    const selected = lockedEntry(
      'selected-large',
      'src/selected.ts',
      `sum ${'x'.repeat(2_000)}`,
      100,
      100,
    );
    const rejected = Array.from({ length: 64 }, (_, index) => lockedEntry(
      `rejected-${index}`,
      `src/rejected-${index}.ts`,
      `sum ${'y'.repeat(256)}`,
      99 - index,
      99 - index,
    ));
    const publicTask = { schemaVersion: 1 as const, id: 'ctx-task', text: fixtureTask().task.text };
    const exactOneItemBytes = Buffer.byteLength(serializeContextArmAgentPayload({
      schemaVersion: 1,
      dryRun: true,
      task: publicTask,
      context: [{ path: selected.path, text: selected.text }],
    }), 'utf8');
    const input = experiment({
      arms: ['structural-locked-pool'],
      controlReferenceArm: null,
      budget: { maxItems: 2, maxBytes: exactOneItemBytes },
      allowedCorpus: [],
      lockedPool: [selected, ...rejected],
      validityState: null,
    });

    const stringify = vi.spyOn(JSON, 'stringify');
    try {
      const result = runContextArmExperiment(input);
      expect(result.agentPayloads[0].context).toHaveLength(1);
      expect(result.evaluatorAudit.runs[0].agentPayloadBytes).toBe(exactOneItemBytes);
      const payloadSerializations = stringify.mock.calls.filter(([value]) => (
        typeof value === 'object'
        && value !== null
        && Object.hasOwn(value, 'dryRun')
        && Object.hasOwn(value, 'task')
        && Object.hasOwn(value, 'context')
      ));
      expect(payloadSerializations.length).toBeLessThanOrEqual(4);
    } finally {
      stringify.mockRestore();
    }
  });

  it('uses bytewise tie ordering and binds audit identity to the immutable pool', () => {
    const tieInput = experiment({
      arms: ['lexical-allowed-corpus'],
      controlReferenceArm: null,
      allowedCorpus: [
        corpusEntry('lower', 'src/a.ts', 'none'),
        corpusEntry('upper', 'src/A.ts', 'none'),
      ],
      lockedPool: [],
      validityState: null,
    });
    const tie = runContextArmExperiment(tieInput);
    expect(tie.agentPayloads[0].context.map((item) => item.path)).toEqual(['src/A.ts', 'src/a.ts']);

    const firstInput = experiment();
    const first = runContextArmExperiment(firstInput);
    const second = runContextArmExperiment(firstInput);
    expect(second).toEqual(first);
    expect(Object.isFrozen(first.agentPayloads[0])).toBe(true);

    const changedInput = experiment();
    changedInput.lockedPool[4].result.reasons[0] = 'changed attested retrieval reason';
    const changed = runContextArmExperiment(changedInput);
    expect(changed.evaluatorAudit.lockedPool.sha256).not.toBe(first.evaluatorAudit.lockedPool.sha256);
  });

  it('reranks the shared locked pool by validity while keeping diagnostics evaluator-only', () => {
    const task = fixtureTask('Use the current sum behavior.');
    const stale = lockedEntry('stale', 'src/a.ts', 'sum alpha', 0.9, 0.2);
    const current = lockedEntry('current', 'src/b.ts', 'sum bravo', 0.8, 0.2);
    const currentSource = sha256('current source');
    const input = experiment({
      dataset: dataset(task),
      arms: ['validity-aware-locked-pool'],
      controlReferenceArm: null,
      allowedCorpus: [],
      lockedPool: [stale, current],
      validityConfig: { enabled: true, candidateWindow: 2, weight: 0.1 },
      validityState: {
        environment: {
          schemaVersion: 1,
          corpusId: CORPUS_ID,
          revision: REVISION,
          branch: 'main',
          asOfMs: Date.parse('2026-07-11T00:00:00.000Z'),
          sourceFileSha256ByPath: {
            'src/a.ts': sha256('changed source'),
            'src/b.ts': currentSource,
          },
          symbolsByPath: {},
        },
        anchorSidecar: {
          schemaVersion: 1,
          anchorsByChunkId: {
            stale: {
              schemaVersion: 1,
              anchorId: 'anchor-stale',
              chunkId: 'stale',
              corpusId: CORPUS_ID,
              revision: REVISION,
              branch: 'main',
              path: stale.path,
              chunkTextSha256: sha256(stale.text),
              sourceFileSha256: sha256('old source'),
              observedAtMs: Date.parse('2026-07-01T00:00:00.000Z'),
              invalidatesOn: ['source-file-changed'],
            },
            current: {
              schemaVersion: 1,
              anchorId: 'anchor-current',
              chunkId: 'current',
              corpusId: CORPUS_ID,
              revision: REVISION,
              branch: 'main',
              path: current.path,
              chunkTextSha256: sha256(current.text),
              sourceFileSha256: currentSource,
              observedAtMs: Date.parse('2026-07-01T00:00:00.000Z'),
              invalidatesOn: ['source-file-changed'],
            },
          },
        },
      },
    });

    const result = runContextArmExperiment(input);
    expect(result.agentPayloads[0].context.map((entry) => entry.path)).toEqual(['src/b.ts', 'src/a.ts']);
    expect(result.agentPayloads[0]).not.toHaveProperty('diagnostics');
    expect(result.evaluatorAudit.runs[0].diagnosticsSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects evaluator/hidden fields in normal validity state', () => {
    const input = experiment();
    (input.validityState!.environment as unknown as Record<string, unknown>).testCommandSha256 = '0'.repeat(64);
    const result = validateContextArmExperimentInput(input);
    expect(result.valid).toBe(false);
    expect(result.errors.join('\n')).toMatch(/hidden-state unsupported/i);
  });
});

function VALIDITY_AWARE_INPUT_LIMIT_FOR_TEST(): number {
  // The task schema allows 32 KiB; context-arm validity is deliberately stricter at 8 KiB.
  return 8 * 1024 + 1;
}
