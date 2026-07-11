import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveGitExecutable } from '../benchmarks/task-success/git-worktree.ts';
import {
  parseQualificationArgs,
  runQualificationCli,
} from '../benchmarks/task-success/qualify.ts';
import {
  QUALIFICATION_EXIT_CODES,
  qualificationExitCode,
} from '../benchmarks/task-success/qualification-runner.ts';
import type { TaskPatch, TaskSuccessDataset } from '../benchmarks/task-success/types.ts';

const roots: string[] = [];
const gitExecutable = resolveGitExecutable();
const projectRoot = resolve('.');
const cliPath = join(projectRoot, 'benchmarks', 'task-success', 'qualify.ts');

function git(repo: string, args: string[]): string {
  return execFileSync(gitExecutable, ['-c', 'core.hooksPath=/dev/null', '-C', repo, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Qualification CLI Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
      GIT_COMMITTER_NAME: 'Qualification CLI Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
    },
  }).trim();
}

function patch(oldValue: string, newValue: string): TaskPatch {
  const path = 'src/value.txt';
  const content = [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    '@@ -1 +1 @@',
    `-${oldValue}`,
    `+${newValue}`,
    '',
  ].join('\n');
  return {
    format: 'git-unified-diff',
    content,
    sha256: createHash('sha256').update(content).digest('hex'),
    touchedFiles: [path],
    hunks: [{ path, oldStart: 1, oldLines: 1, newStart: 1, newLines: 1 }],
  };
}

function createDatasetFile(): string {
  const root = mkdtempSync(join(tmpdir(), 'spacefolding-qualification-cli-test-'));
  roots.push(root);
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  execFileSync(gitExecutable, ['init', '--quiet', repo]);
  git(repo, ['config', 'user.name', 'Qualification CLI Fixture']);
  git(repo, ['config', 'user.email', 'fixture@example.invalid']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(repo, 'src', 'value.txt'), 'old\n');
  git(repo, ['add', '--all']);
  git(repo, ['commit', '--quiet', '-m', 'base']);
  const repositoryPath = realpathSync(repo);
  const dataset: TaskSuccessDataset = {
    schemaVersion: 1,
    tasks: [{
      schemaVersion: 1,
      id: 'cli-file-assertion',
      repository: { path: repositoryPath, baseRevision: git(repo, ['rev-parse', 'HEAD']) },
      task: {
        text: 'Correct the stored result so it contains the approved output.',
        contamination: {
          mentionsTouchedFiles: false,
          includesGoldPatch: false,
          includesJudgeEvidence: false,
        },
      },
      goldPatch: patch('old', 'gold'),
      wrongPatch: patch('old', 'wrong'),
      judge: {
        kind: 'file-assertion',
        assertions: [{ path: 'src/value.txt', operator: 'equals', value: 'gold\n' }],
      },
      hiddenEvidence: { goldPatch: true, wrongPatch: true, judge: true, touchedHunks: true },
      execution: { timeoutMs: 10_000, maxOutputBytes: 64 * 1024, envAllowlist: [] },
      reproducibility: { source: 'synthetic', sourceRevision: null, generator: 'cli-fixture' },
    }],
  };
  const datasetPath = join(root, 'dataset.json');
  writeFileSync(datasetPath, JSON.stringify(dataset));
  return datasetPath;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('task-success qualification CLI', () => {
  it('parses a required dataset and optional pretty output without executing', () => {
    expect(parseQualificationArgs(['--dataset', 'tasks.json'], '/tmp/work')).toEqual({
      datasetPath: '/tmp/work/tasks.json',
      pretty: false,
    });
    expect(parseQualificationArgs(['--pretty', '--dataset', '/tmp/tasks.json'])).toEqual({
      datasetPath: '/tmp/tasks.json',
      pretty: true,
    });
    expect(() => parseQualificationArgs([])).toThrow('--dataset is required');
    expect(() => parseQualificationArgs(['--dataset'])).toThrow('--dataset requires a value');
    expect(() => parseQualificationArgs(['--unknown'])).toThrow('Unknown argument');
    expect(() => parseQualificationArgs(['--dataset', 'a', '--dataset', 'b'])).toThrow(
      'exactly once',
    );
  });

  it('keeps import side-effect free and emits pure JSON with exit 0 for an accepted dataset', () => {
    const imported = spawnSync(process.execPath, [
      '--import',
      'tsx',
      '--eval',
      `import(${JSON.stringify(pathToFileURL(cliPath).href)})`,
    ], { cwd: projectRoot, encoding: 'utf8' });
    expect(imported.status).toBe(0);
    expect(imported.stdout).toBe('');
    expect(imported.stderr).toBe('');

    const datasetPath = createDatasetFile();
    const executed = spawnSync(process.execPath, [
      '--import',
      'tsx',
      cliPath,
      '--dataset',
      datasetPath,
    ], { cwd: projectRoot, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    expect(executed.status).toBe(0);
    expect(executed.stderr).toBe('');
    expect(JSON.parse(executed.stdout)).toMatchObject({
      schemaVersion: 1,
      classification: 'accepted',
      exitCode: 0,
      declaredTasks: 1,
      completedTasks: 1,
    });
  });

  it('returns JSON input errors and exposes the complete exit precedence', async () => {
    const missing = await runQualificationCli(['--dataset', '/tmp/does-not-exist-task-success.json']);
    expect(missing).toMatchObject({
      exitCode: 2,
      payload: { classification: 'input-invalid', reasonCode: 'dataset_load_invalid', exitCode: 2 },
    });

    const executed = spawnSync(process.execPath, [
      '--import',
      'tsx',
      cliPath,
      '--unknown',
    ], { cwd: projectRoot, encoding: 'utf8' });
    expect(executed.status).toBe(2);
    expect(executed.stderr).toBe('');
    expect(JSON.parse(executed.stdout)).toMatchObject({
      classification: 'input-invalid',
      reasonCode: 'cli_usage_invalid',
      exitCode: 2,
    });

    expect(QUALIFICATION_EXIT_CODES).toEqual({
      accepted: 0,
      rejected: 1,
      'input-invalid': 2,
      indeterminate: 3,
      'safety-violation': 4,
    });
    for (const [classification, exitCode] of Object.entries(QUALIFICATION_EXIT_CODES)) {
      expect(qualificationExitCode({ classification: classification as keyof typeof QUALIFICATION_EXIT_CODES }))
        .toBe(exitCode);
    }
  });
});
