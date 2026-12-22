import type { EmbeddingProvider } from '../types/index.js';

const DIMENSIONS = 384;

/** Normalize text for embedding: lowercase, strip punctuation */
function normalize(text: string): string {
  return text.toLowerCase().replace(/[^\w\s]/g, '').replace(/\s+/g, ' ').trim();
}

/** Compute cosine similarity between two vectors */
export function cosineSimilarity(a: number[], b: number[]): number {
  const n = a.length;
  if (n !== b.length || n === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA >= 1e-150 && normA <= 1e150 &&
      normB >= 1e-150 && normB <= 1e150) {
    const result = dot / (Math.sqrt(normA) * Math.sqrt(normB));
    return Math.max(-1, Math.min(1, result));
  }
  let scaleA = 0;
  let scaleB = 0;
  for (let i = 0; i < n; i++) {
    const x = Math.abs(a[i]);
    const y = Math.abs(b[i]);
    if (x > scaleA) scaleA = x;
    if (y > scaleB) scaleB = y;
  }
  if (scaleA === 0 || scaleB === 0) return 0;
  dot = 0;
  normA = 0;
  normB = 0;
  let correctionDot = 0;
  let correctionA = 0;
  let correctionB = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] / scaleA;
    const y = b[i] / scaleB;
    const termDot = x * y - correctionDot;
    const nextDot = dot + termDot;
    correctionDot = (nextDot - dot) - termDot;
    dot = nextDot;
    const termA = x * x - correctionA;
    const nextA = normA + termA;
    correctionA = (nextA - normA) - termA;
    normA = nextA;
    const termB = y * y - correctionB;
    const nextB = normB + termB;
    correctionB = (nextB - normB) - termB;
    normB = nextB;
  }
  const result = (dot / Math.sqrt(normA)) / Math.sqrt(normB);
  return Math.max(-1, Math.min(1, result));
}

export class DeterministicEmbeddingProvider implements EmbeddingProvider {
  readonly quality = 'deterministic' as const;

  async embed(text: string): Promise<number[]> {
    const normalized = normalize(text);
    // All dimensions use the same rolling update h = 31*h + char.
    // Track the seed multiplier and text contribution once, preserving
    // the signed 32-bit arithmetic of every previous embedding.
    let factor = 1;
    let value = 0;
    for (let i = 0; i < normalized.length; i++) {
      factor = Math.imul(31, factor);
      value = (Math.imul(31, value) + normalized.charCodeAt(i)) | 0;
    }
    const vector: number[] = [];
    for (let i = 0; i < DIMENSIONS; i++) {
      const hash = (Math.imul(factor, i * 7919 + 1) + value) | 0;
      vector.push(hash / 2147483647);
    }
    // Normalize to unit vector
    const norm = Math.sqrt(vector.reduce((s, v) => s + v * v, 0));
    return norm === 0 ? vector : vector.map((v) => v / norm);
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    return Promise.all(texts.map((t) => this.embed(t)));
  }
}
