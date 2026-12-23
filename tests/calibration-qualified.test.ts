import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildRetainedQualification } from '../benchmarks/task-success/retained-qualification.ts';
import { parseTaskSuccessDataset, toTaskSuccessPublicTask } from '../benchmarks/task-success/schema.ts';
import { parseVitestSummary } from '../benchmarks/task-success/vitest-policy.ts';

const base = 'benchmarks/task-success/calibration/';
const read = (path: string) => readFileSync(base + path, 'utf8');

describe('retained real Vitest calibration evidence', () => {
  it('retains every pilot outcome and derives 21 qualified tasks without exposing hidden judges', () => {
    const rawDataset = read('spacefolding-curated-v2.json');
    const dataset = parseTaskSuccessDataset(JSON.parse(rawDataset));
    const rawReport = read('qualification-v2/report.json');
    const report = JSON.parse(rawReport);
    const retained = buildRetainedQualification(dataset, report, {
      dataset: { path: resolve(base, 'spacefolding-curated-v2.json'), rawBytes: rawDataset },
      qualificationReport: { path: resolve(base, 'qualification-v2/report.json'), rawBytes: rawReport },
    });
    expect(retained.qualifiedDataset.tasks).toHaveLength(21);
    expect(report.tasks.every((task: any) => task.sourceUnchanged && task.repeatedGold.matched)).toBe(true);
    for (const task of report.tasks) {
      expect(task.controls.map((control: any) => control.actual)).toEqual(['fail', 'pass', 'fail', 'fail', 'pass']);
    }
    expect(JSON.parse(read('qualification-v2/qualified.json'))).toEqual(retained.qualifiedDataset);
    const funnel = JSON.parse(read('qualification-funnel.json'));
    expect(funnel).toMatchObject({ empiricalClaimMade: false, drafts: 50, curated: 21, qualified: 21, curationExcluded: 5, notSelected: 24 });
    expect(funnel.candidates).toHaveLength(50);
    expect(funnel.attempts).toEqual(expect.arrayContaining([
      expect.objectContaining({ version: 'v1', accepted: 18, rejected: 3, controls: 105 }),
      expect.objectContaining({ version: 'v2', accepted: 21, rejected: 0, controls: 105 }),
    ]));
    for (const artifact of funnel.artifacts) {
      expect(createHash('sha256').update(readFileSync(artifact.path)).digest('hex'), artifact.path).toBe(artifact.sha256);
    }
    for (const task of dataset.tasks) {
      expect(Object.keys(toTaskSuccessPublicTask(task)).sort()).toEqual(['id', 'schemaVersion', 'text']);
    }
    const summary = report.tasks[0].controls[1].judge.vitestSummary;
    const archivedPolicy = 'vitest-4.1.9-node-22.17.0-v1';
    expect(parseVitestSummary(summary, ['regression.test.ts'])).toBeUndefined();
    expect(parseVitestSummary(summary, ['regression.test.ts'], archivedPolicy)).toBeDefined();
    for (const corrupt of [
      (value: any) => { value.vitestVersion = '4.1.8'; },
      (value: any) => { value.counts.passed += 1; },
      (value: any) => { value.files[0].path = 'other.test.ts'; },
      (value: any) => { value.runnerSuccess = false; },
    ]) {
      const invalid = structuredClone(summary);
      corrupt(invalid);
      expect(parseVitestSummary(invalid, ['regression.test.ts'], archivedPolicy)).toBeUndefined();
    }
  });
});
