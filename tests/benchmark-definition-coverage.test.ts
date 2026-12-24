import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { coveragePlan, referenceDefinitions } from '../benchmarks/definition-coverage.js';

describe('definition coverage sampling', () => {
  it('keeps the quick and published samples separate from the additional paths', () => {
    const published = coveragePlan(['--all']).samples;
    const extension = coveragePlan(['--extension']).samples;
    expect(coveragePlan([])).toEqual({ samples: [published[0]], budget: 1024 });
    expect(coveragePlan(['--budget', '512', '--all'])).toEqual({ samples: published, budget: 512 });
    expect(published).toHaveLength(10);
    expect(extension).toHaveLength(6);
    const seen = new Set<string>();
    for (const { project, prefix, offset = 0 } of [...published, ...extension]) {
      for (let i = offset; i < offset + 120; i++) seen.add([project, prefix, i].join(':'));
    }
    expect(seen.size).toBe(16 * 120);
  });

  it.each([
    ['cpython', 'Lib/', 6],
    ['pyright', 'packages/pyright-internal/src/', 2],
    ['pandas', 'pandas/', 3],
    ['angular', 'packages/core/src/', 4],
  ] as const)('includes the last partial group of %s exactly once', (project, prefix, groups) => {
    const { samples, budget } = coveragePlan(['--external', project, '--budget', '512']);
    expect(budget).toBe(512);
    expect(samples).toEqual(Array.from({ length: groups }, (_, i) => ({ project, prefix, offset: i * 120 })));
  });

  it('rejects unintended sample combinations and invalid limits', () => {
    for (const args of [
      ['--all', '--extension'], ['--all', '--external', 'cpython'], ['--external', 'pandas', '--extension'],
      ['--external', 'constructor'], ['--external', '../repo'], ['--external='], ['--external'],
      ['extra'], ['--budget'], ['--budget', '0'], ['--budget', '1.5'],
    ]) {
      expect(() => coveragePlan(args)).toThrow();
    }
  });
});

describe('definition coverage references', () => {
  it('counts implementations across files before filtering on their size', () => {
    const method = `load<T>(value: T) {\n    // ${'x'.repeat(1100)}\n    return value;\n  }`;
    const files = new Map([
      ['a.ts', `class Current {\n  ${method}\n}\nclass Other { ${method.replace('load', 'read')} }`],
      ['b.ts', 'function load() {}\ninterface Parser { read(): string; }'],
    ]);
    expect(referenceDefinitions(files, 'typescript')).toEqual([
      { name: 'read', path: 'a.ts', line: 7, body: method.replace('load', 'read') },
    ]);
  });

  it('uses inclusive cutoffs and the complete declaration without neighboring comments', () => {
    const fn = (name: string, size: number) => `function ${name}() {`.padEnd(size - 1) + '}';
    const lo = fn('lower', 1021);
    const hi = fn('upper', 4096);
    const text = [fn('short', 1020), '// notes', lo, hi, fn('long', 4097)].join('\n');
    expect(referenceDefinitions(new Map([['a.ts', text]]), 'typescript')).toEqual([
      { name: 'lower', path: 'a.ts', line: 3, body: lo },
      { name: 'upper', path: 'a.ts', line: 4, body: hi },
    ]);
  });

  it.runIf(spawnSync('python3', ['-I', '-c', 'import ast; ast.get_source_segment']).status === 0)(
    'reads an indented async Python method without importing the module', () => {
      const body = `async def run(self):\n        return '${'é'.repeat(1050)}'`;
      const source = `raise RuntimeError('must never run')\nclass Test:\n    ${body}\npass\n`;
      expect(referenceDefinitions(new Map([['a.py', source]]), 'python')).toEqual([
        { name: 'run', path: 'a.py', line: 3, body },
      ]);
    },
  );
});
