import { describe, expect, it } from 'vitest';
import { operatorInputs, operatorSites, operatorVerdict } from '../benchmarks/edit-pilot/operator-control.js';

describe('mechanical editing controls', () => {
  it('uses unique comparisons in code and ignores comments, strings and ambiguous inputs', () => {
    const pick = (text: string) => operatorSites('src/demo.ts', text);
    const source = "if (mode === 'off') return;\n";
    expect(pick(source)).toHaveLength(1);
    expect(pick('// ' + source)).toEqual([]);
    expect(pick(`const text = "mode === 'off'";`)).toEqual([]);
    expect(pick(source.repeat(2))).toEqual([]);
    expect(pick(source + source.replace('===', '!=='))).toEqual([]);
    expect(pick("if (mode === 'off' || flag !== true) return;")).toEqual([]);
    expect(pick("if (mode == 'off') return;")).toEqual([]);
  });

  it('matches both formats to the same 16 pairs and checks the full file and explicit abstentions', () => {
    const literal = operatorInputs('literal'), numbered = operatorInputs('numbered');
    expect(literal.audit.sha256).toBe('43e5d31a85137eb67e0c73a986f00065a37a5035b84244280f05f75c42b3d5b8');
    expect(numbered.audit.sha256).toBe('1472f88e6a8f3417932a82a7e54532091a0df2d7fad5340f2be868aa2619a14b');
    expect(literal.rows).toHaveLength(32);
    expect(new Set(literal.rows.map(r => r.path)).size).toBe(16);
    for (const [i, row] of literal.rows.entries()) {
      const line = numbered.rows[i];
      expect([line.id, line.arm, line.body.text, line.source, line.clean])
        .toEqual([row.id, row.arm, row.body.text, row.source, row.clean]);
      expect(line.body.context[0].text.replace(/^\d+\|/gm, '')).toBe(row.body.context[0].text);
      const pair = literal.rows.filter(r => r.id === row.id);
      expect(pair.map(r => r.arm).sort()).toEqual(['clean', 'repair']);
      expect(pair[0].body.text).toBe(pair[1].body.text);
      expect(pair[0].clean).toBe(pair[1].clean);
      expect(row.source === row.clean).toBe(row.arm === 'clean');
      for (const sample of [row, line]) {
        expect(operatorVerdict(sample, sample.reference)).toBe('correct');
        expect(operatorVerdict(sample, '{"edits":[]}')).toBe(row.arm === 'clean' ? 'correct' : 'no_edit');
        expect(operatorVerdict(sample, 'invalid')).toBe('malformed');
      }
      const before = row.body.context[0].text;
      const extra = JSON.stringify({ edits: [{ path: row.path, before, after: before + '\n' }] });
      expect(operatorVerdict(row, extra)).toBe(row.arm === 'clean' ? 'unnecessary' : 'wrong_change');
    }
  });

  it('compares explicit choices on the remaining files without accepting contradictory decisions', () => {
    const first = new Set(operatorInputs('literal').rows.map(r => r.path));
    const baseline = operatorInputs('baseline'), choice = operatorInputs('choice');
    expect(choice.audit.sha256).toBe('5292e3fb06b58d0764f3612ddd35bd53dbeb15918e4f2b5671603a274e29d6cd');
    expect(choice.requests).toBe(baseline.requests);
    expect(new Set(choice.rows.map(r => r.path)).size).toBe(16);
    expect(choice.rows.every(r => !first.has(r.path))).toBe(true);
    expect(choice.rows.filter(r => r.arm === 'clean' && r.body.text.includes('uses !==.'))).toHaveLength(5);
    for (const [i, row] of choice.rows.entries()) {
      const prior = baseline.rows[i];
      expect([row.id, row.arm, row.source]).toEqual([prior.id, prior.arm, prior.source]);
      expect(operatorVerdict(row, row.reference)).toBe('correct');
      expect(operatorVerdict(row, prior.reference)).toBe('malformed');
      expect(operatorVerdict(row, '{"action":"keep"}')).toBe(row.arm === 'clean' ? 'correct' : 'no_edit');
      for (const invalid of ['null', 'invalid', '{"action":"edit"}', '{"action":"edit","edits":[]}',
        '{"action":"keep","edits":[]}', '{"action":"edit","edits":[{}]}']) {
        expect(operatorVerdict(row, invalid)).toBe('malformed');
      }
    }
  });
});
