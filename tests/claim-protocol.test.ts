import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  loadClaimManifest,
  validateClaimManifest,
  type ClaimCriteria,
  type ClaimManifest,
} from '../benchmarks/claim-protocol.ts';

function validClaimCriteria(): ClaimCriteria {
  return {
    improvementMetrics: ['hitsAt1', 'tokensToFirstHit'],
    nonRegressionMetrics: ['recallAt10'],
    requireCiExcludesZero: true,
    minEffectSize: { hitsAt1: 0.02 },
    perRegimeAggregation: 'all',
  };
}

function validManifest(): ClaimManifest {
  return {
    schemaVersion: 1,
    id: 'claim-1',
    title: 'Rerankers improve code localization',
    status: 'candidate',
    claim: 'Cross-encoder rerankers improve code localization.',
    scope: 'Repository-level file localization, not edit success.',
    priorArt: [{
      title: 'Prior work placeholder',
      note: 'Replace with primary citations during candidate discovery.',
    }],
    metrics: ['hitsAt1', 'recallAt10'],
    positiveControl: {
      hypothesis: 'An oracle reranker should improve Hits@1.',
      command: 'npx tsx benchmarks/evaluate.ts --json > /tmp/control.json',
      passCriterion: 'Hits@1 improves without Recall@10 regression.',
    },
    realismGate: {
      regime: 'Commit-derived real repositories.',
      command: 'npx tsx benchmarks/evaluate.ts --json > /tmp/realism.json',
      passCriterion: 'The effect survives real-data validation.',
    },
    killCriterion: 'Debunk if the effect fails on real commit-derived tasks.',
    datasets: [
      {
        name: 'control',
        corpus: '/path/to/corpus',
        taskSource: '/tmp/control-tasks.json',
        realismRole: 'positive_control',
      },
      {
        name: 'realism',
        corpus: '/path/to/corpus',
        taskSource: '/tmp/realism-tasks.json',
        realismRole: 'real_data',
      },
    ],
    commands: [{
      name: 'run-realism',
      command: 'npx tsx benchmarks/evaluate.ts --json > /tmp/realism.json',
      expectedOutput: '/tmp/realism.json',
    }],
    artifacts: [
      {
        path: '/tmp/realism.json',
        purpose: 'Generated realism-gate result.',
        committed: false,
      },
      {
        path: 'README.md',
        purpose: 'Committed final verdict.',
        committed: true,
      },
    ],
    verdict: {
      outcome: 'pending',
      summary: 'Not run yet.',
    },
  };
}

describe('claim protocol', () => {
  it('accepts a complete manifest with positive-control and real-data datasets', () => {
    const result = validateClaimManifest(validManifest(), 'test-manifest');

    expect(result).toEqual({ valid: true, errors: [] });
  });

  it('loads the checked-in reranker reliability manifest', () => {
    const manifest = loadClaimManifest('benchmarks/claims/reranker-reliability.json');

    expect(manifest.id).toBe('2026-06-reranker-reliability');
    expect(manifest.status).toBe('candidate');
    expect(manifest.verdict.outcome).toBe('pending');
  });

  it('documents explicit reranker benchmark arms without env-var selection', () => {
    const manifest = loadClaimManifest('benchmarks/claims/reranker-reliability.json');
    const commands = [
      manifest.positiveControl.command,
      manifest.realismGate.command,
      ...manifest.commands.map((command) => command.command),
    ].join('\n');

    expect(commands).toContain('--strategy structural-plain');
    expect(commands).toContain('--strategy structural-rerank-deterministic');
    expect(commands).toContain('--strategy structural-rerank-cross-encoder');
    expect(commands).toContain('--strategy structural-rerank-oracle');
    expect(commands).not.toContain('RERANKER_PROVIDER');
  });

  it('passes manifest criteria into every checked-in reranker claim report command', () => {
    const manifest = loadClaimManifest('benchmarks/claims/reranker-reliability.json');
    const reportCommands = manifest.commands
      .filter((command) => command.name.includes('report'))
      .map((command) => command.command);

    expect(reportCommands.length).toBeGreaterThan(0);
    for (const command of reportCommands) {
      expect(command).toContain('benchmarks/reranker-claim-report.ts');
      expect(command).toContain('--manifest benchmarks/claims/reranker-reliability.json');
      expect(command).toContain('--require-confirm');
    }
    expect(reportCommands.join('\n')).not.toContain('/tmp/spacefolding-reranker-control-tasks.json');
  });

  it('keeps the oracle and candidate on the same query treatment and window', () => {
    const manifest = loadClaimManifest('benchmarks/claims/reranker-reliability.json');
    const commands = new Map(manifest.commands.map(row => [row.name, row.command]));
    expect(manifest.positiveControl.command).toBe([
      'baseline-structural-plain-control', 'oracle-reranker-control', 'paired-control-report',
    ].map(name => commands.get(name)).join(' && '));
    for (const command of [...commands.values(), manifest.realismGate.command]) {
      if (!command.includes('benchmarks/evaluate.ts')) continue;
      expect(command).toContain('--symbol-removed');
      expect(command).toContain('BENCH_RERANK_CANDIDATE_WINDOW=20 ');
      if (command.includes('structural-rerank-cross-encoder')) expect(command).toContain('BENCH_RERANKER_MODEL:?');
    }
  });

  it('rejects manifests without the mandatory realism-gate spine', () => {
    const manifest = validManifest() as unknown as Record<string, unknown>;
    manifest.positiveControl = {};
    manifest.realismGate = {};
    manifest.killCriterion = '';
    manifest.datasets = [{
      name: 'ablation-only',
      corpus: '/path/to/corpus',
      taskSource: '/tmp/tasks.json',
      realismRole: 'ablation',
    }];

    const result = validateClaimManifest(manifest, 'bad-manifest');

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('bad-manifest: positiveControl: hypothesis must be a non-empty string');
    expect(result.errors).toContain('bad-manifest: realismGate: regime must be a non-empty string');
    expect(result.errors).toContain('bad-manifest: killCriterion must be a non-empty string');
    expect(result.errors).toContain('bad-manifest: datasets must include a positive_control dataset');
    expect(result.errors).toContain('bad-manifest: datasets must include a real_data dataset');
  });

  it('requires uncommitted generated artifacts to live under /tmp', () => {
    const manifest = validManifest();
    manifest.artifacts = [{
      path: 'benchmarks/generated-result.json',
      purpose: 'Generated output accidentally pointed into the repo.',
      committed: false,
    }];

    const result = validateClaimManifest(manifest, 'bad-artifact');

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('bad-artifact: artifacts[0].path for generated artifacts must be under /tmp');
  });

  it('keeps completed claims with generated /tmp artifacts valid but diagnoses unretained evidence', () => {
    const manifest = validManifest();
    manifest.status = 'done';
    manifest.claimCriteria = validClaimCriteria();
    manifest.verdict = {
      outcome: 'debunk',
      summary: 'Completed fixture with generated artifacts.',
    };

    const result = validateClaimManifest(manifest, 'completed-with-tmp-artifacts');

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.diagnostics?.join(' ')).toContain('unretained generated /tmp artifact');
    expect(result.diagnostics?.join(' ')).toContain('/tmp/realism.json');
  });

  it('does not add unretained diagnostics to pending candidate claims', () => {
    const result = validateClaimManifest(validManifest(), 'pending-candidate');

    expect(result).toEqual({ valid: true, errors: [] });
  });

  it('rejects non-pending verdicts before the claim reaches done', () => {
    for (const status of ['candidate', 'pre_registered', 'running'] as const) {
      const manifest = validManifest();
      manifest.status = status;
      if (status !== 'candidate') manifest.claimCriteria = validClaimCriteria();
      manifest.verdict = { outcome: 'confirm', summary: 'Premature verdict.' };

      const result = validateClaimManifest(manifest, `premature-${status}`);

      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        `premature-${status}: verdict.outcome must be pending while status is ${status}`,
      );
    }
  });

  it('rejects a done claim whose verdict is still pending', () => {
    const manifest = validManifest();
    manifest.status = 'done';
    manifest.claimCriteria = validClaimCriteria();

    const result = validateClaimManifest(manifest, 'done-pending');

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      'done-pending: verdict.outcome must be non-pending when status is done',
    );
  });

  it('rejects generated artifact traversal that only has a /tmp prefix', () => {
    const manifest = validManifest();
    manifest.artifacts = [{
      path: '/tmp/../etc/claim.json',
      purpose: 'Generated output escaping through traversal.',
      committed: false,
    }];

    const result = validateClaimManifest(manifest, 'escaping-generated-artifact');

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      'escaping-generated-artifact: artifacts[0].path for generated artifacts must be under /tmp',
    );
  });

  it('requires committed artifacts to exist in the working tree', () => {
    const manifest = validManifest();
    manifest.artifacts = [{
      path: 'benchmarks/RERANKER-RELIABILITY-FINDINGS.md',
      purpose: 'Missing committed artifact.',
      committed: true,
    }];

    const result = validateClaimManifest(manifest, 'missing-committed-artifact');

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('missing-committed-artifact: artifacts[0].path for committed artifacts must exist');
  });

  it('rejects traversal in committed artifact paths', () => {
    const manifest = validManifest();
    manifest.artifacts = [{
      path: '../outside.json',
      purpose: 'Escaping committed artifact.',
      committed: true,
    }];

    const result = validateClaimManifest(manifest, 'unsafe-committed-artifact');

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      'unsafe-committed-artifact: artifacts[0].path for committed artifacts must be repository-relative and safe',
    );
  });

  it('resolves committed artifacts against the supplied repository root', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-protocol-'));
    writeFileSync(join(tempDir, 'evidence.json'), '{}');
    const manifest = validManifest();
    manifest.artifacts = [{
      path: 'evidence.json',
      purpose: 'Root-relative committed artifact.',
      committed: true,
    }];

    try {
      expect(validateClaimManifest(manifest, 'rooted-artifact', tempDir)).toEqual({
        valid: true,
        errors: [],
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects committed artifacts that escape through an intermediate symlink', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-protocol-'));
    const outsideDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-outside-'));
    writeFileSync(join(outsideDir, 'evidence.json'), '{}');
    symlinkSync(outsideDir, join(tempDir, 'linked'));
    const manifest = validManifest();
    manifest.artifacts = [{
      path: 'linked/evidence.json',
      purpose: 'Symlinked committed artifact.',
      committed: true,
    }];

    try {
      const result = validateClaimManifest(manifest, 'symlinked-artifact', tempDir);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        'symlinked-artifact: artifacts[0].path for committed artifacts must resolve inside the repository',
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('reports all validation errors when loading a file', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-protocol-'));
    const manifestPath = join(tempDir, 'bad.json');
    writeFileSync(manifestPath, JSON.stringify({ schemaVersion: 2, id: '' }));

    try {
      expect(() => loadClaimManifest(manifestPath)).toThrow(`${manifestPath}: schemaVersion must be 1`);
      expect(() => loadClaimManifest(manifestPath)).toThrow(`${manifestPath}: id must be a non-empty string`);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('leaves claimCriteria optional while a manifest is still a candidate', () => {
    const manifest = validManifest();
    manifest.status = 'candidate';
    expect(validManifest().claimCriteria).toBeUndefined();

    const result = validateClaimManifest(manifest, 'candidate-manifest');

    expect(result).toEqual({ valid: true, errors: [] });
  });

  it('requires a machine-checkable claimCriteria once a manifest passes candidate stage', () => {
    const manifest = validManifest();
    manifest.status = 'pre_registered';

    const result = validateClaimManifest(manifest, 'pre-reg');

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      'pre-reg: claimCriteria or a valid machine-verdict command is required once a claim is pre_registered, running, or done (prose-only kill criteria are not enforceable)'
    );
  });

  it('accepts a direct repository-local machine-verdict evaluator when generic criteria do not fit', () => {
    const manifest = validManifest();
    manifest.status = 'pre_registered';
    manifest.commands.push({
      name: 'machine-verdict',
      command: 'npx tsx benchmarks/compression-claim-report.ts --baseline /tmp/a.json --candidate /tmp/b.json --rate 0.5 --regime real --json',
      expectedOutput: 'CompressionCellReport JSON verdict',
    });

    expect(validateClaimManifest(manifest, 'machine-evaluated')).toEqual({
      valid: true,
      errors: [],
    });
  });

  it('does not let a done claim use a single-cell command as its claim-level machine verdict', () => {
    const manifest = validManifest();
    manifest.status = 'done';
    manifest.verdict = {
      outcome: 'debunk',
      summary: 'A completed claim must bind its full frozen grid.',
    };
    manifest.commands.push({
      name: 'machine-verdict',
      command: 'npx tsx benchmarks/compression-claim-report.ts --baseline /tmp/a.json --candidate /tmp/b.json --rate 0.5 --regime real --json',
      expectedOutput: 'CompressionCellReport JSON verdict',
    });

    const result = validateClaimManifest(manifest, 'done-single-cell');

    expect(result.valid).toBe(false);
    expect(result.errors.join('\n')).toMatch(/done.*machine-verdict.*aggregate-spec/i);
  });

  it('strictly validates a done compression aggregate and rejects shallow or resigned specs', () => {
    const baseSpec = JSON.parse(readFileSync(
      'benchmarks/compression-losslessness-aggregate.json',
      'utf-8',
    )) as {
      expectedOutcome: string;
      cells: Array<{ baselinePath: string; candidatePath: string }>;
    };

    const validateSpec = (spec: typeof baseSpec, verdict: 'confirm' | 'debunk') => {
      const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-aggregate-'));
      mkdirSync(join(tempDir, 'benchmarks'), { recursive: true });
      writeFileSync(join(tempDir, 'benchmarks', 'compression-claim-report.ts'), '// retained evaluator fixture\n');
      writeFileSync(join(tempDir, 'aggregate.json'), JSON.stringify(spec));
      const manifest = validManifest();
      manifest.id = '2026-07-compression-losslessness';
      manifest.status = 'done';
      manifest.verdict = { outcome: verdict, summary: 'Completed compression fixture.' };
      manifest.commands = [{
        name: 'machine-verdict',
        command: 'npx tsx benchmarks/compression-claim-report.ts --aggregate-spec aggregate.json --json',
        expectedOutput: 'CompressionAggregateReport JSON',
      }];
      const evidencePaths = [...new Set(spec.cells.flatMap((cell) => [
        cell.baselinePath,
        cell.candidatePath,
      ]))];
      manifest.artifacts = [{
        path: 'aggregate.json',
        purpose: 'Frozen aggregate spec.',
        committed: true,
      }, ...evidencePaths.map((path) => ({
        path,
        purpose: 'Raw aggregate evaluator input.',
        committed: false,
      }))];
      try {
        return validateClaimManifest(manifest, 'strict-compression-aggregate', tempDir);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    };

    expect(validateSpec(baseSpec, 'debunk').valid).toBe(true);

    const shallow = structuredClone(baseSpec);
    shallow.cells = shallow.cells.slice(0, 2);
    expect(validateSpec(shallow, 'debunk').errors.join('\n')).toMatch(/complete 15-cell frozen grid/);

    const resigned = structuredClone(baseSpec);
    resigned.expectedOutcome = 'confirm';
    expect(validateSpec(resigned, 'confirm').errors.join('\n')).toMatch(/preserve the frozen debunk result/);
  });

  it('does not let an arbitrary command bypass machine-checkable criteria', () => {
    const manifest = validManifest();
    manifest.status = 'pre_registered';
    manifest.commands.push({
      name: 'machine-verdict',
      command: 'npx tsx benchmarks/../scripts/fake-claim-report.ts --json',
      expectedOutput: 'Trust me',
    });

    const result = validateClaimManifest(manifest, 'fake-machine-evaluator');

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      'fake-machine-evaluator: machine-verdict must directly invoke npx tsx benchmarks/*-claim-report.ts',
    );
    expect(result.errors).toContain(
      'fake-machine-evaluator: claimCriteria or a valid machine-verdict command is required once a claim is pre_registered, running, or done (prose-only kill criteria are not enforceable)',
    );
  });

  it('accepts a pre_registered manifest with a complete claimCriteria block', () => {
    const manifest = validManifest();
    manifest.status = 'pre_registered';
    manifest.claimCriteria = validClaimCriteria();

    const result = validateClaimManifest(manifest, 'pre-reg-with-criteria');

    expect(result).toEqual({ valid: true, errors: [] });
  });

  it('rejects a claimCriteria block with an unsupported aggregation rule', () => {
    const manifest = validManifest();
    manifest.status = 'pre_registered';
    manifest.claimCriteria = { ...validClaimCriteria(), perRegimeAggregation: 'best-of' as unknown as string };

    const result = validateClaimManifest(manifest, 'bad-agg');

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      'bad-agg: claimCriteria.perRegimeAggregation must be one of: all, majority'
    );
  });

  it('rejects a claimCriteria block with empty improvement metrics', () => {
    const manifest = validManifest();
    manifest.status = 'pre_registered';
    manifest.claimCriteria = { ...validClaimCriteria(), improvementMetrics: [] };

    const result = validateClaimManifest(manifest, 'no-improvement');

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      'no-improvement: claimCriteria.improvementMetrics must be a non-empty string array'
    );
  });
});
