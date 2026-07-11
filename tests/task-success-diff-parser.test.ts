import { describe, expect, it } from 'vitest';
import {
  parseTaskSuccessDiffContent,
  sameStringSet,
  validateTaskSuccessDiffContent,
} from '../benchmarks/task-success/diff-parser.ts';

describe('shared task-success diff parser', () => {
  it('compares duplicate-free sets exactly', () => {
    expect(sameStringSet(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(sameStringSet(['a', 'a'], ['a', 'b'])).toBe(false);
    expect(sameStringSet(['a', 'b'], ['a', 'a'])).toBe(false);
  });

  it('derives touched files and hunks from regular modifications and additions', () => {
    const content = [
      'diff --git a/src/value.js b/src/value.js',
      'index 1111111..2222222 100644',
      '--- a/src/value.js',
      '+++ b/src/value.js',
      '@@ -1 +1 @@',
      '-export const value = 1;',
      '+export const value = 2;',
      'diff --git a/src/added.js b/src/added.js',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/added.js',
      '@@ -0,0 +1 @@',
      '+export const added = true;',
      '',
    ].join('\n');

    expect(parseTaskSuccessDiffContent(content, 'patch')).toEqual({
      files: ['src/value.js', 'src/added.js'],
      hunks: [
        { path: 'src/value.js', oldStart: 1, oldLines: 1, newStart: 1, newLines: 1 },
        { path: 'src/added.js', oldStart: 0, oldLines: 0, newStart: 1, newLines: 1 },
      ],
    });
  });

  it('rejects binary, rename, copy, chmod, hunkless, and unsafe diff shapes', () => {
    const cases: Array<[string, string]> = [
      ['binary', 'GIT binary patch\n'],
      ['rename', 'rename from src/value.js\nrename to src/renamed.js\n'],
      ['copy', 'copy from src/value.js\ncopy to src/copied.js\n'],
      ['chmod', 'old mode 100644\nnew mode 100755\n'],
      [
        'unsafe',
        [
          'diff --git a/src/bad name.js b/src/bad name.js',
          '--- a/src/bad name.js',
          '+++ b/src/bad name.js',
          '@@ -1 +1 @@',
          '-a',
          '+b',
          '',
        ].join('\n'),
      ],
      [
        'hunkless',
        [
          'diff --git a/src/value.js b/src/value.js',
          '--- a/src/value.js',
          '+++ b/src/value.js',
          '',
        ].join('\n'),
      ],
    ];

    for (const [name, content] of cases) {
      const result = validateTaskSuccessDiffContent(content, `case.${name}`);
      expect(result.valid, name).toBe(false);
      expect(result.parsed, name).toBeNull();
    }
  });

  it('requires a final newline and rejects repeated diff paths', () => {
    const repeated = [
      'diff --git a/src/value.js b/src/value.js',
      '--- a/src/value.js',
      '+++ b/src/value.js',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      'diff --git a/src/value.js b/src/value.js',
      '--- a/src/value.js',
      '+++ b/src/value.js',
      '@@ -1 +1 @@',
      '-b',
      '+c',
    ].join('\n');

    const result = validateTaskSuccessDiffContent(repeated, 'repeated');
    expect(result.errors).toEqual(expect.arrayContaining([
      'repeated.content must end with a newline',
      'repeated.content must not repeat a diff path',
    ]));
  });
});
