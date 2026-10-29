import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { GpuEmbeddingProvider } from '../src/providers/gpu-embedding.js';
import { LlmLinguaCompressionProvider } from '../src/providers/llmlingua-compression.js';
import type { ContextChunk } from '../src/types/index.js';

const sidecar = fileURLToPath(new URL('./fixtures/provider-sidecar.mjs', import.meta.url));
const execFileAsync = promisify(execFile);
const providers: Array<{ close(): void }> = [];

afterEach(() => {
  for (const provider of providers.splice(0)) provider.close();
  vi.useRealTimers();
});

for (const kind of ['gpu', 'llmlingua'] as const) {
  function fixture(model = 'echo') {
    const provider = kind === 'gpu'
      ? new GpuEmbeddingProvider(model, 'cpu', sidecar)
      : new LlmLinguaCompressionProvider(model, sidecar);
    providers.push(provider);
    const request = async (text: string) => kind === 'gpu'
      ? (await (provider as GpuEmbeddingProvider).embed(text))[0]
      : (await (provider as LlmLinguaCompressionProvider).compress({ text: 'task' }, [
          { id: 'chunk', text } as ContextChunk,
        ])).summary;
    return { provider, request };
  }

  describe(`${kind} sidecar lifecycle`, () => {
    it('shares concurrent startup, clears completed timers, and handles RPC errors', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { provider, request } = fixture();
      const results = await Promise.all([request('hello'), request('hello')]);
      expect(results[0]).toBe(results[1]); // PID identifies the single child.
      expect(vi.getTimerCount()).toBe(0);
      await expect(request('rpc-error')).rejects.toThrow('fixture request failed');
      expect(vi.getTimerCount()).toBe(0);
      provider.close();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('rejects all pending calls on exit and restarts on the next request', async () => {
      const { request } = fixture();
      const first = await request('hello');
      const pending = request('hold');
      const held = expect(pending).rejects.toThrow(/exited/);
      await expect(request('exit')).rejects.toThrow(/exited/);
      await held;
      expect(await request('hello')).not.toBe(first);
    });

    it('recovers after a successful response followed by child exit', async () => {
      const { provider, request } = fixture();
      const first = await request('hello');
      // Observe the real exit rather than guessing with a sleep.
      const child = (provider as unknown as { process: NodeJS.EventEmitter }).process;
      const exited = once(child, 'exit');
      await request('reply-and-exit');
      await exited;
      expect(await request('hello')).not.toBe(first);
    });

    it('close immediately rejects pending RPCs, clears timers, and is idempotent', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { provider, request } = fixture();
      await request('hello');
      const pending = request('hold');
      const rejected = expect(pending).rejects.toThrow(/closed/);
      await Promise.resolve();
      await Promise.resolve();
      provider.close();
      provider.close();
      await rejected;
      expect(vi.getTimerCount()).toBe(0);
      await expect(request('hello')).rejects.toThrow(/closed/);
    });

    it('close cancels startup and rejects callers without waiting for timeout', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { provider, request } = fixture('hold-startup');
      const pending = request('hello');
      const rejected = expect(pending).rejects.toThrow(/closed/);
      provider.close();
      await rejected;
      expect(vi.getTimerCount()).toBe(0);
    });

    it('kills timed-out startup and permits a fresh startup attempt', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { provider, request } = fixture('hold-startup');
      let previousChild: unknown;
      for (let attempt = 0; attempt < 2; attempt++) {
        const pending = request('hello');
        const child = (provider as unknown as { process: unknown }).process;
        expect(child).not.toBeNull();
        expect(child).not.toBe(previousChild);
        previousChild = child;
        const rejected = expect(pending).rejects.toThrow(/timed out/);
        await vi.advanceTimersByTimeAsync(120_000);
        await rejected;
        expect((provider as unknown as { process: unknown }).process).toBeNull();
        expect(vi.getTimerCount()).toBe(0);
      }
    });

    it('clears timed-out RPCs without poisoning subsequent requests', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { request } = fixture();
      const first = await request('hello');
      const pending = request('hold');
      const rejected = expect(pending).rejects.toThrow(/timeout|timed out/);
      await vi.advanceTimersByTimeAsync(300_000);
      await rejected;
      expect(vi.getTimerCount()).toBe(0);
      expect(await request('hello')).toBe(first);
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each(['ready', 'pending', 'startup-failure'])(
      'does not keep a standalone Node process alive after %s/close',
      async (mode) => {
        const script = fileURLToPath(new URL('./fixtures/provider-close.mjs', import.meta.url));
        const { stdout } = await execFileAsync(process.execPath, [
          '--import', 'tsx', script, kind, mode, sidecar,
        ], { timeout: 3_000 });
        expect(stdout.trim()).toBe('closed');
      },
    );
  });
}
