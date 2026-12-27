/** Extra reads after a fixed 1,024-token pack. Development diagnostic only.
 * Selectors see the public query, the initial pack, candidate paths and
 * pre-fix source. Fixes, annotations and answers only score what came back.
 * No editor runs and no change to retrieval or defaults. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { frozenReadCases, limits, readScopes } from './edit-pilot/follow-up.js';
import { visibleEdits } from './edit-pilot/reference-edits.js';
import { canonicalJson, readImplementationIdentity } from './input-identity.js';
import {
  coveredRegions, evidenceTargets, readPolicies, runCoverage, selectReads,
  type PackCoverageReport, type ReadInput, type ReadPolicy,
} from './pack-coverage.js';
import { pairedDiffCI } from './paired-bootstrap.js';

const root = resolve(fileURLToPath(import.meta.url), '../..');
const strategies = ['structural', 'text'] as const;
const scopes = ['shown', 'ranked'] as const;
const budget = 1024;
type Strategy = typeof strategies[number];
type Scope = typeof scopes[number];
type Source = { path: string; text: string };
/** `hit` is the countable unit: every required literal match (calibration)
 * or at least one complete reference (public). `all` needs every reference.
 * Tasks without targets or with no encoding stay in the data as misses. */
type Evidence = { covered: number; total: number; hit: boolean; all: boolean; lines: number; lineTotal: number };
type Measure = (items: Source[]) => Omit<Evidence, 'all'>;
export type ReadRow = Evidence & {
  dataset: string; id: string; strategy: Strategy; policy: ReadPolicy; scope: Scope;
  limit: number; items: number; tokens: number; examined: number;
};
export type ReadTask = { dataset: string; id: string; strategy: Strategy; initial: Evidence };
type Keys = (item: Pick<ReadRow, 'dataset' | 'id' | 'strategy'>) => Record<string, string | number>;
type Config = {
  embedding: unknown; budget: number; limits: number[]; policies: readonly ReadPolicy[];
  strategies: readonly Strategy[]; topK: number; mode: string;
};
export type ReadSummary = ReturnType<typeof summarizeReads>;
export type ReadReport = {
  schemaVersion: 1; kind: 'read-policies'; empiricalClaimMade: false;
  dataset: string; datasetSha256: string; candidates?: string; implementation: unknown; node: string; config: Config;
  snapshots?: PackCoverageReport['snapshots']; tasks: ReadTask[]; rows: ReadRow[]; summary: ReadSummary;
};
export type ReadPlan = { scope: Scope; policy: ReadPolicy;
  trials: Array<ReturnType<typeof selectReads> & { limit: number }> };

/** Plan with public inputs alone. The reference only reaches `scorePlans`. */
export function planReadPolicies(files: ReadonlyMap<string, string>, input: ReadInput, budgets = limits): ReadPlan[] {
  return readScopes(input.initial, input.ranked).flatMap(({ scope, paths }) => readPolicies.map(policy => ({
    scope, policy, trials: budgets.map(limit => ({ limit, ...selectReads(files, input, paths, policy, limit) })),
  })));
}

// Every returned item stands alone. Joining separate excerpts never earns a hit.
export function scorePlans(input: ReadInput, plans: ReadPlan[], measure: Measure) {
  const evidence = (items: Source[]): Evidence => {
    const { covered, total, hit, lines, lineTotal } = measure(items);
    const all = total > 0 && covered === total;
    assert(covered <= total && lines <= lineTotal && (!hit || covered > 0));
    return { covered, total, hit, all, lines, lineTotal };
  };
  return plans.map(({ scope, policy, trials }) => ({
    scope, policy, initial: evidence(input.initial),
    trials: trials.map(({ limit, selected, tokens, items, examined }) => {
      assert(tokens <= limit);
      return { limit, items, tokens, examined, ...evidence([...input.initial, ...selected]) };
    }),
  }));
}

function collect(dataset: string, id: string, strategy: Strategy, scored: ReturnType<typeof scorePlans>) {
  return {
    task: { dataset, id, strategy, initial: scored[0].initial } as ReadTask,
    rows: scored.flatMap(({ scope, policy, trials }) =>
      trials.map(trial => ({ dataset, id, strategy, scope, policy, ...trial }))) as ReadRow[],
  };
}

export async function calibrationReadReport(dir: string): Promise<ReadReport> {
  const { cases, requests, candidates } = frozenReadCases(dir);
  const dataset = 'qualification-v2';
  const tasks: ReadTask[] = [], rows: ReadRow[] = [];
  for (const { id, files, arms, reference } of cases) {
    // Select with public inputs first. Reconstruct the reviewed edit afterwards.
    const inputs = arms.map(arm => ({ ...arm, plans: planReadPolicies(files, arm.input) }));
    const { edits } = reference();
    const targets = evidenceTargets(files, edits?.map(({ path, before }) => ({ path, text: before })) ?? []);
    const measure: Measure = items => {
      const covered = edits ? visibleEdits(edits, items) : 0;
      const total = edits?.length ?? 0;
      return { covered, total, hit: covered > 0 && covered === total, lines: targets.count(items), lineTotal: targets.lines };
    };
    for (const { arm, input, plans } of inputs) {
      const { task, rows: more } = collect(dataset, id, arm, scorePlans(input, plans, measure));
      tasks.push(task); rows.push(...more);
    }
  }
  const config: Config = {
    embedding: { regime: 'local', frozenRequests: true }, budget, limits, policies: readPolicies,
    strategies, topK: 10, mode: 'focused',
  };
  checkReadRows(rows, tasks, limits);
  return {
    schemaVersion: 1, kind: 'read-policies', empiricalClaimMade: false,
    dataset, datasetSha256: requests, candidates, implementation: await readImplementationIdentity(root),
    node: process.version, config, tasks, rows, summary: summarizeReads(rows, tasks, () => ({})),
  };
}

export async function contextbenchReadReport(args: string[]): Promise<ReadReport> {
  const tasks: ReadTask[] = [], rows: ReadRow[] = [];
  const coverage = await runCoverage(args, [budget], (input, targets, { id, strategy }) => {
    const measure: Measure = items => {
      const covered = coveredRegions(targets.regions, items).length;
      return { covered, total: targets.regions.length, hit: covered > 0,
        lines: targets.count(items), lineTotal: targets.lines };
    };
    const { task, rows: more } = collect('', id, strategy, scorePlans(input, planReadPolicies(targets.files, input), measure));
    tasks.push(task); rows.push(...more);
  });
  for (const item of [...tasks, ...rows]) item.dataset = coverage.dataset;
  const config: Config = {
    embedding: coverage.config.embedding, budget, limits, policies: readPolicies, strategies,
    topK: coverage.config.topK, mode: coverage.config.mode,
  };
  checkReadRows(rows, tasks, limits);
  return {
    schemaVersion: 1, kind: 'read-policies', empiricalClaimMade: false,
    dataset: coverage.dataset, datasetSha256: coverage.datasetSha256,
    implementation: coverage.implementation, node: coverage.node, config,
    snapshots: coverage.snapshots, tasks, rows, summary: summarizeReads(rows, tasks, () => ({})),
  };
}

const sum = <T>(items: T[], get: (item: T) => number) => items.reduce((n, item) => n + get(item), 0);
const tally = (items: Evidence[]) => ({
  hits: items.filter(r => r.hit).length, all: items.filter(r => r.all).length,
  covered: sum(items, r => r.covered), total: sum(items, r => r.total),
  lines: sum(items, r => r.lines), lineTotal: sum(items, r => r.lineTotal),
});
const cost = (rows: ReadRow[]) => ({
  tokens: sum(rows, r => r.tokens), items: sum(rows, r => r.items), examined: sum(rows, r => r.examined),
});

function groupBy<T extends Parameters<Keys>[0]>(items: T[], keys: (item: T) => Record<string, string | number>) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = canonicalJson(keys(item));
    const group = groups.get(key);
    if (group) group.push(item); else groups.set(key, [item]);
  }
  return groups;
}

/** Equal weight per task, by search strategy and any extra keys. Scores at
 * different limits are correlated observations of the same tasks, not
 * independent evidence. The paired contrast is Unseen against Whole. */
export function summarizeReads(rows: ReadRow[], tasks: ReadTask[], keys: Keys, budgets = limits) {
  const by = (item: Parameters<Keys>[0]) => ({ strategy: item.strategy, ...keys(item) });
  const rowGroups = groupBy(rows, by), taskGroups = groupBy(tasks, by);
  assert.deepEqual([...rowGroups.keys()].sort(), [...taskGroups.keys()].sort(), 'Rows and tasks disagree');
  return [...taskGroups].map(([key, group]) => {
    const selected = rowGroups.get(key)!;
    const cell = (policy: ReadPolicy, scope: Scope, limit: number) =>
      selected.filter(r => r.policy === policy && r.scope === scope && r.limit === limit);
    assert(readPolicies.every(p => scopes.every(s => budgets.every(l => cell(p, s, l).length === group.length))),
      'Incomplete read matrix');
    return {
      ...by(group[0]), tasks: group.length, initial: tally(group.map(t => t.initial)),
      policies: readPolicies.flatMap(policy => scopes.flatMap(scope => budgets.map(limit => {
        const c = cell(policy, scope, limit);
        return { policy, scope, limit, ...tally(c), ...cost(c) };
      }))),
      paired: scopes.flatMap(scope => budgets.map(limit => {
        const unseen = cell('unseen', scope, limit);
        const whole = cell('whole', scope, limit);
        const pairs = unseen.map(u => [u, whole.find(w => w.id === u.id)!] as const);
        const gains = pairs.filter(([u, w]) => u.hit && !w.hit).length;
        const losses = pairs.filter(([u, w]) => !u.hit && w.hit).length;
        return {
          scope, limit, gains, losses, ties: pairs.length - gains - losses,
          unseen: { ...tally(unseen), ...cost(unseen) }, whole: { ...tally(whole), ...cost(whole) },
        };
      })),
    };
  });
}

/** Completeness and consistency of one report's matrix. This cannot
 * authenticate a report or recreate the source. Replay for that. */
export function checkReadRows(rows: ReadRow[], tasks: ReadTask[], budgets: number[]) {
  const key = (r: { id: string; strategy: string; policy?: string; scope?: string; limit?: number }) =>
    [r.id, r.strategy, r.policy, r.scope, r.limit].join(' ');
  assert(tasks.length && tasks.every(t => typeof t.id === 'string' && t.id) && new Set(tasks.map(key)).size === tasks.length,
    'Empty or duplicate task rows');
  assert.equal(new Set(rows.map(key)).size, rows.length, 'Duplicate read rows');
  assert.equal(rows.length, tasks.length * readPolicies.length * scopes.length * budgets.length, 'Incomplete read matrix');
  const initial = new Map(tasks.map(t => [`${t.id} ${t.strategy}`, t]));
  const valid = (e: Evidence, label: string) => assert(
    [e.covered, e.total, e.lines, e.lineTotal].every(n => Number.isSafeInteger(n) && n >= 0)
    && e.covered <= e.total && e.lines <= e.lineTotal && (!e.hit || e.covered > 0)
    && e.all === (e.total > 0 && e.covered === e.total), `Inconsistent evidence for ${label}`);
  for (const task of tasks) valid(task.initial, `${task.id} ${task.strategy}`);
  for (const row of rows) {
    const label = `${row.id} ${row.strategy} ${row.policy} ${row.scope} ${row.limit}`;
    const task = initial.get(`${row.id} ${row.strategy}`);
    assert(task && task.dataset === row.dataset, `Unpaired row ${label}`);
    valid(row, label);
    assert([row.items, row.tokens, row.examined].every(n => Number.isSafeInteger(n) && n >= 0)
      && row.tokens <= row.limit && (row.items === 0) === (row.tokens === 0), `Invalid spend for ${label}`);
    assert(row.total === task.initial.total && row.lineTotal === task.initial.lineTotal, `Target drift for ${label}`);
  }
}

/** Paired intervals for the countable contrasts against Whole, with equal
 * weight per task. They describe these tasks, not independent evidence. */
export function contrastReads(rows: ReadRow[], keys: Keys, budgets = limits) {
  const groups = groupBy(rows, (r: ReadRow) => ({ strategy: r.strategy, ...keys(r) }));
  return [...groups].map(([key, group]) => ({
    ...JSON.parse(key), tasks: new Set(group.map(r => `${r.id} ${r.strategy}`)).size,
    contrasts: scopes.flatMap(scope => budgets.map(limit => {
      const hits = (policy: ReadPolicy, metric: 'hit' | 'all') => new Map(group
        .filter(r => r.scope === scope && r.limit === limit && r.policy === policy)
        .map(r => [`${r.id} ${r.strategy}`, Number(r[metric])]));
      const contrast = (policy: ReadPolicy) => Object.fromEntries((['hit', 'all'] as const).map(metric => {
        const arm = hits(policy, metric), control = hits('whole', metric);
        return [metric, pairedDiffCI([...arm.values()], [...arm.keys()].map(k => control.get(k)!),
          `${key}:${policy}:${metric}:${scope}:${limit}`)];
      }));
      return { scope, limit, unseenMinusWhole: contrast('unseen'), matchMinusWhole: contrast('match') };
    })),
  }));
}

export function compareReads(reports: ReadReport[]) {
  assert(reports.length, 'No reports to compare');
  const [reference] = reports;
  const ids = (report: ReadReport) => [...new Set(report.tasks.map(t => t.id))];
  for (const report of reports) {
    assert(report.kind === 'read-policies' && report.schemaVersion === 1, 'Wrong report kind');
    assert.deepEqual(report.implementation, reference.implementation, 'Mixed builds');
    assert.equal(report.node, reference.node, 'Mixed Node versions');
    assert.deepEqual(report.config, reference.config, 'Mixed settings');
    checkReadRows(report.rows, report.tasks, report.config.limits);
    assert.deepEqual(report.summary, summarizeReads(report.rows, report.tasks, () => ({}), report.config.limits),
      `Summary mismatch in ${report.dataset}`);
  }
  assert.equal(new Set(reports.map(r => r.dataset)).size, reports.length, 'Duplicate datasets');
  const rows = reports.flatMap(r => r.rows), tasks = reports.flatMap(r => r.tasks);
  return {
    schemaVersion: 1, kind: 'paired-read-policies', empiricalClaimMade: false,
    implementation: reference.implementation, node: reference.node, config: reference.config,
    datasets: reports.map(r => ({ dataset: r.dataset, datasetSha256: r.datasetSha256, tasks: ids(r).length })),
    projects: summarizeReads(rows, tasks, r => ({ dataset: r.dataset }), reference.config.limits),
    pooled: summarizeReads(rows, tasks, () => ({}), reference.config.limits),
    contrasts: contrastReads(rows, r => ({ dataset: r.dataset }), reference.config.limits),
    pooledContrasts: contrastReads(rows, () => ({}), reference.config.limits),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, ...args] = process.argv.slice(2);
  const run = async (): Promise<unknown> => {
    if (mode === '--calibration' && args.length === 1) return calibrationReadReport(args[0]);
    if (mode === '--contextbench' && args.length === 2) return contextbenchReadReport(['--contextbench', ...args]);
    if (mode === '--compare' && args.length) return compareReads(args.map(file => JSON.parse(readFileSync(file, 'utf8'))));
    throw new Error('Usage: read-policies.ts --calibration <run-directory> | --contextbench <input.json> <repository>'
      + ' | --compare <report.json>...');
  };
  run().then(report => console.log(JSON.stringify(report, null, 2)))
    .catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
}
