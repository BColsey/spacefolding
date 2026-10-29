#!/usr/bin/env node
// A Python-executable stand-in: accepts the real sidecar argv and JSON protocols.
import { createInterface } from 'node:readline';

const model = process.argv[process.argv.indexOf('--model') + 1];
if (model === 'exit-before-ready') process.exit(7);
if (model !== 'hold-startup') {
  process.stdout.write('{"status":"ready"}\n');
  process.stderr.write('LLMLingua compressor ready\n');
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  const text = request.texts?.[0] ?? request.params?.context;
  if (text === 'exit') process.exit(7);
  if (text === 'hold') return;
  const response = text === 'rpc-error'
    ? { id: request.id, error: 'fixture request failed' }
    : {
        id: request.id,
        embeddings: request.texts?.map(() => [process.pid, 1]),
        result: { compressed: `compressed:${text}:${process.pid}` },
      };
  process.stdout.write(JSON.stringify(response) + '\n', () => {
    if (text === 'reply-and-exit') process.exit(0);
  });
});
