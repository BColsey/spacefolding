import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQLiteRepository } from '../src/storage/repository.js';
import { HybridRetriever } from '../src/core/retriever.js';
import { parseStructuralQuery } from '../src/core/query-planner.js';
import {
  budgetForSelectedCandidates,
  createRetrievalSelectionPolicy,
  selectRetrievalCandidates,
} from '../src/core/retrieval-policy.js';
import { fillBudget } from '../src/core/budget.js';
import { DeterministicEmbeddingProvider } from '../src/providers/deterministic-embedding.js';
import * as structuralIndexer from '../src/providers/structural-indexer.js';
import type {
  CodeReference,
  CodeSymbol,
  ContextChunk,
  EmbeddingProvider,
  RerankerProvider,
  StructuralSearchResult,
} from '../src/types/index.js';

function makeChunk(id: string, path: string, tokensEstimate: number): ContextChunk {
  return {
    id,
    source: 'test',
    type: 'code',
    text: `${path} ${id}`,
    timestamp: Date.now(),
    path,
    tokensEstimate,
    childrenIds: [],
    metadata: {},
  };
}

function makeSymbol(
  chunk: ContextChunk,
  name: string,
  kind: CodeSymbol['kind'] = 'function'
): CodeSymbol {
  return {
    id: `${chunk.id}:${name}`,
    chunkId: chunk.id,
    path: chunk.path ?? '',
    language: 'typescript',
    name,
    normalizedName: name.toLowerCase().replace(/[^a-z0-9_$]/g, ''),
    kind,
    startLine: 1,
    endLine: 1,
    signature: name,
    isExported: true,
    metadata: {},
  };
}

function makeReference(chunk: ContextChunk, target: string): CodeReference {
  return {
    id: `${chunk.id}:${target}`,
    chunkId: chunk.id,
    path: chunk.path ?? '',
    language: 'typescript',
    target,
    normalizedTarget: target.toLowerCase().replace(/[^a-z0-9_$./:-]/g, ''),
    kind: 'export',
    startLine: 1,
    endLine: 1,
    metadata: {},
  };
}

function makeStorage(
  chunks: ContextChunk[],
  lexicalScores: Record<string, number>,
  symbols: Record<string, Array<string | { name: string; kind?: CodeSymbol['kind'] }>>,
  references: Record<string, string[]> = {}
) {
  const chunkMap = new Map(chunks.map((chunk) => [chunk.id, chunk]));
  const getCodeSymbols = (chunkId: string): CodeSymbol[] => {
    const chunk = chunkMap.get(chunkId);
    if (!chunk) return [];
    return (symbols[chunkId] ?? []).map((symbol) => {
      if (typeof symbol === 'string') return makeSymbol(chunk, symbol);
      return makeSymbol(chunk, symbol.name, symbol.kind);
    });
  };
  const getCodeReferences = (chunkId: string): CodeReference[] => {
    const chunk = chunkMap.get(chunkId);
    if (!chunk) return [];
    return (references[chunkId] ?? []).map((target) => makeReference(chunk, target));
  };

  return {
    getChunk: (id: string) => chunkMap.get(id) ?? null,
    getAllChunks: () => chunks,
    getDependencies: () => [],
    searchByLexical: () => chunks
      .map((chunk) => ({ chunkId: chunk.id, score: lexicalScores[chunk.id] ?? 0 }))
      .filter((result) => result.score > 0)
      .sort((a, b) => b.score - a.score),
    searchByText: () => [],
    searchByStructure: () => [],
    getCodeSymbols,
    getCodeReferences,
    getAllCodeSymbols: () => chunks.flatMap((chunk) => getCodeSymbols(chunk.id)),
    getAllCodeReferences: () => chunks.flatMap((chunk) => getCodeReferences(chunk.id)),
  };
}

function makeStructuralResult(
  chunkId: string,
  structuralScore: number,
  dependencyBoost: number,
  reasons: string[]
): StructuralSearchResult {
  return {
    chunkId,
    score: structuralScore + dependencyBoost,
    structuralScore,
    dependencyBoost,
    reasons,
    // Mirror the production contract: the typed flag is the authoritative signal
    // (set alongside the reason). Derived from the reasons here so test fixtures
    // that express an exact match via a reason also carry the field.
    symbolExact: reasons.some((r) => r.startsWith('symbol exact match')),
    pathExact: reasons.some((r) => r.startsWith('path exact match')),
  };
}

class ReliableEmbeddingProvider implements EmbeddingProvider {
  async embed(): Promise<number[]> {
    return [1, 0, 0];
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    return texts.map(() => [1, 0, 0]);
  }
}

describe('deterministic structural reads', () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => { while (cleanup.length) cleanup.pop()!(); });

  function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'sf-read-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const reader = new SQLiteRepository(join(dir, 'shared.db'));
    cleanup.push(() => reader.close());
    const writer = new SQLiteRepository(join(dir, 'shared.db'));
    cleanup.push(() => writer.close());
    const chunk = makeChunk('one', 'src/logic.ts', 3);
    const set = (repo: SQLiteRepository, name: string) =>
      repo.storeCodeStructure(chunk.id, [makeSymbol(chunk, name)], [makeReference(chunk, name)]);
    reader.storeChunk(chunk);
    set(reader, 'ReadAccount');
    const symbols = vi.spyOn(reader, 'searchSymbols');
    const refs = vi.spyOn(reader, 'referenceTargetsByChunk');
    const retriever = new HybridRetriever(reader, new DeterministicEmbeddingProvider());
    const search = (query = 'ReadAccount') => retriever.retrieve(query, { strategy: 'structural' });
    return { reader, writer, chunk, set, search, refs, symbols };
  }

  it('uses only ranking fields in the same order as the full symbol list', async () => {
    const { reader, chunk, search } = fixture();
    const other = makeChunk('other', 'src/alpha.ts', 10);
    reader.storeChunk(other);
    reader.storeCodeStructure(other.id, [
      { ...makeSymbol(other, 'Wallet'), signature: undefined, isExported: false, metadata: { extra: true } },
      makeSymbol(other, 'Account', 'interface'),
    ], []);
    const full = reader.getAllCodeSymbols().map(({ chunkId, name, kind, signature, isExported }) =>
      ({ chunkId, name, kind, signature, isExported })
    );
    expect(full.map(symbol => symbol.chunkId)).toEqual([other.id, other.id, chunk.id]);
    expect(reader.searchSymbols()).toEqual(full);
    const fullScan = vi.spyOn(reader, 'getAllCodeSymbols');
    expect((await search('Wallet'))[0].chunkId).toBe(other.id);
    expect(fullScan).not.toHaveBeenCalled();
  });

  it('scores repeated reference rows in insertion order even when the lookup keys sort differently', () => {
    const { reader, chunk } = fixture();
    const second = makeChunk('two', 'src/other.ts', 3);
    reader.storeChunk(second);
    for (const [owner, targets] of [
      [chunk, ['zShared', 'mShared', 'zShared']],
      [second, ['bShared', 'aShared', 'bShared']],
    ] as const) {
      reader.storeCodeStructure(owner.id, [], targets.map((target, index) => ({
        ...makeReference(owner, target), id: `${owner.id}:${index}`,
      })));
    }
    const query = parseStructuralQuery('shared');
    const results = reader.searchByStructure(query);
    expect(results.map(r => r.chunkId)).toEqual(['one', 'two']);
    expect(results[0].reasons).toEqual([
      'direct reference partial match: zShared', 'reference token boost: zShared',
      'direct reference partial match: mShared', 'reference token boost: mShared',
    ]);
    expect(results[0].structuralScore).toBeCloseTo(3 * (0.22 + 0.08));
    expect(results[0].dependencyBoost).toBe(0.12);
    const unused = Array.from({ length: 17 }, (_, i) => `unmatched${i}`);
    expect(reader.searchByStructure({ ...query, identifierParts: [...query.identifierParts, ...unused] })).toEqual(results);
  });

  it('keeps path matches tied and their reasons independent across pieces of a file', () => {
    const { reader, chunk } = fixture();
    const second = makeChunk('second', chunk.path!, 3);
    const third = makeChunk('third', chunk.path!, 3);
    const elsewhere = makeChunk('elsewhere', 'lib/unrelated.ts', 3);
    const last = makeChunk('last', chunk.path!, 3);
    for (const c of [second, third, elsewhere, last]) reader.storeChunk(c);
    reader.storeCodeStructure(chunk.id, [makeSymbol(chunk, 'Logic')], []);
    reader.storeCodeStructure(second.id, [], [makeReference(second, 'Logic')]);
    const query = { ...parseStructuralQuery(''), identifiers: ['logic'], pathFragments: [chunk.path!] };
    const rows = reader.searchByStructure(query);
    expect(rows.map(row => row.chunkId)).toEqual([chunk.id, second.id, third.id, last.id]);
    expect(rows.every(row => row.pathExact)).toBe(true);
    const path = 'path exact match: ' + chunk.path;
    expect(rows.map(row => row.reasons)).toEqual([
      [path, 'symbol exact match: Logic'], [path, 'direct reference exact match: Logic'], [path], [path],
    ]);
    expect(rows.map(row => row.symbolExact)).toEqual([true, false, false, false]);
    expect(rows[2].score).toBe(rows[3].score);
    for (const row of rows) expect(row.score).toBe(row.structuralScore + row.dependencyBoost);
    expect(new Set(rows.map(row => row.reasons)).size).toBe(rows.length);
    expect(reader.searchByStructure(query, 2)).toEqual(rows.slice(0, 2));
  });

  it('preserves aliases, Unicode case folding and short quoted names when filtering symbol rows', () => {
    const { reader, chunk } = fixture();
    reader.storeCodeStructure(chunk.id, [
      { ...makeSymbol(chunk, 'UpperValue'), normalizedName: 'UPPERVALUE' },
      { ...makeSymbol(chunk, 'Kelvin'), normalizedName: 'Kelvin' },
      { ...makeSymbol(chunk, 'raw\0_visible'), normalizedName: 'raw\0_visible' },
      makeSymbol(chunk, 'X'),
    ], []);
    const query = { ...parseStructuralQuery(''), identifierParts: ['upper', 'kelvin', 'visible'], quotedTerms: ['X'] };
    const [hit] = reader.searchByStructure(query);
    expect(hit.reasons).toEqual([
      'symbol token match: UpperValue', 'symbol token match: Kelvin',
      'symbol token match: raw\0_visible', 'symbol partial match: raw\0_visible', 'symbol exact match: X',
    ]);
    const unused = Array.from({ length: 17 }, (_, i) => `unmatched${i}`);
    expect(reader.searchByStructure({ ...query, identifierParts: [...query.identifierParts, ...unused] })).toEqual([hit]);
  });

  it('counts every matching symbol part, including short, mixed-case and non-ASCII tokens', () => {
    const { reader, chunk } = fixture();
    reader.storeCodeStructure(chunk.id, [
      { ...makeSymbol(chunk, 'DbDbField'), normalizedName: 'stored_alias' },
      makeSymbol(chunk, 'Ångström_value'),
    ], []);
    // The last symbol earns both a token match and a normalized partial match.
    for (const [part, expected] of [['db', 0.55], ['field', 0.3], ['ångström', 0.7], ['fields', 0]] as const) {
      const query = { ...parseStructuralQuery(''), identifierParts: [part] };
      expect(reader.searchByStructure(query)[0]?.structuralScore ?? 0).toBeCloseTo(expected);
    }
  });

  it('reuses complete metadata for different queries and invalidates on either connection', async () => {
    const { reader, writer, chunk, set, search, refs, symbols } = fixture();
    const first = await search();
    expect(first[0].chunkId).toBe(chunk.id);
    await search('logic');
    expect(await search()).toEqual(first);
    expect(symbols).toHaveBeenCalledTimes(1);
    expect(refs).toHaveBeenCalledTimes(1);
    set(writer, 'SealWallet');
    expect(await search()).toHaveLength(0);
    expect((await search('SealWallet'))[0].chunkId).toBe(chunk.id);
    expect(symbols).toHaveBeenCalledTimes(2);
    set(reader, 'PublishMessage');
    expect(await search('SealWallet')).toHaveLength(0);
    expect((await search('PublishMessage'))[0].chunkId).toBe(chunk.id);
    expect(refs).toHaveBeenCalledTimes(3);
    writer.deleteChunk(chunk.id);
    expect(await search('PublishMessage')).toHaveLength(0);
  });

  it('keeps all reads on the same SQLite snapshot when another writer commits mid-query', async () => {
    const { reader, writer, set, search } = fixture();
    const expected = await search();
    const lexical = reader.scanLexical.bind(reader);
    vi.spyOn(reader, 'scanLexical').mockImplementationOnce((query, topK, visit) =>
      lexical(query, topK, (row, lower) => {
        set(writer, 'ExternalUpdate');
        visit!(row, lower);
      })
    );
    expect(await search()).toEqual(expected);
    expect(await search()).toHaveLength(0);
    expect(await search('ExternalUpdate')).toHaveLength(1);
  });

  it('scores source rows once, including lexical misses and queries with no long words', async () => {
    const { reader, chunk, search, set } = fixture();
    reader.storeChunk({ ...chunk, text: 'export const MixedCase = 2' });
    set(reader, 'ReadAccount');
    const short = makeChunk('short', 'other.ts', 3);
    reader.storeChunk(short);
    reader.storeCodeStructure(short.id, [makeSymbol(short, 'Db')], []);
    const fullScan = vi.spyOn(reader, 'getAllChunks');
    const textScan = vi.spyOn(reader, 'searchByLexical');
    const sharedScan = vi.spyOn(reader, 'scanLexical');

    const [body] = await search('MixedCase');
    expect(body.sources).toEqual(['fts', 'structural']);
    expect(body.reasons).toContain('sparse exact identifier declaration: mixedcase');
    expect((await search())[0].chunkId).toBe(chunk.id);
    expect((await search('Db'))[0].chunkId).toBe(short.id);
    expect(fullScan).not.toHaveBeenCalled();
    expect(textScan).not.toHaveBeenCalled();
    expect(sharedScan).toHaveBeenCalledTimes(3);
  });

  it('skips only the exact seed lookup for a complete prose scan', async () => {
    const { reader, search } = fixture();
    const exact = vi.spyOn(reader, 'searchByStructure');
    expect((await search('account'))[0].reasons).toContain('sparse symbol token: ReadAccount');
    expect(exact).not.toHaveBeenCalled();
    await search('ReadAccount');
    await search('src/logic.ts');
    expect(exact).toHaveBeenCalledTimes(2);

    vi.spyOn(reader, 'scanLexical').mockImplementationOnce(() => { throw new Error('scan failed'); });
    exact.mockImplementationOnce(() => { throw new Error('seed failed'); });
    const [hit] = await search('account');
    expect(hit.reasons).toEqual(expect.arrayContaining([
      'sparse symbol token: ReadAccount',
      'text retrieval unavailable: scan failed',
      'structural retrieval unavailable: seed failed',
    ]));
    expect(exact).toHaveBeenCalledTimes(3);
  });

  it('discards partial scores before recovering from a failed text scan', async () => {
    const { reader, chunk, search } = fixture();
    const [expected] = await search();
    vi.spyOn(reader, 'scanLexical').mockImplementationOnce((_query, _topK, visit) => {
      visit!(chunk, chunk.text.toLowerCase());
      throw new Error('cursor interrupted');
    });
    const [fallback] = await search();
    expect(fallback.score).toBe(expected.score);
    expect(fallback.reasons).toContain('text retrieval unavailable: cursor interrupted');
    expect(await search()).toEqual([expected]);
  });

  it('does not publish uncommitted data on rollback', async () => {
    const { reader, chunk, set, search } = fixture();
    const before = await search();
    let during!: ReturnType<typeof search>;
    expect(() => reader.writeForCurrentChunks([chunk], () => {
      set(reader, 'UnpublishedChange');
      during = search('UnpublishedChange');
      throw new Error('abort');
    })).toThrow('abort');
    expect(await during).toHaveLength(1);
    expect(await search('UnpublishedChange')).toHaveLength(0);
    expect(await search()).toEqual(before);
  });

  it('retries failed batch reads and never saves a per-chunk fallback', async () => {
    const { symbols, refs, search } = fixture();
    symbols.mockImplementationOnce(() => { throw new Error('transient error'); });
    refs.mockImplementationOnce(() => { throw new Error('transient error'); });
    await search();
    const full = await search();
    expect(await search()).toEqual(full);
    expect(symbols).toHaveBeenCalledTimes(2);
    expect(refs).toHaveBeenCalledTimes(2);
  });

  it('keeps separate databases with the same chunk IDs and write counts isolated', async () => {
    const a = fixture(), b = fixture();
    a.set(a.reader, 'ParseSignal');
    b.set(b.reader, 'WriteRecord');
    expect(await a.search('ParseSignal')).toHaveLength(1);
    expect(await b.search('ParseSignal')).toHaveLength(0);
    expect(await b.search('WriteRecord')).toHaveLength(1);
    expect(await a.search('WriteRecord')).toHaveLength(0);
  });

  it('retains short parts and the first winning reason after an unrelated query', async () => {
    const { reader, chunk, search } = fixture();
    const send = makeSymbol(chunk, 'Send_Db');
    reader.storeCodeStructure(chunk.id, [
      { ...send, signature: 'Send_Db(queue: Envelope)' },
    ], ['GetTruckSlot', 'LoadTruck', 'GetTruckSlot2', 'GetShelf', 'shelf'].map(name => makeReference(chunk, name)));
    expect(await search('absent')).toHaveLength(0);
    for (const [query, reason] of [
      ['db', 'sparse symbol token: Send_Db'],
      ['queue', 'sparse signature token: Send_Db'],
      ['truck', 'sparse reference token: GetTruckSlot'],
      ['shelf', 'sparse reference exact: shelf'],
      ['ruck', 'sparse reference partial: GetTruckSlot'],
    ]) {
      expect((await search(query))[0].reasons).toContain(reason);
    }
  });

  it('keeps a path token ahead of an equally weighted reference on repeated paths', async () => {
    const { reader, search } = fixture();
    for (const [id, path] of [['left', 'src/truck/view.ts'], ['middle', 'src/train/view.ts'], ['right', 'src/truck/view.ts']]) {
      const chunk = makeChunk(id, path, 1);
      reader.storeChunk(chunk);
      reader.storeCodeStructure(id, [], [makeReference(chunk, 'truck')]);
    }
    const results = await search('truck');
    expect(results.map(r => r.chunkId)).toEqual(['left', 'right', 'middle']);
    for (const hit of results.slice(0, 2)) {
      expect(hit.reasons).toContain('sparse path token: truck');
      expect(hit.reasons).not.toContain('sparse reference exact: truck');
    }
    expect(results[2].reasons).toContain('sparse reference exact: truck');
  });

  it('reuses the distinct references when the full index overflows, until an external write', async () => {
    const { chunk, refs, symbols, set, writer, search } = fixture();
    // The chunk and symbol push the full index over budget. Two distinct
    // calls fit comfortably in the smaller representation.
    refs.mockReturnValueOnce(new Map([[chunk.id, [
      ...Array<string>(999_998).fill('Send_Rocket'), 'Load_Rocket',
    ]]]));
    const first = await search('rocket');
    expect(first[0].reasons).toContain('sparse reference token: Send_Rocket');
    expect(await search('rocket')).toEqual(first);
    expect(symbols).toHaveBeenCalledTimes(2);
    expect(refs).toHaveBeenCalledTimes(1);

    set(writer, 'ProcessWallet');
    expect(await search('rocket')).toEqual([]);
    expect((await search('wallet'))[0].reasons).toContain('sparse symbol token: ProcessWallet');
    expect(refs).toHaveBeenCalledTimes(2);
  });

  it('keeps spelling order on overflow and drops expansions on batch failure or an external write', async () => {
    const { chunk, reader, writer, symbols, search } = fixture();
    const names = ['Shipping', 'Shipped', 'Booking', 'UnusedMarker'];
    reader.storeCodeStructure(chunk.id, names.map(name => makeSymbol(chunk, name)), []);
    // Discard full fields but keep the small vocabulary.
    const rows = reader.searchSymbols();
    symbols.mockReturnValueOnce([...rows, { ...rows[0], signature: 'x'.repeat(30_000_001) }]);
    const split = vi.spyOn(structuralIndexer, 'splitIdentifier');
    cleanup.push(() => split.mockRestore());
    const first = await search('shipp');
    expect(first[0].reasons.slice(0, 3)).toEqual([
      'sparse symbol partial: Shipped', 'sparse symbol exact: Shipped', 'sparse symbol exact: Shipping',
    ]);
    expect(split).toHaveBeenCalledWith('UnusedMarker');
    split.mockClear();
    expect((await search('booked'))[0].reasons).toContain('sparse symbol exact: Booking');
    expect(await search('shipp')).toEqual(first);
    expect(split).not.toHaveBeenCalledWith('UnusedMarker');

    symbols.mockImplementationOnce(() => { throw new Error('interrupted'); });
    const [fallback] = await search('shipp');
    expect(fallback.reasons).toContain('sparse symbol partial: Shipped');
    expect(fallback.reasons).not.toContain('sparse symbol exact: Shipping');
    expect(await search('shipp')).toEqual(first);

    writer.storeCodeStructure(chunk.id, [makeSymbol(chunk, 'Other')], [makeReference(chunk, 'Shipped')]);
    const [updated] = await search('shipp');
    expect(updated.reasons).toContain('sparse reference partial: Shipped');
    expect(updated.reasons).not.toContain('sparse reference exact: Shipped');
  });

  it.each([
    ['source names', 3, 10_000_001],
    ['stems and spellings', 1, 15_000_001],
  ] as const)('rebuilds oversized %s without discarding eligible references', async (_, count, length) => {
    const { refs, symbols, reader, search } = fixture();
    const rows = reader.searchSymbols();
    // Include a signature so both cases exceed the full index budget.
    // Repeated names contribute only one spelling to the vocabulary.
    const name = 'q'.repeat(length);
    symbols.mockReturnValue([...rows, ...Array(count).fill({ ...rows[0], name, signature: name })]);
    const split = vi.spyOn(structuralIndexer, 'splitIdentifier');
    cleanup.push(() => split.mockRestore());
    const first = await search('unrelated');
    split.mockClear();
    expect(await search('unrelated')).toEqual(first);
    expect(split).toHaveBeenCalledWith('ReadAccount');
    expect(refs).toHaveBeenCalledTimes(1);
  });

  it('does not keep a reference dictionary with oversized strings', async () => {
    const { chunk, refs, search } = fixture();
    refs.mockReturnValue(new Map([[chunk.id, ['x'.repeat(40_000_001)]]]));
    const first = await search('account');
    expect(await search('account')).toEqual(first);
    expect(refs).toHaveBeenCalledTimes(2);
  });

  it('scores over-limit metadata without retaining it for the next request', async () => {
    const { chunk, refs, search } = fixture();
    refs.mockReturnValue(new Map([[chunk.id, Array(1_000_000).fill('RemoteCall')]]));
    const first = await search('RemoteCall');
    expect(first[0].chunkId).toBe(chunk.id);
    expect(await search('RemoteCall')).toEqual(first);
    expect(refs).toHaveBeenCalledTimes(2);
  });
});

describe('HybridRetriever structural ranking', () => {
  it('ranks exact path matches first despite broad lexical overlap', async () => {
    const chunks = [
      makeChunk('exact', 'src/core/retriever.ts', 900),
      makeChunk('same-filename', 'src/legacy/retriever.ts', 900),
      makeChunk('lexical-noise', 'src/core/retrieval-policy.ts', 900),
    ];
    const storage = {
      ...makeStorage(
        chunks,
        {
          exact: 2,
          'same-filename': 6,
          'lexical-noise': 250,
        },
        {}
      ),
      searchByStructure: () => [
        makeStructuralResult('exact', 3.2, 0, ['path exact match: src/core/retriever.ts']),
        makeStructuralResult('same-filename', 1.8, 0, ['path exact match: retriever.ts']),
      ],
    };
    const retriever = new HybridRetriever(storage as any, new DeterministicEmbeddingProvider());

    const results = await retriever.retrieve('src/core/retriever.ts', {
      strategy: 'structural',
      topK: 5,
    });

    expect(results[0].chunkId).toBe('exact');
    expect(results[0].reasons).toContain('path exact match: src/core/retriever.ts');
    expect(results[0].sourceScores?.structural).toBeGreaterThan(results[0].sourceScores?.fts ?? 0);
  });

  it('keeps exact symbol matches ahead of lexical and deterministic vector noise', async () => {
    const chunks = [
      makeChunk('repository', 'src/storage/repository.ts', 1_200),
      makeChunk('lexical-noise', 'docs/sqlite-notes.md', 1_000),
      makeChunk('vector-noise', 'src/unrelated/vector.ts', 800),
    ];
    const searchByVector = vi.fn(() => [{ chunkId: 'vector-noise', score: 999 }]);
    const storage = {
      ...makeStorage(
        chunks,
        {
          repository: 2,
          'lexical-noise': 300,
        },
        {
          repository: [{ name: 'SQLiteRepository', kind: 'class' }],
        }
      ),
      searchByStructure: () => [
        makeStructuralResult('repository', 3.4, 0, ['symbol exact match: SQLiteRepository']),
      ],
      searchByVector,
    };
    const retriever = new HybridRetriever(storage as any, new DeterministicEmbeddingProvider());

    const results = await retriever.retrieve('where is SQLiteRepository defined', {
      strategy: 'structural',
      topK: 5,
    });

    expect(results[0].chunkId).toBe('repository');
    expect(results[0].reasons).toContain('symbol exact match: SQLiteRepository');
    expect(searchByVector).not.toHaveBeenCalled();
  });

  it('reports structural, vector, fts, dependency, graph, and final source scores', async () => {
    const chunks = [
      makeChunk('combo', 'src/core/retriever.ts', 900),
    ];
    const storage = {
      ...makeStorage(chunks, {}, {}),
      searchByStructure: () => [
        makeStructuralResult('combo', 3.4, 0.1, [
          'symbol exact match: HybridRetriever',
          'direct reference exact match: QueryPlan',
        ]),
      ],
      searchByVector: () => [{ chunkId: 'combo', score: 0.9 }],
      searchByText: () => [{ chunkId: 'combo', score: 4 }],
      searchByLexical: () => [{ chunkId: 'combo', score: 3 }],
    };
    const retriever = new HybridRetriever(storage as any, new ReliableEmbeddingProvider());

    const results = await retriever.retrieve('HybridRetriever QueryPlan', {
      strategy: 'structural',
      topK: 5,
    });

    expect(results[0].sourceScores).toEqual({
      structural: expect.any(Number),
      vector: expect.any(Number),
      fts: expect.any(Number),
      graph: 0,
      dependency: expect.any(Number),
      final: expect.any(Number),
    });
    expect(results[0].sourceScores?.structural).toBeGreaterThan(0);
    expect(results[0].sourceScores?.vector).toBeGreaterThan(0);
    expect(results[0].sourceScores?.fts).toBeGreaterThan(0);
    expect(results[0].sourceScores?.dependency).toBeGreaterThan(0);
    expect(results[0].sourceScores?.final).toBe(results[0].score);

    // Per-source scores are now RRF contributions (weight / (60 + rank)), so
    // each is small (O(0.0x)), not the old min-max-normalized 0..weight scale.
    const scores = results[0].sourceScores!;
    expect(scores.vector).toBeLessThan(0.05);
    expect(scores.fts).toBeLessThan(0.05);
    // final is the sum of the per-source RRF contributions plus the rescaled
    // exact-identifier boost; it stays on the same small RRF magnitude.
    expect(scores.final).toBeLessThan(0.5);
    expect(scores.final).toBeGreaterThan(0);
  });

  it('returns no results when every source is below its relevance floor', async () => {
    const chunks = [
      makeChunk('weak-vector', 'src/unrelated/thing.ts', 900),
    ];
    const storage = {
      ...makeStorage(chunks, {}, {}),
      // Below the cosine relevance floor (0.2) — pure noise, should be dropped.
      searchByVector: () => [{ chunkId: 'weak-vector', score: 0.05 }],
      // No structural, FTS, or lexical matches for this query.
      searchByStructure: () => [],
      searchByText: () => [],
      searchByLexical: () => [],
    };
    const retriever = new HybridRetriever(storage as any, new ReliableEmbeddingProvider());

    const results = await retriever.retrieve('completely unrelated query', {
      strategy: 'vector',
      topK: 5,
    });

    expect(results).toEqual([]);
  });

  it('drops structural results with non-positive score before RRF ranking', async () => {
    const chunks = [
      makeChunk('zero-structural', 'src/core/zero.ts', 900),
    ];
    const storage = {
      ...makeStorage(chunks, {}, {}),
      // structuralScore 0 must not contribute under the absolute relevance floor.
      searchByStructure: () => [
        makeStructuralResult('zero-structural', 0, 0, ['weak heuristic']),
      ],
      searchByVector: () => [{ chunkId: 'zero-structural', score: 0.05 }],
      searchByText: () => [],
      searchByLexical: () => [],
    };
    const retriever = new HybridRetriever(storage as any, new ReliableEmbeddingProvider());

    const results = await retriever.retrieve('no real match here', {
      strategy: 'structural',
      topK: 5,
    });

    expect(results).toEqual([]);
  });

  it('includes score breakdown in reasons', async () => {
    const chunks = [
      makeChunk('combo', 'src/core/retriever.ts', 900),
    ];
    const storage = {
      ...makeStorage(chunks, {}, {}),
      searchByStructure: () => [
        makeStructuralResult('combo', 3.4, 0, ['symbol exact match: HybridRetriever']),
      ],
      searchByVector: () => [{ chunkId: 'combo', score: 0.9 }],
      searchByText: () => [{ chunkId: 'combo', score: 4 }],
      searchByLexical: () => [{ chunkId: 'combo', score: 3 }],
    };
    const retriever = new HybridRetriever(storage as any, new ReliableEmbeddingProvider());

    const results = await retriever.retrieve('HybridRetriever', {
      strategy: 'structural',
      topK: 5,
    });

    const reasonStrings = results[0].reasons;
    const scoreBreakdown = reasonStrings.find((r) => r.startsWith('scores '));
    expect(scoreBreakdown).toBeDefined();
    expect(scoreBreakdown!).toMatch(/structural=\d+\.\d{3}/);
    expect(scoreBreakdown!).toMatch(/vector=\d+\.\d{3}/);
    expect(scoreBreakdown!).toMatch(/fts=\d+\.\d{3}/);
    expect(scoreBreakdown!).toMatch(/graph=\d+\.\d{3}/);
    expect(scoreBreakdown!).toMatch(/dependency=\d+\.\d{3}/);
    expect(scoreBreakdown!).toMatch(/final=\d+\.\d{3}/);
  });

  it.each([
    { query: 'login', symbolExact: true, pathExact: false },
    { query: ' "login" ', symbolExact: true, pathExact: false },
    { query: "'login'", symbolExact: true, pathExact: false },
    { query: '`login`', symbolExact: true, pathExact: false },
    { query: 'open src/b.ts', symbolExact: false, pathExact: true },
    { query: 'src/b.ts', symbolExact: true, pathExact: true },
  ])('keeps direct matches through reranking with capped reasons for $query', async ({ query, ...flags }) => {
    const chunks = [makeChunk('broad', 'src/a.ts', 5), makeChunk('match', 'src/b.ts', 5)];
    const storage = {
      ...makeStorage(chunks, {}, {}),
      searchByStructure: () => [
        { ...makeStructuralResult('match', 1, 0, Array.from({ length: 6 }, (_, i) => 'token ' + i)), ...flags },
      ],
      searchByVector: () => [{ chunkId: 'broad', score: 1 }],
    };
    const embedding = new ReliableEmbeddingProvider();
    const options = { strategy: 'structural' as const };
    const before = await new HybridRetriever(storage as any, embedding).retrieve(query, options);
    expect(before.map(r => r.chunkId)).toEqual(['broad', 'match']);
    const neutral: RerankerProvider = {
      rerank: async (_, docs) => docs.map((_, index) => ({ index, score: 0, reason: 'tie' })),
    };
    const after = await new HybridRetriever(storage as any, embedding, neutral).retrieve(query, options);
    expect(after.map(r => r.chunkId)).toEqual(['match', 'broad']);
    expect(after[0].score - before[1].score).toBeCloseTo(2 / 61, 12);
    expect(after[0].sourceScores?.final).toBe(after[0].score);
    expect(after[0].reasons).toContain('rerank exact structural boost: 0.033');
    expect(after[1].score).toBe(before[0].score);
  });

  it('does not treat an ordinary word in a longer question as a direct symbol lookup', async () => {
    const storage = {
      ...makeStorage([makeChunk('a', 'src/a.ts', 5)], {}, {}),
      searchByStructure: () => [makeStructuralResult('a', 1, 0, ['symbol exact match: login'])],
      searchByVector: () => [],
    };
    const neutral: RerankerProvider = { rerank: async () => [{ index: 0, score: 0, reason: 'tie' }] };
    const retriever = new HybridRetriever(storage as any, new ReliableEmbeddingProvider(), neutral);
    for (const query of ['why did login fail?', 'why did "login" fail?', 'login.ts', '"login\'']) {
      const [result] = await retriever.retrieve(query, { strategy: 'structural' });
      expect(result.score).toBe(result.sourceScores?.structural);
    }
  });

  it('does not infer rerank boosts from reason strings or non-structural sources', async () => {
    const chunks = [makeChunk('a', 'src/a.ts', 5), makeChunk('b', 'src/b.ts', 5)];
    const storage = {
      ...makeStorage(chunks, {}, {}),
      searchByStructure: () => [
        { ...makeStructuralResult('a', 1, 0, ['path exact match: a.ts']), pathExact: false },
        { ...makeStructuralResult('b', 0, 0.1, []), symbolExact: true },
      ],
      searchByVector: () => [{ chunkId: 'b', score: 1, symbolExact: true }],
    };
    const reranker: RerankerProvider = {
      rerank: async (_, docs) => docs.map((_, index) => ({ index, score: 0, reason: 'tie' })),
    };
    const results = await new HybridRetriever(storage as any, new ReliableEmbeddingProvider(), reranker)
      .retrieve('login', { strategy: 'structural' });
    expect(results).toHaveLength(2);
    expect(results.flatMap(r => r.reasons).some(s => s.includes('exact structural boost'))).toBe(false);
  });

  it('leaves an exact match unchanged when the reranker returns no usable score for it', async () => {
    const storage = {
      ...makeStorage([makeChunk('a', 'src/a.ts', 5)], {}, {}),
      searchByStructure: () => [makeStructuralResult('a', 1, 0, ['path exact match: src/a.ts'])],
      searchByVector: () => [],
    };
    const embedding = new ReliableEmbeddingProvider();
    const options = { strategy: 'structural' as const };
    const original = await new HybridRetriever(storage as any, embedding).retrieve('src/a.ts', options);
    for (const scores of [[], [{ index: 0, score: NaN, reason: 'invalid' }]]) {
      const reranker = { rerank: async () => scores };
      const retriever = new HybridRetriever(storage as any, embedding, reranker);
      expect(await retriever.retrieve('src/a.ts', options)).toEqual(original);
    }
  });

  it('reports reranked final scores consistently with result ordering', async () => {
    const chunks = [
      makeChunk('a', 'src/auth/session.ts', 900),
      makeChunk('b', 'src/auth/middleware.ts', 900),
      makeChunk('c', 'src/auth/types.ts', 900),
    ];
    const chunkMap = new Map(chunks.map((chunk) => [chunk.id, chunk]));
    const storage = {
      getChunk: (id: string) => chunkMap.get(id) ?? null,
      getAllChunks: () => chunks,
      getDependencies: () => [],
      searchByStructure: () => [],
      searchByText: () => [],
      searchByVector: () => [
        { chunkId: 'a', score: 1 },
        { chunkId: 'b', score: 0.9 },
        { chunkId: 'c', score: 0 },
      ],
    };
    const reranker: RerankerProvider = {
      async rerank() {
        return [
          { index: 0, score: 0, reason: 'no keyword overlap' },
          { index: 1, score: 1, reason: 'direct keyword match' },
        ];
      },
    };
    const retriever = new HybridRetriever(storage as any, new ReliableEmbeddingProvider(), reranker);

    const results = await retriever.retrieve('authentication middleware', {
      strategy: 'hybrid',
      topK: 10,
    });

    expect(results.slice(0, 2).map((result) => result.chunkId)).toEqual(['b', 'a']);
    // 'c' had cosine score 0, below the 0.2 relevance floor, so it is dropped
    // before RRF ranking and never appears in the fused results.
    expect(results.map((result) => result.chunkId)).not.toContain('c');
    expect(results[0].score).toBeGreaterThan(results[1].score);
    expect(results[0].sourceScores?.final).toBe(results[0].score);
    expect(results[0].reasons).toContain('reranker direct keyword match: 1.000');
    expect(results[0].reasons.find((reason) => reason.startsWith('scores '))).toContain(
      `final=${results[0].score.toFixed(3)}`
    );
  });

  it('keeps graph traversal disabled for hybrid retrieval by default', async () => {
    const chunks = [
      makeChunk('seed', 'src/core/retriever.ts', 900),
      makeChunk('neighbor', 'src/core/budget.ts', 900),
    ];
    const getDependencies = vi.fn(() => [
      {
        id: 'dep-1',
        fromId: 'seed',
        toId: 'neighbor',
        type: 'imports',
        strength: 1,
        metadata: {},
      },
    ]);
    const storage = {
      ...makeStorage(chunks, {}, {}),
      getDependencies,
      searchByVector: () => [{ chunkId: 'seed', score: 0.9 }],
      searchByText: () => [{ chunkId: 'seed', score: 4 }],
      searchByLexical: () => [],
    };
    const retriever = new HybridRetriever(storage as any, new ReliableEmbeddingProvider());

    const results = await retriever.retrieve('retrieve budget dependencies', {
      strategy: 'hybrid',
      topK: 10,
    });

    expect(getDependencies).not.toHaveBeenCalled();
    expect(results.map((result) => result.chunkId)).toEqual(['seed']);
    expect(results[0].sources).not.toContain('graph');
    expect(results[0].sourceScores?.graph).toBe(0);
  });

  it('uses graph traversal for hybrid retrieval when maxHops is explicit', async () => {
    const chunks = [
      makeChunk('seed', 'src/core/retriever.ts', 900),
      makeChunk('neighbor', 'src/core/budget.ts', 900),
    ];
    const getDependencies = vi.fn((chunkId: string) => chunkId === 'seed'
      ? [
          {
            id: 'dep-1',
            fromId: 'seed',
            toId: 'neighbor',
            type: 'imports',
            strength: 1,
            metadata: {},
          },
        ]
      : []);
    const storage = {
      ...makeStorage(chunks, {}, {}),
      getDependencies,
      searchByVector: () => [{ chunkId: 'seed', score: 0.9 }],
      searchByText: () => [{ chunkId: 'seed', score: 4 }],
      searchByLexical: () => [],
    };
    const retriever = new HybridRetriever(storage as any, new ReliableEmbeddingProvider());

    const results = await retriever.retrieve('retrieve budget dependencies', {
      strategy: 'hybrid',
      maxHops: 1,
      topK: 10,
    });
    const graphResult = results.find((result) => result.chunkId === 'neighbor');

    expect(getDependencies).toHaveBeenCalledWith('seed');
    expect(graphResult?.sources).toContain('graph');
    expect(graphResult?.sourceScores?.graph).toBeGreaterThan(0);
    expect(graphResult?.reasons).toContain('dependency graph traversal');
  });

  it('uses graph traversal for graph strategy from recent chunks by default', async () => {
    const chunks = Array.from({ length: 12 }, (_, index) =>
      makeChunk(`chunk-${index}`, `src/module-${index}.ts`, 900)
    );
    const getDependencies = vi.fn((chunkId: string) => chunkId === 'chunk-11'
      ? [
          {
            id: 'dep-graph',
            fromId: 'chunk-11',
            toId: 'chunk-0',
            type: 'imports',
            strength: 1,
            metadata: {},
          },
        ]
      : []);
    const storage = {
      ...makeStorage(chunks, {}, {}),
      getDependencies,
      searchByVector: () => [],
      searchByText: () => [],
      searchByLexical: () => [],
    };
    const retriever = new HybridRetriever(storage as any, new ReliableEmbeddingProvider());

    const results = await retriever.retrieve('dependency graph', {
      strategy: 'graph',
      topK: 5,
    });

    expect(getDependencies).toHaveBeenCalledWith('chunk-11');
    expect(results.map((result) => result.chunkId)).toEqual(['chunk-0']);
    expect(results[0].sources).toEqual(['graph']);
    expect(results[0].sourceScores?.graph).toBeGreaterThan(0);
    expect(results[0].sourceScores?.final).toBe(results[0].score);
    expect(results[0].reasons).toContain('dependency graph traversal');
  });

  it('falls back to vector and text sources when structural lookup fails', async () => {
    const chunks = [
      makeChunk('vector-match', 'src/auth/session.ts', 900),
      makeChunk('text-match', 'src/auth/login.ts', 900),
    ];
    const storage = {
      ...makeStorage(chunks, {}, {}),
      searchByStructure: () => {
        throw new Error('code structure index unavailable');
      },
      searchByVector: () => [{ chunkId: 'vector-match', score: 0.95 }],
      searchByText: () => [{ chunkId: 'text-match', score: 4 }],
      searchByLexical: () => [{ chunkId: 'text-match', score: 3 }],
    };
    const retriever = new HybridRetriever(storage as any, new ReliableEmbeddingProvider());

    const results = await retriever.retrieve('authentication login flow', {
      strategy: 'structural',
      topK: 5,
    });

    expect(results.map((result) => result.chunkId)).toEqual(['vector-match', 'text-match']);
    expect(results[0].sourceScores?.structural).toBe(0);
    expect(results[0].reasons).toContain(
      'structural retrieval unavailable: code structure index unavailable'
    );
  });

  it('keeps deterministic structural retrieval usable when structural lookup fails', async () => {
    const chunks = [
      makeChunk('lexical-match', 'src/auth/login.ts', 900),
      makeChunk('unrelated', 'src/cache/store.ts', 900),
    ];
    const storage = {
      ...makeStorage(chunks, {
        'lexical-match': 12,
      }, {}),
      searchByStructure: () => {
        throw new Error('code structure index unavailable');
      },
    };
    const retriever = new HybridRetriever(storage as any, new DeterministicEmbeddingProvider());

    const results = await retriever.retrieve('authentication login flow', {
      strategy: 'structural',
      topK: 5,
    });

    expect(results[0].chunkId).toBe('lexical-match');
    expect(results[0].sourceScores?.fts).toBeGreaterThan(0);
    expect(results[0].reasons).toContain(
      'structural retrieval unavailable: code structure index unavailable'
    );
  });

  it.each(['available', 'unsupported'])('batches structural fields when ordered aggregates are %s', async support => {
    const chunks = [
      makeChunk('owner', 'src/domain/target.ts', 900),
      makeChunk('reference', 'src/domain/caller.ts', 900),
      makeChunk('noise', 'src/domain/noise.ts', 900),
    ];
    const baseStorage = makeStorage(
      chunks,
      {},
      {
        owner: ['TargetSymbol'],
      },
      {
        reference: ['TargetSymbol'],
      }
    );
    const storage = {
      ...baseStorage,
      getCodeSymbols: vi.fn(baseStorage.getCodeSymbols),
      getCodeReferences: vi.fn(baseStorage.getCodeReferences),
      getAllCodeSymbols: vi.fn(baseStorage.getAllCodeSymbols),
      getAllCodeReferences: vi.fn(baseStorage.getAllCodeReferences),
      referenceTargetsByChunk: vi.fn(() => {
        if (support === 'unsupported') throw new Error('Unsupported aggregate');
        return new Map([['reference', ['TargetSymbol', 'TargetSymbol']]]);
      }),
    };
    const retriever = new HybridRetriever(storage as any, new DeterministicEmbeddingProvider());

    const results = await retriever.retrieve('where is TargetSymbol defined', {
      strategy: 'structural',
      topK: 5,
    });

    expect(storage.getAllCodeSymbols).toHaveBeenCalledTimes(1);
    expect(storage.referenceTargetsByChunk).toHaveBeenCalledTimes(1);
    expect(storage.getAllCodeReferences).toHaveBeenCalledTimes(support === 'available' ? 0 : 1);
    expect(storage.getCodeSymbols).not.toHaveBeenCalled();
    expect(storage.getCodeReferences).not.toHaveBeenCalled();
    expect(results.map((result) => result.chunkId)).toEqual(['owner', 'reference']);
    expect(results[0].reasons).toContain('sparse exact identifier symbol: TargetSymbol');
    expect(results[1].reasons).toContain('sparse exact identifier reference: TargetSymbol');
  });

  it('falls back to vector results when hybrid text sources fail', async () => {
    const chunks = [
      makeChunk('vector-match', 'src/auth/session.ts', 900),
    ];
    const storage = {
      ...makeStorage(chunks, {}, {}),
      searchByVector: () => [{ chunkId: 'vector-match', score: 0.95 }],
      searchByText: () => {
        throw new Error('fts table unavailable');
      },
      searchByLexical: () => {
        throw new Error('lexical scan unavailable');
      },
    };
    const retriever = new HybridRetriever(storage as any, new ReliableEmbeddingProvider());

    const results = await retriever.retrieve('authentication login flow', {
      strategy: 'hybrid',
      topK: 5,
    });

    expect(results[0].chunkId).toBe('vector-match');
    expect(results[0].sources).toEqual(['vector']);
    expect(results[0].sourceScores?.fts).toBe(0);
    expect(results[0].reasons).toContain('full-text retrieval unavailable: fts table unavailable');
    expect(results[0].reasons).toContain('lexical retrieval unavailable: lexical scan unavailable');
  });

  it('throws text retrieval errors when text is the only requested source', async () => {
    const chunks = [
      makeChunk('text-match', 'src/auth/login.ts', 900),
    ];
    const storage = {
      ...makeStorage(chunks, {}, {}),
      searchByText: () => {
        throw new Error('fts table unavailable');
      },
      searchByLexical: () => {
        throw new Error('lexical scan unavailable');
      },
    };
    const retriever = new HybridRetriever(storage as any, new ReliableEmbeddingProvider());

    await expect(retriever.retrieve('authentication login flow', {
      strategy: 'text',
      topK: 5,
    })).rejects.toThrow('fts table unavailable');
  });

  it('keeps hybrid retrieval results when supplemental graph expansion fails', async () => {
    const chunks = [
      makeChunk('seed', 'src/core/retriever.ts', 900),
    ];
    const storage = {
      ...makeStorage(chunks, {}, {}),
      getDependencies: () => {
        throw new Error('dependency table unavailable');
      },
      searchByVector: () => [{ chunkId: 'seed', score: 0.9 }],
      searchByText: () => [{ chunkId: 'seed', score: 4 }],
      searchByLexical: () => [],
    };
    const retriever = new HybridRetriever(storage as any, new ReliableEmbeddingProvider());

    const results = await retriever.retrieve('retrieve budget dependencies', {
      strategy: 'hybrid',
      maxHops: 1,
      topK: 10,
    });

    expect(results.map((result) => result.chunkId)).toEqual(['seed']);
    expect(results[0].sourceScores?.graph).toBe(0);
    expect(results[0].reasons).toContain(
      'graph retrieval unavailable: dependency table unavailable'
    );
  });

  // NOTE: Four tests were removed here. They asserted that generic English
  // queries ("batch delete...", "embedding providers", "reranking step /
  // cross-encoder", "auth 401 login flow") promoted this repository's own
  // modules (repository.ts, EmbeddingProvider, RerankerProvider, scorer/router).
  // That behavior only existed because of hardcoded TERM_EXPANSIONS /
  // PHRASE_EXPANSIONS tables that mapped generic words to this repo's symbols —
  // i.e. train-on-test contamination. The tables were deleted; corpus-derived
  // expansion validated against a FOREIGN fixture corpus has since landed.
  // Budget behavior these tests also touched is covered by tests/budget.test.ts.
  it('treats single capitalized explain terms as exact symbol targets', async () => {
    const chunks = [
      makeChunk('platforms', 'src/delia/platforms.py', 800),
      makeChunk('dependencies', 'src/delia/delialsp/dependencies.py', 1_200),
    ];
    const storage = makeStorage(
      chunks,
      {
        platforms: 16,
        dependencies: 2,
      },
      {
        dependencies: [{ name: 'Platform', kind: 'enum' }],
      }
    );
    const retriever = new HybridRetriever(storage as any, new DeterministicEmbeddingProvider());

    const results = await retriever.retrieve('what does Platform do', {
      strategy: 'structural',
      topK: 10,
    });
    const rankedIds = results.map((result) => result.chunkId);

    expect(rankedIds.indexOf('dependencies')).toBeLessThan(rankedIds.indexOf('platforms'));
    expect(results.find((result) => result.chunkId === 'dependencies')?.reasons).toContain(
      'sparse exact identifier case match: Platform'
    );
  });

  it('prefers lowercase function symbols over uppercase HTTP handlers for lowercase debug subjects', async () => {
    const chunks = [
      makeChunk('client-api', 'factory-ui/client/src/lib/api.ts', 700),
      makeChunk('incident-route', 'factory-ui/server/src/routes/incidents.ts', 900),
      makeChunk('db', 'supervisor/src/db.ts', 1_000),
    ];
    const storage = makeStorage(
      chunks,
      {
        'incident-route': 18,
        db: 14,
        'client-api': 2,
      },
      {
        'client-api': ['patch'],
        'incident-route': ['PATCH'],
      }
    );
    const retriever = new HybridRetriever(storage as any, new DeterministicEmbeddingProvider());

    const results = await retriever.retrieve('patch is returning wrong values', {
      strategy: 'structural',
      topK: 10,
    });
    const rankedIds = results.map((result) => result.chunkId);

    expect(rankedIds.indexOf('client-api')).toBeLessThan(rankedIds.indexOf('incident-route'));
    expect(results.find((result) => result.chunkId === 'client-api')?.reasons).toContain(
      'sparse exact identifier case match: patch'
    );
  });
});
