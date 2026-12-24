/** Compare two trusted builds against the same disposable, offline index.
 * See docs/howto/run-benchmarks.md for the pinned inputs and build commands. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import Database from 'better-sqlite3';
import { hashFile, readImplementationIdentity, sha256 } from './input-identity.js';
import { sourceBlobs, sourceTree } from './pack-coverage.js';
import { summarizeQueryTimes } from './profile-retrieval.js';
import { createBenchmarkSqliteArtifact } from './temp-artifacts.js';

const samples = {
  typescript: {
    ref: 'f3d3968058b5ee0f1c78dc1484a287d9f33bf638', dir: 'src/compiler', suffix: '.ts', files: 78, chunks: 1393,
    queries: '01423995fe2c1cbdab8efe3de114fbd88791199e01383f0d398f7afc968bb5ce',
  },
  django: {
    ref: '0a2bc6d88ffd7918ca9bbe039ec2f4ed7dd639c9', dir: 'django', suffix: '.py', files: 905, chunks: 1656,
    queries: 'c4219adab3e5787ff168047fd74d077f8168390f46f862d19174d941b463adc0',
  },
  rust: {
    ref: 'd1fc603d1788cc3c0eebdb94a45a61c4f33b1674', dir: 'compiler', suffix: '.rs', files: 2102, chunks: 7213,
    queries: '0be1e2190f7730afda203febbcb3129994d3e971e26026c551f6b48f24bf3ae8',
  },
  vscode: {
    ref: '4b509f76747c4142475422fa11ffd058f1a6afb3', dir: 'src/vs', suffix: '.ts', files: 6118, chunks: 17963,
    queries: '724f700cd83cec0cecb36a600a20fab55538a12422589112ae4c456bda77a7b7',
  },
};
type Project = keyof typeof samples;
type Trial = { rows: { ms: number; cpuMs: number; digest: string }[]; heapDelta: number; peakKiB: number };
const worker = fileURLToPath(new URL('./reader-worker.mjs', import.meta.url));
const bge = 'Xenova/bge-small-en-v1.5';

async function identities(paths: string[], cache?: string) {
  const modelFiles: Record<string, string> = {};
  if (cache) {
    for (const path of ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model.onnx']) {
      modelFiles[path] = await hashFile(resolve(cache, bge, path));
    }
  }
  const builds = await Promise.all(paths.map(readImplementationIdentity));
  assert.equal(builds[0].lockfileSha256, builds[1].lockfileSha256, 'Use builds with the same dependencies');
  return { builds, modelFiles, worker: await hashFile(worker) };
}

function spaced(names: string[], n: number) {
  assert(names.length >= n);
  return Array.from({ length: n }, (_, i) => names[Math.floor((i + 0.5) * names.length / n)]);
}

function inputs(project: Project, repo: string) {
  const sample = samples[project];
  const files = sourceTree(repo, sample.ref, sample.dir, true).flatMap(line => {
    const match = /^100644 blob ([a-f0-9]{40}) +(\d+)\t(.+)$/.exec(line);
    if (!match) return [];
    const [, oid, bytes, path] = match;
    if (project === 'typescript' ? !(path.endsWith('.ts') || path.endsWith('/tsconfig.json'))
      : !path.endsWith(sample.suffix) || Number(bytes) > 262144) return [];
    return [[path, oid] as const];
  });
  assert.equal(files.length, sample.files);
  const queries = project === 'vscode' ? spaced(files.map(([path]) => path), 12)
    : execFileSync('git', ['--no-replace-objects', 'log', '--no-merges', project === 'typescript' ? '-20' : '-12',
      '--format=%s', sample.ref, '--', sample.dir], {
      cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
    }).trimEnd().split('\n');
  assert.equal(sha256(JSON.stringify(queries)), sample.queries, 'Missing or different commit history');
  return { files, queries };
}

function inspect(db: string, project: Project, local: boolean, expectedPaths: number) {
  const reader = new Database(db, { readonly: true });
  try {
    const counts = reader.prepare('SELECT count(*) AS chunks, count(DISTINCT path) AS paths FROM chunks')
      .get() as { chunks: number; paths: number };
    assert.equal(counts.paths, expectedPaths);
    assert.equal(counts.chunks, samples[project].chunks);
    if (local) {
      const missing = reader.prepare('SELECT count(*) FROM chunks c LEFT JOIN chunk_embeddings e ON c.id = e.chunkId ' +
        "WHERE coalesce(json_extract(c.metadata, '$.split'), 0) = 0 AND e.chunkId IS NULL").pluck().get();
      assert.equal(missing, 0, 'Incomplete BGE index');
      const vectors = reader.prepare('SELECT model, dimensions, count(*) AS n FROM chunk_embeddings GROUP BY model, dimensions').all();
      assert.deepEqual(vectors, [{ model: 'local:' + bge + ':mean-normalized-fp32-v1', dimensions: 384, n: 1334 }]);
    }
    if (project !== 'typescript') return { counts };
    const names = reader.prepare("SELECT name FROM code_symbols WHERE length(name) > 6 AND kind IN ('function', 'method') " +
      'GROUP BY name HAVING count(*) = 1 ORDER BY name').pluck().all() as string[];
    const direct = spaced(names, 20);
    assert.equal(sha256(JSON.stringify(direct)), '1402701a06d44018e08d98556d5ea2d9633aff954615b4062313a6036a955051');
    return { counts, direct };
  } finally {
    reader.close();
  }
}

// Check all four runs, including the first search, before reporting a timing.
export function compareTrials(runs: Trial[], count: number, warmed: boolean) {
  assert.equal(runs.length, 4);
  assert(count > 1);
  const responses = runs[0].rows.map(row => row.digest);
  assert.equal(responses.length, count);
  for (const run of runs) {
    assert.deepEqual(run.rows.map(row => row.digest), responses, 'Reader responses changed');
    assert(Number.isFinite(run.heapDelta) && Number.isFinite(run.peakKiB) && run.peakKiB > 0);
    for (const { ms, cpuMs, digest } of run.rows) {
      assert(/^[0-9a-f]{64}$/.test(digest) && Number.isFinite(ms) && ms >= 0 && Number.isFinite(cpuMs) && cpuMs >= 0);
    }
  }
  const summarize = (...pair: Trial[]) => {
    const rows = pair.flatMap(run => run.rows.slice(warmed ? 0 : 1));
    return {
      firstMs: warmed ? [] : pair.map(run => run.rows[0].ms),
      measured: rows.length,
      ms: summarizeQueryTimes(rows.map(row => row.ms)).queryMs,
      cpuMs: summarizeQueryTimes(rows.map(row => row.cpuMs)).queryMs,
      peakKiB: Math.max(...pair.map(run => run.peakKiB)),
    };
  };
  return {
    before: summarize(runs[0], runs[3]), after: summarize(runs[1], runs[2]),
    abba: runs.map(({ heapDelta, peakKiB, rows }) => ({
      responseSha256: sha256(JSON.stringify(rows.map(r => r.digest))),
      heapDelta, peakKiB, ms: rows.map(r => r.ms), cpuMs: rows.map(r => r.cpuMs),
    })),
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    before: { type: 'string' }, after: { type: 'string' }, project: { type: 'string' },
    corpora: { type: 'string', default: 'corpora' }, 'local-cache': { type: 'string' },
  } });
  assert(values.before && values.after && values.project && Object.hasOwn(samples, values.project),
    'Pass --before DIR --after DIR --project typescript|django|rust|vscode');
  const project = values.project as Project;
  const repo = resolve(values.corpora, project);
  const cache = values['local-cache'];
  const local = cache !== undefined;
  const warmups = local ? 3 : 0;
  globalThis.fetch = async () => { throw new Error('Reader replay is offline'); };
  if (local) {
    assert(cache && project === 'typescript', '--local-cache requires a model directory and the typescript project');
    const { env } = await import('@huggingface/transformers');
    env.allowRemoteModels = false;
  }
  const config = {
    EMBEDDING_PROVIDER: local ? 'local' : 'deterministic', COMPRESSION_PROVIDER: 'deterministic',
    SPACEFOLDING_DISABLE_AST_SUBPROCESS: '1', MAX_CHUNKS: '100000',
    ...(cache ? { MODEL_PATH: resolve(cache), EMBEDDING_MODEL: bge } : {}),
  };
  for (const key of ['CHUNK_TREE_SITTER', 'CHUNK_MAX_TOKENS', 'RERANKER_PROVIDER']) delete process.env[key];
  Object.assign(process.env, config);

  const { files, queries } = inputs(project, repo);
  const paths = [values.before, values.after].map(dir => resolve(dir));
  const identity = await identities(paths, cache);
  const [before, after] = paths.map(dir => pathToFileURL(resolve(dir, 'dist/cli/index.js')).href);
  const { createPipeline }: typeof import('../src/cli/index.js') = await import(before);
  const db = createBenchmarkSqliteArtifact('reader');
  try {
    const pipeline = createPipeline(db.path);
    let indexed = 0;
    try {
      for (let i = 0; i < files.length; i += 64) {
        for (const [path, text] of sourceBlobs(repo, new Map(files.slice(i, i + 64)))) {
          if (!text.length) continue;
          await pipeline.ingest('file', text, undefined, path);
          indexed++;
        }
      }
    } finally {
      pipeline.close();
    }
    const { counts, direct } = inspect(db.path, project, local, indexed);
    const replay = (queries: string[]) => {
      const runs = [before, after, after, before].map(entry => {
        const raw = execFileSync(process.execPath, ['--expose-gc', worker], {
          input: JSON.stringify({ entry, db: db.path, queries, warmups }), encoding: 'utf8',
          env: { PATH: process.env.PATH, HOME: process.env.HOME, ...config },
        });
        return JSON.parse(raw) as Trial;
      });
      return { queries: sha256(JSON.stringify(queries)), ...compareTrials(runs, queries.length, local) };
    };
    const results = {
      [project === 'vscode' ? 'paths' : 'subjects']: replay(queries),
      ...(direct ? { direct: replay(direct) } : {}),
    };
    assert.deepEqual(await identities(paths, cache), identity, 'Build, worker or model changed during replay');
    console.log(JSON.stringify({
      project, ref: samples[project].ref, source: sha256(JSON.stringify(files)), indexed, counts,
      ...identity, node: process.version, provider: config.EMBEDDING_PROVIDER, warmups, ...results,
    }, null, 2));
  } finally {
    db.cleanup();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
