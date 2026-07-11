import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Readable } from 'node:stream';

export const FIXED_CHILD_ENVIRONMENT = {
  CI: '1',
  NO_COLOR: '1',
  TZ: 'UTC',
  LANG: 'C',
  LC_ALL: 'C',
} as const;

export type FixedChildEnvironmentKey = keyof typeof FIXED_CHILD_ENVIRONMENT;

export interface ChildEnvironmentOptions {
  /** Runner-owned, private directory. It becomes HOME. */
  homeDir: string;
  /** Runner-owned, private directory. It becomes TMPDIR/TMP/TEMP. */
  tempDir: string;
  /**
   * Task-declared names are validation-only. They can select only fixed policy
   * keys and can never supply or inherit a value.
   */
  allowlist?: readonly string[];
}

export interface BoundedProcessSpec {
  /** Absolute executable selected by runner-owned policy, never by task data. */
  executable: string;
  args: readonly string[];
  /** Exact absolute working directory; the runner does not resolve or rewrite it. */
  cwd: string;
  environment: ChildEnvironmentOptions;
  stdin?: string | Uint8Array;
  timeoutMs: number;
  maxOutputBytes: number;
  /**
   * Optional runner-owned side channel on descriptor 3. Unlike stdout/stderr,
   * these bounded bytes are retained for a trusted supervisor protocol.
   */
  controlOutputMaxBytes?: number;
  terminationGraceMs?: number;
}

export type BoundedProcessStatus =
  | 'exited'
  | 'nonzero'
  | 'signaled'
  | 'timed-out'
  | 'output-limit'
  | 'control-limit'
  | 'spawn-error';

export interface ProcessSpawnError {
  code: string | null;
  message: string;
}

export interface BoundedProcessResult {
  status: BoundedProcessStatus;
  durationMs: number;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdoutBytes: number;
  stderrBytes: number;
  outputBytes: number;
  stdoutSha256: string;
  stderrSha256: string;
  controlBytes: number;
  controlSha256: string;
  controlOutput: Buffer | null;
  spawnError: ProcessSpawnError | null;
}

const FIXED_CHILD_ENVIRONMENT_KEYS = new Set<string>(Object.keys(FIXED_CHILD_ENVIRONMENT));
const EMPTY_SHA256 = createHash('sha256').digest('hex');
const MAX_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_STDIN_BYTES = 2 * 1024 * 1024;
const MAX_CONTROL_OUTPUT_BYTES = 1024 * 1024;
const MAX_ARGS = 64;
const MAX_ARG_BYTES = 8 * 1024;
const DEFAULT_TERMINATION_GRACE_MS = 250;
const MAX_TERMINATION_GRACE_MS = 5_000;
const PROCESS_GROUP_CONFIRM_MS = 500;
const PROCESS_GROUP_POLL_MS = 10;

function assertOwnedDirectory(path: string, label: string): void {
  if (!isAbsolute(path) || resolve(path) !== path || path.includes('\0')) {
    throw new Error(`${label} must be an absolute, lexically normalized path`);
  }
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`${label} must be a runner-owned regular directory`);
  }
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
    throw new Error(`${label} must be owned by the current user`);
  }
}

/**
 * Build a new environment from runner-owned constants only. process.env is
 * intentionally never read, spread, or accepted as an argument.
 */
export function buildChildEnvironment(options: ChildEnvironmentOptions): NodeJS.ProcessEnv {
  assertOwnedDirectory(options.homeDir, 'homeDir');
  assertOwnedDirectory(options.tempDir, 'tempDir');
  if (options.homeDir === options.tempDir) {
    throw new Error('homeDir and tempDir must be distinct runner-owned directories');
  }

  const allowlist = options.allowlist ?? [];
  if (new Set(allowlist).size !== allowlist.length) {
    throw new Error('environment allowlist must not contain duplicates');
  }
  for (const key of allowlist) {
    if (!FIXED_CHILD_ENVIRONMENT_KEYS.has(key)) {
      throw new Error(`environment key is not available in the fixed runner policy: ${key}`);
    }
  }

  const selected: NodeJS.ProcessEnv = {};
  for (const key of allowlist) selected[key] = FIXED_CHILD_ENVIRONMENT[key as FixedChildEnvironmentKey];
  return Object.freeze({
    ...selected,
    HOME: options.homeDir,
    TMPDIR: options.tempDir,
    TMP: options.tempDir,
    TEMP: options.tempDir,
  });
}

function validateProcessSpec(spec: BoundedProcessSpec): void {
  if (!isAbsolute(spec.executable) || spec.executable.includes('\0')) {
    throw new Error('executable must be an absolute runner-owned path');
  }
  if (!isAbsolute(spec.cwd) || resolve(spec.cwd) !== spec.cwd || spec.cwd.includes('\0')) {
    throw new Error('cwd must be an absolute, lexically normalized path');
  }
  const cwdStat = lstatSync(spec.cwd);
  if (!cwdStat.isDirectory()) throw new Error('cwd must be an existing directory');
  if (!Array.isArray(spec.args) || spec.args.length > MAX_ARGS) {
    throw new Error(`args must contain at most ${MAX_ARGS} entries`);
  }
  for (const [index, arg] of spec.args.entries()) {
    if (typeof arg !== 'string' || arg.includes('\0') || Buffer.byteLength(arg) > MAX_ARG_BYTES) {
      throw new Error(`args[${index}] must be a bounded string without NUL bytes`);
    }
  }
  if (!Number.isSafeInteger(spec.timeoutMs) || spec.timeoutMs < 1 || spec.timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`timeoutMs must be an integer in [1, ${MAX_TIMEOUT_MS}]`);
  }
  if (
    !Number.isSafeInteger(spec.maxOutputBytes)
    || spec.maxOutputBytes < 1
    || spec.maxOutputBytes > MAX_OUTPUT_BYTES
  ) {
    throw new Error(`maxOutputBytes must be an integer in [1, ${MAX_OUTPUT_BYTES}]`);
  }
  const graceMs = spec.terminationGraceMs ?? DEFAULT_TERMINATION_GRACE_MS;
  if (!Number.isSafeInteger(graceMs) || graceMs < 0 || graceMs > MAX_TERMINATION_GRACE_MS) {
    throw new Error(`terminationGraceMs must be an integer in [0, ${MAX_TERMINATION_GRACE_MS}]`);
  }
  if (spec.stdin !== undefined && Buffer.byteLength(spec.stdin) > MAX_STDIN_BYTES) {
    throw new Error(`stdin exceeds ${MAX_STDIN_BYTES} bytes`);
  }
  if (
    spec.controlOutputMaxBytes !== undefined
    && (
      !Number.isSafeInteger(spec.controlOutputMaxBytes)
      || spec.controlOutputMaxBytes < 1
      || spec.controlOutputMaxBytes > MAX_CONTROL_OUTPUT_BYTES
    )
  ) {
    throw new Error(`controlOutputMaxBytes must be an integer in [1, ${MAX_CONTROL_OUTPUT_BYTES}]`);
  }
}

function toSpawnError(error: unknown): ProcessSpawnError {
  const nodeError = error as NodeJS.ErrnoException;
  return {
    code: typeof nodeError?.code === 'string' ? nodeError.code : null,
    message: error instanceof Error ? error.message : String(error),
  };
}

function synchronousSpawnError(startedAt: number, error: unknown): BoundedProcessResult {
  return {
    status: 'spawn-error',
    durationMs: performance.now() - startedAt,
    exitCode: null,
    signal: null,
    stdoutBytes: 0,
    stderrBytes: 0,
    outputBytes: 0,
    stdoutSha256: EMPTY_SHA256,
    stderrSha256: EMPTY_SHA256,
    controlBytes: 0,
    controlSha256: EMPTY_SHA256,
    controlOutput: null,
    spawnError: toSpawnError(error),
  };
}

type ProcessGroupSignalResult = 'sent' | 'gone' | 'failed';

function sendProcessGroupSignal(
  child: ChildProcessWithoutNullStreams,
  signal: NodeJS.Signals,
): ProcessGroupSignalResult {
  if (child.pid === undefined) return 'gone';
  try {
    process.kill(-child.pid, signal);
    return 'sent';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH' ? 'gone' : 'failed';
  }
}

type ProcessGroupState = 'alive' | 'gone' | 'unknown';

/**
 * Linux keeps killed descendants as zombies until their parent/init reaps them.
 * Zombies cannot execute or mutate the checkout, so exclude them when deciding
 * whether a process group is still live. Other POSIX platforms use kill(0).
 */
function inspectProcessGroup(child: ChildProcessWithoutNullStreams): ProcessGroupState {
  if (child.pid === undefined) return 'gone';
  if (process.platform === 'linux') {
    try {
      for (const entry of readdirSync('/proc')) {
        if (!/^\d+$/.test(entry)) continue;
        try {
          const stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
          const closeParen = stat.lastIndexOf(')');
          if (closeParen < 0) continue;
          const fields = stat.slice(closeParen + 2).split(' ');
          const state = fields[0];
          const processGroup = Number(fields[2]);
          if (processGroup === child.pid && state !== 'Z' && state !== 'X') return 'alive';
        } catch {
          // Processes can disappear while /proc is being enumerated.
        }
      }
      return 'gone';
    } catch {
      // Fall through to the portable process-group probe.
    }
  }
  try {
    process.kill(-child.pid, 0);
    return 'alive';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH' ? 'gone' : 'unknown';
  }
}

/**
 * Spawn a runner-owned executable without a shell and retain only bounded byte
 * counts plus SHA-256 digests. Output text is never accumulated or returned.
 */
export async function runBoundedProcess(spec: BoundedProcessSpec): Promise<BoundedProcessResult> {
  validateProcessSpec(spec);
  const env = buildChildEnvironment(spec.environment);
  const startedAt = performance.now();
  if (process.platform === 'win32') {
    const unsupported = Object.assign(
      new Error('Bounded process execution requires POSIX process-group isolation'),
      { code: 'ENOTSUP' },
    );
    return synchronousSpawnError(startedAt, unsupported);
  }
  const graceMs = spec.terminationGraceMs ?? DEFAULT_TERMINATION_GRACE_MS;

  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(spec.executable, [...spec.args], {
      cwd: spec.cwd,
      env,
      shell: false,
      detached: true,
      stdio: spec.controlOutputMaxBytes === undefined
        ? ['pipe', 'pipe', 'pipe']
        : ['pipe', 'pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (error) {
    return synchronousSpawnError(startedAt, error);
  }

  return new Promise<BoundedProcessResult>((resolveResult) => {
    const stdoutHash = createHash('sha256');
    const stderrHash = createHash('sha256');
    const controlHash = createHash('sha256');
    const controlChunks: Buffer[] = [];
    const controlStream = spec.controlOutputMaxBytes === undefined
      ? null
      : child.stdio[3] as Readable | null;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let controlBytes = 0;
    let forcedStatus: 'timed-out' | 'output-limit' | 'control-limit' | 'spawn-error' | null = null;
    let spawnError: ProcessSpawnError | null = null;
    let settled = false;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let gracePollTimer: NodeJS.Timeout | undefined;
    let groupPollTimer: NodeJS.Timeout | undefined;
    let leaderOutcome: { exitCode: number | null; signal: NodeJS.Signals | null } | null = null;
    let streamsClosed = false;
    let drainStarted = false;
    let drainComplete = false;

    const totalBytes = () => stdoutBytes + stderrBytes;

    const stopReading = () => {
      child.stdout.pause();
      child.stderr.pause();
      controlStream?.pause();
    };

    const acceptOutput = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
      if (settled || forcedStatus !== null) return;
      const remaining = spec.maxOutputBytes - totalBytes();
      const acceptedLength = Math.max(0, Math.min(chunk.length, remaining));
      if (acceptedLength > 0) {
        const accepted = acceptedLength === chunk.length ? chunk : chunk.subarray(0, acceptedLength);
        if (stream === 'stdout') {
          stdoutHash.update(accepted);
          stdoutBytes += acceptedLength;
        } else {
          stderrHash.update(accepted);
          stderrBytes += acceptedLength;
        }
      }
      if (acceptedLength < chunk.length) requestTermination('output-limit');
    };

    const onStdout = (chunk: Buffer | string) => {
      acceptOutput('stdout', Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    };
    const onStderr = (chunk: Buffer | string) => {
      acceptOutput('stderr', Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    };
    const onControl = (chunk: Buffer | string) => {
      if (settled || forcedStatus !== null || spec.controlOutputMaxBytes === undefined) return;
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = spec.controlOutputMaxBytes - controlBytes;
      const acceptedLength = Math.max(0, Math.min(bytes.length, remaining));
      if (acceptedLength > 0) {
        const accepted = acceptedLength === bytes.length ? bytes : bytes.subarray(0, acceptedLength);
        controlHash.update(accepted);
        controlChunks.push(Buffer.from(accepted));
        controlBytes += acceptedLength;
      }
      if (acceptedLength < bytes.length) requestTermination('control-limit');
    };
    const onChildError = (error: Error) => {
      spawnError ??= toSpawnError(error);
      if (timeoutTimer) clearTimeout(timeoutTimer);
    };
    const onOutputError = (error: Error) => {
      if (forcedStatus !== null || settled) return;
      spawnError ??= toSpawnError(error);
      requestTermination('spawn-error');
    };
    const onStdinError = () => {
      // EPIPE is expected when a process exits before consuming all optional input.
    };

    const finalize = (exitCode: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      if (gracePollTimer) clearTimeout(gracePollTimer);
      if (groupPollTimer) clearTimeout(groupPollTimer);
      child.stdout.off('data', onStdout);
      child.stderr.off('data', onStderr);
      controlStream?.off('data', onControl);
      child.stdout.off('error', onOutputError);
      child.stderr.off('error', onOutputError);
      controlStream?.off('error', onOutputError);
      child.off('error', onChildError);
      child.stdin.off('error', onStdinError);

      let status: BoundedProcessStatus;
      if (forcedStatus !== null) status = forcedStatus;
      else if (spawnError !== null) status = 'spawn-error';
      else if (signal !== null) status = 'signaled';
      else if (exitCode === 0) status = 'exited';
      else status = 'nonzero';

      resolveResult({
        status,
        durationMs: performance.now() - startedAt,
        exitCode: status === 'spawn-error' ? null : exitCode,
        signal: status === 'spawn-error' ? null : signal,
        stdoutBytes,
        stderrBytes,
        outputBytes: totalBytes(),
        stdoutSha256: stdoutHash.digest('hex'),
        stderrSha256: stderrHash.digest('hex'),
        controlBytes,
        controlSha256: controlHash.digest('hex'),
        controlOutput: spec.controlOutputMaxBytes === undefined
          ? null
          : Buffer.concat(controlChunks, controlBytes),
        spawnError,
      });
    };

    const maybeFinalize = () => {
      if (!streamsClosed || !drainComplete || leaderOutcome === null) return;
      finalize(leaderOutcome.exitCode, leaderOutcome.signal);
    };

    const forceIsolationFailure = (code: string, message: string) => {
      if (settled) return;
      spawnError ??= { code, message };
      try { child.kill('SIGKILL'); } catch { /* Best-effort direct-child fallback. */ }
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      controlStream?.destroy();
      leaderOutcome ??= { exitCode: null, signal: 'SIGKILL' };
      streamsClosed = true;
      drainComplete = true;
      maybeFinalize();
    };

    const confirmProcessGroupStopped = (deadline: number) => {
      if (settled) return;
      const state = inspectProcessGroup(child);
      if (state === 'gone') {
        drainComplete = true;
        maybeFinalize();
        return;
      }
      if (state === 'unknown') {
        forceIsolationFailure('EPERM', 'Unable to inspect isolated process group after SIGKILL');
        return;
      }
      if (performance.now() >= deadline) {
        forceIsolationFailure('EBUSY', 'Isolated process group remained live after SIGKILL');
        return;
      }
      groupPollTimer = setTimeout(() => {
        groupPollTimer = undefined;
        if (settled) return;
        confirmProcessGroupStopped(deadline);
      }, PROCESS_GROUP_POLL_MS);
    };

    const finishDrainAfterGrace = () => {
      if (settled || killTimer !== undefined) return;
      const pollDuringGrace = () => {
        if (settled || drainComplete || killTimer === undefined) return;
        if (inspectProcessGroup(child) === 'gone') {
          clearTimeout(killTimer);
          killTimer = undefined;
          drainComplete = true;
          maybeFinalize();
          return;
        }
        gracePollTimer = setTimeout(() => {
          gracePollTimer = undefined;
          pollDuringGrace();
        }, PROCESS_GROUP_POLL_MS);
      };
      killTimer = setTimeout(() => {
        killTimer = undefined;
        if (settled) return;
        if (gracePollTimer) {
          clearTimeout(gracePollTimer);
          gracePollTimer = undefined;
        }
        // POSIX exposes process groups only by numeric PGID. Polling throughout
        // the grace period minimizes the interval in which an exited group ID
        // could be reused before this final signal; hostile-code containment
        // still requires a pidfd/cgroup/supervisor backend.
        const killed = sendProcessGroupSignal(child, 'SIGKILL');
        if (killed === 'failed') {
          spawnError ??= { code: 'EPERM', message: 'Unable to kill isolated process group' };
          try { child.kill('SIGKILL'); } catch { /* Confirmation below remains authoritative. */ }
        } else if (killed === 'gone') {
          drainComplete = true;
          maybeFinalize();
          return;
        }
        confirmProcessGroupStopped(performance.now() + PROCESS_GROUP_CONFIRM_MS);
      }, graceMs);
      gracePollTimer = setTimeout(() => {
        gracePollTimer = undefined;
        pollDuringGrace();
      }, Math.min(PROCESS_GROUP_POLL_MS, Math.max(1, graceMs)));
    };

    const startNaturalDrain = () => {
      if (drainStarted) return;
      drainStarted = true;
      const term = sendProcessGroupSignal(child, 'SIGTERM');
      if (term === 'failed') {
        spawnError ??= { code: 'EPERM', message: 'Unable to drain isolated process group' };
        finishDrainAfterGrace();
      } else if (term === 'gone') {
        drainComplete = true;
        maybeFinalize();
      } else {
        finishDrainAfterGrace();
      }
    };

    const requestTermination = (
      status: 'timed-out' | 'output-limit' | 'control-limit' | 'spawn-error',
    ) => {
      if (forcedStatus !== null || settled) return;
      forcedStatus = status;
      stopReading();
      // The leader may have exited naturally while descendants are still in
      // their grace window. That already has one tracked drain scheduled; do
      // not schedule a second timer against a numeric PGID that could later be
      // reused after this promise settles.
      if (drainStarted) return;
      drainStarted = true;
      const term = sendProcessGroupSignal(child, 'SIGTERM');
      if (term === 'failed') {
        spawnError ??= { code: 'EPERM', message: 'Unable to terminate isolated process group' };
        finishDrainAfterGrace();
      } else if (term === 'gone') {
        drainComplete = true;
        maybeFinalize();
      } else {
        finishDrainAfterGrace();
      }
    };

    const onExit = (exitCode: number | null, signal: NodeJS.Signals | null) => {
      leaderOutcome = { exitCode, signal };
      startNaturalDrain();
      maybeFinalize();
    };

    const onClose = (exitCode: number | null, signal: NodeJS.Signals | null) => {
      leaderOutcome ??= { exitCode, signal };
      streamsClosed = true;
      startNaturalDrain();
      maybeFinalize();
    };

    child.stdout.on('data', onStdout);
    child.stderr.on('data', onStderr);
    controlStream?.on('data', onControl);
    child.stdout.on('error', onOutputError);
    child.stderr.on('error', onOutputError);
    controlStream?.on('error', onOutputError);
    child.once('error', onChildError);
    child.once('exit', onExit);
    child.stdin.on('error', onStdinError);
    child.once('close', onClose);

    timeoutTimer = setTimeout(() => requestTermination('timed-out'), spec.timeoutMs);

    try {
      if (spec.stdin === undefined) child.stdin.end();
      else child.stdin.end(spec.stdin);
    } catch {
      // A process that exits immediately can close stdin synchronously. Its close
      // event still supplies the authoritative structured result.
    }
  });
}
