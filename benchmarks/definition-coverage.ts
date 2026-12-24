/** Offline diagnostic for exact-name requests. The compiler supplies the
 * expected body. Only the identifier is sent to the retrieval pipeline. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import ts from 'typescript';
import { DeterministicEmbeddingProvider } from '../src/providers/deterministic-embedding.js';
import { estimateTokens } from '../src/providers/token-estimator.js';
import { readImplementationIdentity, sha256 } from './input-identity.js';
import { pipelineFor, sourceBlobs, sourceTree } from './pack-coverage.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repositories = {
  spacefolding: '731f05ac4bfd4f52be9e32d45e67aec2069df9da',
  typescript: 'f3d3968058b5ee0f1c78dc1484a287d9f33bf638',
  vscode: '4b509f76747c4142475422fa11ffd058f1a6afb3',
  django: '0a2bc6d88ffd7918ca9bbe039ec2f4ed7dd639c9',
  kibana: '5d61b52fa307e601e5d476473e897e4d2b708ecd',
  superset: '09a94fa26b4c0aa1bc97629031de3cd9077caf23',
  cpython: 'ebf955df7a89ed0c7968f79faec1de49f61ed7cb',
  pyright: '7ee305848a71a931fcc6c851048ec5cab293a808',
  pandas: '9c8bc3e55188c8aff37207a74f1dd144980b8874',
  angular: '9096d453779a584f9427efbc94138291679bc5f5',
};
const samples = [
  { project: 'spacefolding', prefix: 'src/' },
  { project: 'typescript', prefix: 'src/compiler/' },
  { project: 'vscode', prefix: 'src/vs/' },
  { project: 'django', prefix: 'django/' },
  { project: 'kibana', prefix: 'src/' },
  { project: 'vscode', prefix: 'src/vs/', offset: 120 },
  { project: 'typescript', prefix: 'src/services/' },
  { project: 'kibana', prefix: 'src/', offset: 120 },
  { project: 'django', prefix: 'django/', offset: 120 },
  { project: 'superset', prefix: 'superset/' },
] as const;
// Separate paths at the same revisions. These share repository conventions
// with the original samples and are not an independent editing benchmark.
const additional = [
  { project: 'vscode', prefix: 'src/vs/', offset: 240 },
  { project: 'kibana', prefix: 'src/', offset: 240 },
  { project: 'django', prefix: 'django/', offset: 240 },
  { project: 'superset', prefix: 'superset/', offset: 120 },
  { project: 'typescript', prefix: 'src/server/' },
  { project: 'typescript', prefix: 'src/tsserver/' },
] as const;
// Partition every eligible file, including the final partial sample. Pin
// the counts so a filter change cannot silently drop a group of queries.
const external = {
  cpython: { prefix: 'Lib/', files: 646 },
  pyright: { prefix: 'packages/pyright-internal/src/', files: 183 },
  pandas: { prefix: 'pandas/', files: 276 },
  angular: { prefix: 'packages/core/src/', files: 371 },
} as const;
const sampleSize = 120;
function isExternal(name: string): name is keyof typeof external {
  return Object.hasOwn(external, name);
}

type Sample = { project: keyof typeof repositories; prefix: string; offset?: number };
type Definition = { path: string; line: number; name: string; body: string };
const maxReferenceSize = 1024;
const options = { strategy: 'structural', mode: 'focused', topK: 10 } as const;

export function coveragePlan(args: string[]): { samples: readonly Sample[]; budget: number } {
  const { values } = parseArgs({ args, options: {
    all: { type: 'boolean' }, extension: { type: 'boolean' }, external: { type: 'string' },
    budget: { type: 'string', default: '1024' },
  } });
  if ([values.all, values.extension, values.external !== undefined].filter(Boolean).length > 1) {
    throw new Error('Choose one of --all, --extension or --external.');
  }
  const budget = Number(values.budget);
  if (!Number.isSafeInteger(budget) || budget <= 0) throw new Error('Expected a positive integer for --budget.');
  const project = values.external;
  if (project !== undefined) {
    if (!isExternal(project)) throw new Error(`Expected --external to name one of ${Object.keys(external).join(', ')}.`);
    const { prefix, files } = external[project];
    const groups = Array.from({ length: Math.ceil(files / sampleSize) },
      (_, i) => ({ project, prefix, offset: i * sampleSize }));
    return { samples: groups, budget };
  }
  return { samples: values.extension ? additional : values.all ? samples : samples.slice(0, 1), budget };
}

// Keep the original sampling rule. Sort the paths by digest before slicing,
// then ingest the selected files in path order in a fresh index per sample.
function inputs({ project, prefix, offset = 0 }: Sample, extension: string) {
  const repo = project === 'spacefolding' ? '.' : resolve('corpora', project);
  const entries = sourceTree(repo, repositories[project], prefix, true).flatMap(entry => {
    const match = /^100(?:644|755) blob ([a-f0-9]{40}) +(\d+)\t(.+)$/.exec(entry);
    if (!match) return [];
    const [, id, size, path] = match;
    if (!path.endsWith(extension) || path.endsWith('.d.ts') || /\/test|\.test\.|\.spec\./.test(path)
      || !Number(size) || Number(size) > 131072) return [];
    return [{ path, id, hash: sha256(path) }];
  });
  if (isExternal(project)) assert.equal(entries.length, external[project].files, project);
  const selected = project === 'spacefolding' ? entries
    : entries.sort((a, b) => a.hash.localeCompare(b.hash)).slice(offset, offset + sampleSize);
  assert(selected.length, `Empty source sample for ${project}`);
  const objects = new Map(selected.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    .map(f => [f.path, f.id]));
  return sourceBlobs(repo, objects);
}

function typescript(files: Map<string, string>) {
  const rows: Definition[] = [];
  for (const [path, text] of files) {
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    if ('parseDiagnostics' in source) assert.deepEqual(source.parseDiagnostics, [], path);
    function visit(node: ts.Node) {
      if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node))
        && node.body && node.name && ts.isIdentifier(node.name)) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        rows.push({ name: node.name.text, path, line, body: node.getText(source) });
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return rows;
}

function python(files: Map<string, string>): Definition[] {
  const code = `
import ast, json, sys
rows = []
for path, text in json.load(sys.stdin):
    for node in ast.walk(ast.parse(text, filename=path)):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            rows.append(dict(path=path, name=node.name, line=node.lineno, body=ast.get_source_segment(text, node)))
json.dump(rows, sys.stdout)
`;
  return JSON.parse(execFileSync('python3', ['-I', '-B', '-c', code], {
    input: JSON.stringify([...files]), encoding: 'utf8', maxBuffer: 32 * 1024 ** 2,
  }));
}

export function referenceDefinitions(files: Map<string, string>, language: 'typescript' | 'python') {
  const definitions = language === 'typescript' ? typescript(files) : python(files);
  // Count every occurrence before applying the size filter. A shorter
  // definition in another class or file can make the request ambiguous.
  const unique = new Map<string, Definition | null>();
  for (const row of definitions) unique.set(row.name, unique.has(row.name) ? null : row);
  return [...unique.values()].filter((row): row is Definition => {
    const size = row ? estimateTokens(row.body) : 0;
    // Keep the same names in the denominator at every retrieval budget.
    return size >= 256 && size <= maxReferenceSize;
  });
}

function isPython({ project }: Sample) {
  return project === 'django' || project === 'superset' || project === 'cpython' || project === 'pandas';
}

async function measure(sample: Sample, budget: number) {
  const { project } = sample;
  const language = isPython(sample) ? 'python' : 'typescript';
  const files = inputs(sample, language === 'typescript' ? '.ts' : '.py');
  const queries = referenceDefinitions(files, language);
  assert(queries.length, `No reference definitions for ${project}`);
  const { pipeline } = pipelineFor(new DeterministicEmbeddingProvider());
  try {
    for (const [path, text] of files) await pipeline.ingest(path, text, 'code', path, language);
    const chunks = pipeline.getAllChunks().filter(c => !c.metadata.split);
    assert.deepEqual(new Set(chunks.map(c => c.path)), new Set(files.keys()));
    // UUIDs change on each ingest. Bind the numeric references in each
    // result to the complete ordered list of indexed paths and text.
    const indexSha256 = sha256(JSON.stringify(chunks.map(c => [c.path, c.text])));
    const byId = new Map(chunks.map((c, i) => [c.id, i]));
    const rows = [];
    for (const { path, name, line, body } of queries) {
      const result = await pipeline.retrieve(name, budget, options);
      assert.equal(result.targetBudget, budget);
      assert.equal(result.totalTokens, result.chunks.reduce((n, c) => n + estimateTokens(c.text), 0));
      assert(result.totalTokens <= budget);
      assert(!result.retrieval.some(c => c.reasons.some(reason => reason.includes('retrieval unavailable'))));
      const pool = result.retrieval.map(c => byId.get(c.chunkId)).filter(i => i !== undefined);
      const available = new Set(pool);
      const rank = pool.findIndex(i => chunks[i].path === path && chunks[i].text.includes(body)) + 1;
      let hit = false;
      const selection = result.chunks.map(c => {
        const from = c.metadata.compressedFrom;
        const i = byId.get(typeof from === 'string' ? from : c.id);
        assert(i !== undefined && available.delete(i) && chunks[i].path === c.path);
        assert.equal(c.tokensEstimate, estimateTokens(c.text));
        if (from === undefined) {
          assert.equal(c.text, chunks[i].text);
        } else if (!c.text.startsWith('Task: ')) {
          const source = c.text.replace(/^\[…\]\n/, '').replace(/\n\[…\]$/, '');
          assert(`\n${chunks[i].text}\n`.includes(`\n${source}\n`));
        }
        if (c.path === path && c.text.includes(body)) {
          assert(chunks[i].text.includes(body));
          hit = true;
        }
        return [i, from === undefined ? sha256(c.text) : null];
      });
      rows.push({ name, path, line, size: estimateTokens(body), rank, hit, tokens: result.totalTokens, pool, selection });
    }
    const large = rows.filter(row => row.size > 512);
    return {
      ...sample, commit: repositories[project], files: files.size, sha256: sha256(JSON.stringify([...files])), indexSha256,
      queries: rows.length, hits: rows.filter(row => row.hit).length, inPool: rows.filter(row => row.rank).length,
      large: large.length, largeHits: large.filter(row => row.hit).length, rows,
    };
  } finally {
    pipeline.close();
  }
}

async function main(args: string[]) {
  const { samples: selected, budget } = coveragePlan(args);
  process.env.SPACEFOLDING_DISABLE_AST_SUBPROCESS = '1';
  delete process.env.CHUNK_TREE_SITTER;
  process.env.MAX_CHUNKS = '10000';
  const implementation = await readImplementationIdentity(root);
  const pythonVersion = selected.some(isPython) ? execFileSync('python3', ['-I', '-V'], { encoding: 'utf8' }).trim() : undefined;
  const results = [];
  for (const sample of selected) results.push(await measure(sample, budget));
  assert.deepEqual(await readImplementationIdentity(root), implementation);
  console.log(JSON.stringify({
    implementation, node: process.version, typescript: ts.version, python: pythonVersion, options, budget,
    embedding: 'deterministic', parser: 'regex', results,
  }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
}
