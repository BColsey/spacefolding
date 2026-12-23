import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import Database from 'better-sqlite3';
import type { EmbeddingProvider } from '../src/types/index.js';
import type { BenchmarkCorpusSource } from './temp-artifacts.js';

/** Bump when the indexed bytes, configuration, or identity encoding changes. */
export const BENCHMARK_IDENTITY_VERSION = 2;
export function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
export async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}

export interface HashableCorpusSource extends BenchmarkCorpusSource { filePath?: string }
export interface CorpusIdentity { sha256: string; fileCount: number; bytes: number }
interface FileIdentity { path: string; sha256: string; bytes: number }
function corpusIdentity(files: FileIdentity[]): CorpusIdentity {
  return { sha256: sha256(canonicalJson(files)), fileCount: files.length, bytes: files.reduce((n, f) => n + f.bytes, 0) };
}
function signature(path: string): string {
  const s = statSync(path, { bigint: true });
  return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
}

/** Dataset/snapshot JSON stays resident for its existing parser, but identity binds to these exact loaded bytes. */
export function readBenchmarkInput(path: string) {
  const before = signature(path);
  const bytes = readFileSync(path);
  if (signature(path) !== before) throw new Error(`Benchmark input mutated while reading: ${path}`);
  const digest = sha256(bytes);
  return {
    bytes, sha256: digest,
    assertUnchanged: async () => {
      if (signature(path) !== before || await hashFile(path) !== digest || signature(path) !== before) {
        throw new Error(`Benchmark input mutated: ${path}`);
      }
    },
  };
}

/** Disk-backed immutable input for BOTH ingestion and grep. Only one file is read at a time. */
export async function freezeBenchmarkInputs(sources: HashableCorpusSource[]) {
  const dir = mkdtempSync(join(tmpdir(), 'spacefolding-inputs-'));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  process.once('exit', cleanup);
  const files: FileIdentity[] = [];
  const signatures: Array<string | null> = [];
  const frozen: BenchmarkCorpusSource[] = [];
  const paths = new Set<string>();
  try {
    for (const [i, source] of sources.entries()) {
      if (paths.has(source.path)) throw new Error(`Duplicate corpus path: ${source.path}`);
      paths.add(source.path);
      const target = join(dir, String(i));
      const before = source.filePath ? signature(source.filePath) : null;
      const hash = createHash('sha256');
      let bytes = 0;
      const input = source.filePath ? createReadStream(source.filePath) : [Buffer.from(source.getContent())];
      await pipeline(input, new Transform({ transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk); bytes += chunk.length; callback(null, chunk);
      } }), createWriteStream(target));
      if (source.filePath && signature(source.filePath) !== before) throw new Error(`Benchmark input mutated: ${source.path}`);
      files.push({ path: source.path, sha256: hash.digest('hex'), bytes });
      signatures.push(before);
      frozen.push({ path: source.path, getContent: () => readFileSync(target, 'utf-8') });
    }
    const assertUnchanged = async () => {
      for (const [i, source] of sources.entries()) {
        const hash = source.filePath ? await hashFile(source.filePath) : sha256(source.getContent());
        if (hash !== files[i].sha256 || (source.filePath && signature(source.filePath) !== signatures[i])) {
          throw new Error(`Benchmark input mutated: ${source.path}`);
        }
      }
    };
    return { sources: frozen, identity: corpusIdentity(files), assertUnchanged, cleanup: () => {
      process.off('exit', cleanup); cleanup();
    } };
  } catch (error) {
    process.off('exit', cleanup); cleanup(); throw error;
  }
}

export interface ImplementationIdentity { sourceSha256: string; runtimeSha256: string; lockfileSha256: string }
/** Hash dirty implementation bytes as well as the compiled JS actually imported by the harness. */
export async function readImplementationIdentity(root: string): Promise<ImplementationIdentity> {
  const collect = (dir: string, extensions: RegExp): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    return e.isDirectory() ? collect(path, extensions) : extensions.test(e.name) ? [path] : [];
  });
  const hashPaths = async (paths: string[]) => {
    const hash = createHash('sha256');
    for (const path of paths.sort()) hash.update(canonicalJson([relative(root, path), await hashFile(path)]));
    return hash.digest('hex');
  };
  return {
    sourceSha256: await hashPaths([
      ...collect(join(root, 'src'), /\.(ts|json)$/),
      ...collect(join(root, 'benchmarks'), /\.ts$/),
      ...collect(join(root, 'scripts'), /\.(py|json)$/),
    ]),
    runtimeSha256: await hashPaths(collect(join(root, 'dist'), /\.(js|json)$/)),
    lockfileSha256: await hashFile(join(root, 'package-lock.json')),
  };
}

export function benchmarkCacheKey(corpus: CorpusIdentity, indexing: unknown, compression: unknown, implementation: ImplementationIdentity): string {
  return sha256(canonicalJson({ formatVersion: BENCHMARK_IDENTITY_VERSION, corpus, indexing, compression, implementation, nodeVersion: process.version }));
}

/** SQLite online backup produces ONE complete file; atomic rename is the only publication point. */
export async function publishBenchmarkCache(dbPath: string, cachePath: string, assertUnchanged: () => Promise<void>): Promise<void> {
  const temp = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
  const db = new Database(dbPath, { readonly: true });
  try {
    await assertUnchanged();
    await db.backup(temp);
    await assertUnchanged();
    renameSync(temp, cachePath);
  } finally {
    db.close();
    rmSync(temp, { force: true });
  }
}

/** Observe provider failures even when a retrieval arm can fall back to text. */
export function observeEmbeddingProvider(provider: EmbeddingProvider) {
  const embeddingObservation = { attempts: 0, successes: 0, failures: 0, dimensions: [] as number[] };
  const embeddingProvider: EmbeddingProvider = {
    quality: provider.quality,
    close: () => provider.close?.(),
    embedBatch: texts => provider.embedBatch(texts),
    embed: async text => {
      embeddingObservation.attempts++;
      try {
        const vector = await provider.embed(text);
        if (vector.length === 0 || !vector.every(Number.isFinite)) throw new Error('Invalid query embedding');
        embeddingObservation.successes++;
        embeddingObservation.dimensions.push(vector.length);
        return vector;
      } catch (error) { embeddingObservation.failures++; throw error; }
    },
  };
  return { embeddingProvider, embeddingObservation };
}

export interface EmbeddingCompleteness {
  dimensions: number | null;
  eligibleChunks: number;
  storedVectors: number;
  missingVectors: number;
  incompatibleVectors: number;
  complete: boolean;
}
export function measureEmbeddingCompleteness(
  chunks: Array<{ id: string; childrenIds?: string[]; metadata?: { split?: boolean } }>,
  getEmbedding: (id: string) => { embedding: number[]; model: string } | null,
  expectedModel: string,
): EmbeddingCompleteness {
  const eligible = chunks.filter((c) => !c.childrenIds?.length && c.metadata?.split !== true);
  let storedVectors = 0;
  let incompatibleVectors = 0;
  let dimensions: number | null = null;
  for (const chunk of eligible) {
    const vector = getEmbedding(chunk.id);
    if (!vector) continue;
    storedVectors++;
    if (vector.embedding.length > 0 && dimensions === null) dimensions = vector.embedding.length;
    if (vector.model !== expectedModel || vector.embedding.length === 0 || vector.embedding.length !== dimensions || !vector.embedding.every(Number.isFinite)) incompatibleVectors++;
  }
  const missingVectors = eligible.length - storedVectors;
  return { dimensions, eligibleChunks: eligible.length, storedVectors, missingVectors, incompatibleVectors,
    complete: eligible.length > 0 && missingVectors === 0 && incompatibleVectors === 0 };
}
