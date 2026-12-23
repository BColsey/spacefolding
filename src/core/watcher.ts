import chokidar, { type FSWatcher } from 'chokidar';
import { lstatSync } from 'node:fs';
import { basename, relative } from 'node:path';
import { isProjectFilePath, type PipelineOrchestrator, type ProjectIngestOptions } from '../pipeline/orchestrator.js';
import {
  createProjectIgnore, hasLiteralBackslash, matchesDefaultIgnore, projectRootFor, readTextFileForIngest, storagePathFor,
} from './watch-paths.js';
export { DEFAULT_IGNORES } from './watch-paths.js';

export class FileWatcher {
  private watcher: FSWatcher | null = null;
  private pending = new Map<string, NodeJS.Timeout>();
  private work = new Map<string, Promise<void>>();

  constructor(private watchPath: string, private pipeline: PipelineOrchestrator, private options: ProjectIngestOptions = {}) {
    this.watchPath = projectRootFor(watchPath);
  }

  async start(): Promise<void> {
    if (this.watcher) return;
    this.watcher = chokidar.watch(this.watchPath, {
      // Keep observing gitignored source paths so rule changes can reveal them.
      ignored: path => this.ignoreWatchPath(path), ignoreInitial: true, followSymlinks: false, persistent: true,
    });
    this.watcher.on('add', path => this.scheduleIngest(path, 'add'));
    this.watcher.on('change', path => this.scheduleIngest(path, 'change'));
    this.watcher.on('unlink', path => {
      if (hasLiteralBackslash(relative(this.watchPath, path))) return;
      const pending = this.pending.get(path);
      if (pending) clearTimeout(pending);
      this.pending.delete(path);
      this.enqueue(path, async () => {
        if (basename(path) === '.gitignore') { await this.pipeline.ingestProject(this.watchPath, this.options); return; }
        const deleted = this.pipeline.deleteChunksForPath(this.storagePathFor(path), this.watchPath);
        process.stderr.write(`Unlinked ${path}; deleted ${deleted} stored chunks.\n`);
      });
    });
    this.watcher.on('error', error => process.stderr.write(`Watcher error: ${String(error)}\n`));
    try {
      await new Promise<void>((resolve, reject) => {
        this.watcher!.once('ready', resolve);
        this.watcher!.once('error', reject);
      });
      await this.enqueue(this.watchPath, async () => { await this.pipeline.ingestProject(this.watchPath, this.options); }, true);
    } catch (error) { await this.stop(); throw error; }
  }

  async stop(): Promise<void> {
    for (const timeout of this.pending.values()) clearTimeout(timeout);
    this.pending.clear();
    await this.watcher?.close();
    this.watcher = null;
    await Promise.all(this.work.values());
  }

  private enqueue(path: string, action: () => Promise<void>, propagate = false): Promise<void> {
    const key = this.watchPath;
    const job = (this.work.get(key) ?? Promise.resolve()).catch(() => {}).then(action).catch(error => {
      process.stderr.write(`Watcher update failed for ${path}: ${String(error)}\n`);
      if (propagate) throw error;
    });
    this.work.set(key, job);
    const clear = () => { if (this.work.get(key) === job) this.work.delete(key); };
    void job.then(clear, clear);
    return job;
  }

  private scheduleIngest(filePath: string, event: 'add' | 'change'): void {
    if (basename(filePath) !== '.gitignore' && this.shouldIgnore(filePath)) return;
    const pending = this.pending.get(filePath);
    if (pending) clearTimeout(pending);
    this.pending.set(filePath, setTimeout(() => {
      this.pending.delete(filePath);
      this.enqueue(filePath, () => this.ingestFile(filePath, event));
    }, 300));
  }

  private async ingestFile(filePath: string, event: 'add' | 'change'): Promise<void> {
    if (basename(filePath) === '.gitignore') { await this.pipeline.ingestProject(this.watchPath, this.options); return; }
    if (this.shouldIgnore(filePath)) return;
    const content = readTextFileForIngest(filePath);
    if (content === null) return;
    const result = await this.pipeline.reingestFile(this.storagePathFor(filePath), content, undefined, undefined, this.watchPath);
    process.stderr.write(`Watched ${event}: ${filePath} (${result.reusedChunks} reused, ${result.createdChunks} created, ${result.deletedChunks} deleted)\n`);
  }

  private ignoreWatchPath(path: string): boolean {
    const key = this.storagePathFor(path);
    try {
      const stat = lstatSync(path);
      if (stat.isDirectory()) return path !== this.watchPath && matchesDefaultIgnore(key);
      if (!stat.isFile()) return true;
    } catch { /* deleted path */ }
    return matchesDefaultIgnore(key) || (basename(path) !== '.gitignore' && !isProjectFilePath(key, this.options));
  }

  private shouldIgnore(filePath: string): boolean {
    if (createProjectIgnore(this.watchPath)(filePath)) return true;
    try { if (lstatSync(filePath).isDirectory()) return false; } catch { /* deletion */ }
    return !isProjectFilePath(this.storagePathFor(filePath), this.options);
  }

  private storagePathFor(filePath: string): string { return storagePathFor(filePath, this.watchPath); }
}
