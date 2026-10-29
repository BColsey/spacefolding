import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseTaskSuccessDataset } from '../benchmarks/task-success/schema.js';

describe('retained real calibration intake boundary', () => {
  it('retains the complete draft funnel without claiming qualified tasks or executed controls', () => {
    const ledger = JSON.parse(readFileSync('benchmarks/task-success/calibration/intake-ledger.json', 'utf8'));
    const bytes = readFileSync(ledger.sourceArtifact.path);
    const drafts = JSON.parse(bytes.toString('utf8'));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(ledger.sourceArtifact.sha256);
    expect(drafts.candidates.length).toBe(50);
    expect(ledger.candidates.map((entry: {id:string}) => entry.id)).toEqual(drafts.candidates.map((entry: {id:string}) => entry.id));
    expect(ledger.scannedCommits).toBe(drafts.candidateCount + Object.values(drafts.exclusions).reduce<number>((sum, n) => sum + Number(n), 0));
    expect(ledger).toMatchObject({ empiricalClaimMade:false, acceptedTasks:0, qualifiedDatasetWritten:false, qualificationExecuted:false });
    expect(ledger.candidates.filter((entry: {selectedForReview:boolean}) => entry.selectedForReview)).toHaveLength(20);
    expect(ledger.candidates.every((entry: {qualification:string}) => entry.qualification === 'not-run')).toBe(true);
    expect(() => parseTaskSuccessDataset(drafts)).toThrow();
  });
});
