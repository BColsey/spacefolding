/**
 * Storage scale benchmark — cold ingest, vec0 reopen, and retrieval latency at
 * increasing corpus sizes. Check the hit count and whether vec0 is reused.
 * A rebuild count of zero means the in-memory fallback was used.
 *
 * Deterministic embeddings (no GPU) — this measures the storage/index path, not
 * embedding quality.
 *
 * Usage:
 *   npx tsx benchmarks/scale-benchmark.ts --corpus corpora/django --max-files 1000
 *   npx tsx benchmarks/scale-benchmark.ts --corpus corpora/rust            # whole corpus
 */
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { DeterministicEmbeddingProvider } from '../src/providers/deterministic-embedding.js';
import { SQLiteRepository } from '../src/storage/repository.js';
import { createBenchmarkSqliteArtifact } from './temp-artifacts.js';

const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.py', '.rs', '.go', '.java', '.kt', '.rb', '.php', '.c', '.cc', '.cpp', '.h', '.hpp', '.cs', '.swift', '.scala']);

function walkCodeFiles(dir: string, limit: number, out: string[] = []): string[] {
  let entries: string[];
  try { entries = readdirSync(dir); } catch { return out; }
  for (const name of entries.sort()) {
    if (out.length >= limit) break;
    const full = join(dir, name);
    let st;
    try { st = lstatSync(full); } catch { continue; }
    if (st.isDirectory()) {
      if (name === 'node_modules' || name === '.git' || name === 'target' || name === 'dist' || name === 'vendor') continue;
      walkCodeFiles(full, limit, out);
    } else if (st.isFile() && CODE_EXT.has(name.slice(name.lastIndexOf('.')).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

function parseArgs(argv: string[]) {
  const opts: { corpus: string; maxFiles: number | null } = { corpus: '', maxFiles: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--corpus') opts.corpus = argv[++i]!;
    else if (argv[i] === '--max-files') {
      opts.maxFiles = Number(argv[++i]);
      if (!Number.isSafeInteger(opts.maxFiles) || opts.maxFiles <= 0) throw new Error('--max-files requires a positive integer');
    }
  }
  if (!opts.corpus) throw new Error('--corpus required');
  return opts;
}

async function ingest(corpus: string, files: string[], dbPath: string) {
  const embedder = new DeterministicEmbeddingProvider();
  const coldStart = Date.now();
  const repo = new SQLiteRepository(dbPath);
  try {
    let chunks = 0;
    let probe: number[] | undefined;
    for (const file of files) {
      let content: string;
      try { content = readFileSync(file, 'utf-8'); } catch { continue; }
      const id = `c${chunks}`;
      repo.storeChunk({
        id, source: 'scale', type: 'code', text: content, timestamp: Date.now(),
        path: relative(corpus, file), tokensEstimate: Math.ceil(content.length / 4),
        childrenIds: [], metadata: {},
      });
      const embedding = await embedder.embed(content.slice(0, 2000));
      probe ??= embedding;
      repo.storeEmbedding(id, embedding, 'deterministic-scale');
      chunks++;
    }
    if (!probe) throw new Error('No readable code files in ' + corpus);
    repo.initVectorIndex(probe.length);
    return {
      probe, chunks, coldMs: Date.now() - coldStart,
      memAfterIngest: Math.round(process.memoryUsage().rss / 1024 / 1024),
      rebuildsBefore: repo.getVectorIndexRebuildCount(),
    };
  } finally {
    repo.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const files = walkCodeFiles(opts.corpus, opts.maxFiles ?? Infinity);
  if (!files.length) throw new Error('No code files found in ' + opts.corpus);
  const db = createBenchmarkSqliteArtifact('scale');
  try {
    const { probe, chunks, coldMs, memAfterIngest, rebuildsBefore } = await ingest(opts.corpus, files, db.path);

    const reopenStart = Date.now();
    const reopened = new SQLiteRepository(db.path);
    try {
      reopened.initVectorIndex(probe.length);
      const reopenMs = Date.now() - reopenStart;
      const rebuildCount = reopened.getVectorIndexRebuildCount();
      if (rebuildCount !== rebuildsBefore) throw new Error('Vector index rebuilt on reopen');

      const vStart = Date.now();
      const hits = reopened.searchByVector(probe, 20);
      const vMs = Date.now() - vStart;
      if (hits.length !== Math.min(20, chunks)) throw new Error('Incomplete vector search after reopen');
      console.log(JSON.stringify({
        corpus: opts.corpus, files: files.length, chunks, embeddingDim: probe.length,
        coldIngestMs: coldMs, coldIngestSec: +(coldMs / 1000).toFixed(2),
        reopenMs, reopenSec: +(reopenMs / 1000).toFixed(3), vecRebuildCount: rebuildCount,
        vectorSearch20Ms: vMs, vectorSearch20Hits: hits.length, rssMbAfterIngest: memAfterIngest,
      }, null, 2));
    } finally {
      reopened.close();
    }
  } finally {
    db.cleanup();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
