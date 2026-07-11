import { createHash, type Hash } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  type BigIntStats,
} from 'node:fs';
import { join } from 'node:path';
import { TextDecoder } from 'node:util';
import { resolveActiveDisposableWorktree } from './git-worktree.js';

export const CHECKOUT_SNAPSHOT_POLICY_VERSION = 'checkout-fs-v1' as const;

/** Runner-owned resource bounds. Task data cannot relax these limits. */
export const CHECKOUT_SNAPSHOT_LIMITS = Object.freeze({
  maxEntries: 100_000,
  maxDepth: 256,
  maxRelativePathBytes: 4_096,
  maxFileBytes: 64 * 1024 * 1024,
  maxTotalFileBytes: 1024 * 1024 * 1024,
  maxSymlinkTargetBytes: 16 * 1024,
} as const);

export type CheckoutSnapshotErrorCode =
  | 'checkout-inactive'
  | 'depth-limit'
  | 'entry-limit'
  | 'file-limit'
  | 'git-metadata-invalid'
  | 'io-error'
  | 'nofollow-unsupported'
  | 'path-limit'
  | 'special-file'
  | 'symlink-target-limit'
  | 'total-limit'
  | 'unsafe-name'
  | 'filesystem-race';

export class CheckoutSnapshotError extends Error {
  readonly code: CheckoutSnapshotErrorCode;
  readonly relativePath: string | null;

  constructor(code: CheckoutSnapshotErrorCode, message: string, relativePath: string | null = null) {
    super(relativePath === null ? message : `${message}: ${JSON.stringify(relativePath)}`);
    this.name = 'CheckoutSnapshotError';
    this.code = code;
    this.relativePath = relativePath;
  }
}

export interface CheckoutSnapshot {
  policyVersion: typeof CHECKOUT_SNAPSHOT_POLICY_VERSION;
  entries: number;
  regularFiles: number;
  directories: number;
  symlinks: number;
  logicalBytes: number;
  semanticSha256: string;
  mutationSha256: string;
  excludedTopLevelGit: true;
}

type EntryKind = 'directory' | 'file' | 'symlink';

interface InventoryEntry {
  absolutePath: string;
  relativePath: string;
  kind: EntryKind;
  stat: BigIntStats;
}

interface DirectoryInventory {
  absolutePath: string;
  relativePath: string;
  stat: BigIntStats;
  childNamesSha256: string;
  childCount: number;
  excludeTopLevelGit: boolean;
}

interface Inventory {
  entries: InventoryEntry[];
  directories: DirectoryInventory[];
  rootStat: BigIntStats;
  gitStat: BigIntStats;
  regularFiles: number;
  directoryCount: number;
  symlinks: number;
  logicalBytes: number;
}

interface DecodedName {
  bytes: Buffer;
  text: string;
}

const UTF8 = new TextDecoder('utf-8', { fatal: true });
const TOP_LEVEL_GIT = Buffer.from('.git', 'utf8');
const BUFFER_SIZE = 64 * 1024;

function displayPath(relativePath: string): string {
  return relativePath === '' ? '<checkout>' : relativePath;
}

function filesystemError(relativePath: string, error: unknown): CheckoutSnapshotError {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') {
    return new CheckoutSnapshotError(
      'filesystem-race',
      'Checkout entry changed while snapshotting',
      displayPath(relativePath),
    );
  }
  return new CheckoutSnapshotError(
    'io-error',
    'Unable to inspect checkout entry',
    displayPath(relativePath),
  );
}

function safeLstat(absolutePath: string, relativePath: string): BigIntStats {
  try {
    return lstatSync(absolutePath, { bigint: true });
  } catch (error) {
    throw filesystemError(relativePath, error);
  }
}

function safeFstat(fd: number, relativePath: string): BigIntStats {
  try {
    return fstatSync(fd, { bigint: true });
  } catch (error) {
    throw filesystemError(relativePath, error);
  }
}

function sameStableStat(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.mode === right.mode
    && left.nlink === right.nlink
    && left.uid === right.uid
    && left.gid === right.gid
    && left.rdev === right.rdev
    && left.size === right.size
    && left.blksize === right.blksize
    && left.blocks === right.blocks
    && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs;
}

function assertStableStat(
  expected: BigIntStats,
  actual: BigIntStats,
  relativePath: string,
): void {
  if (!sameStableStat(expected, actual)) {
    throw new CheckoutSnapshotError(
      'filesystem-race',
      'Checkout entry changed while snapshotting',
      displayPath(relativePath),
    );
  }
}

function kindOf(stat: BigIntStats, relativePath: string): EntryKind {
  if (stat.isFile()) return 'file';
  if (stat.isDirectory()) return 'directory';
  if (stat.isSymbolicLink()) return 'symlink';
  throw new CheckoutSnapshotError(
    'special-file',
    'Checkout contains an unsupported special file',
    displayPath(relativePath),
  );
}

function decodeName(bytes: Buffer, parentPath: string): string {
  let name: string;
  try {
    name = UTF8.decode(bytes);
  } catch {
    throw new CheckoutSnapshotError(
      'unsafe-name',
      'Checkout contains a non-UTF-8 entry name',
      displayPath(parentPath),
    );
  }
  if (
    name.length === 0
    || name === '.'
    || name === '..'
    || name.includes('/')
    || name.includes('\\')
    || name.includes('\0')
  ) {
    throw new CheckoutSnapshotError(
      'unsafe-name',
      'Checkout contains an unsafe entry name',
      displayPath(parentPath),
    );
  }
  return name;
}

function readDirectoryNames(
  absolutePath: string,
  relativePath: string,
  excludeTopLevelGit: boolean,
): DecodedName[] {
  let rawNames: Buffer[];
  try {
    rawNames = readdirSync(absolutePath, { encoding: 'buffer' });
  } catch (error) {
    throw filesystemError(relativePath, error);
  }

  const names = rawNames
    .filter((name) => !excludeTopLevelGit || !name.equals(TOP_LEVEL_GIT))
    .map((bytes) => ({ bytes, text: decodeName(bytes, relativePath) }))
    .sort((left, right) => Buffer.compare(left.bytes, right.bytes));

  for (let index = 1; index < names.length; index++) {
    if (names[index - 1].bytes.equals(names[index].bytes)) {
      throw new CheckoutSnapshotError(
        'unsafe-name',
        'Checkout directory contains duplicate entry names',
        displayPath(relativePath),
      );
    }
  }
  return names;
}

function namesDigest(names: readonly DecodedName[]): string {
  const hash = createHash('sha256');
  for (const name of names) {
    hash.update(`${name.bytes.length}:`, 'utf8');
    hash.update(name.bytes);
    hash.update('\n', 'utf8');
  }
  return hash.digest('hex');
}

function assertPathBounds(relativePath: string, depth: number): void {
  if (depth > CHECKOUT_SNAPSHOT_LIMITS.maxDepth) {
    throw new CheckoutSnapshotError(
      'depth-limit',
      `Checkout nesting exceeds ${CHECKOUT_SNAPSHOT_LIMITS.maxDepth}`,
      displayPath(relativePath),
    );
  }
  if (Buffer.byteLength(relativePath, 'utf8') > CHECKOUT_SNAPSHOT_LIMITS.maxRelativePathBytes) {
    throw new CheckoutSnapshotError(
      'path-limit',
      `Checkout path exceeds ${CHECKOUT_SNAPSHOT_LIMITS.maxRelativePathBytes} bytes`,
      displayPath(relativePath),
    );
  }
}

function validateGitDirectory(root: string): BigIntStats {
  const gitPath = join(root, '.git');
  const stat = safeLstat(gitPath, '.git');
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new CheckoutSnapshotError(
      'git-metadata-invalid',
      'Disposable checkout Git metadata must remain a regular directory',
      '.git',
    );
  }
  return stat;
}

function buildInventory(root: string): Inventory {
  const rootStat = safeLstat(root, '');
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new CheckoutSnapshotError('filesystem-race', 'Disposable checkout root changed');
  }
  const gitStat = validateGitDirectory(root);
  const inventory: Inventory = {
    entries: [],
    directories: [],
    rootStat,
    gitStat,
    regularFiles: 0,
    directoryCount: 0,
    symlinks: 0,
    logicalBytes: 0,
  };

  const visitDirectory = (
    absolutePath: string,
    relativePath: string,
    expectedStat: BigIntStats,
    depth: number,
    excludeTopLevelGit: boolean,
  ): void => {
    assertPathBounds(relativePath, depth);
    const before = safeLstat(absolutePath, relativePath);
    assertStableStat(expectedStat, before, relativePath);
    if (!before.isDirectory() || before.isSymbolicLink()) {
      throw new CheckoutSnapshotError(
        'filesystem-race',
        'Checkout directory changed type while snapshotting',
        displayPath(relativePath),
      );
    }

    const names = readDirectoryNames(absolutePath, relativePath, excludeTopLevelGit);
    const afterRead = safeLstat(absolutePath, relativePath);
    assertStableStat(before, afterRead, relativePath);
    inventory.directories.push({
      absolutePath,
      relativePath,
      stat: before,
      childNamesSha256: namesDigest(names),
      childCount: names.length,
      excludeTopLevelGit,
    });

    for (const name of names) {
      const childRelative = relativePath === '' ? name.text : `${relativePath}/${name.text}`;
      assertPathBounds(childRelative, depth + 1);
      if (inventory.entries.length >= CHECKOUT_SNAPSHOT_LIMITS.maxEntries) {
        throw new CheckoutSnapshotError(
          'entry-limit',
          `Checkout contains more than ${CHECKOUT_SNAPSHOT_LIMITS.maxEntries} entries`,
        );
      }

      const childAbsolute = join(absolutePath, name.text);
      const stat = safeLstat(childAbsolute, childRelative);
      const kind = kindOf(stat, childRelative);
      inventory.entries.push({
        absolutePath: childAbsolute,
        relativePath: childRelative,
        kind,
        stat,
      });

      if (kind === 'file') {
        if (stat.size > BigInt(CHECKOUT_SNAPSHOT_LIMITS.maxFileBytes)) {
          throw new CheckoutSnapshotError(
            'file-limit',
            `Checkout file exceeds ${CHECKOUT_SNAPSHOT_LIMITS.maxFileBytes} bytes`,
            childRelative,
          );
        }
        const nextTotal = BigInt(inventory.logicalBytes) + stat.size;
        if (nextTotal > BigInt(CHECKOUT_SNAPSHOT_LIMITS.maxTotalFileBytes)) {
          throw new CheckoutSnapshotError(
            'total-limit',
            `Checkout files exceed ${CHECKOUT_SNAPSHOT_LIMITS.maxTotalFileBytes} bytes`,
          );
        }
        inventory.logicalBytes = Number(nextTotal);
        inventory.regularFiles += 1;
      } else if (kind === 'directory') {
        inventory.directoryCount += 1;
        visitDirectory(childAbsolute, childRelative, stat, depth + 1, false);
      } else {
        inventory.symlinks += 1;
      }
    }
  };

  visitDirectory(root, '', rootStat, 0, true);
  inventory.entries.sort((left, right) => Buffer.compare(
    Buffer.from(left.relativePath, 'utf8'),
    Buffer.from(right.relativePath, 'utf8'),
  ));
  return inventory;
}

function identityRecord(stat: BigIntStats): Record<string, string> {
  return {
    dev: stat.dev.toString(),
    ino: stat.ino.toString(),
    mode: stat.mode.toString(),
    nlink: stat.nlink.toString(),
    uid: stat.uid.toString(),
    gid: stat.gid.toString(),
    rdev: stat.rdev.toString(),
    size: stat.size.toString(),
    blksize: stat.blksize.toString(),
    blocks: stat.blocks.toString(),
    mtimeNs: stat.mtimeNs.toString(),
    ctimeNs: stat.ctimeNs.toString(),
  };
}

function permissionMode(stat: BigIntStats): string {
  return (stat.mode & 0o7777n).toString(8);
}

function updateRecord(hash: Hash, record: Record<string, unknown>): void {
  hash.update(JSON.stringify(record), 'utf8');
  hash.update('\n', 'utf8');
}

function openNoFollow(absolutePath: string, relativePath: string): number {
  const constants = fsConstants as typeof fsConstants & { O_NOFOLLOW?: number };
  if (constants.O_NOFOLLOW === undefined) {
    throw new CheckoutSnapshotError(
      'nofollow-unsupported',
      'This platform cannot open checkout files without following symlinks',
    );
  }
  try {
    return openSync(absolutePath, fsConstants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    throw filesystemError(relativePath, error);
  }
}

function hashRegularFile(entry: InventoryEntry): string {
  const before = safeLstat(entry.absolutePath, entry.relativePath);
  assertStableStat(entry.stat, before, entry.relativePath);
  if (!before.isFile() || before.isSymbolicLink()) {
    throw new CheckoutSnapshotError(
      'filesystem-race',
      'Checkout file changed type while snapshotting',
      entry.relativePath,
    );
  }

  const fd = openNoFollow(entry.absolutePath, entry.relativePath);
  let opened: BigIntStats;
  let afterRead: BigIntStats;
  const hash = createHash('sha256');
  let total = 0;
  try {
    opened = safeFstat(fd, entry.relativePath);
    assertStableStat(before, opened, entry.relativePath);
    if (!opened.isFile()) {
      throw new CheckoutSnapshotError(
        'filesystem-race',
        'Checkout file changed type while opening',
        entry.relativePath,
      );
    }

    while (true) {
      const chunk = Buffer.allocUnsafe(BUFFER_SIZE);
      let bytesRead: number;
      try {
        bytesRead = readSync(fd, chunk, 0, chunk.length, null);
      } catch (error) {
        throw filesystemError(entry.relativePath, error);
      }
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > CHECKOUT_SNAPSHOT_LIMITS.maxFileBytes) {
        throw new CheckoutSnapshotError(
          'filesystem-race',
          'Checkout file grew while snapshotting',
          entry.relativePath,
        );
      }
      hash.update(chunk.subarray(0, bytesRead));
    }
    afterRead = safeFstat(fd, entry.relativePath);
    assertStableStat(opened, afterRead, entry.relativePath);
    if (BigInt(total) !== opened.size) {
      throw new CheckoutSnapshotError(
        'filesystem-race',
        'Checkout file size changed while snapshotting',
        entry.relativePath,
      );
    }
  } finally {
    try {
      closeSync(fd);
    } catch {
      throw new CheckoutSnapshotError(
        'io-error',
        'Unable to close checkout file after snapshotting',
        entry.relativePath,
      );
    }
  }

  const afterClose = safeLstat(entry.absolutePath, entry.relativePath);
  assertStableStat(afterRead!, afterClose, entry.relativePath);
  return hash.digest('hex');
}

function readStableSymlink(entry: InventoryEntry): Buffer {
  const before = safeLstat(entry.absolutePath, entry.relativePath);
  assertStableStat(entry.stat, before, entry.relativePath);
  if (!before.isSymbolicLink()) {
    throw new CheckoutSnapshotError(
      'filesystem-race',
      'Checkout symlink changed type while snapshotting',
      entry.relativePath,
    );
  }

  let target: Buffer;
  try {
    target = readlinkSync(entry.absolutePath, { encoding: 'buffer' });
  } catch (error) {
    throw filesystemError(entry.relativePath, error);
  }
  if (target.length > CHECKOUT_SNAPSHOT_LIMITS.maxSymlinkTargetBytes) {
    throw new CheckoutSnapshotError(
      'symlink-target-limit',
      `Checkout symlink target exceeds ${CHECKOUT_SNAPSHOT_LIMITS.maxSymlinkTargetBytes} bytes`,
      entry.relativePath,
    );
  }
  const after = safeLstat(entry.absolutePath, entry.relativePath);
  assertStableStat(before, after, entry.relativePath);
  return target;
}

function verifyDirectories(inventory: Inventory): void {
  for (const directory of inventory.directories) {
    const before = safeLstat(directory.absolutePath, directory.relativePath);
    assertStableStat(directory.stat, before, directory.relativePath);
    if (!before.isDirectory() || before.isSymbolicLink()) {
      throw new CheckoutSnapshotError(
        'filesystem-race',
        'Checkout directory changed type while snapshotting',
        displayPath(directory.relativePath),
      );
    }
    const names = readDirectoryNames(
      directory.absolutePath,
      directory.relativePath,
      directory.excludeTopLevelGit,
    );
    if (names.length !== directory.childCount || namesDigest(names) !== directory.childNamesSha256) {
      throw new CheckoutSnapshotError(
        'filesystem-race',
        'Checkout directory entries changed while snapshotting',
        displayPath(directory.relativePath),
      );
    }
    const after = safeLstat(directory.absolutePath, directory.relativePath);
    assertStableStat(before, after, directory.relativePath);
  }
}

/**
 * Capture every entry in an active independent checkout except its private
 * top-level `.git` directory. Symlinks are recorded as links and never followed.
 */
export function captureDisposableCheckoutSnapshot(worktreePath: string): CheckoutSnapshot {
  let root: string;
  try {
    root = resolveActiveDisposableWorktree(worktreePath);
  } catch {
    throw new CheckoutSnapshotError(
      'checkout-inactive',
      'Path is not an active runner-owned disposable checkout',
    );
  }

  const inventory = buildInventory(root);
  const semanticHash = createHash('sha256');
  const mutationHash = createHash('sha256');

  const rootSemantic = {
    path: '',
    type: 'directory',
    mode: permissionMode(inventory.rootStat),
  };
  updateRecord(semanticHash, rootSemantic);
  updateRecord(mutationHash, {
    semantic: rootSemantic,
    identity: identityRecord(inventory.rootStat),
  });

  for (const entry of inventory.entries) {
    const current = safeLstat(entry.absolutePath, entry.relativePath);
    assertStableStat(entry.stat, current, entry.relativePath);
    const semantic: Record<string, unknown> = {
      path: entry.relativePath,
      type: entry.kind,
      mode: permissionMode(current),
    };
    if (entry.kind === 'file') {
      semantic.size = current.size.toString();
      semantic.contentSha256 = hashRegularFile(entry);
    } else if (entry.kind === 'symlink') {
      semantic.targetBase64 = readStableSymlink(entry).toString('base64');
    }
    updateRecord(semanticHash, semantic);
    updateRecord(mutationHash, {
      semantic,
      identity: identityRecord(current),
    });
  }

  verifyDirectories(inventory);
  const rootAfter = safeLstat(root, '');
  assertStableStat(inventory.rootStat, rootAfter, '');
  const gitAfter = validateGitDirectory(root);
  assertStableStat(inventory.gitStat, gitAfter, '.git');

  return Object.freeze({
    policyVersion: CHECKOUT_SNAPSHOT_POLICY_VERSION,
    entries: inventory.entries.length,
    regularFiles: inventory.regularFiles,
    directories: inventory.directoryCount,
    symlinks: inventory.symlinks,
    logicalBytes: inventory.logicalBytes,
    semanticSha256: semanticHash.digest('hex'),
    mutationSha256: mutationHash.digest('hex'),
    excludedTopLevelGit: true,
  });
}
