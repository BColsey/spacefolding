/** @internal A malformed eviction limit must never authorize deleting data. */
export function parseChunkLimit(value: string | undefined): number {
  if (value === undefined) return 100_000;
  const digits = value.trim();
  const limit = Number(digits);
  if (!/^[0-9]+$/.test(digits) || !Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError('MAX_CHUNKS must be a positive decimal integer within the safe integer range');
  }
  return limit;
}
