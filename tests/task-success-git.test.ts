import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyControlPatch,
  assertNoOpWorktree,
  captureLiveFingerprint,
  collectWorktreeChanges,
  inspectRepository,
  resolveGitExecutable,
  withDisposableWorktree,
} from '../benchmarks/task-success/git-worktree.ts';
import type { TaskPatch } from '../benchmarks/task-success/types.ts';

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
      GIT_AUTHOR_NAME: 'Task Success Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
      GIT_COMMITTER_NAME: 'Task Success Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
    },
    maxBuffer: 4 * 1024 * 1024,
  }).trim();
}

function createRepository(options: { symlink?: boolean } = {}): TestRepository {
  const root = mkdtempSync(join(tmpdir(), 'spacefolding-git-worktree-test-'));
  roots.push(root);
  const repo = join(root, 'repo');
  mkdirSync(repo);
  execFileSync(gitExecutable, ['init', '--quiet', repo]);
  git(repo, ['config', 'user.name', 'Task Success Fixture']);
  git(repo, ['config', 'user.email', 'fixture@example.invalid']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, '.gitignore'), 'ignored.log\n');
  writeFileSync(join(repo, 'src', 'value.txt'), 'old\n');
  if (options.symlink) {
    writeFileSync(join(repo, 'target.txt'), 'target\n');
    symlinkSync('target.txt', join(repo, 'link.txt'));
  }
  git(repo, ['add', '--all']);
  git(repo, ['commit', '--quiet', '-m', 'base']);
  const revision = git(repo, ['rev-parse', 'HEAD']);
  return { root, repo: realpathSync(repo), revision };
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function patchFor(replacement: string, path = 'src/value.txt'): TaskPatch {
  const content = [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    '@@ -1 +1 @@',
    '-old',
    `+${replacement}`,
    '',
  ].join('\n');
  return {
    format: 'git-unified-diff',
    content,
    sha256: sha256(content),
    touchedFiles: [path],
    hunks: [{ path, oldStart: 1, oldLines: 1, newStart: 1, newLines: 1 }],
  };
}

function rawPatch(content: string, touchedFiles: string[]): TaskPatch {
  return {
    format: 'git-unified-diff',
    content,
    sha256: sha256(content),
    touchedFiles,
    hunks: touchedFiles.map((path) => ({
      path,
      oldStart: 1,
      oldLines: 1,
      newStart: 1,
      newLines: 1,
    })),
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('task-success Git worktree utilities', () => {
  it('accepts an exact full commit and rejects short, wrong, and non-top-level revisions', async () => {
    const fixture = createRepository();
    const inspected = await inspectRepository(fixture.repo, fixture.revision);

    expect(inspected).toMatchObject({
      root: fixture.repo,
      revision: fixture.revision,
      objectFormat: fixture.revision.length === 40 ? 'sha1' : 'sha256',
    });
    expect(isAbsolutePath(inspected.indexPath)).toBe(true);
    await expect(inspectRepository(fixture.repo, fixture.revision.slice(0, 12))).rejects.toThrow(
      'full lowercase Git object ID',
    );
    await expect(inspectRepository(fixture.repo, '0'.repeat(fixture.revision.length))).rejects.toThrow(
      'Git command failed',
    );
    await expect(inspectRepository(join(fixture.repo, 'src'), fixture.revision)).rejects.toThrow(
      'exact Git top-level',
    );
  });

  it('rejects sparse checkouts and repositories declaring submodules', async () => {
    const sparse = createRepository();
    git(sparse.repo, ['config', 'core.sparseCheckout', 'true']);
    await expect(inspectRepository(sparse.repo, sparse.revision)).rejects.toThrow('Sparse checkouts');

    const submodule = createRepository();
    writeFileSync(join(submodule.repo, '.gitmodules'), '[submodule "vendor"]\n\tpath = vendor\n');
    git(submodule.repo, ['add', '.gitmodules']);
    git(submodule.repo, ['commit', '--quiet', '-m', 'declare submodule']);
    const submoduleRevision = git(submodule.repo, ['rev-parse', 'HEAD']);
    await expect(inspectRepository(submodule.repo, submoduleRevision)).rejects.toThrow('.gitmodules');
  });

  it('rejects shallow, alternate-backed, and partial-clone object stores', async () => {
    const shallow = createRepository();
    writeFileSync(join(shallow.repo, '.git', 'shallow'), `${shallow.revision}\n`);
    await expect(inspectRepository(shallow.repo, shallow.revision)).rejects.toThrow(
      'Shallow repositories are unsupported',
    );

    const alternate = createRepository();
    mkdirSync(join(alternate.repo, '.git', 'objects', 'info'), { recursive: true });
    writeFileSync(join(alternate.repo, '.git', 'objects', 'info', 'alternates'), '/tmp/borrowed-objects\n');
    await expect(inspectRepository(alternate.repo, alternate.revision)).rejects.toThrow(
      'object alternates are unsupported',
    );

    const partial = createRepository();
    git(partial.repo, ['config', 'extensions.partialClone', 'origin']);
    await expect(inspectRepository(partial.repo, partial.revision)).rejects.toThrow(
      'Partial-clone repositories are unsupported',
    );
  });

  it('fingerprints dirty tracked, untracked, and missing tracked content rather than status labels', async () => {
    const fixture = createRepository();
    const inspected = await inspectRepository(fixture.repo, fixture.revision);
    const clean = await captureLiveFingerprint(inspected);
    writeFileSync(join(fixture.repo, 'ignored.log'), 'ignored bytes\n');
    expect((await captureLiveFingerprint(inspected)).digest).toBe(clean.digest);

    writeFileSync(join(fixture.repo, 'src', 'value.txt'), 'one\n');
    const dirtyOne = await captureLiveFingerprint(inspected);
    writeFileSync(join(fixture.repo, 'src', 'value.txt'), 'two\n');
    const dirtyTwo = await captureLiveFingerprint(inspected);
    expect(dirtyOne.digest).not.toBe(clean.digest);
    expect(dirtyTwo.digest).not.toBe(dirtyOne.digest);
    git(fixture.repo, ['add', 'src/value.txt']);
    const staged = await captureLiveFingerprint(inspected);
    expect(staged.indexSha256).not.toBe(clean.indexSha256);

    const untrackedPath = join(fixture.repo, 'notes.txt');
    writeFileSync(untrackedPath, 'aaa\n');
    const untrackedOne = await captureLiveFingerprint(inspected);
    writeFileSync(untrackedPath, 'bbb\n');
    const untrackedTwo = await captureLiveFingerprint(inspected);
    expect(untrackedTwo.digest).not.toBe(untrackedOne.digest);

    unlinkSync(join(fixture.repo, 'src', 'value.txt'));
    const missing = await captureLiveFingerprint(inspected);
    expect(missing.digest).not.toBe(untrackedTwo.digest);
    expect(missing.entries).toBeGreaterThanOrEqual(3);
  });

  it('preserves an already-dirty source checkout and removes a successful worktree', async () => {
    const fixture = createRepository();
    writeFileSync(join(fixture.repo, 'src', 'value.txt'), 'user dirty bytes\n');
    writeFileSync(join(fixture.repo, 'user-notes.txt'), 'untracked user bytes\n');
    const inspected = await inspectRepository(fixture.repo, fixture.revision);
    const before = await captureLiveFingerprint(inspected);
    let disposablePath = '';

    const returned = await withDisposableWorktree(inspected, async (worktree) => {
      disposablePath = worktree;
      expect(readFileSync(join(worktree, 'src', 'value.txt'), 'utf8')).toBe('old\n');
      expect(statSync(dirname(worktree)).mode & 0o777).toBe(0o700);
      await assertNoOpWorktree(worktree);
      return 'callback-result';
    });

    expect(returned).toBe('callback-result');
    expect(existsSync(disposablePath)).toBe(false);
    expect(readFileSync(join(fixture.repo, 'src', 'value.txt'), 'utf8')).toBe('user dirty bytes\n');
    expect(readFileSync(join(fixture.repo, 'user-notes.txt'), 'utf8')).toBe('untracked user bytes\n');
    expect((await captureLiveFingerprint(inspected)).digest).toBe(before.digest);
    expect(git(fixture.repo, ['worktree', 'list', '--porcelain'])).not.toContain(disposablePath);
  });

  it('isolates clone config, refs, object files, remotes, and worktree maintenance from the source', async () => {
    const fixture = createRepository();
    const inspected = await inspectRepository(fixture.repo, fixture.revision);
    const sourceConfigPath = join(inspected.commonGitDir, 'config');
    const sourceConfig = readFileSync(sourceConfigPath);
    const sourceRefs = git(fixture.repo, ['for-each-ref', '--format=%(refname) %(objectname)']);
    const sourceHeadRef = git(fixture.repo, ['symbolic-ref', 'HEAD']);
    const sourceObject = join(
      inspected.commonGitDir,
      'objects',
      fixture.revision.slice(0, 2),
      fixture.revision.slice(2),
    );
    expect(existsSync(sourceObject)).toBe(true);

    await withDisposableWorktree(inspected, async (worktree) => {
      const cloneGitDir = realpathSync(git(worktree, [
        'rev-parse', '--path-format=absolute', '--git-common-dir',
      ]));
      expect(cloneGitDir).not.toBe(inspected.commonGitDir);
      expect(git(worktree, ['remote'])).toBe('');

      const cloneObject = join(
        cloneGitDir,
        'objects',
        fixture.revision.slice(0, 2),
        fixture.revision.slice(2),
      );
      expect(existsSync(cloneObject)).toBe(true);
      const sourceObjectStat = statSync(sourceObject);
      const cloneObjectStat = statSync(cloneObject);
      expect(
        sourceObjectStat.dev === cloneObjectStat.dev && sourceObjectStat.ino === cloneObjectStat.ino,
      ).toBe(false);

      git(worktree, ['config', '--local', 'task-success.clone-only', 'true']);
      git(worktree, ['tag', 'clone-only-tag', fixture.revision]);
      git(worktree, ['update-ref', 'refs/heads/clone-only', fixture.revision]);
      git(worktree, ['update-ref', '-d', sourceHeadRef]);
      git(worktree, ['worktree', 'prune']);
      expect(git(worktree, ['config', '--local', '--get', 'task-success.clone-only'])).toBe('true');
    });

    expect(readFileSync(sourceConfigPath)).toEqual(sourceConfig);
    expect(git(fixture.repo, ['for-each-ref', '--format=%(refname) %(objectname)'])).toBe(sourceRefs);
    expect(git(fixture.repo, ['tag', '--list', 'clone-only-tag'])).toBe('');
    expect(existsSync(sourceObject)).toBe(true);
  });

  it('creates unique concurrent disposable worktrees', async () => {
    const fixture = createRepository();
    const inspected = await inspectRepository(fixture.repo, fixture.revision);
    const active = new Set<string>();
    let arrivals = 0;
    let release!: () => void;
    const bothArrived = new Promise<void>((resolve) => { release = resolve; });

    const run = () => withDisposableWorktree(inspected, async (worktree) => {
      active.add(worktree);
      arrivals++;
      if (arrivals === 2) release();
      await bothArrived;
      expect(existsSync(worktree)).toBe(true);
      return worktree;
    });

    const paths = await Promise.all([run(), run()]);
    expect(new Set(paths).size).toBe(2);
    expect(active.size).toBe(2);
    expect(paths.every((path) => !existsSync(path))).toBe(true);
  });

  it('checks and applies gold and wrong controls with exact changed paths', async () => {
    const fixture = createRepository();
    const inspected = await inspectRepository(fixture.repo, fixture.revision);

    await withDisposableWorktree(inspected, async (worktree) => {
      const applied = await applyControlPatch(worktree, patchFor('gold'));
      expect(applied.modifiedPaths).toEqual(['src/value.txt']);
      expect(readFileSync(join(worktree, 'src', 'value.txt'), 'utf8')).toBe('gold\n');
      expect(await collectWorktreeChanges(worktree)).toEqual(['src/value.txt']);
    });
    await withDisposableWorktree(inspected, async (worktree) => {
      const applied = await applyControlPatch(worktree, patchFor('wrong'));
      expect(applied.modifiedPaths).toEqual(['src/value.txt']);
      expect(readFileSync(join(worktree, 'src', 'value.txt'), 'utf8')).toBe('wrong\n');
    });
  });

  it('applies a regular file addition while rejecting unsafe file modes', async () => {
    const fixture = createRepository();
    const inspected = await inspectRepository(fixture.repo, fixture.revision);
    const addition = rawPatch([
      'diff --git a/src/added.txt b/src/added.txt',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/added.txt',
      '@@ -0,0 +1 @@',
      '+added',
      '',
    ].join('\n'), ['src/added.txt']);

    await withDisposableWorktree(inspected, async (worktree) => {
      await expect(applyControlPatch(worktree, addition)).resolves.toMatchObject({
        modifiedPaths: ['src/added.txt'],
      });
      expect(readFileSync(join(worktree, 'src', 'added.txt'), 'utf8')).toBe('added\n');

      const symlinkMode = structuredClone(addition);
      symlinkMode.content = symlinkMode.content.replace('100644', '120000');
      symlinkMode.sha256 = sha256(symlinkMode.content);
      await expect(applyControlPatch(worktree, symlinkMode)).rejects.toThrow('unsupported file mode');
    });
  });

  it('capability-gates exported worktree mutation helpers to an active disposable checkout', async () => {
    const fixture = createRepository();
    const inspected = await inspectRepository(fixture.repo, fixture.revision);
    const before = await captureLiveFingerprint(inspected);

    await expect(collectWorktreeChanges(fixture.repo)).rejects.toThrow(
      'not an active runner-owned disposable worktree',
    );
    await expect(assertNoOpWorktree(fixture.repo)).rejects.toThrow(
      'not an active runner-owned disposable worktree',
    );
    await expect(applyControlPatch(fixture.repo, patchFor('live-mutation'))).rejects.toThrow(
      'not an active runner-owned disposable worktree',
    );

    expect(readFileSync(join(fixture.repo, 'src', 'value.txt'), 'utf8')).toBe('old\n');
    expect((await captureLiveFingerprint(inspected)).digest).toBe(before.digest);
  });

  it('rejects patch digest and declared touched-set mismatches before mutation', async () => {
    const fixture = createRepository();
    const inspected = await inspectRepository(fixture.repo, fixture.revision);

    await withDisposableWorktree(inspected, async (worktree) => {
      const badDigest = patchFor('gold');
      badDigest.sha256 = '0'.repeat(64);
      await expect(applyControlPatch(worktree, badDigest)).rejects.toThrow('does not match content');
      await assertNoOpWorktree(worktree);

      const badTouched = patchFor('gold');
      badTouched.touchedFiles = ['src/other.txt'];
      await expect(applyControlPatch(worktree, badTouched)).rejects.toThrow('exactly match diff paths');
      await assertNoOpWorktree(worktree);
    });
  });

  it('rejects .git, traversal, binary, rename, and mode-changing patches', async () => {
    const fixture = createRepository();
    const inspected = await inspectRepository(fixture.repo, fixture.revision);

    await withDisposableWorktree(inspected, async (worktree) => {
      const gitPatch = patchFor('malicious', '.git/config');
      await expect(applyControlPatch(worktree, gitPatch)).rejects.toThrow('must not modify .git');

      const traversal = patchFor('escape', '../escape.txt');
      await expect(applyControlPatch(worktree, traversal)).rejects.toThrow('unsafe path');

      const binary = patchFor('gold');
      binary.content += 'GIT binary patch\n';
      binary.sha256 = sha256(binary.content);
      await expect(applyControlPatch(worktree, binary)).rejects.toThrow('binary');

      const rename = patchFor('gold');
      rename.content += 'rename from src/value.txt\nrename to src/new.txt\n';
      rename.sha256 = sha256(rename.content);
      await expect(applyControlPatch(worktree, rename)).rejects.toThrow('rename');

      const mode = patchFor('gold');
      mode.content += 'old mode 100644\nnew mode 100755\n';
      mode.sha256 = sha256(mode.content);
      await expect(applyControlPatch(worktree, mode)).rejects.toThrow('mode changes');
      await assertNoOpWorktree(worktree);
    });
  });

  it.skipIf(process.platform === 'win32')('rejects patches that target a tracked symlink', async () => {
    const fixture = createRepository({ symlink: true });
    const inspected = await inspectRepository(fixture.repo, fixture.revision);
    const originalFingerprint = await captureLiveFingerprint(inspected);
    unlinkSync(join(fixture.repo, 'link.txt'));
    symlinkSync('elsewhere.txt', join(fixture.repo, 'link.txt'));
    expect((await captureLiveFingerprint(inspected)).digest).not.toBe(originalFingerprint.digest);
    unlinkSync(join(fixture.repo, 'link.txt'));
    symlinkSync('target.txt', join(fixture.repo, 'link.txt'));
    const linkPatch = rawPatch([
      'diff --git a/link.txt b/link.txt',
      '--- a/link.txt',
      '+++ b/link.txt',
      '@@ -1 +1 @@',
      '-target.txt',
      '+elsewhere.txt',
      '',
    ].join('\n'), ['link.txt']);

    await withDisposableWorktree(inspected, async (worktree) => {
      expect(lstatSync(join(worktree, 'link.txt')).isSymbolicLink()).toBe(true);
      await expect(applyControlPatch(worktree, linkPatch)).rejects.toThrow('traverses a symlink');
      await assertNoOpWorktree(worktree);
    });
  });

  it('asserts no-op cleanliness and rejects non-ignored changes', async () => {
    const fixture = createRepository();
    const inspected = await inspectRepository(fixture.repo, fixture.revision);

    await withDisposableWorktree(inspected, async (worktree) => {
      await expect(assertNoOpWorktree(worktree)).resolves.toBeUndefined();
      writeFileSync(join(worktree, 'unexpected.txt'), 'not a no-op\n');
      await expect(assertNoOpWorktree(worktree)).rejects.toThrow('unexpected.txt');
    });
  });

  it('removes and unregisters the disposable worktree when the callback throws', async () => {
    const fixture = createRepository();
    const inspected = await inspectRepository(fixture.repo, fixture.revision);
    let disposablePath = '';

    await expect(withDisposableWorktree(inspected, (worktree) => {
      disposablePath = worktree;
      throw new Error('callback sentinel');
    })).rejects.toThrow('callback sentinel');

    expect(existsSync(disposablePath)).toBe(false);
    expect(git(fixture.repo, ['worktree', 'list', '--porcelain'])).not.toContain(disposablePath);
  });

  it('does not prune unrelated stale worktree metadata during cleanup', async () => {
    const fixture = createRepository();
    const unrelated = join(fixture.root, 'unrelated-worktree');
    git(fixture.repo, ['worktree', 'add', '--detach', unrelated, fixture.revision]);
    rmSync(unrelated, { recursive: true, force: true });
    expect(git(fixture.repo, ['worktree', 'list', '--porcelain'])).toContain(unrelated);

    const inspected = await inspectRepository(fixture.repo, fixture.revision);
    await withDisposableWorktree(inspected, async (worktree) => {
      await assertNoOpWorktree(worktree);
    });

    expect(git(fixture.repo, ['worktree', 'list', '--porcelain'])).toContain(unrelated);
  });

  it('detects source mutation, leaves it untouched, and still removes the disposable tree', async () => {
    const fixture = createRepository();
    const inspected = await inspectRepository(fixture.repo, fixture.revision);
    let disposablePath = '';

    await expect(withDisposableWorktree(inspected, (worktree) => {
      disposablePath = worktree;
      writeFileSync(join(fixture.repo, 'src', 'value.txt'), 'mutated source bytes\n');
    })).rejects.toThrow('Live checkout changed during disposable execution');

    expect(readFileSync(join(fixture.repo, 'src', 'value.txt'), 'utf8')).toBe('mutated source bytes\n');
    expect(existsSync(disposablePath)).toBe(false);
  });
});

function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
}
