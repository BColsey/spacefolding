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
  "brand/fonts/OFL.txt",
  "brand/wordmark/lockup-light.svg",
  "brand/wordmark/lockup-dark.svg",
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
printf '%s\n' '{"name":"spacefolding-install-check","private":true}' > package.json
npm install "$TARBALL_PATH" --cache "$CACHE_DIR" --no-audit --no-fund >/dev/null
test -f node_modules/spacefolding/dist/main.js
test -f node_modules/spacefolding/scripts/gpu-embedder.py
test -f node_modules/spacefolding/scripts/llmlingua-compressor.py
test -f node_modules/spacefolding/scripts/structural-indexer.py

# Require this tarball's executable. Never let npx fetch a missing binary.
CLI="$APP_DIR/node_modules/.bin/spacefolding"
"$CLI" --version >/dev/null
"$CLI" --help >/dev/null
if "$CLI" definitely-not-a-command >"$TMP_DIR/unknown.out" 2>&1; then
  cat "$TMP_DIR/unknown.out" >&2
  echo "unknown command unexpectedly succeeded" >&2
  exit 1
fi
grep -qi "unknown command" "$TMP_DIR/unknown.out"

mkdir -p project
export EMBEDDING_PROVIDER=deterministic COMPRESSION_PROVIDER=deterministic RERANKER_PROVIDER='' SPACEFOLDING_DISABLE_AST_SUBPROCESS=1
export DB_PATH="$APP_DIR/index.db" MODEL_PATH="$TMP_DIR/models"
# Check usable native bindings and command teardown without a platform-specific timeout CLI.
node --input-type=module - "$APP_DIR/project" <<'JS'
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
const cli = 'node_modules/spacefolding/dist/main.js';
// Check runtime assets in the installed tree without starting a listener.
const { createWebRequestHandler } = await import('./node_modules/spacefolding/dist/web/server.js');
const handler = createWebRequestHandler({}, { allowedHosts: ['inspector.test'] });
let page, status;
await handler({ method: 'GET', headers: { host: 'inspector.test' }, url: '/' }, {
  writeHead(code) { status = code; },
  end(body) { page = body; },
});
assert.equal(status, 200);
assert.equal(page.match(/data:font\/woff2;base64,/g)?.length, 3);
assert.ok(page.includes('SpaceFoldingLogo.mount') && page.includes('id="retrieve-budget"'));
// A centered 64-token window can show the name but miss the return value.
const definition = `export function InstalledPackageSentinel() {
  const sample = [
    'first entry',
    'second entry',
    'third entry',
    'last entry',
  ];
  return sample.join(' / ');
}`;
const generic = `export function collectIds<T extends { id: string }>(
  entries: T[],
): { ids: string[] } {
  const ids = entries.map(item => item.id);
  return { ids };
}`;
const padding = '// unrelated line\n'.repeat(48);
writeFileSync(resolve(process.argv[2], 'app.ts'), [padding, definition, padding, generic, padding].join('\n'));
execFileSync(process.execPath, [cli, 'ingest-project', process.argv[2]], { timeout: 30_000, stdio: 'inherit' });
// Exercise a merge into the original index before both clients retrieve.
for (const command of ['export', 'import']) {
  execFileSync(process.execPath, [cli, command, 'roundtrip.json'], { timeout: 30_000 });
}
const output = execFileSync(process.execPath, [cli, 'retrieve', '--query', 'InstalledPackageSentinel', '--strategy', 'structural'], {
  timeout: 30_000, encoding: 'utf8',
});
if (!output.includes('app.ts')) throw new Error('Installed package did not retrieve the indexed file');

// Open the CLI index from a separate MCP process, with no HTTP listener.
const fromPackage = createRequire(resolve(cli));
const { Client } = fromPackage('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = fromPackage('@modelcontextprotocol/sdk/client/stdio.js');
const client = new Client({ name: 'installed-package-smoke', version: '1' });
const transport = new StdioClientTransport({
  command: process.execPath, args: [cli, 'serve', '--transport', 'stdio'],
  env: { DB_PATH: process.env.DB_PATH, WEB_PORT: '0', EMBEDDING_PROVIDER: 'deterministic',
    COMPRESSION_PROVIDER: 'deterministic', SPACEFOLDING_DISABLE_AST_SUBPROCESS: '1' },
});
try {
  await client.connect(transport);
  const retrieve = async (query, maxTokens) => {
    const result = await client.callTool({ name: 'retrieve_context',
      arguments: { query, strategy: 'structural', maxTokens, format: 'json' } });
    const text = result.content.find(item => item.type === 'text')?.text;
    assert(!result.isError && text, text || 'Expected an MCP response');
    const { chunks, totalTokens } = JSON.parse(text);
    assert.equal(chunks.length, 1);
    assert.equal(totalTokens, Math.ceil(chunks[0].text.length / 4));
    assert(totalTokens <= maxTokens);
    return chunks[0];
  };
  // The default reply must carry code as its only block, or Claude Code hides it.
  const reply = await client.callTool({ name: 'get_context_for_task', arguments: { task: 'InstalledPackageSentinel' } });
  assert.deepEqual(reply.content.map(item => item.type), ['text']);
  assert.equal(reply.structuredContent, undefined);
  assert(reply.content[0].text.includes(definition) && reply.content[0].text.length <= 8000);
  const original = await retrieve('InstalledPackageSentinel', 1024);
  for (const [query, expected] of [['InstalledPackageSentinel', definition], ['collectIds', generic]]) {
    const pack = execFileSync(process.execPath, [cli, 'retrieve', '--query', query,
      '--strategy', 'structural', '--max-tokens', '64', '--format', 'pack'], { timeout: 30_000, encoding: 'utf8' });
    const excerpt = await retrieve(query, 64);
    assert.equal(excerpt.tier, 'compressed');
    assert.equal(excerpt.compressedFrom, original.id);
    assert(pack.includes('app.ts [compressed]') && pack.includes('Original chunk:'));
    assert(pack.includes(excerpt.text) && pack.includes(original.id));
    assert(excerpt.text.includes(expected), 'Missing complete definition of ' + query);
    assert(original.text.length > excerpt.text.length);
    assert(original.text.includes(expected));
  }
} finally {
  await client.close();
}
JS
