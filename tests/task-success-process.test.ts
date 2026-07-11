import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildChildEnvironment,
  FIXED_CHILD_ENVIRONMENT,
  runBoundedProcess,
  type BoundedProcessSpec,
} from '../benchmarks/task-success/process-runner.ts';

interface OwnedPaths {
  root: string;
  home: string;
  temp: string;
  cwd: string;
}

const roots: string[] = [];

function createOwnedPaths(): OwnedPaths {
  const root = mkdtempSync(join(tmpdir(), 'spacefolding-process-runner-'));
  roots.push(root);
  const home = join(root, 'home');
  const temp = join(root, 'tmp');
  const cwd = join(root, 'cwd');
  mkdirSync(home);
  mkdirSync(temp);
  mkdirSync(cwd);
  return { root, home, temp, cwd };
}

function nodeSpec(
  paths: OwnedPaths,
  script: string,
  args: string[] = [],
  overrides: Partial<BoundedProcessSpec> = {},
): BoundedProcessSpec {
  return {
    executable: process.execPath,
    args: ['-e', script, ...args],
    cwd: paths.cwd,
    environment: {
      homeDir: paths.home,
      tempDir: paths.temp,
      allowlist: ['CI', 'TZ'],
    },
    timeoutMs: 2_000,
    maxOutputBytes: 64 * 1024,
    terminationGraceMs: 100,
    ...overrides,
  };
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return predicate();
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('bounded task-success process runner', () => {
  it('executes direct argv in the exact requested cwd and returns only output digests', async () => {
    const paths = createOwnedPaths();
    const script = [
      'if (process.cwd() !== process.argv[1]) process.exit(20);',
      'if (process.argv[2] !== "literal argument") process.exit(21);',
      'process.stdout.write("ok");',
      'process.stderr.write("note");',
    ].join('');

    const result = await runBoundedProcess(nodeSpec(paths, script, [paths.cwd, 'literal argument']));

    expect(result).toMatchObject({
      status: 'exited',
      exitCode: 0,
      signal: null,
      stdoutBytes: 2,
      stderrBytes: 4,
      outputBytes: 6,
      stdoutSha256: sha256('ok'),
      stderrSha256: sha256('note'),
      spawnError: null,
    });
    expect(result).not.toHaveProperty('stdout');
    expect(result).not.toHaveProperty('stderr');
  });

  it('does not interpret shell metacharacters embedded in arguments', async () => {
    const paths = createOwnedPaths();
    const marker = join(paths.root, 'shell-injection-marker');
    const literal = `value; touch ${marker} && echo injected`;
    const script = `process.exit(process.argv[1] === ${JSON.stringify(literal)} ? 0 : 22);`;

    const result = await runBoundedProcess(nodeSpec(paths, script, [literal]));

    expect(result.status).toBe('exited');
    expect(existsSync(marker)).toBe(false);
  });

  it('builds a fixed environment and excludes inherited secrets, proxies, and runtime injection', async () => {
    const paths = createOwnedPaths();
    const poisonedKeys = [
      'AWS_SECRET_ACCESS_KEY',
      'GITHUB_TOKEN',
      'GIT_DIR',
      'HTTPS_PROXY',
      'NODE_OPTIONS',
      'OPENAI_API_KEY',
      'SSH_AUTH_SOCK',
    ];
    const previous = new Map(poisonedKeys.map((key) => [key, process.env[key]]));
    for (const key of poisonedKeys) process.env[key] = `parent-${key}`;

    try {
      const expected = {
        CI: FIXED_CHILD_ENVIRONMENT.CI,
        TZ: FIXED_CHILD_ENVIRONMENT.TZ,
        HOME: paths.home,
        TMPDIR: paths.temp,
        TMP: paths.temp,
        TEMP: paths.temp,
      };
      const script = [
        `const expected = ${JSON.stringify(expected)};`,
        'const keys = Object.keys(process.env).sort();',
        'const expectedKeys = Object.keys(expected).sort();',
        'if (JSON.stringify(keys) !== JSON.stringify(expectedKeys)) process.exit(30);',
        'for (const [key, value] of Object.entries(expected)) {',
        '  if (process.env[key] !== value) process.exit(31);',
        '}',
      ].join('');

      const result = await runBoundedProcess(nodeSpec(paths, script));
      expect(result.status).toBe('exited');
      expect(buildChildEnvironment({
        homeDir: paths.home,
        tempDir: paths.temp,
        allowlist: ['CI', 'TZ'],
      })).toEqual(expected);
      expect(buildChildEnvironment({
        homeDir: paths.home,
        tempDir: paths.temp,
        allowlist: [],
      })).toEqual({
        HOME: paths.home,
        TMPDIR: paths.temp,
        TMP: paths.temp,
        TEMP: paths.temp,
      });
      expect(() => buildChildEnvironment({
        homeDir: paths.home,
        tempDir: paths.temp,
        allowlist: ['AWS_SECRET_ACCESS_KEY'],
      })).toThrow('environment key is not available in the fixed runner policy');
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('delivers optional stdin without retaining it or child output', async () => {
    const paths = createOwnedPaths();
    const expected = 'bounded input\nwith a second line';
    const script = [
      'let input = "";',
      'process.stdin.setEncoding("utf8");',
      'process.stdin.on("data", chunk => { input += chunk; });',
      `process.stdin.on("end", () => process.exit(input === ${JSON.stringify(expected)} ? 0 : 40));`,
    ].join('');

    const result = await runBoundedProcess(nodeSpec(paths, script, [], { stdin: expected }));

    expect(result).toMatchObject({ status: 'exited', exitCode: 0, outputBytes: 0 });
  });

  it('captures a bounded runner-owned descriptor without mixing it into task output', async () => {
    const paths = createOwnedPaths();
    const result = await runBoundedProcess(nodeSpec(
      paths,
      'require("node:fs").writeSync(3, "trusted-summary"); process.stdout.write("task");',
      [],
      { controlOutputMaxBytes: 1024 },
    ));

    expect(result).toMatchObject({
      status: 'exited',
      outputBytes: 4,
      stdoutBytes: 4,
      controlBytes: 15,
      controlSha256: sha256('trusted-summary'),
    });
    expect(result.controlOutput?.toString('utf8')).toBe('trusted-summary');
  });

  it('fails closed when the runner-owned descriptor exceeds its independent bound', async () => {
    const paths = createOwnedPaths();
    const result = await runBoundedProcess(nodeSpec(
      paths,
      'require("node:fs").writeSync(3, Buffer.alloc(2048, 120));',
      [],
      { controlOutputMaxBytes: 64, terminationGraceMs: 25 },
    ));

    expect(result).toMatchObject({
      status: 'control-limit',
      outputBytes: 0,
      controlBytes: 64,
      controlSha256: sha256(Buffer.alloc(64, 120)),
    });
    expect(result.controlOutput).toEqual(Buffer.alloc(64, 120));
  });

  it('distinguishes an ordinary nonzero exit', async () => {
    const paths = createOwnedPaths();
    const result = await runBoundedProcess(nodeSpec(paths, 'process.exit(7);'));

    expect(result).toMatchObject({
      status: 'nonzero',
      exitCode: 7,
      signal: null,
      spawnError: null,
    });
  });

  it('returns a structured spawn error for a missing absolute executable', async () => {
    const paths = createOwnedPaths();
    const missing = join(paths.root, 'does-not-exist');
    const result = await runBoundedProcess({
      ...nodeSpec(paths, ''),
      executable: missing,
      args: [],
    });

    expect(result).toMatchObject({
      status: 'spawn-error',
      exitCode: null,
      signal: null,
      outputBytes: 0,
    });
    expect(result.spawnError?.code).toBe('ENOENT');
    expect(result.spawnError?.message).toContain(missing);
  });

  it('terminates a timed-out process and reports timeout rather than a judge failure', async () => {
    const paths = createOwnedPaths();
    const result = await runBoundedProcess(nodeSpec(
      paths,
      'setInterval(() => {}, 1_000);',
      [],
      { timeoutMs: 100, terminationGraceMs: 50 },
    ));

    expect(result.status).toBe('timed-out');
    expect(result.durationMs).toBeGreaterThanOrEqual(90);
    expect(result.durationMs).toBeLessThan(2_000);
  });

  it('enforces a combined output cap and hashes only the bounded prefix', async () => {
    const paths = createOwnedPaths();
    const result = await runBoundedProcess(nodeSpec(
      paths,
      'process.stdout.write(Buffer.alloc(8192, 97));',
      [],
      { maxOutputBytes: 1_024, terminationGraceMs: 25 },
    ));

    expect(result).toMatchObject({
      status: 'output-limit',
      stdoutBytes: 1_024,
      stderrBytes: 0,
      outputBytes: 1_024,
      stdoutSha256: sha256(Buffer.alloc(1_024, 97)),
    });
  });

  it('applies the byte ceiling across stdout and stderr together', async () => {
    const paths = createOwnedPaths();
    const result = await runBoundedProcess(nodeSpec(
      paths,
      'process.stdout.write(Buffer.alloc(800, 97)); process.stderr.write(Buffer.alloc(800, 98));',
      [],
      { maxOutputBytes: 1_000, terminationGraceMs: 25 },
    ));

    expect(result.status).toBe('output-limit');
    expect(result.outputBytes).toBe(1_000);
    expect(result.stdoutBytes + result.stderrBytes).toBe(1_000);
  });

  it.skipIf(process.platform === 'win32')('reports an external process signal distinctly', async () => {
    const paths = createOwnedPaths();
    const result = await runBoundedProcess(nodeSpec(paths, 'process.kill(process.pid, "SIGTERM");'));

    expect(result).toMatchObject({ status: 'signaled', exitCode: null, signal: 'SIGTERM' });
  });

  it.skipIf(process.platform === 'win32')('terminates POSIX descendants in the detached process group', async () => {
    const paths = createOwnedPaths();
    const pidPath = join(paths.root, 'descendant.pid');
    const termPath = join(paths.root, 'descendant.term');
    const descendantScript = [
      'const fs = require("node:fs");',
      `fs.writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));`,
      'process.on("SIGTERM", () => {',
      `  fs.writeFileSync(${JSON.stringify(termPath)}, "term");`,
      '});',
      'setInterval(() => {}, 1_000);',
    ].join('');
    const leaderScript = [
      'require("node:child_process").spawn(',
      '  process.execPath,',
      `  ["-e", ${JSON.stringify(descendantScript)}],`,
      '  { stdio: "ignore" },',
      ');',
      'setInterval(() => {}, 1_000);',
    ].join('');

    const result = await runBoundedProcess(nodeSpec(
      paths,
      leaderScript,
      [],
      { timeoutMs: 500, terminationGraceMs: 300 },
    ));

    expect(result.status).toBe('timed-out');
    expect(await waitUntil(() => existsSync(pidPath))).toBe(true);
    expect(await waitUntil(() => existsSync(termPath))).toBe(true);
    const descendantPid = Number(readFileSync(pidPath, 'utf8'));
    expect(Number.isSafeInteger(descendantPid)).toBe(true);
    expect(await waitUntil(() => {
      try {
        process.kill(descendantPid, 0);
        if (process.platform === 'linux') {
          const statPath = `/proc/${descendantPid}/stat`;
          if (existsSync(statPath)) {
            const stat = readFileSync(statPath, 'utf8');
            return /\) Z /.test(stat);
          }
        }
        return false;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ESRCH';
      }
    })).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('drains background descendants after a successful leader exit', async () => {
    const paths = createOwnedPaths();
    const pidPath = join(paths.root, 'successful-descendant.pid');
    const termPath = join(paths.root, 'successful-descendant.term');
    const descendantScript = [
      'const fs = require("node:fs");',
      `fs.writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));`,
      'process.on("SIGTERM", () => {',
      `  fs.writeFileSync(${JSON.stringify(termPath)}, "term");`,
      '});',
      'setInterval(() => {}, 1_000);',
    ].join('');
    const leaderScript = [
      'const fs = require("node:fs");',
      'require("node:child_process").spawn(',
      '  process.execPath,',
      `  ["-e", ${JSON.stringify(descendantScript)}],`,
      '  { stdio: "ignore" },',
      ');',
      `const pidPath = ${JSON.stringify(pidPath)};`,
      'const waitBuffer = new Int32Array(new SharedArrayBuffer(4));',
      'const deadline = Date.now() + 1_000;',
      'while (!fs.existsSync(pidPath) && Date.now() < deadline) Atomics.wait(waitBuffer, 0, 0, 10);',
      'process.exit(fs.existsSync(pidPath) ? 0 : 71);',
    ].join('');

    const result = await runBoundedProcess(nodeSpec(
      paths,
      leaderScript,
      [],
      { timeoutMs: 2_000, terminationGraceMs: 200 },
    ));

    expect(result.status).toBe('exited');
    expect(existsSync(pidPath)).toBe(true);
    expect(existsSync(termPath)).toBe(true);
    const descendantPid = Number(readFileSync(pidPath, 'utf8'));
    expect(await waitUntil(() => {
      try {
        process.kill(descendantPid, 0);
        if (process.platform === 'linux') {
          const statPath = `/proc/${descendantPid}/stat`;
          return existsSync(statPath) && /\) Z /.test(readFileSync(statPath, 'utf8'));
        }
        return false;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ESRCH';
      }
    })).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('keeps natural-drain and timeout racing on one tracked kill timer', async () => {
    const paths = createOwnedPaths();
    const readyPath = join(paths.root, 'race-descendant.ready');
    const descendantScript = [
      'const fs = require("node:fs");',
      'process.on("SIGTERM", () => {});',
      `fs.writeFileSync(${JSON.stringify(readyPath)}, "ready");`,
      'setInterval(() => {}, 1_000);',
    ].join('');
    const leaderScript = [
      'const fs = require("node:fs");',
      'require("node:child_process").spawn(',
      '  process.execPath,',
      `  ["-e", ${JSON.stringify(descendantScript)}],`,
      '  { stdio: "ignore" },',
      ');',
      `const readyPath = ${JSON.stringify(readyPath)};`,
      'const waitBuffer = new Int32Array(new SharedArrayBuffer(4));',
      'const deadline = Date.now() + 1_000;',
      'while (!fs.existsSync(readyPath) && Date.now() < deadline) Atomics.wait(waitBuffer, 0, 0, 10);',
      'setTimeout(() => process.exit(fs.existsSync(readyPath) ? 0 : 72), 200);',
    ].join('');
    const originalKill = process.kill.bind(process);
    let groupKills = 0;
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid < 0 && signal === 'SIGKILL') groupKills++;
      return originalKill(pid, signal);
    });

    try {
      const result = await runBoundedProcess(nodeSpec(
        paths,
        leaderScript,
        [],
        { timeoutMs: 300, terminationGraceMs: 250 },
      ));
      expect(result.status).toBe('timed-out');
      await new Promise((resolve) => setTimeout(resolve, 350));
      expect(groupKills).toBe(1);
    } finally {
      killSpy.mockRestore();
    }
  });
});
