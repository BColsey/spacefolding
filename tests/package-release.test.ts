import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

interface PackageJson {
  engines?: { node?: string };
  files?: string[];
  scripts?: Record<string, string>;
}

function packageJson(): PackageJson {
  return JSON.parse(readFileSync('package.json', 'utf-8')) as PackageJson;
}

describe('package release metadata', () => {
  it('declares the actual Node engine floor', () => {
    expect(packageJson().engines?.node).toBe('>=20.19.0');
  });

  it('ships runtime Python sidecars without broad source or benchmark allowlists', () => {
    const files = packageJson().files ?? [];

    expect(files).toEqual(expect.arrayContaining([
      'scripts/gpu-embedder.py',
      'scripts/llmlingua-compressor.py',
      'scripts/structural-indexer.py',
    ]));
    expect(files).not.toContain('scripts');
    expect(files).not.toContain('src');
    expect(files).not.toContain('tests');
    expect(files).not.toContain('benchmarks');
  });

  it('exposes package smoke scripts', () => {
    const scripts = packageJson().scripts ?? {};

    expect(scripts['smoke:package']).toBe('bash scripts/smoke-package.sh');
    expect(scripts['smoke:install']).toBe('bash scripts/smoke-install.sh');
  });

  it('prunes obsolete TypeScript outputs after a build without deleting unrelated files', () => {
    expect(packageJson().scripts?.postbuild).toBe('node scripts/prune-dist.mjs');
    const checkout = mkdtempSync(join(tmpdir(), 'sf-prune-'));
    const dist = join(checkout, 'dist', 'core');
    const output = (file: string, source: string) => {
      writeFileSync(join(dist, file), 'export {};\n//# sourceMappingURL=' + file + '.map\n');
      writeFileSync(join(dist, file + '.map'), JSON.stringify({
        version: 3, file, sourceRoot: '', sources: ['../../src/core/' + source],
      }));
    };
    try {
      mkdirSync(dist, { recursive: true });
      mkdirSync(join(checkout, 'src', 'core'), { recursive: true });
      mkdirSync(join(checkout, 'scripts'));
      copyFileSync('scripts/prune-dist.mjs', join(checkout, 'scripts/prune-dist.mjs'));
      writeFileSync(join(checkout, 'src/core/keep.ts'), 'export {};');
      for (const ext of ['.js', '.d.ts']) {
        output('keep' + ext, 'keep.ts');
        output('gone' + ext, 'gone.ts');
      }
      output('other.js', 'different.ts');
      output('manual.js', 'manual.ts');
      writeFileSync(join(dist, 'manual.js'), 'unrelated');
      writeFileSync(join(dist, 'notes.js.map'), 'unrelated');
      if (process.platform !== 'win32') symlinkSync('..', join(dist, 'loop'), 'dir');
      for (let i = 0; i < 2; i++) {
        execFileSync(process.execPath, ['scripts/prune-dist.mjs'], { cwd: checkout });
        for (const ext of ['.js', '.d.ts', '.js.map', '.d.ts.map']) {
          expect(existsSync(join(dist, 'keep' + ext))).toBe(true);
          expect(existsSync(join(dist, 'gone' + ext))).toBe(false);
        }
        for (const file of ['other.js', 'other.js.map', 'manual.js', 'manual.js.map', 'notes.js.map']) {
          expect(existsSync(join(dist, file))).toBe(true);
        }
      }
    } finally {
      rmSync(checkout, { recursive: true, force: true });
    }
  });
});
