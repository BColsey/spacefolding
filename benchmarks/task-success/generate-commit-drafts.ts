/**
 * Generate draft task-success candidates from historical Git commits.
 *
 * The output is intentionally not a TaskSuccessDataset. It contains derived
 * gold patches plus explicit judge/wrong-patch placeholders for curator input.
 *
 * Usage:
 *   npx tsx benchmarks/task-success/generate-commit-drafts.ts \
 *     --repo /path/to/repo \
 *     --output /tmp/spacefolding-task-success-commit-drafts.json
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DEFAULT_BENCHMARK_SOURCE_EXTENSIONS, isBenchmarkTestPath } from '../source-files.js';
import {
  TASK_SUCCESS_COMMIT_DRAFT_EXCLUSION_REASONS,
  TASK_SUCCESS_COMMIT_DRAFT_GENERATOR,
  TASK_SUCCESS_COMMIT_DRAFT_KIND,
  TASK_SUCCESS_COMMIT_DRAFT_SCHEMA_VERSION,
  parseTaskSuccessCommitDraftDataset,
  type TaskSuccessCommitDraft,
  type TaskSuccessCommitDraftDataset,
  type TaskSuccessCommitDraftExclusionReason,
  type TaskSuccessCommitDraftExclusions,
} from './commit-draft-schema.js';
import { parseTaskSuccessDiffContent } from './diff-parser.js';
import { resolveGitExecutable } from './git-worktree.js';
import { isSafeRepoRelativePath, textMentionsRepoRelativePath } from './paths.js';
import { TASK_SUCCESS_LIMITS } from './schema.js';
import type { TaskPatch } from './types.js';

export interface CommitDraftCliOptions {
  repo: string;
  output: string;
  maxCommits: number;
  limit: number;
  minFiles: number;
  maxFiles: number;
  includeTests: boolean;
}

export interface RawDraftCommit {
  hash: string;
  parents: string[];
  subject: string;
  body: string;
}

export interface CommitDraftSummary {
  output: string;
  repo: string;
  commitsScanned: number;
  candidates: number;
  exclusions: TaskSuccessCommitDraftExclusions;
}

interface DraftGitRepository {
  root: string;
  objectFormat: 'sha1' | 'sha256';
}

const taskSuccessDir = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(taskSuccessDir, '..', '..');
const commitDraftOutputRoot = '/tmp';
const SOURCE_EXTENSIONS = new Set(DEFAULT_BENCHMARK_SOURCE_EXTENSIONS.map((ext) => ext.toLowerCase()));
const RECORD_SEP = '\x1e';
const FIELD_SEP = '\x1f';
const CONVENTIONAL_PREFIX =
  /^(build|chore|ci|docs?|feat|feature|fix|perf|refactor|revert|style|test)(\([^)]*\))?!?:\s*/i;
const FULL_GIT_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function parseArgs(argv: string[]): CommitDraftCliOptions {
  const options: CommitDraftCliOptions = {
    repo: projectRoot,
    output: join('/tmp', 'spacefolding-task-success-commit-drafts.json'),
    maxCommits: 200,
    limit: 50,
    minFiles: 1,
    maxFiles: 5,
    includeTests: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--repo') options.repo = readOptionValue(argv, i++, arg);
    else if (arg === '--output') options.output = readOptionValue(argv, i++, arg);
    else if (arg === '--max-commits') options.maxCommits = parsePositiveInt(readOptionValue(argv, i++, arg), 'max-commits');
    else if (arg === '--limit') options.limit = parsePositiveInt(readOptionValue(argv, i++, arg), 'limit');
    else if (arg === '--min-files') options.minFiles = parsePositiveInt(readOptionValue(argv, i++, arg), 'min-files');
    else if (arg === '--max-files') options.maxFiles = parsePositiveInt(readOptionValue(argv, i++, arg), 'max-files');
    else if (arg === '--include-tests') options.includeTests = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }

  if (options.minFiles > options.maxFiles) {
    throw new Error('--min-files must not exceed --max-files');
  }
  if (options.limit > options.maxCommits) {
    throw new Error('--limit must not exceed --max-commits');
  }
  validateCommitDraftOutputPath(options.output, options.repo);
  return options;
}

function readOptionValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
  return value;
}

function parsePositiveInt(value: string, name: string): number {
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`--${name} must be a positive integer`);
  }
  return parsed;
}

export function validateCommitDraftOutputPath(output: string, repositoryRoot: string = projectRoot): string {
  const resolvedOutput = resolve(output);
  const protectedRoots = new Set([
    realpathSync(projectRoot),
    realpathSync(resolve(repositoryRoot)),
  ]);
  const resolvedOutputParent = resolve(dirname(resolvedOutput));
  const realOutputParent = realpathIfExists(resolvedOutputParent);
  const realOutput = join(realOutputParent, basename(resolvedOutput));

  try {
    const outputStat = lstatSync(resolvedOutput);
    if (outputStat.isSymbolicLink()) {
      throw new Error(
        `Refusing to write task-success commit drafts through a symlink: ${output}. Use a regular output path under /tmp.`
      );
    }
    throw new Error(`Refusing to overwrite existing task-success commit drafts: ${output}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  if ([...protectedRoots].some((root) => isWithinDirectory(realOutput, root))) {
    throw new Error(
      `Refusing to write task-success commit drafts inside the repository being mined: ${output}. Use a separate output path under /tmp.`
    );
  }
  if (!isWithinDirectory(realOutput, realpathSync(commitDraftOutputRoot))) {
    throw new Error(
      `Refusing to write task-success commit drafts outside /tmp: ${output}. Use an output path under /tmp.`
    );
  }
  return realOutput;
}

function realpathIfExists(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return resolve(path);
    throw error;
  }
}

function isWithinDirectory(path: string, directory: string): boolean {
  const relativePath = relative(resolve(directory), resolve(path));
  return relativePath === ''
    || (!relativePath.startsWith('..') && !isAbsolute(relativePath));
}

export function buildCommitDraftDataset(
  options: CommitDraftCliOptions,
  injectedCommits?: RawDraftCommit[],
): { dataset: TaskSuccessCommitDraftDataset; summary: CommitDraftSummary } {
  const repository = inspectGitRepository(options.repo);
  const commits = injectedCommits ?? collectDraftCommits(repository.root, options);
  const exclusions = emptyExclusions();
  const candidates: TaskSuccessCommitDraft[] = [];
  let commitsScanned = 0;

  for (const commit of commits) {
    commitsScanned += 1;
    const parentRevision = selectParentRevision(commit, exclusions);
    if (parentRevision === null) continue;

    const query = buildDraftQuery(commit.subject, commit.body);
    if (query.length < 12) {
      exclusions['empty-query']++;
      continue;
    }

    const changedFiles = collectChangedFiles(repository.root, parentRevision, commit.hash);
    if (changedFiles.kind === 'unsupported') {
      exclusions[changedFiles.reason]++;
      continue;
    }

    const codeFiles = changedFiles.files
      .filter((file) => isCodeFile(file, options.includeTests))
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));

    if (codeFiles.length === 0) {
      exclusions['no-code-files']++;
      continue;
    }
    if (codeFiles.length < options.minFiles || codeFiles.length > options.maxFiles) {
      exclusions['size-out-of-range']++;
      continue;
    }
    if (messageNamesAnyFile(`${commit.subject}\n${commit.body}`, codeFiles)) {
      exclusions['named-file-leak']++;
      continue;
    }

    const patch = deriveGoldPatch(repository.root, parentRevision, commit.hash, codeFiles);
    if (patch.kind === 'unsupported') {
      exclusions[patch.reason]++;
      continue;
    }

    candidates.push({
      schemaVersion: TASK_SUCCESS_COMMIT_DRAFT_SCHEMA_VERSION,
      id: `D${String(candidates.length + 1).padStart(4, '0')}`,
      status: 'draft',
      repository: {
        path: repository.root,
        baseRevision: parentRevision,
        fixRevision: commit.hash,
      },
      task: {
        text: query,
        contamination: {
          mentionsTouchedFiles: false,
          includesGoldPatch: false,
          includesJudgeEvidence: false,
        },
      },
      goldPatch: patch.patch,
      wrongPatch: {
        kind: 'placeholder',
        reason: 'curator-must-provide-explicit-wrong-patch',
      },
      judge: {
        kind: 'placeholder',
        reason: 'curator-must-provide-deterministic-judge',
      },
      hiddenEvidence: {
        goldPatch: true,
        wrongPatch: true,
        judge: true,
        touchedHunks: true,
      },
      reproducibility: {
        source: 'commit-derived',
        sourceRevision: commit.hash,
        parentRevision,
        generator: TASK_SUCCESS_COMMIT_DRAFT_GENERATOR,
      },
    });

    if (candidates.length >= options.limit) break;
  }

  const dataset: TaskSuccessCommitDraftDataset = {
    schemaVersion: TASK_SUCCESS_COMMIT_DRAFT_SCHEMA_VERSION,
    kind: TASK_SUCCESS_COMMIT_DRAFT_KIND,
    repository: {
      path: repository.root,
      objectFormat: repository.objectFormat,
    },
    generator: {
      name: TASK_SUCCESS_COMMIT_DRAFT_GENERATOR,
      maxCommits: options.maxCommits,
      includeTests: options.includeTests,
      minFiles: options.minFiles,
      maxFiles: options.maxFiles,
      limit: options.limit,
    },
    exclusions,
    candidateCount: candidates.length,
    candidates,
  };
  parseTaskSuccessCommitDraftDataset(dataset, 'generated commit drafts');
  return {
    dataset,
    summary: {
      output: options.output,
      repo: repository.root,
      commitsScanned,
      candidates: candidates.length,
      exclusions,
    },
  };
}

function inspectGitRepository(repo: string): DraftGitRepository {
  const input = realpathSync(resolve(repo));
  const root = realpathSync(runGit(input, ['rev-parse', '--show-toplevel']).trim());
  if (root !== input) throw new Error(`Repository path must resolve to the exact Git top-level: ${root}`);
  const objectFormat = runGit(root, ['rev-parse', '--show-object-format=storage']).trim();
  if (objectFormat !== 'sha1' && objectFormat !== 'sha256') {
    throw new Error(`Unsupported Git object format: ${objectFormat}`);
  }
  return { root, objectFormat };
}

export function collectDraftCommits(repoDir: string, options: CommitDraftCliOptions): RawDraftCommit[] {
  const raw = runGit(repoDir, [
    'log',
    '--max-count',
    String(options.maxCommits),
    `--pretty=format:${RECORD_SEP}%H${FIELD_SEP}%P${FIELD_SEP}%s${FIELD_SEP}%b`,
  ]);
  const commits: RawDraftCommit[] = [];
  for (const record of raw.split(RECORD_SEP)) {
    if (record.trim().length === 0) continue;
    const firstSep = record.indexOf(FIELD_SEP);
    const secondSep = record.indexOf(FIELD_SEP, firstSep + 1);
    const thirdSep = record.indexOf(FIELD_SEP, secondSep + 1);
    if (firstSep === -1 || secondSep === -1 || thirdSep === -1) continue;
    const hash = record.slice(0, firstSep).trim();
    const parents = record.slice(firstSep + 1, secondSep).trim().split(/\s+/).filter(Boolean);
    const subject = record.slice(secondSep + 1, thirdSep).trim();
    const body = record.slice(thirdSep + 1).replace(/\s+$/, '');
    if (!FULL_GIT_OID.test(hash) || parents.some((parent) => !FULL_GIT_OID.test(parent))) continue;
    commits.push({ hash, parents, subject, body });
  }
  return commits;
}

function selectParentRevision(
  commit: RawDraftCommit,
  exclusions: TaskSuccessCommitDraftExclusions,
): string | null {
  if (commit.parents.length === 0) {
    exclusions['no-parent']++;
    return null;
  }
  if (commit.parents.length !== 1) {
    exclusions['merge-commit']++;
    return null;
  }
  return commit.parents[0];
}

function collectChangedFiles(
  repoDir: string,
  parentRevision: string,
  fixRevision: string,
): { kind: 'ok'; files: string[] } | { kind: 'unsupported'; reason: TaskSuccessCommitDraftExclusionReason } {
  const output = runGit(repoDir, [
    'diff',
    '--name-status',
    '-z',
    '--find-renames',
    '--find-copies',
    '--find-copies-harder',
    parentRevision,
    fixRevision,
    '--',
  ]);
  const records = output.split('\0').filter((record) => record.length > 0);
  const files: string[] = [];
  for (let index = 0; index < records.length;) {
    const status = records[index++];
    const code = status[0];
    if (code === 'R' || code === 'C') return { kind: 'unsupported', reason: 'unsupported-diff' };
    if (code === undefined || !'AMD'.includes(code)) return { kind: 'unsupported', reason: 'unsupported-diff' };
    const path = records[index++];
    if (!isSafeRepoRelativePath(path)) return { kind: 'unsupported', reason: 'unsafe-path' };
    files.push(path);
  }
  return { kind: 'ok', files: [...new Set(files)] };
}

function deriveGoldPatch(
  repoDir: string,
  parentRevision: string,
  fixRevision: string,
  files: string[],
): { kind: 'ok'; patch: TaskPatch } | { kind: 'unsupported'; reason: TaskSuccessCommitDraftExclusionReason } {
  const content = runGit(repoDir, [
    'diff',
    '--no-ext-diff',
    '--no-renames',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--unified=3',
    parentRevision,
    fixRevision,
    '--',
    ...files,
  ]);
  if (Buffer.byteLength(content, 'utf8') > TASK_SUCCESS_LIMITS.maxPatchBytes) {
    return { kind: 'unsupported', reason: 'oversized-patch' };
  }
  const parsed = parseDiffForDraft(content);
  if (parsed.kind === 'unsupported') return parsed;
  return {
    kind: 'ok',
    patch: {
      format: 'git-unified-diff',
      content,
      sha256: createHash('sha256').update(content).digest('hex'),
      touchedFiles: parsed.files,
      hunks: parsed.hunks,
    },
  };
}

function parseDiffForDraft(content: string):
  | { kind: 'ok'; files: string[]; hunks: TaskPatch['hunks'] }
  | { kind: 'unsupported'; reason: TaskSuccessCommitDraftExclusionReason } {
  try {
    const parsed = parseTaskSuccessDiffContent(content, 'candidate.goldPatch');
    return { kind: 'ok', files: parsed.files, hunks: parsed.hunks };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('unsafe')) return { kind: 'unsupported', reason: 'unsafe-path' };
    return { kind: 'unsupported', reason: 'unsupported-diff' };
  }
}

function isCodeFile(repoRelativePath: string, includeTests: boolean): boolean {
  if (!SOURCE_EXTENSIONS.has(extname(repoRelativePath).toLowerCase())) return false;
  if (!includeTests && isBenchmarkTestPath(repoRelativePath)) return false;
  return true;
}

export function buildDraftQuery(subject: string, body: string, maxLength = 320): string {
  const cleanSubject = subject.replace(CONVENTIONAL_PREFIX, '').trim();
  const firstParagraph = body
    .split(/\n\s*\n/)[0]
    ?.split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !isTrailerLine(line))
    .join(' ')
    .trim() ?? '';
  const joiner = /[.!?]$/.test(cleanSubject) ? ' ' : '. ';
  const combined = firstParagraph ? `${cleanSubject}${joiner}${firstParagraph}` : cleanSubject;
  const normalised = combined.replace(/\s+/g, ' ').trim();
  if (normalised.length <= maxLength) return normalised;
  return `${normalised.slice(0, maxLength).replace(/\s+\S*$/, '')}...`;
}

function isTrailerLine(line: string): boolean {
  if (/^(signed-off-by|co-authored-by|reviewed-by|acked-by|tested-by|cc|change-id):/i.test(line)) {
    return true;
  }
  if (/^(closes?|fixe?s?|fixed|resolves?|refs?|references?)\b\s*:?\s*#\d+/i.test(line)) {
    return true;
  }
  return /^cherry[- ]picked/i.test(line);
}

export function messageNamesFile(message: string, repoRelativePath: string): boolean {
  return textMentionsRepoRelativePath(message, repoRelativePath);
}

export function messageNamesAnyFile(message: string, repoRelativePaths: string[]): boolean {
  return repoRelativePaths.some((path) => messageNamesFile(message, path));
}

function emptyExclusions(): TaskSuccessCommitDraftExclusions {
  return Object.fromEntries(
    TASK_SUCCESS_COMMIT_DRAFT_EXCLUSION_REASONS.map((reason) => [reason, 0]),
  ) as TaskSuccessCommitDraftExclusions;
}

function runGit(repoDir: string, args: string[]): string {
  const executable = resolveGitExecutable();
  const scratch = realpathSync(tmpdir());
  const isolatedHome = join(scratch, 'spacefolding-task-success-git-no-home');
  const result = spawnSync(executable, ['-c', 'core.hooksPath=/dev/null', '-C', repoDir, ...args], {
    encoding: 'utf8',
    env: {
      PATH: dirname(executable),
      HOME: isolatedHome,
      XDG_CONFIG_HOME: isolatedHome,
      TMPDIR: scratch,
      TMP: scratch,
      TEMP: scratch,
      LANG: 'C',
      LC_ALL: 'C',
      TZ: 'UTC',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_PAGER: 'cat',
      PAGER: 'cat',
      GIT_EDITOR: 'true',
      GIT_SEQUENCE_EDITOR: 'true',
    },
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error && (result.error as NodeJS.ErrnoException).code !== 'EPERM') {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `Git command failed (${result.status ?? result.signal ?? 'unknown'}): git ${args.join(' ')}`
      + (result.stderr.trim() ? `\n${result.stderr.trim()}` : ''),
    );
  }
  return result.stdout;
}

export function writeCommitDraftDataset(options: CommitDraftCliOptions): CommitDraftSummary {
  validateCommitDraftOutputPath(options.output, options.repo);
  const { dataset, summary } = buildCommitDraftDataset(options);
  const bytes = `${JSON.stringify(dataset, null, 2)}\n`;
  if (Buffer.byteLength(bytes, 'utf8') > TASK_SUCCESS_LIMITS.maxDatasetBytes) {
    throw new Error(
      `Task-success commit draft dataset exceeds ${TASK_SUCCESS_LIMITS.maxDatasetBytes} bytes; lower --limit`,
    );
  }
  // Re-resolve after history traversal so a long-running generation cannot use
  // a parent-directory symlink that changed after the initial validation.
  const outputPath = validateCommitDraftOutputPath(options.output, options.repo);
  writeFileSync(outputPath, bytes, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  return summary;
}

function isMainModule(): boolean {
  return process.argv[1] !== undefined
    && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
}

if (isMainModule()) {
  try {
    const summary = writeCommitDraftDataset(parseArgs(process.argv.slice(2)));
    console.log(JSON.stringify(summary, null, 2));
  } catch (error) {
    console.error('Task-success commit draft generation failed:', error);
    process.exit(1);
  }
}
