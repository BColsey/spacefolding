/** Entrypoint of the single-use, non-networked container. Never run on the host. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { applyControlPatch, collectWorktreeChanges, inspectRepository, withDisposableWorktree } from '../task-success/git-worktree.js';
import { evaluateTaskJudge } from '../task-success/judges.js';
import { isSafeRepoRelativePath } from '../task-success/paths.js';
import type { TaskExecutionLimits, TaskPatch, VitestJudge } from '../task-success/types.js';
import { prepareVitestDependencies } from '../task-success/vitest-judge.js';

export type Trial = {
  files: [string, string][];
  judge: VitestJudge;
  execution: TaskExecutionLimits;
  change: { control: TaskPatch | null } | { replacements: [string, string][] };
};

function checkIsolation() {
  const read = (path: string) => readFileSync(path, 'utf8').trim();
  assert.equal(process.getuid?.(), 1000);
  const status = read('/proc/self/status');
  assert.match(status, /^CapEff:\s+0+$/m);
  assert.match(status, /^NoNewPrivs:\s+1$/m);
  assert.match(status, /^Seccomp:\s+2$/m);
  assert.match(read('/proc/self/mountinfo'), /^\d+ \d+ \d+:\d+ \/ \/ ro,/m);
  assert.deepEqual(read('/proc/net/dev').split('\n').slice(2).map(s => s.split(':')[0].trim()), ['lo']);
  assert.equal(read('/sys/fs/cgroup/memory.max'), '1073741824');
  assert.equal(read('/sys/fs/cgroup/pids.max'), '96');
  assert.equal(read('/sys/fs/cgroup/cpu.max'), '200000 100000');
}

async function run({ files, judge, execution, change }: Trial) {
  assert.equal(judge.kind, 'vitest');
  const base = mkdtempSync('/tmp/source-');
  const allowed = new Set<string>();
  for (const [path, text] of files) {
    assert.ok(isSafeRepoRelativePath(path) && path.startsWith('src/') && path.endsWith('.ts'));
    allowed.add(path);
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), text, { flag: 'wx' });
  }
  // Reconstitute only this revision's sources. No other tasks, Git history,
  // user config, repository scripts, or dependency installers are present.
  writeFileSync(join(base, 'package.json'), '{"private":true,"type":"module"}');
  writeFileSync(join(base, '.gitignore'), '/node_modules\n');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: base, timeout: 5000, encoding: 'utf8' }).trim();
  git('init', '--quiet', '--initial-branch=main');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Source');
  const repository = await inspectRepository(base, git('rev-parse', 'HEAD'));
  return withDisposableWorktree(repository, async root => {
    prepareVitestDependencies(root);
    let paths: string[];
    if ('control' in change) {
      paths = change.control?.touchedFiles ?? [];
      assert.ok(paths.every(path => allowed.has(path)));
      if (change.control) await applyControlPatch(root, change.control);
    } else {
      paths = change.replacements.map(([path]) => path);
      for (const [path, text] of change.replacements) {
        assert.ok(allowed.has(path));
        writeFileSync(join(root, path), text);
      }
    }
    assert.deepEqual(await collectWorktreeChanges(root), [...paths].sort());
    const { outcome, reasonCode, vitestSummary } = await evaluateTaskJudge(judge, root, execution);
    return { outcome, reasonCode, vitestSummary };
  });
}

checkIsolation();
const input = readFileSync(0);
assert.ok(input.length <= 4 * 1024 * 1024);
console.log(JSON.stringify(await run(JSON.parse(input.toString('utf8')))));
