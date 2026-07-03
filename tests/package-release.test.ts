import { readFileSync } from 'node:fs';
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
});
