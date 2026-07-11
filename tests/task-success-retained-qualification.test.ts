import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RETAINED_QUALIFICATION_CLI_EXIT_CODES,
  parseRetainedQualificationArgs,
  retainedQualificationMain,
  runRetainedQualificationCli,
  writeJsonArtifactsAtomically,
  type CommitPreparedArtifact,
} from '../benchmarks/task-success/retain-qualified.ts';
import {
  buildRetainedQualification,
  sha256Bytes,
  stableJsonBytes,
  withRetainedQualificationArtifacts,
  artifactEntry,
} from '../benchmarks/task-success/retained-qualification.ts';
import {
  DISPOSABLE_CLONE_POLICY_VERSION,
  FILE_ASSERTION_POLICY_VERSION,
  PROCESS_ISOLATION_POLICY_VERSION,
  QUALIFICATION_CONTRACT_VERSION,
  QUALIFICATION_EXIT_CODES,
  QUALIFICATION_REPORT_SCHEMA_VERSION,
  SOURCE_FINGERPRINT_POLICY_VERSION,
  type TaskQualificationResult,
  type TaskSuccessQualificationReport,
} from '../benchmarks/task-success/qualification-runner.ts';
import { CHECKOUT_SNAPSHOT_POLICY_VERSION } from '../benchmarks/task-success/checkout-snapshot.ts';
import {
  NODE_TEST_POLICY_VERSION,
  NODE_TEST_RUNTIME_VERSION,
} from '../benchmarks/task-success/judges.ts';
import { parseTaskSuccessDataset } from '../benchmarks/task-success/schema.ts';
import type { TaskPatch, TaskSuccessDataset, TaskSuccessTask } from '../benchmarks/task-success/types.ts';

const roots: string[] = [];
const projectRoot = resolve('.');
const cliPath = join(projectRoot, 'benchmarks', 'task-success', 'retain-qualified.ts');

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function patch(oldValue: string, newValue: string): TaskPatch {
  const path = 'src/value.txt';
  const content = [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    '@@ -1 +1 @@',
    `-${oldValue}`,
    `+${newValue}`,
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

function task(id: string, repositoryPath: string): TaskSuccessTask {
  return {
    schemaVersion: 1,
    id,
    repository: {
      path: repositoryPath,
      baseRevision: '0123456789012345678901234567890123456789',
    },
    task: {
      text: `Correct the stored result for task ${id}.`,
      contamination: {
        mentionsTouchedFiles: false,
        includesGoldPatch: false,
        includesJudgeEvidence: false,
      },
    },
    goldPatch: patch('old', 'gold'),
    wrongPatch: patch('old', 'wrong'),
    judge: {
      kind: 'file-assertion',
      assertions: [{ path: 'src/value.txt', operator: 'equals', value: 'gold\n' }],
    },
    hiddenEvidence: { goldPatch: true, wrongPatch: true, judge: true, touchedHunks: true },
    execution: { timeoutMs: 10_000, maxOutputBytes: 64 * 1024, envAllowlist: [] },
    reproducibility: { source: 'synthetic', sourceRevision: null, generator: 'retained-fixture' },
  };
}

function dataset(ids: string[]): TaskSuccessDataset {
  const root = mkdtempSync(join(tmpdir(), 'spacefolding-retained-qualification-test-'));
  roots.push(root);
  const repositoryPath = join(root, 'repo');
  mkdirSync(repositoryPath);
  return {
    schemaVersion: 1,
    tasks: ids.map((id) => task(id, repositoryPath)),
  };
}

function qualifiedTask(
  sourceTask: TaskSuccessTask,
  classification: TaskQualificationResult['classification'] = 'accepted',
): TaskQualificationResult {
  const semanticSha256 = '1'.repeat(64);
  const mutationSha256 = '2'.repeat(64);
  const checkout = {
    policyVersion: CHECKOUT_SNAPSHOT_POLICY_VERSION,
    entries: 2,
    regularFiles: 2,
    directories: 0,
    symlinks: 0,
    logicalBytes: 16,
    semanticSha256,
    mutationSha256,
    excludedTopLevelGit: true as const,
  };
  const fingerprint = {
    headOid: sourceTask.repository.baseRevision,
    indexSha256: '3'.repeat(64),
    entries: 2,
    entriesSha256: '4'.repeat(64),
    digest: '5'.repeat(64),
  };
  const controls: TaskQualificationResult['controls'] = (
    ['prePatch', 'gold', 'noOp', 'wrong', 'repeatedGold'] as const
  ).map((name) => {
    const controlPatch = name === 'gold' || name === 'repeatedGold'
      ? sourceTask.goldPatch
      : name === 'wrong'
        ? sourceTask.wrongPatch
        : null;
    const expected = name === 'gold' || name === 'repeatedGold' ? 'pass' as const : 'fail' as const;
    const changedPaths = controlPatch?.touchedFiles ?? [];
    return {
      name,
      expected,
      preparation: name === 'gold' || name === 'repeatedGold'
        ? 'gold-patch' as const
        : name === 'wrong'
          ? 'wrong-patch' as const
          : name === 'noOp'
            ? 'no-op' as const
            : 'base' as const,
      patchSha256: controlPatch?.sha256 ?? null,
      expectedChangedPaths: changedPaths,
      changedPathsBeforeJudge: changedPaths,
      changedPathsAfterJudge: changedPaths,
      appliedPatch: controlPatch === null
        ? null
        : { sha256: controlPatch.sha256, modifiedPaths: changedPaths },
      checkoutBefore: checkout,
      checkoutAfter: checkout,
      checkoutUnchanged: true,
      judge: {
        outcome: expected,
        reasonCode: expected === 'pass' ? 'judge_passed' as const : 'assertion_failed' as const,
        durationMs: 0,
        process: null,
        assertions: [{
          path: 'src/value.txt',
          operator: 'equals' as const,
          outcome: expected,
          reasonCode: expected === 'pass' ? 'judge_passed' as const : 'assertion_failed' as const,
        }],
        nodeTestSummary: null,
      },
      actual: expected,
      matchedExpectation: true,
      classification: 'accepted' as const,
      reasonCode: 'control_matched' as const,
      durationMs: 0,
    };
  });
  const result: TaskQualificationResult = {
    taskId: sourceTask.id,
    baseRevision: sourceTask.repository.baseRevision,
    objectFormat: 'sha1',
    classification: 'accepted',
    reasonCode: 'all_controls_matched',
    controls,
    repeatedGold: {
      checked: true,
      matched: true,
      signatureVersion: 'judge-semantic-v1',
      goldSignature: '6'.repeat(64),
      repeatedGoldSignature: '6'.repeat(64),
      checkoutSemanticMatched: true,
    },
    sourceBefore: fingerprint,
    sourceAfter: fingerprint,
    sourceUnchanged: true,
    durationMs: 0,
  };
  if (classification === 'rejected') {
    const rejected = result.controls[3];
    rejected.judge = {
      outcome: 'pass',
      reasonCode: 'judge_passed',
      durationMs: 0,
      process: null,
      assertions: [{
        path: 'src/value.txt',
        operator: 'equals',
        outcome: 'pass',
        reasonCode: 'judge_passed',
      }],
      nodeTestSummary: null,
    };
    rejected.actual = 'pass';
    rejected.matchedExpectation = false;
    rejected.classification = 'rejected';
    rejected.reasonCode = 'control_outcome_mismatch';
    result.classification = 'rejected';
    result.reasonCode = 'control_outcome_mismatch';
  } else if (classification === 'input-invalid') {
    const invalid = result.controls[1];
    invalid.changedPathsBeforeJudge = null;
    invalid.changedPathsAfterJudge = null;
    invalid.appliedPatch = null;
    invalid.checkoutBefore = null;
    invalid.checkoutAfter = null;
    invalid.checkoutUnchanged = null;
    invalid.judge = null;
    invalid.actual = null;
    invalid.matchedExpectation = null;
    invalid.classification = 'input-invalid';
    invalid.reasonCode = 'patch_apply_failed';
    result.repeatedGold = {
      checked: false,
      matched: null,
      signatureVersion: 'judge-semantic-v1',
      goldSignature: null,
      repeatedGoldSignature: '6'.repeat(64),
      checkoutSemanticMatched: null,
    };
    result.classification = 'input-invalid';
    result.reasonCode = 'patch_apply_failed';
  } else if (classification === 'indeterminate') {
    const indeterminate = result.controls[0];
    indeterminate.changedPathsBeforeJudge = null;
    indeterminate.changedPathsAfterJudge = null;
    indeterminate.checkoutBefore = null;
    indeterminate.checkoutAfter = null;
    indeterminate.checkoutUnchanged = null;
    indeterminate.judge = null;
    indeterminate.actual = null;
    indeterminate.matchedExpectation = null;
    indeterminate.classification = 'indeterminate';
    indeterminate.reasonCode = 'clone_failed';
    result.classification = 'indeterminate';
    result.reasonCode = 'clone_failed';
  } else if (classification === 'safety-violation') {
    const safety = result.controls[0];
    safety.changedPathsAfterJudge = null;
    safety.checkoutAfter = null;
    safety.checkoutUnchanged = null;
    safety.judge = null;
    safety.actual = null;
    safety.matchedExpectation = null;
    safety.classification = 'safety-violation';
    safety.reasonCode = 'checkout_mutated';
    result.controls.splice(1);
    result.repeatedGold = {
      checked: false,
      matched: null,
      signatureVersion: 'judge-semantic-v1',
      goldSignature: null,
      repeatedGoldSignature: null,
      checkoutSemanticMatched: null,
    };
    result.classification = 'safety-violation';
    result.reasonCode = 'checkout_mutated';
  }
  return result;
}

function repositoryInvalidTask(sourceTask: TaskSuccessTask): TaskQualificationResult {
  const result = qualifiedTask(sourceTask);
  result.objectFormat = null;
  result.classification = 'input-invalid';
  result.reasonCode = 'repository_invalid';
  result.controls = [];
  result.repeatedGold = {
    checked: false,
    matched: null,
    signatureVersion: 'judge-semantic-v1',
    goldSignature: null,
    repeatedGoldSignature: null,
    checkoutSemanticMatched: null,
  };
  result.sourceBefore = null;
  result.sourceAfter = null;
  result.sourceUnchanged = null;
  return result;
}

function sourceFingerprintFailedTask(sourceTask: TaskSuccessTask): TaskQualificationResult {
  const result = repositoryInvalidTask(sourceTask);
  result.objectFormat = 'sha1';
  result.classification = 'indeterminate';
  result.reasonCode = 'source_fingerprint_failed';
  return result;
}

function report(
  input: TaskSuccessDataset,
  options: {
    completed?: number;
    stoppedEarly?: boolean;
    classification?: TaskSuccessQualificationReport['classification'];
    taskClassification?: TaskQualificationResult['classification'];
  } = {},
): TaskSuccessQualificationReport {
  const completed = options.completed ?? input.tasks.length;
  const classification = options.classification ?? 'accepted';
  const resultClassification = options.taskClassification ?? classification;
  const resultReason = resultClassification === 'accepted'
    ? 'all_controls_matched' as const
    : resultClassification === 'safety-violation'
      ? 'checkout_mutated' as const
      : resultClassification === 'rejected'
        ? 'control_outcome_mismatch' as const
        : resultClassification === 'input-invalid'
          ? 'patch_apply_failed' as const
          : 'clone_failed' as const;
  return {
    schemaVersion: QUALIFICATION_REPORT_SCHEMA_VERSION,
    contractVersion: QUALIFICATION_CONTRACT_VERSION,
    classification,
    reasonCode: resultReason,
    exitCode: QUALIFICATION_EXIT_CODES[classification],
    declaredTasks: input.tasks.length,
    completedTasks: completed,
    stoppedEarly: options.stoppedEarly ?? false,
    runtime: {
      nodeVersion: '22.17.0',
      requiredNodeTestRuntime: NODE_TEST_RUNTIME_VERSION,
      gitVersion: 'git version fixture',
      platform: process.platform,
      architecture: process.arch,
      nodeTestPolicyVersion: NODE_TEST_POLICY_VERSION,
      fileAssertionPolicyVersion: FILE_ASSERTION_POLICY_VERSION,
      checkoutSnapshotPolicyVersion: CHECKOUT_SNAPSHOT_POLICY_VERSION,
      disposableClonePolicyVersion: DISPOSABLE_CLONE_POLICY_VERSION,
      sourceFingerprintPolicyVersion: SOURCE_FINGERPRINT_POLICY_VERSION,
      processIsolationPolicyVersion: PROCESS_ISOLATION_POLICY_VERSION,
      trustedRepositoryOnly: true,
      hostileCodeSandbox: false,
    },
    tasks: input.tasks.slice(0, completed).map((entry) => (
      qualifiedTask(entry, resultClassification)
    )),
    durationMs: 0,
  };
}

function sourceInputs(input: TaskSuccessDataset, qualification: TaskSuccessQualificationReport) {
  return {
    dataset: { path: '/tmp/source-dataset.json', rawBytes: JSON.stringify(input) },
    qualificationReport: { path: '/tmp/source-report.json', rawBytes: JSON.stringify(qualification) },
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('retained task-success qualification model', () => {
  it('cross-checks ids/order/counts and emits an exact accepted TaskSuccessDataset plus full ledger', () => {
    const input = dataset(['accepted-one', 'accepted-two']);
    const qualification = report(input);

    const build = buildRetainedQualification(input, qualification, sourceInputs(input, qualification));

    expect(build.qualifiedDataset).toEqual({ schemaVersion: 1, tasks: input.tasks });
    expect(Object.keys(build.qualifiedDataset).sort()).toEqual(['schemaVersion', 'tasks']);
    expect(parseTaskSuccessDataset(build.qualifiedDataset)).toEqual(build.qualifiedDataset);
    expect(build.qualifiedDataset.tasks.map((entry) => entry.id)).toEqual(['accepted-one', 'accepted-two']);
    expect(build.ledger.entries).toEqual([
      expect.objectContaining({
        taskId: 'accepted-one',
        originalIndex: 0,
        qualificationTaskIndex: 0,
        classification: 'accepted',
        retained: true,
        unrunReason: null,
      }),
      expect.objectContaining({
        taskId: 'accepted-two',
        originalIndex: 1,
        qualificationTaskIndex: 1,
        classification: 'accepted',
        retained: true,
        unrunReason: null,
      }),
    ]);
    expect(build.ledger.retainedTaskCount).toBe(2);
    expect(build.manifestWithoutArtifacts.empiricalClaimMade).toBe(false);
    expect(build.manifestWithoutArtifacts).not.toHaveProperty('verdict');
    expect(build.manifestWithoutArtifacts).not.toHaveProperty('metrics');
  });

  it('accepts realistic rejected, input-invalid, and indeterminate runner states and retains only accepted tasks', () => {
    const input = dataset(['accepted', 'rejected', 'input-invalid', 'indeterminate']);
    const qualification = report(input, { classification: 'indeterminate' });
    qualification.tasks = [
      qualifiedTask(input.tasks[0], 'accepted'),
      qualifiedTask(input.tasks[1], 'rejected'),
      qualifiedTask(input.tasks[2], 'input-invalid'),
      qualifiedTask(input.tasks[3], 'indeterminate'),
    ];
    qualification.reasonCode = 'clone_failed';

    const build = buildRetainedQualification(input, qualification, sourceInputs(input, qualification));

    expect(qualification.tasks.map((entry) => entry.controls.length)).toEqual([5, 5, 5, 5]);
    expect(build.qualifiedDataset.tasks.map((entry) => entry.id)).toEqual(['accepted']);
    expect(build.ledger.entries.map((entry) => ({
      taskId: entry.taskId,
      classification: entry.classification,
      reasonCode: entry.reasonCode,
      retained: entry.retained,
    }))).toEqual([
      { taskId: 'accepted', classification: 'accepted', reasonCode: 'all_controls_matched', retained: true },
      { taskId: 'rejected', classification: 'rejected', reasonCode: 'control_outcome_mismatch', retained: false },
      { taskId: 'input-invalid', classification: 'input-invalid', reasonCode: 'patch_apply_failed', retained: false },
      { taskId: 'indeterminate', classification: 'indeterminate', reasonCode: 'clone_failed', retained: false },
    ]);
  });

  it('accepts the runner early-exit states with no controls and records both in the ledger', () => {
    const input = dataset(['repository-invalid', 'fingerprint-failed']);
    const qualification = report(input, { classification: 'indeterminate' });
    qualification.tasks = [
      repositoryInvalidTask(input.tasks[0]),
      sourceFingerprintFailedTask(input.tasks[1]),
    ];
    qualification.reasonCode = 'source_fingerprint_failed';

    const build = buildRetainedQualification(input, qualification, sourceInputs(input, qualification));

    expect(qualification.tasks.map((entry) => entry.controls)).toEqual([[], []]);
    expect(build.qualifiedDataset.tasks).toEqual([]);
    expect(build.ledger.entries.map((entry) => [entry.classification, entry.reasonCode])).toEqual([
      ['input-invalid', 'repository_invalid'],
      ['indeterminate', 'source_fingerprint_failed'],
    ]);
    expect(build.manifestWithoutArtifacts.retention.status).toBe('aborted-no-accepted-tasks');
  });

  it('forces an empty retained dataset on any safety violation while preserving the ledger', () => {
    const input = dataset(['mutating-task', 'unrun-task']);
    const qualification = report(input, {
      completed: 1,
      stoppedEarly: true,
      classification: 'safety-violation',
      taskClassification: 'safety-violation',
    });

    const build = buildRetainedQualification(input, qualification, sourceInputs(input, qualification));

    expect(qualification.tasks[0].controls).toHaveLength(1);
    expect(build.qualifiedDataset).toEqual({ schemaVersion: 1, tasks: [] });
    expect(build.ledger).toMatchObject({ retainedTaskCount: 0, safetyViolationForcedEmpty: true });
    expect(build.ledger.entries).toHaveLength(2);
    expect(build.ledger.entries[0]).toMatchObject({
      taskId: 'mutating-task',
      classification: 'safety-violation',
      retained: false,
    });
    expect(build.ledger.entries[1]).toMatchObject({
      taskId: 'unrun-task',
      classification: null,
      unrunReason: 'qualification-stopped-early',
    });
  });

  it('rejects mismatched qualification task order before retaining anything', () => {
    const input = dataset(['first', 'second']);
    const qualification = report(input);
    qualification.tasks = [qualification.tasks[1], qualification.tasks[0]];

    expect(() => buildRetainedQualification(
      input,
      qualification,
      sourceInputs(input, qualification),
    )).toThrow(
      'qualification report.tasks[0] is not bound to the source task',
    );
  });

  it('rejects a truncated accepted prefix because only safety violations may stop the runner early', () => {
    const input = dataset(['accepted-prefix', 'unrun-tail']);
    const truncated = report(input, {
      completed: 1,
      stoppedEarly: true,
      classification: 'accepted',
      taskClassification: 'accepted',
    });

    expect(() => buildRetainedQualification(
      input,
      truncated,
      sourceInputs(input, truncated),
    )).toThrow(/only a safety violation may stop qualification early/);
  });

  it('binds the public builder to the exact source JSON bytes it attests', () => {
    const input = dataset(['source-binding']);
    const qualification = report(input);
    const sources = sourceInputs(input, qualification);
    sources.dataset.rawBytes = JSON.stringify(dataset(['different-source']));

    expect(() => buildRetainedQualification(input, qualification, sources)).toThrow(
      /source dataset bytes do not match the supplied dataset/,
    );

    const reportSources = sourceInputs(input, qualification);
    reportSources.qualificationReport.rawBytes = JSON.stringify(report(input, {
      classification: 'rejected',
      taskClassification: 'rejected',
    }));
    expect(() => buildRetainedQualification(input, qualification, reportSources)).toThrow(
      /source qualification report bytes do not match the supplied qualification report/,
    );
  });

  it('rejects forged accepted tasks, controls, classifications, patches, and base revisions', () => {
    const input = dataset(['forgery-target']);
    const valid = report(input);
    const attempt = (mutate: (forged: TaskSuccessQualificationReport) => void) => {
      const forged = structuredClone(valid);
      mutate(forged);
      return () => buildRetainedQualification(input, forged, sourceInputs(input, forged));
    };

    expect(attempt((forged) => { forged.tasks[0].controls = []; })).toThrow(
      /repeatedGold signatures|must contain an attempted control/,
    );
    expect(attempt((forged) => {
      forged.tasks[0].baseRevision = 'f'.repeat(40);
    })).toThrow(/not bound to the source task/);
    expect(attempt((forged) => {
      forged.tasks[0].controls[1].patchSha256 = input.tasks[0].wrongPatch.sha256;
    })).toThrow(/not bound to the source task control contract/);
    expect(attempt((forged) => {
      forged.tasks[0].controls[0].expected = 'pass';
    })).toThrow(/not bound to the source task control contract/);
    expect(attempt((forged) => {
      forged.tasks[0].classification = 'rejected';
      forged.tasks[0].reasonCode = 'control_outcome_mismatch';
    })).toThrow(/classification\/reason do not derive from controls/);
  });

  it('rejects impossible non-accepted control, source, and partial-sequence states', () => {
    const input = dataset(['state-target']);
    const attempt = (
      classification: 'rejected' | 'input-invalid' | 'indeterminate',
      mutate: (forged: TaskSuccessQualificationReport) => void,
    ) => {
      const forged = report(input, { classification });
      mutate(forged);
      return () => buildRetainedQualification(input, forged, sourceInputs(input, forged));
    };

    expect(attempt('rejected', (forged) => {
      forged.tasks[0].reasonCode = 'repeated_gold_mismatch';
      forged.reasonCode = 'repeated_gold_mismatch';
    })).toThrow(/classification\/reason do not derive from controls/);
    expect(attempt('input-invalid', (forged) => {
      forged.tasks[0].controls[1].reasonCode = 'worktree_change_mismatch';
      forged.tasks[0].reasonCode = 'worktree_change_mismatch';
      forged.reasonCode = 'worktree_change_mismatch';
    })).toThrow(/worktree mismatch evidence is inconsistent/);
    expect(attempt('indeterminate', (forged) => {
      forged.tasks[0].controls.splice(4);
      forged.tasks[0].repeatedGold.repeatedGoldSignature = null;
      forged.tasks[0].repeatedGold.checked = false;
      forged.tasks[0].repeatedGold.matched = null;
      forged.tasks[0].repeatedGold.checkoutSemanticMatched = null;
    })).toThrow(/impossible partial control sequence/);
    expect(attempt('indeterminate', (forged) => {
      forged.tasks[0].sourceAfter = null;
      forged.tasks[0].sourceUnchanged = null;
    })).toThrow(/failed final fingerprint/);
  });

  it('builds a deterministic artifact manifest over exact written bytes', () => {
    const input = dataset(['one']);
    const qualification = report(input);
    const sources = sourceInputs(input, qualification);
    const build = buildRetainedQualification(input, qualification, sources);
    const qualifiedBytes = stableJsonBytes(build.qualifiedDataset);
    const ledgerBytes = stableJsonBytes(build.ledger);
    const manifest = withRetainedQualificationArtifacts(build.manifestWithoutArtifacts, [
      artifactEntry('qualified-dataset', '/tmp/qualified.json', qualifiedBytes),
      artifactEntry('ledger', '/tmp/ledger.json', ledgerBytes),
    ]);

    expect(manifest.artifacts).toEqual([
      {
        kind: 'qualified-dataset',
        path: '/tmp/qualified.json',
        bytes: Buffer.byteLength(qualifiedBytes, 'utf8'),
        sha256: sha256Bytes(qualifiedBytes),
      },
      {
        kind: 'ledger',
        path: '/tmp/ledger.json',
        bytes: Buffer.byteLength(ledgerBytes, 'utf8'),
        sha256: sha256Bytes(ledgerBytes),
      },
    ]);
    expect(stableJsonBytes(manifest)).toBe(stableJsonBytes(manifest));
    expect(manifest.source.dataset).toMatchObject({
      path: sources.dataset.path,
      bytes: Buffer.byteLength(sources.dataset.rawBytes),
      sha256: sha256Bytes(sources.dataset.rawBytes),
    });
    expect(manifest.source.qualificationReport).toMatchObject({
      path: sources.qualificationReport.path,
      bytes: Buffer.byteLength(sources.qualificationReport.rawBytes),
      sha256: sha256Bytes(sources.qualificationReport.rawBytes),
    });
    expect(stableJsonBytes({ z: 1, a: { y: 2, b: 3 } })).toBe(
      '{\n  "a": {\n    "b": 3,\n    "y": 2\n  },\n  "z": 1\n}\n',
    );
  });
});

describe('retained task-success qualification CLI', () => {
  it('parses required paths and refuses duplicate or missing arguments', () => {
    expect(parseRetainedQualificationArgs([
      '--dataset',
      'dataset.json',
      '--qualification-report',
      'report.json',
      '--qualified-dataset-out',
      'qualified.json',
      '--ledger-out',
      'ledger.json',
      '--manifest-out',
      'manifest.json',
      '--force',
    ], '/tmp/work')).toMatchObject({
      datasetPath: '/tmp/work/dataset.json',
      qualificationReportPath: '/tmp/work/report.json',
      qualifiedDatasetOutPath: '/tmp/work/qualified.json',
      ledgerOutPath: '/tmp/work/ledger.json',
      manifestOutPath: '/tmp/work/manifest.json',
      force: true,
    });
    expect(() => parseRetainedQualificationArgs([])).toThrow('--dataset is required');
    expect(() => parseRetainedQualificationArgs(['--dataset'])).toThrow('--dataset requires a value');
    expect(() => parseRetainedQualificationArgs([
      '--dataset',
      'a',
      '--qualification-report',
      'b',
      '--qualified-dataset-out',
      'same',
      '--ledger-out',
      'same',
      '--manifest-out',
      'c',
    ])).toThrow('output paths must be distinct');
  });

  it('is import-safe and writes exactly one JSON result when executed', async () => {
    const imported = spawnSync(process.execPath, [
      '--import',
      'tsx',
      '--eval',
      `import(${JSON.stringify(pathToFileURL(cliPath).href)})`,
    ], { cwd: projectRoot, encoding: 'utf8' });
    expect(imported.status).toBe(0);
    expect(imported.stdout).toBe('');
    expect(imported.stderr).toBe('');

    const input = dataset(['cli-one']);
    const root = mkdtempSync(join(tmpdir(), 'spacefolding-retained-qualification-cli-'));
    roots.push(root);
    const datasetPath = join(root, 'dataset.json');
    const reportPath = join(root, 'report.json');
    const qualifiedPath = join(root, 'qualified.json');
    const ledgerPath = join(root, 'ledger.json');
    const manifestPath = join(root, 'manifest.json');
    const qualification = report(input);
    const datasetRaw = JSON.stringify(input);
    const reportRaw = JSON.stringify(qualification);
    writeFileSync(datasetPath, datasetRaw);
    writeFileSync(reportPath, reportRaw);

    const writes: string[] = [];
    const originalWrite = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      writes.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
      return true;
    }) as typeof process.stdout.write;
    let exitCode: number;
    try {
      exitCode = await retainedQualificationMain([
        '--dataset',
        datasetPath,
        '--qualification-report',
        reportPath,
        '--qualified-dataset-out',
        qualifiedPath,
        '--ledger-out',
        ledgerPath,
        '--manifest-out',
        manifestPath,
      ]);
    } finally {
      process.stdout.write = originalWrite;
    }

    expect(exitCode!).toBe(0);
    const lines = writes.join('').trim().split('\n');
    expect(lines).toHaveLength(1);
    const payload = JSON.parse(lines[0]);
    expect(payload).toMatchObject({ ok: true, reasonCode: 'written', exitCode: 0 });
    expect(payload.artifacts.manifest.sha256).toBe(sha256Bytes(readFileSync(manifestPath, 'utf8')));
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const qualifiedBytes = readFileSync(qualifiedPath, 'utf8');
    const ledgerBytes = readFileSync(ledgerPath, 'utf8');
    expect(parseTaskSuccessDataset(JSON.parse(qualifiedBytes))).toEqual(JSON.parse(qualifiedBytes));
    expect(manifest.source.dataset).toMatchObject({
      path: datasetPath,
      bytes: Buffer.byteLength(datasetRaw),
      sha256: sha256Bytes(datasetRaw),
    });
    expect(manifest.source.qualificationReport).toMatchObject({
      path: reportPath,
      bytes: Buffer.byteLength(reportRaw),
      sha256: sha256Bytes(reportRaw),
    });
    expect(manifest.artifacts).toEqual([
      expect.objectContaining({
        kind: 'qualified-dataset',
        path: qualifiedPath,
        bytes: Buffer.byteLength(qualifiedBytes, 'utf8'),
        sha256: sha256Bytes(qualifiedBytes),
      }),
      expect.objectContaining({
        kind: 'ledger',
        path: ledgerPath,
        bytes: Buffer.byteLength(ledgerBytes, 'utf8'),
        sha256: sha256Bytes(ledgerBytes),
      }),
    ]);
  });

  it('refuses overwrite without --force and returns stable input errors', async () => {
    const input = dataset(['cli-existing']);
    const root = mkdtempSync(join(tmpdir(), 'spacefolding-retained-qualification-cli-'));
    roots.push(root);
    const datasetPath = join(root, 'dataset.json');
    const reportPath = join(root, 'report.json');
    const qualifiedPath = join(root, 'qualified.json');
    const ledgerPath = join(root, 'ledger.json');
    const manifestPath = join(root, 'manifest.json');
    writeFileSync(datasetPath, JSON.stringify(input));
    writeFileSync(reportPath, JSON.stringify(report(input)));
    writeFileSync(qualifiedPath, 'existing\n');

    const refused = await runRetainedQualificationCli([
      '--dataset',
      datasetPath,
      '--qualification-report',
      reportPath,
      '--qualified-dataset-out',
      qualifiedPath,
      '--ledger-out',
      ledgerPath,
      '--manifest-out',
      manifestPath,
    ]);

    expect(refused).toMatchObject({
      exitCode: RETAINED_QUALIFICATION_CLI_EXIT_CODES.outputExists,
      payload: { ok: false, reasonCode: 'output_exists', artifacts: { qualifiedDataset: null } },
    });
    expect(readFileSync(qualifiedPath, 'utf8')).toBe('existing\n');
    expect(existsSync(ledgerPath)).toBe(false);
    expect(existsSync(manifestPath)).toBe(false);

    const invalid = await runRetainedQualificationCli([
      '--dataset',
      join(root, 'missing.json'),
      '--qualification-report',
      reportPath,
      '--qualified-dataset-out',
      qualifiedPath,
      '--ledger-out',
      ledgerPath,
      '--manifest-out',
      manifestPath,
      '--force',
    ]);
    expect(invalid).toMatchObject({
      exitCode: RETAINED_QUALIFICATION_CLI_EXIT_CODES.inputInvalid,
      payload: { ok: false, reasonCode: 'dataset_load_invalid' },
    });
  });

  it('retains a safety ledger and abort manifest without publishing an empty task dataset', async () => {
    const input = dataset(['unsafe-one', 'unrun-two']);
    const qualification = report(input, {
      completed: 1,
      stoppedEarly: true,
      classification: 'safety-violation',
      taskClassification: 'safety-violation',
    });
    const root = mkdtempSync(join(tmpdir(), 'spacefolding-retained-safety-'));
    roots.push(root);
    const datasetPath = join(root, 'dataset.json');
    const reportPath = join(root, 'report.json');
    const qualifiedPath = join(root, 'qualified.json');
    const ledgerPath = join(root, 'ledger.json');
    const manifestPath = join(root, 'manifest.json');
    writeFileSync(datasetPath, JSON.stringify(input));
    writeFileSync(reportPath, JSON.stringify(qualification));

    const result = await runRetainedQualificationCli([
      '--dataset', datasetPath,
      '--qualification-report', reportPath,
      '--qualified-dataset-out', qualifiedPath,
      '--ledger-out', ledgerPath,
      '--manifest-out', manifestPath,
    ]);

    expect(result).toMatchObject({
      exitCode: 2,
      payload: {
        ok: false,
        reasonCode: 'no_tasks_retained',
        artifacts: { qualifiedDataset: null },
      },
    });
    expect(existsSync(qualifiedPath)).toBe(false);
    expect(JSON.parse(readFileSync(ledgerPath, 'utf8'))).toMatchObject({
      retainedTaskCount: 0,
      safetyViolationForcedEmpty: true,
      entries: [{ taskId: 'unsafe-one' }, { taskId: 'unrun-two' }],
    });
    expect(JSON.parse(readFileSync(manifestPath, 'utf8'))).toMatchObject({
      empiricalClaimMade: false,
      retention: {
        status: 'aborted-safety-violation',
        retainedTaskCount: 0,
        qualifiedDatasetPublished: false,
      },
      artifacts: [{ kind: 'ledger', path: ledgerPath }],
    });
  });

  it('removes a stale qualified dataset before force-publishing an abort manifest', async () => {
    const input = dataset(['unsafe-force', 'unrun-force']);
    const qualification = report(input, {
      completed: 1,
      stoppedEarly: true,
      classification: 'safety-violation',
      taskClassification: 'safety-violation',
    });
    const root = mkdtempSync(join(tmpdir(), 'spacefolding-retained-force-abort-'));
    roots.push(root);
    const datasetPath = join(root, 'dataset.json');
    const reportPath = join(root, 'report.json');
    const qualifiedPath = join(root, 'qualified.json');
    const ledgerPath = join(root, 'ledger.json');
    const manifestPath = join(root, 'manifest.json');
    writeFileSync(datasetPath, JSON.stringify(input));
    writeFileSync(reportPath, JSON.stringify(qualification));
    writeFileSync(qualifiedPath, stableJsonBytes({ schemaVersion: 1, tasks: [input.tasks[1]] }));

    const result = await runRetainedQualificationCli([
      '--dataset', datasetPath,
      '--qualification-report', reportPath,
      '--qualified-dataset-out', qualifiedPath,
      '--ledger-out', ledgerPath,
      '--manifest-out', manifestPath,
      '--force',
    ]);

    expect(result).toMatchObject({
      exitCode: RETAINED_QUALIFICATION_CLI_EXIT_CODES.inputInvalid,
      payload: { reasonCode: 'no_tasks_retained', artifacts: { qualifiedDataset: null } },
    });
    expect(existsSync(qualifiedPath)).toBe(false);
    expect(JSON.parse(readFileSync(manifestPath, 'utf8'))).toMatchObject({
      retention: { qualifiedDatasetPublished: false, safetyViolationForcedEmpty: true },
    });
  });

  it('rejects non-UTF-8 source bytes instead of hashing replacement-decoded text', async () => {
    const input = dataset(['invalid-utf8']);
    const qualification = report(input);
    const root = mkdtempSync(join(tmpdir(), 'spacefolding-retained-invalid-utf8-'));
    roots.push(root);
    const datasetPath = join(root, 'dataset.json');
    const reportPath = join(root, 'report.json');
    const raw = Buffer.from(JSON.stringify(input), 'utf8');
    const textOffset = raw.indexOf(Buffer.from('Correct', 'utf8'));
    expect(textOffset).toBeGreaterThanOrEqual(0);
    raw[textOffset] = 0xff;
    writeFileSync(datasetPath, raw);
    writeFileSync(reportPath, JSON.stringify(qualification));

    const result = await runRetainedQualificationCli([
      '--dataset', datasetPath,
      '--qualification-report', reportPath,
      '--qualified-dataset-out', join(root, 'qualified.json'),
      '--ledger-out', join(root, 'ledger.json'),
      '--manifest-out', join(root, 'manifest.json'),
    ]);

    expect(result).toMatchObject({
      exitCode: RETAINED_QUALIFICATION_CLI_EXIT_CODES.inputInvalid,
      payload: { reasonCode: 'dataset_load_invalid' },
    });
    expect(result.payload.message).toMatch(/valid UTF-8/);
  });

  it('does not strip an unrecorded UTF-8 BOM from exact source bytes', async () => {
    const input = dataset(['utf8-bom']);
    const qualification = report(input);
    const root = mkdtempSync(join(tmpdir(), 'spacefolding-retained-utf8-bom-'));
    roots.push(root);
    const datasetPath = join(root, 'dataset.json');
    const reportPath = join(root, 'report.json');
    writeFileSync(datasetPath, Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(JSON.stringify(input), 'utf8'),
    ]));
    writeFileSync(reportPath, JSON.stringify(qualification));

    const result = await runRetainedQualificationCli([
      '--dataset', datasetPath,
      '--qualification-report', reportPath,
      '--qualified-dataset-out', join(root, 'qualified.json'),
      '--ledger-out', join(root, 'ledger.json'),
      '--manifest-out', join(root, 'manifest.json'),
    ]);

    expect(result).toMatchObject({
      exitCode: RETAINED_QUALIFICATION_CLI_EXIT_CODES.inputInvalid,
      payload: { reasonCode: 'dataset_load_invalid' },
    });
    expect(result.payload.message).toMatch(/Malformed task-success dataset JSON/);
  });

  it('rejects lexical, canonical, inode, and symlink output aliases even with force', async () => {
    const input = dataset(['alias-one']);
    const qualification = report(input);
    const root = mkdtempSync(join(tmpdir(), 'spacefolding-retained-alias-'));
    roots.push(root);
    const datasetPath = join(root, 'dataset.json');
    const reportPath = join(root, 'report.json');
    const ledgerPath = join(root, 'ledger.json');
    const manifestPath = join(root, 'manifest.json');
    writeFileSync(datasetPath, JSON.stringify(input));
    writeFileSync(reportPath, JSON.stringify(qualification));

    const baseArgs = [
      '--dataset', datasetPath,
      '--qualification-report', reportPath,
      '--ledger-out', ledgerPath,
      '--manifest-out', manifestPath,
      '--force',
    ];
    const lexical = await runRetainedQualificationCli([
      ...baseArgs,
      '--qualified-dataset-out', datasetPath,
    ]);
    expect(lexical).toMatchObject({ exitCode: 2, payload: { reasonCode: 'cli_usage_invalid' } });

    const parentAlias = join(root, 'parent-alias');
    symlinkSync(root, parentAlias, 'dir');
    const canonical = await runRetainedQualificationCli([
      ...baseArgs,
      '--qualified-dataset-out', join(parentAlias, 'dataset.json'),
    ]);
    expect(canonical.payload.message).toMatch(/canonically aliases/);

    const hardlinkPath = join(root, 'dataset-hardlink.json');
    linkSync(datasetPath, hardlinkPath);
    const inodeAlias = await runRetainedQualificationCli([
      ...baseArgs,
      '--qualified-dataset-out', hardlinkPath,
    ]);
    expect(inodeAlias.payload.message).toMatch(/aliases .* by inode/);

    const symlinkPath = join(root, 'qualified-symlink.json');
    symlinkSync('future-qualified.json', symlinkPath);
    const symlink = await runRetainedQualificationCli([
      ...baseArgs,
      '--qualified-dataset-out', symlinkPath,
    ]);
    expect(symlink).toMatchObject({ exitCode: 2, payload: { reasonCode: 'cli_usage_invalid' } });
    expect(symlink.payload.message).toMatch(/regular non-symlink/);
  });

  it('rejects an oversized qualification report before reading JSON bytes', async () => {
    const input = dataset(['oversized-report']);
    const root = mkdtempSync(join(tmpdir(), 'spacefolding-retained-oversized-'));
    roots.push(root);
    const datasetPath = join(root, 'dataset.json');
    const reportPath = join(root, 'report.json');
    writeFileSync(datasetPath, JSON.stringify(input));
    writeFileSync(reportPath, '');
    truncateSync(reportPath, 256 * 1024 * 1024 + 1);
    const result = await runRetainedQualificationCli([
      '--dataset', datasetPath,
      '--qualification-report', reportPath,
      '--qualified-dataset-out', join(root, 'qualified.json'),
      '--ledger-out', join(root, 'ledger.json'),
      '--manifest-out', join(root, 'manifest.json'),
    ]);
    expect(result).toMatchObject({
      exitCode: 2,
      payload: { reasonCode: 'qualification_report_load_invalid' },
    });
    expect(result.payload.message).toMatch(/exceeds 268435456 bytes/);
  });

  it('rolls back non-force artifact publication when the manifest commit fails', () => {
    const root = mkdtempSync(join(tmpdir(), 'spacefolding-retained-rollback-'));
    roots.push(root);
    const artifacts = [
      { path: join(root, 'qualified.json'), bytes: '{"qualified":true}\n' },
      { path: join(root, 'ledger.json'), bytes: '{"ledger":true}\n' },
      { path: join(root, 'manifest.json'), bytes: '{"manifest":true}\n' },
    ];
    let commits = 0;
    const failManifest: CommitPreparedArtifact = (temporaryPath, destinationPath) => {
      if (commits++ === 2) throw new Error('injected manifest commit failure');
      linkSync(temporaryPath, destinationPath);
      unlinkSync(temporaryPath);
    };

    expect(() => writeJsonArtifactsAtomically(artifacts, false, failManifest)).toThrow(
      /injected manifest commit failure/,
    );
    expect(artifacts.every((artifact) => !existsSync(artifact.path))).toBe(true);
    expect(readdirSync(root)).toEqual([]);
  });
});
