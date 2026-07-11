import { describe, expect, it } from 'vitest';
import {
  isSafePosixRepoPath,
  parseEvidenceAnchorSidecar,
  sha256Text,
  validateEvidenceAnchorSidecar,
} from '../benchmarks/validity-aware/anchor-schema.js';
import type {
  AnchorCandidateChunk,
  EvidenceAnchorSidecarV1,
  EvidenceAnchorV1,
} from '../benchmarks/validity-aware/types.js';

const REVISION = 'a'.repeat(40);
const SOURCE_HASH = 'b'.repeat(64);
const SPAN_HASH = 'c'.repeat(64);
const TEST_HASH = 'd'.repeat(64);

function candidate(
  id = 'chunk-a',
  path = 'src/current.ts',
  text = 'export function currentValue() { return 2; }',
): AnchorCandidateChunk {
  return { id, corpusId: 'fixture-repo', path, text };
}

function anchorFor(chunk: AnchorCandidateChunk, overrides: Partial<EvidenceAnchorV1> = {}): EvidenceAnchorV1 {
  return {
    schemaVersion: 1,
    anchorId: `anchor-${chunk.id}`,
    chunkId: chunk.id,
    corpusId: 'fixture-repo',
    revision: REVISION,
    branch: 'main',
    path: chunk.path!,
    chunkTextSha256: sha256Text(chunk.text),
    sourceFileSha256: SOURCE_HASH,
    span: {
      symbol: 'currentValue',
      startLine: 1,
      endLine: 1,
      spanTextSha256: SPAN_HASH,
    },
    observedAtMs: 1_700_000_000_000,
    taskId: 'task-1',
    sessionId: 'session-1',
    test: { commandSha256: TEST_HASH, outcome: 'pass' },
    invalidatesOn: ['source-file-changed', 'symbol-removed'],
    ...overrides,
  };
}

function sidecar(entries: Array<[AnchorCandidateChunk, EvidenceAnchorV1]>): EvidenceAnchorSidecarV1 {
  return {
    schemaVersion: 1,
    anchorsByChunkId: Object.fromEntries(entries.map(([chunk, anchor]) => [chunk.id, anchor])),
  };
}

describe('validity-aware evidence anchor schema', () => {
  it('rejects repository paths containing traversal or control characters', () => {
    expect(isSafePosixRepoPath('../escape.ts')).toBe(false);
    expect(isSafePosixRepoPath('src/\u0001escape.ts')).toBe(false);
    expect(isSafePosixRepoPath('src/safe.ts')).toBe(true);
  });

  it('parses an exact-key versioned sidecar and preserves separate chunk/source/span hashes', () => {
    const chunk = candidate();
    const input = sidecar([[chunk, anchorFor(chunk)]]);
    const before = structuredClone(input);
    const chunkBefore = structuredClone(chunk);

    const anchors = parseEvidenceAnchorSidecar(input, [chunk]);

    expect(anchors.get(chunk.id)).toMatchObject({
      chunkTextSha256: sha256Text(chunk.text),
      sourceFileSha256: SOURCE_HASH,
      span: { spanTextSha256: SPAN_HASH },
    });
    expect(input).toEqual(before);
    expect(chunk).toEqual(chunkBefore);
  });

  it('rejects unknown keys, truncated hashes/OIDs, unsafe paths, timestamps, and spans', () => {
    const chunk = candidate();
    const malformed = sidecar([[chunk, {
      ...anchorFor(chunk),
      revision: 'abcd',
      path: '../escape.ts',
      chunkTextSha256: 'f'.repeat(16),
      observedAtMs: Number.MAX_SAFE_INTEGER,
      span: {
        symbol: 'currentValue',
        startLine: 10,
        endLine: 2,
        spanTextSha256: 'e'.repeat(16),
        extra: true,
      } as EvidenceAnchorV1['span'],
      extra: true,
    } as EvidenceAnchorV1]]);
    (malformed as unknown as Record<string, unknown>).extra = true;

    const result = validateEvidenceAnchorSidecar(malformed, [chunk]);

    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(expect.arrayContaining([
      'anchor sidecar: unknown field extra',
      'anchorsByChunkId.chunk-a: unknown field extra',
      'anchorsByChunkId.chunk-a.revision must be a lowercase full Git object id',
      'anchorsByChunkId.chunk-a.path must be a safe POSIX repository-relative path',
      'anchorsByChunkId.chunk-a.chunkTextSha256 must be a lowercase full SHA-256 digest',
      'anchorsByChunkId.chunk-a.observedAtMs must be a bounded non-negative integer timestamp',
      'anchorsByChunkId.chunk-a.span: unknown field extra',
      'anchorsByChunkId.chunk-a.span.endLine must be greater than or equal to startLine',
      'anchorsByChunkId.chunk-a.span.spanTextSha256 must be a lowercase full SHA-256 digest',
    ]));
  });

  it('rejects duplicate candidates, anchor ids, and invalidation conditions', () => {
    const first = candidate('chunk-a', 'src/a.ts', 'export const a = 1;');
    const second = candidate('chunk-b', 'src/b.ts', 'export const b = 2;');
    const third = candidate('chunk-c', 'src/c.ts', 'export const c = 3;');
    const duplicateAnchorId = 'anchor-duplicate';
    const input = sidecar([
      [first, anchorFor(first, {
        anchorId: duplicateAnchorId,
      })],
      [second, anchorFor(second, { anchorId: duplicateAnchorId })],
      [third, anchorFor(third, {
        invalidatesOn: ['source-file-changed', 'source-file-changed'],
      })],
    ]);

    const result = validateEvidenceAnchorSidecar(input, [first, first, second, third]);

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('candidates[1].id duplicates candidate chunk-a');
    expect(result.errors).toContain('anchorsByChunkId.chunk-c.invalidatesOn must not contain duplicates');
    expect(result.errors).toContain('anchorId anchor-duplicate is duplicated');
  });

  it('rejects orphan anchors and candidate path/text drift', () => {
    const chunk = candidate();
    const drifted = candidate('chunk-a', 'src/other.ts', 'export function currentValue() { return 3; }');
    const orphan = candidate('chunk-orphan', 'src/orphan.ts', 'export const orphan = true;');
    const input = sidecar([
      [chunk, anchorFor(chunk)],
      [orphan, anchorFor(orphan)],
    ]);

    const result = validateEvidenceAnchorSidecar(input, [drifted]);

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('anchorsByChunkId.chunk-a.path does not match candidate path');
    expect(result.errors).toContain('anchorsByChunkId.chunk-a.chunkTextSha256 does not match candidate text');
    expect(result.errors).toContain('anchorsByChunkId.chunk-orphan does not reference a candidate in the locked pool');
  });

  it('requires the nested chunk id to match the sidecar key', () => {
    const chunk = candidate();
    const input = sidecar([[chunk, anchorFor(chunk, { chunkId: 'chunk-other' })]]);

    expect(() => parseEvidenceAnchorSidecar(input, [chunk])).toThrow(
      'anchorsByChunkId.chunk-a.chunkId must exactly match its sidecar key',
    );
  });

  it('binds every explicit invalidation rule to the evidence needed to evaluate it', () => {
    const chunk = candidate();
    const input = sidecar([[chunk, anchorFor(chunk, {
      sourceFileSha256: undefined,
      span: undefined,
      test: undefined,
      errorSha256: undefined,
      invalidatesOn: [
        'source-file-changed',
        'span-changed',
        'symbol-removed',
        'test-command-changed',
        'error-changed',
      ],
    })]]);

    const result = validateEvidenceAnchorSidecar(input, [chunk]);

    expect(result.errors).toEqual(expect.arrayContaining([
      'anchorsByChunkId.chunk-a.sourceFileSha256 is required by source-file-changed',
      'anchorsByChunkId.chunk-a.span.spanTextSha256 is required by span-changed',
      'anchorsByChunkId.chunk-a.span is required by symbol-removed',
      'anchorsByChunkId.chunk-a.test is required by test-command-changed',
      'anchorsByChunkId.chunk-a.errorSha256 is required by error-changed',
    ]));
  });

  it('rejects cross-corpus anchors even when revision, path, and text coincide', () => {
    const chunk = candidate();
    const input = sidecar([[chunk, anchorFor(chunk, { corpusId: 'different-corpus' })]]);

    expect(validateEvidenceAnchorSidecar(input, [chunk]).errors).toContain(
      'anchorsByChunkId.chunk-a.corpusId does not match candidate corpusId',
    );
  });
});
