import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  claimManifestDiagnostics,
  loadClaimManifest,
  type ClaimStatus,
  type ClaimVerdict,
} from './claim-protocol.js';

export interface ClaimRegistryEntry {
  claim: string;
  manifestCell: string;
  statusCell: string;
  verdictCell: string;
  codePaths: string[];
  jsonManifests: string[];
  mdArtifacts: string[];
  legacyMdOnly: boolean;
}

export interface ClaimRegistryValidationResult {
  valid: boolean;
  errors: string[];
  entries: ClaimRegistryEntry[];
  referencedJsonManifests: string[];
  checkedJsonManifests: string[];
  legacyMdOnlyClaims: string[];
  diagnostics: string[];
}

interface ClaimRegistryParseResult {
  entries: ClaimRegistryEntry[];
  errors: string[];
}

interface MarkdownTableRow {
  cells: string[];
  unclosedCodeSpan: boolean;
}

const CLAIM_STATUSES: readonly ClaimStatus[] = ['candidate', 'pre_registered', 'running', 'done'];
const CLAIM_VERDICTS: readonly ClaimVerdict[] = [
  'confirm',
  'debunk',
  'nuance',
  'inconclusive',
  'pending',
];
const CLAIM_TABLE_HEADERS = ['claim', 'manifest', 'status', 'verdict', 'one-line'];

function splitMarkdownTableRow(line: string): MarkdownTableRow {
  let source = line.trim();
  if (source.startsWith('|')) source = source.slice(1);
  if (source.endsWith('|') && !source.endsWith('\\|')) source = source.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  let codeDelimiterLength = 0;

  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === '\\' && source[index + 1] === '|') {
      current += '|';
      index++;
      continue;
    }
    if (char === '`') {
      let runLength = 1;
      while (source[index + runLength] === '`') runLength++;
      current += '`'.repeat(runLength);
      if (codeDelimiterLength === 0) {
        codeDelimiterLength = runLength;
      } else if (codeDelimiterLength === runLength) {
        codeDelimiterLength = 0;
      }
      index += runLength - 1;
      continue;
    }
    if (char === '|' && codeDelimiterLength === 0) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return { cells, unclosedCodeSpan: codeDelimiterLength !== 0 };
}

function isSeparatorRow(cells: string[]): boolean {
  return cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function extractCodeSpans(markdown: string): string[] {
  const spans: string[] = [];
  let index = 0;

  while (index < markdown.length) {
    if (markdown[index] !== '`') {
      index++;
      continue;
    }

    let delimiterLength = 1;
    while (markdown[index + delimiterLength] === '`') delimiterLength++;
    const contentStart = index + delimiterLength;
    let cursor = contentStart;
    let closingIndex = -1;

    while (cursor < markdown.length) {
      if (markdown[cursor] !== '`') {
        cursor++;
        continue;
      }
      let runLength = 1;
      while (markdown[cursor + runLength] === '`') runLength++;
      if (runLength === delimiterLength) {
        closingIndex = cursor;
        break;
      }
      cursor += runLength;
    }

    if (closingIndex === -1) {
      index = contentStart;
      continue;
    }
    spans.push(markdown.slice(contentStart, closingIndex).trim());
    index = closingIndex + delimiterLength;
  }

  return spans;
}

function extractCodePaths(markdown: string): string[] {
  return extractCodeSpans(markdown).filter((value) => /\.(?:json|md)$/.test(value));
}

function parseClaimRegistryInternal(markdown: string, source = 'claim registry'): ClaimRegistryParseResult {
  const entries: ClaimRegistryEntry[] = [];
  const errors: string[] = [];
  let inClaimTable = false;

  for (const [lineIndex, line] of markdown.split(/\r?\n/).entries()) {
    if (!line.trim().startsWith('|')) {
      inClaimTable = false;
      continue;
    }

    const row = splitMarkdownTableRow(line);
    const cells = row.cells;
    const isPotentialClaimHeader =
      cells[0]?.toLowerCase() === 'claim' &&
      cells[1]?.toLowerCase() === 'manifest';

    if (isPotentialClaimHeader) {
      inClaimTable = true;
      if (row.unclosedCodeSpan) {
        errors.push(`${source}:${lineIndex + 1}: claim table header has an unclosed code span`);
      }
      const normalizedHeaders = cells.map((cell) => cell.toLowerCase());
      if (
        normalizedHeaders.length !== CLAIM_TABLE_HEADERS.length ||
        !normalizedHeaders.every((cell, index) => cell === CLAIM_TABLE_HEADERS[index])
      ) {
        errors.push(
          `${source}:${lineIndex + 1}: claim table header must be exactly: Claim | Manifest | Status | Verdict | One-line`,
        );
      }
      continue;
    }
    if (!inClaimTable || isSeparatorRow(cells)) continue;
    if (row.unclosedCodeSpan) {
      errors.push(`${source}:${lineIndex + 1}: claim table row has an unclosed code span`);
      continue;
    }
    if (cells.length !== 5) {
      errors.push(`${source}:${lineIndex + 1}: claim table row must contain exactly 5 columns`);
      continue;
    }
    if (cells[0].length === 0) {
      errors.push(`${source}:${lineIndex + 1}: claim name must be non-empty`);
      continue;
    }

    const codePaths = extractCodePaths(cells[1]);
    entries.push({
      claim: cells[0],
      manifestCell: cells[1],
      statusCell: cells[2],
      verdictCell: cells[3],
      codePaths,
      jsonManifests: codePaths.filter((path) => path.endsWith('.json')),
      mdArtifacts: codePaths.filter((path) => path.endsWith('.md')),
      legacyMdOnly: /\b(md only|no json manifest)\b/i.test(cells[1]),
    });
  }

  return { entries, errors };
}

export function parseClaimRegistry(markdown: string): ClaimRegistryEntry[] {
  return parseClaimRegistryInternal(markdown).entries;
}

function checkedInClaimManifestPaths(rootDir: string): string[] {
  const dir = join(rootDir, 'benchmarks', 'claims');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => relative(rootDir, join(dir, entry.name)).replace(/\\/g, '/'))
    .sort();
}

function leadingCanonicalToken<T extends string>(cell: string, allowed: readonly T[]): T | undefined {
  const normalized = cell.replace(/[\*~`]/g, '').trim().toLowerCase();
  const token = normalized.match(/^([a-z_]+)/)?.[1];
  return allowed.find((value) => value === token);
}

function validateArtifactPath(
  errors: string[],
  registryPath: string,
  claim: string,
  artifactPath: string,
  rootDir: string,
): boolean {
  if (
    isAbsolute(artifactPath) ||
    artifactPath.includes('\\') ||
    artifactPath.split('/').includes('..')
  ) {
    errors.push(
      `${registryPath}: claim "${claim}" references unsafe artifact path ${artifactPath}`,
    );
    return false;
  }

  const root = resolve(rootDir);
  const fullPath = resolve(root, artifactPath);
  if (fullPath !== root && !fullPath.startsWith(`${root}${sep}`)) {
    errors.push(
      `${registryPath}: claim "${claim}" references artifact outside the repository: ${artifactPath}`,
    );
    return false;
  }
  if (!existsSync(fullPath)) {
    errors.push(`${registryPath}: claim "${claim}" references missing artifact ${artifactPath}`);
    return false;
  }
  if (!lstatSync(fullPath).isFile()) {
    errors.push(
      `${registryPath}: claim "${claim}" artifact must be a regular file: ${artifactPath}`,
    );
    return false;
  }
  const canonicalRoot = realpathSync(root);
  const canonicalPath = realpathSync(fullPath);
  if (canonicalPath !== canonicalRoot && !canonicalPath.startsWith(`${canonicalRoot}${sep}`)) {
    errors.push(
      `${registryPath}: claim "${claim}" artifact resolves outside the repository: ${artifactPath}`,
    );
    return false;
  }
  return true;
}

export function validateClaimRegistry(
  registryPath = 'CLAIMS.md',
  rootDir = process.cwd(),
): ClaimRegistryValidationResult {
  const fullRegistryPath = isAbsolute(registryPath) ? registryPath : join(rootDir, registryPath);
  const errors: string[] = [];
  let markdown = '';

  try {
    markdown = readFileSync(fullRegistryPath, 'utf-8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      valid: false,
      errors: [`Unable to read claim registry at ${registryPath}: ${detail}`],
      entries: [],
      referencedJsonManifests: [],
      checkedJsonManifests: [],
      legacyMdOnlyClaims: [],
      diagnostics: [],
    };
  }

  const parsed = parseClaimRegistryInternal(markdown, registryPath);
  const entries = parsed.entries;
  errors.push(...parsed.errors);
  if (entries.length === 0) {
    errors.push(`${registryPath}: no claim tables found`);
  }

  const referencedJsonManifests: string[] = [];
  const checkedJsonManifests: string[] = [];
  const legacyMdOnlyClaims: string[] = [];
  const diagnostics: string[] = [];
  const claimCounts = new Map<string, number>();
  const manifestReferenceCounts = new Map<string, number>();
  const manifestIds = new Map<string, string>();

  for (const entry of entries) {
    claimCounts.set(entry.claim, (claimCounts.get(entry.claim) ?? 0) + 1);
    for (const manifestPath of entry.jsonManifests) {
      manifestReferenceCounts.set(
        manifestPath,
        (manifestReferenceCounts.get(manifestPath) ?? 0) + 1,
      );
    }
  }

  for (const [claim, count] of claimCounts) {
    if (count > 1) errors.push(`${registryPath}: duplicate claim row "${claim}"`);
  }

  for (const entry of entries) {
    if (entry.codePaths.length === 0) {
      errors.push(`${registryPath}: claim "${entry.claim}" must reference at least one artifact path`);
    }
    if (entry.codePaths.length !== unique(entry.codePaths).length) {
      errors.push(`${registryPath}: claim "${entry.claim}" references a duplicate artifact path`);
    }

    const registryStatus = leadingCanonicalToken(entry.statusCell, CLAIM_STATUSES);
    if (!registryStatus) {
      errors.push(
        `${registryPath}: claim "${entry.claim}" status cell must begin with one of: ${CLAIM_STATUSES.join(', ')}`,
      );
    }
    const registryVerdict = leadingCanonicalToken(entry.verdictCell, CLAIM_VERDICTS);
    if (!registryVerdict) {
      errors.push(
        `${registryPath}: claim "${entry.claim}" verdict cell must begin with one of: ${CLAIM_VERDICTS.join(', ')}`,
      );
    }

    const safeArtifactPaths = new Set<string>();
    for (const path of entry.codePaths) {
      if (validateArtifactPath(errors, registryPath, entry.claim, path, rootDir)) {
        safeArtifactPaths.add(path);
      }
    }

    if (entry.jsonManifests.length === 0) {
      if (entry.mdArtifacts.length !== 1 || !entry.legacyMdOnly) {
        errors.push(
          `${registryPath}: claim "${entry.claim}" has no JSON manifest; reference exactly one Markdown artifact and mark it explicitly as md only / no JSON manifest`,
        );
      } else {
        legacyMdOnlyClaims.push(entry.claim);
      }
      continue;
    }

    if (entry.legacyMdOnly) {
      errors.push(
        `${registryPath}: claim "${entry.claim}" references a JSON manifest but is labelled md only / no JSON manifest`,
      );
    }

    if (entry.jsonManifests.length !== 1) {
      errors.push(
        `${registryPath}: claim "${entry.claim}" must reference exactly one JSON manifest`,
      );
    }

    for (const manifestPath of entry.jsonManifests) {
      referencedJsonManifests.push(manifestPath);
      if (!/^benchmarks\/claims\/[^/]+\.json$/.test(manifestPath)) {
        errors.push(
          `${registryPath}: claim "${entry.claim}" JSON manifest must be under benchmarks/claims/: ${manifestPath}`,
        );
        continue;
      }
      if (!safeArtifactPaths.has(manifestPath)) continue;
      try {
        const manifest = loadClaimManifest(join(rootDir, manifestPath), rootDir);
        diagnostics.push(...claimManifestDiagnostics(
          manifest,
          `${registryPath}: claim "${entry.claim}"`,
        ));
        checkedJsonManifests.push(manifestPath);
        const idOccurrences = extractCodeSpans(entry.manifestCell)
          .filter((value) => value === manifest.id).length;
        if (idOccurrences !== 1) {
          errors.push(
            `${registryPath}: claim "${entry.claim}" manifest cell must include id "${manifest.id}" exactly once`,
          );
        }
        const priorManifest = manifestIds.get(manifest.id);
        if (priorManifest && priorManifest !== manifestPath) {
          errors.push(
            `${registryPath}: manifest id "${manifest.id}" is duplicated by ${priorManifest} and ${manifestPath}`,
          );
        } else {
          manifestIds.set(manifest.id, manifestPath);
        }
        if (registryStatus && registryStatus !== manifest.status) {
          errors.push(
            `${registryPath}: claim "${entry.claim}" status cell "${entry.statusCell}" does not match manifest status "${manifest.status}"`,
          );
        }
        if (registryVerdict && registryVerdict !== manifest.verdict.outcome) {
          errors.push(
            `${registryPath}: claim "${entry.claim}" verdict cell "${entry.verdictCell}" does not match manifest verdict "${manifest.verdict.outcome}"`,
          );
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        errors.push(`${registryPath}: claim "${entry.claim}" invalid manifest ${manifestPath}: ${detail}`);
      }
    }
  }

  const referenced = new Set(referencedJsonManifests);
  for (const [manifestPath, count] of manifestReferenceCounts) {
    if (count > 1) {
      errors.push(`${registryPath}: JSON manifest ${manifestPath} is referenced by multiple claim rows`);
    }
  }
  for (const manifestPath of checkedInClaimManifestPaths(rootDir)) {
    if (!referenced.has(manifestPath)) {
      errors.push(`${registryPath}: checked-in claim manifest ${manifestPath} is not referenced`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    entries,
    referencedJsonManifests: unique(referencedJsonManifests).sort(),
    checkedJsonManifests: unique(checkedJsonManifests).sort(),
    legacyMdOnlyClaims: unique(legacyMdOnlyClaims).sort(),
    diagnostics: unique(diagnostics).sort(),
  };
}

interface CliOptions {
  registryPath: string;
  json: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { registryPath: 'CLAIMS.md', json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--registry') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error('--registry requires a path');
      options.registryPath = value;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    } else if (!arg.startsWith('--')) {
      options.registryPath = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function printUsage(): void {
  console.log(`Usage:
  npx tsx benchmarks/claim-registry.ts
  npx tsx benchmarks/claim-registry.ts CLAIMS.md
  npx tsx benchmarks/claim-registry.ts --registry CLAIMS.md --json`);
}

function runCli(): void {
  try {
    const options = parseArgs(process.argv.slice(2));
    const result = validateClaimRegistry(options.registryPath);
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.valid) {
      const legacyClaimLabel = result.legacyMdOnlyClaims.length === 1 ? 'claim' : 'claims';
      console.log(
        `Claim registry integrity OK (evidence not certified): ${result.entries.length} claims, ` +
        `${result.checkedJsonManifests.length} JSON manifests, ` +
        `${result.legacyMdOnlyClaims.length} legacy md-only ${legacyClaimLabel}`,
      );
      for (const diagnostic of result.diagnostics) {
        console.log(`Diagnostic: ${diagnostic}`);
      }
    } else {
      for (const error of result.errors) console.error(error);
    }
    if (!result.valid) process.exit(1);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(message);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
