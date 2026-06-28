// ponytail: was an interface + class + dead estimateBatch; one impl, one formula (len/4).
export const estimateTokens = (text: string): number =>
  text ? Math.ceil(text.length / 4) : 0;
