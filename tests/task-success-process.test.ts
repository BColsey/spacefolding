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
import { afterEach, describe, expect, it } from 'vitest';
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
        ...FIXED_CHILD_ENVIRONMENT,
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
});
