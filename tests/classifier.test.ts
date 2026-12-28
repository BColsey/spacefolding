import { describe, it, expect } from 'vitest';
import { classifyChunk } from '../src/core/classifier.js';
import { ContextIngester } from '../src/core/ingester.js';
import { estimateTokens } from '../src/providers/token-estimator.js';

describe('source file classification', () => {
  const ingester = new ContextIngester(estimateTokens);

  it.each([
    ['src/lib.rs', 'pub fn double(x: i32) -> i32 { x * 2 }'],
    ['formats.py', 'DATE_FORMAT = "Y-m-d"'],
    ['main.go', 'package main\nfunc main() {}'],
    ['src/empty.ts', 'declare namespace External {}'],
  ])('recognizes code in %s even without a classifier keyword', async (path, content) => {
    expect((await ingester.ingestFileAsync(path, content)).primary.type).toBe('code');
  });

  it('preserves explicit types, diffs, logs and unknown file types', async () => {
    expect((await ingester.ingestFileAsync('a.py', 'x = 1', 'py', 'fact')).primary.type).toBe('fact');
    expect((await ingester.ingestFileAsync('b.go', 'diff --git a/b.go b/b.go')).primary.type).toBe('diff');
    expect((await ingester.ingestFileAsync('c.rs', '2024-01-15 10:30:00 ERROR')).primary.type).toBe('log');
    expect((await ingester.ingestFileAsync('notes.txt', 'x = 1')).primary.type).toBe('fact');
  });
});

describe('classifyChunk', () => {
  it.each([
    ['diff', 'diff --git a/file.ts b/file.ts\n--- a/file.ts'],
    ['log', '2024-01-15 10:30:00 ERROR Failed to connect'],
    ['code', 'function authenticate(user: string) { return true; }'],
    ['fact', 'Must implement authentication for all endpoints'],
  ])('classifies %s from the text alone', (type, text) => {
    expect(classifyChunk(text)).toBe(type);
  });
});
