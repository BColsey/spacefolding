import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROMOTION_GATE_LIMITS,
  canonicalPromotionJson,
  evaluatePromotionGate,
  validatePromotionGateReportForInput,
  type PromotionGateReportV1,
} from './evaluator.js';

export const PROMOTION_GATE_CLI_EXIT_CODES = Object.freeze({
  eligible: 0,
  hold: 1,
  invalid: 2,
  outputInvalid: 3,
  writeFailed: 4,
} as const);

export interface PromotionGateCliOptions {
  inputPath: string;
  outPath: string | null;
  force: boolean;
}

export interface PromotionGateCliResult {
  exitCode: number;
  reason: 'eligible' | 'hold' | 'invalid' | 'usage_invalid' | 'input_invalid' | 'output_invalid' | 'write_failed';
  message: string | null;
  report: PromotionGateReportV1 | null;
  outputPath: string | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredValue(argv: readonly string[], index: number, option: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${option} requires a value`);
  return value;
}

function setOnce(current: string | undefined, value: string, option: string): string {
  if (current !== undefined) throw new Error(`${option} must be specified exactly once`);
  return value;
}

export function parsePromotionGateArgs(argv: readonly string[], cwd = process.cwd()): PromotionGateCliOptions {
  let inputPath: string | undefined;
  let outPath: string | undefined;
  let force = false;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--input') {
      inputPath = setOnce(inputPath, resolve(cwd, requiredValue(argv, index, argument)), argument);
      index += 1;
    } else if (argument === '--out') {
      outPath = setOnce(outPath, resolve(cwd, requiredValue(argv, index, argument)), argument);
      index += 1;
    } else if (argument === '--force') {
      if (force) throw new Error('--force must not be repeated');
      force = true;
    } else if (!argument.startsWith('--') && inputPath === undefined) {
      inputPath = resolve(cwd, argument);
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  if (!inputPath) throw new Error('--input is required');
  if (force && !outPath) throw new Error('--force requires --out');
  return { inputPath, outPath: outPath ?? null, force };
}

function isWithin(root: string, candidate: string): boolean {
  const relation = relative(root, candidate);
  return relation === '' || (relation !== '..' && !relation.startsWith(`..${sep}`) && !isAbsolute(relation));
}

export function assertPromotionReportPathAllowed(outPath: string, cwd = process.cwd()): void {
  const absolute = resolve(cwd, outPath);
  const claimsDir = resolve(cwd, 'benchmarks', 'claims');
  const physicalTarget = join(realpathSync(dirname(absolute)), basename(absolute));
  const physicalClaims = realpathSync(claimsDir);
  if (isWithin(claimsDir, absolute) || isWithin(physicalClaims, physicalTarget)) {
    throw new Error('promotion reports must not be written under benchmarks/claims');
  }
}

function prepareOutput(options: PromotionGateCliOptions, cwd: string): string | null {
  if (!options.outPath) return null;
  assertPromotionReportPathAllowed(options.outPath, cwd);
  const absoluteInput = resolve(cwd, options.inputPath);
  const absoluteOutput = resolve(cwd, options.outPath);
  if (absoluteInput === absoluteOutput) throw new Error('output must not overwrite the promotion input');
  const physicalOutput = join(realpathSync(dirname(absoluteOutput)), basename(absoluteOutput));
  let outputStat: ReturnType<typeof lstatSync> | undefined;
  try {
    outputStat = lstatSync(physicalOutput);
  } catch (error) {
    if (!isRecord(error) || error.code !== 'ENOENT') throw error;
  }
  if (outputStat) {
    if (outputStat.isSymbolicLink() || !outputStat.isFile()) {
      throw new Error('existing output must be a regular non-symlink file');
    }
    if (!options.force) throw new Error(`Refusing to overwrite existing output: ${absoluteOutput}`);
    try {
      const inputStat = lstatSync(absoluteInput);
      if (inputStat.dev === outputStat.dev && inputStat.ino === outputStat.ino) {
        throw new Error('output must not alias the promotion input');
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'output must not alias the promotion input') throw error;
    }
  }
  return physicalOutput;
}

function loadInput(path: string): unknown {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    const stat = fstatSync(descriptor);
    if (!stat.isFile()) throw new Error('promotion input must be a regular file');
    if (stat.size > PROMOTION_GATE_LIMITS.maxInputBytes) throw new Error('promotion input exceeds the byte limit');
    const raw = readFileSync(descriptor, 'utf8');
    if (Buffer.byteLength(raw) > PROMOTION_GATE_LIMITS.maxInputBytes) throw new Error('promotion input exceeds the byte limit');
    try {
      return JSON.parse(raw) as unknown;
    } catch (error) {
      throw new Error(`malformed promotion input JSON: ${errorMessage(error)}`);
    }
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function writeReport(path: string, report: PromotionGateReportV1, force: boolean): void {
  const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, canonicalPromotionJson(report, PROMOTION_GATE_LIMITS.maxReportBytes), {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    if (force) renameSync(temporary, path);
    else {
      linkSync(temporary, path);
      unlinkSync(temporary);
    }
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

function result(
  exitCode: number,
  reason: PromotionGateCliResult['reason'],
  message: string | null,
  report: PromotionGateReportV1 | null,
  outputPath: string | null,
): PromotionGateCliResult {
  return { exitCode, reason, message, report, outputPath };
}

export function runPromotionGateCli(argv: readonly string[], cwd = process.cwd()): PromotionGateCliResult {
  let options: PromotionGateCliOptions;
  try {
    options = parsePromotionGateArgs(argv, cwd);
  } catch (error) {
    return result(PROMOTION_GATE_CLI_EXIT_CODES.invalid, 'usage_invalid', errorMessage(error), null, null);
  }
  let physicalOutput: string | null;
  try {
    physicalOutput = prepareOutput(options, cwd);
  } catch (error) {
    return result(PROMOTION_GATE_CLI_EXIT_CODES.outputInvalid, 'output_invalid', errorMessage(error), null, options.outPath);
  }
  let report: PromotionGateReportV1;
  try {
    const input = loadInput(options.inputPath);
    report = evaluatePromotionGate(input);
    const reportValidation = validatePromotionGateReportForInput(report, input);
    if (!reportValidation.valid) {
      throw new Error(`promotion report failed input-bound validation: ${reportValidation.errors.join('; ')}`);
    }
  } catch (error) {
    return result(PROMOTION_GATE_CLI_EXIT_CODES.invalid, 'input_invalid', errorMessage(error), null, options.outPath);
  }
  if (physicalOutput) {
    try {
      writeReport(physicalOutput, report, options.force);
    } catch (error) {
      return result(PROMOTION_GATE_CLI_EXIT_CODES.writeFailed, 'write_failed', errorMessage(error), report, options.outPath);
    }
  }
  const exitCode = report.decision === 'eligible'
    ? PROMOTION_GATE_CLI_EXIT_CODES.eligible
    : report.decision === 'hold' ? PROMOTION_GATE_CLI_EXIT_CODES.hold : PROMOTION_GATE_CLI_EXIT_CODES.invalid;
  return result(exitCode, report.decision, report.decision === 'eligible' ? null : `promotion decision: ${report.decision}`, report, options.outPath);
}

export function isPromotionGateMainModule(argv1 = process.argv[1]): boolean {
  return argv1 !== undefined && fileURLToPath(import.meta.url) === resolve(argv1);
}

export function promotionGateMain(argv = process.argv.slice(2), cwd = process.cwd()): number {
  const output = runPromotionGateCli(argv, cwd);
  if (output.report) process.stdout.write(canonicalPromotionJson(output.report, PROMOTION_GATE_LIMITS.maxReportBytes));
  else if (output.message) process.stderr.write(`${output.message}\n`);
  return output.exitCode;
}

if (isPromotionGateMainModule()) {
  try {
    process.exitCode = promotionGateMain();
  } catch (error) {
    process.stderr.write(`${errorMessage(error)}\n`);
    process.exitCode = PROMOTION_GATE_CLI_EXIT_CODES.writeFailed;
  }
}
