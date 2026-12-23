import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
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
    if (!lstatSync(path).isFile()) return [];
    return readFileSync(path, 'utf-8').split(/\r?\n/).map(line => line.trim())
      .filter(line => line.length > 0 && !line.startsWith('#'));
  } catch { return []; }
}

function globPattern(pattern: string): string {
  let result = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*') {
      const start = i;
      while (pattern[i + 1] === '*') i++;
      // Only a full ** component can consume slashes. For example, **.ts is just *.ts.
      const recursive = i > start && (start === 0 || pattern[start - 1] === '/');
      if (recursive && pattern[i + 1] === '/') { i++; result += '(?:.*/)?'; }
      else if (recursive && i + 1 === pattern.length) result += '.*';
      else result += '[^/]*';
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

type IgnoreRule = { matcher: RegExp; directoriesOnly: boolean; ignore: boolean };

function compileRules(patterns: readonly string[]): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (let pattern of patterns) {
    const negate = pattern.startsWith('!');
    if (negate) pattern = pattern.slice(1);
    const directoriesOnly = pattern.endsWith('/');
    if (directoriesOnly) pattern = pattern.slice(0, -1);
    const anchored = pattern.includes('/');
    if (pattern.startsWith('/')) pattern = pattern.slice(1);
    if (!pattern) continue;
    const matcher = new RegExp(`${anchored ? '^' : '(^|/)'}${globPattern(pattern)}$`);
    rules.push({ matcher, directoriesOnly, ignore: !negate });
  }
  return rules;
}

function applyRules(path: string, rules: IgnoreRule[], isDirectory: boolean, ignored = false): boolean {
  // The last applicable rule wins within each .gitignore.
  for (let i = rules.length - 1; i >= 0; i--) {
    const rule = rules[i];
    if ((!rule.directoriesOnly || isDirectory) && rule.matcher.test(path)) return rule.ignore;
  }
  return ignored;
}

/** @internal Match normalized keys without resolving them against the process working directory. */
export function matchesDefaultIgnore(path: string): boolean {
  if (path.split('/').some(part => DEFAULT_IGNORES.includes(part))) return true;
  const lower = path.toLowerCase();
  return BINARY_EXTENSIONS.some(ext => lower.endsWith(ext));
}

function outsideRoot(rel: string): boolean {
  return rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel);
}

export function shouldIgnorePath(filePath: string, gitignorePatterns: readonly string[] = []): boolean {
  let directory = false;
  try {
    const stat = lstatSync(filePath);
    if (!stat.isDirectory() && !stat.isFile()) return true;
    directory = stat.isDirectory();
  } catch { /* deleted path */ }
  const path = normalizeContextPath(filePath);
  if (matchesDefaultIgnore(path)) return true;
  if (!gitignorePatterns.length) return false;
  const rules = compileRules(gitignorePatterns);
  const parts = path.split('/');
  for (let i = 0; i < parts.length; i++) {
    if (applyRules(parts.slice(0, i + 1).join('/'), rules, i < parts.length - 1 || directory)) return true;
  }
  return false;
}

/** One snapshot per walk; watcher/hook events create a fresh snapshot. */
export function createProjectIgnore(root: string): (path: string) => boolean {
  root = resolve(root);
  const cache = new Map<string, IgnoreRule[]>();
  const includedDirectories = new Set<string>();
  return (filePath: string) => {
    const path = resolve(filePath);
    const rel = relative(root, path);
    if (rel === '') return false;
    if (outsideRoot(rel)) return true;
    const parts = rel.split(/[\\/]/);
    if (parts.includes('..')) return true;
    let dir = root;
    const ancestors: Array<{ depth: number; rules: IgnoreRule[] }> = [];
    for (let i = 0; i < parts.length; i++) {
      if (matchesDefaultIgnore(parts[i])) return true;
      let rules = cache.get(dir);
      if (!rules) {
        rules = compileRules(loadGitignorePatterns(dir));
        cache.set(dir, rules);
      }
      if (rules.length) ancestors.push({ depth: i, rules });
      // Recheck the filesystem even for familiar names. A directory may have become a symlink.
      const current = join(dir, parts[i]);
      let directory = i < parts.length - 1;
      try {
        const stat = lstatSync(current);
        if (!stat.isDirectory() && !stat.isFile()) return true;
        directory = stat.isDirectory();
      } catch { /* deleted path */ }
      if (!directory || !includedDirectories.has(current)) {
        let ignored = false;
        for (const ancestor of ancestors) {
          const key = parts.slice(ancestor.depth, i + 1).join('/');
          ignored = applyRules(key, ancestor.rules, directory, ignored);
        }
        // An excluded parent cannot be rescued by a nested .gitignore.
        if (ignored) return true;
        if (directory) includedDirectories.add(current);
      }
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
    return !outsideRoot(rel);
  }).sort((a, b) => b.length - a.length)[0];
}

export function storagePathFor(filePath: string, root: string): string {
  const relativePath = relative(resolve(root), resolve(filePath));
  if (relativePath && !outsideRoot(relativePath)) {
    return normalizeContextPath(relativePath);
  }
  return normalizeContextPath(filePath);
}
