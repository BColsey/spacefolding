#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

PACK_DIR="$TMP_DIR/pack"
APP_DIR="$TMP_DIR/app"
CACHE_DIR="$TMP_DIR/npm-cache"
mkdir -p "$PACK_DIR" "$APP_DIR" "$CACHE_DIR"

cd "$ROOT_DIR"
npm run build

PACK_JSON="$(npm pack --pack-destination "$PACK_DIR" --json --ignore-scripts --cache "$CACHE_DIR")"
TARBALL="$(node -e "const report = JSON.parse(process.argv[1]); console.log(report[0].filename)" "$PACK_JSON")"
TARBALL_PATH="$PACK_DIR/$TARBALL"

node -e '
const report = JSON.parse(process.argv[1]);
const files = new Set(report[0].files.map((f) => f.path));
for (const path of [
  "dist/main.js",
  "dist/core/code-excerpt.js",
  "scripts/gpu-embedder.py",
  "scripts/llmlingua-compressor.py",
  "scripts/structural-indexer.py",
]) {
  if (!files.has(path)) {
    console.error(`missing package file: ${path}`);
    process.exit(1);
  }
}
for (const path of files) {
  if (path.startsWith("src/") || path.startsWith("tests/") || path.startsWith("benchmarks/")) {
    console.error(`unexpected package file: ${path}`);
    process.exit(1);
  }
}
' "$PACK_JSON"

cd "$APP_DIR"
npm init -y >/dev/null
npm install "$TARBALL_PATH" --cache "$CACHE_DIR" >/dev/null
test -f node_modules/spacefolding/dist/main.js
test -f node_modules/spacefolding/scripts/gpu-embedder.py
test -f node_modules/spacefolding/scripts/llmlingua-compressor.py
test -f node_modules/spacefolding/scripts/structural-indexer.py

npx spacefolding --version >/dev/null
npx spacefolding --help >/dev/null
if npx spacefolding definitely-not-a-command >"$TMP_DIR/unknown.out" 2>&1; then
  cat "$TMP_DIR/unknown.out" >&2
  echo "unknown command unexpectedly succeeded" >&2
  exit 1
fi
grep -qi "unknown command" "$TMP_DIR/unknown.out"

mkdir -p project
node -e 'process.stdout.write("// unrelated line\n".repeat(80))' > project/app.ts
printf 'export function InstalledPackageSentinel() { return true; }\n' >> project/app.ts
export EMBEDDING_PROVIDER=deterministic COMPRESSION_PROVIDER=deterministic SPACEFOLDING_DISABLE_AST_SUBPROCESS=1
export DB_PATH="$APP_DIR/index.db" MODEL_PATH="$TMP_DIR/models"
# Check usable native bindings and command teardown without a platform-specific timeout CLI.
node --input-type=module - "$APP_DIR/project" <<'JS'
import { execFileSync } from 'node:child_process';
const cli = 'node_modules/spacefolding/dist/main.js';
execFileSync(process.execPath, [cli, 'ingest-project', process.argv[2]], { timeout: 30_000, stdio: 'inherit' });
const output = execFileSync(process.execPath, [cli, 'retrieve', '--query', 'InstalledPackageSentinel', '--strategy', 'structural'], {
  timeout: 30_000, encoding: 'utf8',
});
if (!output.includes('app.ts')) throw new Error('Installed package did not retrieve the indexed file');
const pack = execFileSync(process.execPath, [cli, 'retrieve', '--query', 'InstalledPackageSentinel',
  '--strategy', 'structural', '--max-tokens', '64', '--format', 'pack'], { timeout: 30_000, encoding: 'utf8' });
if (!pack.includes('app.ts [compressed]') || !pack.includes('Original chunk:')
  || !pack.includes('export function InstalledPackageSentinel()')) {
  throw new Error('Installed package lost the source excerpt or original ID');
}
JS
