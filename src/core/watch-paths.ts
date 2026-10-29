import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { normalizeContextPath } from './ingester.js';

export const DEFAULT_IGNORES = [
  '.cache', '.git', '.hg', '.next', '.svn', '.turbo', '.venv', '__pycache__',
  'build', 'coverage', 'data', 'dist', 'node_modules', 'out', 'target', 'vendor', 'venv',
];
export const BINARY_EXTENSIONS = [
  '.png', '.jpg', '.jpeg', '.gif', '.ico', '.woff', '.woff2', '.ttf', '.eot',
  '.svg', '.webp', '.mp3', '.mp4', '.zip', '.gz', '.tar', '.db',
];

export function projectRootFor(root: string): string {
  try { return realpathSync(root); } catch { return resolve(root); }
}

export function loadGitignorePatterns(root: string): string[] {
  const path = join(root, '.gitignore');
  if (!existsSync(path)) return [];
  try {
    if (lstatSync(path).isSymbolicLink()) return [];
    return readFileSync(path, 'utf-8').split(/\r?\n/).map(line => line.trim())
      .filter(line => line.length > 0 && !line.startsWith('#'));
  } catch { return []; }
}

function globPattern(pattern: string): string {
  let result = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        i++;
        if (pattern[i + 1] === '/') { i++; result += '(?:.*/)?'; }
        else result += '.*';
      } else result += '[^/]*';
    } else if (ch === '?') result += '[^/]';
    else if (ch === '[') {
      const end = pattern.indexOf(']', i + 1);
      if (end > i + 1) {
        const chars = pattern.slice(i + 1, end).replace(/^!/, '^');
        result += `[${chars}]`; i = end;
      } else result += '\\[';
    } else if (ch === '\\' && i + 1 < pattern.length) {
      result += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    } else result += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return result;
}

function applyPatterns(path: string, patterns: readonly string[], isDirectory: boolean, ignored = false): boolean {
  for (let pattern of patterns) {
    const negate = pattern.startsWith('!');
    if (negate) pattern = pattern.slice(1);
    if (pattern.endsWith('/') && !isDirectory) continue;
    const anchored = pattern.startsWith('/') || pattern.replace(/\/$/, '').includes('/');
    pattern = pattern.replace(/^\//, '').replace(/\/$/, '');
    if (!pattern) continue;
    if (new RegExp(`${anchored ? '^' : '(^|/)'}${globPattern(pattern)}$`).test(path)) ignored = !negate;
  }
  return ignored;
}

export function shouldIgnorePath(filePath: string, gitignorePatterns: readonly string[] = []): boolean {
  try { if (lstatSync(filePath).isSymbolicLink()) return true; } catch { /* deleted path */ }
  const path = normalizeContextPath(filePath);
  if (path.split('/').some(part => DEFAULT_IGNORES.includes(part))) return true;
  if (BINARY_EXTENSIONS.some(ext => path.toLowerCase().endsWith(ext))) return true;
  const parts = path.split('/');
  for (let i = 0; i < parts.length; i++) {
    let directory = i < parts.length - 1;
    if (!directory) { try { directory = lstatSync(filePath).isDirectory(); } catch { /* deleted file */ } }
    if (applyPatterns(parts.slice(0, i + 1).join('/'), gitignorePatterns, directory)) return true;
  }
  return false;
}

/** One snapshot per walk; watcher/hook events create a fresh snapshot. */
export function createProjectIgnore(root: string): (path: string) => boolean {
  root = resolve(root);
  const cache = new Map<string, string[]>();
  const patternsFor = (dir: string) => {
    if (!cache.has(dir)) cache.set(dir, loadGitignorePatterns(dir));
    return cache.get(dir)!;
  };
  return (filePath: string) => {
    const path = resolve(filePath);
    const rel = relative(root, path);
    if (rel === '') return false;
    if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return true;
    const parts = rel.split(/[\\/]/);
    let dir = root;
    const rules: Array<{ dir: string; patterns: string[] }> = [];
    for (let i = 0; i < parts.length; i++) {
      rules.push({ dir, patterns: patternsFor(dir) });
      const current = join(dir, parts[i]);
      let directory = i < parts.length - 1;
      try {
        const stat = lstatSync(current);
        if (stat.isSymbolicLink()) return true;
        directory = stat.isDirectory();
      } catch { /* deleted path */ }
      if (shouldIgnorePath(relative(root, current))) return true;
      let ignored = false;
      for (const rule of rules) ignored = applyPatterns(normalizeContextPath(relative(rule.dir, current)), rule.patterns, directory, ignored);
      // An excluded parent cannot be rescued by a nested .gitignore.
      if (ignored) return true;
      dir = current;
    }
    return false;
  };
}

/** Most-specific allowed filesystem root; inline snapshots never use this inference. */
export function owningProjectRoot(filePath: string, roots: readonly string[]): string | undefined {
  const path = projectRootFor(filePath);
  return roots.filter(root => {
    const rel = relative(root, path);
    return rel === '' || (rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel));
  }).sort((a, b) => b.length - a.length)[0];
}

export function storagePathFor(filePath: string, root: string): string {
  const relativePath = relative(resolve(root), resolve(filePath));
  if (relativePath && relativePath !== '..' && !relativePath.startsWith('../') && !isAbsolute(relativePath)) {
    return normalizeContextPath(relativePath);
  }
  return normalizeContextPath(filePath);
}
