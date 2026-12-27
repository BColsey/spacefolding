/**
 * Offline diagnostic on the retained calibration set or pinned ContextBench
 * subsets. Only the public query and pre-fix source reach the
 * retriever. Nothing from the base commit is checked out or executed.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeExcerpt } from '../src/core/code-excerpt.js';
import { ContextIngester } from '../src/core/ingester.js';
import { ContextRouter, DEFAULT_ROUTING_CONFIG } from '../src/core/router.js';
import { ContextScorer } from '../src/core/scorer.js';
import { PipelineOrchestrator } from '../src/pipeline/orchestrator.js';
import { SimpleDependencyAnalyzer } from '../src/providers/dependency-analyzer.js';
import { DeterministicCompressionProvider } from '../src/providers/deterministic-compression.js';
import { DeterministicEmbeddingProvider } from '../src/providers/deterministic-embedding.js';
import { characterBudget, estimateTokens } from '../src/providers/token-estimator.js';
import { SQLiteRepository } from '../src/storage/repository.js';
import type { ContextChunk, EmbeddingProvider } from '../src/types/index.js';
import { corpusCompressionManifestDetails } from './corpus-compression.js';
import { canonicalJson, measureEmbeddingCompleteness, readBenchmarkInput, readImplementationIdentity, sha256 } from './input-identity.js';
import { benchmarkEmbeddingStorageIdentity, resolveIndexingConfiguration } from './manifest.js';
import { readRuntimeArtifacts } from './runtime-artifacts.js';
import { isBenchmarkTestPath } from './source-files.js';
import { isSafeRepoRelativePath } from './task-success/paths.js';
import { parseTaskSuccessDataset, toTaskSuccessPublicTask } from './task-success/schema.js';
import type { TaskPatchHunk } from './task-success/types.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const calibration = join(root, 'benchmarks/task-success/calibration/qualification-v2');
const strategies = ['structural', 'text'] as const;
const chunking = { strategy: 'auto', maxTokens: 2000, overlapTokens: 200 } as const;
const topK = 10;
type Source = { path: string; text: string };
export type ReadInput = { query: string; initial: Source[]; ranked: string[] };
type PublicCase = { id: string; base: string; text: string; contexts: Source[] };

// The projection digest also selects the source scope. An annotation can
// never extend the set of files read from a base revision.
export const projections = [
  { project: 'django/django', issues: 129, sha256: 'b50c6765c220f169ebad9d187a96c0b46134f837d52a6f426fffead60f91a0f5' },
  { project: 'cli/cli', issues: 70, sha256: '56b06c1b25ee2f20e522b66c85dcfd6b30e0c9a8b285c06fb44b50bb102b7b6a' },
  { project: 'clap-rs/clap', issues: 36, sha256: 'c7f6c1c3b739dfdd29c7bd7273172408253c418a0c7d1ba86514a02a8f700e69' },
  { project: 'vuejs/core', issues: 15, sha256: 'a020fe4dcea9d8b8f70c85fb23412760190626f12a9645ed731b7ca6002e0574' },
] as const;
type Project = typeof projections[number]['project'];

function inScope(path: string, project?: Project): boolean {
  if (!isSafeRepoRelativePath(path)) return false;
  switch (project) {
    case 'django/django': return path.startsWith('django/') && path.endsWith('.py');
    case 'cli/cli': return path.endsWith('.go') && !isBenchmarkTestPath(path)
      && !/(^|\/)(?:testdata|vendor|acceptance|script)\//.test(path);
    case 'clap-rs/clap': return /^(?:clap_\w+\/)?src\/.*\.rs$/.test(path);
    case 'vuejs/core': return /^packages\/[^/]+\/src\/.*\.ts$/.test(path) && !isBenchmarkTestPath(path);
    default: return path.startsWith('src/');
  }
}

function git(cwd: string, args: string[], input?: string): Buffer {
  return execFileSync('git', ['--no-replace-objects', ...args], {
    cwd, input, timeout: 15_000, maxBuffer: 32 * 1024 * 1024,
    env: { PATH: process.env.PATH, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
  });
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function sourceTree(repo: string, base: string, prefix?: string, sizes = false): string[] {
  if (!/^[a-f0-9]{40}$/.test(base)) throw new Error('Expected a full base commit ID');
  const args = ['ls-tree', sizes ? '-rlz' : '-rz', base, '--', ...(prefix ? [prefix] : [])];
  return utf8.decode(git(repo, args)).split('\0');
}

// Read regular source blobs by object ID. Never follow paths from a task or
// inspect the live working tree, test files, fix history or benchmark artifacts.
export function baseSources(base: string, cache: Map<string, string>, repo: string, project?: Project): Map<string, string> {
  const objects = new Map<string, string>();
  const entries = sourceTree(repo, base, project ? undefined : 'src');
  for (const entry of entries) {
    if (!entry || !inScope(entry.slice(entry.indexOf('\t') + 1), project)) continue;
    const match = /^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/.exec(entry);
    if (!match) throw new Error('Unexpected calibration source entry');
    objects.set(match[2], match[1]);
  }
  if (!objects.size) throw new Error(`No calibration sources at ${base}`);
  return sourceBlobs(repo, objects, cache);
}

export function sourceBlobs(repo: string, objects: Map<string, string>, cache = new Map<string, string>()) {
  const missing = [...new Set(objects.values())].filter(oid => !cache.has(oid));
  if (missing.length) {
    // One process per revision. Git reports sizes in bytes, including for
    // empty files and UTF-8 input, and terminates each blob with a newline.
    const batch = git(repo, ['cat-file', '--batch'], missing.join('\n') + '\n');
    let offset = 0;
    for (const oid of missing) {
      const end = batch.indexOf(10, offset);
      const [id, kind, size] = batch.toString('ascii', offset, end).split(' ');
      const next = end + 1 + Number(size);
      if (end < 0 || id !== oid || kind !== 'blob' || !/^\d+$/.test(size) || batch[next] !== 10) {
        throw new Error(`Invalid Git batch response for ${oid}`);
      }
      const text = utf8.decode(batch.subarray(end + 1, next));
      if (text.includes('\0')) throw new Error(`Invalid source blob ${oid}`);
      cache.set(oid, text);
      offset = next + 1;
    }
    if (offset !== batch.length) throw new Error('Unexpected extra Git batch data');
  }
  return new Map([...objects].map(([path, oid]) => [path, cache.get(oid)!]));
}

function surrounded(text: string): string {
  return `\n${text}\n`;
}

// Some public annotations are numbered tool output. Require consecutive
// numbers throughout, and allow only a final empty line to omit its tab.
function unnumber(text: string): string | null {
  const first = /^(\d+)\t/.exec(text);
  if (!first) return null;
  const lines = text.split('\n');
  if (lines.length < 2) return null;
  for (let i = 0; i < lines.length; i++) {
    const number = String(Number(first[1]) + i);
    if (lines[i].startsWith(number + '\t')) lines[i] = lines[i].slice(number.length + 1);
    else if (i === lines.length - 1 && lines[i] === number) lines[i] = '';
    else return null;
  }
  return lines.join('\n').replace(/^\n+|\n+$/g, '');
}

function uniqueBlock(source: string, text: string): boolean {
  const target = surrounded(text);
  const start = source.indexOf(target);
  return !!text.trim() && start >= 0 && start === source.lastIndexOf(target);
}

/** Use the human annotation only when it maps unambiguously to the base blob.
 * File coordinates in this dataset can differ from the annotated content. */
export function annotatedRegions(files: Map<string, string>, contexts: Source[], project: Project) {
  const regions: Source[] = [];
  const excluded = { outsideScope: 0, missingFile: 0, unaligned: 0, duplicate: 0 };
  let numbered = 0;
  for (const { path, text } of contexts) {
    if (!inScope(path, project)) { excluded.outsideScope++; continue; }
    const file = files.get(path);
    if (file === undefined) { excluded.missingFile++; continue; }
    let body = text.replace(/^\n+|\n+$/g, '');
    const source = surrounded(file);
    let decoded = false;
    if (!uniqueBlock(source, body)) {
      const stripped = unnumber(body);
      if (!stripped || !uniqueBlock(source, stripped)) { excluded.unaligned++; continue; }
      body = stripped;
      decoded = true;
    }
    if (regions.some(r => r.path === path && r.text === body)) {
      excluded.duplicate++;
    } else {
      regions.push({ path, text: body });
      if (decoded) numbered++;
    }
  }
  return { regions, excluded, numbered };
}

/** Include unchanged context lines so a brace or a common one-line deletion cannot earn a hit. */
export function editRegions(files: Map<string, string>, hunks: TaskPatchHunk[]): Source[] {
  return hunks.map(({ path, oldStart, oldLines }) => {
    const source = files.get(path);
    const lines = source?.split('\n') ?? [];
    if (lines.at(-1) === '') lines.pop();
    if (!source || !Number.isSafeInteger(oldStart) || !Number.isSafeInteger(oldLines)
      || oldStart < 1 || oldLines < 1 || oldStart + oldLines - 1 > lines.length) {
      throw new Error(`Missing or invalid pre-fix region at ${path}:${oldStart}`);
    }
    const text = lines.slice(oldStart - 1, oldStart - 1 + oldLines).join('\n');
    const blob = surrounded(source.endsWith('\n') ? source.slice(0, -1) : source);
    if (!uniqueBlock(blob, text)) {
      throw new Error(`Ambiguous pre-fix region at ${path}:${oldStart}`);
    }
    return { path, text };
  });
}

/** Zero-based hunk indices. A hit needs one contiguous, complete, path-matched block. */
export function coveredRegions(regions: Source[], chunks: Array<Pick<ContextChunk, 'path' | 'text'>>): number[] {
  return regions.flatMap(({ path, text }, i) => chunks.some(chunk =>
    chunk.path === path && surrounded(chunk.text).includes(surrounded(text))) ? [i] : []);
}

// Large annotations can exceed every individual chunk. Also measure the
// distinct nonblank lines we can locate unambiguously in the original file.
export function evidenceTargets(files: Map<string, string>, regions: Source[]) {
  const byPath = new Map<string, Set<string>>();
  for (const { path, text } of regions) {
    const lines = byPath.get(path) ?? new Set<string>();
    for (const line of text.split('\n')) if (line.trim() && line.trim() !== '[…]') lines.add(line);
    byPath.set(path, lines);
  }
  const unique = new Set<string>();
  for (const [path, lines] of byPath) {
    const seen = new Set<string>();
    for (const line of files.get(path)!.split('\n')) {
      if (!lines.has(line)) continue;
      const key = path + '\0' + line;
      if (seen.has(line)) unique.delete(key);
      else unique.add(key);
      seen.add(line);
    }
  }
  const count = (chunks: Array<Pick<ContextChunk, 'path' | 'text'>>) => {
    const hits = new Set<string>();
    for (const { path, text } of chunks) {
      if (!path || !byPath.has(path)) continue;
      for (const line of text.split('\n')) {
        const key = path + '\0' + line;
        if (unique.has(key)) hits.add(key);
      }
    }
    return hits.size;
  };
  return { regions, lines: unique.size, files, count };
}

// A different unit of selection. Buy each raw pre-fix file at most once,
// at the rank of its first non-parent chunk. Skip files that cannot fit.
// This control never sees the issue annotations or the packed text.
export function selectWholeFiles(files: ReadonlyMap<string, string>, pool: Pick<ContextChunk, 'path'>[], budget: number) {
  const selected: Source[] = [];
  let tokens = 0;
  for (const path of new Set(pool.map(chunk => chunk.path))) {
    const text = path ? files.get(path) : undefined;
    if (!path || text === undefined) throw new Error('Candidate missing from the source snapshot');
    const cost = estimateTokens(text);
    if (!cost || tokens + cost > budget) continue;
    selected.push({ path, text });
    tokens += cost;
  }
  return { selected, tokens };
}

export function prefixControl(text: string, tokens: number): string {
  const chars = characterBudget(tokens);
  if (text.length <= chars) return text;
  const end = text.lastIndexOf('\n', chars);
  return end > 0 ? text.slice(0, end) : '';
}

// Follow-up read policies after a fixed pack. Whole keeps the control above.
// The others split what remains across the paths left, rounding up and
// carrying unspent space forward. A file that fits its share is read in
// full; otherwise take one excerpt, or nothing when the policy has none.
// Unseen scores a window as Match does but ignores lines already shown.
export const readPolicies = ['whole', 'prefix', 'match', 'unseen'] as const;
export type ReadPolicy = typeof readPolicies[number];

/** `examined` counts the UTF-8 bytes the selector had to read: each returned
 * whole file, the returned opening lines, or every scored line of a
 * candidate. It is not a measure of total agent cost. */
export function selectReads(
  files: ReadonlyMap<string, string>, { query, initial }: ReadInput, paths: Iterable<string>, policy: ReadPolicy, budget: number,
) {
  const order = [...new Set(paths)];
  if (policy === 'whole') {
    const { selected, tokens } = selectWholeFiles(files, order.map(path => ({ path })), budget);
    return { selected, tokens, items: selected.length, examined: selected.reduce((n, s) => n + Buffer.byteLength(s.text), 0) };
  }
  const selected: Source[] = [];
  let tokens = 0, examined = 0;
  order.forEach((path, i) => {
    const text = files.get(path);
    if (text === undefined) throw new Error('Candidate missing from the source snapshot');
    const share = Math.ceil((budget - tokens) / (order.length - i));
    const item = estimateTokens(text) <= share ? text
      : policy === 'prefix' ? prefixControl(text, share)
      : codeExcerpt(query, text, share, policy === 'unseen'
        ? initial.filter(item => item.path === path).map(item => item.text) : []);
    // A prefix needs only what it returns. A scored window reads every line.
    examined += Buffer.byteLength(policy === 'prefix' ? item ?? '' : text);
    if (!item) return;
    selected.push({ path, text: item });
    tokens += estimateTokens(item);
  });
  return { selected, tokens, items: selected.length, examined };
}

type Result = Pick<Awaited<ReturnType<PipelineOrchestrator['retrieve']>>,
  'chunks' | 'totalTokens' | 'targetBudget' | 'hardBudget' | 'retrieval'>;

function candidatePool(originals: Map<string, ContextChunk>, result: Result) {
  return result.retrieval.map(({ chunkId }) => {
    const original = originals.get(chunkId);
    if (!original) throw new Error('Missing retrieval candidate');
    return original;
  }).filter(c => !c.metadata.split);
}

export function measurePack(targets: ReturnType<typeof evidenceTargets>, originals: Map<string, ContextChunk>, result: Result) {
  const { regions, count } = targets;
  const tokens = result.chunks.reduce((n, c) => n + estimateTokens(c.text), 0);
  if (tokens !== result.totalTokens || !(tokens <= result.targetBudget && result.targetBudget <= result.hardBudget)) {
    throw new Error('Inconsistent or over-budget content');
  }
  const pool = candidatePool(originals, result);
  const available = new Set(pool.map(c => c.id));
  if (available.size !== pool.length) throw new Error('Duplicate retrieval candidate');
  const files = selectWholeFiles(targets.files, pool, result.targetBudget);
  const whole: ContextChunk[] = [];
  const prefixes: Source[] = [];
  const excerpts: Source[] = [];
  for (const chunk of result.chunks) {
    const from = chunk.metadata.compressedFrom;
    const sourceId = typeof from === 'string' ? from : chunk.id;
    const original = originals.get(sourceId);
    if (!available.delete(sourceId) || !original?.path || original.path !== chunk.path
      || estimateTokens(chunk.text) !== chunk.tokensEstimate) throw new Error('Invalid or duplicate packed chunk');
    if (from === undefined) {
      if (chunk.text !== original.text) throw new Error('Whole chunk differs from indexed text');
      whole.push(chunk);
      continue;
    }
    if (chunk.id !== `${sourceId}__compressed`) throw new Error('Invalid compressed chunk ID');
    // The control gets the full amount actually spent on this chunk, including
    // any clipping markers. Only source in the original chunk earns credit.
    prefixes.push({ path: original.path, text: prefixControl(original.text, chunk.tokensEstimate) });
    const text = chunk.text.replace(/^\[…\]\n/, '').replace(/\n\[…\]$/, '');
    if (!text || !surrounded(original.text).includes(surrounded(text))) continue;
    excerpts.push({ path: original.path, text });
  }
  const wholeTokens = whole.reduce((n, c) => n + c.tokensEstimate, 0);
  const prefix = [...whole, ...prefixes];
  const packed = [...whole, ...excerpts];
  return {
    tokens, wholeTokens, fileTokens: files.tokens, fileCount: files.selected.length,
    prefixTokens: prefixes.reduce((n, c) => n + estimateTokens(c.text), wholeTokens),
    pool: coveredRegions(regions, pool),
    rankedFiles: coveredRegions(regions, files.selected),
    whole: coveredRegions(regions, whole),
    prefix: coveredRegions(regions, prefix),
    packed: coveredRegions(regions, packed),
    lines: { eligible: targets.lines, pool: count(pool), rankedFiles: count(files.selected),
      whole: count(whole), prefix: count(prefix), packed: count(packed) },
    poolSha256: sha256(canonicalJson(pool.map(c => [c.path, c.metadata.splitIndex, c.text]))),
    contentSha256: sha256(canonicalJson(result.chunks.map(c => [c.path, c.text]))),
  };
}

interface Observation extends ReturnType<typeof measurePack> {
  id: string;
  strategy: typeof strategies[number];
  budget: number;
  regions: number;
}

export function summarize(rows: Observation[]) {
  const sum = (get: (row: Observation) => number) => rows.reduce((n, row) => n + get(row), 0);
  return {
    tasks: rows.length, regions: sum(r => r.regions),
    pool: sum(r => r.pool.length), whole: sum(r => r.whole.length),
    rankedFiles: sum(r => r.rankedFiles.length), fileTokens: sum(r => r.fileTokens),
    fileTasksWithHit: sum(r => Number(r.rankedFiles.length > 0)), emptyFilePacks: sum(r => Number(!r.fileCount)),
    prefix: sum(r => r.prefix.length), packed: sum(r => r.packed.length),
    wholeTasksWithHit: sum(r => Number(r.whole.length > 0)),
    prefixTasksWithHit: sum(r => Number(r.prefix.length > 0)),
    tasksWithHit: sum(r => Number(r.packed.length > 0)),
    winsVsPrefix: sum(r => Number(r.packed.length > r.prefix.length)),
    lossesVsPrefix: sum(r => Number(r.packed.length < r.prefix.length)),
    tokens: sum(r => r.tokens), prefixTokens: sum(r => r.prefixTokens), wholeTokens: sum(r => r.wholeTokens),
    lines: {
      eligible: sum(r => r.lines.eligible), pool: sum(r => r.lines.pool), rankedFiles: sum(r => r.lines.rankedFiles),
      whole: sum(r => r.lines.whole),
      prefix: sum(r => r.lines.prefix), packed: sum(r => r.lines.packed),
      winsVsPrefix: sum(r => Number(r.lines.packed > r.lines.prefix)),
      lossesVsPrefix: sum(r => Number(r.lines.packed < r.lines.prefix)),
    },
  };
}

// Adjacent revisions share most of their code. Reuse only exact embedding
// inputs in this process. Each index is still built from scratch.
export async function calibrationEmbedding(): Promise<EmbeddingProvider> {
  const provider = process.env.BENCH_EMBEDDING ?? 'deterministic';
  if (provider === 'deterministic') return new DeterministicEmbeddingProvider();
  if (provider !== 'local') throw new Error('BENCH_EMBEDDING must be deterministic or local');
  const { env } = await import('@huggingface/transformers');
  env.allowRemoteModels = false;
  const { LocalEmbeddingProvider } = await import('../src/providers/local-embedding.js');
  const model = new LocalEmbeddingProvider();
  const cache = new Map<string, number[]>();
  const embed = async (text: string) => {
    const vector = cache.get(text) ?? await model.embed(text);
    cache.set(text, vector);
    return vector;
  };
  return { quality: model.quality, embed, embedBatch: texts => Promise.all(texts.map(embed)) };
}

// A working vector search can lose every place in the fused top ten.
// Check it at the storage boundary so those genuine misses stay in the data.
class CalibrationRepository extends SQLiteRepository {
  vectorHits = 0;

  override searchByVector(...args: Parameters<SQLiteRepository['searchByVector']>) {
    const hits = super.searchByVector(...args);
    this.vectorHits += hits.length;
    return hits;
  }
}

export function pipelineFor(embedding: EmbeddingProvider) {
  const storage = new CalibrationRepository(':memory:');
  const pipeline = new PipelineOrchestrator(
    storage,
    new ContextScorer(DEFAULT_ROUTING_CONFIG, embedding),
    new ContextRouter(DEFAULT_ROUTING_CONFIG),
    new DeterministicCompressionProvider(),
    new SimpleDependencyAnalyzer(),
    new ContextIngester(estimateTokens, chunking),
    embedding,
  );
  return { pipeline, storage };
}

function loadCases(args: string[]) {
  if (args.length) {
    if (args[0] !== '--contextbench' || args.length !== 3) {
      throw new Error('Usage: pack-coverage.ts [--contextbench <input.json> <repository>]');
    }
    const input = readBenchmarkInput(args[1]);
    const project = projections.find(p => p.sha256 === input.sha256)?.project;
    if (!project) throw new Error('Unexpected ContextBench input. See benchmarks/PACK-COVERAGE.md for pinned projections.');
    const cases: PublicCase[] = JSON.parse(input.bytes.toString('utf8'));
    return { input, cases, project, repo: resolve(args[2]) };
  }
  const input = readBenchmarkInput(join(calibration, 'qualified.json'));
  const manifest = JSON.parse(readFileSync(join(calibration, 'manifest.json'), 'utf8'));
  const artifact = manifest.artifacts.find((a: { kind: string }) => a.kind === 'qualified-dataset');
  const { tasks } = parseTaskSuccessDataset(JSON.parse(input.bytes.toString('utf8')));
  if (input.sha256 !== artifact?.sha256 || tasks.length !== manifest.retention.retainedTaskCount) {
    throw new Error('Calibration dataset does not match qualification manifest');
  }
  const cases = tasks.map(task => {
    const { id, text } = toTaskSuccessPublicTask(task);
    return { id, text, base: task.repository.baseRevision, hunks: task.goldPatch.hunks };
  });
  return { input, cases, project: undefined, repo: root };
}

export async function runCoverage(
  args = process.argv.slice(2),
  budgets = [512, 1024, 2048, 4096],
  observe?: (input: ReadInput, targets: ReturnType<typeof evidenceTargets>, row: Observation) => void,
) {
  process.env.SPACEFOLDING_DISABLE_AST_SUBPROCESS = '1';
  delete process.env.CHUNK_TREE_SITTER;
  process.env.MAX_CHUNKS = '10000';
  process.env.EMBEDDING_MODEL = 'Xenova/bge-small-en-v1.5';
  const { input, cases, project, repo } = loadCases(args);
  const implementation = await readImplementationIdentity(root);
  const cache = new Map<string, string>();
  const rows: Observation[] = [];
  const snapshots = [];
  const embedding = await calibrationEmbedding();
  const indexing = resolveIndexingConfiguration();
  const runtime = async () => (await readRuntimeArtifacts(root, indexing, corpusCompressionManifestDetails(null), {})).indexing;
  const artifacts = await runtime();
  if (!artifacts.complete) throw new Error('Missing runtime artifacts. Cache the local model before running offline.');
  for (const task of cases) {
    const { id, text, base } = task;
    const files = baseSources(base, cache, repo, project);
    const { pipeline, storage } = pipelineFor(embedding);
    try {
      for (const [path, source] of files) await pipeline.ingest('file', source, undefined, path);
      const chunks = pipeline.getAllChunks();
      const vectors = measureEmbeddingCompleteness(chunks, id => storage.getEmbedding(id),
        benchmarkEmbeddingStorageIdentity(indexing.embedding));
      if (!vectors.complete || new Set(chunks.map(c => c.path)).size !== files.size) {
        throw new Error(`Incomplete index for ${id}`);
      }
      const originals = new Map(chunks.map(c => [c.id, c]));
      const { regions, excluded, numbered } = 'contexts' in task
        ? annotatedRegions(files, task.contexts, project!)
        : { regions: editRegions(files, task.hunks), excluded: undefined, numbered: undefined };
      const targets = evidenceTargets(files, regions);
      snapshots.push({ id, base, files: files.size, vectors, excluded, numbered, sha256: sha256(canonicalJson([...files])) });
      for (const strategy of strategies) {
        let pool: string | undefined;
        for (const budget of budgets) {
          const before = storage.vectorHits;
          const result = await pipeline.retrieve(text, budget, { strategy, topK, mode: 'focused' });
          if (result.retrieval.some(r => r.reasons.some(reason => reason.includes('retrieval unavailable')))
            || (strategy === 'structural' && embedding.quality === 'local' && storage.vectorHits === before)) {
            throw new Error(`Missing retrieval evidence for ${id} (${strategy})`);
          }
          const ids = JSON.stringify(result.retrieval.map(r => r.chunkId));
          if (pool !== undefined && ids !== pool) throw new Error(`Candidate order drift for ${id}`);
          pool = ids;
          const row = { id, strategy, budget, regions: regions.length, ...measurePack(targets, originals, result) };
          rows.push(row);
          observe?.({
            query: text,
            initial: result.chunks.map(c => ({ path: c.path!, text: c.text })),
            ranked: candidatePool(originals, result).map(c => c.path!),
          }, targets, row);
        }
      }
    } finally {
      pipeline.close();
    }
    if (project) console.error(`Completed ${snapshots.length}/${cases.length} (${id})`);
  }
  await input.assertUnchanged();
  if (canonicalJson(implementation) !== canonicalJson(await readImplementationIdentity(root))
    || canonicalJson(artifacts) !== canonicalJson(await runtime())) {
    throw new Error('Implementation or artifacts changed during calibration');
  }
  const summary = strategies.flatMap(strategy => budgets.map(budget => ({
    strategy, budget, ...summarize(rows.filter(r => r.strategy === strategy && r.budget === budget)),
  })));
  return {
    schemaVersion: 2, kind: 'pre-fix-pack-coverage', empiricalClaimMade: false,
    dataset: project ? `ContextBench/${project}` : 'qualification-v2', datasetSha256: input.sha256, implementation, node: process.version,
    config: { embedding: indexing.embedding, artifacts, chunking, topK, mode: 'focused', structural: 'regex', budgets, strategies },
    summary, snapshots, rows,
  };
}

export type PackCoverageReport = Awaited<ReturnType<typeof runCoverage>>;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCoverage().then(report => console.log(JSON.stringify(report, null, 2)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
