// Run as an independent Node process so leaked timers cannot hide in Vitest.
import { GpuEmbeddingProvider } from '../../src/providers/gpu-embedding.ts';
import { LlmLinguaCompressionProvider } from '../../src/providers/llmlingua-compression.ts';

const [kind, mode, sidecar] = process.argv.slice(2);
const model = mode === 'startup-failure' ? 'exit-before-ready' : 'echo';
const provider = kind === 'gpu'
  ? new GpuEmbeddingProvider(model, 'cpu', sidecar)
  : new LlmLinguaCompressionProvider(model, sidecar);
const request = (text) => kind === 'gpu'
  ? provider.embed(text)
  : provider.compress({ text: 'task' }, [{ id: 'c', text }]);
try {
  if (mode === 'startup-failure') {
    await request('hello').then(
      () => { throw new Error('Expected startup failure'); },
      (error) => { if (!error.message.includes('exited before ready')) throw error; },
    );
  } else {
    await request('hello');
    if (mode === 'pending') {
      const pending = request('hold');
      provider.close();
      await pending.then(
        () => { throw new Error('Expected closed request rejection'); },
        (error) => { if (!error.message.includes('closed')) throw error; },
      );
    }
  }
} finally {
  provider.close();
}
console.log('closed');
