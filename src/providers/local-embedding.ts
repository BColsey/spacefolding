import type { EmbeddingProvider } from '../types/index.js';
import { pipeline, env } from '@huggingface/transformers';
import { configureModelCache } from './model-cache.js';
import { ModelSession } from './model-session.js';

// Configure local model caching. The default is a SHARED GLOBAL cache
// ($XDG_CACHE_HOME/spacefolding/models) so the ~100MB embedding model downloads
// once per machine and is reused across projects. MODEL_PATH still overrides.
configureModelCache(env);

type EmbeddingPipeline = Awaited<ReturnType<typeof pipeline<'feature-extraction'>>>;

export class LocalEmbeddingProvider implements EmbeddingProvider {
  readonly quality = 'local' as const;
  private readonly session = new ModelSession<EmbeddingPipeline>(() => this.load(), pipe => pipe.dispose());

  constructor(private modelId: string = 'Xenova/bge-small-en-v1.5') {}

  private async load(): Promise<EmbeddingPipeline> {
    return pipeline('feature-extraction', this.modelId, {
      dtype: 'fp32',
      progress_callback: (progress: { status: string; progress?: number; file?: string }) => {
        if (progress.status === 'progress' && progress.progress !== undefined) {
          process.stderr?.write?.(
            `\rLoading model ${this.modelId}: ${progress.file ?? ''} ${Math.round(progress.progress)}%`
          );
        } else if (progress.status === 'done') {
          process.stderr?.write?.('\n');
        }
      },
    });
  }

  /** @internal */
  close(): void {
    this.session.close();
  }

  async embed(text: string): Promise<number[]> {
    return this.session.run(async pipe => {
      const output = await pipe(text, { pooling: 'mean', normalize: true });
      return Array.from(output.data as Float32Array);
    });
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    const results: number[][] = [];
    // Process sequentially to avoid memory pressure on large batches
    for (const text of texts) {
      results.push(await this.embed(text));
    }
    return results;
  }
}

/** Pre-download a model to the local cache */
export async function downloadModel(modelId: string = 'Xenova/bge-small-en-v1.5'): Promise<void> {
  console.log(`Downloading model: ${modelId}`);
  console.log(`Cache path: ${env.localModelPath}`);

  const pipe = await pipeline('feature-extraction', modelId, {
    dtype: 'fp32',
    progress_callback: (progress: { status: string; progress?: number; file?: string }) => {
      if (progress.status === 'progress' && progress.progress !== undefined) {
        process.stderr?.write?.(
          `\r  ${progress.file ?? 'model'}: ${Math.round(progress.progress)}%`
        );
      } else if (progress.status === 'done') {
        process.stderr?.write?.(` ✓\n`);
      } else if (progress.status === 'ready') {
        console.log(`  Model loaded: ${modelId}`);
      }
    },
  });

  try {
    // Run a test embedding to verify it works
    const testOutput = await pipe('test', { pooling: 'mean', normalize: true });
    console.log(`  Embedding dimensions: ${testOutput.dims.at(-1)}`);
    console.log(`  Model ready: ${modelId}`);
  } finally {
    await pipe.dispose();
  }
}
