import { describe, expect, it } from 'vitest';
import { codeExcerpt, definitionExcerpt } from '../src/core/code-excerpt.js';
import { estimateTokens } from '../src/providers/token-estimator.js';

const padding = Array.from({ length: 80 }, (_, i) => `const output${i} = cache.value;`).join('\n');

describe('definitionExcerpt', () => {
  const body = '  async refresh$Key() {\r\n    return "🔑";\r\n  }\r';
  const span = { name: 'refresh$Key', startLine: 2, endLine: 4 };
  const text = `// before\n${body}\n// after`;

  it('copies the exact indexed lines, including indentation and CRLF, at every cutoff', () => {
    const minimum = estimateTokens(`[…]\n${body}\n[…]`);
    for (let budget = 1; budget <= estimateTokens(text); budget++) {
      const value = definitionExcerpt(text, span, budget);
      if (budget < minimum) {
        expect(value).toBeNull();
        continue;
      }
      expect(value).toContain(body);
      expect(estimateTokens(value!)).toBeLessThanOrEqual(budget);
      expect(text).toContain(value!.replace(/^\[…\]\n/, '').replace(/\n\[…\]$/, ''));
    }
  });

  it('accounts for the terminal newline when that costs less than a marker', () => {
    const value = `[…]\n${body}\n`;
    const source = `// before\n${body}\n`;
    const limit = estimateTokens(value);
    expect(definitionExcerpt(source, span, limit)).toBe(value);
    expect(definitionExcerpt(source, span, 4, { limit })).toBe(value);
  });

  it('leaves visible bodies, stale names and invalid line numbers alone', () => {
    expect(definitionExcerpt(text, span, 100, { siblings: [body] })).toBeNull();
    for (const change of [
      { name: 'refresh' }, { name: 'Key' }, { startLine: 0 }, { startLine: 1.5 },
      { endLine: 2 }, { endLine: NaN }, { endLine: 6 },
    ]) {
      expect(definitionExcerpt(text, { ...span, ...change }, 100)).toBeNull();
    }
  });

  it('does not recenter on an object parameter when the ordinary window already has the function', () => {
    const method = 'function save(\n  options: {\n    path: string;\n  }\n) {\n  return options.path;\n}';
    const source = `// before\n${method}\n// after`;
    const partial = { name: 'save', startLine: 2, endLine: 5 };
    expect(definitionExcerpt(source, partial, 40, { current: method })).toBeNull();
  });

  it('keeps an existing call and the intervening lines when it shifts to the definition', () => {
    const call = 'await job.refresh$Key();';
    const both = `${call}\n// separate helpers\n${body}`;
    const source = `${padding}\n${both}\n${padding}`;
    const range = { ...span, startLine: 83, endLine: 85 };
    const required = estimateTokens(`[…]\n${both}\n[…]`);
    const current = `[…]\n${call}\n[…]`;
    expect(definitionExcerpt(source, range, 12, { current, limit: required - 1 })).toBeNull();
    expect(definitionExcerpt(source, range, 12, { current, limit: required })).toContain(both);
  });

  it('locates a displayed call by complete lines even if a second block ends with the same characters', () => {
    const call = 'await job.refresh$Key();\r';
    const shown = `// one\r\n${call}`;
    const source = `prefix${shown}\n${padding}\n${shown}\n${body}\n// after`;
    const range = { ...span, startLine: 85, endLine: 87 };
    const wanted = `[…]\n${call}\n${body}\n[…]`;
    const options = { current: `[…]\n${shown}\n[…]`, limit: estimateTokens(wanted), locate: true };
    expect(definitionExcerpt(source, range, 8, options)).toBe(wanted);
    expect(definitionExcerpt(source, range, 8, { ...options, limit: options.limit - 1 })).toBeNull();
  });

  it('treats overlapping matches and missing passages as ambiguous on retry', () => {
    const call = 'await job.refresh$Key();';
    const source = `${call}\n${call}\n${call}\n${body}\n// after`;
    const range = { ...span, startLine: 4, endLine: 6 };
    const limit = estimateTokens(`[…]\n${call}\n${call}\n${body}\n[…]`);
    for (const current of [`[…]\n${call}\n${call}\n[…]`, `[…]\n// changed\n${call}\n[…]`]) {
      expect(definitionExcerpt(source, range, 10, { current, limit, locate: true })).toBeNull();
    }
  });

  it('does not assume a non-final Python chunk contains the end of an indented function', () => {
    const part = 'def load():\n    read()\n';
    const range = { name: 'load', startLine: 1, endLine: 2 };
    expect(definitionExcerpt(part, range, 32, { requireDedent: true })).toBeNull();
    expect(definitionExcerpt(part + 'def next(): pass', range, 32, { requireDedent: true })).toContain(part);
    expect(definitionExcerpt(part, range, 32)).toBe(part);
  });

  it.each([
    ['rust', '/// Returns the stored key.\n// See the caller.\n#[inline]', 'pub fn read_key() -> u8 {\n    42\n}'],
    ['java', '@Override\n@Nullable', 'public Key read_key() {\n    return key;\n}'],
  ])('keeps attached %s lines whether the index starts at the signature or earlier', (language, prefix, method) => {
    const complete = `${prefix}\n${method}`;
    const source = `// unrelated note\n${complete}\n// unrelated helper`;
    const expected = `[…]\n${complete}\n[…]`;
    const limit = estimateTokens(expected);
    const endLine = 1 + complete.split('\n').length;
    for (const startLine of [2, endLine - 2]) {
      const span = { name: 'read_key', startLine, endLine };
      expect(definitionExcerpt(source, span, 10, { language, limit })).toBe(expected);
      expect(definitionExcerpt(source, span, 10, { language, limit: limit - 1 })).toBeNull();
    }
  });

  it('retains a recorded blank line between Rust docs and a split declaration', () => {
    const block = '/// Cache the key.\n/// Invalidate on reboot.\n\nfn save_key() {\n    cache();\n}';
    const source = `// separate helper\n${block}\n// next helper`;
    const span = { name: 'save_key', startLine: 5, endLine: 7 };
    const summary = `[…]\n${block}\n[…]`;
    expect(definitionExcerpt(source, span, 10, { language: 'rust', limit: estimateTokens(summary) })).toBe(summary);
  });
});

describe('codeExcerpt', () => {
  it('keeps a rare identifier and its neighborhood amid repeated query terms', () => {
    const method = 'function evictSession() {\n  invalidate();\n  return true;\n}';
    const text = [padding, method, padding].join('\n');
    const result = codeExcerpt('fix cache evictSession()', text, 80)!;
    expect(result).toContain(method);
    expect(result).toMatch(/^\[…\]\n/);
    expect(result).toMatch(/\n\[…\]$/);
    expect(estimateTokens(result)).toBeLessThanOrEqual(80);
    expect(codeExcerpt('fix cache evictSession()', text, 80)).toEqual(result);
  });

  it.each(['sessionTimeout', 'SESSION_TIMEOUT', 'session_timeout', 'SessionTimeout'])(
    'matches identifier parts in %s and prefers the body to repeated imports', symbol => {
      const body = `return ${symbol};`;
      const text = ['import session_timeout from "session";', padding, body, padding].join('\n');
      expect(codeExcerpt('fix session timeout', text, 40)).toContain(body);
    },
  );

  it('keeps the import for explicit import questions and the call site for ordinary lookups', () => {
    const statement = 'import { refreshToken } from "client";';
    const call = 'export function issueKey() { return refreshToken(); }';
    const text = [statement, padding, call].join('\n');
    expect(codeExcerpt('what imports refreshToken', text, 60)).toContain(statement);
    expect(codeExcerpt('where is refreshToken imported', text, 60)).toContain(statement);
    expect(codeExcerpt('refreshToken', text, 60)).toContain(call);
    // A pasted reproducer can contain imports without asking about them.
    expect(codeExcerpt('refreshToken fails\nimport { refreshToken } from "client";', text, 60)).toContain(call);
  });

  it('charges only the marker needed for a matching line at either end', () => {
    const line = 'return true;';
    expect(codeExcerpt('true', line + '\n' + padding, 4)).toBe(line + '\n[…]');
    expect(codeExcerpt('true', padding + '\n' + line, 4)).toBe('[…]\n' + line);
    expect(codeExcerpt('true', padding + '\n' + line + '\n' + padding, 4)).toBeNull();
  });

  it('does not pretend an unbroken line fits or return unrelated code', () => {
    expect(codeExcerpt('session', 'session' + 'x'.repeat(400), 20)).toBeNull();
    expect(codeExcerpt('session', 'session ' + 'x'.repeat(400), 20)).toBeNull();
    expect(codeExcerpt('cache', padding, 1)).toBeNull();
    expect(codeExcerpt('where is the', padding, 90)).toBeNull();
    expect(codeExcerpt('unknownSymbol', padding, 100)).toBeNull();
  });

  it('looks past overlap already present in a selected sibling', () => {
    const overlap = 'function cacheSession() {}';
    const text = [overlap, padding, 'return session;'].join('\n');
    expect(codeExcerpt('cacheSession', text, 30, [overlap + '\n' + padding])).toContain('return session;');
    expect(codeExcerpt('cacheSession', text, 30, [text])).toBeNull();
  });

  it('skips an unfit line and preserves indentation and CRLF in the following source', () => {
    const body = '  def refresh_credentials():\r\n    return "🔑"';
    const text = 'x'.repeat(500) + '\r\n' + body;
    expect(codeExcerpt('refreshCredentials', text, 60)).toEqual('[…]\n' + body);
  });

  it('respects line boundaries and the estimated content budget at every cutoff', () => {
    const text = ['const session = "🔑";', '  const empty = "";', padding, 'return session;'].join('\n');
    for (let budget = 1; budget <= estimateTokens(text); budget++) {
      const result = codeExcerpt('session cache', text, budget);
      if (result === null) continue;
      expect(estimateTokens(result)).toBeLessThanOrEqual(budget);
      const copied = result.replace(/^\[…\]\n/, '').replace(/\n\[…\]$/, '');
      expect('\n' + text + '\n').toContain('\n' + copied + '\n');
    }
  });
});
