import {
  closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, type BigIntStats,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { normalizeContextPath } from './ingester.js';

export const DEFAULT_IGNORES = [
  '.cache', '.git', '.hg', '.next', '.svn', '.turbo', '.venv', '__pycache__',
  'build', 'coverage', 'data', 'dist', 'node_modules', 'out', 'target', 'vendor', 'venv',
];
export const BINARY_EXTENSIONS = [
  '.png', '.jpg', '.jpeg', '.gif', '.ico', '.woff', '.woff2', '.ttf', '.eot',
  '.svg', '.webp', '.mp3', '.mp4', '.zip', '.gz', '.tar', '.db',
];

// Dotenv files, credentials and private keys, whether or not Git ignores them.
const PRIVATE_NAME = /^(\.env(rc|[.~].*)?|.+\.env|\.npmrc|\.netrc|\.pypirc|\.git-credentials|credentials|client_secret.*\.json|id_(rsa|dsa|ecdsa|ed25519)(_sk)?(\..+)?|.+\.(pem|key|ppk|p12|pfx|jks))$/i;

/** Never index these. Templates such as .env.example hold no secrets and stay. */
export function isPrivateFile(path: string): boolean {
  const name = basename(path);
  return PRIVATE_NAME.test(name) && !/(^|\.)(example|sample|template|dist)(\.env)?$/i.test(name);
}

export function projectRootFor(root: string): string {
  try { return realpathSync(root); } catch { return resolve(root); }
}

function readVerifiedFile(path: string, before: BigIntStats): string | null {
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const fd = openSync(path, flags);
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) return null;
    return readFileSync(fd, 'utf-8');
  } finally {
    closeSync(fd);
  }
}

/** @internal Reject a replaced parent or leaf before reading and pin the verified open file. */
export function readTextFileForIngest(path: string): string | null {
  try {
    const before = lstatSync(path, { bigint: true });
    if (!before.isFile() || relative(path, realpathSync.native(path)) !== '') return null;
    return readVerifiedFile(path, before);
  } catch { return null; }
}

// Missing and non-regular ignore files supply no rules. A failed read of an
// actual ignore file leaves selection unknown for the entire subtree.
function ignoreLines(root: string, name = '.gitignore'): string[] | null {
  const path = join(root, name);
  try {
    const before = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!before?.isFile()) return [];
    const text = readVerifiedFile(path, before);
    return text === null ? null : text.replace(/^\uFEFF/, '').split(/\r?\n/);
  } catch (error) {
    // In a linked worktree .git is a file, so nothing can exist below it.
    return (error as NodeJS.ErrnoException).code === 'ENOTDIR' ? [] : null;
  }
}

// Preserve the trimmed list used by callers of this helper. Project walks
// need the original lines because leading and escaped spaces are literal.
export function loadGitignorePatterns(root: string): string[] {
  return (ignoreLines(root) ?? []).map(line => line.trim()).filter(line => line.length > 0 && !line.startsWith('#'));
}

function projectPattern(line: string): string {
  if (line.startsWith('#')) return '';
  if (!line.endsWith(' ')) return line;
  let end = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === ' ') continue;
    if (line[i] === '\\') i++;
    end = i + 1;
  }
  return line.slice(0, end);
}

const namedClasses = new Map([
  ['alnum', 'a-zA-Z0-9'], ['alpha', 'a-zA-Z'], ['blank', ' \\t'], ['cntrl', '\\x00-\\x1f\\x7f'],
  ['digit', '0-9'], ['graph', '\\x21-\\x7e'], ['lower', 'a-z'], ['print', '\\x20-\\x7e'],
  ['punct', '\\x21-\\x2f\\x3a-\\x40\\x5b-\\x60\\x7b-\\x7e'], ['space', '\\t\\n\\r '],
  ['upper', 'A-Z'], ['xdigit', 'a-fA-F0-9'],
]);

// Parse Git's bracket syntax before building a RegExp. A literal such as
// "\d" in a bracket matches d, and a negated set still cannot match '/'.
function bracket(pattern: string, i: number) {
  const negate = pattern[i] === '!' || pattern[i] === '^';
  if (negate) i++;
  const literal = () => {
    if (pattern[i] === '\\') i++;
    return pattern[i++];
  };
  const escape = (ch: string) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0');
  let chars = '';
  while (i < pattern.length) {
    if (pattern[i] === ']' && chars) {
      return { source: '(?!/)[' + (negate ? '^' : '') + chars + ']', end: i };
    }
    if (pattern.startsWith('[:', i)) {
      const end = pattern.indexOf(':]', i + 2);
      if (end >= 0) {
        const members = namedClasses.get(pattern.slice(i + 2, end));
        if (!members) return null;
        chars += members;
        i = end + 2;
        continue;
      }
    }
    const first = literal();
    if (!first) return null;
    chars += escape(first);
    if (pattern[i] === '-' && pattern[i + 1] !== ']') {
      i++;
      const last = literal();
      if (!last) return null;
      // Git retains the first member when the range is descending.
      if (last > first) chars += '-' + escape(last);
    }
  }
  return null;
}

function globPattern(pattern: string): string | null {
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
      const group = bracket(pattern, i + 1);
      if (!group) return null;
      result += group.source;
      i = group.end;
    } else if (ch === '\\') {
      if (i + 1 === pattern.length) return null;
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
    const source = globPattern(pattern);
    if (source === null) continue;
    const matcher = new RegExp(`${anchored ? '^' : '(^|/)'}${source}$`, 's');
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
  if (path.split('/').some(part => DEFAULT_IGNORES.includes(part)) || isPrivateFile(path)) return true;
  const lower = path.toLowerCase();
  return BINARY_EXTENSIONS.some(ext => lower.endsWith(ext));
}

function outsideRoot(rel: string): boolean {
  return rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel);
}

/** @internal Storage normalizes both separators. A literal POSIX backslash
 * would otherwise give two different filesystem entries the same key. */
export function hasLiteralBackslash(path: string): boolean {
  return sep === '/' && path.includes('\\');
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
  return createScanIgnore(root, () => {});
}

/** The nearest folder at or above `root` that Git treats as a repository, or `root` itself. */
export function enclosingRepository(root: string): string {
  for (let dir = root; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir;
    if (dir === dirname(dir)) return root;
  }
}

/** @internal Signal each unavailable ignore file once so an incomplete scan cannot delete entries.
 * Without `defaults`, only Git's rules and private files count, not names such as build or data. */
export function createScanIgnore(root: string, onUnreadable: () => void, defaults = true): (path: string) => boolean {
  root = resolve(root);
  const repository = enclosingRepository(root);
  let unknown = false;
  // Rules above the chosen folder apply below it, as in Git. If they ignore the
  // folder itself, the caller still chose it, so only its own rules count.
  const chosen = repository !== root && scanRules(repository, repository, () => { unknown = true; }, false)(root) && !unknown;
  return scanRules(chosen ? root : repository, root, onUnreadable, defaults);
}

function scanRules(top: string, root: string, onUnreadable: () => void, defaults: boolean): (path: string) => boolean {
  const rootDepth = relative(top, root).split(sep).filter(Boolean).length;
  const cache = new Map<string, IgnoreRule[] | null>();
  const includedDirectories = new Set<string>();
  const nested = new Map<string, boolean>();
  return (filePath: string) => {
    const path = resolve(filePath);
    const rel = relative(root, path);
    if (rel === '') return false;
    if (outsideRoot(rel) || hasLiteralBackslash(rel)) return true;
    const parts = relative(top, path).split(sep);
    let dir = top;
    const ancestors: Array<{ depth: number; rules: IgnoreRule[] }> = [];
    for (let i = 0; i < parts.length; i++) {
      // A nested repository or submodule has its own rules. The outer ones end here.
      const repository = nested.get(dir) ?? existsSync(join(dir, '.git'));
      nested.set(dir, repository);
      if (repository) ancestors.length = 0;
      if (i >= rootDepth && (defaults ? matchesDefaultIgnore(parts[i]) : isPrivateFile(parts[i]))) return true;
      let rules = cache.get(dir);
      if (rules === undefined) {
        const lines = ignoreLines(dir);
        // .gitignore outranks the repository's private exclude file.
        const excluded = repository ? ignoreLines(dir, join('.git', 'info', 'exclude')) : [];
        rules = lines === null || excluded === null ? null : compileRules([...excluded, ...lines].map(projectPattern));
        cache.set(dir, rules);
        if (rules === null) onUnreadable();
      }
      if (rules === null) return true;
      if (rules.length) ancestors.push({ depth: i, rules });
      // Recheck the filesystem even for familiar names. A directory may have become a symlink.
      const current = join(dir, parts[i]);
      if (i < rootDepth) { dir = current; continue; }
      let directory = i < parts.length - 1;
      try {
        const stat = lstatSync(current);
        // A file that replaced a directory has no child rules or descendants.
        if (!stat.isDirectory() && (directory || !stat.isFile())) return true;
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
