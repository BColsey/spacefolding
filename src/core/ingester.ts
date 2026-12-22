import { randomUUID } from 'node:crypto';
import { extname, posix } from 'node:path';
import { isSupportedCodeLanguage } from '../providers/structural-indexer.js';
import type { ChunkType, ContextChunk } from '../types/index.js';
import { classifyChunk } from './classifier.js';
import { maybeSplitAsync, DEFAULT_CHUNKING_CONFIG } from './chunker.js';
import type { SplitResult } from './chunker.js';

const EXT_TO_LANG: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.py': 'python',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
  '.json': 'json',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.md': 'markdown',
  '.sql': 'sql',
  '.sh': 'shell',
  '.css': 'css',
  '.html': 'html',
};

const LANGUAGE_ALIASES: Record<string, string> = {
  cjs: 'javascript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  md: 'markdown',
  mjs: 'javascript',
  mts: 'typescript',
  py: 'python',
  rs: 'rust',
  sh: 'shell',
  ts: 'typescript',
  tsx: 'typescript',
  yml: 'yaml',
};

export function inferLanguageFromPath(filePath: string): string | undefined {
  return EXT_TO_LANG[extname(normalizeContextPath(filePath)).toLowerCase()];
}

export function normalizeLanguage(language?: string): string | undefined {
  const normalized = language?.trim().toLowerCase();
  if (!normalized) return undefined;
  return LANGUAGE_ALIASES[normalized] ?? normalized;
}

export function normalizeContextPath(filePath: string): string {
  const slashed = filePath.split(/[\\/]+/).join('/');
  const normalized = posix.normalize(slashed);
  return normalized === '.' ? '' : normalized;
}

export interface IngestResult {
  /** The primary chunk (parent if split, otherwise the chunk itself) */
  primary: ContextChunk;
  /** Full split result if chunking occurred, null otherwise */
  split: SplitResult | null;
}

export class ContextIngester {
  constructor(
    private tokenEstimator: (text: string) => number,
    private chunkingConfig = DEFAULT_CHUNKING_CONFIG
  ) {}

  /**
   * Async version that uses tree-sitter when CHUNK_TREE_SITTER=1.
   * Falls back to sync regex-based splitting if tree-sitter is unavailable.
   */
  async ingestTextAsync(source: string, text: string, type?: ChunkType): Promise<IngestResult> {
    const resolvedType = type ?? classifyChunk(text, source);
    const tokensEstimate = this.tokenEstimator(text);
    const split = await maybeSplitAsync(text, tokensEstimate, this.chunkingConfig, this.tokenEstimator, {
      source,
      type: resolvedType,
    });
    if (split) return { primary: split.parent, split };
    return {
      primary: {
        id: randomUUID(),
        source,
        type: resolvedType,
        text,
        timestamp: Date.now(),
        tokensEstimate,
        childrenIds: [],
        metadata: {},
      },
      split: null,
    };
  }

  /**
   * Async version that uses tree-sitter when CHUNK_TREE_SITTER=1.
   * Falls back to sync regex-based splitting if tree-sitter is unavailable.
   */
  async ingestFileAsync(
    filePath: string,
    content: string,
    language?: string,
    overrideType?: ChunkType
  ): Promise<IngestResult> {
    const normalizedPath = normalizeContextPath(filePath);
    const lang = normalizeLanguage(language) ?? inferLanguageFromPath(normalizedPath);
    // A complete Rust function or a Python constants module may have none
    // of the generic keywords. Preserve explicit types and detected logs/diffs.
    const detected = overrideType ?? classifyChunk(content, 'file');
    const type = !overrideType && detected === 'fact' && isSupportedCodeLanguage(lang) ? 'code' : detected;
    const tokensEstimate = this.tokenEstimator(content);
    const split = await maybeSplitAsync(content, tokensEstimate, this.chunkingConfig, this.tokenEstimator, {
      source: 'file',
      type,
      path: normalizedPath,
      language: lang,
    });
    if (split) return { primary: split.parent, split };
    return {
      primary: {
        id: randomUUID(),
        source: 'file',
        type,
        text: content,
        timestamp: Date.now(),
        path: normalizedPath,
        language: lang,
        tokensEstimate,
        childrenIds: [],
        metadata: {},
      },
      split: null,
    };
  }

}
