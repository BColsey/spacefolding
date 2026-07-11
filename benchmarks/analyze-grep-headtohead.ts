/**
 * Phase 8 grep head-to-head analyzer.
 *
 * Reads evaluate.ts JSON outputs (original + --symbol-removed ablation pairs) and
 * computes the launch-artifact numbers: mean tokens-to-first-correct-file (matched-
 * context headline for grep, chunk-based for structural; whole-file as grep's
 * secondary column), recall@10 / hits@1, recall@budget, the symbol-removed collapse,
 * and the paired-bootstrap CI for structural − grep on tokens-to-first-correct-file
 * (the crossover test). Pairs original/ablated runs by filename suffix.
 *
 * Usage:
 *   npx tsx benchmarks/analyze-grep-headtohead.ts /tmp/gh2h/typescript-1k.json /tmp/gh2h/typescript-1k-ablated.json ...
 *
 * Filename convention: <label>.json (original) and <label>-ablated.json (ablation).
 * Prints a markdown summary to stdout.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pairedDiffCI } from './paired-bootstrap.js';
import type { EvaluationReport, EvalResult, StrategySummary, TokenCost } from './evaluate.js';

interface Run {
  label: string;
  ablated: boolean;
  seed: string;
  report: EvaluationReport;
}

const UNIT_INTERVAL_METRICS = [
  'recallAt5',
  'recallAt10',
  'recallAt20',
  'precisionAt5',
  'precisionAt10',
  'precisionAt20',
  'ndcgAt10',
  'ndcgAt20',
  'mrr',
  'hitsAt1',
  'hitsAt5',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireFiniteUnitMetric(value: unknown, label: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${label} must be a finite number in [0,1]`);
  }
}

function requireFiniteNonNegative(value: unknown, label: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a finite non-negative number`);
  }
}

function validateMetrics(value: unknown, label: string): void {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  for (const metric of UNIT_INTERVAL_METRICS) {
    requireFiniteUnitMetric(value[metric], `${label}.${metric}`);
  }
  requireFiniteNonNegative(value.avgResults, `${label}.avgResults`);
}

function validateOptionalTokenNumber(value: unknown, label: string): void {
  if (value !== null) requireFiniteNonNegative(value, label);
}

function validateTokenArray(value: unknown, label: string): void {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  for (const [index, tokenCost] of value.entries()) {
    requireFiniteNonNegative(tokenCost, `${label}[${index}]`);
  }
}

function validateTokenCost(value: unknown, label: string): void {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  requireFiniteNonNegative(value.chunksReturned, `${label}.chunksReturned`);
  requireFiniteNonNegative(value.totalTokens, `${label}.totalTokens`);
  validateOptionalTokenNumber(value.tokensToFirstHit, `${label}.tokensToFirstHit`);
  requireFiniteNonNegative(value.avgChunkTokens, `${label}.avgChunkTokens`);

  if (value.tokensByRank !== undefined) validateTokenArray(value.tokensByRank, `${label}.tokensByRank`);
  if (value.wholeFileTokensToFirstHit !== undefined) {
    validateOptionalTokenNumber(value.wholeFileTokensToFirstHit, `${label}.wholeFileTokensToFirstHit`);
  }
  if (value.wholeFileTokensByRank !== undefined) {
    validateTokenArray(value.wholeFileTokensByRank, `${label}.wholeFileTokensByRank`);
  }
  if (value.wholeFileTotalTokens !== undefined) {
    requireFiniteNonNegative(value.wholeFileTotalTokens, `${label}.wholeFileTotalTokens`);
  }
}

function validateStrategySummaryInput(summary: unknown, label: string): void {
  if (!isRecord(summary)) throw new Error(`${label} must be an object`);
  if (typeof summary.strategy !== 'string' || summary.strategy.trim().length === 0) {
    throw new Error(`${label}.strategy must be a non-empty string`);
  }
  validateMetrics(summary.averages, `${label}.averages`);
  if (!Array.isArray(summary.results) || summary.results.length === 0) {
    throw new Error(`${label}.results must be a non-empty array`);
  }
  const tokenCostRequired = summary.strategy === 'structural' || summary.strategy === 'grep';
  for (const [index, result] of summary.results.entries()) {
    const resultLabel = `${label}.results[${index}]`;
    if (!isRecord(result)) throw new Error(`${resultLabel} must be an object`);
    validateMetrics(result.metrics, `${resultLabel}.metrics`);
    if (!isRecord(result.details)) throw new Error(`${resultLabel}.details must be an object`);
    const tokenCost = result.details.tokenCost;
    if (tokenCostRequired || tokenCost !== undefined) {
      validateTokenCost(tokenCost, `${resultLabel}.details.tokenCost`);
    }
    if (!Array.isArray(result.details.relevantPaths)) {
      throw new Error(`${resultLabel}.details.relevantPaths must be an array`);
    }
    if (!Array.isArray(result.details.hitDetails)) {
      throw new Error(`${resultLabel}.details.hitDetails must be an array`);
    }
    for (const [hitIndex, hit] of result.details.hitDetails.entries()) {
      if (!isRecord(hit) || !Number.isSafeInteger(hit.rank) || (hit.rank as number) < 1) {
        throw new Error(`${resultLabel}.details.hitDetails[${hitIndex}].rank must be a positive integer`);
      }
      if (isRecord(tokenCost) && Array.isArray(tokenCost.tokensByRank)
        && (hit.rank as number) > tokenCost.tokensByRank.length) {
        throw new Error(`${resultLabel}.details.hitDetails[${hitIndex}].rank exceeds tokenCost.tokensByRank`);
      }
    }
  }
}

function validateReportInput(report: unknown, label: string): asserts report is EvaluationReport {
  if (!isRecord(report)) throw new Error(`${label}: report must be an object`);
  if (!Array.isArray(report.strategies)) throw new Error(`${label}: strategies must be an array`);
  for (const [index, summary] of report.strategies.entries()) {
    validateStrategySummaryInput(summary, `${label} strategies[${index}]`);
  }
}

function loadRun(path: string): Run {
  const raw = readFileSync(path, 'utf-8');
  if (raw.trim().length === 0) throw new Error(`empty (still being written?): ${path}`);
  const report: unknown = JSON.parse(raw);
  const base = path.replace(/\.json$/, '').replace(/[^a-zA-Z0-9_.-]+$/, '');
  const ablated = base.endsWith('-ablated');
  let label = ablated ? base.slice(0, -'-ablated'.length) : base;
  // Seed suffix -sNN (multi-seed runs); strip it for the base label + track it.
  const seedMatch = label.match(/-s(\d+)$/);
  const seed = seedMatch ? seedMatch[1] : '42';
  if (seedMatch) label = label.slice(0, -seedMatch[0].length);
  // Use just the final path component for a clean table label.
  const short = label.split('/').pop() ?? label;
  validateReportInput(report, short);
  return { label: short, ablated, seed, report };
}

const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Per-task tokensToFirstHit (null excluded) — matched-context for grep, chunk for structural. */
function perTaskTTH(strategy: EvalResult[], field: keyof TokenCost = 'tokensToFirstHit'): number[] {
  return strategy
    .map((r) => r.details.tokenCost?.[field])
    .filter((v): v is number => typeof v === 'number');
}

function firstHitRate(strategy: EvalResult[], field: keyof TokenCost = 'tokensToFirstHit'): number | null {
  if (strategy.length === 0) return null;
  const hits = strategy.filter((r) => typeof r.details.tokenCost?.[field] === 'number').length;
  return hits / strategy.length;
}

function bytewiseSorted(values: readonly string[]): string[] {
  return [...values].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
}

function exactStrategy(report: EvaluationReport, strategy: 'structural' | 'grep', label: string): StrategySummary {
  const matches = report.strategies.filter((summary) => summary.strategy === strategy);
  if (matches.length !== 1) {
    throw new Error(`${label}: expected exactly one ${strategy} strategy summary; found ${matches.length}`);
  }
  return matches[0];
}

function validatedTaskIds(results: EvalResult[], label: string): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const result of results) {
    if (typeof result.taskId !== 'string' || result.taskId.trim().length === 0) {
      throw new Error(`${label} has an invalid taskId`);
    }
    if (seen.has(result.taskId)) duplicates.add(result.taskId);
    else seen.add(result.taskId);
  }
  if (duplicates.size > 0) {
    throw new Error(`${label} has duplicate taskId(s): ${bytewiseSorted([...duplicates]).join(', ')}`);
  }
  return bytewiseSorted([...seen]);
}

function validateRunTaskSets(run: Run): string[] {
  const label = `${run.label}-s${run.seed}${run.ablated ? '-ablated' : ''}`;
  const structural = exactStrategy(run.report, 'structural', label);
  const grep = exactStrategy(run.report, 'grep', label);
  const structuralIds = validatedTaskIds(structural.results, `${label} structural report`);
  const grepIds = validatedTaskIds(grep.results, `${label} grep report`);
  if (structuralIds.length !== grepIds.length
    || structuralIds.some((taskId, index) => taskId !== grepIds[index])) {
    throw new Error(`${label}: structural and grep task-id sets must be identical`);
  }
  return structuralIds;
}

/** recall@budget for grep: gold files whose cumulative token rank <= budget. */
function recallAtBudgetFor(strategy: EvalResult[], budget: number): number | null {
  const vals = strategy
    .filter((r) => r.details.tokenCost?.tokensByRank)
    .map((r) => {
      const tc = r.details.tokenCost!;
      const hitRanks = r.details.hitDetails.map((h) => h.rank);
      const gold = r.details.relevantPaths.length;
      if (gold === 0) return null;
      const within = hitRanks.filter((rk) => tc.tokensByRank![rk - 1] <= budget).length;
      return within / gold;
    })
    .filter((v): v is number => v !== null);
  return mean(vals);
}

function pairedTTHCI(structural: EvalResult[], grep: EvalResult[]): { mean: number; low: number; high: number; excludesZero: boolean; n: number } | null {
  // Pair by taskId; both must have a non-null tokensToFirstHit.
  const gById = new Map(grep.map((r) => [r.taskId, r]));
  const a: number[] = [];
  const b: number[] = [];
  for (const s of structural) {
    const g = gById.get(s.taskId);
    const st = s.details.tokenCost?.tokensToFirstHit;
    const gt = g?.details.tokenCost?.tokensToFirstHit;
    if (typeof st === 'number' && typeof gt === 'number') { a.push(st); b.push(gt); }
  }
  if (a.length < 2) return null;
  const ci = pairedDiffCI(a, b, 'tokensToFirstHit');
  return { ...ci, n: a.length };
}

// ── analysis ─────────────────────────────────────────────────
export function analyzeGrepHeadToHead(paths: string[]): string {
if (paths.length === 0) {
  throw new Error('Usage: npx tsx benchmarks/analyze-grep-headtohead.ts <json...>');
}

const runs = paths.map(loadRun);
const runTaskIds = new Map(runs.map((run) => [run, validateRunTaskSets(run)]));
// Group by label → seed → {original?, ablated?} (multi-seed aware).
const byLabelSeed = new Map<string, Map<string, { original?: Run; ablated?: Run }>>();
for (const run of runs) {
  let seedMap = byLabelSeed.get(run.label);
  if (!seedMap) { seedMap = new Map(); byLabelSeed.set(run.label, seedMap); }
  let entry = seedMap.get(run.seed);
  if (!entry) { entry = {}; seedMap.set(run.seed, entry); }
  if (run.ablated) entry.ablated = run; else entry.original = run;
}
const rowLabel = (label: string, seed: string) => (seed === '42' ? label : `${label}-s${seed}`);
const perSeed = [...byLabelSeed.entries()].flatMap(([label, seedMap]) =>
  [...seedMap.entries()].map(([seed, e]) => ({ label, seed, ...e })));
for (const { label, seed, original, ablated } of perSeed) {
  if (!original || !ablated) continue;
  const originalIds = runTaskIds.get(original)!;
  const ablatedIds = runTaskIds.get(ablated)!;
  if (originalIds.length !== ablatedIds.length
    || originalIds.some((taskId, index) => taskId !== ablatedIds[index])) {
    throw new Error(`${rowLabel(label, seed)}: original and ablation task-id sets must be identical`);
  }
}

/** Pool per-task (structural − grep) tokensToFirstHit across all seeds for a label. */
function pooledTTHCI(label: string): { mean: number; low: number; high: number; excludesZero: boolean; n: number; seeds: number } | null {
  const seedMap = byLabelSeed.get(label);
  if (!seedMap) return null;
  const a: number[] = [];
  const b: number[] = [];
  let seeds = 0;
  for (const [, { original }] of seedMap) {
    if (!original) continue;
    const S = original.report.strategies.find((s) => s.strategy === 'structural');
    const G = original.report.strategies.find((s) => s.strategy === 'grep');
    if (!S || !G) continue;
    const gById = new Map(G.results.map((r) => [r.taskId, r]));
    for (const s of S.results) {
      const st = s.details.tokenCost?.tokensToFirstHit;
      const gt = gById.get(s.taskId)?.details.tokenCost?.tokensToFirstHit;
      if (typeof st === 'number' && typeof gt === 'number') { a.push(st); b.push(gt); }
    }
    seeds++;
  }
  if (a.length < 2) return null;
  const ci = pairedDiffCI(a, b, 'tokensToFirstHit');
  return { ...ci, n: a.length, seeds };
}

const out: string[] = [];
out.push('# grep head-to-head analysis');
out.push('');
out.push('GPU SFR hybrid (structural) vs agentic-grep. **tokens-to-first-correct-file headline = matched-context**');
out.push('(grep: ripgrep matching-lines read; structural: ~2k-token chunks). whole-file is grep\'s secondary');
out.push('column (the chunk-isolation framing). Paired CI = structural − grep (negative ⇒ structural wins).');
out.push('');

out.push('## tokens-to-first-correct-file (hit-only means; per seed)');
out.push('First-hit rates keep one-sided misses in the denominator. Token deltas/CIs are conditional on mutual first hits.');
out.push('| corpus-scale | structural hit-only | grep(ctx) hit-only | grep(whole) hit-only | first-hit s/g | fts hit-only | bm25 hit-only | Δ(s−g) [95% CI, mutual hits] | mutual n |');
out.push('|---|---|---|---|---|---|---|---|---|');
const crossover: string[] = [];
for (const { label, seed, original } of perSeed) {
  if (!original) continue;
  const S = original.report.strategies.find((s) => s.strategy === 'structural');
  const G = original.report.strategies.find((s) => s.strategy === 'grep');
  const F = original.report.strategies.find((s) => s.strategy === 'fts');
  const B = original.report.strategies.find((s) => s.strategy === 'bm25');
  if (!S || !G) continue;
  const sT = mean(perTaskTTH(S.results));
  const gCtx = mean(perTaskTTH(G.results));
  const gWhole = mean(perTaskTTH(G.results, 'wholeFileTokensToFirstHit'));
  const fT = F ? mean(perTaskTTH(F.results)) : null;
  const bT = B ? mean(perTaskTTH(B.results)) : null;
  const sRate = firstHitRate(S.results);
  const gRate = firstHitRate(G.results);
  const ci = pairedTTHCI(S.results, G.results);
  const fmt = (v: number | null) => (v === null ? '—' : Math.round(v).toLocaleString());
  const fmtRate = (v: number | null) => (v === null ? '—' : v.toFixed(3));
  const ciStr = ci ? `${ci.mean >= 0 ? '+' : ''}${Math.round(ci.mean)} [${Math.round(ci.low)}..${Math.round(ci.high)}]${ci.excludesZero ? ' *' : ''}` : '—';
  out.push(`| ${rowLabel(label, seed)} | ${fmt(sT)} | ${fmt(gCtx)} | ${fmt(gWhole)} | ${fmtRate(sRate)}/${fmtRate(gRate)} | ${fmt(fT)} | ${fmt(bT)} | ${ciStr} | ${ci?.n ?? '—'} |`);
  if (ci?.excludesZero && ci.mean < 0) crossover.push(`${rowLabel(label, seed)}: structural wins (Δ ${Math.round(ci.mean)} [${Math.round(ci.low)}..${Math.round(ci.high)}], n=${ci.n})`);
  else if (ci?.excludesZero && ci.mean > 0) crossover.push(`${rowLabel(label, seed)}: GREP wins tokens-to-first-correct-file (Δ +${Math.round(ci.mean)}, n=${ci.n})`);
}

out.push('');
out.push('## multi-seed pooled (paired CI pooled across all seeds per corpus-scale)');
out.push('| corpus-scale | seeds | Δ(s−g) [95% CI pooled, mutual hits] | mutual n |');
out.push('|---|---|---|---|');
for (const [label, seedMap] of byLabelSeed) {
  if (seedMap.size < 2) continue; // only pool where >1 seed
  const p = pooledTTHCI(label);
  if (!p) continue;
  const ciStr = `${p.mean >= 0 ? '+' : ''}${Math.round(p.mean)} [${Math.round(p.low)}..${Math.round(p.high)}]${p.excludesZero ? ' *' : ''}`;
  out.push(`| ${label} | ${p.seeds} | ${ciStr} | ${p.n} |`);
  if (p.excludesZero && p.mean < 0) crossover.push(`${label} (pooled, ${p.seeds} seeds): structural wins (Δ ${Math.round(p.mean)} [${Math.round(p.low)}..${Math.round(p.high)}], n=${p.n})`);
  else if (p.excludesZero && p.mean > 0) crossover.push(`${label} (pooled): GREP wins (Δ +${Math.round(p.mean)}, n=${p.n})`);
}

out.push('');
out.push('## recall@10 / hits@1 / recall@8k-budget');
out.push('| corpus-scale | structural R@10/h@1 | grep R@10/h@1/R@8k | fts R@10 | bm25 R@10 |');
out.push('|---|---|---|---|---|');
for (const { label, seed, original } of perSeed) {
  if (!original) continue;
  const S = original.report.strategies.find((s) => s.strategy === 'structural');
  const G = original.report.strategies.find((s) => s.strategy === 'grep');
  const F = original.report.strategies.find((s) => s.strategy === 'fts');
  const B = original.report.strategies.find((s) => s.strategy === 'bm25');
  if (!S || !G) continue;
  const gR8 = recallAtBudgetFor(G.results, 8000);
  out.push(`| ${rowLabel(label, seed)} | ${S.averages.recallAt10.toFixed(3)}/${S.averages.hitsAt1.toFixed(3)} | ${G.averages.recallAt10.toFixed(3)}/${G.averages.hitsAt1.toFixed(3)}/${gR8?.toFixed(3) ?? '—'} | ${F?.averages.recallAt10.toFixed(3) ?? '—'} | ${B?.averages.recallAt10.toFixed(3) ?? '—'} |`);
}

out.push('');
out.push('## symbol-removed ablation (the edge must be shown alongside its collapse)');
out.push('| corpus-scale | structural h@1 orig→ablated | grep h@1 orig→ablated |');
out.push('|---|---|---|');
for (const { label, seed, original, ablated } of perSeed) {
  if (!original || !ablated) continue;
  const So = original.report.strategies.find((s) => s.strategy === 'structural');
  const Sa = ablated.report.strategies.find((s) => s.strategy === 'structural');
  const Go = original.report.strategies.find((s) => s.strategy === 'grep');
  const Ga = ablated.report.strategies.find((s) => s.strategy === 'grep');
  if (!So || !Sa || !Go || !Ga) continue;
  out.push(`| ${rowLabel(label, seed)} | ${So.averages.hitsAt1.toFixed(3)}→${Sa.averages.hitsAt1.toFixed(3)} | ${Go.averages.hitsAt1.toFixed(3)}→${Ga.averages.hitsAt1.toFixed(3)} |`);
}

out.push('');
out.push('## crossover (structural significantly beats grep on tokens-to-first-correct-file, CI excludes 0)');
if (crossover.length === 0) out.push('_No scale where structural significantly beats grep yet — may need larger scale / multi-seed._');
else for (const c of crossover) out.push(`- ${c}`);

return out.join('\n');
}

function isMainModule(): boolean {
  return process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
}

if (isMainModule()) {
  try {
    console.log(analyzeGrepHeadToHead(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
