import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  TASK_SUCCESS_COMMIT_DRAFT_EXCLUSION_REASONS,
  loadTaskSuccessCommitDraftDataset,
  parseTaskSuccessCommitDraftDataset,
  validateTaskSuccessCommitDraftDataset,
  type TaskSuccessCommitDraftDataset,
} from '../benchmarks/task-success/commit-draft-schema.ts';
import {
  buildCommitDraftDataset,
  messageNamesAnyFile,
  parseArgs,
  validateCommitDraftOutputPath,
  writeCommitDraftDataset,
  type CommitDraftCliOptions,
} from '../benchmarks/task-success/generate-commit-drafts.ts';
import { resolveGitExecutable } from '../benchmarks/task-success/git-worktree.ts';
import { parseTaskSuccessDataset, validateTaskSuccessDataset } from '../benchmarks/task-success/schema.ts';
import { TASK_SUCCESS_LIMITS } from '../benchmarks/task-success/schema.ts';

interface TestRepository {
  root: string;
  repo: string;
}

const roots: string[] = [];
const gitExecutable = resolveGitExecutable();

function git(repo: string, args: string[]): string {
  return runCommand(gitExecutable, ['-c', 'core.hooksPath=/dev/null', '-C', repo, ...args], {
    cwd: undefined,
  }).trim();
}

function runCommand(
  executable: string,
  args: string[],
  options: { cwd: string | undefined },
): string {
  const result = spawnSync(executable, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Commit Draft Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
      GIT_COMMITTER_NAME: 'Commit Draft Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
    },
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error && (result.error as NodeJS.ErrnoException).code !== 'EPERM') {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `Command failed (${result.status ?? result.signal ?? 'unknown'}): ${executable} ${args.join(' ')}`
      + (result.stderr.trim() ? `\n${result.stderr.trim()}` : ''),
    );
  }
  return result.stdout;
}

function createRepository(): TestRepository {
  const root = mkdtempSync(join(tmpdir(), 'spacefolding-commit-draft-test-'));
  roots.push(root);
  const repo = join(root, 'repo');
  mkdirSync(repo);
  runCommand(gitExecutable, ['init', '--quiet', repo], { cwd: undefined });
  git(repo, ['config', 'user.name', 'Commit Draft Fixture']);
  git(repo, ['config', 'user.email', 'fixture@example.invalid']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  mkdirSync(join(repo, 'src'));
  return { root, repo: realpathSync(repo) };
}

function commit(repo: string, message: string): string {
  git(repo, ['add', '--all']);
  git(repo, ['commit', '--quiet', '-m', message]);
  return git(repo, ['rev-parse', 'HEAD']);
}

function options(repo: string, overrides: Partial<CommitDraftCliOptions> = {}): CommitDraftCliOptions {
  return {
    repo,
    output: join(tmpdir(), 'spacefolding-task-success-commit-drafts-test.json'),
    maxCommits: 20,
    limit: 10,
    minFiles: 1,
    maxFiles: 5,
    includeTests: false,
    ...overrides,
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('task-success commit-draft generator CLI parsing', () => {
  it('is import-safe, defaults output to /tmp, and refuses repository/package writes', () => {
    const parsed = parseArgs([]);
    expect(parsed.output).toBe(join('/tmp', 'spacefolding-task-success-commit-drafts.json'));

    expect(() => parseArgs(['--limit', '0'])).toThrow('--limit must be a positive integer');
    expect(() => parseArgs(['--limit', '10', '--max-commits', '5'])).toThrow(
      '--limit must not exceed --max-commits',
    );
    expect(() => parseArgs(['--output', 'benchmarks/drafts.json'])).toThrow(
      /inside the repository/,
    );
    expect(() => parseArgs(['--unknown'])).toThrow('Unknown argument: --unknown');
    expect(() => parseArgs(['--seed', 'misleading'])).toThrow('Unknown argument: --seed');
    expect(() => parseArgs(['--include-merges'])).toThrow('Unknown argument: --include-merges');
  });

  it('refuses output paths whose /tmp parent resolves back into the repository', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-drafts-symlink-'));
    roots.push(tempDir);
    const repoLink = join(tempDir, 'repo-link');
    symlinkSync(process.cwd(), repoLink, 'dir');

    expect(() => validateCommitDraftOutputPath(join(repoLink, 'drafts.json'))).toThrow(
      /inside the repository/,
    );
  });

  it('rejects ordinary touched-file stems as hidden localization evidence', () => {
    expect(messageNamesAnyFile('Fix parser behavior', ['src/parser.js'])).toBe(true);
    expect(messageNamesAnyFile('Fix unrelated behavior', ['src/parser.js'])).toBe(false);
  });
});

describe('task-success commit-draft schema', () => {
  it('rejects non-draft placeholders and unknown fields', () => {
    const repo = createRepository();
    writeFileSync(join(repo.repo, 'src', 'value.js'), 'export const value = 1;\n');
    const base = commit(repo.repo, 'Initial implementation');
    writeFileSync(join(repo.repo, 'src', 'value.js'), 'export const value = 2;\n');
    const fix = commit(repo.repo, 'Correct arithmetic behavior');
    const { dataset } = buildCommitDraftDataset(options(repo.repo));
    const malformed = structuredClone(dataset) as TaskSuccessCommitDraftDataset & {
      extra?: boolean;
    };
    malformed.extra = true;
    malformed.candidates[0].judge = {
      kind: 'placeholder',
      reason: 'curator-must-provide-explicit-wrong-patch',
    } as TaskSuccessCommitDraftDataset['candidates'][number]['judge'];
    malformed.candidates[0].repository.baseRevision = fix;
    malformed.candidates[0].reproducibility.parentRevision = base;

    const result = validateTaskSuccessCommitDraftDataset(malformed, 'drafts');
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(expect.arrayContaining([
      'drafts: unknown field extra',
      'drafts.candidates[0].judge.reason must be curator-must-provide-deterministic-judge',
    ]));
    expect(result.errors.some((error) => error.includes('parentRevision must match'))).toBe(true);
  });

  it('rejects filename-stem contamination and generator-count/object-format mismatches', () => {
    const repo = createRepository();
    writeFileSync(join(repo.repo, 'src', 'parser.js'), 'export const value = 1;\n');
    commit(repo.repo, 'Initial implementation');
    writeFileSync(join(repo.repo, 'src', 'parser.js'), 'export const value = 2;\n');
    commit(repo.repo, 'Correct stored behavior');
    const { dataset } = buildCommitDraftDataset(options(repo.repo));

    const contaminated = structuredClone(dataset);
    contaminated.candidates[0].task.text = 'Fix parser behavior without revealing localization evidence.';
    expect(validateTaskSuccessCommitDraftDataset(contaminated, 'contaminated').errors).toContain(
      'contaminated.candidates[0].task.text exposes hidden file evidence: src/parser.js',
    );

    const countMismatch = structuredClone(dataset);
    const duplicate = structuredClone(countMismatch.candidates[0]);
    duplicate.id = 'D0002';
    countMismatch.candidates.push(duplicate);
    countMismatch.candidateCount = 2;
    countMismatch.generator.limit = 1;
    expect(validateTaskSuccessCommitDraftDataset(countMismatch, 'count-mismatch').errors).toContain(
      'count-mismatch.candidateCount must not exceed generator.limit',
    );

    const objectMismatch = structuredClone(dataset);
    objectMismatch.repository.objectFormat = 'sha256';
    expect(validateTaskSuccessCommitDraftDataset(objectMismatch, 'object-mismatch').errors).toContain(
      'object-mismatch.candidates[0].repository revisions must match dataset repository.objectFormat',
    );
  });
});

describe('task-success commit-draft generation', () => {
  it('ignores inherited Git repository-binding variables', () => {
    const target = createRepository();
    writeFileSync(join(target.repo, 'src', 'target.js'), 'export const value = 1;\n');
    commit(target.repo, 'Initial target implementation');
    writeFileSync(join(target.repo, 'src', 'target.js'), 'export const value = 2;\n');
    const targetFix = commit(target.repo, 'Correct stored behavior');

    const foreign = createRepository();
    writeFileSync(join(foreign.repo, 'src', 'foreign.js'), 'export const foreign = 1;\n');
    commit(foreign.repo, 'Initial foreign implementation');

    const priorGitDir = process.env.GIT_DIR;
    const priorWorkTree = process.env.GIT_WORK_TREE;
    process.env.GIT_DIR = join(foreign.repo, '.git');
    process.env.GIT_WORK_TREE = foreign.repo;
    try {
      const { dataset: generated } = buildCommitDraftDataset(options(target.repo));
      expect(generated.candidates).toHaveLength(1);
      expect(generated.candidates[0].repository.fixRevision).toBe(targetFix);
      expect(generated.candidates[0].goldPatch.touchedFiles).toEqual(['src/target.js']);
    } finally {
      if (priorGitDir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = priorGitDir;
      if (priorWorkTree === undefined) delete process.env.GIT_WORK_TREE;
      else process.env.GIT_WORK_TREE = priorWorkTree;
    }
  });

  it('derives history from object IDs without honoring local replacement refs', () => {
    const repo = createRepository();
    writeFileSync(join(repo.repo, 'src', 'value.js'), 'export const value = 1;\n');
    const base = commit(repo.repo, 'Initial implementation');
    writeFileSync(join(repo.repo, 'src', 'value.js'), 'export const value = 2;\n');
    const fix = commit(repo.repo, 'Correct stored behavior');
    const tree = git(repo.repo, ['show', '-s', '--format=%T', fix]);
    const replacement = git(repo.repo, [
      'commit-tree', tree, '-p', base, '-m', 'Spoof replacement history behavior',
    ]);
    git(repo.repo, ['replace', fix, replacement]);

    const { dataset } = buildCommitDraftDataset(options(repo.repo));

    expect(dataset.candidates).toHaveLength(1);
    expect(dataset.candidates[0].repository.fixRevision).toBe(fix);
    expect(dataset.candidates[0].task.text).toBe('Correct stored behavior');
  });

  it('binds parent/fix revisions from history, derives gold patch metadata, and never emits a TaskSuccessDataset', () => {
    const repo = createRepository();
    writeFileSync(join(repo.repo, 'src', 'math.js'), 'export function add(a, b) { return a - b; }\n');
    const base = commit(repo.repo, 'Initial arithmetic helper');
    writeFileSync(join(repo.repo, 'src', 'math.js'), 'export function add(a, b) { return a + b; }\n');
    const fix = commit(repo.repo, 'Correct addition behavior');
    writeFileSync(join(repo.repo, 'README.md'), 'later docs\n');
    const head = commit(repo.repo, 'Update project notes');

    writeFileSync(join(repo.repo, 'src', 'math.js'), 'dirty live checkout bytes\n');
    writeFileSync(join(repo.repo, 'local-notes.txt'), 'untracked live checkout bytes\n');
    const beforeDirty = readFileSync(join(repo.repo, 'src', 'math.js'), 'utf8');
    const beforeUntracked = readFileSync(join(repo.repo, 'local-notes.txt'), 'utf8');

    const { dataset, summary } = buildCommitDraftDataset(options(repo.repo, { limit: 1 }));
    expect(summary.exclusions).toBe(dataset.exclusions);
    expect(summary.commitsScanned).toBe(2);
    expect(dataset.candidateCount).toBe(1);
    expect(dataset.exclusions['no-code-files']).toBe(1);
    for (const reason of TASK_SUCCESS_COMMIT_DRAFT_EXCLUSION_REASONS) {
      expect(dataset.exclusions).toHaveProperty(reason);
    }

    const candidate = dataset.candidates[0];
    expect(candidate.status).toBe('draft');
    expect(candidate.repository.baseRevision).toBe(base);
    expect(candidate.repository.fixRevision).toBe(fix);
    expect(candidate.repository.fixRevision).not.toBe(head);
    expect(candidate.reproducibility).toMatchObject({
      source: 'commit-derived',
      sourceRevision: fix,
      parentRevision: base,
    });
    expect(candidate.goldPatch.touchedFiles).toEqual(['src/math.js']);
    expect(candidate.goldPatch.hunks).toEqual([{
      path: 'src/math.js',
      oldStart: 1,
      oldLines: 1,
      newStart: 1,
      newLines: 1,
    }]);
    expect(candidate.goldPatch.content).toContain('-export function add(a, b) { return a - b; }');
    expect(candidate.goldPatch.content).toContain('+export function add(a, b) { return a + b; }');
    expect(candidate.goldPatch.sha256).toBe(
      createHash('sha256').update(candidate.goldPatch.content).digest('hex'),
    );
    expect(candidate.wrongPatch).toEqual({
      kind: 'placeholder',
      reason: 'curator-must-provide-explicit-wrong-patch',
    });
    expect(candidate.judge).toEqual({
      kind: 'placeholder',
      reason: 'curator-must-provide-deterministic-judge',
    });
    expect(JSON.stringify(candidate)).not.toMatch(/certif/i);

    expect(parseTaskSuccessCommitDraftDataset(dataset)).toBe(dataset);
    expect(validateTaskSuccessDataset(dataset, 'draft-as-task-success').valid).toBe(false);
    expect(() => parseTaskSuccessDataset(dataset, 'draft-as-task-success')).toThrow();
    expect(readFileSync(join(repo.repo, 'src', 'math.js'), 'utf8')).toBe(beforeDirty);
    expect(readFileSync(join(repo.repo, 'local-notes.txt'), 'utf8')).toBe(beforeUntracked);
  });

  it.skipIf(process.platform === 'win32')('retains exclusion counts for unsafe and unsupported historical patch shapes', () => {
    const repo = createRepository();
    writeFileSync(join(repo.repo, 'src', 'regular.js'), 'export const regular = 1;\n');
    writeFileSync(join(repo.repo, 'src', 'rename_me.js'), 'export const renamed = 1;\n');
    commit(repo.repo, 'Initial source files');

    git(repo.repo, ['mv', 'src/rename_me.js', 'src/renamed.js']);
    commit(repo.repo, 'Move helper implementation');

    chmodSync(join(repo.repo, 'src', 'regular.js'), 0o755);
    commit(repo.repo, 'Adjust executable permissions');

    writeFileSync(join(repo.repo, 'src', 'binary.js'), Buffer.from([0, 1, 2, 3, 0, 4]));
    commit(repo.repo, 'Store encoded parser fixture');

    writeFileSync(join(repo.repo, 'src', 'huge.js'), `export const huge = "${'x'.repeat(TASK_SUCCESS_LIMITS.maxPatchBytes)}";\n`);
    commit(repo.repo, 'Add generated payload helper');

    writeFileSync(join(repo.repo, 'src', 'bad name.js'), 'export const unsafe = true;\n');
    commit(repo.repo, 'Add unsafe helper path');

    writeFileSync(
      join(repo.repo, 'src', 'copied.js'),
      readFileSync(join(repo.repo, 'src', 'regular.js'), 'utf8'),
    );
    commit(repo.repo, 'Duplicate helper implementation');

    const { dataset } = buildCommitDraftDataset(options(repo.repo, { maxCommits: 6, limit: 6 }));
    expect(dataset.candidateCount).toBe(0);
    expect(dataset.exclusions['unsafe-path']).toBe(1);
    expect(dataset.exclusions['oversized-patch']).toBe(1);
    expect(dataset.exclusions['unsupported-diff']).toBeGreaterThanOrEqual(4);
  });

  it('writes, reloads, and validates draft JSON without source contents beyond patch evidence', () => {
    const repo = createRepository();
    const output = join(tmpdir(), `spacefolding-commit-drafts-${process.pid}.json`);
    roots.push(output);
    writeFileSync(join(repo.repo, 'src', 'value.js'), 'export const value = 1;\n');
    commit(repo.repo, 'Initial value helper');
    writeFileSync(join(repo.repo, 'src', 'value.js'), 'export const value = 2;\n');
    commit(repo.repo, 'Correct stored behavior');

    const summary = writeCommitDraftDataset(options(repo.repo, { output, limit: 1 }));
    const loaded = loadTaskSuccessCommitDraftDataset(output);
    expect(summary.candidates).toBe(1);
    expect(loaded.candidateCount).toBe(1);
    expect(existsSync(output)).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(output).mode & 0o777).toBe(0o600);
    }
    const original = readFileSync(output, 'utf8');
    expect(() => writeCommitDraftDataset(options(repo.repo, { output, limit: 1 }))).toThrow(
      /Refusing to overwrite/,
    );
    expect(readFileSync(output, 'utf8')).toBe(original);
  });

  it('refuses to write draft evidence into the repository being mined', () => {
    const repo = createRepository();
    writeFileSync(join(repo.repo, 'src', 'value.js'), 'export const value = 1;\n');
    commit(repo.repo, 'Initial implementation');
    writeFileSync(join(repo.repo, 'src', 'value.js'), 'export const value = 2;\n');
    commit(repo.repo, 'Correct stored behavior');

    expect(() => writeCommitDraftDataset(options(repo.repo, {
      output: join(repo.repo, 'hidden-drafts.json'),
      limit: 1,
    }))).toThrow(/inside the repository being mined/);
    expect(existsSync(join(repo.repo, 'hidden-drafts.json'))).toBe(false);
  });
});
