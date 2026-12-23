#!/usr/bin/env bash
# Download the default local ONNX model, ingest a small tree and check that
# vectors contribute to the expected file in the CLI output.
#
# This checks local operation. See benchmarks/GPU-REPRODUCTION.md for the GPU
# evaluation. SMOKE_DB must name a new file when supplied.
#
# Usage: scripts/smoke-install.sh
set -euo pipefail
cd "$(dirname "$0")/.."

umask 077
if [[ -n "${SMOKE_DB:-}" ]]; then
  DB="$SMOKE_DB"
  for path in "$DB" "$DB-wal" "$DB-shm" "$DB-journal"; do
    if [[ -e "$path" || -L "$path" ]]; then
      echo "Refusing to overwrite existing smoke test path $path" >&2
      exit 1
    fi
  done
  # Reserve the name before installing cleanup, even if another run races us.
  (set -o noclobber; : > "$DB")
else
  DB="$(mktemp "${TMPDIR:-/tmp}/sf-smoke-install.XXXXXXXXXX")"
fi
trap 'rm -f -- "$DB" "$DB-wal" "$DB-shm" "$DB-journal"' EXIT
export EMBEDDING_PROVIDER=local EMBEDDING_MODEL=Xenova/bge-small-en-v1.5
export COMPRESSION_PROVIDER=deterministic RERANKER_PROVIDER='' NO_COLOR=1
unset FORCE_COLOR
QUERY="how is oversized text split into sub-chunks at code boundaries"
CORPUS="${SMOKE_CORPUS:-src/core}"

echo "[1/3] download-model (default local ONNX model)"
node dist/main.js download-model >/dev/null 2>&1 || { echo "FAIL: download-model"; exit 1; }

echo "[2/3] ingest $CORPUS (local provider)"
node dist/main.js --db "$DB" ingest-project "$CORPUS" >/dev/null 2>&1 || { echo "FAIL: ingest"; exit 1; }

echo "[3/3] retrieve chunker.ts with vector evidence"
out=$(node dist/main.js --db "$DB" retrieve --query "$QUERY" --strategy structural --top-k 20 2>/dev/null) || {
  echo "FAIL: retrieve"
  exit 1
}
if ! awk '
  /^\[(HOT|WARM|COLD|COMPRESSED)\] / {
    if (++n <= 5) print "    " $0
    if ($3 ~ /(^|\/)chunker\.ts$/ && $NF ~ /[(+]vector[+)]/) found = 1
  }
  END { exit !found }
' <<<"$out"; then
  echo "FAIL: expected a chunker.ts result with a vector match."
  exit 1
fi
echo "PASS: local embeddings contributed to a chunker.ts match."
