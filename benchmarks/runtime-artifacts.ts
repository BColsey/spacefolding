import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { canonicalJson, hashFile, sha256 } from './input-identity.js';
import type { BenchmarkIndexingConfiguration, StrategyMetadata } from './manifest.js';
import type { CorpusCompressionManifestDetails } from './corpus-compression.js';

export interface ArtifactFingerprint {
  status: 'verified' | 'unknown' | 'not-applicable';
  sha256: string | null;
}
export interface RuntimeArtifactSet {
  complete: boolean;
  artifacts: Record<string, ArtifactFingerprint>;
}
/** Unknown inputs stay explicitly unknown; only verified bytes can support cache/eligibility. */
export function knownArtifactsUnchanged(before: RuntimeArtifactSet, after: RuntimeArtifactSet): boolean {
  return Object.entries(before.artifacts).every(([key, value]) => value.status !== 'verified' || canonicalJson(value) === canonicalJson(after.artifacts[key]));
}
const absent = (): ArtifactFingerprint => ({ status: 'not-applicable', sha256: null });
const unknown = (): ArtifactFingerprint => ({ status: 'unknown', sha256: null });

/** Hash actual files, including changed bytes behind an unchanged model/package name. */
export async function fingerprintArtifactFiles(paths: string[]): Promise<ArtifactFingerprint> {
  if (paths.length === 0) return unknown();
  try {
    const entries: Array<[string, string]> = [];
    for (const path of [...new Set(paths)].sort()) {
      const before = statSync(path, { bigint: true });
      if (!before.isFile()) return unknown();
      const hash = await hashFile(path);
      const after = statSync(path, { bigint: true });
      if (before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) return unknown();
      entries.push([resolve(path), hash]);
    }
    return { status: 'verified', sha256: sha256(canonicalJson(entries)) };
  } catch { return unknown(); }
}

async function fingerprintTree(root: string, excluded: string[] = []): Promise<ArtifactFingerprint> {
  try {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (['__pycache__', '.git', '.cache', ...excluded].includes(entry.name) || entry.name.endsWith('.pyc')) continue;
        const path = join(dir, entry.name);
        if (entry.isSymbolicLink() && statSync(path).isDirectory()) throw new Error('Unresolved runtime directory alias');
        if (entry.isDirectory()) walk(path);
        else if (statSync(path).isFile()) files.push(path); // HF snapshots use file symlinks into blobs.
      }
    };
    walk(root);
    return await fingerprintArtifactFiles(files);
  } catch { return unknown(); }
}

function pythonModelPath(modelId: string, env: NodeJS.ProcessEnv): string | null {
  if (isAbsolute(modelId) && existsSync(modelId)) return modelId;
  const hub = env.HF_HUB_CACHE ?? env.HUGGINGFACE_HUB_CACHE ?? join(env.HF_HOME ?? join(homedir(), '.cache', 'huggingface'), 'hub');
  const repo = join(hub, `models--${modelId.replaceAll('/', '--')}`);
  try {
    const revision = readFileSync(join(repo, 'refs', 'main'), 'utf8').trim();
    if (!/^[a-f0-9]{40}$/.test(revision)) return null;
    return join(repo, 'snapshots', revision);
  } catch { return null; }
}

async function pythonFingerprint(executable: string, required: string[], root: string, env: NodeJS.ProcessEnv): Promise<ArtifactFingerprint> {
  if (env.PYTHONPATH) return unknown(); // Unregistered/precedence-changing modules need a pinned environment.
  // Read distribution metadata without importing torch/transformers or invoking pip.
  const code = `import importlib.metadata as m, json, pathlib, sys, sysconfig
if sys.path and sys.path[0]=='': sys.path.pop(0)
sys.path.insert(0, sys.argv[1])
dists=list(m.distributions())
norm=lambda n:n.lower().replace('_','-')
names={norm(d.metadata['Name']) for d in dists if d.metadata['Name']}
required=set(json.loads(sys.argv[2]))
if not required.issubset(names): sys.exit(2)
files={str(pathlib.Path(sys.executable).resolve())}
# Only structural indexing has no mandatory Python distributions. Recent
# language packs keep grammar libraries and their ledgers outside the wheel.
if not required and 'tree-sitter-language-pack' in names:
 import tree_sitter_language_pack as pack
 cache=pack.Pack.default().cache_dir() if hasattr(pack,'Pack') else (
  pack.cache_dir() if hasattr(pack,'get_language_cache_only') else None)
 if cache is not None:
  libs=pathlib.Path(cache)
  if not libs.is_absolute() or libs.name!='libs' or not libs.is_dir() or not libs.parent.name.startswith('v'): sys.exit(2)
  for p in libs.parent.rglob('*'):
   if p.is_symlink(): sys.exit(2)
   if p.is_file(): files.add(str(p))
for d in dists:
 direct=d.read_text('direct_url.json')
 if not d.files or (direct and json.loads(direct).get('dir_info',{}).get('editable')): sys.exit(2)
 for f in d.files:
  p=d.locate_file(f)
  if p.is_file() and '__pycache__' not in p.parts and p.suffix != '.pyc': files.add(str(p.resolve()))
print(json.dumps({'files':sorted(files),'version':sys.version,'stdlib':sysconfig.get_path('stdlib')}))`;
  const result = spawnSync(executable, ['-c', code, join(root, 'scripts'), JSON.stringify(required)], {
    env, encoding: 'utf8', timeout: 15_000, maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) return unknown();
  try {
    const data = JSON.parse(result.stdout) as { files: string[]; version: string; stdlib: string };
    const fingerprint = await fingerprintArtifactFiles(data.files);
    const stdlib = await fingerprintTree(data.stdlib, ['site-packages', 'dist-packages']);
    if (fingerprint.status !== 'verified' || stdlib.status !== 'verified') return unknown();
    return { status: 'verified', sha256: sha256(canonicalJson([data.version, fingerprint.sha256, stdlib.sha256])) };
  } catch { return unknown(); }
}

export async function readRuntimeArtifacts(
  root: string, indexing: BenchmarkIndexingConfiguration, compression: CorpusCompressionManifestDetails,
  strategies: Record<string, StrategyMetadata>, env: NodeJS.ProcessEnv = process.env,
): Promise<{ indexing: RuntimeArtifactSet; compression: RuntimeArtifactSet }> {
  const parts: Record<string, ArtifactFingerprint> = { model: absent(), nodeRuntime: absent(), python: absent(), structuralPython: absent(), reranker: absent() };
  const compressed: Record<string, ArtifactFingerprint> = { model: absent(), python: absent() };
  const nodeRuntime = async () => {
    const paths = ['@huggingface/transformers/dist', '@huggingface/tokenizers', 'onnxruntime-node'].map(path => join(root, 'node_modules', path));
    const hashes = await Promise.all(paths.map(path => fingerprintTree(path)));
    return hashes.every(hash => hash.status === 'verified')
      ? { status: 'verified' as const, sha256: sha256(canonicalJson(hashes)) } : unknown();
  };
  if (!indexing.structural.disableAstSubprocess) parts.structuralPython = await pythonFingerprint(indexing.structural.python, [], root, env);
  if (indexing.embedding.regime === 'local') {
    const model = indexing.embedding.modelId;
    parts.model = await fingerprintTree(isAbsolute(model) ? model : join(indexing.embeddingRuntime.modelCachePath!, model));
    parts.nodeRuntime = await nodeRuntime();
  } else if (indexing.embedding.regime === 'gpu') {
    const path = pythonModelPath(indexing.embedding.modelId, env);
    parts.model = path ? await fingerprintTree(path) : unknown();
    parts.python = await pythonFingerprint(indexing.structural.embeddingPython, ['torch', 'transformers', 'sentence-transformers'], root, env);
  }
  const rerankers = Object.values(strategies).filter(strategy => strategy.rerankerMode === 'cross-encoder');
  if (rerankers.length) {
    const cache = env.MODEL_PATH ?? join(env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'spacefolding', 'models');
    const hashes = await Promise.all(rerankers.map(strategy => fingerprintTree(isAbsolute(strategy.modelId!) ? strategy.modelId! : join(cache, strategy.modelId!))));
    parts.reranker = hashes.every(hash => hash.status === 'verified') ? { status: 'verified', sha256: sha256(canonicalJson(hashes)) } : unknown();
    parts.nodeRuntime = await nodeRuntime();
  }
  if (compression.provider === 'llmlingua') {
    const path = pythonModelPath(compression.modelId!, env);
    compressed.model = path ? await fingerprintTree(path) : unknown();
    compressed.python = await pythonFingerprint(indexing.structural.embeddingPython, ['torch', 'transformers', 'llmlingua'], root, env);
  }
  const set = (artifacts: Record<string, ArtifactFingerprint>): RuntimeArtifactSet => ({
    complete: Object.values(artifacts).every(item => item.status !== 'unknown'), artifacts,
  });
  return { indexing: set(parts), compression: set(compressed) };
}
