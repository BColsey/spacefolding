import { describe, it, expect, vi } from 'vitest';
import { maybeSplit, maybeSplitAsync, DEFAULT_CHUNKING_CONFIG } from '../src/core/chunker.js';
import { applyOverlap, buildChunksFromSymbolRanges } from '../src/core/tree-sitter-chunker.js';
import { estimateTokens } from '../src/providers/token-estimator.js';

const estimator = estimateTokens;
const config = { ...DEFAULT_CHUNKING_CONFIG, maxTokens: 100, overlapTokens: 10 };

function tsFunction(name: string, word: string): string {
  const rows = Array.from({ length: 8 }, (_, index) => `    '${word}-${index}',`);
  return `export function ${name}() {\n  return [\n${rows.join('\n')}\n  ].join(' ');\n}`;
}

describe('ContextChunker', () => {
  it('validates the entire environment value instead of silently clipping it to an integer prefix', async () => {
    vi.stubEnv('CHUNK_MAX_TOKENS', '1e3');
    vi.stubEnv('CHUNK_OVERLAP_TOKENS', '2.5');
    vi.resetModules();
    try {
      const { DEFAULT_CHUNKING_CONFIG: sizes } = await import('../src/core/chunker.js');
      expect(sizes.maxTokens).toBe(1000);
      expect(() => maybeSplit('data', 1, sizes, estimator, { source: 'file' })).toThrow(/CHUNK_OVERLAP_TOKENS/);
      const { resolveIndexingConfiguration } = await import('../benchmarks/manifest.js');
      expect(resolveIndexingConfiguration().chunking).toMatchObject(sizes);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it.each([3, 20])('makes progress even with %i tokens of overlap on 3-token chunks', overlapTokens => {
    const text = 'abcdefghijk🔑'.repeat(5);
    const result = maybeSplit(text, estimator(text), { ...config, maxTokens: 3, overlapTokens }, estimator, {
      source: 'test',
    })!;
    expect(result.children.length).toBeGreaterThan(1);
    const pieces = result.children.map(({ text }) => {
      expect(Buffer.from(text).toString('utf8')).toBe(text);
      expect(text.split('[…]').length).toBeLessThanOrEqual(2);
      return text.split('\n').at(-1);
    });
    expect(pieces.join('')).toBe(text);
  });

  it('never joins the previous line to the following declaration or starts inside a surrogate pair', () => {
    expect(applyOverlap(['a line\nreturn 42;', 'function next() {}'], 3)[1])
      .toBe('[…]\nreturn 42;\nfunction next() {}');
    expect(applyOverlap(['🔑abc', 'body'], 1)[1]).toBe('[…]\nabc\nbody');
  });

  it('does not split a surrogate pair at the end of the parent preview', () => {
    const text = 'x'.repeat(199) + '🔑more';
    const result = maybeSplit(text, estimator(text), { ...config, maxTokens: 25 }, estimator, { source: 'file' })!;
    expect(Buffer.from(result.parent.text).toString('utf8')).toBe(result.parent.text);
  });

  it('keeps punctuation when splitting oversized lines', () => {
    const text = 'alpha(); beta(); gamma, delta. epsilon? zeta! eta';
    const result = maybeSplit(text, estimator(text), { ...config, maxTokens: 2, overlapTokens: 0 }, estimator, {
      source: 'file',
    })!;
    expect(result.children.map(c => c.text).join('').replace(/\s/g, '')).toBe(text.replace(/\s/g, ''));
  });

  it('bounds duplication when imports would leave hardly any room for source', () => {
    const imports = `import { foo } from "${'a'.repeat(50)}";`;
    const text = [imports, 'function first() {', '  foo();'.repeat(60), '}', 'function second() {}'].join('\n');
    const result = maybeSplit(text, estimator(text), { ...config, maxTokens: 20, overlapTokens: 0 }, estimator, {
      source: 'file', path: 'read.ts',
    })!;
    expect(result.children.filter(c => c.text.includes(imports))).toHaveLength(1);
    expect(result.children.reduce((n, c) => n + c.text.length, 0)).toBeLessThanOrEqual(text.length);
    // Both AST front ends defer to the same fallback under prefix pressure.
    expect(buildChunksFromSymbolRanges(text, [{ startLine: 2, endLine: 4 }], 20, 0, estimator)).toBeNull();
  });

  it('adds overlap once when splitting a deeply nested, oversized Markdown section', () => {
    const text = '# A\n\n' + 'x'.repeat(500) + '\n\n# B\n\nend';
    const result = maybeSplit(text, estimator(text), { ...config, maxTokens: 10, overlapTokens: 3 }, estimator, {
      source: 'file', path: 'doc.md',
    })!;
    expect(result.children.every(c => c.tokensEstimate <= 15 && c.text.split('[…]').length <= 2)).toBe(true);
  });

  it('retains imports when the import block alone exceeds the chunk size', () => {
    const imports = Array.from({ length: 20 }, (_, i) => `import x${i} from "dep${i}";`);
    const text = [...imports, 'export function read() {', '  return x1;', '}'].join('\n');
    const result = maybeSplit(text, estimator(text), { ...config, maxTokens: 20, overlapTokens: 0 }, estimator, {
      source: 'file', path: 'read.ts',
    })!;
    const all = result.children.map(c => c.text).join('\n');
    for (const line of imports) expect(all).toContain(line);
    expect(all).toContain('export function read()');
  });

  it.each([{ maxTokens: 0 }, { maxTokens: NaN }, { overlapTokens: -1 }, { maxTokens: 0.1 }])(
    'rejects invalid sizes before either splitter runs (%j)', async sizes => {
      const args = ['data', 1, { ...config, ...sizes }, estimator, { source: 'file' }] as const;
      expect(() => maybeSplit(...args)).toThrow(RangeError);
      await expect(maybeSplitAsync(...args)).rejects.toThrow(RangeError);
    },
  );

  it('returns null for text that fits within maxTokens', () => {
    const shortText = 'Hello world';
    const result = maybeSplit(shortText, estimator(shortText), config, estimator, {
      source: 'test',
    });
    expect(result).toBeNull();
  });

  it('splits long text into multiple children', () => {
    const longText = Array(50).fill('This is a test sentence with enough words to use tokens.').join('\n\n');
    const result = maybeSplit(longText, estimator(longText), config, estimator, {
      source: 'test',
    });
    expect(result).not.toBeNull();
    expect(result!.children.length).toBeGreaterThan(1);
    expect(result!.parent.childrenIds.length).toBe(result!.children.length);
    for (const child of result!.children) {
      expect(child.parentId).toBe(result!.parent.id);
      expect(estimator(child.text)).toBeLessThanOrEqual(config.maxTokens + config.overlapTokens + 50);
    }
  });

  it('uses code strategy for .ts files', () => {
    const code = [
      'import { foo } from "bar";',
      '',
      ...Array(30).fill(null).map((_, i) => `function func${i}() {\n  return ${i};\n}`),
    ].join('\n');
    const result = maybeSplit(code, estimator(code), config, estimator, {
      source: 'file',
      path: 'src/test.ts',
      language: 'typescript',
    });
    expect(result).not.toBeNull();
    expect(result!.parent.metadata.strategy).toBe('code');
    // Each chunk should start with imports
    for (const child of result!.children) {
      expect(child.text).toContain('import { foo }');
    }
  });

  it('splits large TypeScript files at top-level declaration boundaries when possible', () => {
    const codeConfig = { ...DEFAULT_CHUNKING_CONFIG, maxTokens: 80, overlapTokens: 0 };
    const code = [
      'import { helper } from "./helper";',
      '',
      tsFunction('alphaBoundary', 'alpha'),
      '',
      tsFunction('betaBoundary', 'beta'),
      '',
      tsFunction('gammaBoundary', 'gamma'),
    ].join('\n');

    const result = maybeSplit(code, estimator(code), codeConfig, estimator, {
      source: 'file',
      path: 'src/boundaries.ts',
      language: 'typescript',
    });

    expect(result).not.toBeNull();
    expect(result!.parent.metadata.strategy).toBe('code');
    expect(result!.children).toHaveLength(3);
    expect(result!.children[0].text).toContain('alphaBoundary');
    expect(result!.children[0].text).not.toContain('betaBoundary');
    expect(result!.children[1].text).toContain('betaBoundary');
    expect(result!.children[1].text).not.toContain('gammaBoundary');
    expect(result!.children[2].text).toContain('gammaBoundary');
    for (const child of result!.children) {
      expect(child.text.startsWith('import { helper }')).toBe(true);
      expect(child.tokensEstimate).toBeLessThanOrEqual(codeConfig.maxTokens);
    }
  });

  it('splits inside an oversized TypeScript declaration only after preserving the declaration boundary', () => {
    const codeConfig = { ...DEFAULT_CHUNKING_CONFIG, maxTokens: 50, overlapTokens: 0 };
    const oversizedRows = Array.from({ length: 48 }, (_, index) => `    'oversized-${index}',`);
    const code = [
      'import { helper } from "./helper";',
      '',
      'export function oversizedBoundary() {',
      '  return [',
      ...oversizedRows,
      '  ].map(helper).join(" ");',
      '}',
    ].join('\n');

    const result = maybeSplit(code, estimator(code), codeConfig, estimator, {
      source: 'file',
      path: 'src/oversized-boundary.ts',
      language: 'typescript',
    });

    expect(result).not.toBeNull();
    expect(result!.parent.metadata.strategy).toBe('code');
    expect(result!.children.length).toBeGreaterThan(1);
    expect(result!.children[0].text).toContain('export function oversizedBoundary');
    for (const child of result!.children) {
      expect(child.text.startsWith('import { helper }')).toBe(true);
      expect(child.path).toBe('src/oversized-boundary.ts');
      expect(child.language).toBe('typescript');
      expect(child.parentId).toBe(result!.parent.id);
      expect(child.tokensEstimate).toBeLessThanOrEqual(codeConfig.maxTokens);
    }
  });

  it('uses markdown strategy for .md files', () => {
    const md = [
      '# Main Title',
      '',
      'Intro paragraph.',
      '',
      ...Array(20).fill(null).map((_, i) => `## Section ${i}\n\nContent for section ${i}.`),
    ].join('\n');
    const result = maybeSplit(md, estimator(md), config, estimator, {
      source: 'file',
      path: 'docs/test.md',
    });
    expect(result).not.toBeNull();
    expect(result!.parent.metadata.strategy).toBe('markdown');
  });

  it('preserves type and path on children', () => {
    const longText = Array(100).fill('Sentence that repeats enough to trigger the splitting process. Another line.').join('\n\n');
    const result = maybeSplit(longText, estimator(longText), config, estimator, {
      source: 'file',
      type: 'fact',
      path: 'src/app.ts',
      language: 'typescript',
    });
    expect(result).not.toBeNull();
    for (const child of result!.children) {
      expect(child.path).toBe('src/app.ts');
      expect(child.language).toBe('typescript');
    }
  });

  it('parent metadata includes split info', () => {
    const longText = Array(50).fill('More text to exceed the max token limit.').join('\n\n');
    const result = maybeSplit(longText, estimator(longText), config, estimator, {
      source: 'test',
    });
    expect(result).not.toBeNull();
    expect(result!.parent.metadata.split).toBe(true);
    expect(result!.parent.metadata.childCount).toBe(result!.children.length);
    expect(result!.parent.metadata.contentHash).toMatch(/^[a-f0-9]{16}$/);
    for (const [index, child] of result!.children.entries()) {
      expect(child.parentId).toBe(result!.parent.id);
      expect(child.metadata.splitIndex).toBe(index);
      expect(child.metadata.splitTotal).toBe(result!.children.length);
      expect(child.metadata.contentHash).toMatch(/^[a-f0-9]{16}$/);
    }
  });
});
