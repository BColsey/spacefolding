import { describe, expect, it } from 'vitest';
import { planReads, scoreReads } from '../benchmarks/edit-pilot/follow-up.js';

const file = (path: string, text: string) => ({ path, text });
const edit = (path: string, before: string) => ({ path, before, after: 'never select this' });
const files = new Map([['one', '11112222'], ['two', '3333'], ['other', '1'.repeat(20)]]);

describe('whole-file follow-up reads', () => {
  it('uses first occurrence order independently for shown and ranked paths', () => {
    const initial = [file('one', '11'), file('two', '3'), file('one', '22')];
    const plans = planReads(files, initial, ['other', 'two', 'two', 'one'], [2, 3]);
    const [shown, ranked] = plans;
    expect(shown.trials[0]).toEqual({ limit: 2, tokens: 2, selected: [file('one', '11112222')] });
    expect(ranked.trials[0]).toEqual({ limit: 2, tokens: 1, selected: [file('two', '3333')] });
    expect(ranked.trials[1]).toEqual({
      limit: 3, tokens: 3, selected: [file('two', '3333'), file('one', '11112222')],
    });
    expect([...shown.paths]).toEqual(['one', 'two']);
  });

  it('charges the full reread for several missing matches, without joining snippets', () => {
    const initial = [file('one', '11'), file('one', '1122'), file('two', '3333')];
    const plans = planReads(files, initial, ['one', 'two'], [1, 2]);
    const [result] = scoreReads(files, initial, plans, {
      paths: ['one', 'two'], edits: [edit('one', '1111'), edit('one', '2222'), edit('two', '33')],
    });
    expect(result).toMatchObject({ initialComplete: false, allPaths: true, minimum: 2 });
    expect(result.trials).toEqual([
      { limit: 1, reads: 1, tokens: 1, complete: false },
      { limit: 2, reads: 1, tokens: 2, complete: true },
    ]);
  });

  it('distinguishes a missing path, an unnecessary read and an unencodable fix', () => {
    const initial = [file('one', '1111')];
    const plans = planReads(files, initial, ['one', 'two'], [0, 1]);
    const [shown, ranked] = scoreReads(files, initial, plans, { paths: ['two'], edits: [edit('two', '33')] });
    expect(shown).toMatchObject({ allPaths: false, minimum: null, initialComplete: false });
    expect(ranked).toMatchObject({ allPaths: true, minimum: 1, initialComplete: false });
    expect(ranked.trials.map(r => r.complete)).toEqual([false, true]);
    const [already] = scoreReads(files, initial, plans, { paths: ['one'], edits: [edit('one', '11')] });
    expect(already).toMatchObject({ minimum: 0, initialComplete: true });
    expect(already.trials[0].complete).toBe(true);
    const [missing] = scoreReads(files, initial, plans, { paths: ['one'], edits: null });
    expect(missing).toMatchObject({ allPaths: true, minimum: null, initialComplete: false });
    expect(missing.trials.every(r => !r.complete)).toBe(true);
  });

  it('does not use a reference to choose which file gets the budget', () => {
    const plans = planReads(files, [], ['one', 'two'], [2]);
    const [, ranked] = scoreReads(files, [], plans, { paths: ['two'], edits: [edit('two', '3333')] });
    expect(ranked.minimum).toBe(1);
    expect(ranked.trials[0]).toEqual({ limit: 2, reads: 1, tokens: 2, complete: false });
    expect(JSON.stringify(plans)).not.toContain('never select this');
    expect(() => planReads(files, [file('missing', 'x')], ['one'])).toThrow(/Unexpected path/);
    expect(() => planReads(files, [], ['missing'])).toThrow(/source snapshot/);
  });
});
