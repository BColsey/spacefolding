import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isRecord } from './dataset-loaders.js';
import { parseCompressionAggregateSpec } from './compression-claim-report.js';

export type ClaimStatus = 'candidate' | 'pre_registered' | 'running' | 'done';
export type ClaimVerdict = 'confirm' | 'debunk' | 'nuance' | 'inconclusive' | 'pending';

export interface PriorArtReference {
  title: string;
  url?: string;
  note: string;
}

export interface ClaimDataset {
  name: string;
  corpus: string;
  taskSource: string;
  realismRole: 'positive_control' | 'real_data' | 'ablation' | 'scale_case';
}

export interface ClaimCommand {
  name: string;
  command: string;
  expectedOutput: string;
}

export interface ClaimArtifact {
  path: string;
  purpose: string;
  committed: boolean;
}

/**
 * Machine-checkable operationalization of the claim. The prose `killCriterion`
 * is for humans; this block is what the report evaluates to emit a verdict, so
 * that "reliably" is not left to a point-estimate eyeball.
 */
export interface ClaimCriteria {
  /** Metrics the candidate must improve (mean in the beneficial direction). */
  improvementMetrics: string[];
  /** Metrics the candidate must not regress on (e.g. recallAt10). */
  nonRegressionMetrics: string[];
  /** Require the paired-CI lower bound to exclude zero, not just the mean. */
  requireCiExcludesZero: boolean;
  /** Optional mean-diff floor per metric (e.g. { hitsAt1: 0.02 }). */
  minEffectSize?: Record<string, number>;
  /** How per-regime verdicts combine into the overall claim verdict. */
  perRegimeAggregation: 'all' | 'majority';
}

export interface ClaimManifest {
  schemaVersion: 1;
  id: string;
  title: string;
  status: ClaimStatus;
  claim: string;
  scope: string;
  priorArt: PriorArtReference[];
  metrics: string[];
  positiveControl: {
    hypothesis: string;
    command: string;
    passCriterion: string;
  };
  realismGate: {
    regime: string;
    command: string;
    passCriterion: string;
  };
  killCriterion: string;
  /** Machine-checkable criteria; required once status passes 'candidate'. */
  claimCriteria?: ClaimCriteria;
  datasets: ClaimDataset[];
  commands: ClaimCommand[];
  artifacts: ClaimArtifact[];
  verdict: {
    outcome: ClaimVerdict;
    summary: string;
  };
}

export interface ClaimValidationResult {
  valid: boolean;
  errors: string[];
  diagnostics?: string[];
}

const VALID_STATUSES = new Set<ClaimStatus>(['candidate', 'pre_registered', 'running', 'done']);
const VALID_VERDICTS = new Set<ClaimVerdict>(['confirm', 'debunk', 'nuance', 'inconclusive', 'pending']);
const VALID_DATASET_ROLES = new Set<ClaimDataset['realismRole']>([
  'positive_control',
  'real_data',
  'ablation',
  'scale_case',
]);

const VALID_AGGREGATIONS = new Set<ClaimCriteria['perRegimeAggregation']>(['all', 'majority']);

/** Statuses at which a prose-only kill criterion is no longer acceptable. */
const MACHINE_CHECK_REQUIRED = new Set<ClaimStatus>(['pre_registered', 'running', 'done']);
const MACHINE_VERDICT_SCRIPT = /^benchmarks\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+-claim-report\.ts$/;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function pushMissing(errors: string[], source: string, field: string): void {
  errors.push(`${source}: ${field} must be a non-empty string`);
}

function requireText(
  errors: string[],
  source: string,
  record: Record<string, unknown>,
  field: string
): void {
  if (!isNonEmptyString(record[field])) pushMissing(errors, source, field);
}

function requireTextArray(
  errors: string[],
  source: string,
  record: Record<string, unknown>,
  field: string
): void {
  const value = record[field];
  if (!Array.isArray(value) || value.length === 0 || !value.every(isNonEmptyString)) {
    errors.push(`${source}: ${field} must be a non-empty string array`);
  }
}

/** Like requireTextArray but uses the dot style for nested criteria fields. */
function requireMetricArray(
  errors: string[],
  label: string,
  record: Record<string, unknown>,
  field: string
): void {
  const value = record[field];
  if (!Array.isArray(value) || value.length === 0 || !value.every(isNonEmptyString)) {
    errors.push(`${label}.${field} must be a non-empty string array`);
  }
}

function validatePriorArt(errors: string[], source: string, value: unknown): void {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(`${source}: priorArt must contain at least one reference`);
    return;
  }

  value.forEach((entry, index) => {
    const label = `${source}: priorArt[${index}]`;
    if (!isRecord(entry)) {
      errors.push(`${label} must be an object`);
      return;
    }
    requireText(errors, label, entry, 'title');
    requireText(errors, label, entry, 'note');
    if (entry.url !== undefined && !isNonEmptyString(entry.url)) {
      errors.push(`${label}.url must be a non-empty string when present`);
    }
  });
}

function validateControl(
  errors: string[],
  source: string,
  record: Record<string, unknown>,
  field: 'positiveControl' | 'realismGate'
): void {
  const value = record[field];
  if (!isRecord(value)) {
    errors.push(`${source}: ${field} must be an object`);
    return;
  }

  if (field === 'positiveControl') {
    requireText(errors, `${source}: ${field}`, value, 'hypothesis');
  } else {
    requireText(errors, `${source}: ${field}`, value, 'regime');
  }
  requireText(errors, `${source}: ${field}`, value, 'command');
  requireText(errors, `${source}: ${field}`, value, 'passCriterion');
}

function validateDatasets(errors: string[], source: string, value: unknown): void {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(`${source}: datasets must contain at least one dataset`);
    return;
  }

  let hasPositiveControl = false;
  let hasRealData = false;

  value.forEach((entry, index) => {
    const label = `${source}: datasets[${index}]`;
    if (!isRecord(entry)) {
      errors.push(`${label} must be an object`);
      return;
    }
    requireText(errors, label, entry, 'name');
    requireText(errors, label, entry, 'corpus');
    requireText(errors, label, entry, 'taskSource');
    if (!VALID_DATASET_ROLES.has(entry.realismRole as ClaimDataset['realismRole'])) {
      errors.push(`${label}.realismRole must be one of: ${[...VALID_DATASET_ROLES].join(', ')}`);
    }
    if (entry.realismRole === 'positive_control') hasPositiveControl = true;
    if (entry.realismRole === 'real_data') hasRealData = true;
  });

  if (!hasPositiveControl) {
    errors.push(`${source}: datasets must include a positive_control dataset`);
  }
  if (!hasRealData) {
    errors.push(`${source}: datasets must include a real_data dataset`);
  }
}

function validateCommands(errors: string[], source: string, value: unknown): void {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(`${source}: commands must contain at least one command`);
    return;
  }

  value.forEach((entry, index) => {
    const label = `${source}: commands[${index}]`;
    if (!isRecord(entry)) {
      errors.push(`${label} must be an object`);
      return;
    }
    requireText(errors, label, entry, 'name');
    requireText(errors, label, entry, 'command');
    requireText(errors, label, entry, 'expectedOutput');
  });
}

/**
 * Some frozen comparators are non-inferiority/kill-rule evaluators and cannot
 * honestly be represented by the generic improvement-shaped claimCriteria.
 * They may instead declare exactly one direct, repository-local report command.
 */
function validateMachineVerdictCommand(
  errors: string[],
  source: string,
  value: unknown,
  baseDir: string,
  manifest: Record<string, unknown>,
): boolean {
  if (!Array.isArray(value)) return false;
  const entries = value.filter((entry) => isRecord(entry) && entry.name === 'machine-verdict');
  if (entries.length === 0) return false;
  if (entries.length !== 1) {
    errors.push(`${source}: commands must contain exactly one machine-verdict entry when used as the machine evaluator`);
    return false;
  }
  const entry = entries[0];
  if (!isNonEmptyString(entry.command) || !isNonEmptyString(entry.expectedOutput)) {
    errors.push(`${source}: machine-verdict command and expectedOutput must be non-empty strings`);
    return false;
  }
  const command = entry.command.trim();
  if (/[;&|`$<>\\\r\n]/.test(command)) {
    errors.push(`${source}: machine-verdict must be a direct command without shell operators or redirection`);
    return false;
  }
  const tokens: string[] = command.split(/\s+/);
  const script = tokens[2];
  if (tokens.length < 3 || tokens[0] !== 'npx' || tokens[1] !== 'tsx'
    || !MACHINE_VERDICT_SCRIPT.test(script) || isAbsolute(script)
    || script.split('/').includes('..')) {
    errors.push(
      `${source}: machine-verdict must directly invoke npx tsx benchmarks/*-claim-report.ts`,
    );
    return false;
  }
  const root = realpathSync(resolve(baseDir));
  const fullPath = resolve(root, script);
  if (!existsSync(fullPath) || !lstatSync(fullPath).isFile()) {
    errors.push(`${source}: machine-verdict report script must be an existing regular file: ${script}`);
    return false;
  }
  const canonicalPath = realpathSync(fullPath);
  if (canonicalPath !== root && !canonicalPath.startsWith(`${root}${sep}`)) {
    errors.push(`${source}: machine-verdict report script must resolve inside the repository`);
    return false;
  }

  if (manifest.status === 'done') {
    const aggregateFlags = tokens
      .map((token, index) => ({ token, index }))
      .filter(({ token }) => token === '--aggregate-spec');
    const cellOnlyFlags = new Set(['--baseline', '--candidate', '--rate', '--regime']);
    if (aggregateFlags.length !== 1 || tokens.some((token) => cellOnlyFlags.has(token))) {
      errors.push(
        `${source}: done machine-verdict must use exactly one --aggregate-spec retained `
        + 'claim-level evaluator input and cannot use per-cell flags',
      );
      return false;
    }
    const aggregatePath = tokens[aggregateFlags[0].index + 1];
    if (!aggregatePath || aggregatePath.startsWith('--') || isAbsolute(aggregatePath)
      || aggregatePath.includes('\\') || aggregatePath.split('/').includes('..')) {
      errors.push(`${source}: done machine-verdict --aggregate-spec path must be safe and repository-relative`);
      return false;
    }
    const aggregateFullPath = resolve(root, aggregatePath);
    if (!existsSync(aggregateFullPath) || !lstatSync(aggregateFullPath).isFile()) {
      errors.push(`${source}: done machine-verdict --aggregate-spec must be an existing regular file`);
      return false;
    }
    const aggregateCanonicalPath = realpathSync(aggregateFullPath);
    if (aggregateCanonicalPath !== root && !aggregateCanonicalPath.startsWith(`${root}${sep}`)) {
      errors.push(`${source}: done machine-verdict --aggregate-spec must resolve inside the repository`);
      return false;
    }
    const artifacts = Array.isArray(manifest.artifacts) ? manifest.artifacts : [];
    const retained = artifacts.some((artifact) => isRecord(artifact)
      && artifact.path === aggregatePath && artifact.committed === true);
    if (!retained) {
      errors.push(
        `${source}: done machine-verdict --aggregate-spec must be listed as a committed claim artifact`,
      );
      return false;
    }
    if (script !== 'benchmarks/compression-claim-report.ts') {
      errors.push(`${source}: done machine-verdict has no registered strict aggregate validator`);
      return false;
    }
    let aggregateSpec: ReturnType<typeof parseCompressionAggregateSpec>;
    try {
      aggregateSpec = parseCompressionAggregateSpec(
        JSON.parse(readFileSync(aggregateFullPath, 'utf-8')) as unknown,
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      errors.push(`${source}: done machine-verdict --aggregate-spec is invalid: ${detail}`);
      return false;
    }
    if (aggregateSpec.claimId !== manifest.id) {
      errors.push(
        `${source}: done machine-verdict --aggregate-spec claimId must match the manifest id`,
      );
      return false;
    }
    const manifestOutcome = isRecord(manifest.verdict) ? manifest.verdict.outcome : undefined;
    if (aggregateSpec.expectedOutcome !== manifestOutcome) {
      errors.push(
        `${source}: done machine-verdict --aggregate-spec expectedOutcome must match manifest verdict.outcome`,
      );
      return false;
    }
    const declaredArtifacts = new Map(artifacts
      .filter(isRecord)
      .map((artifact) => [artifact.path, artifact.committed]));
    const evidencePaths = new Set(aggregateSpec.cells.flatMap((cell) => [
      cell.baselinePath,
      cell.candidatePath,
    ]));
    const missingEvidence = [...evidencePaths]
      .filter((path) => declaredArtifacts.get(path) !== false)
      .sort();
    if (missingEvidence.length > 0) {
      errors.push(
        `${source}: done machine-verdict --aggregate-spec raw inputs must be declared as generated claim artifacts: `
        + missingEvidence.join(', '),
      );
      return false;
    }
  }
  return true;
}

function validateArtifacts(
  errors: string[],
  source: string,
  value: unknown,
  baseDir: string,
): void {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(`${source}: artifacts must contain at least one artifact`);
    return;
  }

  value.forEach((entry, index) => {
    const label = `${source}: artifacts[${index}]`;
    if (!isRecord(entry)) {
      errors.push(`${label} must be an object`);
      return;
    }
    requireText(errors, label, entry, 'path');
    requireText(errors, label, entry, 'purpose');
    if (typeof entry.committed !== 'boolean') {
      errors.push(`${label}.committed must be a boolean`);
    }
    if (entry.committed === false && isNonEmptyString(entry.path)) {
      const tmpRoot = resolve('/tmp');
      const generatedPath = resolve(entry.path);
      if (
        !isAbsolute(entry.path) ||
        entry.path.includes('\\') ||
        entry.path.split('/').includes('..') ||
        !generatedPath.startsWith(`${tmpRoot}${sep}`)
      ) {
        errors.push(`${label}.path for generated artifacts must be under /tmp`);
      }
    }
    if (entry.committed === true && isNonEmptyString(entry.path)) {
      if (
        isAbsolute(entry.path) ||
        entry.path.includes('\\') ||
        entry.path.split('/').includes('..')
      ) {
        errors.push(`${label}.path for committed artifacts must be repository-relative and safe`);
        return;
      }
      const root = resolve(baseDir);
      const fullPath = resolve(root, entry.path);
      if (!existsSync(fullPath)) {
        errors.push(`${label}.path for committed artifacts must exist`);
        return;
      }
      if (!lstatSync(fullPath).isFile()) {
        errors.push(`${label}.path for committed artifacts must be a regular file`);
        return;
      }
      const canonicalRoot = realpathSync(root);
      const canonicalPath = realpathSync(fullPath);
      if (
        canonicalPath !== canonicalRoot &&
        !canonicalPath.startsWith(`${canonicalRoot}${sep}`)
      ) {
        errors.push(`${label}.path for committed artifacts must resolve inside the repository`);
      }
    }
  });
}

function validateVerdict(errors: string[], source: string, value: unknown): void {
  if (!isRecord(value)) {
    errors.push(`${source}: verdict must be an object`);
    return;
  }
  if (!VALID_VERDICTS.has(value.outcome as ClaimVerdict)) {
    errors.push(`${source}: verdict.outcome must be one of: ${[...VALID_VERDICTS].join(', ')}`);
  }
  requireText(errors, `${source}: verdict`, value, 'summary');
}

function validateLifecycleCompatibility(
  errors: string[],
  source: string,
  status: unknown,
  verdict: unknown,
): void {
  if (!VALID_STATUSES.has(status as ClaimStatus) || !isRecord(verdict)
    || !VALID_VERDICTS.has(verdict.outcome as ClaimVerdict)) {
    return;
  }
  const outcome = verdict.outcome as ClaimVerdict;
  if (status === 'done') {
    if (outcome === 'pending') {
      errors.push(`${source}: verdict.outcome must be non-pending when status is done`);
    }
  } else if (outcome !== 'pending') {
    errors.push(`${source}: verdict.outcome must be pending while status is ${String(status)}`);
  }
}

export function claimManifestDiagnostics(manifest: ClaimManifest, source = 'claim manifest'): string[] {
  const completed = manifest.status === 'done' || manifest.verdict.outcome !== 'pending';
  if (!completed) return [];

  const unretainedArtifacts = manifest.artifacts
    .filter((artifact) => artifact.committed === false)
    .map((artifact) => artifact.path);
  if (unretainedArtifacts.length === 0) return [];

  return [
    `${source}: completed claim references ${unretainedArtifacts.length} unretained generated /tmp artifact(s); ` +
    `registry integrity does not certify retained evidence: ${unretainedArtifacts.join(', ')}`,
  ];
}

function validateClaimCriteria(errors: string[], source: string, value: unknown): void {
  const label = `${source}: claimCriteria`;
  if (!isRecord(value)) {
    errors.push(`${label} must be an object`);
    return;
  }
  requireMetricArray(errors, label, value, 'improvementMetrics');
  requireMetricArray(errors, label, value, 'nonRegressionMetrics');
  if (typeof value.requireCiExcludesZero !== 'boolean') {
    errors.push(`${label}.requireCiExcludesZero must be a boolean`);
  }
  if (value.minEffectSize !== undefined) {
    const minEffectSize = value.minEffectSize;
    if (!isRecord(minEffectSize) || Object.keys(minEffectSize).length === 0) {
      errors.push(`${label}.minEffectSize must be a non-empty metric→number map when present`);
    } else {
      for (const [metric, floor] of Object.entries(minEffectSize)) {
        if (typeof floor !== 'number' || !Number.isFinite(floor)) {
          errors.push(`${label}.minEffectSize.${metric} must be a finite number`);
        }
      }
    }
  }
  if (!VALID_AGGREGATIONS.has(value.perRegimeAggregation as ClaimCriteria['perRegimeAggregation'])) {
    errors.push(`${label}.perRegimeAggregation must be one of: ${[...VALID_AGGREGATIONS].join(', ')}`);
  }
}

export function validateClaimManifest(
  value: unknown,
  source = 'claim manifest',
  baseDir = process.cwd(),
): ClaimValidationResult {
  const errors: string[] = [];

  if (!isRecord(value)) {
    return { valid: false, errors: [`${source}: manifest must be an object`] };
  }

  if (value.schemaVersion !== 1) {
    errors.push(`${source}: schemaVersion must be 1`);
  }
  requireText(errors, source, value, 'id');
  requireText(errors, source, value, 'title');
  if (!VALID_STATUSES.has(value.status as ClaimStatus)) {
    errors.push(`${source}: status must be one of: ${[...VALID_STATUSES].join(', ')}`);
  }
  requireText(errors, source, value, 'claim');
  requireText(errors, source, value, 'scope');
  requireTextArray(errors, source, value, 'metrics');
  validatePriorArt(errors, source, value.priorArt);
  validateControl(errors, source, value, 'positiveControl');
  validateControl(errors, source, value, 'realismGate');
  requireText(errors, source, value, 'killCriterion');
  const hasMachineVerdictCommand = validateMachineVerdictCommand(
    errors,
    source,
    value.commands,
    baseDir,
    value,
  );
  if (value.claimCriteria === undefined) {
    if (MACHINE_CHECK_REQUIRED.has(value.status as ClaimStatus) && !hasMachineVerdictCommand) {
      errors.push(
        `${source}: claimCriteria or a valid machine-verdict command is required once a claim is pre_registered, running, or done (prose-only kill criteria are not enforceable)`
      );
    }
  } else {
    validateClaimCriteria(errors, source, value.claimCriteria);
  }
  validateDatasets(errors, source, value.datasets);
  validateCommands(errors, source, value.commands);
  validateArtifacts(errors, source, value.artifacts, baseDir);
  validateVerdict(errors, source, value.verdict);
  validateLifecycleCompatibility(errors, source, value.status, value.verdict);

  if (errors.length > 0) return { valid: false, errors };

  const diagnostics = claimManifestDiagnostics(value as unknown as ClaimManifest, source);
  return diagnostics.length > 0
    ? { valid: true, errors, diagnostics }
    : { valid: true, errors };
}

export function loadClaimManifest(path: string, baseDir = process.cwd()): ClaimManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf-8')) as unknown;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Unable to read claim manifest at ${path}: ${detail}`);
  }

  const validation = validateClaimManifest(parsed, path, baseDir);
  if (!validation.valid) {
    throw new Error(validation.errors.join('\n'));
  }
  return parsed as ClaimManifest;
}

interface CliOptions {
  manifest?: string;
  json: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--manifest') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error('--manifest requires a path');
      options.manifest = value;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    } else if (!options.manifest && !arg.startsWith('--')) {
      options.manifest = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!options.manifest) throw new Error('Provide a claim manifest path');
  return options;
}

function printUsage(): void {
  console.log(`Usage:
  npx tsx benchmarks/claim-protocol.ts benchmarks/claims/reranker-reliability.json
  npx tsx benchmarks/claim-protocol.ts --manifest benchmarks/claims/reranker-reliability.json --json`);
}

function runCli(): void {
  try {
    const options = parseArgs(process.argv.slice(2));
    const manifest = loadClaimManifest(options.manifest!);
    const validation = validateClaimManifest(manifest, options.manifest!);
    if (options.json) {
      console.log(JSON.stringify({
        passed: true,
        id: manifest.id,
        status: manifest.status,
        ...(validation.diagnostics ? { diagnostics: validation.diagnostics } : {}),
      }, null, 2));
    } else {
      console.log(`Claim manifest OK: ${manifest.id} (${manifest.status})`);
      for (const diagnostic of validation.diagnostics ?? []) {
        console.log(`Diagnostic: ${diagnostic}`);
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(message);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
