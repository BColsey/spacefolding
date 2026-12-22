/** Pool paired ContextBench reports by issue, retaining zero-coverage tasks.
 * These consistency checks cannot authenticate the reports or recreate the
 * original source. Replaying pack-coverage.ts is still required for that.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pairedDiffCI } from './paired-bootstrap.js';
import { projections, summarize, type PackCoverageReport } from './pack-coverage.js';

type Row = PackCoverageReport['rows'][number];
const budgets = [512, 1024, 2048, 4096];
const strategies = ['structural', 'text'] as const;
const providers = ['deterministic', 'local'] as const;

export function compareRows(rows: Row[]) {
  // Equal weight per issue. A long list of annotations cannot dominate this
  // contrast. Keep complete-region and line counts alongside it.
  assert(rows.length, 'No observations to compare');
  const hits = (arm: 'packed' | 'prefix' | 'rankedFiles') => rows.map(r => Number(r[arm].length > 0));
  return {
    ...summarize(rows),
    taskHitRateVsPrefix: pairedDiffCI(hits('packed'), hits('prefix'), 'any-complete-region'),
    taskHitRateVsFiles: pairedDiffCI(hits('packed'), hits('rankedFiles'), 'any-complete-region'),
  };
}

export function checkRows(rows: Row[], ids: string[]) {
  assert(ids.length && ids.every(id => typeof id === 'string' && id) && new Set(ids).size === ids.length,
    'Empty or duplicate issue IDs');
  assert.equal(rows.length, ids.length * strategies.length * budgets.length, 'Incomplete coverage matrix');
  const summary = [];
  const targets = new Map<string, number[]>();
  for (const strategy of strategies) {
    const pools = new Map<string, Row>();
    for (const budget of budgets) {
      const cell = rows.filter(row => row.strategy === strategy && row.budget === budget);
      assert.deepEqual(cell.map(row => row.id), ids, 'Unpaired issue rows');
      for (const row of cell) {
        const label = `${row.id} ${strategy} ${budget}`;
        const counts = [row.regions, row.lines.eligible];
        if (targets.has(row.id)) assert.deepEqual(counts, targets.get(row.id), `Target drift for ${label}`);
        targets.set(row.id, counts);
        const first = pools.get(row.id);
        if (first) {
          assert.equal(row.poolSha256, first.poolSha256, `Pool drift for ${label}`);
          assert.deepEqual(row.pool, first.pool, `Pool hits differ for ${label}`);
          assert.equal(row.lines.pool, first.lines.pool, `Pool lines differ for ${label}`);
        }
        pools.set(row.id, row);
        assert([row.regions, row.tokens, row.prefixTokens, row.wholeTokens, row.fileTokens, row.fileCount, ...Object.values(row.lines)]
          .every(n => Number.isSafeInteger(n) && n >= 0), `Invalid counts for ${label}`);
        assert(row.fileTokens <= budget && row.lines.rankedFiles <= row.lines.eligible &&
          (row.fileCount > 0 ? row.fileTokens >= row.fileCount :
            row.fileTokens === 0 && !row.rankedFiles.length && !row.lines.rankedFiles),
          `Invalid whole-file control for ${label}`);
        assert(row.wholeTokens <= row.prefixTokens && row.prefixTokens <= row.tokens && row.tokens <= budget,
          `Inconsistent token allocation for ${label}`);
        for (const arm of ['whole', 'prefix', 'packed', 'pool', 'rankedFiles'] as const) {
          const indices = row[arm];
          assert(new Set(indices).size === indices.length &&
            indices.every(i => Number.isSafeInteger(i) && i >= 0 && i < row.regions), `Invalid region for ${label}`);
        }
        for (const arm of ['prefix', 'packed'] as const) {
          assert(row.whole.every(i => row[arm].includes(i)) && row[arm].every(i => row.pool.includes(i)),
            `Region outside candidate pool or missing whole chunk for ${label}`);
          const lines = row.lines;
          assert(lines.whole <= lines[arm] && lines[arm] <= lines.pool && lines.pool <= lines.eligible,
            `Invalid evidence line counts for ${label}`);
        }
      }
      summary.push({ strategy, budget, ...summarize(cell) });
    }
  }
  return summary;
}

function compare(dir: string) {
  const groups: Record<string, Row[]> = { local: [], deterministic: [], text: [] };
  let reference: PackCoverageReport | undefined;
  const configs = new Map<string, PackCoverageReport['config']>();
  const projects = [];
  for (const { project, sha256, issues } of projections) {
    const name = project.split('/')[1];
    const [deterministic, local] = providers.map(provider => {
      const file = join(dir, `${name}-${provider}.json`);
      const report: PackCoverageReport = JSON.parse(readFileSync(file, 'utf8'));
      reference ??= report;
      assert(report.kind === 'pre-fix-pack-coverage' && report.schemaVersion === 2 &&
        report.dataset === 'ContextBench/' + project && report.datasetSha256 === sha256, `Wrong dataset in ${file}`);
      assert.deepEqual(report.implementation, reference.implementation, `Mixed builds in ${file}`);
      assert.equal(report.node, reference.node, `Mixed Node versions in ${file}`);
      const { config, rows, snapshots } = report;
      assert(config.embedding.regime === provider && config.artifacts.complete && snapshots.length === issues &&
        snapshots.every(s => s.vectors.complete && s.excluded && s.numbered !== undefined), `Incomplete run in ${file}`);
      if (configs.has(provider)) assert.deepEqual(config, configs.get(provider), `Mixed settings in ${file}`);
      configs.set(provider, config);
      assert.deepEqual(checkRows(rows, snapshots.map(s => s.id)), report.summary, `Summary mismatch in ${file}`);
      groups[provider].push(...rows.filter(row => row.strategy === 'structural'));
      return report;
    });
    const sharedConfig = ({ config: { embedding, artifacts, ...shared } }: PackCoverageReport) => shared;
    assert.deepEqual(sharedConfig(deterministic), sharedConfig(local), `Different retrieval settings for ${project}`);
    assert.deepEqual(deterministic.snapshots, local.snapshots, `Different snapshots for ${project}`);
    const text = (report: PackCoverageReport) => report.rows.filter(row => row.strategy === 'text');
    assert.deepEqual(text(deterministic), text(local), `Text control differs for ${project}`);
    groups.text.push(...text(deterministic));
    const tasks = deterministic.rows.filter(r => r.strategy === 'text' && r.budget === budgets[0]);
    const { snapshots } = deterministic;
    const excluded = { outsideScope: 0, missingFile: 0, unaligned: 0, duplicate: 0 };
    for (const key of Object.keys(excluded) as Array<keyof typeof excluded>) {
      excluded[key] = snapshots.reduce((n, s) => n + s.excluded![key], 0);
    }
    const regions = tasks.reduce((n, r) => n + r.regions, 0);
    projects.push({
      project, issues, withRegions: tasks.filter(r => r.regions > 0).length,
      annotations: Object.values(excluded).reduce((n, v) => n + v, regions),
      regions, numbered: snapshots.reduce((n, s) => n + s.numbered!, 0), excluded,
    });
  }
  const summary = Object.entries(groups).flatMap(([method, rows]) =>
    budgets.map(budget => ({ method, budget, ...compareRows(rows.filter(r => r.budget === budget)) })));
  return { schemaVersion: 1, kind: 'paired-pack-coverage', empiricalClaimMade: false,
    implementation: reference!.implementation, node: reference!.node, configs: Object.fromEntries(configs), projects, summary };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: compare-pack-coverage.ts <report-directory>');
    console.log(JSON.stringify(compare(process.argv[2]), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
