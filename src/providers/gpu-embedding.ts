import type { EmbeddingProvider } from '../types/index.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

/**
 * High-quality embedding provider using a Python subprocess (sentence-transformers).
 *
 * This is the recommended high-quality, local-first path. It runs a code-specific
 * embedding model on the GPU (CUDA) for fast batch embeddings, and also works on CPU
 * when CUDA is unavailable (set GPU_EMBEDDING_DEVICE=cpu) — the default code model
 * is small enough to be CPU-feasible.
 *
 * Communication: JSON-RPC over stdin/stdout with the Python embedder.
 * Each request gets a unique ID; responses are matched by ID.
 *
 * Environment variables:
 *   GPU_EMBEDDING_MODEL  - Model name (default: Salesforce/SFR-Embedding-Code-400M_R,
 *                          a code-specific embedding model; accepts any
 *                          sentence-transformers model id)
 *   GPU_EMBEDDING_DEVICE - Device: cuda, cpu (default: cuda)
 *   PYTHON_PATH          - Python executable (default: python3)
 */
export class GpuEmbeddingProvider implements EmbeddingProvider {
  readonly quality = 'gpu' as const;
  private process: ChildProcess | null = null;
  private ready = false;
  private closed = false;
  private stopProcess: ((error: Error) => void) | null = null;
  private pending = new Map<number, {
    resolve: (value: number[][]) => void;
    reject: (error: Error) => void;
  }>();
  private nextId = 0;
  private initPromise: Promise<void> | null = null;

  constructor(
    private modelId: string = process.env.GPU_EMBEDDING_MODEL ?? 'Salesforce/SFR-Embedding-Code-400M_R',
    private device: string = process.env.GPU_EMBEDDING_DEVICE ?? 'cuda',
    private pythonPath: string = process.env.PYTHON_PATH ?? 'python3',
  ) {}

  private ensureReady(): Promise<void> {
    if (this.closed) return Promise.reject(new Error('GPU embedder is closed'));
    if (this.ready && this.process) return Promise.resolve();
    if (!this.initPromise) {
      const startup = this.launch();
      this.initPromise = startup;
      const clearStartup = () => {
        if (this.initPromise === startup) this.initPromise = null;
      };
      void startup.then(clearStartup, clearStartup);
    }
    return this.initPromise;
  }

  private launch(): Promise<void> {
    return new Promise((resolve, reject) => {
      const scriptPath = fileURLToPath(new URL('../../scripts/gpu-embedder.py', import.meta.url));
      const child = spawn(this.pythonPath, [
        scriptPath,
        '--model', this.modelId,
        '--device', this.device,
      ], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
      });
      this.process = child;
      const rl = createInterface({ input: child.stdout! });
      const timeout = setTimeout(() => {
        fail(new Error('GPU embedder startup timed out (120s). Model download may still be in progress.'));
      }, 120_000);

      // All terminal paths share cleanup, including explicit close during startup.
      // Child identity prevents a late exit/error from clearing a replacement.
      const fail = (error: Error) => {
        if (this.process !== child) return;
        clearTimeout(timeout);
        this.ready = false;
        this.process = null;
        this.initPromise = null;
        this.stopProcess = null;
        rl.close();
        for (const handler of this.pending.values()) handler.reject(error);
        this.pending.clear();
        reject(error);
        child.kill();
      };
      this.stopProcess = fail;
      child.on('error', (err) => fail(new Error(`GPU embedder spawn failed: ${err.message}`)));
      child.stdin!.on('error', (err) => fail(new Error(`GPU embedder input failed: ${err.message}`)));
      child.on('exit', (code) => {
        fail(new Error(`GPU embedder exited${this.ready ? '' : ' before ready'} (code ${code})`));
      });
      rl.on('line', (line) => {
        if (this.process !== child) return;
        try {
          const msg = JSON.parse(line);
          if (msg.status === 'ready') {
            clearTimeout(timeout);
            this.ready = true;
            resolve();
            return;
          }
          const handler = this.pending.get(msg.id);
          if (!handler) return;
          this.pending.delete(msg.id);
          if (msg.error) handler.reject(new Error(msg.error));
          else handler.resolve(msg.embeddings as number[][]);
        } catch {
          // Ignore malformed lines.
        }
      });
      child.stderr?.on('data', (data: Buffer) => {
        const text = data.toString().trim();
        if (text) process.stderr?.write?.(`[gpu-embedder] ${text}\n`);
      });
    });
  }

  async embed(text: string): Promise<number[]> {
    const batch = await this.embedBatch([text]);
    return batch[0];
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    await this.ensureReady();
    const child = this.process;
    if (this.closed || !child || !this.ready) throw new Error('GPU embedder is closed or unavailable');

    return new Promise((resolve, reject) => {
      const id = this.nextId++;

      // Timeout for individual requests (5 minutes for large batches)
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Embedding request ${id} timed out`));
      }, 300_000);

      this.pending.set(id, {
        resolve: (embeddings) => {
          clearTimeout(timeout);
          resolve(embeddings);
        },
        reject: (err) => {
          clearTimeout(timeout);
          reject(err);
        },
      });

      const msg = JSON.stringify({ id, texts });
      child.stdin!.write(msg + '\n', (err) => {
        if (err && this.process === child) this.stopProcess?.(new Error(`GPU embedder input failed: ${err.message}`));
      });
    });
  }

  close(): void {
    this.closed = true;
    this.stopProcess?.(new Error('GPU embedder is closed'));
  }
}
