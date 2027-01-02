import type {
  CodeReference,
  ContextChunk,
  EmbeddingProvider,
  EmbeddingQuality,
  RerankerProvider,
  RetrievalMode,
  RetrievalStrategy,
  StructuralQuery,
  StructuralSearchResult,
} from '../types/index.js';
import type { SearchSymbol, SQLiteRepository } from '../storage/repository.js';
import { parseStructuralQuery } from './query-planner.js';
import { normalizeSymbolName, recoverJsDefinition, splitIdentifier } from '../providers/structural-indexer.js';

export type { RetrievalMode } from '../types/index.js';

export interface RetrievalResult {
  chunkId: string;
  score: number;
  sources: RetrievalSource[];
  sourceScores?: {
    structural: number;
    vector: number;
    fts: number;
    graph: number;
    dependency: number;
    final: number;
  };
  reasons: string[];
}

export type RetrievalSource = 'structural' | 'vector' | 'fts' | 'graph' | 'dependency';
export type RetrievalSourceScores = NonNullable<RetrievalResult['sourceScores']>;

export interface RetrievalOptions {
  topK?: number;
  returnLimit?: number;
  maxHops?: number;
  strategy?: RetrievalStrategy;
  mode?: RetrievalMode;
}

const SOURCE_SCORE_FIELDS: Array<keyof RetrievalSourceScores> = [
  'structural',
  'vector',
  'fts',
  'graph',
  'dependency',
  'final',
];

export function formatSourceScoreBreakdown(sourceScores: RetrievalSourceScores): string {
  return `scores ${SOURCE_SCORE_FIELDS
    .map((field) => `${field}=${sourceScores[field].toFixed(3)}`)
    .join(' ')}`;
}

/** Maximum candidates to send to the reranker (avoids unnecessary work) */
const RERANKER_MAX_CANDIDATES = 20;

/**
 * Single source of truth for embedding quality. Prefers the provider's declared
 * `quality` tier; falls back to a constructor-name check for older providers and
 * test mocks. Replaces the brittle `constructor.name` check that broke under
 * minification and disagreed with the env-var path in the query planner.
 */
function inferEmbeddingQuality(provider: EmbeddingProvider): EmbeddingQuality {
  if (provider.quality) return provider.quality;
  return provider.constructor?.name === 'DeterministicEmbeddingProvider'
    ? 'deterministic'
    : 'local';
}

export class HybridRetriever {
  private reranker: RerankerProvider | null;
  private vectorReliable: boolean;

  constructor(
    private storage: SQLiteRepository,
    private embeddingProvider: EmbeddingProvider,
    reranker?: RerankerProvider | null,
    private embeddingModel?: string
  ) {
    this.reranker = reranker ?? null;
    this.vectorReliable = inferEmbeddingQuality(embeddingProvider) !== 'deterministic';
  }

  async retrieve(query: string, options: RetrievalOptions = {}): Promise<RetrievalResult[]> {
    return (await this.retrieveSnapshot(query, options)).retrieval;
  }

  /** @internal Capture the shortlisted sources while their scores are still current.
   * Embedding and reranking can yield to a writer. Never hold a transaction across either. */
  async retrieveSnapshot(
    query: string,
    options: RetrievalOptions,
    include?: 'sources' | 'pack',
    includeDefinition = false,
  ) {
    const { topK = 50, strategy = 'hybrid' } = options;
    // A word inside a longer request may be a caller, import or example.
    const symbolName = includeDefinition || this.reranker
      ? /^(["'`]?)([A-Za-z_$][\w$]*)\1$/.exec(query.trim())?.[2]
      : undefined;
    const snapshot = <T>(work: (revision?: object) => T) =>
      typeof this.storage.withRetrievalSnapshot === 'function' ? this.storage.withRetrievalSnapshot(work) : work();
    const load = (ids: string[]) => {
      const rows = include ? this.storage.getSelectedChunks(ids) : [];
      const chunks = new Map(rows.map(chunk => [chunk.id, chunk]));
      const hotIds = include === 'pack' ? this.storage.hotChunkIds(ids) : new Set<string>();
      const definition = includeDefinition && symbolName && rows.length
        ? this.directDefinition(symbolName, rows)
        : undefined;
      return { chunks, hotIds, definition };
    };

    if (strategy === 'structural' && !this.vectorReliable) {
      return snapshot(revision => {
        const retrieval = this.retrieveDeterministicStructural(query, topK, revision);
        return { retrieval, ...load(retrieval.map(r => r.chunkId)) };
      });
    }

    const maxHops = options.maxHops ?? (strategy === 'graph' ? 1 : 0);
    let vector: number[] | { error: unknown } | undefined;
    if (strategy === 'hybrid' || strategy === 'vector' || strategy === 'structural') {
      try {
        vector = await this.embeddingProvider.embed(query);
      } catch (error) {
        vector = { error };
      }
    }
    const retrievalWarnings: string[] = [];
    const { sorted, documents, chunks, hotIds, definition } = snapshot(() => {
      const sorted = this.fuse(query, { topK, strategy, maxHops }, vector, retrievalWarnings);
      const selected = load(sorted.map(([id]) => id));
      const documents = this.reranker ? sorted.slice(0, RERANKER_MAX_CANDIDATES).map(([id]) => {
        const chunk = include ? selected.chunks.get(id) : this.storage.getChunk(id);
        return chunk ? `${chunk.path ?? ''}\n${chunk.text}` : '';
      }) : [];
      return { sorted, documents, ...selected };
    });

    let reranked = sorted;
    if (this.reranker && documents.length > 0) {
      const candidates = sorted.slice(0, documents.length);
      try {
        const rerankResults = await this.reranker.rerank(query, documents);

        // Build a reranker score lookup and re-sort candidates
        const rerankScoreMap = new Map<number, { score: number; reason: string }>();
        for (const r of rerankResults) {
          if (Number.isFinite(r.index) && Number.isFinite(r.score)) {
            rerankScoreMap.set(r.index, { score: r.score, reason: r.reason });
          }
        }

        const rerankedCandidates = candidates.map(([chunkId, data], idx) => {
          const rerank = rerankScoreMap.get(idx);
          const rerankerScore = rerank?.score ?? 0;
          // Both boosts are rescaled to the RRF magnitude (data.fusedScore is a
          // sum of weight/(RRF_K+rank) terms, typically O(0.0x)). The reranker
          // score is normally in [0,1]; multiplying by ~3 top-rank contributions
          // lets a confident reranker move a chunk a few ranks. An exact
          // structural match adds ~2 top-rank contributions on top.
          // Typed exact-match flag (uncapped) replaces reason-string prefix matching,
          // so the exact-identifier boost survives a structural-indexer reason reword
          // or the 6/8-entry reason cap.
          const exactStructuralBoost = rerank && (data.pathExact || (symbolName && data.symbolExact))
            ? RRF_TOP_CONTRIBUTION * 2 : 0;
          const rerankReasons = [];
          if (rerank) rerankReasons.push(`reranker ${rerank.reason}: ${rerankerScore.toFixed(3)}`);
          if (exactStructuralBoost > 0) {
            rerankReasons.push(`rerank exact structural boost: ${exactStructuralBoost.toFixed(3)}`);
          }
          return {
            chunkId,
            data,
            combinedScore: data.fusedScore + exactStructuralBoost + rerankerScore * RRF_TOP_CONTRIBUTION * 3,
            rerankReasons,
          };
        });
        rerankedCandidates.sort((a, b) => b.combinedScore - a.combinedScore);

        reranked = [
          ...rerankedCandidates.map(({ chunkId, data, combinedScore, rerankReasons }) => {
            data.finalScore = combinedScore;
            data.rerankReasons = rerankReasons;
            return [chunkId, data] as [string, typeof data];
          }),
          ...sorted.slice(candidates.length),
        ];
      } catch {
        // Reranker failure is non-fatal — fall back to RRF ordering
      }
    }

    // Build result objects with reasons
    const retrieval = reranked.map(([chunkId, data]) => {
      const reasons: string[] = [];
      const sources = [...data.sources] as RetrievalSource[];

      reasons.push(...data.reasons);
      reasons.push(...(data.rerankReasons ?? []));
      reasons.push(...retrievalWarnings);
      if (data.sources.has('dependency') && !data.reasons.some((reason) => reason.includes('reference'))) {
        reasons.push('direct dependency/reference boost');
      }

      const sourceScores = buildSourceScores(data);
      reasons.push(formatSourceScoreBreakdown(sourceScores));

      return { chunkId, score: sourceScores.final, sources, sourceScores, reasons };
    });
    return { retrieval, chunks, hotIds, definition };
  }

  /** @internal Only recover a missing signature after the ranking is fixed. */
  private directDefinition(name: string, rows: ContextChunk[]) {
    const ranges = this.storage.definitionRanges(name);
    if (ranges.length) return ranges.length === 1 ? ranges[0] : undefined;

    // A missing signature can be recovered from the source already in this
    // snapshot. Never assume a single shortlisted method is unique globally.
    if (name.length > 128 || !/[a-z0-9]/i.test(name)) return;
    if (!rows.some(c => c.type === 'code'
      && (c.language === 'typescript' || c.language === 'javascript') && c.text.includes(name))) return;
    const limit = Math.min(rows.length, 16);
    const ids = new Set(this.storage.mentionIds(name, limit + 1));
    if (ids.size > limit) return;
    const sources = rows.filter(c => ids.has(c.id));
    if (sources.length !== ids.size) return;
    return recoverJsDefinition(name, sources);
  }

  /** @internal Only synchronous database reads belong in the ranking snapshot. */
  private fuse(
    query: string,
    { topK, strategy, maxHops }: Required<Pick<RetrievalOptions, 'topK' | 'strategy' | 'maxHops'>>,
    vector: number[] | { error: unknown } | undefined,
    retrievalWarnings: string[],
  ): Array<[string, FusedCandidate]> {
    const fused = new Map<string, FusedCandidate>();
    const structuralQuery = parseStructuralQuery(query);
    const strongIdentifiers = buildStrongIdentifierSet(query, structuralQuery);
    const useStructural = strategy === 'structural';
    const useVector = vector !== undefined;
    const useFts = strategy === 'hybrid' || strategy === 'text' || strategy === 'structural';
    const useGraph = strategy === 'graph' || ((strategy === 'hybrid') && maxHops > 0);
    const fallbackSourcesAvailable = useStructural || useFts;
    const weights = getFusionWeights(strategy, this.vectorReliable);

    // Structural symbol/path/reference search
    if (useStructural) {
      try {
        const structuralResults = this.storage.searchByStructure(structuralQuery, Math.max(topK, 50));
        addSource(
          fused,
          'structural',
          structuralResults.map((result) => ({
            chunkId: result.chunkId,
            score: result.structuralScore,
            reasons: result.reasons,
            symbolExact: result.symbolExact,
            pathExact: result.pathExact,
          })),
          weights.structural
        );
        addSource(
          fused,
          'dependency',
          structuralResults
            .filter((result) => result.dependencyBoost > 0)
            .map((result) => ({
              chunkId: result.chunkId,
              score: result.dependencyBoost,
              reasons: result.reasons.filter((reason) => reason.includes('reference')),
            })),
          weights.dependency
        );
        applyStrongIdentifierStructuralBoost(fused, structuralResults, strongIdentifiers);
      } catch (err) {
        if (!useVector && !useFts) throw err;
        retrievalWarnings.push(`structural retrieval unavailable: ${errorMessage(err)}`);
      }
    }

    // Vector search
    if (useVector) {
      try {
        if ('error' in vector) throw vector.error;
        if (vector.length > 0) {
          const vectorResults = this.storage.searchByVector(vector, Math.max(topK, 50), this.embeddingModel);
          addSource(
            fused,
            'vector',
            vectorResults.map((result) => ({ ...result, reasons: ['vector similarity match'] })),
            weights.vector
          );
        }
      } catch (err) {
        if (!fallbackSourcesAvailable) throw err;
        retrievalWarnings.push(`vector retrieval unavailable: ${errorMessage(err)}`);
      }
    }

    // Full-text search
    if (useFts) {
      const textResults = searchTextSources(this.storage, query, Math.max(topK, 50), retrievalWarnings);
      if (textResults.failures > 0 && textResults.successes === 0 && !useStructural && !useVector) {
        throw textResults.firstError ?? new Error('text retrieval unavailable');
      }
      addSource(
        fused,
        'fts',
        textResults.results.map((result) => ({ ...result, reasons: ['keyword match (FTS5/BM25)'] })),
        weights.fts
      );
    }

    // Graph traversal from seed results
    if (useGraph && maxHops > 0 && fused.size > 0) {
      const seedIds = [...fused.entries()]
        .sort((a, b) => b[1].fusedScore - a[1].fusedScore)
        .slice(0, 10)
        .map(([chunkId]) => chunkId);
      try {
        const expanded = this.multiHopExpand(seedIds, maxHops, topK);
        addSource(
          fused,
          'graph',
          expanded.map((result) => ({ ...result, reasons: ['dependency graph traversal'] })),
          weights.graph
        );
      } catch (err) {
        if (strategy === 'graph') throw err;
        retrievalWarnings.push(`graph retrieval unavailable: ${errorMessage(err)}`);
      }
    }

    // Pure graph strategy without seeds — use all chunks
    if (strategy === 'graph' && maxHops > 0 && fused.size === 0) {
      const allChunks = this.storage.getAllChunks();
      if (allChunks.length > 0) {
        // For pure graph, start from recently routed chunks
        const recentChunks = allChunks.slice(-10);
        const expanded = this.multiHopExpand(
          recentChunks.map((c) => c.id),
          maxHops,
          topK
        );
        addSource(
          fused,
          'graph',
          expanded.map((result) => ({ ...result, reasons: ['dependency graph traversal'] })),
          weights.graph || 1
        );
      }
    }

    return [...fused.entries()]
      .sort((a, b) => b[1].fusedScore - a[1].fusedScore)
      .slice(0, topK);
  }

  private multiHopExpand(
    seedIds: string[],
    maxHops: number,
    maxChunks: number
  ): { chunkId: string; score: number }[] {
    const visited = new Set<string>(seedIds);
    let frontier = seedIds;
    const results: { chunkId: string; score: number }[] = [];

    for (let hop = 0; hop < maxHops; hop++) {
      const nextFrontier: string[] = [];
      for (const id of frontier) {
        const deps = this.storage.getDependencies(id);
        for (const dep of deps) {
          const other = dep.fromId === id ? dep.toId : dep.fromId;
          if (!visited.has(other) && results.length + nextFrontier.length < maxChunks) {
            nextFrontier.push(other);
            visited.add(other);
            results.push({ chunkId: other, score: 1 / (hop + 1) });
          }
        }
      }
      frontier = nextFrontier;
      if (frontier.length === 0) break;
    }

    return results;
  }

  private retrieveDeterministicStructural(query: string, topK: number, revision?: object): RetrievalResult[] {
    const structuralQuery = parseStructuralQuery(query);
    const retrievalWarnings: string[] = [];
    const strongIdentifiers = buildStrongIdentifierSet(query, structuralQuery);
    const strongIdentifierCases = buildStrongIdentifierCaseSet(query, structuralQuery);
    const fieldWarnings: string[] = [];
    const fields = prepareSparseFields(this.storage, fieldWarnings, revision);
    const sparseTerms = buildSparseStructuralTerms(structuralQuery, fields.stems);
    const pathIntentTerms = buildPathIntentTerms(structuralQuery, sparseTerms);
    const shouldScoreSparseFields = sparseTerms.length > 0 || strongIdentifiers.size > 0;
    const visitChunks = shouldScoreSparseFields
      || structuralQuery.tokens.length > 0 || structuralQuery.identifierParts.length > 0;
    let pathIntent: ReturnType<typeof scorePathIntent> | undefined;
    const sparseHits: { chunkId: string; score: number; reasons: string[] }[] = [];

    const visit = (chunk: SearchChunk, lower?: string) => {
      if (chunk.metadata?.split) return;
      // Adjacent parts of a split file share path tokens and intent.
      const path = chunk.path ?? '';
      if (pathIntent?.path !== path) pathIntent = scorePathIntent(path, pathIntentTerms);
      const sparseScore = shouldScoreSparseFields ? scoreSparseStructuralFields(
        chunk.text, sparseTerms, fields.forChunk(chunk.id), pathIntent, strongIdentifiers, strongIdentifierCases, lower
      ) : { score: 0, reasons: [] };
      const score = sparseScore.score + pathIntent.score;
      if (score > 0) {
        sparseHits.push({ chunkId: chunk.id, score, reasons: [...pathIntent.reasons, ...sparseScore.reasons] });
      }
    };

    let lexicalResults: { chunkId: string; score: number }[] = [];
    const limit = Math.max(topK, 50);
    let scanned = false;
    try {
      if (visitChunks && typeof this.storage.scanLexical === 'function') {
        lexicalResults = this.storage.scanLexical(query, limit, visit);
        scanned = true;
      } else {
        lexicalResults = typeof this.storage.searchByLexical === 'function'
          ? this.storage.searchByLexical(query, limit)
          : this.storage.searchByText(query, limit);
      }
    } catch (err) {
      // A cursor can fail partway through. The fallback scores every row.
      sparseHits.length = 0;
      pushUniqueWarning(retrievalWarnings, `text retrieval unavailable: ${errorMessage(err)}`);
    }

    let structuralResults: StructuralSearchResult[] = [];
    // Only an exact identifier or path can seed a candidate in this branch.
    // After a complete sparse scan, ordinary prose needs no second index
    // walk. Preserve independent lookup and warnings on the fallback path.
    if (!scanned || strongIdentifiers.size > 0 || structuralQuery.pathFragments.length > 0) {
      try {
        structuralResults = this.storage.searchByStructure(structuralQuery, limit);
      } catch (err) {
        pushUniqueWarning(retrievalWarnings, `structural retrieval unavailable: ${errorMessage(err)}`);
      }
    }
    if (visitChunks && !scanned) {
      for (const chunk of this.storage.getAllChunks()) visit(chunk);
    }
    retrievalWarnings.push(...fieldWarnings);

    // Preserve the stable tie order and reasons of lexical, exact, then
    // sparse candidates, even though the two text passes share a cursor.
    const candidates = new Map<string, FusedCandidate>();
    for (const result of lexicalResults) {
      const lexicalScore = scaleDeterministicLexicalScore(result.score);
      if (lexicalScore <= 0) continue;
      candidates.set(result.chunkId, {
        fusedScore: lexicalScore,
        sources: new Set<RetrievalSource>(['fts']),
        sourceScores: { fts: lexicalScore },
        reasons: ['lexical keyword/path match'],
      });
    }

    for (const result of structuralResults) {
      const exactIdentifier = result.reasons.some((reason) =>
        isExactIdentifierSeedReason(reason, strongIdentifiers)
      );
      const exactPath = structuralQuery.pathFragments.length > 0 && !!result.pathExact;
      const boost = exactIdentifier
        ? 12 + result.structuralScore
        : exactPath
          ? 10 + result.structuralScore
          : 0;
      if (boost <= 0) continue;
      const existing = candidates.get(result.chunkId) ?? {
        fusedScore: 0,
        sources: new Set<RetrievalSource>(),
        sourceScores: {},
        reasons: [],
      };
      existing.fusedScore += boost;
      existing.sources.add('structural');
      existing.sourceScores.structural = (existing.sourceScores.structural ?? 0) + boost;
      for (const reason of result.reasons) {
        if (!existing.reasons.includes(reason) && existing.reasons.length < 8) existing.reasons.push(reason);
      }
      candidates.set(result.chunkId, existing);
    }

    for (const { chunkId, score, reasons } of sparseHits) {
      const existing = candidates.get(chunkId) ?? {
        fusedScore: 0,
        sources: new Set<RetrievalSource>(),
        sourceScores: {},
        reasons: [],
      };
      existing.fusedScore += score;
      existing.sources.add('structural');
      existing.sourceScores.structural = (existing.sourceScores.structural ?? 0) + score;
      for (const reason of reasons) {
        if (!existing.reasons.includes(reason) && existing.reasons.length < 8) existing.reasons.push(reason);
      }
      candidates.set(chunkId, existing);
    }

    fields.publish();
    return [...candidates.entries()]
      .sort((a, b) => b[1].fusedScore - a[1].fusedScore)
      .slice(0, topK)
      .map(([chunkId, data]) => {
        const sourceScores = buildSourceScores(data);
        return {
          chunkId,
          score: sourceScores.final,
          sources: [...data.sources],
          sourceScores,
          reasons: [
            ...data.reasons,
            ...retrievalWarnings,
            formatSourceScoreBreakdown(sourceScores),
          ],
        };
      });
  }
}

interface StructuralDataCache {
  complete(): boolean;
  symbolsFor(chunkId: string): SearchSymbol[];
  referenceTargetsFor(chunkId: string): string[];
  allSymbols(): SearchSymbol[];
}

function createStructuralDataCache(
  storage: SQLiteRepository,
  warnings: string[]
): StructuralDataCache {
  const symbolCache = new Map<string, SearchSymbol[]>();
  let referenceCache = new Map<string, string[]>();
  let allSymbolsList: SearchSymbol[] = [];
  let symbolsBatched = false;
  let referencesBatched = false;
  let symbolBatchAttempted = false;
  let referenceBatchAttempted = false;
  let symbolLookupFailed = false;
  let referenceLookupFailed = false;

  const loadSymbolsBatch = () => {
    if (symbolBatchAttempted) return;
    symbolBatchAttempted = true;
    try {
      const symbols = typeof storage.searchSymbols === 'function'
        ? storage.searchSymbols()
        : storage.getAllCodeSymbols?.();
      if (symbols) {
        allSymbolsList = symbols;
        fillStructuralCache(symbolCache, symbols, (symbol) => symbol);
        symbolsBatched = true;
      }
    } catch {
      symbolsBatched = false;
    }
  };

  const loadReferencesBatch = () => {
    if (referenceBatchAttempted) return;
    referenceBatchAttempted = true;
    if (typeof storage.referenceTargetsByChunk === 'function') {
      try {
        referenceCache = storage.referenceTargetsByChunk();
        referencesBatched = true;
        return;
      } catch {
        // Older SQLite builds may lack ordered JSON aggregates. Fall back
        // to the full batch before trying individual chunks.
      }
    }
    try {
      const references = typeof storage.getAllCodeReferences === 'function'
        ? storage.getAllCodeReferences()
        : null;
      if (references) {
        fillStructuralCache(referenceCache, references, (reference) => reference.target);
        referencesBatched = true;
      }
    } catch {
      referencesBatched = false;
    }
  };

  return {
    complete: () => symbolsBatched && referencesBatched,
    symbolsFor(chunkId: string): SearchSymbol[] {
      loadSymbolsBatch();
      if (symbolsBatched) return symbolCache.get(chunkId) ?? [];
      if (symbolCache.has(chunkId)) return symbolCache.get(chunkId) ?? [];
      if (symbolLookupFailed) return [];
      const symbols = safeCodeSymbols(storage, chunkId, warnings);
      symbolCache.set(chunkId, symbols);
      if (symbols.length === 0 && warnings.some((warning) => warning.startsWith('code symbol lookup unavailable'))) {
        symbolLookupFailed = true;
      }
      return symbols;
    },
    referenceTargetsFor(chunkId: string): string[] {
      loadReferencesBatch();
      if (referencesBatched) return referenceCache.get(chunkId) ?? [];
      if (referenceCache.has(chunkId)) return referenceCache.get(chunkId) ?? [];
      if (referenceLookupFailed) return [];
      const references = safeCodeReferences(storage, chunkId, warnings).map(r => r.target);
      referenceCache.set(chunkId, references);
      if (references.length === 0 && warnings.some((warning) => warning.startsWith('code reference lookup unavailable'))) {
        referenceLookupFailed = true;
      }
      return references;
    },
    allSymbols(): SearchSymbol[] {
      loadSymbolsBatch();
      return allSymbolsList;
    },
  };
}

function fillStructuralCache<T extends { chunkId?: string }, V>(
  cache: Map<string, V[]>,
  items: T[],
  project: (item: T) => V
): void {
  for (const item of items) {
    const { chunkId } = item;
    if (!chunkId) continue;
    const existing = cache.get(chunkId);
    if (existing) {
      existing.push(project(item));
    } else {
      cache.set(chunkId, [project(item)]);
    }
  }
}

function buildSourceScores(data: FusedCandidate): RetrievalSourceScores {
  return {
    structural: data.sourceScores.structural ?? 0,
    vector: data.sourceScores.vector ?? 0,
    fts: data.sourceScores.fts ?? 0,
    graph: data.sourceScores.graph ?? 0,
    dependency: data.sourceScores.dependency ?? 0,
    final: data.finalScore ?? data.fusedScore,
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function pushUniqueWarning(warnings: string[], warning: string): void {
  if (!warnings.includes(warning)) warnings.push(warning);
}

function safeCodeSymbols(
  storage: SQLiteRepository,
  chunkId: string,
  warnings: string[]
): SearchSymbol[] {
  try {
    return storage.getCodeSymbols(chunkId);
  } catch (err) {
    pushUniqueWarning(warnings, `code symbol lookup unavailable: ${errorMessage(err)}`);
    return [];
  }
}

function safeCodeReferences(
  storage: SQLiteRepository,
  chunkId: string,
  warnings: string[]
): CodeReference[] {
  try {
    return storage.getCodeReferences(chunkId);
  } catch (err) {
    pushUniqueWarning(warnings, `code reference lookup unavailable: ${errorMessage(err)}`);
    return [];
  }
}

function searchTextSources(
  storage: SQLiteRepository,
  query: string,
  topK: number,
  warnings: string[]
): {
  results: { chunkId: string; score: number }[];
  successes: number;
  failures: number;
  firstError?: unknown;
} {
  const resultSets: Array<{ chunkId: string; score: number }[]> = [];
  let successes = 0;
  let failures = 0;
  let firstError: unknown;

  const run = (source: 'full-text' | 'lexical', search: () => { chunkId: string; score: number }[]) => {
    try {
      resultSets.push(search());
      successes++;
    } catch (err) {
      failures++;
      firstError ??= err;
      pushUniqueWarning(warnings, `${source} retrieval unavailable: ${errorMessage(err)}`);
    }
  };

  run('full-text', () => storage.searchByText(query, topK));
  if (typeof storage.searchByLexical === 'function') {
    run('lexical', () => storage.searchByLexical(query, topK));
  }

  return {
    results: mergeRawResults(resultSets),
    successes,
    failures,
    firstError,
  };
}

interface SourceResult extends Pick<StructuralSearchResult, 'symbolExact' | 'pathExact'> {
  chunkId: string;
  score: number;
  reasons: string[];
}

interface FusedCandidate {
  fusedScore: number;
  finalScore?: number;
  sources: Set<RetrievalSource>;
  sourceScores: Partial<Record<RetrievalSource, number>>;
  reasons: string[];
  rerankReasons?: string[];
  symbolExact?: boolean;
  pathExact?: boolean;
}

const STRONG_IDENTIFIER_STOP_WORDS = new Set([
  'contain',
  'contains',
  'defined',
  'definition',
  'file',
  'files',
  'find',
  'grep',
  'locate',
  'show',
  'where',
  'which',
]);

function buildStrongIdentifierSet(query: string, structuralQuery: StructuralQuery): Set<string> {
  return new Set(
    buildStrongIdentifierCandidates(query, structuralQuery)
      .map((identifier) => normalizeStrongIdentifier(identifier))
      .filter((identifier) => identifier.length > 0)
  );
}

function buildStrongIdentifierCaseSet(query: string, structuralQuery: StructuralQuery): Set<string> {
  return new Set(buildStrongIdentifierCandidates(query, structuralQuery));
}

function buildStrongIdentifierCandidates(query: string, structuralQuery: StructuralQuery): string[] {
  const lowercaseExactCue = /\b(find|where|locate|show|contains|defined|grep|which\s+file)\b/i.test(query);
  const explainSymbolCue = /\b(?:what\s+does|what\s+do|explain|describe|implementation|how\s+does|how\s+do)\b/i.test(query);
  const behaviorSubjectIdentifiers = new Set(
    [...query.matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]*)\s+(?:is|are)\s+(?:returning|giving|producing)\s+(?:wrong|bad|incorrect|unexpected)\s+values?\b/gi)]
      .map((match) => match[1])
  );

  return structuralQuery.identifiers
    .filter((identifier) => !STRONG_IDENTIFIER_STOP_WORDS.has(identifier.toLowerCase()))
    .filter((identifier) =>
      /[a-z0-9][A-Z]/.test(identifier) ||
      identifier.includes('_') ||
      /^[A-Z]{2,}$/.test(identifier) ||
      /^[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*$/.test(identifier) ||
      (explainSymbolCue && /^[A-Z][A-Za-z0-9_$]{2,}$/.test(identifier)) ||
      (behaviorSubjectIdentifiers.has(identifier) && /^[a-z][a-z0-9_$]{2,}$/.test(identifier)) ||
      (lowercaseExactCue && /^[a-z][a-z0-9_$]{4,}$/.test(identifier)) ||
      (lowercaseExactCue && /[A-Z]/.test(identifier) && /^[A-Za-z][A-Za-z0-9_$]{4,}$/.test(identifier))
    );
}

function applyStrongIdentifierStructuralBoost(
  fused: Map<string, FusedCandidate>,
  structuralResults: StructuralSearchResult[],
  strongIdentifiers: Set<string>
): void {
  if (strongIdentifiers.size === 0 || structuralResults.length === 0) return;

  for (const result of structuralResults) {
    const symbolMatches = new Set<string>();
    const referenceMatches = new Set<string>();
    for (const reason of result.reasons) {
      const symbol = extractReasonValueFromPrefixes(reason, [
        'symbol exact match: ',
        'symbol strong exact match: ',
      ]);
      if (symbol && strongIdentifiers.has(normalizeStrongIdentifier(symbol))) {
        symbolMatches.add(symbol);
      }
      const reference = extractReasonValueFromPrefixes(reason, [
        'direct reference exact match: ',
        'direct reference strong exact match: ',
      ]);
      if (reference && strongIdentifiers.has(normalizeStrongIdentifier(reference))) {
        referenceMatches.add(reference);
      }
    }

    const candidate = fused.get(result.chunkId);
    if (!candidate) continue;

    // Rescaled to the RRF magnitude. The previous raw values (~1.25) were on the
    // old min-max scale and would dwarf RRF contributions (~0.016 at rank 1). An
    // exact symbol match is now worth ~3 top-rank RRF contributions plus a small
    // per-match increment; a direct reference match adds ~1 top-rank contribution.
    // This meaningfully promotes exact matches without overwhelming the agreement
    // signal of several sources independently ranking a chunk highly.
    const symbolBoost = symbolMatches.size > 0
      ? RRF_TOP_CONTRIBUTION * (3 + Math.min(1, symbolMatches.size * 0.3))
      : 0;
    const referenceBoost = referenceMatches.size > 0 ? RRF_TOP_CONTRIBUTION * 1 : 0;
    const exactIdentifierBoost = symbolBoost + referenceBoost;
    if (exactIdentifierBoost <= 0) continue;

    candidate.fusedScore += exactIdentifierBoost;
    candidate.sources.add('structural');
    candidate.sourceScores.structural = (candidate.sourceScores.structural ?? 0) + exactIdentifierBoost;
    if (candidate.reasons.length < 8) {
      const matched = [
        ...[...symbolMatches].map((name) => `symbol:${name}`),
        ...[...referenceMatches].map((name) => `reference:${name}`),
      ].slice(0, 2);
      candidate.reasons.push(`exact identifier boost: ${matched.join(', ')}`);
    }
  }
}

function extractReasonValue(reason: string, prefix: string): string | null {
  if (!reason.startsWith(prefix)) return null;
  const value = reason.slice(prefix.length).trim();
  return value.length > 0 ? value : null;
}

function extractReasonValueFromPrefixes(reason: string, prefixes: string[]): string | null {
  for (const prefix of prefixes) {
    const value = extractReasonValue(reason, prefix);
    if (value) return value;
  }
  return null;
}

function isExactIdentifierSeedReason(reason: string, strongIdentifiers: Set<string>): boolean {
  if (strongIdentifiers.size === 0) return false;
  const value = extractReasonValueFromPrefixes(reason, [
    'symbol exact match: ',
    'direct reference exact match: ',
  ]);
  return value !== null && strongIdentifiers.has(normalizeStrongIdentifier(value));
}

function normalizeStrongIdentifier(identifier: string): string {
  return identifier.toLowerCase().replace(/[^a-z0-9_$]/g, '');
}

/**
 * Benchmark-only fusion calibration hooks. Both are null in production, so the
 * hot path is unchanged; they exist so the WS0.3 fusion-sweep harness
 * (`benchmarks/fusion-sweep.ts`) can vary the fusion weights and the vector
 * relevance floor in-process — without re-embedding the corpus per config.
 * Keyed by `${strategy}:${vectorReliable ? 'reliable' : 'deterministic'}`.
 */
let fusionWeightsOverride: Map<string, Record<RetrievalSource, number>> | null = null;
let vectorFloorOverride: number | null = null;

export function setFusionWeightsOverride(
  override: Record<string, Record<RetrievalSource, number>> | null
): void {
  fusionWeightsOverride = override ? new Map(Object.entries(override)) : null;
}

export function setVectorFloorOverride(floor: number | null): void {
  vectorFloorOverride = floor;
}

function getFusionWeights(strategy: RetrievalStrategy, vectorReliable: boolean): Record<RetrievalSource, number> {
  if (fusionWeightsOverride) {
    const override = fusionWeightsOverride.get(`${strategy}:${vectorReliable ? 'reliable' : 'deterministic'}`);
    if (override) return override;
  }
  if (strategy === 'structural') {
    // WS0.3 fusion calibration (commit-derived GPU sweep, benchmarks/fusion-sweep.ts).
    // When the vector arm is a real code-embedding model the previous
    // structural-heavy weights (0.58/0.24/0.15) UNDER-used the now-strong vector
    // signal and the fused result fell BELOW max(vector, fts). Trusting vector and
    // fts equally and highly — with the structural arm demoted to a light booster
    // (the exact-identifier boost still fires regardless of this weight) — fixes
    // that: on django (vector≈fts) fused R@10 0.733→~0.87 (now > fts), on
    // typescript (fts-dominant, weaker vector) 0.581→~0.69 (≈ fts, no longer below
    // the broken default). Selected as the robust cross-repo config on a
    // calibration split, holdout-validated. See benchmarks/COMMIT-DERIVED-FINDINGS.md.
    return vectorReliable
      ? { structural: 0.2, vector: 0.7, fts: 0.7, dependency: 0.03, graph: 0 }
      : { structural: 0.09, vector: 0, fts: 0.88, dependency: 0.03, graph: 0 };
  }
  if (strategy === 'vector') {
    return { structural: 0, vector: 1, fts: 0, dependency: 0, graph: 0 };
  }
  if (strategy === 'text') {
    return { structural: 0, vector: 0, fts: 1, dependency: 0, graph: 0 };
  }
  if (strategy === 'graph') {
    return { structural: 0, vector: 0, fts: 0, dependency: 0, graph: 1 };
  }
  return { structural: 0, vector: 0.55, fts: 0.4, dependency: 0, graph: 0.05 };
}

/**
 * Reciprocal Rank Fusion constant. A chunk at 1-based rank `r` in a source
 * contributes `weight / (RRF_K + r)`. k=60 is the canonical default from
 * Cormack et al. (2009); it dampens the gap between top ranks without letting
 * any single source dominate.
 */
const RRF_K = 60;

/** Top-rank (rank 1) RRF contribution at unit weight: 1 / (RRF_K + 1). */
const RRF_TOP_CONTRIBUTION = 1 / (RRF_K + 1);

/**
 * Absolute relevance floor for vector (cosine) results. Cosine similarities
 * below this are treated as noise and dropped before ranking, so a source with
 * no genuinely-relevant hit contributes nothing and retrieval can return [].
 */
const VECTOR_RELEVANCE_FLOOR = 0.2;

/**
 * Reciprocal Rank Fusion. Replaces the previous weighted min-max sum, which was
 * not scale-free: a source whose raw scores happened to span a wider range
 * dominated regardless of agreement. RRF is rank-based — only the order of each
 * source's results matters — so heterogeneous score scales (cosine ~0..1, BM25
 * negative log-odds, structural integers) become commensurate.
 *
 * For each source the results are sorted by score descending; the chunk at
 * 1-based rank `r` contributes `weight / (RRF_K + r)` to its fused score, and
 * contributions accumulate across sources. The per-source breakdown in
 * `sourceScores[source]` stores that RRF contribution (not the raw score).
 *
 * An absolute relevance floor is applied per source BEFORE ranking:
 *   - vector: drop cosine scores < VECTOR_RELEVANCE_FLOOR
 *   - structural / dependency: drop scores <= 0
 *   - fts / graph: kept as-is (presence is already a relevance signal)
 */
function addSource(
  fused: Map<string, FusedCandidate>,
  source: RetrievalSource,
  results: SourceResult[],
  weight: number
): void {
  if (weight <= 0 || results.length === 0) return;
  const ranked = rankSourceResults(source, results);
  for (let i = 0; i < ranked.length; i++) {
    const result = ranked[i];
    const rank = i + 1; // 1-based rank within this source
    const contribution = weight / (RRF_K + rank);
    if (contribution <= 0) continue;
    const existing = fused.get(result.chunkId) ?? {
      fusedScore: 0,
      sources: new Set<RetrievalSource>(),
      sourceScores: {},
      reasons: [],
    };
    existing.fusedScore += contribution;
    existing.sources.add(source);
    existing.sourceScores[source] = (existing.sourceScores[source] ?? 0) + contribution;
    // Reranking uses the typed matches from accepted structural hits, even
    // when their explanations exceed the per-source or fused reason limit.
    if (source === 'structural') {
      if (result.symbolExact) existing.symbolExact = true;
      if (result.pathExact) existing.pathExact = true;
    }
    for (const reason of result.reasons) {
      if (reason && !existing.reasons.includes(reason) && existing.reasons.length < 8) {
        existing.reasons.push(reason);
      }
    }
    fused.set(result.chunkId, existing);
  }
}

/**
 * Sort a source's results by score descending and apply that source's absolute
 * relevance floor. Returns the surviving results in rank order (rank = index+1).
 */
function rankSourceResults(source: RetrievalSource, results: SourceResult[]): SourceResult[] {
  return [...results]
    .filter((result) => Number.isFinite(result.score) && passesRelevanceFloor(source, result.score))
    .sort((a, b) => b.score - a.score);
}

function passesRelevanceFloor(source: RetrievalSource, score: number): boolean {
  if (source === 'vector') return score >= (vectorFloorOverride ?? VECTOR_RELEVANCE_FLOOR);
  if (source === 'structural' || source === 'dependency') return score > 0;
  // fts / graph: presence is the signal — keep as-is.
  return true;
}

function scaleDeterministicLexicalScore(score: number): number {
  if (!Number.isFinite(score) || score <= 0) return 0;
  return Math.min(8, Math.log1p(score) * 1.8);
}

interface SparseStructuralTerm {
  term: string;
  weight: number;
  origin: string;
}

const SPARSE_STOP_WORDS = new Set([
  'add', 'new', 'fix', 'how', 'why', 'what', 'where', 'when', 'does', 'using',
  'uses', 'use', 'support', 'supports', 'should', 'currently', 'actually',
  'properly', 'different', 'causing', 'flow', 'logic', 'large', 'files',
]);

const PATH_INTENT_STOP_WORDS = new Set([
  ...SPARSE_STOP_WORDS,
  'context',
  'count',
  'file',
  'files',
  'information',
  'show',
  'statistics',
  'total',
  'type',
  'types',
]);

/** Max corpus identifiers added per query term during corpus-derived expansion. */
const CORPUS_EXPANSION_PER_TERM = 6;

// Most stems have only one spelling. Allocate an ordered set only when a
// second spelling appears. The first six alternatives affect ranking.
type StemIndex = Map<string, string | Set<string>>;

/**
 * Build a stem -> {corpus identifiers with that stem} index from the indexed
 * code symbols. This is the principled, repository-agnostic replacement for the
 * deleted hand-coded TERM_EXPANSIONS table: expansion targets are the symbols
 * that actually exist in THIS corpus, so the mechanism generalizes to any repo
 * instead of only matching this project's own names.
 */
function buildCorpusStemIndex(symbols: SearchSymbol[]): StemIndex {
  const index: StemIndex = new Map();
  const addVocab = (raw: string) => {
    const term = normalizeSymbolName(raw);
    if (term.length <= 2 || SPARSE_STOP_WORDS.has(term)) return;
    const stem = stemNormalizedTerm(term);
    if (stem.length < 3) return;
    const related = index.get(stem);
    if (!related) index.set(stem, term);
    else if (typeof related !== 'string') related.add(term);
    else if (related !== term) index.set(stem, new Set([related, term]));
  };
  // A duplicate contributes the same terms in the same order.
  const seen = new Set<string>();
  for (const symbol of symbols) {
    if (seen.has(symbol.name)) continue;
    seen.add(symbol.name);
    addVocab(symbol.name);
    for (const part of splitIdentifier(symbol.name)) addVocab(part);
  }
  return index;
}

// Sparse structural terms are derived from the query (tokens, identifiers,
// split-identifier parts, conservative stems) and OPTIONALLY expanded against a
// vocabulary derived from the indexed corpus itself. The earlier hand-coded
// TERM_EXPANSIONS / PHRASE_EXPANSIONS tables mapped generic words to THIS repo's
// own symbols (train-on-test contamination); corpusStemIndex generalizes by
// expanding a query term to the real corpus identifiers that share its stem
// (e.g. "scoring" -> corpus symbols "scorer"/"score"), whatever repo is indexed.
function buildSparseStructuralTerms(
  structuralQuery: StructuralQuery,
  corpusStemIndex?: StemIndex
): SparseStructuralTerm[] {
  const terms = new Map<string, SparseStructuralTerm>();
  const add = (value: string, weight: number, origin: string) => {
    const term = normalizeSymbolName(value);
    if (term.length <= 1 || SPARSE_STOP_WORDS.has(term)) return;
    const existing = terms.get(term);
    if (!existing || existing.weight < weight) {
      terms.set(term, { term, weight, origin });
    }
  };

  for (const term of [...structuralQuery.tokens, ...structuralQuery.identifierParts]) {
    add(term, 0.55, 'query');
    const stem = stemNormalizedTerm(normalizeSymbolName(term));
    if (stem !== term) add(stem, 0.45, 'stem');
  }
  for (const identifier of structuralQuery.identifiers) {
    add(identifier, 0.8, 'identifier');
    for (const part of splitIdentifier(identifier)) add(part, 0.55, 'identifier');
  }

  if (corpusStemIndex) {
    for (const { term, weight, origin } of [...terms.values()]) {
      if (origin === 'corpus') continue;
      const stem = stemNormalizedTerm(term);
      if (stem.length < 3) continue;
      const related = corpusStemIndex.get(stem);
      if (!related) continue;
      let added = 0;
      for (const corpusTerm of typeof related === 'string' ? [related] : related) {
        if (corpusTerm === term) continue;
        add(corpusTerm, Math.min(0.5, weight * 0.7), 'corpus');
        if (++added >= CORPUS_EXPANSION_PER_TERM) break;
      }
    }
  }

  return [...terms.values()]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 40);
}

function buildPathIntentTerms(structuralQuery: StructuralQuery, sparseTerms: SparseStructuralTerm[]): string[] {
  const expandedTerms = sparseTerms
    .filter(term => term.weight >= 0.8 && term.origin === 'identifier')
    .map(term => term.term);
  return [...new Set([
    ...structuralQuery.tokens,
    ...structuralQuery.identifierParts,
    ...structuralQuery.identifiers.flatMap(splitIdentifier),
    ...expandedTerms,
  ]
    .map(normalizeSymbolName)
    .filter((term) => term.length > 2 && !PATH_INTENT_STOP_WORDS.has(term)))];
}

// Common code words that must not be naively stemmed (e.g. "string" -> "str",
// "bytes" -> "byt", "class" -> "clas"). Combined with the length>=4 guard below.
const STEM_DENYLIST = new Set([
  'class', 'status', 'address', 'process', 'access', 'express', 'async', 'await',
  'string', 'bytes', 'native', 'series', 'species', 'analysis', 'business', 'success',
]);

function stemNormalizedTerm(term: string): string {
  if (STEM_DENYLIST.has(term)) return term;
  let stem = term;
  if (term.endsWith('ies') && term.length > 5) stem = `${term.slice(0, -3)}y`;
  else if (term.endsWith('ing') && term.length > 6) stem = term.slice(0, -3);
  else if (term.endsWith('ed') && term.length > 5) stem = term.slice(0, -2);
  else if (term.endsWith('es') && term.length > 5) stem = term.slice(0, -2);
  else if (term.endsWith('s') && term.length > 4 && !term.endsWith('ss')) stem = term.slice(0, -1);
  return stem.length >= 4 ? stem : term;
}

interface IdentifierField {
  normalized: string;
  parts?: string[];
}

interface ReferenceField extends IdentifierField {
  target: string;
}

interface SymbolField extends IdentifierField {
  name: string;
  kind: SearchSymbol['kind'];
  signature: string;
  exported: boolean;
}

// Splitting adds boundaries and removes separators. Each normalized token
// occurs in the normalized name, so only substring hits need to be split.
function hasIdentifierPart(field: IdentifierField, name: string, value: string): boolean {
  field.parts ??= splitIdentifier(name).map(normalizeSymbolName);
  return field.parts.includes(value);
}

function prepareReferences(targets: string[], cache: Map<string, ReferenceField>): ReferenceField[] {
  // Reference scoring uses the best match and the first matching reason,
  // so preserve first occurrence order while ignoring repeat calls.
  const fields = new Set<ReferenceField>();
  for (const target of targets) {
    let field = cache.get(target);
    if (!field) {
      field = { target, normalized: normalizeSymbolName(target) };
      cache.set(target, field);
    }
    fields.add(field);
  }
  return [...fields];
}

function prepareSymbols(symbols: SearchSymbol[]): SymbolField[] {
  return symbols.map(symbol => ({
    name: symbol.name,
    normalized: normalizeSymbolName(symbol.name),
    kind: symbol.kind,
    signature: normalizeSymbolName(symbol.signature ?? ''),
    exported: symbol.isExported,
  }));
}

type SparseFields = { symbolFields: SymbolField[]; referenceFields: ReferenceField[] };
// Count both objects and string lengths so a few large signatures cannot
// bypass the limit. These bound what survives a query, not what can be scored.
const SPARSE_CACHE_MAX_ENTRIES = 1_000_000;
const SPARSE_CACHE_MAX_CHARS = 30_000_000;
type FullIndex = { stems: StemIndex; chunks: Map<string, SparseFields> };
type References = Map<string, ReferenceField[]>;
type CompactIndex = { references: References; stems?: StemIndex };
const sparseIndexes = new WeakMap<object, FullIndex | CompactIndex>();

// The compact index discards signatures and per-chunk symbols. Retain the
// vocabulary only if it fits independently of the reference dictionary.
const MAX_REFERENCE_NAMES = 1_280_000;
const MAX_REFERENCE_CHARS = 40_000_000;
const MAX_REFERENCE_LINKS = 5_000_000;

function boundedStems(stems: StemIndex, symbols: SearchSymbol[]): StemIndex | undefined {
  // A short token can be a slice of a much longer source identifier.
  if (symbols.reduce((n, s) => n + s.name.length, 0) > SPARSE_CACHE_MAX_CHARS) return;
  let entries = 0, chars = 0;
  for (const [stem, related] of stems) {
    chars += stem.length;
    for (const term of typeof related === 'string' ? [related] : related) {
      chars += term.length;
      if (++entries > SPARSE_CACHE_MAX_ENTRIES || chars > SPARSE_CACHE_MAX_CHARS) return;
    }
  }
  return stems;
}

/** Reuse only query-independent fields. Keep source text, scores, warnings
 * and fallbacks out of the cache. */
function prepareSparseFields(storage: SQLiteRepository, warnings: string[], revision?: object) {
  const prior = revision && sparseIndexes.get(revision);
  const cached = prior && 'chunks' in prior ? prior : undefined;
  const compact = prior && 'references' in prior ? prior : undefined;
  const data = createStructuralDataCache(storage, warnings);
  const symbols = cached ? [] : data.allSymbols();
  // A failed symbol batch falls back to per-chunk reads without expansion.
  const stems = cached?.stems ?? (symbols.length ? compact?.stems : undefined) ?? buildCorpusStemIndex(symbols);
  const targets = new Map<string, ReferenceField>();
  let chunks = revision && !prior ? new Map<string, SparseFields>() : undefined;
  let references: References | undefined = chunks && new Map();
  let links = 0, referenceChars = 0;
  let count = symbols.length;
  let chars = symbols.reduce((n, s) => n + s.name.length + (s.signature?.length ?? 0), 0);
  return {
    stems,
    forChunk(id: string): SparseFields {
      const ready = cached?.chunks.get(id);
      if (ready) return ready;
      const symbolFields = prepareSymbols(data.symbolsFor(id));
      if (compact) return { symbolFields, referenceFields: compact.references.get(id) ?? [] };
      const refs = data.referenceTargetsFor(id);
      const fields = { symbolFields, referenceFields: prepareReferences(refs, targets) };
      if (references && refs.length) {
        links += fields.referenceFields.length;
        referenceChars += id.length;
        if (links > MAX_REFERENCE_LINKS || targets.size + references.size >= MAX_REFERENCE_NAMES
          || referenceChars > MAX_REFERENCE_CHARS || refs.length >= SPARSE_CACHE_MAX_ENTRIES) references = undefined;
        else references.set(id, fields.referenceFields);
      }
      if (chunks) {
        count += 1 + refs.length;
        chars += id.length + refs.reduce((n, name) => n + name.length, 0);
        if (count > SPARSE_CACHE_MAX_ENTRIES || chars > SPARSE_CACHE_MAX_CHARS) chunks = undefined;
        else chunks.set(id, fields);
      }
      return fields;
    },
    publish() {
      if (!revision || prior || !data.complete()) return;
      if (chunks) sparseIndexes.set(revision, { stems, chunks });
      else if (references) {
        for (const name of targets.keys()) referenceChars += name.length;
        if (referenceChars <= MAX_REFERENCE_CHARS) {
          sparseIndexes.set(revision, { references, stems: boundedStems(stems, symbols) });
        }
      }
    },
  };
}

type SearchChunk = Pick<ContextChunk, 'id' | 'path' | 'text' | 'metadata'>;

function scoreSparseStructuralFields(
  text: string,
  terms: SparseStructuralTerm[],
  fields: SparseFields,
  path: ReturnType<typeof scorePathIntent>,
  strongIdentifiers: Set<string>,
  strongIdentifierCases: Set<string>,
  lower?: string
): { score: number; reasons: string[] } {
  const { basenameNormalized, basenameParts, basenameStem } = path;
  const { symbolFields, referenceFields } = fields;
  let score = 0;
  const reasons: string[] = [];
  for (const term of terms) {
    const field = scoreSparseTerm(term, fields, path);
    if (field.score <= 0) continue;
    const capMultiplier = field.reason.startsWith('sparse contract exact')
      ? 3.2
      : field.reason.startsWith('sparse symbol exact')
        ? 2.4
        : 1.6;
    score += Math.min(field.score, capMultiplier * term.weight);
    if (reasons.length < 5) reasons.push(field.reason);
  }

  const strongSymbolMatches = strongIdentifiers.size > 0
    ? symbolFields.filter((symbol) => strongIdentifiers.has(symbol.normalized))
    : [];
  if (strongSymbolMatches.length > 0) {
    score += 6 + Math.min(3, strongSymbolMatches.length * 0.75);
    if (reasons.length < 5) reasons.push(`sparse exact identifier symbol: ${strongSymbolMatches[0].name}`);
  }

  const strongCaseSymbolMatches = strongIdentifierCases.size > 0
    ? symbolFields.filter((symbol) => strongIdentifierCases.has(symbol.name))
    : [];
  if (strongCaseSymbolMatches.length > 0) {
    score += 3 + Math.min(2, strongCaseSymbolMatches.length * 0.5);
    if (reasons.length < 5) reasons.push(`sparse exact identifier case match: ${strongCaseSymbolMatches[0].name}`);
  }

  const strongReferenceMatches = strongIdentifiers.size > 0
    ? referenceFields.filter((reference) => strongIdentifiers.has(reference.normalized))
    : [];
  if (strongReferenceMatches.length > 0) {
    score += 2.2;
    if (reasons.length < 5) reasons.push(`sparse exact identifier reference: ${strongReferenceMatches[0].target}`);
  }

  const strongPathMatch = strongIdentifiers.size > 0
    && (strongIdentifiers.has(basenameNormalized) || [...basenameParts].some((part) => strongIdentifiers.has(part)));
  if (strongPathMatch) {
    score += 1.8;
    if (reasons.length < 5) reasons.push(`sparse exact identifier path: ${basenameStem}`);
  }

  const strongTextMatch = scoreStrongIdentifierText(text, strongIdentifiers, lower);
  if (strongTextMatch.score > 0) {
    score += strongTextMatch.score;
    for (const reason of strongTextMatch.reasons) {
      if (reasons.length < 5) reasons.push(reason);
    }
  }

  const hasExactContract = reasons.some((reason) => reason.startsWith('sparse contract exact'));
  const hasStrongExactIdentifier = strongSymbolMatches.length > 0
    || strongReferenceMatches.length > 0
    || strongPathMatch
    || strongTextMatch.exact;
  const cap = hasStrongExactIdentifier ? 20 : hasExactContract ? 12 : 7;
  return { score: Math.min(cap, score), reasons };
}

function scoreStrongIdentifierText(
  text: string,
  strongIdentifiers: Set<string>,
  lower?: string
): { score: number; reasons: string[]; exact: boolean } {
  if (strongIdentifiers.size === 0 || text.length === 0) {
    return { score: 0, reasons: [], exact: false };
  }

  let score = 0;
  let exact = false;
  const reasons: string[] = [];
  // Strong identifiers contain only lowercase ASCII letters, digits, _ and $.
  // Most chunks have no occurrence at all, especially for long issue reports.
  lower ??= text.toLowerCase();
  for (const identifier of strongIdentifiers) {
    if (!lower.includes(identifier)) continue;
    const escaped = escapeRegExp(identifier);
    const rightBoundary = `(?![A-Za-z0-9_$])`;
    const identifierBoundary = `(?:^|[^A-Za-z0-9_$])${escaped}${rightBoundary}`;
    const declarationPattern = new RegExp(
      `\\b(?:const|let|var)\\s+${escaped}${rightBoundary}\\s*(?::[^=;]+)?=|\\b(?:function|class|interface|type|def)\\s+${escaped}${rightBoundary}`,
      'i'
    );
    const fieldPattern = new RegExp(`${identifierBoundary}\\??\\s*:`, 'im');
    const occurrencePattern = new RegExp(identifierBoundary, 'gi');

    if (declarationPattern.test(text)) {
      score += 6.5;
      exact = true;
      if (reasons.length < 2) reasons.push(`sparse exact identifier declaration: ${identifier}`);
    } else if (fieldPattern.test(text)) {
      score += 2.2;
      exact = true;
      if (reasons.length < 2) reasons.push(`sparse exact identifier field: ${identifier}`);
    }

    // Six occurrences already saturate the score.
    let occurrenceCount = 0;
    while (occurrenceCount < 6 && occurrencePattern.test(text)) occurrenceCount++;
    if (occurrenceCount > 0) {
      score += Math.min(1.5, occurrenceCount * 0.25);
      if (!exact && reasons.length < 2) {
        reasons.push(`sparse exact identifier text: ${identifier}`);
      }
    }
  }

  return { score, reasons, exact };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scorePathIntent(path: string, terms: string[]) {
  const normalizedPath = normalizeSymbolName(path);
  const pathParts = new Set(tokenizeStructuralField(path));
  const basename = path.split('/').pop() ?? path;
  const basenameStem = basename.replace(/\.[^.]+$/, '');
  const basenameNormalized = normalizeSymbolName(basenameStem);
  const basenameParts = new Set(tokenizeStructuralField(basenameStem));

  let score = 0;
  const reasons: string[] = [];
  for (const term of terms) {
    if (basenameParts.has(term)) {
      score += 5;
      if (reasons.length < 3) reasons.push(`path intent filename match: ${term}`);
    } else if (pathParts.has(term)) {
      score += 8;
      if (reasons.length < 3) reasons.push(`path intent segment match: ${term}`);
    }
  }

  return {
    path, normalizedPath, pathParts, basenameNormalized, basenameParts, basenameStem,
    score: Math.min(12, score), reasons,
  };
}

function scoreSparseTerm(
  term: SparseStructuralTerm,
  fields: SparseFields,
  path: ReturnType<typeof scorePathIntent>
): { score: number; reason: string } {
  const value = term.term;
  const weight = term.weight;
  let bestScore = 0;
  let bestReason = '';

  const consider = (score: number, reason: string) => {
    if (score > bestScore) {
      bestScore = score;
      bestReason = reason;
    }
  };

  if (path.basenameNormalized === value) consider(1.05 * weight, `sparse path exact: ${value}`);
  if (path.basenameParts.has(value)) consider(0.8 * weight, `sparse filename token: ${value}`);
  if (path.pathParts.has(value)) consider(0.42 * weight, `sparse path token: ${value}`);
  if (path.basenameNormalized === 'index') {
    const matchingSegment = [...path.pathParts].find((part) => part !== 'index' && isSingularPluralMatch(value, part));
    if (matchingSegment) consider(1.1 * weight, `sparse module index segment: ${matchingSegment}`);
  }
  if (value.length >= 4 && path.normalizedPath.includes(value)) consider(0.18 * weight, `sparse path partial: ${value}`);

  for (const symbol of fields.symbolFields) {
    const exported = symbol.exported ? 1.1 : 1;
    const contract = symbol.kind === 'interface' || symbol.kind === 'type' ? 2.1 : 1;
    if (symbol.normalized === value) {
      const reason = contract > 1 ? `sparse contract exact: ${symbol.name}` : `sparse symbol exact: ${symbol.name}`;
      consider((contract > 1 ? 1.5 : 1.2) * weight * exported * contract, reason);
      continue;
    }
    if (symbol.normalized.includes(value)) {
      if (hasIdentifierPart(symbol, symbol.name, value)) {
        consider(0.62 * weight * exported, `sparse symbol token: ${symbol.name}`);
      } else if (value.length >= 4) {
        consider(0.38 * weight * exported, `sparse symbol partial: ${symbol.name}`);
      }
    }
    if (value.length >= 4 && symbol.signature.includes(value)) consider(0.22 * weight * exported, `sparse signature token: ${symbol.name}`);
  }

  // Exact reference hits are the upper bound. Earlier reasons win ties.
  const exactReference = 0.42 * weight;
  if (bestScore < exactReference) {
    for (const reference of fields.referenceFields) {
      if (reference.normalized === value) {
        consider(exactReference, `sparse reference exact: ${reference.target}`);
        break;
      }
      if (!reference.normalized.includes(value)) continue;
      if (hasIdentifierPart(reference, reference.target, value)) {
        consider(0.24 * weight, `sparse reference token: ${reference.target}`);
      } else if (value.length >= 4) {
        consider(0.16 * weight, `sparse reference partial: ${reference.target}`);
      }
    }
  }

  return { score: bestScore, reason: bestReason };
}

function tokenizeStructuralField(value: string): string[] {
  return value
    .split(/[/. _:-]+/)
    .flatMap((part) => splitIdentifier(part))
    .map(normalizeSymbolName)
    .filter((part) => part.length > 1);
}

function isSingularPluralMatch(term: string, fieldPart: string): boolean {
  if (term === fieldPart) return true;
  if (term.length <= 2 || fieldPart.length <= 2) return false;
  if (`${term}s` === fieldPart || `${fieldPart}s` === term) return true;
  if (term.endsWith('ies') && `${term.slice(0, -3)}y` === fieldPart) return true;
  if (fieldPart.endsWith('ies') && `${fieldPart.slice(0, -3)}y` === term) return true;
  return false;
}

/**
 * Merge text-source result sets (FTS5/BM25 + the deterministic lexical fallback)
 * by summing scores per chunk, then sorting descending.
 *
 * WS0.3 proposed replacing this raw sum with a rank-based / normalized merge: the
 * two arms are on different scales (FTS5 negated-BM25 reals ~5–20, the lexical
 * fallback small integers 2/3/5…), so the sum lets BM25 magnitude dominate the
 * order and double-counts a chunk present in both. We tried both replacements
 * (weighted RRF; max-normalized weighted sum, lexical weight swept 0.2–1.0) and a
 * controlled same-session GPU before/after on django/typescript/rust. EVERY
 * replacement regressed the durable GPU structural Hits@1 edge by 0.01–0.02 on all
 * three corpora, because the two regimes want opposite things from the lexical
 * arm: deterministic `fts` recall wants it weighted HIGH (it adds path/substring
 * recall FTS5's unindexed-path tokenizer misses), while GPU `structural` top-1
 * wants it weighted LOW (it perturbs the top-1 the edge depends on). The raw sum
 * is a local optimum — BM25 magnitude dominates the ordering (protecting top-1)
 * while the lexical arm still contributes union members (recall) — so it is KEPT
 * by an evidence-backed decision. See benchmarks/COMMIT-DERIVED-FINDINGS.md
 * ("WS0.3 text-source merge"). A future merge may beat it only if it preserves
 * BM25 top-1 dominance without losing lexical recall (e.g. BM25-primary with
 * lexical-only chunks appended), validated on the GPU harness — not on the
 * deterministic gate alone, which cannot see the GPU-regime top-1 shift.
 *
 * Only the output ORDER is consumed downstream (`addSource` re-ranks by score),
 * so the summed magnitude is a ranking key, not a calibrated score.
 */
function mergeRawResults(resultSets: Array<Array<{ chunkId: string; score: number }>>): { chunkId: string; score: number }[] {
  const merged = new Map<string, number>();
  for (const results of resultSets) {
    for (const result of results) {
      merged.set(result.chunkId, (merged.get(result.chunkId) ?? 0) + result.score);
    }
  }
  return [...merged.entries()]
    .map(([chunkId, score]) => ({ chunkId, score }))
    .sort((a, b) => b.score - a.score);
}
