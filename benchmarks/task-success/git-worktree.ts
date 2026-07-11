import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import { TextDecoder } from 'node:util';
import { isSafeRepoRelativePath, TASK_SUCCESS_LIMITS } from './schema.js';
import type { TaskPatch } from './types.js';

export type GitObjectFormat = 'sha1' | 'sha256';

export interface InspectedRepository {
  root: string;
  revision: string;
  objectFormat: GitObjectFormat;
  indexPath: string;
  commonGitDir: string;
}

export interface LiveCheckoutFingerprint {
  headOid: string;
  indexPath: string;
  indexSha256: string;
  entries: number;
  entriesSha256: string;
  digest: string;
}

export interface AppliedControlPatch {
  sha256: string;
  modifiedPaths: string[];
}

interface GitContext {
  executable: string;
  scratchRoot: string;
  env: NodeJS.ProcessEnv;
}

interface GitCommandResult {
  exitCode: number;
  stdout: Buffer;
  stderr: Buffer;
}

interface GitCommandOptions {
  stdin?: string | Uint8Array;
  allowedExitCodes?: readonly number[];
  timeoutMs?: number;
  maxStdoutBytes?: number;
  maxStderrBytes?: number;
}

const FULL_GIT_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SHA256 = /^[0-9a-f]{64}$/;
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const GIT_TIMEOUT_MS = 30_000;
const GIT_STDOUT_LIMIT = 64 * 1024 * 1024;
const GIT_STDERR_LIMIT = 1024 * 1024;
const activeDisposableWorktrees = new Set<string>();

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isWithin(target: string, root: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function createPrivateTempRoot(prefix: string): string {
  const realTemp = realpathSync(tmpdir());
  const root = mkdtempSync(join(realTemp, prefix));
  chmodSync(root, 0o700);
  return root;
}

/** Resolve Git from the runner's parent PATH. Task data never enters this lookup. */
export function resolveGitExecutable(): string {
  const pathValue = process.env.PATH;
  if (!pathValue) throw new Error('Unable to resolve Git: parent PATH is empty');
  const executableNames = process.platform === 'win32' ? ['git.exe'] : ['git'];

  for (const directory of pathValue.split(delimiter)) {
    if (!directory || !isAbsolute(directory)) continue;
    for (const name of executableNames) {
      const candidate = join(directory, name);
      try {
        accessSync(candidate, fsConstants.X_OK);
        const canonical = realpathSync(candidate);
        if (statSync(canonical).isFile() && isAbsolute(canonical)) return canonical;
      } catch {
        // Continue searching the runner-owned parent PATH.
      }
    }
  }
  throw new Error('Unable to resolve an executable Git binary from parent PATH');
}

/** Return the exact runner-owned Git runtime identity without consulting task data. */
export function getGitRuntimeVersion(): Promise<string> {
  return withGitContext(async (context) => {
    const version = textOutput(await runGit(context, ['--version']), 'Git version');
    if (!/^git version [0-9]+(?:\.[0-9]+)+(?:[.A-Za-z0-9+-]*)?$/.test(version)) {
      throw new Error('Git returned an unsupported version identity');
    }
    return version;
  });
}

function createGitContext(existingRoot?: string): GitContext {
  const scratchRoot = existingRoot ?? createPrivateTempRoot('spacefolding-git-context-');
  const home = join(scratchRoot, 'git-home');
  if (!existsSync(home)) mkdirSync(home, { mode: 0o700 });
  const executable = resolveGitExecutable();
  const env: NodeJS.ProcessEnv = Object.freeze({
    PATH: dirname(executable),
    HOME: home,
    XDG_CONFIG_HOME: home,
    TMPDIR: scratchRoot,
    TMP: scratchRoot,
    TEMP: scratchRoot,
    LANG: 'C',
    LC_ALL: 'C',
    TZ: 'UTC',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    PAGER: 'cat',
    GIT_EDITOR: 'true',
    GIT_SEQUENCE_EDITOR: 'true',
  });
  return { executable, scratchRoot, env };
}

async function withGitContext<T>(callback: (context: GitContext) => Promise<T>): Promise<T> {
  const context = createGitContext();
  try {
    return await callback(context);
  } finally {
    rmSync(context.scratchRoot, { recursive: true, force: true });
  }
}

function signalGit(child: ChildProcessWithoutNullStreams): void {
  if (child.pid === undefined) return;
  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, 'SIGKILL');
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // The process can exit between the timeout/output check and kill.
  }
}

function runGit(
  context: GitContext,
  args: readonly string[],
  options: GitCommandOptions = {},
): Promise<GitCommandResult> {
  const allowedExitCodes = options.allowedExitCodes ?? [0];
  const timeoutMs = options.timeoutMs ?? GIT_TIMEOUT_MS;
  const maxStdoutBytes = options.maxStdoutBytes ?? GIT_STDOUT_LIMIT;
  const maxStderrBytes = options.maxStderrBytes ?? GIT_STDERR_LIMIT;
  const gitArgs = ['-c', 'core.hooksPath=/dev/null', ...args];

  return new Promise((resolveResult, rejectResult) => {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(context.executable, gitArgs, {
        cwd: context.scratchRoot,
        env: context.env,
        shell: false,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      rejectResult(new Error(`Git spawn failed: ${errorMessage(error)}`));
      return;
    }

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let failure: Error | undefined;
    let settled = false;

    const failAndKill = (message: string) => {
      failure ??= new Error(message);
      signalGit(child);
    };
    const onStdout = (chunk: Buffer) => {
      if (failure) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxStdoutBytes) {
        failAndKill(`Git stdout exceeded ${maxStdoutBytes} bytes`);
        return;
      }
      stdout.push(chunk);
    };
    const onStderr = (chunk: Buffer) => {
      if (failure) return;
      stderrBytes += chunk.length;
      if (stderrBytes > maxStderrBytes) {
        failAndKill(`Git stderr exceeded ${maxStderrBytes} bytes`);
        return;
      }
      stderr.push(chunk);
    };
    const onError = (error: Error) => {
      failure ??= new Error(`Git process error: ${error.message}`);
    };
    const onStreamError = (error: Error) => failAndKill(`Git stream error: ${error.message}`);
    const onStdinError = () => {
      // Git can close stdin after a parse/check failure; close is authoritative.
    };

    const timeout = setTimeout(() => failAndKill(`Git command timed out after ${timeoutMs}ms`), timeoutMs);
    const finish = (exitCode: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      child.stdout.off('data', onStdout);
      child.stderr.off('data', onStderr);
      child.stdout.off('error', onStreamError);
      child.stderr.off('error', onStreamError);
      child.stdin.off('error', onStdinError);
      child.off('error', onError);

      const stdoutBuffer = Buffer.concat(stdout, stdoutBytes);
      const stderrBuffer = Buffer.concat(stderr, stderrBytes);
      if (failure) {
        rejectResult(failure);
        return;
      }
      if (exitCode === null || !allowedExitCodes.includes(exitCode)) {
        const detail = stderrBuffer.toString('utf8').trim().slice(0, 2_000);
        rejectResult(new Error(
          `Git command failed (${signal ?? exitCode ?? 'unknown'}): git ${gitArgs.join(' ')}`
          + (detail ? `\n${detail}` : ''),
        ));
        return;
      }
      resolveResult({ exitCode, stdout: stdoutBuffer, stderr: stderrBuffer });
    };

    child.stdout.on('data', onStdout);
    child.stderr.on('data', onStderr);
    child.stdout.on('error', onStreamError);
    child.stderr.on('error', onStreamError);
    child.stdin.on('error', onStdinError);
    child.once('error', onError);
    child.once('close', finish);

    try {
      if (options.stdin === undefined) child.stdin.end();
      else child.stdin.end(options.stdin);
    } catch {
      // close/error handlers provide the structured failure.
    }
  });
}

function decodeUtf8(buffer: Buffer, label: string): string {
  try {
    return UTF8.decode(buffer);
  } catch {
    throw new Error(`${label} contains a non-UTF-8 path; schema v1 does not support this repository shape`);
  }
}

function textOutput(result: GitCommandResult, label: string): string {
  return decodeUtf8(result.stdout, label).trim();
}

function splitNul(buffer: Buffer, label: string): string[] {
  const records: string[] = [];
  let start = 0;
  for (let index = 0; index < buffer.length; index++) {
    if (buffer[index] !== 0) continue;
    if (index > start) records.push(decodeUtf8(buffer.subarray(start, index), label));
    start = index + 1;
  }
  if (start !== buffer.length) throw new Error(`${label} was not NUL-terminated`);
  return records;
}

function parseStageRecords(buffer: Buffer, label: string): Map<string, string> {
  const modes = new Map<string, string>();
  for (const record of splitNul(buffer, label)) {
    const tab = record.indexOf('\t');
    const metadata = tab >= 0 ? record.slice(0, tab).split(' ') : [];
    const path = tab >= 0 ? record.slice(tab + 1) : '';
    if (metadata.length !== 3 || !path) throw new Error(`${label} contains an invalid index record`);
    const [mode, , stage] = metadata;
    if (stage !== '0') throw new Error(`${label} contains an unresolved index stage for ${path}`);
    if (modes.has(path)) throw new Error(`${label} contains duplicate index records for ${path}`);
    modes.set(path, mode);
  }
  return modes;
}

function assertSupportedRevisionTree(buffer: Buffer, label: string): void {
  for (const record of splitNul(buffer, label)) {
    const tab = record.indexOf('\t');
    const metadata = tab >= 0 ? record.slice(0, tab).split(' ') : [];
    const path = tab >= 0 ? record.slice(tab + 1) : '';
    if (metadata.length !== 3 || !path) throw new Error(`${label} contains an invalid tree record`);
    const [mode] = metadata;
    if (mode === '160000') throw new Error('Declared revision contains a submodule/gitlink');
    if (path === '.gitmodules') throw new Error('Declared revision contains .gitmodules');
  }
}

async function inspectWithContext(
  context: GitContext,
  inputPath: string,
  declaredRevision: string,
): Promise<InspectedRepository> {
  if (!isAbsolute(inputPath)) throw new Error('Repository path must be absolute');
  if (!FULL_GIT_OID.test(declaredRevision)) {
    throw new Error('Declared revision must be a full lowercase Git object ID');
  }
  const canonicalInput = realpathSync(inputPath);
  if (!lstatSync(canonicalInput).isDirectory()) throw new Error('Repository path must be a directory');

  const topLevel = realpathSync(textOutput(await runGit(context, [
    '-C', canonicalInput,
    'rev-parse', '--show-toplevel',
  ]), 'Git top-level'));
  if (topLevel !== canonicalInput) {
    throw new Error(`Repository path must resolve to the exact Git top-level: ${topLevel}`);
  }

  const isBare = textOutput(await runGit(context, [
    '-C', topLevel,
    'rev-parse', '--is-bare-repository',
  ]), 'Git repository shape');
  const insideWorktree = textOutput(await runGit(context, [
    '-C', topLevel,
    'rev-parse', '--is-inside-work-tree',
  ]), 'Git repository shape');
  if (isBare !== 'false' || insideWorktree !== 'true') {
    throw new Error('Bare repositories and repositories without a working tree are unsupported');
  }

  const objectFormatText = textOutput(await runGit(context, [
    '-C', topLevel,
    'rev-parse', '--show-object-format=storage',
  ]), 'Git object format');
  if (objectFormatText !== 'sha1' && objectFormatText !== 'sha256') {
    throw new Error(`Unsupported Git object format: ${objectFormatText}`);
  }
  const objectFormat: GitObjectFormat = objectFormatText;
  const expectedLength = objectFormat === 'sha1' ? 40 : 64;
  if (declaredRevision.length !== expectedLength) {
    throw new Error(`Declared revision length does not match ${objectFormat}`);
  }

  const resolvedRevision = textOutput(await runGit(context, [
    '-C', topLevel,
    'rev-parse', '--verify', '--end-of-options', `${declaredRevision}^{commit}`,
  ]), 'Git revision');
  if (resolvedRevision !== declaredRevision) {
    throw new Error('Declared revision must identify the exact commit object, not a tag or alias');
  }
  const revisionTree = await runGit(context, [
    '-C', topLevel,
    'ls-tree', '-r', '-z', declaredRevision,
  ]);
  assertSupportedRevisionTree(revisionTree.stdout, 'Declared Git revision');

  const sparse = await runGit(context, [
    '-C', topLevel,
    'config', '--bool', '--get', 'core.sparseCheckout',
  ], { allowedExitCodes: [0, 1] });
  if (sparse.exitCode === 0 && textOutput(sparse, 'Git sparse-checkout config') === 'true') {
    throw new Error('Sparse checkouts are unsupported');
  }

  const stages = await runGit(context, ['-C', topLevel, 'ls-files', '--stage', '-z']);
  const stageModes = parseStageRecords(stages.stdout, 'Git index');
  if ([...stageModes.values()].some((mode) => mode === '160000')) {
    throw new Error('Repositories containing submodules/gitlinks are unsupported');
  }
  const gitmodules = await runGit(context, [
    '-C', topLevel,
    'ls-files', '--error-unmatch', '--', '.gitmodules',
  ], { allowedExitCodes: [0, 1] });
  if (gitmodules.exitCode === 0) throw new Error('Repositories containing .gitmodules are unsupported');

  const operationMarkers = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-apply', 'rebase-merge'];
  for (const marker of operationMarkers) {
    const markerPath = textOutput(await runGit(context, [
      '-C', topLevel,
      'rev-parse', '--path-format=absolute', '--git-path', marker,
    ]), `Git ${marker} path`);
    if (existsSync(markerPath)) throw new Error(`Repository operation in progress is unsupported: ${marker}`);
  }

  const indexPath = textOutput(await runGit(context, [
    '-C', topLevel,
    'rev-parse', '--path-format=absolute', '--git-path', 'index',
  ]), 'Git index path');
  if (!existsSync(indexPath) || !lstatSync(indexPath).isFile()) {
    throw new Error('Repository must have a readable regular Git index file');
  }
  const commonGitDir = realpathSync(textOutput(await runGit(context, [
    '-C', topLevel,
    'rev-parse', '--path-format=absolute', '--git-common-dir',
  ]), 'Git common directory'));
  const shallowPath = textOutput(await runGit(context, [
    '-C', topLevel,
    'rev-parse', '--path-format=absolute', '--git-path', 'shallow',
  ]), 'Git shallow path');
  if (existsSync(shallowPath)) throw new Error('Shallow repositories are unsupported');
  const alternatesPath = join(commonGitDir, 'objects', 'info', 'alternates');
  if (existsSync(alternatesPath)) throw new Error('Repositories with object alternates are unsupported');
  const partialClone = await runGit(context, [
    '-C', topLevel,
    'config', '--local', '--get-regexp', '^(extensions\\.partialclone|remote\\..*\\.promisor)$',
  ], { allowedExitCodes: [0, 1] });
  if (partialClone.exitCode === 0) throw new Error('Partial-clone repositories are unsupported');

  // Fingerprinting requires a concrete live HEAD even when the declared base is older.
  const head = textOutput(await runGit(context, [
    '-C', topLevel,
    'rev-parse', '--verify', 'HEAD',
  ]), 'Git HEAD');
  if (!FULL_GIT_OID.test(head) || head.length !== expectedLength) {
    throw new Error('Repository HEAD is not a supported full object ID');
  }

  return { root: topLevel, revision: declaredRevision, objectFormat, indexPath, commonGitDir };
}

export function inspectRepository(
  inputPath: string,
  declaredRevision: string,
): Promise<InspectedRepository> {
  return withGitContext((context) => inspectWithContext(context, inputPath, declaredRevision));
}

function hashFile(path: string): Promise<string> {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', rejectHash);
    stream.once('end', () => resolveHash(hash.digest('hex')));
  });
}

function safeListedPath(root: string, path: string): string {
  if (!path || isAbsolute(path) || path.includes('\0') || path.split('/').includes('..')) {
    throw new Error(`Git listed an unsafe path: ${path}`);
  }
  const absolute = resolve(root, path);
  if (!isWithin(absolute, root)) throw new Error(`Git listed a path outside the checkout: ${path}`);
  return absolute;
}

async function fingerprintWithContext(
  context: GitContext,
  repository: InspectedRepository,
): Promise<LiveCheckoutFingerprint> {
  const headOid = textOutput(await runGit(context, [
    '-C', repository.root,
    'rev-parse', '--verify', 'HEAD',
  ]), 'Git HEAD');
  const actualIndexPath = textOutput(await runGit(context, [
    '-C', repository.root,
    'rev-parse', '--path-format=absolute', '--git-path', 'index',
  ]), 'Git index path');
  if (actualIndexPath !== repository.indexPath) throw new Error('Git index path changed during execution');
  const indexBefore = lstatSync(actualIndexPath);
  if (!indexBefore.isFile()) throw new Error('Git index must remain a regular file');
  const indexSha256 = await hashFile(actualIndexPath);
  const indexAfter = lstatSync(actualIndexPath);
  if (
    !indexAfter.isFile()
    || indexBefore.dev !== indexAfter.dev
    || indexBefore.ino !== indexAfter.ino
    || indexBefore.size !== indexAfter.size
    || indexBefore.mtimeMs !== indexAfter.mtimeMs
    || indexBefore.mode !== indexAfter.mode
  ) {
    throw new Error('Git index changed while fingerprinting');
  }

  const stageResult = await runGit(context, ['-C', repository.root, 'ls-files', '--stage', '-z']);
  const stageModes = parseStageRecords(stageResult.stdout, 'Git index');
  const listed = await runGit(context, [
    '-C', repository.root,
    'ls-files', '--cached', '--others', '--exclude-standard', '-z',
  ]);
  const paths = splitNul(listed.stdout, 'Git checkout paths').sort((a, b) =>
    Buffer.compare(Buffer.from(a), Buffer.from(b))
  );
  if (new Set(paths).size !== paths.length) throw new Error('Git checkout path list contains duplicates');

  const entriesHash = createHash('sha256');
  for (const path of paths) {
    const absolute = safeListedPath(repository.root, path);
    const indexMode = stageModes.get(path) ?? null;
    try {
      const before = lstatSync(absolute);
      const fsMode = (before.mode & 0o777777).toString(8);
      if (before.isFile()) {
        const contentSha256 = await hashFile(absolute);
        const after = lstatSync(absolute);
        if (
          !after.isFile()
          || before.dev !== after.dev
          || before.ino !== after.ino
          || before.size !== after.size
          || before.mtimeMs !== after.mtimeMs
          || before.mode !== after.mode
        ) {
          throw new Error(`Live file changed while fingerprinting: ${path}`);
        }
        entriesHash.update(`${JSON.stringify({
          path,
          type: 'file',
          indexMode,
          fsMode,
          contentSha256,
        })}\n`);
      } else if (before.isSymbolicLink()) {
        const target = readlinkSync(absolute, { encoding: 'buffer' });
        const after = lstatSync(absolute);
        if (!after.isSymbolicLink() || before.ino !== after.ino || before.mtimeMs !== after.mtimeMs) {
          throw new Error(`Live symlink changed while fingerprinting: ${path}`);
        }
        entriesHash.update(`${JSON.stringify({
          path,
          type: 'symlink',
          indexMode,
          fsMode,
          target: target.toString('base64'),
        })}\n`);
      } else {
        throw new Error(`Unsupported live checkout path type: ${path}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      entriesHash.update(`${JSON.stringify({
        path,
        type: 'missing',
        indexMode,
        fsMode: null,
      })}\n`);
    }
  }

  const entriesSha256 = entriesHash.digest('hex');
  const digest = createHash('sha256').update(JSON.stringify({
    headOid,
    indexSha256,
    entries: paths.length,
    entriesSha256,
  })).digest('hex');
  return {
    headOid,
    indexPath: actualIndexPath,
    indexSha256,
    entries: paths.length,
    entriesSha256,
    digest,
  };
}

export function captureLiveFingerprint(
  repository: InspectedRepository,
): Promise<LiveCheckoutFingerprint> {
  return withGitContext((context) => fingerprintWithContext(context, repository));
}

function throwCollectedErrors(errors: unknown[]): never {
  if (errors.length === 1) throw errors[0];
  throw new AggregateError(errors, 'Disposable Git worktree failed multiple invariants');
}

function requireActiveDisposableWorktree(worktreePath: string): string {
  let canonical: string;
  try {
    if (!isAbsolute(worktreePath) || resolve(worktreePath) !== worktreePath) {
      throw new Error('path is not absolute and normalized');
    }
    canonical = realpathSync(worktreePath);
  } catch {
    throw new Error('Path is not an active runner-owned disposable worktree');
  }
  if (!activeDisposableWorktrees.has(canonical)) {
    throw new Error('Path is not an active runner-owned disposable worktree');
  }
  return canonical;
}

/**
 * Resolve a runner-created checkout only while its disposable-clone callback
 * is active. Consumers receive no mutation authority beyond the path itself;
 * the registry remains module-private and is revoked before clone cleanup.
 */
export function resolveActiveDisposableWorktree(worktreePath: string): string {
  return requireActiveDisposableWorktree(worktreePath);
}

export async function withDisposableWorktree<T>(
  repository: InspectedRepository,
  callback: (worktreePath: string) => Promise<T> | T,
): Promise<T> {
  const inspected = await inspectRepository(repository.root, repository.revision);
  const before = await captureLiveFingerprint(inspected);
  const scratchRoot = createPrivateTempRoot('spacefolding-task-success-worktree-');
  const context = createGitContext(scratchRoot);
  const worktreePath = join(scratchRoot, 'worktree');
  const errors: unknown[] = [];
  let result: T | undefined;
  let activePath: string | undefined;

  try {
    await runGit(context, [
      'clone', '--quiet', '--no-hardlinks', '--no-checkout', '--', inspected.root, worktreePath,
    ]);
    const canonicalWorktree = realpathSync(worktreePath);
    if (!isWithin(canonicalWorktree, scratchRoot)) {
      throw new Error('Disposable worktree resolved outside its private temporary root');
    }
    const cloneGitDirPath = join(canonicalWorktree, '.git');
    const cloneGitDirStat = lstatSync(cloneGitDirPath);
    if (!cloneGitDirStat.isDirectory() || cloneGitDirStat.isSymbolicLink()) {
      throw new Error('Disposable clone must have an independent regular Git directory');
    }
    const cloneGitDir = realpathSync(cloneGitDirPath);
    if (!isWithin(cloneGitDir, scratchRoot)) {
      throw new Error('Disposable clone Git directory resolved outside its private temporary root');
    }
    if (existsSync(join(cloneGitDir, 'objects', 'info', 'alternates'))) {
      throw new Error('Disposable clone must not borrow objects through alternates');
    }
    if (existsSync(join(cloneGitDir, 'shallow'))) {
      throw new Error('Disposable clone must not be shallow');
    }
    await runGit(context, ['-C', canonicalWorktree, 'remote', 'remove', 'origin']);
    await runGit(context, [
      '-C', canonicalWorktree,
      'checkout', '--quiet', '--detach', '--force', inspected.revision,
    ]);
    const cloneHead = textOutput(await runGit(context, [
      '-C', canonicalWorktree,
      'rev-parse', '--verify', 'HEAD',
    ]), 'Disposable clone HEAD');
    if (cloneHead !== inspected.revision) {
      throw new Error('Disposable clone did not check out the exact declared revision');
    }
    activeDisposableWorktrees.add(canonicalWorktree);
    activePath = canonicalWorktree;
    result = await callback(canonicalWorktree);
  } catch (error) {
    errors.push(error);
  } finally {
    if (activePath) activeDisposableWorktrees.delete(activePath);
    try {
      rmSync(scratchRoot, { recursive: true, force: true });
    } catch (error) {
      errors.push(new Error(`Disposable worktree scratch cleanup failed: ${errorMessage(error)}`));
    }

    try {
      const after = await captureLiveFingerprint(inspected);
      if (before.digest !== after.digest) {
        errors.push(new Error(
          `Live checkout changed during disposable execution: before=${before.digest} after=${after.digest}`,
        ));
      }
    } catch (error) {
      errors.push(new Error(`Unable to verify live checkout after execution: ${errorMessage(error)}`));
    }
  }

  if (errors.length > 0) throwCollectedErrors(errors);
  return result as T;
}

function parsePatchPaths(content: string): string[] {
  const paths: string[] = [];
  let currentPath: string | undefined;
  if (/^(?:GIT binary patch|Binary files )/m.test(content)) {
    throw new Error('Control patch must not contain binary changes');
  }
  if (/^(?:rename|copy) (?:from|to) /m.test(content)) {
    throw new Error('Control patch must not contain rename or copy metadata');
  }
  if (/^(?:old mode|new mode) /m.test(content)) {
    throw new Error('Control patch must not contain mode changes');
  }
  for (const match of content.matchAll(/^(?:new|deleted) file mode (\S+)$/gm)) {
    if (match[1] !== '100644' && match[1] !== '100755') {
      throw new Error(`Control patch has an unsupported file mode: ${match[1]}`);
    }
  }

  for (const line of content.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const match = /^diff --git a\/(\S+) b\/(\S+)$/.exec(line);
      if (!match || match[1] !== match[2] || !isSafeRepoRelativePath(match[1])) {
        throw new Error(`Control patch has an unsafe or unsupported diff header: ${line}`);
      }
      currentPath = match[1];
      if (currentPath.toLowerCase() === '.git' || currentPath.toLowerCase().startsWith('.git/')) {
        throw new Error('Control patch must not modify .git');
      }
      paths.push(currentPath);
      continue;
    }
    if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      const side = line.slice(4).split('\t', 1)[0];
      if (side === '/dev/null') continue;
      const prefix = line.startsWith('--- ') ? 'a/' : 'b/';
      const path = side.startsWith(prefix) ? side.slice(2) : '';
      if (!currentPath || path !== currentPath || !isSafeRepoRelativePath(path)) {
        throw new Error(`Control patch has an unsafe or mismatched file header: ${line}`);
      }
    }
  }
  if (paths.length === 0) throw new Error('Control patch must contain at least one Git diff');
  if (new Set(paths).size !== paths.length) throw new Error('Control patch must not repeat a diff path');
  return paths;
}

function samePathSet(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((path) => right.includes(path));
}

function assertNoSymlinkComponents(worktreePath: string, path: string): void {
  let current = worktreePath;
  for (const segment of path.split('/')) {
    current = join(current, segment);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) throw new Error(`Control patch path traverses a symlink: ${path}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }
}

async function assertRegularIndexPath(
  context: GitContext,
  worktreePath: string,
  path: string,
): Promise<void> {
  const result = await runGit(context, [
    '-C', worktreePath,
    'ls-files', '--stage', '-z', '--', path,
  ]);
  const modes = parseStageRecords(result.stdout, `Git index path ${path}`);
  const mode = modes.get(path);
  if (mode === '120000' || mode === '160000') {
    throw new Error(`Control patch must not modify a symlink or submodule: ${path}`);
  }
}

async function collectChangesWithContext(
  context: GitContext,
  worktreePath: string,
): Promise<string[]> {
  const canonical = realpathSync(worktreePath);
  const topLevel = realpathSync(textOutput(await runGit(context, [
    '-C', canonical,
    'rev-parse', '--show-toplevel',
  ]), 'Disposable worktree top-level'));
  if (topLevel !== canonical) throw new Error('Path must be the exact disposable worktree top-level');

  const unstaged = await runGit(context, [
    '-C', canonical,
    'diff', '--name-only', '-z', '--no-ext-diff', '--no-renames', 'HEAD', '--',
  ]);
  const staged = await runGit(context, [
    '-C', canonical,
    'diff', '--cached', '--name-only', '-z', '--no-ext-diff', '--no-renames', 'HEAD', '--',
  ]);
  const untracked = await runGit(context, [
    '-C', canonical,
    'ls-files', '--others', '--exclude-standard', '-z',
  ]);
  const paths = [
    ...splitNul(unstaged.stdout, 'Git unstaged changes'),
    ...splitNul(staged.stdout, 'Git staged changes'),
    ...splitNul(untracked.stdout, 'Git untracked changes'),
  ];
  const unique = [...new Set(paths)].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  for (const path of unique) {
    if (!isSafeRepoRelativePath(path)) throw new Error(`Disposable worktree contains an unsafe changed path: ${path}`);
  }
  return unique;
}

export async function collectWorktreeChanges(worktreePath: string): Promise<string[]> {
  const canonicalWorktree = requireActiveDisposableWorktree(worktreePath);
  return withGitContext((context) => collectChangesWithContext(context, canonicalWorktree));
}

export async function applyControlPatch(
  worktreePath: string,
  patch: TaskPatch,
): Promise<AppliedControlPatch> {
  const canonicalWorktree = requireActiveDisposableWorktree(worktreePath);
  if (patch.format !== 'git-unified-diff') throw new Error('Control patch format must be git-unified-diff');
  if (Buffer.byteLength(patch.content) > TASK_SUCCESS_LIMITS.maxPatchBytes) {
    throw new Error(`Control patch exceeds ${TASK_SUCCESS_LIMITS.maxPatchBytes} bytes`);
  }
  if (!SHA256.test(patch.sha256)) throw new Error('Control patch SHA-256 must be lowercase hexadecimal');
  const actualSha256 = createHash('sha256').update(patch.content).digest('hex');
  if (actualSha256 !== patch.sha256) throw new Error('Control patch SHA-256 does not match content');
  if (patch.touchedFiles.length === 0 || new Set(patch.touchedFiles).size !== patch.touchedFiles.length) {
    throw new Error('Control patch touchedFiles must be non-empty and unique');
  }
  for (const path of patch.touchedFiles) {
    if (path.toLowerCase() === '.git' || path.toLowerCase().startsWith('.git/')) {
      throw new Error('Control patch must not modify .git');
    }
    if (!isSafeRepoRelativePath(path)) throw new Error(`Control patch declares an unsafe path: ${path}`);
  }
  const parsedPaths = parsePatchPaths(patch.content);
  if (!samePathSet(patch.touchedFiles, parsedPaths)) {
    throw new Error('Control patch touchedFiles must exactly match diff paths');
  }

  return withGitContext(async (context) => {
    for (const path of patch.touchedFiles) {
      assertNoSymlinkComponents(canonicalWorktree, path);
      await assertRegularIndexPath(context, canonicalWorktree, path);
    }

    await runGit(context, [
      '-C', canonicalWorktree,
      'apply', '--check', '--whitespace=error-all', '-',
    ], {
      stdin: patch.content,
      maxStdoutBytes: 1024 * 1024,
    });
    await runGit(context, [
      '-C', canonicalWorktree,
      'apply', '--whitespace=error-all', '-',
    ], {
      stdin: patch.content,
      maxStdoutBytes: 1024 * 1024,
    });

    const modifiedPaths = await collectChangesWithContext(context, canonicalWorktree);
    if (!samePathSet(modifiedPaths, patch.touchedFiles)) {
      throw new Error(
        `Applied control patch changed unexpected paths: declared=${patch.touchedFiles.join(',')} actual=${modifiedPaths.join(',')}`,
      );
    }
    return { sha256: actualSha256, modifiedPaths };
  });
}

export async function assertNoOpWorktree(worktreePath: string): Promise<void> {
  const changes = await collectWorktreeChanges(worktreePath);
  if (changes.length > 0) {
    throw new Error(`No-op worktree contains changes: ${changes.join(', ')}`);
  }
}
