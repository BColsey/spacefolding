// Both ingestion and packing measure UTF-16 code units, not model tokens.
const UNITS_PER_TOKEN = 4;
export const estimateTokens = (text: string): number =>
  text ? Math.ceil(text.length / UNITS_PER_TOKEN) : 0;
export const characterBudget = (tokens: number): number => Math.floor(tokens) * UNITS_PER_TOKEN;
