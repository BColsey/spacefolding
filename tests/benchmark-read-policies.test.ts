import { describe, expect, it } from 'vitest';
import { limits } from '../benchmarks/edit-pilot/follow-up.js';
import { readPolicies, selectReads, selectWholeFiles } from '../benchmarks/pack-coverage.js';
import {
  checkReadRows, compareReads, planReadPolicies, scorePlans, summarizeReads,
  type ReadPolicy, type ReadReport, type ReadRow, type ReadTask,
} from '../benchmarks/read-policies.js';
import { estimateTokens } from '../src/providers/token-estimator.js';

const bytes = (texts: string[]) => texts.reduce((n, text) => n + Buffer.byteLength(text), 0);
const item = (path: string, text: string) => ({ path, text });
const input = (query: string, initial = [], ranked = ['a', 'b', 'c']) => ({ query, initial, ranked });
const files = new Map([['a', 'abcd'], ['b', 'xxxxxx\nxxxxxx\nxxxxxx\n'], ['c', '12345678']]);
const both = 'a\nneedle one\nb\nfiller\nc\nneedle two\nd\n';
const targets = new Map([['one', 'intro\nconst target = 1;\noutro\n'], ['big', both], ['p', 'abcdefgh\nij\n']]);

describe('follow-up read policies', () => {
  it('keeps the whole-file control and charges only the returned files', () => {
    for (const budget of [0, 5, 8, 100]) {
      const whole = selectReads(files, input(''), ['a', 'b', 'a', 'c'], 'whole', budget);
      expect(whole).toEqual({
        ...selectWholeFiles(files, ['a', 'b', 'c'].map(path => ({ path })), budget),
        items: selectWholeFiles(files, ['a', 'b', 'c'].map(path => ({ path })), budget).selected.length,
        examined: bytes(selectWholeFiles(files, ['a', 'b', 'c'].map(path => ({ path })), budget).selected.map(f => f.text)),
      });
    }
    expect(selectReads(files, input(''), ['a', 'b', 'c'], 'whole', 5)).toMatchObject({ tokens: 3, items: 2, examined: 12 });
    expect(() => selectReads(files, input(''), ['missing'], 'prefix', 5)).toThrow(/source snapshot/);
  });

  it('splits the remainder with a ceiling, reads whole files that fit their share and carries space forward', () => {
    const result = selectReads(files, input(''), ['a', 'b', 'c'], 'prefix', 5);
    expect(result).toEqual({
      selected: [item('a', 'abcd'), item('b', 'xxxxxx'), item('c', '12345678')], tokens: 5, items: 3, examined: 18,
    });
    // 8 tokens: shares 3, 4 and 3. The last file receives what the prefix left.
    expect(selectReads(files, input(''), ['a', 'b', 'c'], 'prefix', 8)).toEqual({
      selected: [item('a', 'abcd'), item('b', 'xxxxxx\nxxxxxx'), item('c', '12345678')], tokens: 7, items: 3, examined: 25,
    });
    expect(selectReads(files, input(''), ['a', 'b', 'c'], 'prefix', 0)).toMatchObject({ selected: [], tokens: 0, examined: 0 });
  });

  it('takes only complete opening lines and skips a prefix that has none', () => {
    expect(selectReads(targets, input(''), ['p'], 'prefix', 1)).toMatchObject({ selected: [], tokens: 0, examined: 0 });
    expect(selectReads(targets, input(''), ['p'], 'prefix', 2)).toMatchObject({
      selected: [item('p', 'abcdefgh')], tokens: 2, examined: 8,
    });
    expect(selectReads(targets, input(''), ['p'], 'prefix', 3)).toMatchObject({
      selected: [item('p', targets.get('p')!)], tokens: 3, examined: 12,
    });
  });

  it('scores a query window in every line of a candidate and skips a file without a match', () => {
    expect(selectReads(targets, input('target'), ['one'], 'match', 7)).toEqual({
      selected: [item('one', 'intro\nconst target = 1;\n[…]')], tokens: 7, items: 1, examined: 30,
    });
    expect(selectReads(targets, input('unrelated'), ['one'], 'match', 7)).toEqual({ selected: [], tokens: 0, items: 0, examined: 30 });
  });

  it('ignores lines already shown in the same file when scoring an unseen window', () => {
    const shown = [item('big', 'a\nneedle one\nb')];
    const match = selectReads(targets, input('needle', shown, ['big']), ['big'], 'match', 6);
    const unseen = selectReads(targets, input('needle', shown, ['big']), ['big'], 'unseen', 6);
    expect(match.selected[0].text).toContain('needle one');
    expect(unseen.selected[0].text).toContain('needle two');
    expect(unseen.selected[0].text).not.toContain('needle one');
    expect(estimateTokens(unseen.selected[0].text)).toBeLessThanOrEqual(6);
    // Another file's shown lines do not count for this path.
    expect(selectReads(targets, input('needle', [item('other', 'a\nneedle one\nb')], ['big']), ['big'], 'unseen', 6)
      .selected).toEqual(match.selected);
  });

  it('never spends more than the allowance and never returns an empty item', () => {
    const empty = new Map([['e', ''], ...targets]);
    for (const policy of readPolicies) {
      for (let budget = 0; budget <= 12; budget++) {
        const result = selectReads(empty, input('needle one two target'), ['e', 'big', 'one', 'p'], policy, budget);
        expect(result.tokens).toBeLessThanOrEqual(budget);
        expect(result.items).toBe(result.selected.length);
        expect(result.selected.every(s => estimateTokens(s.text) > 0)).toBe(true);
      }
    }
  });
});

describe('read-policy reports', () => {
  const edit = { path: 'one', before: 'needle here\nomega', after: 'never select this' };
  const sources = new Map([['one', 'alpha\nneedle here\nomega\nfiller\n']]);
  const request = { query: 'needle', initial: [], ranked: ['one'] };
  const measure = (items: { path: string; text: string }[]) => ({
    covered: items.some(i => i.path === edit.path && i.text.includes(edit.before)) ? 1 : 0,
    total: 1, hit: items.some(i => i.path === edit.path && i.text.includes(edit.before)), lines: 0, lineTotal: 0,
  });

  it('plans without the reference and scores each returned item on its own', () => {
    const plans = planReadPolicies(sources, request, [2, 3, 6, 8]);
    expect(JSON.stringify(plans)).not.toContain(edit.after);
    const scored = scorePlans(request, plans, measure);
    const hit = (policy: ReadPolicy) => scored.find(p => p.policy === policy && p.scope === 'ranked')!.trials.map(t => t.hit);
    expect(hit('whole')).toEqual([false, false, false, true]);
    expect(hit('prefix')).toEqual([false, false, true, true]);
    expect(hit('match')).toEqual([false, false, false, true]);
    expect(hit('unseen')).toEqual(hit('match'));
    expect(scored.every(p => p.initial.hit === false && p.trials.every(t => t.all === t.hit))).toBe(true);
    expect(scored.flatMap(p => p.trials).every(t => t.tokens <= t.limit)).toBe(true);
  });

  const strategies = ['structural', 'text'] as const;
  const scopes = ['shown', 'ranked'] as const;
  const matrix = (dataset: string, ids: string[], hit: (id: string, policy: ReadPolicy, scope: string, limit: number) => boolean) => {
    const tasks: ReadTask[] = ids.flatMap(id => strategies.map(strategy => ({
      dataset, id, strategy, initial: { covered: 0, total: 2, hit: false, all: false, lines: 0, lineTotal: 3 },
    })));
    const rows: ReadRow[] = tasks.flatMap(t => readPolicies.flatMap(policy => scopes.flatMap(scope => limits.map(limit => {
      const won = hit(t.id, policy, scope, limit);
      return { ...t.initial, dataset: t.dataset, id: t.id, strategy: t.strategy,
        policy, scope, limit, hit: won, covered: Number(won), items: Number(won), tokens: won ? 10 : 0, examined: won ? 40 : 0 };
    }))));
    return { tasks, rows };
  };
  const unseenVsWhole = (id: string, policy: ReadPolicy, scope: string, limit: number) =>
    scope === 'ranked' && limit === 4096 && (policy === 'unseen' ? id !== 'c' : policy === 'whole' && id === 'c');
  const report = (dataset: string, ids: string[]): ReadReport => {
    const { tasks, rows } = matrix(dataset, ids, unseenVsWhole);
    return {
      schemaVersion: 1, kind: 'read-policies', empiricalClaimMade: false, dataset, datasetSha256: 'sha',
      implementation: { build: 1 }, node: 'v22', snapshots: [],
      config: { embedding: { regime: 'test' }, budget: 1024, limits, policies: readPolicies, strategies, topK: 10, mode: 'focused' },
      tasks, rows, summary: summarizeReads(rows, tasks, () => ({})),
    };
  };

  it('pairs Unseen with Whole per strategy and keeps misses in the tallies', () => {
    const { tasks, rows } = matrix('d', ['a', 'b', 'c'], unseenVsWhole);
    const summary = summarizeReads(rows, tasks, () => ({}));
    expect(summary.map(g => g.strategy)).toEqual(['structural', 'text']);
    const [group] = summary;
    expect(group).toMatchObject({ tasks: 3, initial: { hits: 0, total: 6, lineTotal: 9 } });
    expect(group.policies.find(p => p.policy === 'unseen' && p.scope === 'ranked' && p.limit === 4096))
      .toMatchObject({ hits: 2, all: 0, covered: 2, total: 6, tokens: 20, items: 2, examined: 80 });
    expect(group.policies).toHaveLength(40);
    expect(group.paired.find(p => p.scope === 'ranked' && p.limit === 4096)).toMatchObject({
      gains: 2, losses: 1, ties: 0, unseen: { hits: 2, tokens: 20 }, whole: { hits: 1, tokens: 10, examined: 40 },
    });
    expect(group.paired.find(p => p.scope === 'ranked' && p.limit === 1024)).toMatchObject({ gains: 0, losses: 0, ties: 3 });
    expect(group.paired.find(p => p.scope === 'shown' && p.limit === 4096)).toMatchObject({ gains: 0, losses: 0, ties: 3 });
    expect(summarizeReads(rows, tasks, r => ({ id: r.id }))).toHaveLength(6);
    checkReadRows(rows, tasks, limits);
  });

  it('rejects incomplete, duplicated, drifted or inconsistent matrices', () => {
    const { tasks, rows } = matrix('d', ['a', 'b'], unseenVsWhole);
    for (const broken of [
      rows.slice(1), [...rows, rows[0]], rows.map((r, i) => i ? r : { ...r, total: 3 }),
      rows.map((r, i) => i ? r : { ...r, tokens: r.limit + 1 }), rows.map((r, i) => i ? r : { ...r, hit: true, covered: 0 }),
      rows.map((r, i) => i ? r : { ...r, all: true }), rows.map((r, i) => i ? r : { ...r, items: 1 }),
      rows.map((r, i) => i ? r : { ...r, id: 'zzz' }), rows.map(r => ({ ...r, lines: r.lineTotal + 1 })),
    ]) expect(() => checkReadRows(broken, tasks, limits)).toThrow();
    expect(() => checkReadRows(rows, tasks, [1024])).toThrow(/Incomplete/);
    expect(() => checkReadRows(rows, [...tasks, tasks[0]], limits)).toThrow(/duplicate/);
    const missing = rows.filter(r => !(r.id === 'a' && r.policy === 'unseen' && r.scope === 'shown' && r.limit === 8192));
    expect(() => summarizeReads(missing, tasks, () => ({}))).toThrow(/Incomplete/);
    expect(() => summarizeReads(rows, tasks.slice(0, 1), () => ({}))).toThrow(/disagree/);
  });

  it('pools reports only from one build and setting, per dataset and overall', () => {
    const a = report('d1', ['a', 'b']), b = report('d2', ['c']);
    const pooled = compareReads([a, b]);
    expect(pooled.datasets).toEqual([{ dataset: 'd1', datasetSha256: 'sha', tasks: 2 }, { dataset: 'd2', datasetSha256: 'sha', tasks: 1 }]);
    expect(pooled.projects.map(g => [g.dataset, g.tasks])).toEqual([['d1', 2], ['d1', 2], ['d2', 1], ['d2', 1]]);
    expect(pooled.contrasts.map(c => [c.dataset, c.strategy, c.tasks])).toEqual([['d1', 'structural', 2], ['d1', 'text', 2], ['d2', 'structural', 1], ['d2', 'text', 1]]);
    const mixed = pooled.contrasts[0].contrasts.find(c => c.scope === 'ranked' && c.limit === 4096)!;
    expect(mixed.unseenMinusWhole.hit).toMatchObject({ mean: 1, low: 1, high: 1, excludesZero: true });
    expect(mixed.unseenMinusWhole.all.mean).toBe(0);
    expect(pooled.contrasts[2].contrasts.find(c => c.scope === 'ranked' && c.limit === 4096)!.unseenMinusWhole.hit)
      .toMatchObject({ mean: -1, low: -1, high: -1, excludesZero: true });
    expect(pooled.pooledContrasts.map(c => [c.strategy, c.tasks])).toEqual([['structural', 3], ['text', 3]]);
    expect(pooled.pooledContrasts[0].contrasts.find(c => c.scope === 'ranked' && c.limit === 4096)!.unseenMinusWhole.hit.mean)
      .toBeCloseTo(1 / 3);
    expect(pooled.pooled.map(g => [g.strategy, g.tasks])).toEqual([['structural', 3], ['text', 3]]);
    expect(pooled.pooled[0].paired.find(p => p.scope === 'ranked' && p.limit === 4096)).toMatchObject({ gains: 2, losses: 1, ties: 0 });
    expect(pooled.projects[0].paired).toEqual(a.summary[0].paired);
    expect(pooled.projects.map(g => g.dataset)).toEqual(['d1', 'd1', 'd2', 'd2']);
    expect(() => compareReads([])).toThrow(/No reports/);
    expect(() => compareReads([a, { ...b, config: { ...b.config, mode: 'broad' } }])).toThrow(/Mixed settings/);
    expect(() => compareReads([a, { ...b, implementation: { build: 2 } }])).toThrow(/Mixed builds/);
    expect(() => compareReads([a, { ...b, dataset: 'd1' }])).toThrow(/Duplicate datasets/);
    expect(() => compareReads([a, { ...b, summary: [] }])).toThrow(/Summary mismatch/);
    expect(() => compareReads([{ ...a, kind: 'other' }, b])).toThrow(/Wrong report/);
  });
});
