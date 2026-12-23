import { readFileSync } from 'node:fs';
import { join, posix, resolve, win32 } from 'node:path';
import { corpusCompressionManifestDetails } from './corpus-compression.js';
import { loadCorpusSnapshot } from './dataset-loaders.js';
import type { CliOptions, E2ETask } from './e2e-benchmark.js';
import {
  canonicalJson, freezeBenchmarkInputs, readBenchmarkInput, readImplementationIdentity, sha256,
  type HashableCorpusSource,
} from './input-identity.js';
import { resolveEmbeddingManifest, resolveIndexingConfiguration, type BenchmarkRunIdentity } from './manifest.js';
import { knownArtifactsUnchanged, readRuntimeArtifacts } from './runtime-artifacts.js';
import { projectRelativePath, walkBenchmarkSourceFiles } from './source-files.js';

export const E2E_SETTINGS = { maxTokens: 50_000, topK: 15, currentHops: 2, selectedHops: 0 } as const;

function configuration() {
  const embedding = resolveEmbeddingManifest('production');
  if (!['deterministic', 'local'].includes(embedding.requestedProvider)) {
    throw new Error('E2E supports EMBEDDING_PROVIDER=deterministic or local.');
  }
  // E2E uses EMBEDDING_PROVIDER, independently of the ranking runner's BENCH_EMBEDDING.
  return { ...resolveIndexingConfiguration({ ...process.env, BENCH_EMBEDDING: embedding.regime }), embedding };
}

function liveSources(root: string): HashableCorpusSource[] {
  return walkBenchmarkSourceFiles(join(root, 'src'), { extensions: ['.ts'] }).map(filePath => ({
    filePath, path: projectRelativePath(root, filePath), getContent: () => readFileSync(filePath, 'utf8'),
  }));
}

function snapshotSources(path: string, bytes: Buffer): HashableCorpusSource[] {
  const files = loadCorpusSnapshot(path, bytes);
  return files.map(file => {
    const name = file.path;
    if (!name || name === '.' || name === '..' || name.includes('\\') || name.includes('\0')
        || name.startsWith('../') || name.endsWith('/') || win32.isAbsolute(name)
        || /^[a-z]:/i.test(name) || posix.normalize(name) !== name) {
      throw new Error('Expected a normalized repository-relative snapshot path, got ' + JSON.stringify(name));
    }
    return { path: name, getContent: () => file.content };
  });
}

/** Freeze exactly what both arms and the codebase baseline will read. */
export async function freezeE2EInputs(
  root: string, options: CliOptions, tasks: E2ETask[], dataset?: ReturnType<typeof readBenchmarkInput>,
) {
  const indexing = configuration();
  const snapshotPath = options.corpusSnapshot ? resolve(root, options.corpusSnapshot) : null;
  const snapshot = snapshotPath ? readBenchmarkInput(snapshotPath) : null;
  const sources = snapshot && snapshotPath ? snapshotSources(snapshotPath, snapshot.bytes) : liveSources(root);
  if (!sources.length) throw new Error('Empty E2E corpus.');
  const paths = new Set(sources.map(source => source.path));
  const missing = new Set(tasks.flatMap(task => task.expectedFiles.filter(file => !paths.has(file))));
  if (missing.size) throw new Error('E2E expected files missing from corpus: ' + [...missing].join(', '));

  const frozen = await freezeBenchmarkInputs(sources);
  try {
    const implementation = await readImplementationIdentity(root);
    const strategies = {
      current: { baseStrategy: 'hybrid', rerankerMode: 'none' },
      selected: { baseStrategy: options.strategy, rerankerMode: 'none' },
    } as const;
    const compression = corpusCompressionManifestDetails(null);
    const runtime = await readRuntimeArtifacts(root, indexing, compression, strategies);
    const identity: BenchmarkRunIdentity = {
      formatVersion: 2,
      datasetSha256: dataset?.sha256 ?? sha256(canonicalJson(tasks)),
      snapshotSha256: snapshot?.sha256 ?? null,
      corpus: frozen.identity, implementation, indexing: { ...indexing, runtimeArtifacts: runtime.indexing },
      retrieval: { depth: E2E_SETTINGS.topK, strategies, rerankerMaxWorkers: 0, grepBudget: 0, grepRounds: 0 },
    };

    const assertUnchanged = async () => {
      await dataset?.assertUnchanged();
      await snapshot?.assertUnchanged();
      await frozen.assertUnchanged();
      const current = configuration();
      const artifacts = await readRuntimeArtifacts(root, current, compression, strategies);
      if (canonicalJson(current) !== canonicalJson(indexing)
          || !knownArtifactsUnchanged(runtime.indexing, artifacts.indexing)
          || canonicalJson(await readImplementationIdentity(root)) !== canonicalJson(implementation)
          || (!snapshot && canonicalJson(liveSources(root).map(f => f.path)) !== canonicalJson([...paths]))) {
        throw new Error('E2E corpus, configuration or implementation changed during evaluation.');
      }
    };
    return { sources: frozen.sources, cleanup: frozen.cleanup, identity, snapshotPath, assertUnchanged };
  } catch (error) {
    frozen.cleanup();
    throw error;
  }
}
