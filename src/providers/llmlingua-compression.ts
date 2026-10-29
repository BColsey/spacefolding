/**
 * LLMLingua Compression Provider
 *
 * Token-level compression via LLMLingua Python subprocess.
 * Similar to GpuEmbeddingProvider — JSON-RPC over stdin/stdout.
 *
 * Usage: Set COMPRESSION_PROVIDER=llmlingua
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { CompressionProvider, CompressionResult, TaskDescription, ContextChunk } from '../types/index.js';

export const DEFAULT_LLMLINGUA_MODEL = 'microsoft/llmlingua-2-xlm-roberta-large-meetingbank';

// ponytail: LLMLingua v1's documented small checkpoint is GPT2-small (125M) — the runnable
// v1-family default. A larger causal LM (e.g. Qwen/Qwen2.5-1.5B) compresses better on
// normal-sized files but OOMs on very large ones (e.g. rust-compiler sources) within ~10GB
// VRAM, because its 32k context lets a single huge file balloon perplexity memory. The
// benchmark arm-C therefore pins gpt2; override per-run via LLMLINGUA_MODEL.
export const DEFAULT_LLMLINGUA_V1_MODEL = 'gpt2';

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (reason: any) => void;
}

// Per-RPC timeout. Large source files can take well over the original 30s, so the
// default is generous; override via LLMLINGUA_RPC_TIMEOUT_MS. (Corpus compression
// also segments large files — see createCorpusCompressor — so this is a backstop.)
const RPC_TIMEOUT_MS = Number.parseInt(process.env.LLMLINGUA_RPC_TIMEOUT_MS ?? '300000', 10);

export function parseLlmLinguaUseV2(value = process.env.LLMLINGUA_USE_V2): boolean {
  if (value === undefined || value.trim() === '') return true;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  throw new Error('LLMLINGUA_USE_V2 must be one of: true, false, 1, 0, yes, no, on, off');
}

/**
 * Resolve the compressor model with family-aware defaults. An explicit model
 * (LLMLINGUA_MODEL / constructor arg) always wins; otherwise the v2 path gets the
 * token-classifier and the v1 path gets a causal-LM, so `--use-v2 false` no longer
 * silently routes the v2 token-classifier into the perplexity path (which errors).
 * Centralized so spawn args and manifest provenance agree.
 */
export function resolveLlmLinguaModel(
  explicit: string | undefined = process.env.LLMLINGUA_MODEL,
  useV2 = parseLlmLinguaUseV2(),
): string {
  return explicit && explicit.trim() !== ''
    ? explicit
    : useV2
      ? DEFAULT_LLMLINGUA_MODEL
      : DEFAULT_LLMLINGUA_V1_MODEL;
}

export function buildLlmLinguaCompressorArgs(scriptPath: string, model: string, useV2: boolean): string[] {
  return [
    scriptPath,
    '--model', model,
    '--use-v2', useV2 ? 'true' : 'false',
  ];
}

export class LlmLinguaCompressionProvider implements CompressionProvider {
  private process: ChildProcess | null = null;
  private pending = new Map<number, PendingRequest>();
  private nextId = 0;
  private ready = false;
  private closed = false;
  private initPromise: Promise<void> | null = null;
  private stopProcess: ((error: Error) => void) | null = null;
  private readonly useV2 = parseLlmLinguaUseV2();

  constructor(
    private model = resolveLlmLinguaModel(),
    private pythonPath = process.env.PYTHON_PATH ?? 'python3',
    private compressionRate = parseFloat(process.env.LLMLINGUA_RATE ?? '0.5'),
  ) {}

  private ensureProcess(): Promise<void> {
    if (this.closed) return Promise.reject(new Error('LLMLingua compressor is closed'));
    if (this.process && this.ready) return Promise.resolve();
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
      const scriptPath = fileURLToPath(new URL('../../scripts/llmlingua-compressor.py', import.meta.url));
      const child = spawn(this.pythonPath, buildLlmLinguaCompressorArgs(scriptPath, this.model, this.useV2), {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          // Pin only the compressor, leaving the embedder's GPU choice alone.
          ...(process.env.LLMLINGUA_CUDA_VISIBLE_DEVICES !== undefined
            ? { CUDA_VISIBLE_DEVICES: process.env.LLMLINGUA_CUDA_VISIBLE_DEVICES }
            : {}),
        },
      });
      this.process = child;
      const stdout = createInterface({ input: child.stdout! });
      const stderr = createInterface({ input: child.stderr! });
      const timeout = setTimeout(() => {
        fail(new Error('LLMLingua compressor timed out waiting for ready signal'));
      }, 60_000);

      const fail = (error: Error) => {
        if (this.process !== child) return;
        clearTimeout(timeout);
        this.ready = false;
        this.process = null;
        this.initPromise = null;
        this.stopProcess = null;
        stdout.close();
        stderr.close();
        for (const handler of this.pending.values()) handler.reject(error);
        this.pending.clear();
        reject(error);
        child.kill();
      };
      this.stopProcess = fail;
      child.on('error', (err) => fail(new Error(`LLMLingua compressor spawn failed: ${err.message}`)));
      child.stdin!.on('error', (err) => fail(new Error(`LLMLingua compressor input failed: ${err.message}`)));
      child.on('exit', (code) => {
        fail(new Error(`LLMLingua compressor exited${this.ready ? '' : ' before ready'} (code ${code})`));
      });
      stdout.on('line', (line) => {
        if (this.process !== child) return;
        try {
          const msg = JSON.parse(line);
          const pending = this.pending.get(msg.id);
          if (!pending) return;
          this.pending.delete(msg.id);
          if (msg.error) pending.reject(new Error(msg.error));
          else pending.resolve(msg.result);
        } catch { /* ignore malformed JSON */ }
      });
      stderr.on('line', (line) => {
        if (this.process === child && line.includes('ready')) {
          clearTimeout(timeout);
          this.ready = true;
          resolve();
        }
      });
    });
  }

  private async rpc(method: string, params: Record<string, unknown>): Promise<any> {
    await this.ensureProcess();
    const child = this.process;
    if (this.closed || !child || !this.ready) throw new Error('LLMLingua compressor is closed or unavailable');
    const id = this.nextId++;

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC timeout: ${method} (raise via LLMLINGUA_RPC_TIMEOUT_MS)`));
      }, RPC_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timeout); resolve(value); },
        reject: (error) => { clearTimeout(timeout); reject(error); },
      });
      child.stdin!.write(JSON.stringify({ id, method, params }) + '\n', (err) => {
        if (err && this.process === child) this.stopProcess?.(new Error(`LLMLingua compressor input failed: ${err.message}`));
      });
    });
  }

  async compress(_task: TaskDescription, chunks: ContextChunk[]): Promise<CompressionResult> {
    const context = chunks.map((c) => c.text).join('\n\n');

    const result = await this.rpc('compress', {
      context,
      rate: this.compressionRate,
    });

    return {
      summary: result.compressed,
      retainedFacts: [],
      retainedConstraints: [],
      sourceChunkIds: chunks.map((c) => c.id),
    };
  }

  close(): void {
    this.closed = true;
    this.stopProcess?.(new Error('LLMLingua compressor is closed'));
  }
}
