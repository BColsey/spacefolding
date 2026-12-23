import assert from 'node:assert/strict';

type Experiment = {
  audit: { sha256: string; inference: string; engine?: string };
  rows: { id: string; arm: string; request: string; body: { context: { path: string; text: string }[] } }[];
};
type Completion = {
  index: number;
  request: string;
  prompt: string;
  input: number;
  output: number | null;
  wallMs: number;
  completion: string;
  status: 'stop' | 'length' | 'timeout' | 'error' | 'over_limit';
};

function readRows(text: string, experiment: Experiment, countOnly: boolean) {
  const lines = text.split('\n');
  assert.equal(lines.pop(), '', 'Incomplete JSONL');
  assert.equal(lines.length, experiment.rows.length + 1, 'Incomplete or duplicated experiment');
  const header = JSON.parse(lines.shift()!);
  assert.equal(header.countOnly, countOnly);
  assert.equal(header.count, experiment.rows.length);
  assert.equal(header.requests, experiment.audit.sha256);
  assert.equal(header.inference, experiment.audit.inference);
  if (experiment.audit.engine) assert.equal(header.engine, experiment.audit.engine, 'Unexpected inference engine');
  assert.equal(header.model, '509287f78cb4d4cf6b3843734733b914b2c158e43e22a7f4bf5e963800894d3c');
  assert.equal(header.runtime, '0.3.38');
  const rows: Completion[] = lines.map((line, index) => {
    const row = JSON.parse(line);
    assert.equal(row.index, index);
    assert.equal(row.request, experiment.rows[index].request);
    assert.match(row.prompt, /^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(row.input) && row.input > 0);
    assert.ok(Number.isSafeInteger(row.wallMs) && row.wallMs >= 0);
    assert.ok(typeof row.completion === 'string' && Buffer.byteLength(row.completion) <= 64 * 1024);
    if (row.input > 2048 || countOnly) {
      assert.equal(row.status, row.input > 2048 ? 'over_limit' : 'count');
      assert.equal(row.output, 0);
      assert.equal(row.wallMs, 0);
      assert.equal(row.completion, '');
    } else if (row.status === 'error' || row.status === 'timeout') {
      assert.equal(row.output, null);
      assert.equal(row.completion, '');
    } else {
      assert.ok(row.status === 'stop' || row.status === 'length');
      assert.ok(Number.isSafeInteger(row.output) && row.output >= 0 && row.output <= 512);
    }
    return row;
  });
  return { header, rows };
}

export function verifyReceipts(experiment: Experiment, counts: string, answers: string) {
  const expected = readRows(counts, experiment, true);
  const { header, rows } = readRows(answers, experiment, false);
  assert.equal(header.engine, expected.header.engine, 'Engine changed after preflight');
  const prompts = new Map<string, string>();
  for (const [index, row] of rows.entries()) {
    assert.equal(row.prompt, expected.rows[index].prompt);
    assert.equal(row.input, expected.rows[index].input);
    assert.equal(prompts.get(row.request) ?? row.prompt, row.prompt);
    prompts.set(row.request, row.prompt);
  }
  for (const [index, row] of experiment.rows.entries()) {
    if (row.arm !== 'reversed') continue;
    const reference = experiment.rows.findIndex(r => r.id === row.id && r.arm === 'structural');
    assert.deepEqual(row.body.context, [...experiment.rows[reference].body.context].reverse());
    assert.equal(rows[index].input, rows[reference].input);
  }
  return { header, rows };
}
