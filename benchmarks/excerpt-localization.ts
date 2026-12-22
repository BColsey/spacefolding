/**
 * Sensitivity check for the excerpt selector in isolation. Give it the known
 * file from the parent commit. This skips retrieval and chunking entirely.
 * No source, diffs or commit messages appear in the report.
 */
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeExcerpt } from '../src/core/code-excerpt.js';
import { estimateTokens } from '../src/providers/token-estimator.js';
import { buildQuery, messageNamesAnyFile } from './generate-commit-tasks.js';
import { canonicalJson, readImplementationIdentity, sha256 } from './input-identity.js';
import { coveredRegions, editRegions, prefixControl } from './pack-coverage.js';
import { isBenchmarkTestPath } from './source-files.js';
import { isSafeRepoRelativePath } from './task-success/paths.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const corpora = [
  ['django', '.py', '0a2bc6d88ffd7918ca9bbe039ec2f4ed7dd639c9'],
  ['typescript', '.ts', 'f3d3968058b5ee0f1c78dc1484a287d9f33bf638'],
  ['rust', '.rs', 'd1fc603d1788cc3c0eebdb94a45a61c4f33b1674'],
  ['kubernetes', '.go', '870565d3713d0c8d69f7959d0ce61a4a5ce66e3b'],
] as const;
const budgets = [256, 512, 1024];
const sampleSize = 100;

function sample(name: string, extension: string, revision: string) {
  const git = (...args: string[]) => execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
    cwd: join(root, 'corpora', name), encoding: 'utf8', maxBuffer: 32 << 20, timeout: 60_000,
    env: { PATH: process.env.PATH, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  const history = git('log', '--no-merges', '--no-notes', '--max-count=1600', '--name-only', '-z',
    '--format=%x1e%H%x00%P%x00%s%x00%b%x00', revision, '--');
  const samples = [];
  const excluded: Record<string, number> = {};
  const reject = (reason: string) => { excluded[reason] = (excluded[reason] ?? 0) + 1; };
  for (const entry of history.split('\x1e').slice(1)) {
    const [hash, base, subject, body, ...names] = entry.split('\0');
    if (!/^[a-f0-9]{40}$/.test(hash)) throw new Error('Malformed commit record');
    if (!/^[a-f0-9]{40}$/.test(base)) { reject('unavailableParent'); continue; }
    const files = names.map(n => n.replace(/^\n/, '')).filter(path =>
      path.endsWith(extension) && !isBenchmarkTestPath(path) && !/(^|\/)(vendor|generated|target|dist|build)\//.test(path));
    const path = files[0];
    if (files.length !== 1 || !isSafeRepoRelativePath(path)) { reject('fileScope'); continue; }
    const query = buildQuery(subject, body);
    if (query.length < 12 || messageNamesAnyFile(subject + '\n' + body, files)) { reject('query'); continue; }
    const oid = git('ls-tree', base, '--', path).match(/^100(?:644|755) blob ([a-f0-9]{40})\t/)?.[1];
    if (!oid) { reject('noOldFile'); continue; }
    const size = Number(git('cat-file', '-s', oid));
    if (size < 4097 || size > 131072) { reject('size'); continue; }
    const text = git('cat-file', 'blob', oid);
    if (estimateTokens(text) <= 1024 || text.includes('\0') || text.includes('\uFFFD')) { reject('sizeOrEncoding'); continue; }
    const diff = git('diff', '--no-textconv', '--no-ext-diff', '--diff-filter=M', '--unified=3', base, hash, '--', path);
    const hunks = [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map(m => ({
      path, oldStart: Number(m[1]), oldLines: Number(m[2] ?? 1), newStart: Number(m[3]), newLines: Number(m[4] ?? 1),
    }));
    if (!hunks.length || hunks.length > 10 || hunks.some(h => !h.oldLines)) { reject('unsupportedDiff'); continue; }
    try {
      const regions = editRegions(new Map([[path, text]]), hunks);
      samples.push({ hash, base, path, oid, query, text, regions });
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('Ambiguous')) throw error;
      reject('ambiguous');
    }
    if (samples.length === sampleSize) break;
  }
  if (samples.length !== sampleSize) throw new Error('Insufficient qualifying history in ' + name);
  return { samples, excluded };
}

function evaluate([name, extension, revision]: typeof corpora[number]) {
  const { samples, excluded } = sample(name, extension, revision);
  // A fixed half-cycle permutation keeps the query distribution identical.
  const rows = samples.map(({ query, text, regions, ...identity }, i) => {
    const other = samples[(i + sampleSize / 2) % sampleSize];
    if (query === other.query) throw new Error('Negative control repeats a query');
    const cells = budgets.map(budget => {
      const score = (selection: string) => {
        const tokens = estimateTokens(selection);
        if (tokens > budget) throw new Error('Selection exceeds budget');
        const hits = coveredRegions(regions, [{ path: identity.path, text: selection }]);
        return { tokens, hits };
      };
      return {
        budget, prefix: score(prefixControl(text, budget)),
        mismatched: score(codeExcerpt(other.query, text, budget) ?? ''),
        excerpt: score(codeExcerpt(query, text, budget) ?? ''),
      };
    });
    return { ...identity, querySha256: sha256(query), regions: regions.length, cells };
  });
  const summary = budgets.map((budget, i) => {
    const cells = rows.map(row => row.cells[i]);
    const sum = (get: (c: typeof cells[number]) => number | boolean) => cells.reduce((n, c) => n + Number(get(c)), 0);
    const arm = (key: 'prefix' | 'mismatched' | 'excerpt') => ({
      hits: sum(c => c[key].hits.length), tasksWithHit: sum(c => c[key].hits.length > 0),
      tokens: sum(c => c[key].tokens), empty: sum(c => !c[key].tokens),
    });
    return {
      budget, tasks: cells.length, regions: rows.reduce((n, row) => n + row.regions, 0),
      prefix: arm('prefix'), mismatched: arm('mismatched'), excerpt: arm('excerpt'),
      winsVsPrefix: sum(c => c.excerpt.hits.length > c.prefix.hits.length),
      lossesVsPrefix: sum(c => c.excerpt.hits.length < c.prefix.hits.length),
    };
  });
  return { name, revision, excluded, summary, rows };
}

async function main() {
  const implementation = await readImplementationIdentity(root);
  const results = corpora.map(evaluate);
  if (canonicalJson(implementation) !== canonicalJson(await readImplementationIdentity(root))) {
    throw new Error('Implementation changed while running the diagnostic');
  }
  console.log(JSON.stringify({
    schemaVersion: 1, kind: 'known-file-excerpt-localization', empiricalClaimMade: false,
    implementation, node: process.version, results,
  }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
