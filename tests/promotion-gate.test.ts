import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PROMOTION_GATE_CLI_EXIT_CODES,
  PROMOTION_GATE_LIMITS,
  PROMOTION_GATE_PROTOCOL_VERSION,
  buildPromotionArtifactIdentities,
  canonicalPromotionJson,
  evaluatePromotionGate,
  isPromotionGateMainModule,
  promotionReportsEqual,
  runPromotionGateCli,
  sha256PromotionCanonical,
  validatePromotionGateInput,
  validatePromotionGateReport,
  validatePromotionGateReportForInput,
  type PromotionGateInputV1,
  type PromotionGateReportV1,
  type PromotionTaskOutcomeV1,
} from '../benchmarks/promotion-gate/index.ts';

type FixtureMode = 'hold' | 'task-success' | 'context-cost' | 'locality-regression';

function taskIds(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
}

function outcome(taskId: string, arm: 'baseline' | 'candidate', mode: FixtureMode): PromotionTaskOutcomeV1 {
  const taskSuccess = mode === 'task-success'
    ? arm === 'candidate' ? 1 : 0
    : 1;
  const contextTokens = mode === 'context-cost' && arm === 'candidate' ? 700 : 1_000;
  const patchLocality = mode === 'locality-regression' && arm === 'candidate' ? 0.4 : 0.8;
  return { taskId, taskSuccess, contextTokens, patchLocality };
}

function refreshArtifacts(input: PromotionGateInputV1): void {
  input.retainedArtifacts = buildPromotionArtifactIdentities(input);
}

function fixtureInput(mode: FixtureMode = 'hold'): PromotionGateInputV1 {
  const calibrationTaskIds = taskIds('calibration', 10);
  const holdoutTaskIds = taskIds('holdout', 30);
  const preregistration: PromotionGateInputV1['preregistration'] = {
    schemaVersion: 1,
    id: 'promotion-fixture-v1',
    frozenAtUtc: '2026-07-01T00:00:00.000Z',
    frozenBeforeOutcomes: true,
    calibrationTaskIds,
    holdoutTaskIds,
    minimumHoldoutTasks: 20,
    minimumDetectableEffects: {
      taskSuccessAbsolute: 0.1,
      contextCostRelative: 0.1,
    },
    bootstrap: {
      samples: 1_000,
      confidence: 0.95,
      seed: 'promotion-fixture-seed',
    },
    gate: {
      maxContextCostIncreaseRelative: 0.1,
      minimumContextCostReductionRelative: 0.1,
      taskSuccessNoninferiorityMargin: 0.05,
      patchLocalityNoninferiorityMargin: 0.05,
    },
  };
  const baseline: PromotionGateInputV1['baseline'] = {
    arm: 'baseline',
    collectedAtUtc: '2026-07-02T00:00:00.000Z',
    outcomes: holdoutTaskIds.map((taskId) => outcome(taskId, 'baseline', mode)),
  };
  const candidate: PromotionGateInputV1['candidate'] = {
    arm: 'candidate',
    collectedAtUtc: '2026-07-02T00:00:00.000Z',
    outcomes: holdoutTaskIds.map((taskId) => outcome(taskId, 'candidate', mode)),
  };
  const input: PromotionGateInputV1 = {
    schemaVersion: 1,
    protocolVersion: PROMOTION_GATE_PROTOCOL_VERSION,
    preregistration,
    retainedArtifacts: {
      preregistrationSha256: '0'.repeat(64),
      calibrationTaskSetSha256: '0'.repeat(64),
      holdoutTaskSetSha256: '0'.repeat(64),
      baselineOutcomesSha256: '0'.repeat(64),
      candidateOutcomesSha256: '0'.repeat(64),
    },
    controls: {
      qualificationPassed: true,
      leakageCheckPassed: true,
      positiveControlPassed: true,
      determinismPassed: true,
    },
    baseline,
    candidate,
  };
  refreshArtifacts(input);
  return input;
}

function resignReport(report: PromotionGateReportV1): void {
  const inputSha256 = report.canonicalDigest.inputSha256;
  const withoutReportDigest = { ...report, canonicalDigest: { inputSha256 } };
  report.canonicalDigest.reportSha256 = sha256PromotionCanonical(withoutReportDigest);
}

describe('evidence-gated promotion evaluator', () => {
  it('returns hold for valid paired evidence that clears neither preregistered branch', () => {
    const input = fixtureInput();
    const report = evaluatePromotionGate(input);

    expect(validatePromotionGateInput(input)).toMatchObject({ valid: true, errors: [] });
    expect(validatePromotionGateReport(report)).toEqual({ valid: true, errors: [] });
    expect(report).toMatchObject({
      empiricalClaimMade: false,
      decision: 'hold',
      pairedTaskCount: 30,
      controlsPassed: true,
      branches: {
        taskSuccessSuperiority: { evaluated: true, passed: false },
        contextCostNoninferiority: { evaluated: true, passed: false },
      },
    });
  });

  it('makes branch A eligible only for CI-backed task-success superiority at bounded cost', () => {
    const report = evaluatePromotionGate(fixtureInput('task-success'));

    expect(report.decision).toBe('eligible');
    expect(report.branches.taskSuccessSuperiority).toMatchObject({
      passed: true,
      requirements: {
        taskSuccessSuperiority: true,
        boundedContextCost: true,
        patchLocalityNoninferiority: true,
      },
    });
    expect(report.branches.contextCostNoninferiority.passed).toBe(false);
    expect(report.metrics?.taskSuccessDifference.low).toBe(1);
  });

  it('makes branch B eligible only for context savings under task-success noninferiority', () => {
    const report = evaluatePromotionGate(fixtureInput('context-cost'));

    expect(report.decision).toBe('eligible');
    expect(report.branches.contextCostNoninferiority).toMatchObject({
      passed: true,
      requirements: {
        contextCostImprovement: true,
        taskSuccessNoninferiority: true,
        patchLocalityNoninferiority: true,
      },
    });
    expect(report.branches.taskSuccessSuperiority.passed).toBe(false);
    expect(report.metrics?.contextCostRelativeSavings.low).toBeCloseTo(0.3);
  });

  it('holds both branches when patch locality regresses beyond the frozen margin', () => {
    const input = fixtureInput('task-success');
    for (const entry of input.candidate.outcomes) entry.patchLocality = 0.4;
    refreshArtifacts(input);

    const report = evaluatePromotionGate(input);

    expect(report.decision).toBe('hold');
    expect(report.branches.taskSuccessSuperiority.requirements.patchLocalityNoninferiority).toBe(false);
    expect(report.branches.contextCostNoninferiority.requirements.patchLocalityNoninferiority).toBe(false);
  });

  it('fails closed on mismatched or duplicate paired holdout identities', () => {
    const mismatch = fixtureInput();
    mismatch.candidate.outcomes.at(-1)!.taskId = 'replacement-task';
    refreshArtifacts(mismatch);
    const mismatchReport = evaluatePromotionGate(mismatch);
    expect(mismatchReport.decision).toBe('invalid');
    expect(mismatchReport.validationErrors).toEqual(expect.arrayContaining([
      'baseline and candidate must contain identical paired holdout task sets',
      'paired outcomes must exactly match the frozen holdout task set',
    ]));

    const duplicate = fixtureInput();
    duplicate.candidate.outcomes.at(-1)!.taskId = duplicate.candidate.outcomes[0].taskId;
    refreshArtifacts(duplicate);
    const duplicateReport = evaluatePromotionGate(duplicate);
    expect(duplicateReport.decision).toBe('invalid');
    expect(duplicateReport.validationErrors).toContain('candidate.outcomes must not contain duplicate task ids');
  });

  it('fails closed on calibration leakage, underpower, and outcomes predating the freeze', () => {
    const leakage = fixtureInput();
    leakage.preregistration.calibrationTaskIds[0] = leakage.preregistration.holdoutTaskIds[0];
    refreshArtifacts(leakage);
    expect(evaluatePromotionGate(leakage)).toMatchObject({
      decision: 'invalid',
      validationErrors: expect.arrayContaining([
        'preregistration calibration and holdout task ids must be disjoint',
      ]),
    });

    const underpowered = fixtureInput();
    underpowered.preregistration.minimumHoldoutTasks = 31;
    refreshArtifacts(underpowered);
    expect(evaluatePromotionGate(underpowered)).toMatchObject({
      decision: 'invalid',
      validationErrors: expect.arrayContaining([
        'holdout task count is below the frozen minimum sample size',
      ]),
    });

    const postHoc = fixtureInput();
    postHoc.baseline.collectedAtUtc = postHoc.preregistration.frozenAtUtc;
    refreshArtifacts(postHoc);
    expect(evaluatePromotionGate(postHoc)).toMatchObject({
      decision: 'invalid',
      validationErrors: expect.arrayContaining([
        'outcomes must be collected strictly after the frozen preregistration',
      ]),
    });

    const missingMde = fixtureInput() as unknown as Record<string, unknown>;
    const preregistration = missingMde.preregistration as Record<string, unknown>;
    delete preregistration.minimumDetectableEffects;
    expect(evaluatePromotionGate(missingMde)).toMatchObject({
      decision: 'invalid',
      validationErrors: expect.arrayContaining([
        'preregistration.minimumDetectableEffects must be an object',
      ]),
    });

    const deadLocalityMde = fixtureInput() as unknown as Record<string, unknown>;
    const deadMdePreregistration = deadLocalityMde.preregistration as Record<string, unknown>;
    const minimumDetectableEffects = deadMdePreregistration.minimumDetectableEffects as Record<string, unknown>;
    minimumDetectableEffects.patchLocalityAbsolute = 0.05;
    expect(evaluatePromotionGate(deadLocalityMde)).toMatchObject({
      decision: 'invalid',
      validationErrors: expect.arrayContaining([
        'preregistration.minimumDetectableEffects: unknown field patchLocalityAbsolute',
      ]),
    });
  });

  it.each([
    'qualificationPassed',
    'leakageCheckPassed',
    'positiveControlPassed',
    'determinismPassed',
  ] as const)('requires the %s control to pass', (control) => {
    const input = fixtureInput();
    input.controls[control] = false;

    expect(evaluatePromotionGate(input)).toMatchObject({
      decision: 'invalid',
      controlsPassed: false,
      empiricalClaimMade: false,
      validationErrors: expect.arrayContaining([
        `controls.${control} must pass before promotion is evaluable`,
      ]),
    });
  });

  it('binds retained artifacts and rejects malformed or denominator-breaking metrics', () => {
    const identityMismatch = fixtureInput();
    identityMismatch.retainedArtifacts.candidateOutcomesSha256 = 'f'.repeat(64);
    expect(evaluatePromotionGate(identityMismatch)).toMatchObject({
      decision: 'invalid',
      validationErrors: expect.arrayContaining([
        'retainedArtifacts.candidateOutcomesSha256 does not match retained content',
      ]),
    });

    const badDenominator = fixtureInput();
    badDenominator.baseline.outcomes[0].contextTokens = 0;
    refreshArtifacts(badDenominator);
    expect(evaluatePromotionGate(badDenominator)).toMatchObject({
      decision: 'invalid',
      validationErrors: expect.arrayContaining([
        expect.stringContaining('baseline.outcomes[0].contextTokens'),
      ]),
    });
  });

  it('is byte-deterministic on replay and report validation rejects a resigned denominator mismatch', () => {
    const input = fixtureInput('context-cost');
    const first = evaluatePromotionGate(input);
    const second = evaluatePromotionGate(structuredClone(input));

    expect(promotionReportsEqual(first, second)).toBe(true);
    expect(canonicalPromotionJson(first, PROMOTION_GATE_LIMITS.maxReportBytes)).toBe(
      canonicalPromotionJson(second, PROMOTION_GATE_LIMITS.maxReportBytes),
    );

    const reorderedInput = structuredClone(input);
    reorderedInput.candidate.outcomes.reverse();
    refreshArtifacts(reorderedInput);
    const reordered = evaluatePromotionGate(reorderedInput);
    expect(reordered.decision).toBe(first.decision);
    expect(reordered.metrics).toEqual(first.metrics);
    expect(reordered.branches).toEqual(first.branches);

    const tampered = structuredClone(first);
    tampered.metrics!.taskSuccessDifference.n -= 1;
    resignReport(tampered);
    expect(validatePromotionGateReport(tampered)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining(['report metric denominator mismatch']),
    });
  });

  it('rejects resigned branch flags that disagree with the reported metrics and thresholds', () => {
    const forged = structuredClone(evaluatePromotionGate(fixtureInput()));
    forged.branches.taskSuccessSuperiority.requirements.taskSuccessSuperiority = true;
    forged.branches.taskSuccessSuperiority.passed = true;
    forged.decision = 'eligible';
    resignReport(forged);

    expect(validatePromotionGateReport(forged)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        'report.branches.taskSuccessSuperiority.requirements.taskSuccessSuperiority does not match metrics and threshold',
      ]),
    });
  });

  it('rejects resigned out-of-domain metrics and one-task evaluated reports', () => {
    const report = evaluatePromotionGate(fixtureInput());
    for (const [metricName, invalidValue] of [
      ['taskSuccessDifference', 2],
      ['contextCostRelativeSavings', 1],
      ['patchLocalityDifference', -2],
    ] as const) {
      const outOfDomain = structuredClone(report);
      Object.assign(outOfDomain.metrics![metricName], { mean: invalidValue, low: invalidValue, high: invalidValue });
      resignReport(outOfDomain);
      expect(validatePromotionGateReport(outOfDomain)).toMatchObject({
        valid: false,
        errors: expect.arrayContaining(['report.metrics are invalid']),
      });
    }

    const oneTask = structuredClone(report);
    oneTask.pairedTaskIds = [oneTask.pairedTaskIds[0]];
    oneTask.pairedTaskCount = 1;
    for (const metric of Object.values(oneTask.metrics!)) metric.n = 1;
    resignReport(oneTask);
    expect(validatePromotionGateReport(oneTask)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining(['report.metrics are invalid']),
    });
  });

  it('binds resigned reports to the exact input and frozen minimum sample size', () => {
    const input = fixtureInput();
    const report = evaluatePromotionGate(input);
    expect(validatePromotionGateReportForInput(report, input)).toEqual({ valid: true, errors: [] });

    const forged = structuredClone(report);
    Object.assign(forged.metrics!.taskSuccessDifference, { mean: 0.2, low: 0.2, high: 0.2 });
    forged.branches.taskSuccessSuperiority.requirements.taskSuccessSuperiority = true;
    forged.branches.taskSuccessSuperiority.passed = true;
    forged.decision = 'eligible';
    resignReport(forged);
    expect(validatePromotionGateReport(forged)).toEqual({ valid: true, errors: [] });
    expect(validatePromotionGateReportForInput(forged, input)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining(['report does not match the canonical evaluation for the supplied input']),
    });

    const tooSmall = structuredClone(report);
    tooSmall.pairedTaskIds = tooSmall.pairedTaskIds.slice(0, 2);
    tooSmall.pairedTaskCount = 2;
    for (const metric of Object.values(tooSmall.metrics!)) metric.n = 2;
    resignReport(tooSmall);
    expect(validatePromotionGateReportForInput(tooSmall, input)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining(['report paired task count is below the frozen minimum sample size']),
    });
  });

  it('returns invalid for malformed fields and rejects oversized canonical input', () => {
    const malformed = { ...fixtureInput(), unexpected: true };
    expect(evaluatePromotionGate(malformed)).toMatchObject({
      decision: 'invalid',
      validationErrors: expect.arrayContaining(['input: unknown field unexpected']),
    });

    const oversized = { payload: 'x'.repeat(PROMOTION_GATE_LIMITS.maxInputBytes + 1) };
    expect(() => evaluatePromotionGate(oversized)).toThrow(/byte limit|canonical bytes/);
  });
});

describe('promotion-gate CLI', () => {
  it('is import-safe, writes a report, and refuses claims-directory output', () => {
    const projectRoot = resolve('.');
    const directory = mkdtempSync(join(tmpdir(), 'spacefolding-promotion-gate-'));
    const inputPath = join(directory, 'input.json');
    const outputPath = join(directory, 'report.json');
    const forbiddenName = `${basename(directory)}.json`;
    const forbiddenPath = resolve(projectRoot, 'benchmarks', 'claims', forbiddenName);
    try {
      writeFileSync(inputPath, JSON.stringify(fixtureInput('task-success')));
      expect(isPromotionGateMainModule('/tmp/not-promotion-cli.ts')).toBe(false);

      const result = runPromotionGateCli(['--input', inputPath, '--out', outputPath], projectRoot);
      expect(result).toMatchObject({
        exitCode: PROMOTION_GATE_CLI_EXIT_CODES.eligible,
        reason: 'eligible',
        report: { decision: 'eligible', empiricalClaimMade: false },
      });
      expect(validatePromotionGateReport(JSON.parse(readFileSync(outputPath, 'utf8')))).toEqual({
        valid: true,
        errors: [],
      });
      expect(runPromotionGateCli(['--input', inputPath, '--out', outputPath], projectRoot)).toMatchObject({
        exitCode: PROMOTION_GATE_CLI_EXIT_CODES.outputInvalid,
        reason: 'output_invalid',
      });
      expect(runPromotionGateCli(['--input', inputPath, '--out', outputPath, '--force'], projectRoot)).toMatchObject({
        exitCode: PROMOTION_GATE_CLI_EXIT_CODES.eligible,
        reason: 'eligible',
      });

      const forbidden = runPromotionGateCli(['--input', inputPath, '--out', forbiddenPath], projectRoot);
      expect(forbidden).toMatchObject({
        exitCode: PROMOTION_GATE_CLI_EXIT_CODES.outputInvalid,
        reason: 'output_invalid',
      });
      expect(existsSync(forbiddenPath)).toBe(false);
    } finally {
      rmSync(forbiddenPath, { force: true });
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects symlinked claims escapes, overwrite aliases, and oversized files', () => {
    const projectRoot = resolve('.');
    const directory = mkdtempSync(join(tmpdir(), 'spacefolding-promotion-safety-'));
    const inputPath = join(directory, 'input.json');
    const claimsAlias = join(directory, 'claims-alias');
    const escapedName = `${basename(directory)}.json`;
    const escapedOutput = join(claimsAlias, escapedName);
    const physicalEscapedOutput = resolve(projectRoot, 'benchmarks', 'claims', escapedName);
    const oversizedPath = join(directory, 'oversized.json');
    try {
      writeFileSync(inputPath, JSON.stringify(fixtureInput()));
      const alias = runPromotionGateCli(['--input', inputPath, '--out', inputPath, '--force'], projectRoot);
      expect(alias).toMatchObject({ exitCode: PROMOTION_GATE_CLI_EXIT_CODES.outputInvalid });

      symlinkSync(resolve(projectRoot, 'benchmarks', 'claims'), claimsAlias, 'dir');
      const escaped = runPromotionGateCli(['--input', inputPath, '--out', escapedOutput], projectRoot);
      expect(escaped).toMatchObject({ exitCode: PROMOTION_GATE_CLI_EXIT_CODES.outputInvalid });
      expect(existsSync(physicalEscapedOutput)).toBe(false);

      writeFileSync(oversizedPath, 'x'.repeat(PROMOTION_GATE_LIMITS.maxInputBytes + 1));
      const oversized = runPromotionGateCli(['--input', oversizedPath], projectRoot);
      expect(oversized).toMatchObject({
        exitCode: PROMOTION_GATE_CLI_EXIT_CODES.invalid,
        reason: 'input_invalid',
      });
    } finally {
      rmSync(physicalEscapedOutput, { force: true });
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
