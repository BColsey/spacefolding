import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_ANCHOR_TIMESTAMP_MS,
  sha256Text,
} from '../benchmarks/validity-aware/anchor-schema.ts';
import {
  LONGITUDINAL_VALIDITY_ARMS,
  LONGITUDINAL_VALIDITY_CLI_EXIT_CODES,
  LONGITUDINAL_VALIDITY_INPUT_SCHEMA_VERSION,
  LONGITUDINAL_VALIDITY_PROTOCOL_VERSION,
  buildLongitudinalValidityReport,
  isLongitudinalValidityMainModule,
  parseLongitudinalValidityInput,
  runLongitudinalValidityCli,
  sha256Canonical,
  validateLongitudinalValidityInput,
  validateLongitudinalValidityReportForInput,
  validateLongitudinalValidityReportSelfConsistency,
  type LongitudinalValidityArm,
  type LongitudinalValidityInputV1,
} from '../benchmarks/validity-aware/longitudinal-evaluator.ts';
import type {
  EvidenceAnchorSidecarV1,
  EvidenceAnchorV1,
  RecallEnvironmentV1,
  ValidityRerankCandidate,
} from '../benchmarks/validity-aware/types.ts';

const CURRENT_REVISION = 'a'.repeat(40);
const OLD_REVISION = 'b'.repeat(40);
const AS_OF = Date.parse('2026-07-11T00:00:00.000Z');
const CURRENT_SOURCE_HASH = sha256Text('current source file');
const OLD_SOURCE_HASH = sha256Text('old source file');
const CURRENT_SPAN_HASH = sha256Text('currentValue current span');
const OLD_SPAN_HASH = sha256Text('currentValue old span');

function candidate(id: string, text: string, score: number): ValidityRerankCandidate {
  return {
    chunk: { id, corpusId: 'validity-longitudinal-fixture', path: 'src/value.ts', text },
    result: {
      chunkId: id,
      score,
      sources: ['structural', 'fts'],
      sourceScores: {
        structural: score * 0.6,
        fts: score * 0.4,
        vector: 0,
        graph: 0,
        dependency: 0,
        final: score,
      },
      reasons: [`base reason for ${id}`],
    },
  };
}

function environment(overrides: Partial<RecallEnvironmentV1> = {}): RecallEnvironmentV1 {
  return {
    schemaVersion: 1,
    corpusId: 'validity-longitudinal-fixture',
    revision: CURRENT_REVISION,
    branch: 'main',
    asOfMs: AS_OF,
    currentPath: 'src/value.ts',
    sourceFileSha256ByPath: { 'src/value.ts': CURRENT_SOURCE_HASH },
    symbolsByPath: { 'src/value.ts': { currentValue: CURRENT_SPAN_HASH } },
    ...overrides,
  };
}

function anchorFor(
  entry: ValidityRerankCandidate,
  overrides: Partial<EvidenceAnchorV1> = {},
): EvidenceAnchorV1 {
  return {
    schemaVersion: 1,
    anchorId: `anchor-${entry.chunk.id}`,
    chunkId: entry.chunk.id,
    corpusId: 'validity-longitudinal-fixture',
    revision: CURRENT_REVISION,
    branch: 'main',
    path: entry.chunk.path!,
    chunkTextSha256: sha256Text(entry.chunk.text),
    observedAtMs: Date.parse('2026-07-05T00:00:00.000Z'),
    invalidatesOn: [],
    ...overrides,
  };
}

function fixtureInput(): LongitudinalValidityInputV1 {
  const stale = candidate('stale', 'export function currentValue() { return 1; }', 0.9);
  const current = candidate('current', 'export function currentValue() { return 2; }', 0.8);
  const neutral = candidate('neutral', 'export const unrelated = true;', 0.7);
  const anchors: EvidenceAnchorSidecarV1 = {
    schemaVersion: 1,
    anchorsByChunkId: {
      stale: anchorFor(stale, {
        revision: OLD_REVISION,
        sourceFileSha256: OLD_SOURCE_HASH,
        span: {
          symbol: 'currentValue',
          startLine: 1,
          endLine: 1,
          spanTextSha256: OLD_SPAN_HASH,
        },
        invalidatesOn: ['source-file-changed', 'span-changed'],
      }),
      current: anchorFor(current, {
        sourceFileSha256: CURRENT_SOURCE_HASH,
        span: {
          symbol: 'currentValue',
          startLine: 1,
          endLine: 1,
          spanTextSha256: CURRENT_SPAN_HASH,
        },
      }),
    },
  };
  return {
    schemaVersion: LONGITUDINAL_VALIDITY_INPUT_SCHEMA_VERSION,
    protocolVersion: LONGITUDINAL_VALIDITY_PROTOCOL_VERSION,
    dataset: {
      id: 'validity-longitudinal-fixture',
      description: 'Unit fixture for benchmark-only longitudinal validity evaluation.',
    },
    config: {
      candidateWindow: 3,
      weight: 0.1,
      repeatedExecutions: 3,
    },
    cases: [{
      id: 'stale-current-control',
      query: 'current file currentValue',
      environment: environment(),
      candidates: [stale, current, neutral],
      anchors,
      labelsByChunkId: {
        stale: ['stale', 'irrelevant'],
        current: ['current', 'relevant'],
        neutral: ['irrelevant'],
      },
      positiveControl: {
        role: 'stale-current-direction',
        expectedBaseCurrentBeforeStale: false,
        expectedValidityAwareCurrentBeforeStale: true,
      },
    }],
  };
}

function ranked(report: ReturnType<typeof buildLongitudinalValidityReport>, arm: LongitudinalValidityArm): string[] {
  return report.cases[0].arms.find((entry) => entry.arm === arm)!.rankedChunkIds;
}

function resignReport(report: ReturnType<typeof buildLongitudinalValidityReport>): void {
  const inputSha256 = report.canonicalDigest.inputSha256;
  const withoutReportDigest = {
    ...report,
    canonicalDigest: { inputSha256 },
  };
  report.canonicalDigest.reportSha256 = sha256Canonical(withoutReportDigest);
}

describe('longitudinal validity evaluator', () => {
  it('runs every required benchmark arm with locked pool controls and no claim verdict', () => {
    const report = buildLongitudinalValidityReport(fixtureInput());
    const reportAgain = buildLongitudinalValidityReport(fixtureInput());

    expect(report).toEqual(reportAgain);
    expect(report.empiricalClaimMade).toBe(false);
    expect(report.valid).toBe(true);
    expect(validateLongitudinalValidityReportSelfConsistency(report)).toEqual({ valid: true, errors: [] });
    expect(validateLongitudinalValidityReportForInput(report, fixtureInput())).toEqual({
      valid: true,
      errors: [],
    });
    expect(report.arms.map((entry) => entry.arm)).toEqual([...LONGITUDINAL_VALIDITY_ARMS]);
    expect(report.controls.every((control) => control.passed)).toBe(true);
    expect(report.controls.find((control) => control.name === 'stale-current-positive-control')).toMatchObject({
      passed: true,
      details: { eligibleCases: 1, passedCases: 1 },
    });

    expect(ranked(report, 'base')).toEqual(['stale', 'current', 'neutral']);
    expect(ranked(report, 'validity-aware')).toEqual(['current', 'neutral', 'stale']);
    expect(ranked(report, 'absent-anchors')).toEqual(ranked(report, 'base'));
    expect(ranked(report, 'future-anchor-replay')).toEqual(ranked(report, 'absent-anchors'));
    expect(ranked(report, 'shuffled-observations')).toEqual(ranked(report, 'validity-aware'));
    expect(ranked(report, 'repeated-execution')).toEqual(ranked(report, 'validity-aware'));
    expect(report.cases[0].effectiveCandidateWindow).toBe(3);
    expect(report.cases[0].recallContext.cues).toEqual(expect.arrayContaining(['current', 'path', 'symbol']));
    expect(report.cases[0].labelsByChunkId.current).toEqual(['current', 'relevant']);
    expect(report.arms.find((entry) => entry.arm === 'validity-aware')?.metrics).toMatchObject({
      currentAt1Rate: 1,
      staleAt1Rate: 0,
      currentBeforeStaleRate: 1,
    });
  });

  it('keeps labels out of recall context and reranking even when labels identify the current item', () => {
    const input = fixtureInput();
    input.cases[0] = {
      ...input.cases[0],
      query: 'explain the implementation',
    };

    const report = buildLongitudinalValidityReport(input);

    expect(report.valid).toBe(false);
    expect(report.cases[0].recallContext.cues).toEqual([]);
    expect(report.cases[0].controls.find((control) => control.name === 'labels-metrics-only')).toMatchObject({
      passed: true,
      details: {
        labelSource: 'labelsByChunkId',
        recallContextDerivedFrom: ['query', 'environment'],
        rerankCandidateKeys: ['chunk', 'result'],
      },
    });
    expect(ranked(report, 'validity-aware')).toEqual(ranked(report, 'base'));
    expect(report.controls.find((control) => control.name === 'stale-current-positive-control')?.passed).toBe(false);
  });

  it('fails closed for malformed, duplicate, and oversized inputs', () => {
    expect(parseLongitudinalValidityInput(fixtureInput()).cases[0].id).toBe('stale-current-control');

    const unknownTopLevel = { ...fixtureInput(), unexpected: true };
    expect(validateLongitudinalValidityInput(unknownTopLevel).errors).toContain('input: unknown field unexpected');
    expect(() => buildLongitudinalValidityReport(unknownTopLevel)).toThrow('input: unknown field unexpected');

    const duplicateCandidate = fixtureInput();
    duplicateCandidate.cases[0].candidates = [
      duplicateCandidate.cases[0].candidates[0],
      duplicateCandidate.cases[0].candidates[0],
    ];
    expect(() => buildLongitudinalValidityReport(duplicateCandidate)).toThrow(
      'input.cases[0].candidates[1].chunk.id duplicates candidate stale',
    );

    const duplicateAnchorId = fixtureInput();
    duplicateAnchorId.cases[0].anchors.anchorsByChunkId.current.anchorId =
      duplicateAnchorId.cases[0].anchors.anchorsByChunkId.stale.anchorId;
    expect(() => buildLongitudinalValidityReport(duplicateAnchorId)).toThrow('anchorId anchor-stale is duplicated');

    const malformedAnchor = fixtureInput() as unknown as Record<string, unknown>;
    const caseRecord = (malformedAnchor.cases as Array<Record<string, unknown>>)[0];
    const anchors = caseRecord.anchors as EvidenceAnchorSidecarV1;
    (anchors.anchorsByChunkId.current as unknown as Record<string, unknown>).unexpected = true;
    expect(() => buildLongitudinalValidityReport(malformedAnchor)).toThrow(
      'anchorsByChunkId.current: unknown field unexpected',
    );

    const oversizedQuery = fixtureInput();
    oversizedQuery.cases[0].query = 'x'.repeat(8 * 1024 + 1);
    expect(() => buildLongitudinalValidityReport(oversizedQuery)).toThrow(
      'input.cases[0].query exceeds 8192 bytes',
    );

    const duplicateLabels = fixtureInput();
    duplicateLabels.cases[0].labelsByChunkId.current = ['current', 'current'];
    expect(() => buildLongitudinalValidityReport(duplicateLabels)).toThrow(
      'input.cases[0].labelsByChunkId.current must not contain duplicate labels',
    );
  });

  it('rejects cross-corpus and maximum-time inputs before any arm executes', () => {
    const crossCorpus = fixtureInput();
    crossCorpus.cases[0].environment.corpusId = 'other-corpus';
    expect(validateLongitudinalValidityInput(crossCorpus)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        'input.cases[0].environment.corpusId must match the locked candidate pool corpus',
      ]),
    });
    expect(() => buildLongitudinalValidityReport(crossCorpus)).toThrow(
      'environment.corpusId must match the locked candidate pool corpus',
    );

    const maximumTime = fixtureInput();
    maximumTime.cases[0].environment.asOfMs = MAX_ANCHOR_TIMESTAMP_MS;
    expect(validateLongitudinalValidityInput(maximumTime)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        'input.cases[0].environment.asOfMs must leave room for the future-evidence control',
      ]),
    });
  });

  it('uses explicit positive-control roles without penalizing ordinary current/stale cases', () => {
    const input = fixtureInput();
    const ordinary = structuredClone(input.cases[0]);
    ordinary.id = 'ordinary-already-correct';
    ordinary.candidates = [ordinary.candidates[1], ordinary.candidates[0], ordinary.candidates[2]];
    ordinary.positiveControl = null;
    input.cases.push(ordinary);

    const report = buildLongitudinalValidityReport(input);
    const ordinaryReport = report.cases.find((entry) => entry.caseId === ordinary.id)!;

    expect(report.valid).toBe(true);
    expect(ordinaryReport.controls.find((control) => control.name === 'stale-current-positive-control')).toMatchObject({
      passed: true,
      details: { eligible: false, role: null },
    });
    expect(report.controls.find((control) => control.name === 'stale-current-positive-control')).toMatchObject({
      passed: true,
      details: { eligibleCases: 1, passedCases: 1, totalCases: 2 },
    });
  });

  it('keeps labels metric-only under a full label permutation', () => {
    const originalInput = fixtureInput();
    const permutedInput = fixtureInput();
    originalInput.cases[0].positiveControl = null;
    permutedInput.cases[0].positiveControl = null;
    permutedInput.cases[0].labelsByChunkId = {
      stale: ['current', 'relevant'],
      current: ['stale', 'irrelevant'],
      neutral: ['irrelevant'],
    };

    const original = buildLongitudinalValidityReport(originalInput);
    const permuted = buildLongitudinalValidityReport(permutedInput);

    for (const arm of LONGITUDINAL_VALIDITY_ARMS) {
      const left = original.cases[0].arms.find((entry) => entry.arm === arm)!;
      const right = permuted.cases[0].arms.find((entry) => entry.arm === arm)!;
      expect(right.rankedChunkIds).toEqual(left.rankedChunkIds);
      expect(right.diagnostics).toEqual(left.diagnostics);
      expect(right.outputDigestSha256).toBe(left.outputDigestSha256);
    }
  });

  it('keeps temporal currency separate from relevance metrics', () => {
    const input = fixtureInput();
    input.cases[0].positiveControl = null;
    input.cases[0].candidates = [
      input.cases[0].candidates[1],
      input.cases[0].candidates[0],
      input.cases[0].candidates[2],
    ];
    input.cases[0].labelsByChunkId = {
      current: ['current', 'irrelevant'],
      stale: ['stale', 'relevant'],
      neutral: ['irrelevant'],
    };

    const base = buildLongitudinalValidityReport(input).cases[0].arms.find((arm) => arm.arm === 'base')!;

    expect(base.rankedChunkIds.slice(0, 2)).toEqual(['current', 'stale']);
    expect(base.metrics).toMatchObject({ relevantRank: 2, relevantAt1: 0, mrrRelevant: 0.5 });
  });

  it('locks the exact top-N membership and tail order and records every repeated execution', () => {
    const input = fixtureInput();
    const tail = candidate('tail', 'export const tail = true;', 0.6);
    input.config.candidateWindow = 2;
    input.config.repeatedExecutions = 4;
    input.cases[0].candidates.push(tail);
    input.cases[0].labelsByChunkId.tail = ['irrelevant'];

    const report = buildLongitudinalValidityReport(input);
    const caseReport = report.cases[0];
    const locked = caseReport.controls.find((control) => control.name === 'locked-pool-and-window')!;
    const repeated = caseReport.controls.find((control) => control.name === 'repeated-execution-deterministic')!;

    expect(locked).toMatchObject({
      passed: true,
      details: { effectiveCandidateWindow: 2, poolLocked: true, windowAndTailLocked: true },
    });
    for (const arm of caseReport.arms) {
      expect(arm.rankedChunkIds.slice(2)).toEqual(['neutral', 'tail']);
    }
    expect(repeated.passed).toBe(true);
    expect(repeated.details.executionDigests).toEqual([
      caseReport.arms.find((arm) => arm.arm === 'validity-aware')!.outputDigestSha256,
      caseReport.arms.find((arm) => arm.arm === 'validity-aware')!.outputDigestSha256,
      caseReport.arms.find((arm) => arm.arm === 'validity-aware')!.outputDigestSha256,
      caseReport.arms.find((arm) => arm.arm === 'validity-aware')!.outputDigestSha256,
    ]);
  });

  it('strictly validates report structure, semantics, and every repeated execution digest', () => {
    const malformed = structuredClone(buildLongitudinalValidityReport(fixtureInput()));
    (malformed.cases[0].arms[0] as unknown as Record<string, unknown>).metrics = {};
    resignReport(malformed);

    const malformedValidation = validateLongitudinalValidityReportSelfConsistency(malformed);
    expect(malformedValidation.valid).toBe(false);
    expect(malformedValidation.errors).toEqual(expect.arrayContaining([
      expect.stringContaining('metrics do not match'),
    ]));

    const missingControls = structuredClone(buildLongitudinalValidityReport(fixtureInput()));
    missingControls.controls = [];
    resignReport(missingControls);
    expect(validateLongitudinalValidityReportSelfConsistency(missingControls)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([expect.stringContaining('report.controls do not match')]),
    });

    const intermittent = structuredClone(buildLongitudinalValidityReport(fixtureInput()));
    const repeated = intermittent.cases[0].controls.find(
      (control) => control.name === 'repeated-execution-deterministic',
    )!;
    (repeated.details.executionDigests as string[])[1] = 'f'.repeat(64);
    resignReport(intermittent);
    expect(validateLongitudinalValidityReportSelfConsistency(intermittent)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.stringContaining('controls does not match recomputed case controls'),
      ]),
    });
  });

  it('requires exact source input for re-signed digests, metrics, controls, and rank semantics', () => {
    const input = fixtureInput();
    const report = buildLongitudinalValidityReport(input);

    const forgedInputDigest = structuredClone(report);
    forgedInputDigest.canonicalDigest.inputSha256 = 'f'.repeat(64);
    resignReport(forgedInputDigest);
    expect(validateLongitudinalValidityReportSelfConsistency(forgedInputDigest)).toEqual({
      valid: true,
      errors: [],
    });
    expect(validateLongitudinalValidityReportForInput(forgedInputDigest, input)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        'report input digest does not match the supplied longitudinal input',
        'report does not match the canonical longitudinal evaluation for the supplied input',
      ]),
    });

    const forgedMetrics = structuredClone(report);
    forgedMetrics.arms[0].metrics.currentAt1Rate = 1;
    resignReport(forgedMetrics);
    expect(validateLongitudinalValidityReportForInput(forgedMetrics, input)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        'report.arms do not match recomputed arm summaries',
        'report does not match the canonical longitudinal evaluation for the supplied input',
      ]),
    });

    const forgedControl = structuredClone(report);
    forgedControl.controls[0].passed = false;
    resignReport(forgedControl);
    expect(validateLongitudinalValidityReportForInput(forgedControl, input)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        'report.controls do not match recomputed control summaries',
        'report does not match the canonical longitudinal evaluation for the supplied input',
      ]),
    });

    // The standalone validator intentionally checks report self-consistency,
    // not whether the reranker actually produced each finite rank score. Keep
    // all duplicate-arm evidence internally consistent to exercise the exact
    // input-bound replay rather than a shallow report-shape failure.
    const forgedRankSemantics = structuredClone(report);
    const forgedArms = ['validity-aware', 'shuffled-observations', 'repeated-execution'] as const;
    let forgedOutputDigest = '';
    for (const armName of forgedArms) {
      const arm = forgedRankSemantics.cases[0].arms.find((entry) => entry.arm === armName)!;
      arm.diagnostics[0].rankScore += 0.001;
      arm.outputDigestSha256 = sha256Canonical({
        rankedChunkIds: arm.rankedChunkIds,
        diagnostics: arm.diagnostics,
      });
      forgedOutputDigest = arm.outputDigestSha256;
    }
    const shuffledControl = forgedRankSemantics.cases[0].controls.find(
      (control) => control.name === 'shuffled-observations-rebound-to-identity',
    )!;
    shuffledControl.details.validityAwareDigest = forgedOutputDigest;
    shuffledControl.details.shuffledDigest = forgedOutputDigest;
    const repeatedControl = forgedRankSemantics.cases[0].controls.find(
      (control) => control.name === 'repeated-execution-deterministic',
    )!;
    repeatedControl.details.validityAwareDigest = forgedOutputDigest;
    repeatedControl.details.repeatedDigest = forgedOutputDigest;
    repeatedControl.details.executionDigests = Array(input.config.repeatedExecutions).fill(forgedOutputDigest);
    resignReport(forgedRankSemantics);

    expect(validateLongitudinalValidityReportSelfConsistency(forgedRankSemantics)).toEqual({
      valid: true,
      errors: [],
    });
    expect(validateLongitudinalValidityReportForInput(forgedRankSemantics, input)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        'report does not match the canonical longitudinal evaluation for the supplied input',
      ]),
    });
  });

  it('canonicalizes __proto__ as data and binds valid path-state changes into the input digest', () => {
    const clean = JSON.parse('{"x":1}') as unknown;
    const withProto = JSON.parse('{"__proto__":{"attacker":true},"x":1}') as unknown;
    expect(sha256Canonical(withProto)).not.toBe(sha256Canonical(clean));

    const first = fixtureInput();
    const second = fixtureInput();
    first.cases[0].environment.sourceFileSha256ByPath = JSON.parse(
      `{"__proto__":"${'0'.repeat(64)}","src/value.ts":"${CURRENT_SOURCE_HASH}"}`,
    ) as Record<string, string>;
    second.cases[0].environment.sourceFileSha256ByPath = JSON.parse(
      `{"__proto__":"${'1'.repeat(64)}","src/value.ts":"${CURRENT_SOURCE_HASH}"}`,
    ) as Record<string, string>;
    const firstDigest = buildLongitudinalValidityReport(first).canonicalDigest.inputSha256;
    const secondDigest = buildLongitudinalValidityReport(second).canonicalDigest.inputSha256;
    expect(firstDigest).not.toBe(secondDigest);
  });

  it('enforces aggregate work and canonical nesting limits for programmatic callers', () => {
    const input = fixtureInput();
    const pool = Array.from({ length: 7_001 }, (_, index) => (
      candidate(`aggregate-${index}`, `value-${index}`, 1 - index / 10_000)
    ));
    const template = structuredClone(input.cases[0]);
    template.candidates = pool;
    template.anchors = { schemaVersion: 1, anchorsByChunkId: {} };
    template.labelsByChunkId = {};
    template.positiveControl = null;
    input.cases = [0, 1, 2].map((index) => {
      const entry = structuredClone(template);
      entry.id = `aggregate-case-${index}`;
      return entry;
    });

    expect(validateLongitudinalValidityInput(input)).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([expect.stringContaining('aggregate candidates')]),
    });

    const deeplyNested: Record<string, unknown> = {};
    let cursor = deeplyNested;
    for (let depth = 0; depth < 66; depth++) {
      const next: Record<string, unknown> = {};
      cursor.next = next;
      cursor = next;
    }
    expect(() => sha256Canonical(deeplyNested)).toThrow('canonical nesting limit');
  });
});

describe('longitudinal validity CLI', () => {
  it('is import-safe and writes reports outside benchmarks/claims only', () => {
    const projectRoot = resolve('.');
    const dir = mkdtempSync(join(tmpdir(), 'spacefolding-longitudinal-validity-'));
    const inputPath = join(dir, 'input.json');
    const outPath = join(dir, 'report.json');
    try {
      writeFileSync(inputPath, JSON.stringify(fixtureInput()));

      expect(isLongitudinalValidityMainModule('/tmp/not-the-longitudinal-cli.ts')).toBe(false);

      const result = runLongitudinalValidityCli(['--input', inputPath, '--out', outPath], projectRoot);
      expect(result.exitCode).toBe(0);
      expect(result.reasonCode).toBe('ok');
      expect(result.report?.valid).toBe(true);
      expect(existsSync(outPath)).toBe(true);
      const written = JSON.parse(readFileSync(outPath, 'utf8')) as ReturnType<typeof buildLongitudinalValidityReport>;
      expect(written.canonicalDigest).toEqual(result.report?.canonicalDigest);

      const forbiddenOut = resolve(projectRoot, 'benchmarks', 'claims', 'longitudinal-validity-report.json');
      const forbidden = runLongitudinalValidityCli(['--input', inputPath, '--out', forbiddenOut], projectRoot);
      expect(forbidden.exitCode).toBe(LONGITUDINAL_VALIDITY_CLI_EXIT_CODES.outputInvalid);
      expect(forbidden.reasonCode).toBe('output_invalid');
      expect(forbidden.message).toContain('must not be written under benchmarks/claims');
      expect(existsSync(forbiddenOut)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects input aliases, output symlinks, and real-path claims-directory escapes', () => {
    const projectRoot = resolve('.');
    const dir = mkdtempSync(join(tmpdir(), 'spacefolding-longitudinal-output-safety-'));
    const inputPath = join(dir, 'input.json');
    const hardLinkPath = join(dir, 'input-hard-link.json');
    const targetPath = join(dir, 'target.json');
    const symlinkPath = join(dir, 'output-symlink.json');
    const claimsAlias = join(dir, 'claims-alias');
    const claimsOutputName = `${basename(dir)}.json`;
    const claimsOutput = join(claimsAlias, claimsOutputName);
    const physicalClaimsOutput = resolve(projectRoot, 'benchmarks', 'claims', claimsOutputName);
    try {
      writeFileSync(inputPath, JSON.stringify(fixtureInput()));

      const samePath = runLongitudinalValidityCli(
        ['--input', inputPath, '--out', inputPath, '--force'],
        projectRoot,
      );
      expect(samePath).toMatchObject({ exitCode: LONGITUDINAL_VALIDITY_CLI_EXIT_CODES.outputInvalid });
      expect(JSON.parse(readFileSync(inputPath, 'utf8'))).toMatchObject({
        protocolVersion: LONGITUDINAL_VALIDITY_PROTOCOL_VERSION,
      });

      linkSync(inputPath, hardLinkPath);
      const hardLink = runLongitudinalValidityCli(
        ['--input', inputPath, '--out', hardLinkPath, '--force'],
        projectRoot,
      );
      expect(hardLink).toMatchObject({ exitCode: LONGITUDINAL_VALIDITY_CLI_EXIT_CODES.outputInvalid });
      expect(hardLink.message).toContain('must not alias the input dataset');

      writeFileSync(targetPath, 'sentinel');
      symlinkSync(targetPath, symlinkPath);
      const symlink = runLongitudinalValidityCli(
        ['--input', inputPath, '--out', symlinkPath, '--force'],
        projectRoot,
      );
      expect(symlink).toMatchObject({ exitCode: LONGITUDINAL_VALIDITY_CLI_EXIT_CODES.outputInvalid });
      expect(readFileSync(targetPath, 'utf8')).toBe('sentinel');

      symlinkSync(resolve(projectRoot, 'benchmarks', 'claims'), claimsAlias, 'dir');
      const escapedClaims = runLongitudinalValidityCli(
        ['--input', inputPath, '--out', claimsOutput],
        projectRoot,
      );
      expect(escapedClaims).toMatchObject({ exitCode: LONGITUDINAL_VALIDITY_CLI_EXIT_CODES.outputInvalid });
      expect(escapedClaims.message).toContain('must not be written under benchmarks/claims');
      expect(existsSync(physicalClaimsOutput)).toBe(false);
    } finally {
      rmSync(physicalClaimsOutput, { force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses accidental overwrite and atomically replaces a regular report only with force', () => {
    const projectRoot = resolve('.');
    const dir = mkdtempSync(join(tmpdir(), 'spacefolding-longitudinal-force-'));
    const inputPath = join(dir, 'input.json');
    const outPath = join(dir, 'report.json');
    try {
      writeFileSync(inputPath, JSON.stringify(fixtureInput()));
      writeFileSync(outPath, 'sentinel');

      const refused = runLongitudinalValidityCli(['--input', inputPath, '--out', outPath], projectRoot);
      expect(refused).toMatchObject({ exitCode: LONGITUDINAL_VALIDITY_CLI_EXIT_CODES.outputInvalid });
      expect(readFileSync(outPath, 'utf8')).toBe('sentinel');

      const replaced = runLongitudinalValidityCli(
        ['--input', inputPath, '--out', outPath, '--force'],
        projectRoot,
      );
      expect(replaced).toMatchObject({ exitCode: LONGITUDINAL_VALIDITY_CLI_EXIT_CODES.ok });
      expect(JSON.parse(readFileSync(outPath, 'utf8'))).toMatchObject({
        empiricalClaimMade: false,
        valid: true,
      });
      expect(readdirSync(dir).some((entry) => entry.endsWith('.tmp'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
