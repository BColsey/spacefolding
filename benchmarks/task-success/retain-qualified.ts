import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TextDecoder } from 'node:util';
import { parseTaskSuccessDataset, TASK_SUCCESS_LIMITS } from './schema.js';
import type { TaskSuccessDataset } from './types.js';
import {
  RETAINED_QUALIFICATION_PROTOCOL_VERSION,
  RETAINED_QUALIFICATION_SCHEMA_VERSION,
  RetainedQualificationError,
  artifactEntry,
  buildRetainedQualification,
  sha256Bytes,
  stableJsonBytes,
  withRetainedQualificationArtifacts,
  type RetainedQualificationManifest,
} from './retained-qualification.js';
const MAX_QUALIFICATION_REPORT_BYTES = 256 * 1024 * 1024;
// Preserve a leading BOM as U+FEFF so JSON.parse rejects it; silently stripping
// it would make the recorded string digest differ from the exact source bytes.
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export const RETAINED_QUALIFICATION_CLI_EXIT_CODES = Object.freeze({
  written: 0,
  outputExists: 1,
  inputInvalid: 2,
  writeFailed: 3,
} as const);

export type RetainedQualificationCliReasonCode =
  | 'written'
  | 'cli_usage_invalid'
  | 'dataset_load_invalid'
  | 'qualification_report_load_invalid'
  | 'retention_cross_check_failed'
  | 'no_tasks_retained'
  | 'output_exists'
  | 'write_failed';

export interface RetainedQualificationCliOptions {
  datasetPath: string;
  qualificationReportPath: string;
  qualifiedDatasetOutPath: string;
  ledgerOutPath: string;
  manifestOutPath: string;
  force: boolean;
}

export interface RetainedQualificationCliArtifactResult {
  path: string;
  bytes: number;
  sha256: string;
}

export interface RetainedQualificationCliPayload {
  schemaVersion: typeof RETAINED_QUALIFICATION_SCHEMA_VERSION;
  protocolVersion: typeof RETAINED_QUALIFICATION_PROTOCOL_VERSION;
  ok: boolean;
  reasonCode: RetainedQualificationCliReasonCode;
  exitCode: number;
  message: string | null;
  artifacts: {
    qualifiedDataset: RetainedQualificationCliArtifactResult | null;
    ledger: RetainedQualificationCliArtifactResult | null;
    manifest: RetainedQualificationCliArtifactResult | null;
  };
}

export interface RetainedQualificationCliResult {
  exitCode: number;
  payload: RetainedQualificationCliPayload;
}

export interface JsonArtifactWrite {
  path: string;
  bytes: string;
}

export type CommitPreparedArtifact = (
  temporaryPath: string,
  destinationPath: string,
  force: boolean,
) => void;

function requiredValue(argv: readonly string[], index: number, option: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.length === 0 || value.startsWith('--')) {
    throw new Error(`${option} requires a value`);
  }
  return value;
}

function setOnce(
  current: string | undefined,
  value: string,
  option: string,
): string {
  if (current !== undefined) throw new Error(`${option} must be specified exactly once`);
  return value;
}

export function parseRetainedQualificationArgs(
  argv: readonly string[],
  cwd = process.cwd(),
): RetainedQualificationCliOptions {
  let datasetPath: string | undefined;
  let qualificationReportPath: string | undefined;
  let qualifiedDatasetOutPath: string | undefined;
  let ledgerOutPath: string | undefined;
  let manifestOutPath: string | undefined;
  let force = false;

  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--dataset') {
      datasetPath = setOnce(datasetPath, resolve(cwd, requiredValue(argv, index, argument)), argument);
      index += 1;
    } else if (argument === '--qualification-report') {
      qualificationReportPath = setOnce(
        qualificationReportPath,
        resolve(cwd, requiredValue(argv, index, argument)),
        argument,
      );
      index += 1;
    } else if (argument === '--qualified-dataset-out') {
      qualifiedDatasetOutPath = setOnce(
        qualifiedDatasetOutPath,
        resolve(cwd, requiredValue(argv, index, argument)),
        argument,
      );
      index += 1;
    } else if (argument === '--ledger-out') {
      ledgerOutPath = setOnce(ledgerOutPath, resolve(cwd, requiredValue(argv, index, argument)), argument);
      index += 1;
    } else if (argument === '--manifest-out') {
      manifestOutPath = setOnce(manifestOutPath, resolve(cwd, requiredValue(argv, index, argument)), argument);
      index += 1;
    } else if (argument === '--force') {
      if (force) throw new Error('--force must not be repeated');
      force = true;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }

  if (datasetPath === undefined) throw new Error('--dataset is required');
  if (qualificationReportPath === undefined) throw new Error('--qualification-report is required');
  if (qualifiedDatasetOutPath === undefined) throw new Error('--qualified-dataset-out is required');
  if (ledgerOutPath === undefined) throw new Error('--ledger-out is required');
  if (manifestOutPath === undefined) throw new Error('--manifest-out is required');
  const outputPaths = [qualifiedDatasetOutPath, ledgerOutPath, manifestOutPath];
  if (new Set(outputPaths).size !== outputPaths.length) {
    throw new Error('output paths must be distinct');
  }

  return {
    datasetPath,
    qualificationReportPath,
    qualifiedDatasetOutPath,
    ledgerOutPath,
    manifestOutPath,
    force,
  };
}

function canonicalProspectivePath(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return join(realpathSync(dirname(path)), basename(path));
  }
}

function inodeIdentity(path: string): string | null {
  try {
    const stat = lstatSync(path, { bigint: true });
    return `${stat.dev}:${stat.ino}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function validateArtifactPaths(options: RetainedQualificationCliOptions): void {
  const entries = [
    { label: 'dataset input', path: options.datasetPath, output: false },
    { label: 'qualification report input', path: options.qualificationReportPath, output: false },
    { label: 'qualified dataset output', path: options.qualifiedDatasetOutPath, output: true },
    { label: 'ledger output', path: options.ledgerOutPath, output: true },
    { label: 'manifest output', path: options.manifestOutPath, output: true },
  ];
  const lexical = new Map<string, string>();
  const canonical = new Map<string, string>();
  const inodes = new Map<string, string>();
  for (const entry of entries) {
    const priorLexical = lexical.get(entry.path);
    if (priorLexical) throw new Error(`${entry.label} aliases ${priorLexical}`);
    lexical.set(entry.path, entry.label);

    const canonicalPath = canonicalProspectivePath(entry.path);
    const priorCanonical = canonical.get(canonicalPath);
    if (priorCanonical) throw new Error(`${entry.label} canonically aliases ${priorCanonical}`);
    canonical.set(canonicalPath, entry.label);

    const identity = inodeIdentity(entry.path);
    if (identity !== null) {
      const priorInode = inodes.get(identity);
      if (priorInode) throw new Error(`${entry.label} aliases ${priorInode} by inode`);
      inodes.set(identity, entry.label);
    }
    if (entry.output) {
      try {
        const stat = lstatSync(entry.path);
        if (stat.isSymbolicLink() || !stat.isFile()) {
          throw new Error(`${entry.label} must be a regular non-symlink file when it exists`);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
}

function cliResult(
  reasonCode: RetainedQualificationCliReasonCode,
  exitCode: number,
  message: string | null,
  artifacts: RetainedQualificationCliPayload['artifacts'] = {
    qualifiedDataset: null,
    ledger: null,
    manifest: null,
  },
): RetainedQualificationCliResult {
  return {
    exitCode,
    payload: {
      schemaVersion: RETAINED_QUALIFICATION_SCHEMA_VERSION,
      protocolVersion: RETAINED_QUALIFICATION_PROTOCOL_VERSION,
      ok: exitCode === 0,
      reasonCode,
      exitCode,
      message,
      artifacts,
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function loadJsonFile(path: string, label: string, maxBytes: number): { rawBytes: string; parsed: unknown } {
  let descriptor: number;
  try {
    descriptor = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  } catch (error) {
    throw new Error(`Unable to read ${label} at ${path}: ${errorMessage(error)}`);
  }
  let rawBuffer: Buffer;
  try {
    const before = fstatSync(descriptor, { bigint: true });
    if (!before.isFile()) throw new Error(`${label} must be a regular file: ${path}`);
    if (before.size > BigInt(maxBytes)) throw new Error(`${label} exceeds ${maxBytes} bytes: ${path}`);
    rawBuffer = readFileSync(descriptor);
    if (rawBuffer.byteLength > maxBytes) throw new Error(`${label} exceeds ${maxBytes} bytes: ${path}`);
    if (BigInt(rawBuffer.byteLength) !== before.size) {
      throw new Error(`${label} changed length while it was being read: ${path}`);
    }
    const after = fstatSync(descriptor, { bigint: true });
    if (!after.isFile()
      || before.dev !== after.dev
      || before.ino !== after.ino
      || before.size !== after.size
      || before.mode !== after.mode
      || before.mtimeNs !== after.mtimeNs
      || before.ctimeNs !== after.ctimeNs) {
      throw new Error(`${label} changed while it was being read: ${path}`);
    }
  } catch (error) {
    throw new Error(`Unable to read ${label} at ${path}: ${errorMessage(error)}`);
  } finally {
    closeSync(descriptor);
  }
  let raw: string;
  try {
    raw = UTF8.decode(rawBuffer);
  } catch (error) {
    throw new Error(`${label} must contain valid UTF-8: ${path}: ${errorMessage(error)}`);
  }
  try {
    return { rawBytes: raw, parsed: JSON.parse(raw) as unknown };
  } catch (error) {
    throw new Error(`Malformed ${label} JSON at ${path}: ${errorMessage(error)}`);
  }
}

function artifactResult(path: string, bytes: string): RetainedQualificationCliArtifactResult {
  return {
    path,
    bytes: Buffer.byteLength(bytes, 'utf8'),
    sha256: sha256Bytes(bytes),
  };
}

function prepareArtifact(path: string, bytes: string): string {
  const temporaryPath = join(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
  const descriptor = openSync(temporaryPath, 'wx', 0o600);
  let closed = false;
  try {
    writeFileSync(descriptor, bytes, { encoding: 'utf8' });
    fsyncSync(descriptor);
    closeSync(descriptor);
    closed = true;
    return temporaryPath;
  } catch (error) {
    if (!closed) {
      try { closeSync(descriptor); } catch { /* Continue to remove the staged path. */ }
    }
    try { unlinkSync(temporaryPath); } catch { /* The original preparation error remains primary. */ }
    throw error;
  }
}

export const commitPreparedArtifact: CommitPreparedArtifact = (temporaryPath, destinationPath, force) => {
  if (force) {
    renameSync(temporaryPath, destinationPath);
    return;
  }
  linkSync(temporaryPath, destinationPath);
  try {
    unlinkSync(temporaryPath);
  } catch (error) {
    try { unlinkSync(destinationPath); } catch { /* Report the original cleanup failure below. */ }
    throw error;
  }
};

/**
 * Stage every file before publication, then expose the manifest last. Each file
 * appears atomically. A failed non-force publication best-effort removes every
 * destination created by this call.
 */
export function writeJsonArtifactsAtomically(
  artifacts: readonly JsonArtifactWrite[],
  force: boolean,
  commit: CommitPreparedArtifact = commitPreparedArtifact,
): void {
  const prepared: { artifact: JsonArtifactWrite; temporaryPath: string }[] = [];
  const committed: string[] = [];
  try {
    for (const artifact of artifacts) {
      prepared.push({ artifact, temporaryPath: prepareArtifact(artifact.path, artifact.bytes) });
    }
    for (const entry of prepared) {
      commit(entry.temporaryPath, entry.artifact.path, force);
      committed.push(entry.artifact.path);
    }
  } catch (error) {
    const cleanupErrors: unknown[] = [];
    for (const entry of prepared) {
      try {
        if (existsSync(entry.temporaryPath)) unlinkSync(entry.temporaryPath);
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
    }
    if (!force) {
      for (const path of [...committed].reverse()) {
        try { unlinkSync(path); } catch (cleanupError) { cleanupErrors.push(cleanupError); }
      }
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError([error, ...cleanupErrors], 'Artifact publication and rollback both failed');
    }
    throw error;
  }
}

export async function runRetainedQualificationCli(
  argv: readonly string[],
  cwd = process.cwd(),
): Promise<RetainedQualificationCliResult> {
  let options: RetainedQualificationCliOptions;
  try {
    options = parseRetainedQualificationArgs(argv, cwd);
  } catch (error) {
    return cliResult(
      'cli_usage_invalid',
      RETAINED_QUALIFICATION_CLI_EXIT_CODES.inputInvalid,
      errorMessage(error),
    );
  }

  try {
    validateArtifactPaths(options);
  } catch (error) {
    return cliResult(
      'cli_usage_invalid',
      RETAINED_QUALIFICATION_CLI_EXIT_CODES.inputInvalid,
      errorMessage(error),
    );
  }

  const outputPaths = [
    options.qualifiedDatasetOutPath,
    options.ledgerOutPath,
    options.manifestOutPath,
  ];
  if (!options.force) {
    const existing = outputPaths.filter((path) => existsSync(path));
    if (existing.length > 0) {
      return cliResult(
        'output_exists',
        RETAINED_QUALIFICATION_CLI_EXIT_CODES.outputExists,
        `Refusing to overwrite existing output: ${existing.join(', ')}`,
      );
    }
  }

  let dataset: TaskSuccessDataset;
  let datasetFile: { rawBytes: string; parsed: unknown };
  try {
    datasetFile = loadJsonFile(
      options.datasetPath,
      'task-success dataset',
      TASK_SUCCESS_LIMITS.maxDatasetBytes,
    );
    dataset = parseTaskSuccessDataset(datasetFile.parsed, options.datasetPath);
  } catch (error) {
    return cliResult(
      'dataset_load_invalid',
      RETAINED_QUALIFICATION_CLI_EXIT_CODES.inputInvalid,
      errorMessage(error),
    );
  }

  let reportFile: { rawBytes: string; parsed: unknown };
  try {
    reportFile = loadJsonFile(
      options.qualificationReportPath,
      'task-success qualification report',
      MAX_QUALIFICATION_REPORT_BYTES,
    );
  } catch (error) {
    return cliResult(
      'qualification_report_load_invalid',
      RETAINED_QUALIFICATION_CLI_EXIT_CODES.inputInvalid,
      errorMessage(error),
    );
  }

  let manifest: RetainedQualificationManifest;
  let qualifiedDatasetBytes: string;
  let ledgerBytes: string;
  let manifestBytes: string;
  try {
    const build = buildRetainedQualification(dataset, reportFile.parsed, {
      dataset: { path: options.datasetPath, rawBytes: datasetFile.rawBytes },
      qualificationReport: {
        path: options.qualificationReportPath,
        rawBytes: reportFile.rawBytes,
      },
    });
    qualifiedDatasetBytes = stableJsonBytes(build.qualifiedDataset);
    ledgerBytes = stableJsonBytes(build.ledger);
    manifest = withRetainedQualificationArtifacts(build.manifestWithoutArtifacts, [
      ...(build.qualifiedDataset.tasks.length > 0
        ? [artifactEntry('qualified-dataset', options.qualifiedDatasetOutPath, qualifiedDatasetBytes)]
        : []),
      artifactEntry('ledger', options.ledgerOutPath, ledgerBytes),
    ]);
    manifestBytes = stableJsonBytes(manifest);
  } catch (error) {
    return cliResult(
      'retention_cross_check_failed',
      RETAINED_QUALIFICATION_CLI_EXIT_CODES.inputInvalid,
      error instanceof RetainedQualificationError ? error.message : errorMessage(error),
    );
  }

  try {
    if (!manifest.retention.qualifiedDatasetPublished && existsSync(options.qualifiedDatasetOutPath)) {
      if (!options.force) {
        return cliResult(
          'output_exists',
          RETAINED_QUALIFICATION_CLI_EXIT_CODES.outputExists,
          `Refusing to overwrite existing output: ${options.qualifiedDatasetOutPath}`,
        );
      }
      const stale = lstatSync(options.qualifiedDatasetOutPath);
      if (stale.isSymbolicLink() || !stale.isFile()) {
        throw new Error('Stale qualified dataset output must remain a regular non-symlink file');
      }
      // --force authorizes replacing this named artifact. Remove stale success
      // evidence before exposing the abort ledger/manifest, so every failure
      // after this point remains fail-closed for consumers of the dataset path.
      unlinkSync(options.qualifiedDatasetOutPath);
    }
    writeJsonArtifactsAtomically([
      ...(manifest.retention.qualifiedDatasetPublished
        ? [{ path: options.qualifiedDatasetOutPath, bytes: qualifiedDatasetBytes }]
        : []),
      { path: options.ledgerOutPath, bytes: ledgerBytes },
      // The claim-looking manifest is deliberately committed last.
      { path: options.manifestOutPath, bytes: manifestBytes },
    ], options.force);
  } catch (error) {
    return cliResult(
      'write_failed',
      RETAINED_QUALIFICATION_CLI_EXIT_CODES.writeFailed,
      errorMessage(error),
    );
  }

  if (!manifest.retention.qualifiedDatasetPublished) {
    return cliResult(
      'no_tasks_retained',
      RETAINED_QUALIFICATION_CLI_EXIT_CODES.inputInvalid,
      manifest.retention.status === 'aborted-safety-violation'
        ? 'Safety violation: retained the full ledger and abort manifest; no qualified dataset was published'
        : 'No accepted tasks: retained the full ledger and abort manifest; no qualified dataset was published',
      {
        qualifiedDataset: null,
        ledger: artifactResult(options.ledgerOutPath, ledgerBytes),
        manifest: artifactResult(options.manifestOutPath, manifestBytes),
      },
    );
  }

  return cliResult(
    'written',
    RETAINED_QUALIFICATION_CLI_EXIT_CODES.written,
    null,
    {
      qualifiedDataset: artifactResult(options.qualifiedDatasetOutPath, qualifiedDatasetBytes),
      ledger: artifactResult(options.ledgerOutPath, ledgerBytes),
      manifest: artifactResult(options.manifestOutPath, manifestBytes),
    },
  );
}

export function isRetainedQualificationMainModule(argv1 = process.argv[1]): boolean {
  return argv1 !== undefined && fileURLToPath(import.meta.url) === resolve(argv1);
}

export async function retainedQualificationMain(argv = process.argv.slice(2)): Promise<number> {
  const result = await runRetainedQualificationCli(argv);
  process.stdout.write(`${JSON.stringify(result.payload)}\n`);
  return result.exitCode;
}

if (isRetainedQualificationMainModule()) {
  retainedQualificationMain().then((exitCode) => {
    process.exitCode = exitCode;
  }).catch((error) => {
    const result = cliResult(
      'write_failed',
      RETAINED_QUALIFICATION_CLI_EXIT_CODES.writeFailed,
      errorMessage(error),
    );
    process.stdout.write(`${JSON.stringify(result.payload)}\n`);
    process.exitCode = result.exitCode;
  });
}
