import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTaskSuccessDataset } from './schema.js';
import {
  QUALIFICATION_CONTRACT_VERSION,
  QUALIFICATION_EXIT_CODES,
  QUALIFICATION_REPORT_SCHEMA_VERSION,
  qualifyTaskSuccessDataset,
  type QualificationClassification,
  type TaskSuccessQualificationReport,
} from './qualification-runner.js';

export interface QualificationCliOptions {
  datasetPath: string;
  pretty: boolean;
}

export type QualificationCliFailureReason =
  | 'cli_usage_invalid'
  | 'dataset_load_invalid'
  | 'unexpected_error';

export interface QualificationCliFailure {
  schemaVersion: typeof QUALIFICATION_REPORT_SCHEMA_VERSION;
  contractVersion: typeof QUALIFICATION_CONTRACT_VERSION;
  classification: Extract<QualificationClassification, 'input-invalid' | 'indeterminate'>;
  reasonCode: QualificationCliFailureReason;
  exitCode: number;
  message: string;
}

export interface QualificationCliResult {
  exitCode: number;
  pretty: boolean;
  payload: TaskSuccessQualificationReport | QualificationCliFailure;
}

function requiredValue(argv: readonly string[], index: number, option: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.length === 0 || value.startsWith('--')) {
    throw new Error(`${option} requires a value`);
  }
  return value;
}

export function parseQualificationArgs(
  argv: readonly string[],
  cwd = process.cwd(),
): QualificationCliOptions {
  let datasetPath: string | undefined;
  let pretty = false;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--dataset') {
      if (datasetPath !== undefined) throw new Error('--dataset must be specified exactly once');
      datasetPath = resolve(cwd, requiredValue(argv, index, '--dataset'));
      index += 1;
    } else if (argument === '--pretty') {
      if (pretty) throw new Error('--pretty must not be repeated');
      pretty = true;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  if (datasetPath === undefined) throw new Error('--dataset is required');
  return { datasetPath, pretty };
}

function failure(
  classification: 'input-invalid' | 'indeterminate',
  reasonCode: QualificationCliFailureReason,
  message: string,
  pretty: boolean,
): QualificationCliResult {
  const exitCode = QUALIFICATION_EXIT_CODES[classification];
  return {
    exitCode,
    pretty,
    payload: {
      schemaVersion: QUALIFICATION_REPORT_SCHEMA_VERSION,
      contractVersion: QUALIFICATION_CONTRACT_VERSION,
      classification,
      reasonCode,
      exitCode,
      message,
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Parse, load, and qualify without writing output or changing process exit state. */
export async function runQualificationCli(
  argv: readonly string[],
  cwd = process.cwd(),
): Promise<QualificationCliResult> {
  let options: QualificationCliOptions;
  try {
    options = parseQualificationArgs(argv, cwd);
  } catch (error) {
    return failure('input-invalid', 'cli_usage_invalid', errorMessage(error), false);
  }

  let dataset;
  try {
    dataset = loadTaskSuccessDataset(options.datasetPath);
  } catch (error) {
    return failure(
      'input-invalid',
      'dataset_load_invalid',
      errorMessage(error),
      options.pretty,
    );
  }

  try {
    const report = await qualifyTaskSuccessDataset(dataset);
    return { exitCode: report.exitCode, pretty: options.pretty, payload: report };
  } catch (error) {
    return failure(
      'indeterminate',
      'unexpected_error',
      errorMessage(error),
      options.pretty,
    );
  }
}

export function isQualificationMainModule(argv1 = process.argv[1]): boolean {
  return argv1 !== undefined && fileURLToPath(import.meta.url) === resolve(argv1);
}

export async function qualificationMain(argv = process.argv.slice(2)): Promise<number> {
  const result = await runQualificationCli(argv);
  const indentation = result.pretty ? 2 : undefined;
  process.stdout.write(`${JSON.stringify(result.payload, null, indentation)}\n`);
  return result.exitCode;
}

if (isQualificationMainModule()) {
  qualificationMain().then((exitCode) => {
    process.exitCode = exitCode;
  }).catch((error) => {
    const result = failure('indeterminate', 'unexpected_error', errorMessage(error), false);
    process.stdout.write(`${JSON.stringify(result.payload)}\n`);
    process.exitCode = result.exitCode;
  });
}
