// ============================================================
// Spacefolding - Core Types & Interfaces
// ============================================================

// --- Chunk Types ---

/** The kind of content a chunk represents */
export type ChunkType =
  | 'fact'
  | 'constraint'
  | 'instruction'
  | 'code'
  | 'log'
  | 'background'
  | 'summary'
  | 'diff'
  | 'reference';

/** Routing tier assignment */
export type ContextTier = 'hot' | 'warm' | 'cold' | 'compressed';

/** How two chunks relate */
export type DependencyType =
  | 'references'
  | 'defines'
  | 'summarizes'
  | 'overrides'
  | 'contains';

// --- Core Data Structures ---

/** A single unit of context */
export interface ContextChunk {
  id: string;
  source: string;
  type: ChunkType;
  text: string;
  timestamp: number;
  path?: string;
  language?: string;
  tokensEstimate: number;
  parentId?: string;
  childrenIds: string[];
  metadata: Record<string, unknown>;
}

/** A directed link between two chunks */
export interface DependencyLink {
  fromId: string;
  toId: string;
  type: DependencyType;
  weight: number;
}

/** Why a chunk was assigned to a tier */
export interface RoutingDecision {
  chunkId: string;
  tier: ContextTier;
  score: number;
  reasons: string[];
}

/** Complete scoring + routing output */
export interface ScoreResult {
  hot: string[];
  warm: string[];
  cold: string[];
  scores: Record<string, number>;
  reasons: Record<string, string[]>;
}

/** Output of compressing warm context */
export interface CompressionResult {
  summary: string;
  retainedFacts: string[];
  retainedConstraints: string[];
  sourceChunkIds: string[];
}

/** The task to score context against */
export interface TaskDescription {
  text: string;
  type?: string;
  priority?: string;
}

/** Persisted project selection, shared by initial ingestion, watching and hooks. */
export interface ProjectSelectionOptions {
  includeDocs: boolean;
  includeTests: boolean;
  includeBenchmarks: boolean;
}

/** Filter for querying chunks */
export interface ContextFilter {
  source?: string;
  type?: ChunkType;
  tier?: ContextTier;
  path?: string;
  textContains?: string;
}

// --- Structural Code Index ---

export type CodeSymbolKind =
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'variable'
  | 'method'
  | 'struct'
  | 'enum'
  | 'trait'
  | 'module'
  | 'field'
  | 'constant';

export type CodeReferenceKind =
  | 'import'
  | 'export'
  | 'call'
  | 'type'
  | 'module'
  | 'inheritance'
  | 'use';

export interface CodeSymbol {
  id?: string;
  chunkId?: string;
  path?: string;
  language?: string;
  name: string;
  normalizedName: string;
  kind: CodeSymbolKind;
  signature?: string;
  startLine: number;
  endLine: number;
  isExported: boolean;
  metadata: Record<string, unknown>;
}

export interface CodeReference {
  id?: string;
  chunkId?: string;
  path?: string;
  language?: string;
  target: string;
  normalizedTarget: string;
  kind: CodeReferenceKind;
  startLine: number;
  endLine: number;
  metadata: Record<string, unknown>;
}

export interface StructuralQuery {
  raw: string;
  tokens: string[];
  identifiers: string[];
  normalizedIdentifiers: string[];
  identifierParts: string[];
  pathFragments: string[];
  pathTokens: string[];
  extensions: string[];
  quotedTerms: string[];
}

export interface StructuralSearchResult {
  chunkId: string;
  score: number;
  structuralScore: number;
  dependencyBoost: number;
  reasons: string[];
  /** True iff a 'symbol exact match' contributed. Set at production, independent of
   * the reason string (which is capped at 6 entries) — decouples the exact-identifier
   * boost from reason wording so an indexer reword can't silently destroy Hits@1. */
  symbolExact?: boolean;
  /** True iff a 'path exact match' contributed. Set at production, uncapped. */
  pathExact?: boolean;
}

export type RetrievalStrategy = 'hybrid' | 'vector' | 'text' | 'graph' | 'structural';

export type RetrievalMode = 'focused' | 'broad' | 'exhaustive';

export const RETRIEVAL_STRATEGIES = [
  'structural',
  'hybrid',
  'vector',
  'text',
  'graph',
] as const satisfies readonly RetrievalStrategy[];

export const RETRIEVAL_MODES = [
  'focused',
  'broad',
  'exhaustive',
] as const satisfies readonly RetrievalMode[];

// --- Provider Interfaces ---

/** Quality tier of an embedding provider, used to choose retrieval strategy. */
export type EmbeddingQuality = 'gpu' | 'local' | 'deterministic';

export interface EmbeddingProvider {
  /** Release a sidecar and reject pending work. Safe to call more than once. */
  close?(): void;
  embed(text: string): Promise<number[]>;
  embedBatch(texts: string[]): Promise<number[][]>;
  /** Quality tier; consumed by the retriever to decide whether to trust vectors. */
  readonly quality?: EmbeddingQuality;
}

export interface RerankerProvider {
  rerank(
    query: string,
    documents: string[]
  ): Promise<{ index: number; score: number; reason: string }[]>;
}

export interface CompressionProvider {
  /** Release a sidecar and reject pending work. Safe to call more than once. */
  close?(): void;
  compress(task: TaskDescription, chunks: ContextChunk[]): Promise<CompressionResult>;
}

export interface DependencyAnalyzer {
  analyze(chunks: ContextChunk[]): DependencyLink[];
}

// --- MCP Tool Types ---

export interface MCPScoreInput {
  task: TaskDescription;
  chunkIds?: string[];
  maxTokens?: number;
}

export type MCPScoreOutput = ScoreResult;

export interface MCPCompressInput {
  task: TaskDescription;
  chunkIds: string[];
}

export type MCPCompressOutput = CompressionResult;

export interface MCPMemoryInput {
  task: TaskDescription;
  filters?: ContextFilter;
}

export interface MCPMemoryOutput {
  chunks: ContextChunk[];
  explanations: string[];
}

export interface MCPIngestInput {
  source: string;
  text: string;
  type?: ChunkType;
  path?: string;
  language?: string;
}

export interface MCPIngestOutput {
  chunkId: string;
}

export interface MCPGraphInput {
  chunkId: string;
  operation: 'add' | 'remove';
  dependencies: DependencyLink[];
}

export interface MCPGraphOutput {
  links: DependencyLink[];
}

export interface MCPExplainInput {
  task: TaskDescription;
  chunkId?: string;
}

export interface MCPExplainOutput {
  routing: RoutingDecision[];
  summary: string;
}

// --- Feature Types ---
export interface SymbolInfo {
  name: string;
  kind: 'function' | 'class' | 'interface' | 'type' | 'variable' | 'method';
  line: number;
  filePath?: string;
}

export interface ExportData {
  version: number;
  exportedAt: number;
  chunks: ContextChunk[];
  dependencies: DependencyLink[];
}
