import { afterAll, describe, expect, it } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BINARY_EXTENSIONS,
  createProjectIgnore,
  DEFAULT_IGNORES,
  loadGitignorePatterns,
  owningProjectRoot,
  shouldIgnorePath,
  storagePathFor,
} from '../src/core/watch-paths.js';

const tempDirs: string[] = [];
function freshDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tempDirs) if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
});

describe('watch-paths constants', () => {
  it('DEFAULT_IGNORES covers the deps/VCS/build dirs the filters rely on', () => {
    expect(DEFAULT_IGNORES).toEqual(expect.arrayContaining(['node_modules', '.git', 'dist']));
  });

  it('BINARY_EXTENSIONS covers image/font assets', () => {
    expect(BINARY_EXTENSIONS).toEqual(expect.arrayContaining(['.png', '.jpg', '.woff2']));
  });
});

describe('createProjectIgnore', () => {
  it('keeps siblings outside the project and honors the most specific root', () => {
    const dir = freshDir('sf-ownership-');
    const root = join(dir, 'app');
    const nested = join(root, 'sub');
    const inside = join(nested, 'index.ts');
    const sibling = join(dir, 'app2', 'index.ts');
    const ignored = createProjectIgnore(root);
    expect(ignored(sibling)).toBe(true);
    expect(ignored(inside)).toBe(false);
    expect(owningProjectRoot(sibling, [root, nested])).toBeUndefined();
    expect(owningProjectRoot(inside, [root, nested])).toBe(nested);
    expect(storagePathFor(sibling, root)).toBe(sibling.replaceAll('\\', '/'));
  });

  it('excludes benchmark checkouts only when indexing Spacefolding from the root', () => {
    const root = freshDir('sf-corpus-');
    copyFileSync('.gitignore', join(root, '.gitignore'));
    const project = join(root, 'corpora', 'example');
    mkdirSync(project, { recursive: true });
    const file = join(project, 'example.ts');
    const ignored = createProjectIgnore(root);
    expect(ignored(join(root, 'corpora'))).toBe(true);
    expect(ignored(file)).toBe(true);
    expect(ignored(join(root, 'src', 'corpora', 'example.ts'))).toBe(false);
    expect(createProjectIgnore(project)(file)).toBe(false);
  });
});

describe('loadGitignorePatterns', () => {
  it('returns [] when no .gitignore exists', () => {
    expect(loadGitignorePatterns(freshDir('sf-gitignore-none-'))).toEqual([]);
  });

  it('returns trimmed, non-empty, non-comment lines', () => {
    const root = freshDir('sf-gitignore-parse-');
    writeFileSync(join(root, '.gitignore'), '# header\n\n  build/  \n*.log\n# tail\n');
    expect(loadGitignorePatterns(root)).toEqual(['build/', '*.log']);
  });

  it('does not follow a symlinked .gitignore outside the project', () => {
    const root = freshDir('sf-ignore-link-');
    const external = freshDir('sf-ignore-external-');
    writeFileSync(join(external, 'rules'), '*.ts\n');
    symlinkSync(join(external, 'rules'), join(root, '.gitignore'));
    expect(loadGitignorePatterns(root)).toEqual([]);
  });

  it('returns [] when .gitignore cannot be read (e.g. it is a directory)', () => {
    const root = freshDir('sf-gitignore-dir-');
    mkdirSync(join(root, '.gitignore'));
    expect(loadGitignorePatterns(root)).toEqual([]);
  });
});

describe('shouldIgnorePath', () => {
  it('ignores a real symlink without following it (security boundary)', () => {
    const watched = freshDir('sf-symlink-watched-');
    const external = freshDir('sf-symlink-external-');
    const externalFile = join(external, 'private.ts');
    const linkPath = join(watched, 'private-link.ts');
    writeFileSync(externalFile, 'export const secret = true;');
    symlinkSync(externalFile, linkPath, 'file');

    expect(shouldIgnorePath(linkPath)).toBe(true);    // the link itself is rejected
    expect(shouldIgnorePath(externalFile)).toBe(false); // its target is an ordinary file
  });

  it('ignores DEFAULT_IGNORES directory segments anywhere in the path', () => {
    expect(shouldIgnorePath('/proj/node_modules/pkg/index.js')).toBe(true); // mid-path segment
    expect(shouldIgnorePath('/proj/vendor/node_modules')).toBe(true);       // trailing segment
    expect(shouldIgnorePath('/proj/.git/config')).toBe(true);
    expect(shouldIgnorePath('/proj/dist/bundle.js')).toBe(true);
    expect(shouldIgnorePath('/proj/src/service.ts')).toBe(false);
  });

  it('ignores known binary extensions', () => {
    expect(shouldIgnorePath('/proj/assets/logo.png')).toBe(true);
    expect(shouldIgnorePath('/proj/assets/photo.jpg')).toBe(true);
    expect(shouldIgnorePath('/proj/assets/icon.svg')).toBe(true);
  });

  it('matches .gitignore patterns — literals, globs, and slash-normalized', () => {
    expect(shouldIgnorePath('/proj/build/out.js', ['build'])).toBe(true);
    expect(shouldIgnorePath('/proj/src/app.ts', ['build'])).toBe(false);
    expect(shouldIgnorePath('/proj/app.log', ['*.log'])).toBe(true);
    expect(shouldIgnorePath('/proj/nested/app.log', ['*.log'])).toBe(true); // glob is unanchored
    expect(shouldIgnorePath('/proj/app.ts', ['*.log'])).toBe(false);
    const root = freshDir('sf-ignore-directory-');
    mkdirSync(join(root, 'cache'));
    writeFileSync(join(root, 'cache-file'), 'content');
    expect(shouldIgnorePath(join(root, 'cache'), ['cache/'])).toBe(true);
    expect(shouldIgnorePath(join(root, 'cache-file'), ['cache-file/'])).toBe(false);
    expect(shouldIgnorePath('/proj/src', ['build/'])).toBe(false);
    expect(shouldIgnorePath('/proj/x.ts', [])).toBe(false);                    // no patterns
  });

  it('does not throw on non-existent paths and still string-matches', () => {
    expect(shouldIgnorePath('/no/such/dir/file.ts')).toBe(false);  // lstat fails -> swallowed
    expect(shouldIgnorePath('/no/such/dir/file.png')).toBe(true);  // binary check still applies
  });
});

describe('storagePathFor', () => {
  it('returns the POSIX-normalized relative path for in-tree files', () => {
    expect(storagePathFor('/proj/src/service.ts', '/proj')).toBe('src/service.ts');
    expect(storagePathFor('/proj/a/b/c.ts', '/proj')).toBe('a/b/c.ts');
  });

  it('collapses backslash separators to POSIX (the normalizeContextPath contract)', () => {
    expect(storagePathFor('/proj/src\\sub\\file.ts', '/proj')).toBe('src/sub/file.ts');
  });

  it('returns the normalized absolute path for out-of-tree files', () => {
    expect(storagePathFor('/elsewhere/x.ts', '/proj')).toBe('/elsewhere/x.ts');
  });

  it('diverges between an in-tree file and an equally-named out-of-tree file', () => {
    // The two callers (FileWatcher + reindex hook) MUST produce different keys here,
    // or an out-of-tree edit would collide with an in-tree chunk.
    expect(storagePathFor('/proj/src/dup.ts', '/proj')).toBe('src/dup.ts');
    expect(storagePathFor('/outside/dup.ts', '/proj')).toBe('/outside/dup.ts');
    expect(storagePathFor('/proj/src/dup.ts', '/proj'))
      .not.toBe(storagePathFor('/outside/dup.ts', '/proj'));
  });
});
