import { describe, expect, it } from 'vitest';
import {
  parseEvidenceAnchorSidecar,
  sha256Text,
} from '../benchmarks/validity-aware/anchor-schema.js';
import { deriveRecallContext } from '../benchmarks/validity-aware/conditions.js';
import { rerankByValidity } from '../benchmarks/validity-aware/rerank.js';
import type {
  EvidenceAnchorSidecarV1,
  EvidenceAnchorV1,
  RecallEnvironmentV1,
  ValidityRerankCandidate,
} from '../benchmarks/validity-aware/types.js';

const CURRENT_REVISION = 'a'.repeat(40);
const OLD_REVISION = 'b'.repeat(40);
const AS_OF = Date.parse('2026-07-11T00:00:00.000Z');

function candidate(id: string, text: string, score: number, path = 'src/value.ts'): ValidityRerankCandidate {
  return {
    chunk: { id, corpusId: 'validity-fixture', path, text },
    result: {
      chunkId: id,
      score,
      sources: ['structural', 'fts'],
      sourceScores: {
        structural: score * 0.6,
        fts: score * 0.4,
        vector: 0,
        graph: 0,
        dependency: 0,
        final: score,
      },
      reasons: [`base reason for ${id}`],
    },
  };
}

function anchorFor(
  entry: ValidityRerankCandidate,
  overrides: Partial<EvidenceAnchorV1> = {},
): EvidenceAnchorV1 {
  return {
    schemaVersion: 1,
    anchorId: `anchor-${entry.chunk.id}`,
    chunkId: entry.chunk.id,
    corpusId: 'validity-fixture',
    revision: CURRENT_REVISION,
    branch: 'main',
    path: entry.chunk.path!,
    chunkTextSha256: sha256Text(entry.chunk.text),
    observedAtMs: Date.parse('2026-07-05T00:00:00.000Z'),
    invalidatesOn: [],
    ...overrides,
  };
}

function environment(overrides: Partial<RecallEnvironmentV1> = {}): RecallEnvironmentV1 {
  return {
    schemaVersion: 1,
    corpusId: 'validity-fixture',
    revision: CURRENT_REVISION,
    branch: 'main',
    asOfMs: AS_OF,
    currentPath: 'src/value.ts',
    sourceFileSha256ByPath: {},
    symbolsByPath: {},
    ...overrides,
  };
}

function parsedAnchors(
  candidates: readonly ValidityRerankCandidate[],
  anchors: readonly EvidenceAnchorV1[],
) {
  const sidecar: EvidenceAnchorSidecarV1 = {
    schemaVersion: 1,
    anchorsByChunkId: Object.fromEntries(anchors.map((anchor) => [anchor.chunkId, anchor])),
  };
  return parseEvidenceAnchorSidecar(sidecar, candidates.map((entry) => entry.chunk));
}

const ENABLED = { enabled: true, candidateWindow: 20, weight: 0.1 } as const;

describe('validity-aware locked-pool reranking', () => {
  it('promotes current evidence over a higher-ranked explicitly stale version', () => {
    const stale = candidate('stale', 'export const value = 1;', 0.9);
    const current = candidate('current', 'export const value = 2;', 0.8);
    const currentSourceHash = sha256Text('current source file');
    const anchors = parsedAnchors([stale, current], [
      anchorFor(stale, {
        revision: OLD_REVISION,
        sourceFileSha256: sha256Text('old source file'),
        invalidatesOn: ['source-file-changed'],
      }),
      anchorFor(current, { sourceFileSha256: currentSourceHash }),
    ]);
    const context = deriveRecallContext('current file', environment({
      sourceFileSha256ByPath: { 'src/value.ts': currentSourceHash },
    }));

    const output = rerankByValidity({ candidates: [stale, current], anchors, context, config: ENABLED });

    expect(output.ranked.map((entry) => entry.chunk.id)).toEqual(['current', 'stale']);
    expect(output.diagnostics.find((entry) => entry.chunkId === 'stale')).toMatchObject({
      status: 'invalidated',
      baseRank: 1,
      finalRank: 2,
    });
    expect(output.diagnostics.find((entry) => entry.chunkId === 'current')).toMatchObject({
      status: 'compatible',
      baseRank: 2,
      finalRank: 1,
    });
  });

  it('does not hard-invalidate branch/revision drift when source content still matches', () => {
    const entry = candidate('same-content', 'export const value = 2;', 0.9);
    const sourceHash = sha256Text('unchanged source');
    const anchors = parsedAnchors([entry], [anchorFor(entry, {
      revision: OLD_REVISION,
      branch: 'feature/old',
      sourceFileSha256: sourceHash,
    })]);
    const context = deriveRecallContext('current file branch:main', environment({
      sourceFileSha256ByPath: { 'src/value.ts': sourceHash },
    }));

    const output = rerankByValidity({ candidates: [entry], anchors, context, config: ENABLED });

    expect(output.diagnostics[0].status).toBe('compatible');
    expect(output.diagnostics[0].invalidations).toEqual([]);
    expect(output.diagnostics[0].matched).toContain('source-file-hash');
  });

  it('hard-invalidates an explicitly anchored symbol removal', () => {
    const entry = candidate('removed-symbol', 'export function removedSymbol() {}', 0.9);
    const spanHash = sha256Text('removedSymbol span');
    const anchors = parsedAnchors([entry], [anchorFor(entry, {
      span: {
        symbol: 'removedSymbol',
        startLine: 1,
        endLine: 1,
        spanTextSha256: spanHash,
      },
      invalidatesOn: ['symbol-removed'],
    })]);
    const context = deriveRecallContext('current regression', environment({
      symbolsByPath: { 'src/value.ts': {} },
    }));

    const output = rerankByValidity({ candidates: [entry], anchors, context, config: ENABLED });

    expect(output.diagnostics[0].status).toBe('invalidated');
    expect(output.diagnostics[0].invalidations).toContain('anchored symbol is absent');
  });

  it('hard-invalidates an explicitly anchored span change', () => {
    const entry = candidate('changed-span', 'export function currentValue() {}', 0.9);
    const anchors = parsedAnchors([entry], [anchorFor(entry, {
      span: {
        symbol: 'currentValue',
        startLine: 1,
        endLine: 1,
        spanTextSha256: sha256Text('original span'),
      },
      invalidatesOn: ['span-changed'],
    })]);
    const context = deriveRecallContext('current currentValue', environment({
      symbolsByPath: {
        'src/value.ts': { currentValue: sha256Text('changed span') },
      },
    }));

    const output = rerankByValidity({ candidates: [entry], anchors, context, config: ENABLED });

    expect(output.diagnostics[0].status).toBe('invalidated');
    expect(output.diagnostics[0].invalidations).toContain('anchored span text changed');
  });

  it('uses explicit before/after conditions without consulting current source state', () => {
    const old = candidate('old-decision', 'Use API v1.', 0.9, 'docs/decision.md');
    const newer = candidate('new-decision', 'Use API v2.', 0.8, 'docs/decision.md');
    const cutoff = '2026-07-01T00:00:00.000Z';
    const anchors = parsedAnchors([old, newer], [
      anchorFor(old, {
        path: 'docs/decision.md',
        revision: OLD_REVISION,
        observedAtMs: Date.parse('2026-06-01T00:00:00.000Z'),
      }),
      anchorFor(newer, {
        path: 'docs/decision.md',
        observedAtMs: Date.parse('2026-07-05T00:00:00.000Z'),
      }),
    ]);
    const temporalEnvironment = environment({
      currentPath: undefined,
      sourceFileSha256ByPath: {},
      symbolsByPath: {},
    });

    const before = rerankByValidity({
      candidates: [old, newer],
      anchors,
      context: deriveRecallContext(`decision before:${cutoff}`, temporalEnvironment),
      config: ENABLED,
    });
    const after = rerankByValidity({
      candidates: [old, newer],
      anchors,
      context: deriveRecallContext(`decision after:${cutoff}`, temporalEnvironment),
      config: ENABLED,
    });

    expect(before.ranked.map((entry) => entry.chunk.id)).toEqual(['old-decision', 'new-decision']);
    expect(after.ranked.map((entry) => entry.chunk.id)).toEqual(['new-decision', 'old-decision']);
    expect(after.diagnostics.find((entry) => entry.chunkId === 'old-decision')?.status).toBe('incompatible');
    expect(after.diagnostics.find((entry) => entry.chunkId === 'new-decision')?.status).toBe('compatible');
  });

  it('is an identity transform when disabled or every candidate is unknown', () => {
    const first = candidate('first', 'first', 0.9, 'src/first.ts');
    const second = candidate('second', 'second', 0.8, 'src/second.ts');
    const candidates = [first, second];
    const anchors = parsedAnchors(candidates, [anchorFor(first, { path: 'src/first.ts' })]);
    const noSignal = deriveRecallContext('explain the implementation', environment());
    const current = deriveRecallContext('current file', environment());

    const unknownOutput = rerankByValidity({ candidates, anchors, context: noSignal, config: ENABLED });
    const disabledOutput = rerankByValidity({
      candidates,
      anchors,
      context: current,
      config: { enabled: false },
    });

    expect(unknownOutput.ranked).toEqual(candidates);
    expect(disabledOutput.ranked).toEqual(candidates);
    expect(unknownOutput.diagnostics.every((entry) => entry.status === 'unknown')).toBe(true);
    expect(disabledOutput.diagnostics.every((entry) => entry.status === 'unknown')).toBe(true);
    expect(unknownOutput.ranked[0]).toBe(first);
    expect(unknownOutput.ranked[0].result).toBe(first.result);
  });

  it('preserves candidate identity, base fields, and tail order and is deterministic', () => {
    const stale = candidate('stale', 'old', 0.9, 'src/value.ts');
    const current = candidate('current', 'new', 0.8, 'src/value.ts');
    const tailA = candidate('tail-a', 'tail a', 0.7, 'src/tail-a.ts');
    const tailB = candidate('tail-b', 'tail b', 0.6, 'src/tail-b.ts');
    const candidates = [stale, current, tailA, tailB];
    const before = structuredClone(candidates);
    const currentSourceHash = sha256Text('current source');
    const anchors = parsedAnchors(candidates, [
      anchorFor(stale, {
        sourceFileSha256: sha256Text('stale source'),
        invalidatesOn: ['source-file-changed'],
      }),
      anchorFor(current, { sourceFileSha256: currentSourceHash }),
    ]);
    const context = deriveRecallContext('current file', environment({
      sourceFileSha256ByPath: { 'src/value.ts': currentSourceHash },
    }));
    const config = { enabled: true, candidateWindow: 2, weight: 0.1 } as const;

    const firstRun = rerankByValidity({ candidates, anchors, context, config });
    const secondRun = rerankByValidity({ candidates, anchors, context, config });

    expect(firstRun).toEqual(secondRun);
    expect(firstRun.ranked.map((entry) => entry.chunk.id)).toEqual([
      'current',
      'stale',
      'tail-a',
      'tail-b',
    ]);
    expect(new Set(firstRun.ranked.map((entry) => entry.chunk.id))).toEqual(
      new Set(candidates.map((entry) => entry.chunk.id)),
    );
    expect(firstRun.ranked[2]).toBe(tailA);
    expect(firstRun.ranked[3]).toBe(tailB);
    expect(candidates).toEqual(before);
    for (const output of firstRun.ranked) {
      const original = candidates.find((entry) => entry.chunk.id === output.chunk.id)!;
      expect(output).toBe(original);
      expect(output.result).toBe(original.result);
    }
  });

  it('preserves base order at zero weight and resolves exact rank-score ties by base rank', () => {
    const unknown = candidate('unknown', 'unknown', 0.9, 'src/unknown.ts');
    const compatible = candidate('compatible', 'compatible', 0.8, 'src/value.ts');
    const sourceHash = sha256Text('current source');
    const anchors = parsedAnchors([unknown, compatible], [
      anchorFor(compatible, { sourceFileSha256: sourceHash }),
    ]);
    const context = deriveRecallContext('current file', environment({
      sourceFileSha256ByPath: { 'src/value.ts': sourceHash },
    }));

    const zero = rerankByValidity({
      candidates: [unknown, compatible],
      anchors,
      context,
      config: { enabled: true, candidateWindow: 2, weight: 0 },
    });
    const exactTie = rerankByValidity({
      candidates: [unknown, compatible],
      anchors,
      context,
      config: { enabled: true, candidateWindow: 2, weight: 1 / 62 },
    });

    expect(zero.ranked.map((entry) => entry.chunk.id)).toEqual(['unknown', 'compatible']);
    expect(exactTie.diagnostics[0].rankScore).toBe(exactTie.diagnostics[1].rankScore);
    expect(exactTie.ranked.map((entry) => entry.chunk.id)).toEqual(['unknown', 'compatible']);
  });

  it('rejects out-of-range weights and duplicate locked-pool candidates', () => {
    const entry = candidate('duplicate', 'value', 0.9);
    const context = deriveRecallContext('current file', environment());

    expect(() => rerankByValidity({
      candidates: [entry],
      anchors: new Map(),
      context,
      config: { enabled: true, candidateWindow: 20, weight: 0.251 },
    })).toThrow('weight must be finite and in [0, 0.25]');
    expect(() => rerankByValidity({
      candidates: [entry, entry],
      anchors: new Map(),
      context,
      config: ENABLED,
    })).toThrow('candidate chunk id duplicate is duplicated');
  });

  it('rejects caller-forged recall conditions instead of trusting supplied cues', () => {
    const entry = candidate('forged', 'value', 0.9);
    const anchors = parsedAnchors([entry], [anchorFor(entry)]);
    const context = deriveRecallContext('explain the implementation', environment());
    const forged = structuredClone(context);
    forged.cues = ['current'];
    forged.temporal = { mode: 'current' };

    expect(() => rerankByValidity({ candidates: [entry], anchors, context: forged, config: ENABLED }))
      .toThrow('recall context must be exactly produced by deriveRecallContext');

    const repeatedInvalid = deriveRecallContext(
      'before:2026-99-99T00:00:00.000Z before:2026-99-99T00:00:00.000Z',
      environment(),
    );
    expect(() => rerankByValidity({
      candidates: [entry],
      anchors,
      context: repeatedInvalid,
      config: ENABLED,
    })).not.toThrow();
  });

  it('keeps the disabled path independent of experimental anchors and recall state', () => {
    const entry = candidate('disabled', 'value', 0.9);
    const output = rerankByValidity({
      candidates: [entry],
      anchors: new Map([['outside', {} as EvidenceAnchorV1]]),
      context: {} as ReturnType<typeof deriveRecallContext>,
      config: { enabled: false },
    });

    expect(output.ranked).toEqual([entry]);
    expect(output.ranked[0]).toBe(entry);
  });

  it('does not admit future observations and makes cutoff intervals non-overlapping', () => {
    const cutoff = Date.parse('2026-07-01T00:00:00.000Z');
    const entry = candidate('cutoff', 'decision', 0.9, 'docs/decision.md');
    const anchors = parsedAnchors([entry], [anchorFor(entry, {
      path: 'docs/decision.md',
      observedAtMs: cutoff,
    })]);
    const temporalEnvironment = environment({
      currentPath: undefined,
      sourceFileSha256ByPath: {},
      symbolsByPath: {},
    });

    const before = rerankByValidity({
      candidates: [entry],
      anchors,
      context: deriveRecallContext('before:2026-07-01T00:00:00.000Z', temporalEnvironment),
      config: ENABLED,
    });
    const after = rerankByValidity({
      candidates: [entry],
      anchors,
      context: deriveRecallContext('after:2026-07-01T00:00:00.000Z', temporalEnvironment),
      config: ENABLED,
    });
    expect(before.diagnostics[0].status).toBe('incompatible');
    expect(after.diagnostics[0].status).toBe('compatible');

    const futureAnchors = parsedAnchors([entry], [anchorFor(entry, {
      path: 'docs/decision.md',
      observedAtMs: AS_OF + 1,
    })]);
    const current = rerankByValidity({
      candidates: [entry],
      anchors: futureAnchors,
      context: deriveRecallContext('current', temporalEnvironment),
      config: ENABLED,
    });
    expect(current.diagnostics[0]).toMatchObject({ status: 'unknown', signal: 0 });
    expect(current.diagnostics[0].conflicts).toEqual([]);

    const available = candidate('available', 'available decision', 0.8, 'docs/decision.md');
    const futureFirst = candidate('future-first', 'future decision', 0.9, 'docs/decision.md');
    const replayAnchors = parsedAnchors([futureFirst, available], [
      anchorFor(futureFirst, { path: 'docs/decision.md', observedAtMs: AS_OF + 1 }),
      anchorFor(available, {
        path: 'docs/decision.md',
        observedAtMs: Date.parse('2026-07-05T00:00:00.000Z'),
      }),
    ]);
    const replay = rerankByValidity({
      candidates: [futureFirst, available],
      anchors: replayAnchors,
      context: deriveRecallContext('after:2026-07-01T00:00:00.000Z', temporalEnvironment),
      config: ENABLED,
    });
    expect(replay.ranked.map((candidate) => candidate.chunk.id)).toEqual(['available', 'future-first']);
    expect(replay.diagnostics.find((diagnostic) => diagnostic.chunkId === 'future-first')?.status)
      .toBe('unknown');
    const withoutFutureKnowledge = rerankByValidity({
      candidates: [futureFirst, available],
      anchors: parsedAnchors([futureFirst, available], [
        anchorFor(available, {
          path: 'docs/decision.md',
          observedAtMs: Date.parse('2026-07-05T00:00:00.000Z'),
        }),
      ]),
      context: deriveRecallContext('after:2026-07-01T00:00:00.000Z', temporalEnvironment),
      config: ENABLED,
    });
    expect(replay).toEqual(withoutFutureKnowledge);
  });

  it('treats requested test/error evidence as incompatible when an anchor lacks it', () => {
    const entry = candidate('missing-observation', 'value', 0.9);
    const anchors = parsedAnchors([entry], [anchorFor(entry, { test: undefined, errorSha256: undefined })]);
    const context = deriveRecallContext('failed test error', environment({
      testCommandSha256: sha256Text('node --test'),
      errorSha256: sha256Text('TypeError'),
    }));

    const output = rerankByValidity({ candidates: [entry], anchors, context, config: ENABLED });
    expect(output.diagnostics[0].status).toBe('incompatible');
    expect(output.diagnostics[0].conflicts).toEqual(expect.arrayContaining([
      'anchor has no test observation',
      'anchor has no error fingerprint',
    ]));

    const observedPass = parsedAnchors([entry], [anchorFor(entry, {
      test: { commandSha256: sha256Text('node --test'), outcome: 'pass' },
      errorSha256: sha256Text('TypeError'),
    })]);
    const wrongOutcome = rerankByValidity({
      candidates: [entry],
      anchors: observedPass,
      context,
      config: ENABLED,
    });
    expect(wrongOutcome.diagnostics[0].status).toBe('incompatible');
    expect(wrongOutcome.diagnostics[0].conflicts).toContain('test outcome does not match query');
  });

  it('honors an explicit source-file invalidation even when the anchored span still matches', () => {
    const entry = candidate('whole-file-sensitive', 'value', 0.9);
    const spanHash = sha256Text('stable span');
    const anchors = parsedAnchors([entry], [anchorFor(entry, {
      sourceFileSha256: sha256Text('old file'),
      span: { symbol: 'stableSymbol', startLine: 1, endLine: 1, spanTextSha256: spanHash },
      invalidatesOn: ['source-file-changed'],
    })]);
    const context = deriveRecallContext('current stableSymbol', environment({
      sourceFileSha256ByPath: { 'src/value.ts': sha256Text('new file') },
      symbolsByPath: { 'src/value.ts': { stableSymbol: spanHash } },
    }));

    const output = rerankByValidity({ candidates: [entry], anchors, context, config: ENABLED });
    expect(output.diagnostics[0].status).toBe('invalidated');
    expect(output.diagnostics[0].invalidations).toContain('source file changed');
  });

  it('rejects malformed or cross-corpus locked-pool candidates before diagnostics', () => {
    const entry = candidate('wrong-corpus', 'value', 0.9);
    entry.chunk.corpusId = 'other-corpus';
    const context = deriveRecallContext('current file', environment());
    expect(() => rerankByValidity({ candidates: [entry], anchors: new Map(), context, config: ENABLED }))
      .toThrow('corpusId does not match recall context');
    expect(() => rerankByValidity({
      candidates: [{ chunk: null, result: null } as unknown as ValidityRerankCandidate],
      anchors: new Map(),
      context,
      config: ENABLED,
    })).toThrow('must contain chunk and result objects');
  });
});
