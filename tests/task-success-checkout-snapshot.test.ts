import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CHECKOUT_SNAPSHOT_LIMITS,
  CheckoutSnapshotError,
  captureDisposableCheckoutSnapshot,
} from '../benchmarks/task-success/checkout-snapshot.ts';
import {
  inspectRepository,
  resolveGitExecutable,
  withDisposableWorktree,
} from '../benchmarks/task-success/git-worktree.ts';

interface TestRepository {
  root: string;
  repo: string;
  revision: string;
}

const roots: string[] = [];
const gitExecutable = resolveGitExecutable();

function git(repo: string, args: string[]): string {
  return execFileSync(gitExecutable, ['-c', 'core.hooksPath=/dev/null', '-C', repo, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Checkout Snapshot Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
      GIT_COMMITTER_NAME: 'Checkout Snapshot Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
    },
    maxBuffer: 4 * 1024 * 1024,
  }).trim();
}

function createRepository(): TestRepository {
  const root = mkdtempSync(join(tmpdir(), 'spacefolding-checkout-snapshot-test-'));
  roots.push(root);
  const repo = join(root, 'repo');
  mkdirSync(repo);
  execFileSync(gitExecutable, ['init', '--quiet', repo]);
  git(repo, ['config', 'user.name', 'Checkout Snapshot Fixture']);
  git(repo, ['config', 'user.email', 'fixture@example.invalid']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, '.gitignore'), 'ignored.log\ngenerated/\n*.sock\nlarge.bin\n');
  writeFileSync(join(repo, 'src', 'value.txt'), 'stable bytes\n');
  git(repo, ['add', '--all']);
  git(repo, ['commit', '--quiet', '-m', 'base']);
  return {
    root,
    repo: realpathSync(repo),
    revision: git(repo, ['rev-parse', 'HEAD']),
  };
}

async function inActiveClone<T>(
  fixture: TestRepository,
  callback: (worktree: string) => Promise<T> | T,
): Promise<T> {
  const repository = await inspectRepository(fixture.repo, fixture.revision);
  return withDisposableWorktree(repository, callback);
}

function expectSnapshotError(action: () => unknown, code: CheckoutSnapshotError['code']): void {
  let thrown: unknown;
  try {
    action();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(CheckoutSnapshotError);
  expect((thrown as CheckoutSnapshotError).code).toBe(code);
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('disposable checkout snapshots', () => {
  it('is stable for a clean active clone, excludes Git metadata, and exposes no checkout path', async () => {
    const fixture = createRepository();
    let disposedPath = '';

    await inActiveClone(fixture, (worktree) => {
      disposedPath = worktree;
      const first = captureDisposableCheckoutSnapshot(worktree);
      const second = captureDisposableCheckoutSnapshot(worktree);

      expect(first).toEqual(second);
      expect(first).toMatchObject({
        policyVersion: 'checkout-fs-v1',
        entries: 3,
        regularFiles: 2,
        directories: 1,
        symlinks: 0,
        excludedTopLevelGit: true,
      });
      expect(first.semanticSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(first.mutationSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(first)).not.toContain(worktree);
      expect(JSON.stringify(first)).not.toContain(fixture.repo);
    });

    expectSnapshotError(
      () => captureDisposableCheckoutSnapshot(disposedPath),
      'checkout-inactive',
    );
  });

  it('includes ignored files and empty directories in semantic and mutation digests', async () => {
    const fixture = createRepository();
    await inActiveClone(fixture, (worktree) => {
      const clean = captureDisposableCheckoutSnapshot(worktree);
      mkdirSync(join(worktree, 'generated'));
      const directoryAdded = captureDisposableCheckoutSnapshot(worktree);
      writeFileSync(join(worktree, 'generated', 'ignored.log'), 'first\n');
      const fileAdded = captureDisposableCheckoutSnapshot(worktree);
      writeFileSync(join(worktree, 'generated', 'ignored.log'), 'second\n');
      const contentChanged = captureDisposableCheckoutSnapshot(worktree);

      expect(directoryAdded.entries).toBe(clean.entries + 1);
      expect(directoryAdded.directories).toBe(clean.directories + 1);
      expect(directoryAdded.semanticSha256).not.toBe(clean.semanticSha256);
      expect(fileAdded.entries).toBe(directoryAdded.entries + 1);
      expect(fileAdded.semanticSha256).not.toBe(directoryAdded.semanticSha256);
      expect(contentChanged.semanticSha256).not.toBe(fileAdded.semanticSha256);
      expect(contentChanged.mutationSha256).not.toBe(fileAdded.mutationSha256);
    });
  });

  it.skipIf(process.platform === 'win32')('detects chmod while preserving bytewise semantic ordering', async () => {
    const fixture = createRepository();
    const captureWithOrder = async (order: readonly string[]) => inActiveClone(fixture, (worktree) => {
      for (const relativePath of order) {
        const parts = relativePath.split('/');
        if (parts.length > 1) mkdirSync(join(worktree, ...parts.slice(0, -1)), { recursive: true });
        writeFileSync(join(worktree, relativePath), `${relativePath}\n`);
      }
      return captureDisposableCheckoutSnapshot(worktree);
    });

    const first = await captureWithOrder(['a-/value.txt', 'a/value.txt', 'b.txt']);
    const second = await captureWithOrder(['b.txt', 'a/value.txt', 'a-/value.txt']);
    expect(first.semanticSha256).toBe(second.semanticSha256);

    await inActiveClone(fixture, (worktree) => {
      const path = join(worktree, 'src', 'value.txt');
      chmodSync(path, 0o644);
      const before = captureDisposableCheckoutSnapshot(worktree);
      chmodSync(path, 0o600);
      const after = captureDisposableCheckoutSnapshot(worktree);
      expect(after.semanticSha256).not.toBe(before.semanticSha256);
      expect(after.mutationSha256).not.toBe(before.mutationSha256);
    });
  });

  it('uses identity and timestamps to detect an identical-byte rewrite', async () => {
    const fixture = createRepository();
    await inActiveClone(fixture, (worktree) => {
      const path = join(worktree, 'src', 'value.txt');
      const before = captureDisposableCheckoutSnapshot(worktree);
      writeFileSync(path, 'stable bytes\n');
      const changedTime = new Date(Date.now() + 60_000);
      utimesSync(path, changedTime, changedTime);
      const after = captureDisposableCheckoutSnapshot(worktree);

      expect(after.semanticSha256).toBe(before.semanticSha256);
      expect(after.mutationSha256).not.toBe(before.mutationSha256);
    });
  });

  it.skipIf(process.platform === 'win32')('records symlink targets without following them', async () => {
    const fixture = createRepository();
    const outsideA = join(fixture.root, 'outside-a.txt');
    const outsideB = join(fixture.root, 'outside-b.txt');
    writeFileSync(outsideA, 'outside one\n');
    writeFileSync(outsideB, 'outside two\n');

    await inActiveClone(fixture, (worktree) => {
      const link = join(worktree, 'ignored-link');
      symlinkSync(outsideA, link);
      const before = captureDisposableCheckoutSnapshot(worktree);
      writeFileSync(outsideA, 'outside content changed\n');
      const outsideChanged = captureDisposableCheckoutSnapshot(worktree);
      expect(outsideChanged).toEqual(before);

      unlinkSync(link);
      symlinkSync(outsideB, link);
      const targetChanged = captureDisposableCheckoutSnapshot(worktree);
      expect(targetChanged.semanticSha256).not.toBe(before.semanticSha256);
      expect(targetChanged.mutationSha256).not.toBe(before.mutationSha256);
    });
  });

  it('rejects a file larger than the runner-owned per-file bound before reading it', async () => {
    const fixture = createRepository();
    await inActiveClone(fixture, (worktree) => {
      const large = join(worktree, 'large.bin');
      writeFileSync(large, '');
      truncateSync(large, CHECKOUT_SNAPSHOT_LIMITS.maxFileBytes + 1);
      expectSnapshotError(() => captureDisposableCheckoutSnapshot(worktree), 'file-limit');
    });
  });

  it.skipIf(process.platform === 'win32')('rejects sockets and non-UTF-8 entry names', async () => {
    const fixture = createRepository();
    await inActiveClone(fixture, async (worktree) => {
      const socketPath = join(worktree, 'generated.sock');
      const server = createServer();
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(socketPath, resolve);
      });
      try {
        expectSnapshotError(() => captureDisposableCheckoutSnapshot(worktree), 'special-file');
      } finally {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => error ? reject(error) : resolve());
        });
      }

      const invalidName = Buffer.concat([
        Buffer.from(`${worktree}/`, 'utf8'),
        Buffer.from([0xff]),
      ]);
      writeFileSync(invalidName, 'invalid name\n');
      try {
        expectSnapshotError(() => captureDisposableCheckoutSnapshot(worktree), 'unsafe-name');
      } finally {
        unlinkSync(invalidName);
      }
    });
  });

  it('rejects live repositories and arbitrary directories before reading entries', () => {
    const fixture = createRepository();
    const arbitrary = mkdtempSync(join(tmpdir(), 'spacefolding-inactive-snapshot-'));
    roots.push(arbitrary);
    writeFileSync(join(arbitrary, 'secret.txt'), 'must not be inspected\n');

    expectSnapshotError(() => captureDisposableCheckoutSnapshot(fixture.repo), 'checkout-inactive');
    expectSnapshotError(() => captureDisposableCheckoutSnapshot(arbitrary), 'checkout-inactive');
  });
});
