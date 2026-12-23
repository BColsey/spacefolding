/** Synthetic controls for applying a known edit and leaving a clean file alone.
 * Compares bytes in memory. Generated text never enters a compiler or a judge. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { sha256 } from '../input-identity.js';
import { parseEdits } from './edits.js';
import { literalEdits, numberLines } from './line-edits.js';
import { verifyReceipts } from './receipts.js';

const adapters = {
  literal: ['infer.py', 'c142aa208c7fa3a2d101434e2f02ff8ce89475ba526bc8a6c8a6a04a3dfb31bb'],
  numbered: ['infer_lines.py', '6d374aa695df82a57a0d447943b873b41774d3189d87369279a2298aadbba15d'],
} as const;
type Format = keyof typeof adapters;
type Site = {
  id: string; path: string; clean: string; offset: number; line: number; text: string; operator: string;
};
const operand = (s: string) =>
  s.length <= 30 && /^(?:[a-zA-Z_$][\w$]*(?:\.[\w$]+)*|'[\w.-]+'|"[\w.-]+"|typeof [\w$.]+|\d+)$/.test(s);

export function operatorSites(path: string, clean: string): Site[] {
  if (!/^src\/.*\.ts$/.test(path) || clean.includes('\r')) return [];
  const file = ts.createSourceFile(path, clean, ts.ScriptTarget.Latest);
  const lines = clean.split('\n');
  const sites: Site[] = [];
  function visit(node: ts.Node) {
    if (ts.isBinaryExpression(node)) {
      const token = node.operatorToken;
      if (token.kind === ts.SyntaxKind.EqualsEqualsEqualsToken || token.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) {
        const operator = token.getText(file);
        const offset = token.getStart(file);
        const { line } = file.getLineAndCharacterOfPosition(offset);
        const left = node.left.getText(file), right = node.right.getText(file);
        const original = `${left} ${operator} ${right}`;
        const flipped = `${left} ${operator === '===' ? '!==' : '==='} ${right}`;
        const snippet = lines.slice(Math.max(0, line - 4), line + 5).join('\n');
        if (operand(left) && operand(right) && node.getText(file) === original
            && clean.indexOf(original) === clean.lastIndexOf(original) && !clean.includes(flipped)
            && lines[line].length <= 120 && lines[line].split(/===|!==/).length === 2
            && snippet.length <= 650 && !snippet.includes('<|')) {
          const text = `In ${path}, ensure the comparison between ${left} and ${right} uses ${operator}. `
            + 'Change only that operator. Preserve every other character. If it is already correct, make no edits.';
          sites.push({ id: sha256(JSON.stringify([127, path, offset])), path, clean, offset, line, text, operator });
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return sites;
}

function selectSites() {
  const fixture = readFileSync(new URL('../fixtures/self-corpus.json', import.meta.url));
  assert.equal(sha256(fixture), '707acee5e40ca1a51471ee6a1fdf7ef226ed45502114e6e913c5889aa00c2d6b');
  const files: { path: string; content: string }[] = JSON.parse(fixture.toString()).files;
  const sites = files.flatMap(f => operatorSites(f.path, f.content)).sort((a, b) => a.id.localeCompare(b.id));
  const selected = new Map<string, Site>();
  for (const operator of ['!==', '===']) {
    const target = selected.size + 8;
    for (const site of sites) {
      if (site.operator !== operator || selected.has(site.path)) continue;
      selected.set(site.path, site);
      if (selected.size === target) break;
    }
    assert.equal(selected.size, target);
  }
  return [...selected.values()];
}

function example(site: Site, arm: 'repair' | 'clean', format: Format) {
  const { path, text, line, clean, offset } = site;
  const source = arm === 'clean' ? clean :
    clean.slice(0, offset) + (site.operator === '===' ? '!==' : '===') + clean.slice(offset + 3);
  const start = Math.max(0, line - 4);
  const lines = source.match(/[^\n]*\n|[^\n]+$/g)!;
  const context = [{ path, text: lines.slice(start, line + 5).join('') }];
  const numbered = format === 'numbered' ? numberLines(context) : undefined;
  const body = { text, context: numbered?.context ?? context };
  const from = line - start + 1, after = clean.split('\n')[line];
  const edit = numbered ? { from, to: from, lines: [after] } : { path, before: lines[line].replace(/\n$/, ''), after };
  const reference = JSON.stringify({ edits: arm === 'repair' ? [edit] : [] });
  const request = sha256(JSON.stringify(body));
  const order = sha256(JSON.stringify([127, site.id, arm]));
  return { id: site.id, arm, order, request, body, path, source, clean, blocks: numbered?.blocks, reference };
}

type Row = ReturnType<typeof example>;

export function operatorVerdict(row: Row, completion: string) {
  const files = new Map([[row.path, row.source]]);
  const result = row.blocks ? literalEdits(completion, row.blocks, files) : { wire: completion };
  if ('error' in result) return result.error;
  const patch = parseEdits(result.wire, files);
  if (patch.status === 'no_edit' && row.arm === 'clean') return 'correct';
  if (patch.status !== 'applicable') return patch.status;
  if (row.arm === 'clean') return 'unnecessary';
  return patch.replacements[0][1] === row.clean ? 'correct' : 'wrong_change';
}

export function operatorInputs(format: Format) {
  const rows = selectSites().flatMap(site => [example(site, 'repair', format), example(site, 'clean', format)])
    .sort((a, b) => a.order.localeCompare(b.order));
  for (const row of rows) {
    assert.equal(operatorVerdict(row, row.reference), 'correct');
    assert.ok(Buffer.byteLength(row.reference) < 512);
  }
  const requests = rows.map(row => JSON.stringify(row.body) + '\n').join('');
  const [script, inference] = adapters[format];
  assert.equal(sha256(readFileSync(new URL(script, import.meta.url))), inference);
  const audit = { inference, sha256: sha256(requests), engine: format === 'numbered' ? adapters.literal[1] : undefined };
  return { rows, requests, audit };
}

function report(format: Format, dir: string) {
  const experiment = operatorInputs(format);
  const read = (name: string) => readFileSync(join(dir, `${format}-${name}.jsonl`), 'utf8');
  const counts = read('counts'), answers = read('answers');
  assert.ok(read('requests') === experiment.requests, 'Unexpected controls');
  const { header, rows } = verifyReceipts(experiment, counts, answers);
  const outcomes = rows.map((answer, index) => {
    const row = experiment.rows[index];
    const { input, output, wallMs, status } = answer;
    const verdict = status === 'stop' ? operatorVerdict(row, answer.completion) : status;
    return { id: row.id, arm: row.arm, input, output, wallMs, verdict };
  });
  const success = (arm: string) => new Set(outcomes.filter(r => r.arm === arm && r.verdict === 'correct').map(r => r.id));
  const repair = success('repair'), clean = success('clean');
  return {
    format, header, counts: sha256(counts), answers: sha256(answers), outcomes,
    repaired: repair.size, abstained: clean.size, both: [...repair].filter(id => clean.has(id)).length,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , action, dir] = process.argv;
  const formats = ['literal', 'numbered'] as const;
  if (action === 'prepare' && process.argv.length === 3) {
    const path = mkdtempSync('/tmp/spacefolding-operators-');
    for (const format of formats) {
      writeFileSync(join(path, `${format}-requests.jsonl`), operatorInputs(format).requests, { mode: 0o600, flag: 'wx' });
    }
    console.log(path);
  } else if (action === 'score' && process.argv.length === 4) {
    console.log(JSON.stringify(formats.map(format => report(format, dir)), null, 2));
  } else throw new Error('Expected prepare or score <run-dir>');
}
