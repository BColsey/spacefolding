import type { ChunkType } from '../types/index.js';

const LOG_PATTERN = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
const DIFF_HEADER = /^diff --git|^--- [ab]\//;
const CODE_KEYWORDS = /\b(function|class|import|export|const|let|var|def|async|return|interface|type |enum)\b/;

/** Classify a chunk's type from its text */
export function classifyChunk(text: string): ChunkType {
  if (DIFF_HEADER.test(text)) return 'diff';
  if (LOG_PATTERN.test(text)) return 'log';
  if (CODE_KEYWORDS.test(text)) return 'code';
  return 'fact';
}
