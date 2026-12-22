import { createHash, randomUUID } from 'node:crypto';
import { characterBudget } from '../providers/token-estimator.js';
import type { ChunkType, ContextChunk } from '../types/index.js';
import { classifyChunk } from './classifier.js';
import { applyOverlap, codePrefix, findImportEnd, formatCodeChunk, splitCodeWithTreeSitter } from './tree-sitter-chunker.js';
import { splitCodeWithWebTreeSitter } from './web-tree-sitter-chunker.js';

export interface ChunkingConfig {
  maxTokens: number;
  overlapTokens: number;
  strategy: 'auto' | 'recursive' | 'code' | 'markdown';
}

export const DEFAULT_CHUNKING_CONFIG: ChunkingConfig = {
  maxTokens: Number(process.env.CHUNK_MAX_TOKENS ?? 2000),
  overlapTokens: Number(process.env.CHUNK_OVERLAP_TOKENS ?? 200),
  strategy: (process.env.CHUNK_STRATEGY as ChunkingConfig['strategy']) ?? 'auto',
};

export interface SplitResult {
  parent: ContextChunk;
  children: ContextChunk[];
}

function validateSizes({ maxTokens, overlapTokens }: ChunkingConfig): void {
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1) {
    throw new RangeError('CHUNK_MAX_TOKENS must be a positive integer');
  }
  if (!Number.isSafeInteger(overlapTokens) || overlapTokens < 0) {
    throw new RangeError('CHUNK_OVERLAP_TOKENS must be a non-negative integer');
  }
}

/**
 * Split oversized text into sub-chunks with parent-child linking.
 * Returns null if the text doesn't need splitting.
 * Synchronous — uses regex-based splitting only.
 */
export function maybeSplit(
  text: string,
  tokensEstimate: number,
  config: ChunkingConfig,
  tokenEstimator: (text: string) => number,
  overrides: {
    source: string;
    type?: ChunkType;
    path?: string;
    language?: string;
  }
): SplitResult | null {
  validateSizes(config);
  if (tokensEstimate <= config.maxTokens) return null;
  return doSplit(text, config, tokenEstimator, overrides);
}

/**
 * Async version that tries tree-sitter structural splitting when
 * CHUNK_TREE_SITTER is set: `1` uses the Python structural-indexer sidecar,
 * `js` uses the pure-JS web-tree-sitter (WASM) source with no subprocess. Either
 * falls back to the regex code splitter if unavailable. Returns null if the text
 * doesn't need splitting.
 */
export async function maybeSplitAsync(
  text: string,
  tokensEstimate: number,
  config: ChunkingConfig,
  tokenEstimator: (text: string) => number,
  overrides: {
    source: string;
    type?: ChunkType;
    path?: string;
    language?: string;
  }
): Promise<SplitResult | null> {
  validateSizes(config);
  if (tokensEstimate <= config.maxTokens) return null;

  const strategy = config.strategy === 'auto'
    ? detectStrategy(overrides.path, overrides.language, text)
    : config.strategy;

  // Try AST-boundary splitting for code when enabled. CHUNK_TREE_SITTER=1 uses
  // the Python sidecar; CHUNK_TREE_SITTER=js uses pure-JS web-tree-sitter (WASM,
  // no subprocess). Both fall through to the regex splitter on any failure.
  const astMode = process.env.CHUNK_TREE_SITTER;
  if (strategy === 'code' && (astMode === '1' || astMode === 'js')) {
    const astPieces = astMode === 'js'
      ? await splitCodeWithWebTreeSitter(
          text, config.maxTokens, config.overlapTokens, tokenEstimator, overrides.language
        )
      : await splitCodeWithTreeSitter(
          text, config.maxTokens, config.overlapTokens, tokenEstimator, overrides.language
        );
    if (astPieces && astPieces.length > 1) {
      return buildSplitResult(text, astPieces, config, tokenEstimator, overrides, 'tree-sitter');
    }
    // Fall through to regex if the AST source returns null or only 1 piece
  }

  return doSplit(text, config, tokenEstimator, overrides);
}

/**
 * Internal sync split implementation shared by maybeSplit and maybeSplitAsync fallback.
 */
function doSplit(
  text: string,
  config: ChunkingConfig,
  tokenEstimator: (text: string) => number,
  overrides: {
    source: string;
    type?: ChunkType;
    path?: string;
    language?: string;
  }
): SplitResult | null {
  const strategy = config.strategy === 'auto'
    ? detectStrategy(overrides.path, overrides.language, text)
    : config.strategy;

  const pieces = split(text, strategy, config.maxTokens, config.overlapTokens, tokenEstimator, overrides.language);
  if (pieces.length <= 1) return null;

  return buildSplitResult(text, pieces, config, tokenEstimator, overrides, strategy);
}

function buildSplitResult(
  text: string,
  pieces: string[],
  _config: ChunkingConfig,
  tokenEstimator: (text: string) => number,
  overrides: {
    source: string;
    type?: ChunkType;
    path?: string;
    language?: string;
  },
  strategy: string
): SplitResult {
  const parentId = randomUUID();
  const preview = text.slice(0, 200).replace(/[\uD800-\uDBFF]$/, '');
  const parentText = `[split from ${pieces.length} sub-chunks] ${preview}...`;
  const parent: ContextChunk = {
    id: parentId,
    source: overrides.source,
    type: overrides.type ?? classifyChunk(text, overrides.source),
    text: parentText,
    timestamp: Date.now(),
    path: overrides.path,
    language: overrides.language,
    tokensEstimate: tokenEstimator(parentText),
    childrenIds: [],
    metadata: { split: true, childCount: pieces.length, strategy, contentHash: hashContent(text) },
  };

  const children: ContextChunk[] = pieces.map((piece, index) => ({
    id: randomUUID(),
    source: overrides.source,
    type: overrides.type ?? classifyChunk(piece, overrides.source),
    text: piece,
    timestamp: Date.now(),
    path: overrides.path,
    language: overrides.language,
    tokensEstimate: tokenEstimator(piece),
    parentId,
    childrenIds: [],
    metadata: { splitIndex: index, splitTotal: pieces.length, contentHash: hashContent(piece) },
  }));

  parent.childrenIds = children.map((c) => c.id);

  return { parent, children };
}

function detectStrategy(path?: string, language?: string, _text?: string): ChunkingConfig['strategy'] {
  const normalizedLanguage = language?.toLowerCase();
  if (normalizedLanguage === 'markdown' || path?.endsWith('.md')) return 'markdown';
  if (normalizedLanguage && ['typescript', 'javascript', 'python', 'rust', 'go', 'java'].includes(normalizedLanguage)) return 'code';
  if (path) {
    const ext = path.split('.').pop()?.toLowerCase() ?? '';
    if (['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'java'].includes(ext)) return 'code';
    if (ext === 'md') return 'markdown';
  }
  return 'recursive';
}

function split(
  text: string,
  strategy: ChunkingConfig['strategy'],
  maxTokens: number,
  overlapTokens: number,
  tokenEstimator: (text: string) => number,
  language?: string
): string[] {
  switch (strategy) {
    case 'code':
      return splitCode(text, maxTokens, overlapTokens, tokenEstimator, language);
    case 'markdown':
      return splitMarkdown(text, maxTokens, overlapTokens, tokenEstimator);
    case 'recursive':
    default:
      return splitRecursive(text, maxTokens, overlapTokens, tokenEstimator);
  }
}

// ── Recursive Text Splitter ────────────────────────────────────

function splitRecursive(
  text: string,
  maxTokens: number,
  overlapTokens: number,
  tokenEstimator: (text: string) => number
): string[] {
  const separators = ['\n\n', '\n', '. ', '? ', '! ', '; ', ', ', ' '];
  // Add overlap once, after splitting. Applying it at each recursive depth
  // duplicates the same suffix and can dwarf the actual content.
  return applyOverlap(splitWithSeparators(text, separators, maxTokens, tokenEstimator), overlapTokens);
}

function splitWithSeparators(
  text: string,
  separators: string[],
  maxTokens: number,
  tokenEstimator: (text: string) => number
): string[] {
  if (tokenEstimator(text) <= maxTokens) return [text];
  if (separators.length === 0) return splitByChars(text, maxTokens);

  const sep = separators[0];
  const remaining = separators.slice(1);
  const parts = text.split(sep);
  // A split may replace whitespace, but must never delete punctuation.
  const punctuation = sep.trimEnd();
  const gap = sep.slice(punctuation.length);
  const chunks: string[] = [];
  let current = '';

  for (let i = 0; i < parts.length; i++) {
    const part = i + 1 < parts.length ? parts[i] + punctuation : parts[i];
    const candidate = current ? current + gap + part : part;

    if (tokenEstimator(candidate) <= maxTokens) {
      current = candidate;
    } else {
      if (current) chunks.push(current);
      // If a single part is too large, split it further
      if (tokenEstimator(part) > maxTokens) {
        for (const piece of splitWithSeparators(part, remaining, maxTokens, tokenEstimator)) chunks.push(piece);
        current = '';
      } else {
        current = part;
      }
    }
  }

  if (current) chunks.push(current);

  return chunks;
}

function splitByChars(text: string, maxTokens: number): string[] {
  const maxChars = characterBudget(maxTokens);
  const chunks: string[] = [];

  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length);
    // Do not separate a surrogate pair at a hard split.
    if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end--;
    chunks.push(text.slice(start, end));
    start = end;
  }

  return chunks;
}

// ── Code Splitter ──────────────────────────────────────────────

function splitCode(
  text: string,
  maxTokens: number,
  overlapTokens: number,
  tokenEstimator: (text: string) => number,
  _language?: string
): string[] {
  const lines = text.split('\n');
  if (lines.length === 0) return [text];

  const importEnd = findImportEnd(lines);
  const importBlock = lines.slice(0, importEnd).join('\n').trimEnd();
  const body = lines.slice(importEnd);
  const bodyText = body.join('\n').trim();

  if (tokenEstimator(formatCodeChunk(importBlock, bodyText)) <= maxTokens) return [text];
  if (tokenEstimator(codePrefix(importBlock)) > maxTokens / 2) {
    // Leave at least half of each chunk for the body. Repeating a near-full
    // prefix can otherwise multiply storage by the entire chunk size.
    return splitRecursive(text, maxTokens, overlapTokens, tokenEstimator);
  }

  // Split at function/class boundaries
  const segments = findCodeSegments(body);
  if (!segments.some((segment) => segment.isBoundary)) {
    // No structural boundaries found — fall back to recursive
    return splitRecursive(text, maxTokens, overlapTokens, tokenEstimator);
  }

  const chunks = packCodeSegments(
    segments.map((segment) => segment.text),
    importBlock,
    maxTokens,
    tokenEstimator
  );

  return applyOverlap(chunks, overlapTokens);
}

interface CodeSegment {
  text: string;
  isBoundary: boolean;
}

function findCodeSegments(lines: string[]): CodeSegment[] {
  const boundaries = findCodeBoundaryIndexes(lines);
  if (boundaries.length === 0) {
    const text = lines.join('\n').trim();
    return text ? [{ text, isBoundary: false }] : [];
  }

  const segments: CodeSegment[] = [];
  let cursor = 0;

  for (let i = 0; i < boundaries.length; i++) {
    const start = boundaries[i];
    if (start > cursor) {
      const preamble = lines.slice(cursor, start).join('\n').trim();
      if (preamble) segments.push({ text: preamble, isBoundary: false });
    }

    const end = boundaries[i + 1] ?? lines.length;
    const declaration = lines.slice(start, end).join('\n').trim();
    if (declaration) segments.push({ text: declaration, isBoundary: true });
    cursor = end;
  }

  if (cursor < lines.length) {
    const trailing = lines.slice(cursor).join('\n').trim();
    if (trailing) segments.push({ text: trailing, isBoundary: false });
  }

  return segments;
}

function findCodeBoundaryIndexes(lines: string[]): number[] {
  const boundaries: number[] = [];
  const seen = new Set<number>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || /^\s/.test(line)) continue;
    if (!isCodeBoundary(trimmed)) continue;

    let start = i;
    while (start > 0 && lines[start - 1].trim().startsWith('@')) start--;
    if (!seen.has(start)) {
      boundaries.push(start);
      seen.add(start);
    }
  }

  return boundaries;
}

function isCodeBoundary(trimmed: string): boolean {
  return /^(export\s+)?(default\s+)?(async\s+)?function\s+\w+/.test(trimmed)
    || /^(export\s+)?(default\s+)?(abstract\s+)?class\s+\w+/.test(trimmed)
    || /^(export\s+)?(default\s+)?interface\s+\w+/.test(trimmed)
    || /^(export\s+)?type\s+\w+\s*(<|=)/.test(trimmed)
    || /^(export\s+)?enum\s+\w+/.test(trimmed)
    || /^(export\s+)?(namespace|module)\s+\w+/.test(trimmed)
    || /^(export\s+)?(const|let|var)\s+\w+\s*[:=]\s*(async\s*)?(\(|function|\w+\s*=>)/.test(trimmed)
    || /^(def|class|async def)\s+\w+/.test(trimmed)
    || /^(pub\s+)?(fn|struct|impl|trait|enum)\s+\w+/.test(trimmed)
    || /^(func|type|interface)\s+\w+/.test(trimmed)
    || /^(public\s+)?(abstract\s+|final\s+)?(class|interface|enum)\s+\w+/.test(trimmed);
}

function packCodeSegments(
  segments: string[],
  importBlock: string,
  maxTokens: number,
  tokenEstimator: (text: string) => number
): string[] {
  const chunks: string[] = [];
  let current: string[] = [];

  const flushCurrent = () => {
    if (current.length === 0) return;
    chunks.push(formatCodeChunk(importBlock, current.join('\n\n')));
    current = [];
  };

  for (const segment of segments) {
    if (!segment.trim()) continue;

    const candidate = [...current, segment].join('\n\n');
    if (tokenEstimator(formatCodeChunk(importBlock, candidate)) <= maxTokens) {
      current.push(segment);
      continue;
    }

    flushCurrent();
    if (tokenEstimator(formatCodeChunk(importBlock, segment)) <= maxTokens) {
      current.push(segment);
      continue;
    }

    for (const part of splitOversizedCodeSegment(segment, importBlock, maxTokens, tokenEstimator)) chunks.push(part);
  }

  flushCurrent();
  return chunks.length > 0 ? chunks : [];
}

function splitOversizedCodeSegment(
  segment: string,
  importBlock: string,
  maxTokens: number,
  tokenEstimator: (text: string) => number
): string[] {
  const prefix = codePrefix(importBlock);
  if (!prefix || tokenEstimator(prefix) >= maxTokens) {
    return splitRecursive(segment, maxTokens, 0, tokenEstimator);
  }

  const bodyMaxTokens = Math.max(1, maxTokens - tokenEstimator(prefix));
  const pieces = splitRecursive(segment, bodyMaxTokens, 0, tokenEstimator);
  return pieces.map((piece) => formatCodeChunk(importBlock, piece));
}

function hashContent(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

// ── Markdown Splitter ──────────────────────────────────────────

function splitMarkdown(
  text: string,
  maxTokens: number,
  overlapTokens: number,
  tokenEstimator: (text: string) => number
): string[] {
  // Split on ## or ### headers, keep the header with the section
  const sections = text.split(/(?=^#{1,3}\s)/m);
  if (sections.length <= 1) return splitRecursive(text, maxTokens, overlapTokens, tokenEstimator);

  const chunks: string[] = [];
  let current = '';

  for (const section of sections) {
    const candidate = current ? current + '\n\n' + section.trim() : section.trim();
    if (tokenEstimator(candidate) <= maxTokens) {
      current = candidate;
    } else {
      if (current) chunks.push(current);
      // If a single section is too large, split it recursively
      if (tokenEstimator(section) > maxTokens) {
        for (const piece of splitRecursive(section.trim(), maxTokens, 0, tokenEstimator)) chunks.push(piece);
        current = '';
      } else {
        current = section.trim();
      }
    }
  }

  if (current) chunks.push(current);

  return applyOverlap(chunks, overlapTokens);
}
