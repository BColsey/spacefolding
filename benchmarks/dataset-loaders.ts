import { readFileSync } from 'node:fs';

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function requireStringField(
  label: string,
  task: Record<string, unknown>,
  field: string,
  index: number,
  datasetPath: string
): string {
  const value = task[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(
      `${label} dataset task ${index + 1} field ${field} must be a non-empty string: ${datasetPath}`
    );
  }
  return value;
}

export function requireStringArrayField(
  label: string,
  task: Record<string, unknown>,
  field: string,
  index: number,
  datasetPath: string
): string[] {
  const value = task[field];
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error(
      `${label} dataset task ${index + 1} field ${field} must be an array of strings: ${datasetPath}`
    );
  }
  return value;
}

export const requireTaskString = requireStringField;
export const requireTaskStringArray = requireStringArrayField;

export interface CorpusSnapshotEntry {
  path: string;
  content: string;
}

/**
 * Load a frozen self-corpus snapshot ({ path, content }[] JSON). Paths are
 * repo-relative strings (e.g. "src/core/scorer.ts") that match dataset.json's
 * relevant_files. Used by the deterministic blocking gate so its reference corpus
 * is stable across repo growth (see benchmarks/freeze-self-corpus.ts).
 */
export function loadCorpusSnapshot(snapshotPath: string, input?: Buffer): CorpusSnapshotEntry[] {
  let raw: string;
  try {
    raw = input ? input.toString('utf-8') : readFileSync(snapshotPath, 'utf-8');
  } catch (error) {
    throw new Error(`Unable to read corpus snapshot JSON at ${snapshotPath}: ${errorMessage(error)}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Malformed corpus snapshot JSON at ${snapshotPath}: ${errorMessage(error)}`);
  }
  const files = isRecord(data) && Array.isArray((data as { files?: unknown }).files)
    ? (data as { files: unknown[] }).files
    : data;
  if (!Array.isArray(files)) {
    throw new Error(`Corpus snapshot must be an array (or { files: [...] }): ${snapshotPath}`);
  }
  return files.map((entry, index) => {
    if (!isRecord(entry) || typeof entry.path !== 'string' || typeof entry.content !== 'string') {
      throw new Error(`Corpus snapshot entry ${index} must be { path: string, content: string }: ${snapshotPath}`);
    }
    return { path: entry.path, content: entry.content };
  });
}
