/** @internal One lazy model per provider. Callers share the load but never
 * release an ONNX session underneath another in-flight inference. */
export class ModelSession<T> {
  private pending?: Promise<T>;
  private active = 0;
  private closed = false;
  private retryAt?: number;

  constructor(
    private readonly load: () => Promise<T>,
    private readonly dispose: (resource: T) => Promise<unknown>,
  ) {}

  async run<R>(infer: (resource: T) => Promise<R>): Promise<R> {
    if (this.closed) throw new Error('Model session is closed');
    this.active++;
    try {
      // A transient download failure should neither poison a long-lived
      // provider nor trigger another network attempt for every indexed chunk.
      if (this.retryAt !== undefined && Date.now() >= this.retryAt) {
        this.pending = undefined;
        this.retryAt = undefined;
      }
      this.pending ??= this.load().catch(error => {
        this.retryAt = Date.now() + 30_000;
        throw error;
      });
      const resource = await this.pending;
      if (this.closed) throw new Error('Model session closed during loading');
      return await infer(resource);
    } finally {
      this.active--;
      this.releaseIfIdle();
    }
  }

  close(): void {
    this.closed = true;
    this.releaseIfIdle();
  }

  private releaseIfIdle() {
    if (!this.closed || this.active || !this.pending) return;
    const pending = this.pending;
    this.pending = undefined;
    // The synchronous provider close hook schedules asynchronous cleanup.
    // A failed load owns no resource. Consume disposal errors on stderr.
    void pending.then(this.dispose, () => undefined).catch(() => {
      process.stderr?.write?.('Failed to release a local model session.\n');
    });
  }
}
