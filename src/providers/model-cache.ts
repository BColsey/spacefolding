import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';

/**
 * Resolve the shared global embedding-model cache directory.
 *
 * Uses the XDG Base Directory Specification so the ~100MB embedding model is
 * downloaded ONCE per machine and reused across every project (previously each
 * project re-downloaded into ./data/models). Resolution is deterministic — it
 * never touches Date/random.
 *
 *   ${XDG_CACHE_HOME:-$HOME/.cache}/spacefolding/models
 *
 * Honors an explicit MODEL_PATH override (kept for back-compat / pinning a
 * specific cache location), for both local model lookup and downloaded-file caching.
 */
export function getDefaultModelCacheDir(): string {
  const xdgCache = process.env.XDG_CACHE_HOME;
  // resolve() guards against a (spec-violating) relative XDG_CACHE_HOME, which
  // would otherwise scatter model files relative to the server's cwd.
  const base = xdgCache && xdgCache.length > 0 ? resolve(xdgCache) : join(homedir(), '.cache');
  return join(base, 'spacefolding', 'models');
}

/**
 * Resolve the effective model cache dir, honoring an explicit MODEL_PATH env
 * override, then ensure the directory exists (recursive, idempotent).
 */
export function ensureModelCacheDir(): string {
  const dir = process.env.MODEL_PATH && process.env.MODEL_PATH.length > 0
    ? process.env.MODEL_PATH
    : getDefaultModelCacheDir();
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Point local lookup AND downloaded files at the advertised shared cache. */
export function configureModelCache(env: {
  allowLocalModels: boolean;
  localModelPath: string;
  cacheDir: string | null;
  useBrowserCache: boolean;
}): string {
  const dir = ensureModelCacheDir();
  env.allowLocalModels = true;
  env.localModelPath = dir;
  env.cacheDir = dir;
  env.useBrowserCache = false;
  return dir;
}

/** @internal Load the native inference runtime and create its cache only on first use. */
export async function loadLocalTransformers() {
  const runtime = await import('@huggingface/transformers');
  configureModelCache(runtime.env);
  return runtime;
}
