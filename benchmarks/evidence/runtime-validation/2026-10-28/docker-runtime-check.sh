#!/usr/bin/env bash
set -euo pipefail
RUN_DIR="${SF_RUNTIME_CHECK_DIR:?Set SF_RUNTIME_CHECK_DIR to a fixture with models/, project/app.ts, and image-tag}"
IMAGE="$(< "$RUN_DIR/image-tag")"
SUFFIX="$(date +%s)-$$"
VOLUME="sf-roadmap-runtime-$SUFFIX"
SEED="sf-roadmap-seed-$SUFFIX"
SERVER="sf-roadmap-server-$SUFFIX"
cleanup() {
  docker rm -f "$SERVER" "$SEED" >/dev/null 2>&1 || true
  docker volume rm "$VOLUME" >/dev/null 2>&1 || true
}
trap cleanup EXIT
printf 'image=%s\nvolume=%s\ncontainer=%s\n' "$IMAGE" "$VOLUME" "$SERVER" > "$RUN_DIR/docker-resources"
docker volume create "$VOLUME" >/dev/null
docker create --name "$SEED" -v "$VOLUME:/app/data" "$IMAGE" health >/dev/null
docker cp "$RUN_DIR/models/." "$SEED:/app/data/models"
docker rm "$SEED" >/dev/null
docker run --rm --user 0 --entrypoint sh -v "$VOLUME:/app/data" "$IMAGE" -c 'chown -R appuser:appuser /app/data'
docker run --rm --network none -v "$VOLUME:/app/data" --entrypoint node "$IMAGE" --input-type=module -e '
import assert from "node:assert/strict";
import {env} from "@huggingface/transformers";
env.allowRemoteModels=false;
let calls=0;env.fetch=async()=>{calls++;throw new Error("Network forbidden");};
const {LocalEmbeddingProvider}=await import("./dist/providers/local-embedding.js");
const vector=await new LocalEmbeddingProvider().embed("LocalRuntimeSentinel");
assert.equal(vector.length,384);assert.equal(calls,0);
console.log(JSON.stringify({containerOfflineModel:true,dimensions:vector.length,networkCalls:calls}));
'
chmod 755 "$RUN_DIR/project"
chmod 644 "$RUN_DIR/project/app.ts"
docker run --rm --network none -v "$VOLUME:/app/data" -v "$RUN_DIR/project:/workspace:ro" -e SF_INGEST_ROOTS=/workspace "$IMAGE" ingest-project /workspace > "$RUN_DIR/docker-ingest.log" 2>&1
docker run --rm --network none -v "$VOLUME:/app/data" "$IMAGE" retrieve --query LocalRuntimeSentinel --strategy structural > "$RUN_DIR/docker-retrieve.log" 2>&1
grep -q 'app.ts' "$RUN_DIR/docker-retrieve.log"
start_server() {
  docker run -d --name "$SERVER" --health-interval=1s --health-start-period=0s --health-retries=3 -v "$VOLUME:/app/data" \
    -p 127.0.0.1::8080 -e TRANSPORT=sse -e SSE_HOST=0.0.0.0 -e WEB_HOST=0.0.0.0 -e WEB_PORT=8080 \
    -e SF_HTTP_TOKEN=roadmap-isolated-smoke-only "$IMAGE" serve >/dev/null
}
check_server() {
  local address
  address="$(docker port "$SERVER" 8080/tcp)"
  node --input-type=module - "$address" <<'JS'
import assert from 'node:assert/strict';
import { request } from 'node:http';
const base='http://'+process.argv[2];
let response;
for(let i=0;i<40;i++) {
  try {response=await fetch(base+'/api/chunks');break;} catch {await new Promise(resolve=>setTimeout(resolve,100));}
}
assert(response,'HTTP server did not become ready');
assert.equal(response.status,401);
assert.equal((await fetch(base+'/api/chunks',{headers:{Authorization:'Bearer roadmap-isolated-smoke-only'}})).status,200);
const hostileStatus=await new Promise((resolve,reject)=>{
  const req=request(base+'/api/chunks',{headers:{Host:'attacker.invalid',Authorization:'Bearer roadmap-isolated-smoke-only'}},res=>{res.resume();resolve(res.statusCode);});
  req.on('error',reject);req.end();
});
assert.equal(hostileStatus,403);
const content=await (await fetch(base+'/api/chunks',{headers:{Authorization:'Bearer roadmap-isolated-smoke-only'}})).json();
assert(content.some(chunk=>chunk.path==='app.ts'));
console.log(JSON.stringify({containerHTTP:true,authentication:true,hostRejection:true,persistedChunks:content.length}));
JS
  local healthy=false
  for _ in $(seq 1 60); do
    if [ "$(docker inspect --format '{{.State.Health.Status}}' "$SERVER")" = healthy ]; then healthy=true; break; fi
    sleep 0.5
  done
  if [ "$healthy" != true ]; then
    docker inspect --format '{{json .State.Health}}' "$SERVER" > "$RUN_DIR/docker-health-failure.json"
    docker logs "$SERVER" > "$RUN_DIR/docker-service-failure.log" 2>&1
    printf 'Docker health failed; see %s/docker-health-failure.json\n' "$RUN_DIR"
    return 1
  fi
}
start_server
check_server
docker rm -f "$SERVER" >/dev/null
start_server
check_server
docker logs "$SERVER" > "$RUN_DIR/docker-service.log" 2>&1
printf 'DOCKER_OFFLINE_CACHE_INGEST_RETRIEVE_AUTH_RECREATE=PASS\n'
