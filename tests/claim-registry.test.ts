import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parseClaimRegistry,
  validateClaimRegistry,
} from '../benchmarks/claim-registry.ts';

describe('claim registry', () => {
  it('parses the checked-in claim tables', () => {
    const result = validateClaimRegistry('CLAIMS.md');

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.entries.map((entry) => entry.claim)).toEqual([
      'Retrieval localization (Paper #1)',
      'Compression losslessness (Paper #2)',
      'Reranker reliability',
    ]);
    expect(result.checkedJsonManifests).toEqual([
      'benchmarks/claims/compression-losslessness.json',
      'benchmarks/claims/reranker-reliability.json',
    ]);
    expect(result.legacyMdOnlyClaims).toEqual(['Retrieval localization (Paper #1)']);
    expect(result.entries.find((entry) => entry.claim === 'Compression losslessness (Paper #2)')?.statusCell)
      .toBe('done');
    expect(JSON.parse(readFileSync('benchmarks/claims/compression-losslessness.json', 'utf-8')).status)
      .toBe('done');
    expect(result.diagnostics.join(' ')).toContain('Compression losslessness (Paper #2)');
    expect(result.diagnostics.join(' ')).toContain('unretained generated /tmp artifact');
  });

  it('extracts manifest paths from markdown code spans only', () => {
    const entries = parseClaimRegistry(`
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Example | \`benchmarks/claims/reranker-reliability.json\` (\`2026-id\`) + \`benchmarks/FROZEN-CLAIM.md\` | candidate | pending | Example. |
`);

    expect(entries).toHaveLength(1);
    expect(entries[0].codePaths).toEqual([
      'benchmarks/claims/reranker-reliability.json',
      'benchmarks/FROZEN-CLAIM.md',
    ]);
  });

  it('parses escaped pipes and pipes inside code spans without adding columns', () => {
    const entries = parseClaimRegistry(`
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Example \\| detail | \`benchmarks/claims/reranker-reliability.json\` (\`id|literal\`) | candidate | pending | Escaped \\| prose. |
`);

    expect(entries).toHaveLength(1);
    expect(entries[0].claim).toBe('Example | detail');
    expect(entries[0].jsonManifests).toEqual([
      'benchmarks/claims/reranker-reliability.json',
    ]);
  });

  it('parses paths and pipes inside multi-backtick code spans', () => {
    const entries = parseClaimRegistry(`
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Example | \`\`benchmarks/claims/reranker-reliability.json\`\` (\`\`id|literal\`\`) | candidate | pending | Keeps \`\`literal | pipes\`\` in one cell. |
`);

    expect(entries).toHaveLength(1);
    expect(entries[0].codePaths).toEqual([
      'benchmarks/claims/reranker-reliability.json',
    ]);
  });

  it('rejects an md-only claim unless the registry says md only or no JSON manifest', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-registry-'));
    const registryPath = join(tempDir, 'CLAIMS.md');
    writeFileSync(registryPath, `
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Legacy paper | \`benchmarks/FROZEN-CLAIM.md\` | done | confirm | Legacy prose claim. |
`);

    try {
      const result = validateClaimRegistry(registryPath);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        `${registryPath}: claim "Legacy paper" has no JSON manifest; reference exactly one Markdown artifact and mark it explicitly as md only / no JSON manifest`,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects a JSON-backed claim labelled as having no JSON manifest', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-registry-'));
    const registryPath = join(tempDir, 'CLAIMS.md');
    writeFileSync(registryPath, `
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Contradictory paper | \`benchmarks/claims/reranker-reliability.json\` (\`2026-06-reranker-reliability\`; no JSON manifest) | candidate | pending | Contradictory row. |
`);

    try {
      const result = validateClaimRegistry(registryPath);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        `${registryPath}: claim "Contradictory paper" references a JSON manifest but is labelled md only / no JSON manifest`,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects missing JSON manifests referenced by the registry', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-registry-'));
    const registryPath = join(tempDir, 'CLAIMS.md');
    writeFileSync(registryPath, `
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Missing paper | \`benchmarks/claims/missing.json\` | candidate | pending | Missing manifest. |
`);

    try {
      const result = validateClaimRegistry(registryPath);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        `${registryPath}: claim "Missing paper" references missing artifact benchmarks/claims/missing.json`,
      );
      expect(result.errors.some((error) => error.includes('checked-in claim manifest benchmarks/claims/reranker-reliability.json is not referenced'))).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects unsafe manifest paths before attempting to load them', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-registry-'));
    const registryPath = join(tempDir, 'CLAIMS.md');
    writeFileSync(registryPath, `
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Escaping paper | \`../outside.json\` (\`outside-id\`) | candidate | pending | Unsafe path. |
`);

    try {
      const result = validateClaimRegistry(registryPath);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        `${registryPath}: claim "Escaping paper" references unsafe artifact path ../outside.json`,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('requires canonical leading status and verdict tokens plus the exact manifest id', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-registry-'));
    const registryPath = join(tempDir, 'CLAIMS.md');
    writeFileSync(registryPath, `
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Misleading paper | \`benchmarks/claims/reranker-reliability.json\` (\`wrong-id\`) | not candidate | not pending | Misleading cells. |
`);

    try {
      const result = validateClaimRegistry(registryPath);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        `${registryPath}: claim "Misleading paper" status cell must begin with one of: candidate, pre_registered, running, done`,
      );
      expect(result.errors).toContain(
        `${registryPath}: claim "Misleading paper" verdict cell must begin with one of: confirm, debunk, nuance, inconclusive, pending`,
      );
      expect(result.errors).toContain(
        `${registryPath}: claim "Misleading paper" manifest cell must include id "2026-06-reranker-reliability" exactly once`,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects a JSON manifest referenced by multiple claim rows', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-registry-'));
    const registryPath = join(tempDir, 'CLAIMS.md');
    const manifest = '\`benchmarks/claims/reranker-reliability.json\` (\`2026-06-reranker-reliability\`)';
    writeFileSync(registryPath, `
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| First paper | ${manifest} | candidate | pending | First row. |
| Second paper | ${manifest} | candidate | pending | Second row. |
`);

    try {
      const result = validateClaimRegistry(registryPath);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        `${registryPath}: JSON manifest benchmarks/claims/reranker-reliability.json is referenced by multiple claim rows`,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects duplicate ids across distinct checked-in manifests', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-registry-'));
    const claimsDir = join(tempDir, 'benchmarks', 'claims');
    mkdirSync(claimsDir, { recursive: true });
    const manifest = readFileSync('benchmarks/claims/reranker-reliability.json', 'utf-8');
    writeFileSync(join(claimsDir, 'first.json'), manifest);
    writeFileSync(join(claimsDir, 'second.json'), manifest);
    const registryPath = join(tempDir, 'CLAIMS.md');
    writeFileSync(registryPath, `
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| First paper | \`benchmarks/claims/first.json\` (\`2026-06-reranker-reliability\`) | candidate | pending | First row. |
| Second paper | \`benchmarks/claims/second.json\` (\`2026-06-reranker-reliability\`) | candidate | pending | Second row. |
`);

    try {
      const result = validateClaimRegistry(registryPath, tempDir);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        `${registryPath}: manifest id "2026-06-reranker-reliability" is duplicated by benchmarks/claims/first.json and benchmarks/claims/second.json`,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('accepts the canonical pre_registered status token', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-registry-'));
    const claimsDir = join(tempDir, 'benchmarks', 'claims');
    mkdirSync(claimsDir, { recursive: true });
    const manifest = JSON.parse(
      readFileSync('benchmarks/claims/reranker-reliability.json', 'utf-8'),
    ) as Record<string, unknown>;
    manifest.status = 'pre_registered';
    writeFileSync(join(claimsDir, 'pre-registered.json'), JSON.stringify(manifest));
    const registryPath = join(tempDir, 'CLAIMS.md');
    writeFileSync(registryPath, `
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Pre-registered paper | \`benchmarks/claims/pre-registered.json\` (\`2026-06-reranker-reliability\`) | **pre_registered** | **pending** | Ready to run. |
`);

    try {
      const result = validateClaimRegistry(registryPath, tempDir);
      expect(result.valid).toBe(true);
      expect(result.errors).toEqual([]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('resolves committed manifest artifacts against an alternate repository root', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-registry-'));
    const claimsDir = join(tempDir, 'benchmarks', 'claims');
    mkdirSync(claimsDir, { recursive: true });
    writeFileSync(join(tempDir, 'evidence.json'), '{}');
    const manifest = JSON.parse(
      readFileSync('benchmarks/claims/reranker-reliability.json', 'utf-8'),
    ) as Record<string, unknown>;
    manifest.artifacts = [{
      path: 'evidence.json',
      purpose: 'Committed evidence fixture.',
      committed: true,
    }];
    writeFileSync(join(claimsDir, 'rooted.json'), JSON.stringify(manifest));
    const registryPath = join(tempDir, 'CLAIMS.md');
    writeFileSync(registryPath, `
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Rooted paper | \`benchmarks/claims/rooted.json\` (\`2026-06-reranker-reliability\`) | candidate | pending | Alternate root. |
`);

    try {
      const result = validateClaimRegistry(registryPath, tempDir);
      expect(result).toMatchObject({ valid: true, errors: [] });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects registry artifacts that escape through an intermediate symlink', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-registry-'));
    const outsideDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-outside-'));
    writeFileSync(join(outsideDir, 'evidence.md'), '# Outside');
    symlinkSync(outsideDir, join(tempDir, 'linked'));
    const registryPath = join(tempDir, 'CLAIMS.md');
    writeFileSync(registryPath, `
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Escaping symlink | \`linked/evidence.md\` (md only) | done | confirm | Escapes root. |
`);

    try {
      const result = validateClaimRegistry(registryPath, tempDir);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        `${registryPath}: claim "Escaping symlink" artifact resolves outside the repository: linked/evidence.md`,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('requires registry artifacts to be regular files', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-registry-'));
    const directoryArtifact = join(tempDir, 'benchmarks', 'claims', 'directory.json');
    mkdirSync(directoryArtifact, { recursive: true });
    const registryPath = join(tempDir, 'CLAIMS.md');
    writeFileSync(registryPath, `
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Directory paper | \`benchmarks/claims/directory.json\` (\`directory-id\`) | candidate | pending | Directory path. |
`);

    try {
      const result = validateClaimRegistry(registryPath, tempDir);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        `${registryPath}: claim "Directory paper" artifact must be a regular file: benchmarks/claims/directory.json`,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('fails closed on malformed claim table rows', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-registry-'));
    const registryPath = join(tempDir, 'CLAIMS.md');
    writeFileSync(registryPath, `
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Broken | only | four | columns |
`);

    try {
      const result = validateClaimRegistry(registryPath, tempDir);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        `${registryPath}:4: claim table row must contain exactly 5 columns`,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it.each([
    '| Claim | Manifest | Phase | Verdict | One-line |',
    '| Claim | Manifest | Status | Verdict | One-line | Notes |',
  ])('rejects a noncanonical claim table header: %s', (header) => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-registry-'));
    const registryPath = join(tempDir, 'CLAIMS.md');
    writeFileSync(registryPath, header);

    try {
      const result = validateClaimRegistry(registryPath, tempDir);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        `${registryPath}:1: claim table header must be exactly: Claim | Manifest | Status | Verdict | One-line`,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('fails closed on an unclosed code span in a claim table header', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-registry-'));
    const registryPath = join(tempDir, 'CLAIMS.md');
    writeFileSync(registryPath, '| Claim | Manifest | `Status | Verdict | One-line |');

    try {
      const result = validateClaimRegistry(registryPath, tempDir);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        `${registryPath}:1: claim table header has an unclosed code span`,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('fails closed on an unclosed code span in a claim row', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'spacefolding-claim-registry-'));
    const registryPath = join(tempDir, 'CLAIMS.md');
    writeFileSync(registryPath, `
| Claim | Manifest | Status | Verdict | One-line |
|---|---|---|---|---|
| Broken | \`benchmarks/claims/reranker-reliability.json | candidate | pending | Broken span. |
`);

    try {
      const result = validateClaimRegistry(registryPath, tempDir);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(
        `${registryPath}:4: claim table row has an unclosed code span`,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
