import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { buildCLI } from '../src/cli/index.js';
import { isMainEntryPath, normalizeArgsForDefaultCommand } from '../src/main.js';

function exitOverrideTree(program: Command): void {
  program.exitOverride();
  for (const sub of program.commands) exitOverrideTree(sub);
}

describe('main entry command normalization', () => {
  it('defaults empty invocations to serve', () => {
    expect(normalizeArgsForDefaultCommand([])).toEqual(['serve']);
  });

  it('preserves known commands and global options', () => {
    expect(normalizeArgsForDefaultCommand(['health'])).toEqual(['health']);
    expect(normalizeArgsForDefaultCommand(['--db', '/tmp/sf.db'])).toEqual(['--db', '/tmp/sf.db']);
  });

  it('does not rewrite unknown commands into serve', async () => {
    const cli = buildCLI();
    exitOverrideTree(cli);

    const args = normalizeArgsForDefaultCommand(['definitely-not-a-command']);

    expect(args).toEqual(['definitely-not-a-command']);
    await expect(cli.parseAsync(['node', 'spacefolding', ...args])).rejects.toThrow(/unknown command/i);
  });

  it('recognizes npm bin symlinks as the main entrypoint', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-main-entry-'));
    const linkPath = join(tempDir, 'spacefolding');
    const mainPath = fileURLToPath(new URL('../src/main.ts', import.meta.url));

    try {
      symlinkSync(mainPath, linkPath);

      expect(existsSync(linkPath)).toBe(true);
      expect(isMainEntryPath(linkPath, pathToFileURL(mainPath).href)).toBe(true);
      expect(isMainEntryPath(join(tempDir, 'missing'), pathToFileURL(mainPath).href)).toBe(false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
