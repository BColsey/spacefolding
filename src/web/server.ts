import { readFileSync } from 'node:fs';
import * as http from 'node:http';
import { assertHttpBinding, httpPolicyOptions, validateHttpRequest, type HttpPolicyOptions } from '../security/http-policy.js';
import type { PipelineOrchestrator } from '../pipeline/orchestrator.js';
import { originalChunkId } from '../core/budget.js';
import type { RetrievalResult } from '../core/retriever.js';
import type { RetrievalMode, RetrievalStrategy } from '../types/index.js';
import { RETRIEVAL_MODES, RETRIEVAL_STRATEGIES } from '../types/index.js';

// The CLI and MCP do not need a page. Only load the packaged assets for a
// successful inspector request and reuse the same self-contained document.
let inspectorPage: string | undefined;
function renderInspector(): string {
  const font = (file: string) => readFileSync(new URL('../../brand/fonts/' + file, import.meta.url), 'base64');
  // The logo's usage comment contains a literal closing script tag.
  const mark = readFileSync(new URL('../../brand/logo/spacefolding-logo.js', import.meta.url), 'utf8')
    .replace(/<\/script/gi, '<\\/script');
  return String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Spacefolding Inspector</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20viewBox=%220%200%2096%2096%22%3E%20%3C!--%20Space%20Folding:%20the%20lit%20crease%20of%20a%20folded%20sheet.%20--%3E%20%3Crect%20width=%2296%22%20height=%2296%22%20rx=%2222%22%20fill=%22%231C1440%22/%3E%20%3ClinearGradient%20id=%22orbit%22%20x2=%220%22%20y2=%221%22%3E%20%3Cstop%20stop-color=%22%23B388FF%22%20stop-opacity=%22.4%22/%3E%20%3Cstop%20offset=%221%22%20stop-color=%22%23B388FF%22/%3E%20%3C/linearGradient%3E%20%3Cellipse%20cx=%2248%22%20cy=%2244%22%20rx=%2236%22%20ry=%2214%22%20transform=%22rotate(-24%2048%2044)%22%20fill=%22none%22%20stroke=%22url(%23orbit)%22%20stroke-width=%222.8%22%20pathLength=%22160%22%20stroke-dasharray=%220.6%204.4%22%20stroke-linecap=%22round%22/%3E%20%3Cpath%20d=%22M25%2025H51L71%2045V71H25Z%22%20fill=%22none%22%20stroke=%22%23F4EFE6%22%20stroke-width=%224.3%22%20stroke-linecap=%22round%22%20stroke-linejoin=%22round%22%20pathLength=%22185%22%20stroke-dasharray=%220.1%204.9%22/%3E%20%3Cpath%20d=%22M51%2025V45H71Z%22%20fill=%22%23B388FF%22%20fill-opacity=%22.4%22%20stroke=%22%23DCC8FF%22%20stroke-width=%224.3%22%20stroke-linecap=%22round%22%20stroke-linejoin=%22round%22/%3E%20%3CradialGradient%20id=%22light%22%3E%20%3Cstop%20stop-color=%22%23B388FF%22%20stop-opacity=%22.75%22/%3E%20%3Cstop%20offset=%221%22%20stop-color=%22%23B388FF%22%20stop-opacity=%220%22/%3E%20%3C/radialGradient%3E%20%3Ccircle%20cx=%2251%22%20cy=%2245%22%20r=%2213%22%20fill=%22url(%23light)%22/%3E%20%3Ccircle%20cx=%2251%22%20cy=%2245%22%20r=%224.6%22%20fill=%22%23F4EFE6%22/%3E%20%3Ccircle%20cx=%2217%22%20cy=%2226%22%20r=%221.6%22%20fill=%22%236E9FE8%22/%3E%20%3Ccircle%20cx=%2271%22%20cy=%2218%22%20r=%221.4%22%20fill=%22%23B388FF%22/%3E%20%3Ccircle%20cx=%2280%22%20cy=%2270%22%20r=%221.6%22%20fill=%22%23F4EFE6%22/%3E%20%3Ccircle%20cx=%2222%22%20cy=%2279%22%20r=%221.4%22%20fill=%22%23B0A0EA%22/%3E%20%3Cstyle%3E%20@media%20(max-width:%2024px)%20{%20svg%20%3E%20path%20{%20stroke-width:%205.8;%20stroke-dasharray:%20none%20}%20ellipse%20{%20stroke-width:%204.2;%20stroke-dasharray:%20none%20}%20}%20%3C/style%3E%20%3C/svg%3E">
<meta name="theme-color" content="#060410">
<style>
:root{--bg:#060410;--tile:#1C1440;--border:#2A2350;--fg:#F4EFE6;--lavender:#B0A0EA;--blue:#6E9FE8;--accent:#B388FF;--accent-hover:#C9ABFF;--muted:#9E96C4;--hot:#FF5A4E;--warm:#FFB020;--cold:#33A9FF;--compressed:#FF4FA3}
/* Space Folding, a tool by Nebnet. Tokens: brand/colour/tokens.css. Fonts: Figtree, Fraunces italic and
   Martian Mono, latin subsets under the SIL Open Font License 1.1 (brand/fonts/OFL.txt), self-hosted here
   as data URIs so the page makes no third-party requests. */
@font-face{font-family:'Figtree';font-style:normal;font-weight:400 600;font-display:swap;src:url(data:font/woff2;base64,${font('figtree.woff2')}) format('woff2')}
@font-face{font-family:'Fraunces';font-style:italic;font-weight:400 600;font-display:swap;src:url(data:font/woff2;base64,${font('fraunces-italic.woff2')}) format('woff2')}
@font-face{font-family:'Martian Mono';font-style:normal;font-weight:400 500;font-display:swap;src:url(data:font/woff2;base64,${font('martian-mono.woff2')}) format('woff2')}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--fg)}
body{font:14px/1.45 Figtree,system-ui,sans-serif}
header,main{padding:16px}
header{border-bottom:1px solid var(--border);display:grid;gap:12px}
.eyebrow{font:500 11px/1 'Martian Mono',ui-monospace,monospace;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}
h1{font:italic 500 22px/1.1 Fraunces,Georgia,serif;margin:4px 0 0}
input,button,select{font:inherit;padding:10px 12px;border-radius:8px;border:1px solid var(--border)}
input,select{background:var(--bg);color:var(--fg)}
select{appearance:none;-webkit-appearance:none;padding-right:28px;background-image:linear-gradient(45deg,transparent 50%,var(--muted) 50%),linear-gradient(135deg,var(--muted) 50%,transparent 50%);background-position:right 14px center,right 9px center;background-size:5px 5px;background-repeat:no-repeat}
select option{background:var(--bg);color:var(--fg)}
input::placeholder{color:var(--muted)}
input:focus-visible,button:focus-visible,select:focus-visible,tr:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
button{cursor:pointer;background:transparent;color:var(--fg);border-color:var(--border)}
button:hover{border-color:var(--accent);color:var(--accent-hover)}
button.primary{background:var(--accent);border-color:var(--accent);color:var(--bg);font-weight:600}
button.primary:hover{background:var(--accent-hover);border-color:var(--accent-hover);color:var(--bg)}
.row{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:16px}
@media (max-width:900px){.row{grid-template-columns:minmax(0,1fr)}}
section{background:var(--tile);border:1px solid var(--border);border-radius:12px;padding:12px;overflow:auto}
h2{font:italic 500 18px/1.2 Fraunces,Georgia,serif;margin:0;color:var(--fg)}
table{width:100%;border-collapse:collapse}
th{font:500 11px/1 'Martian Mono',ui-monospace,monospace;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);text-align:left}
th,td{padding:8px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
tbody tr:hover{background:var(--border)}
tr.hot{background:#FF5A4E22}tr.warm{background:#FFB02018}tr.cold{background:#33A9FF22}tr.compressed{background:#FF4FA322}
.muted{color:var(--muted)}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;background:var(--border);margin-right:6px;color:var(--lavender);line-height:1.6}
.stats summary{line-height:2.2}
.mono{font-family:'Martian Mono',ui-monospace,SFMono-Regular,monospace;font-size:12px}
.empty-state{padding:40px 32px;text-align:center;color:var(--muted)}
.empty-state canvas{width:min(220px,100%);height:auto;display:block;margin:0 auto 16px}
.empty-state .eyebrow{display:block;margin-bottom:8px}
.empty-state p{margin:0;color:var(--fg)}
html{color-scheme:dark}
header,main,#error{max-width:1600px;margin-inline:auto}
form,.bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.bar{justify-content:space-between}
form{align-items:end}
label{display:grid;gap:4px;min-width:0}
label,small,.count{color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums}
.stretch{flex:1;min-width:min(260px,100%)}
input,select{min-width:0;font-size:14px}
#retrieve-budget{width:115px}
button:disabled{opacity:.55;cursor:default}
summary{cursor:pointer;overflow-wrap:anywhere}
summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
section{min-width:0}
p{margin:8px 0}
#error{color:var(--fg);padding:12px 16px;overflow-wrap:anywhere}
#meter{display:flex;height:9px;border-radius:3px;background:var(--border);overflow:hidden;margin:12px 0}
#meter span{background:var(--blue);box-shadow:inset -1px 0 var(--tile)}
#meter .compressed{background:var(--accent)}
#results{margin-top:16px}
#results details{border-top:1px solid var(--border)}
#results summary{padding:12px 0}
summary::marker{color:var(--muted)}
summary small{float:right;margin-left:8px;color:var(--blue)}
.compressed>summary small,tr.compressed td:first-child small{color:var(--accent-hover)}
code,pre{font:12px/1.6 'Martian Mono',ui-monospace,monospace}
pre{tab-size:2;padding:12px;margin:0 0 12px;background:var(--bg);border-radius:8px;overflow:auto;max-height:400px}
#results details details{padding-left:14px;border:0;margin-bottom:10px}
#results details details summary{padding:4px;color:var(--blue);font-size:13px}
#results details .original summary{color:var(--accent-hover)}
.why,#deps,#routing,#stats-info{overflow-wrap:anywhere;white-space:pre-wrap;font-size:12px;color:var(--muted)}
#deps:empty,#routing:empty,#error:empty,[hidden]{display:none}
#pages button{min-height:32px;padding:4px 10px}
.scroll{max-height:530px;overflow:auto;margin:12px 0}
th{position:sticky;top:0;background:var(--tile)}
td:nth-child(2){max-width:260px;overflow-wrap:anywhere}
td:last-child,th:last-child{text-align:right}
td small{display:block;font:12px Figtree,system-ui,sans-serif}
td:nth-child(2) small{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
td button{border:0;min-height:30px;padding:4px 6px;color:var(--blue)}
td button:hover{text-decoration:underline}
tr.compressed button{color:var(--accent-hover)}
@media(max-width:600px){
  header,main{padding:12px}
  #find{display:grid;grid-template-columns:minmax(0,1fr) 35%}
  #find .stretch,#retrieve{grid-column:1/-1}
  #retrieve-budget{width:100%}
  #route .stretch{flex-basis:100%}
  summary small{float:none;margin:0}
  summary code{display:block;margin:3px 0 0 16px}
  th,td{padding:6px}
}
</style>
</head>
<body>
<header>
  <div><span class="eyebrow">space folding · a tool by nebnet</span><h1>Spacefolding Inspector</h1></div>
  <form id="route">
    <label class="stretch">Routing task<input id="task" required placeholder="Score the index against a task" autocomplete="off"></label>
    <button id="score" class="primary">Score</button>
    <button id="refresh" type="button" aria-label="Refresh index">Refresh</button>
  </form>
  <form id="find">
    <label class="stretch">Query<input id="retrieve-query" required placeholder="Search for a symbol or describe a task" autocomplete="off"></label>
    <label>Mode<select id="retrieve-mode"><option value="focused">Focused</option><option value="broad">Broad</option><option value="exhaustive">Exhaustive</option></select></label>
    <label>Token limit<input id="retrieve-budget" type="number" min="1" step="1" inputmode="numeric" placeholder="Auto"></label>
    <button id="retrieve" class="primary">Retrieve</button>
  </form>
  <details id="stats" class="stats muted">
    <summary id="stats-count">Reading the index…</summary>
    <pre id="stats-info"></pre>
  </details>
</header>
<p id="error" role="alert"></p>
<main class="row">
  <section aria-labelledby="pack-title">
    <div class="bar"><h2 id="pack-title">Context pack</h2><span class="count" id="usage"></span></div>
    <div id="meter" aria-hidden="true"></div>
    <p id="retrieval" class="muted" role="status">Run a query to see which source lines fit.</p>
    <div id="results"></div>
  </section>
  <section aria-labelledby="index-title">
    <div class="bar"><h2 id="index-title">Indexed chunks</h2><small>Choose an ID to inspect dependencies</small></div>
    <div id="empty-msg" class="empty-state" hidden>
      <canvas id="empty-mark" width="440" height="440" role="img" aria-label="Space Folding mark: a folded sheet of space made of a cloud of points, with an orbit"></canvas>
      <span class="eyebrow">nothing indexed yet</span>
      <p>No chunks ingested. Ingest a project, then refresh the index.</p>
    </div>
    <pre id="deps" role="status"></pre>
    <div class="scroll">
      <table id="chunk-table"><thead><tr><th>ID / tier</th><th>Source</th><th>Tokens</th></tr></thead><tbody id="rows"></tbody></table>
    </div>
    <nav id="pages" class="bar" aria-label="Index pages" hidden>
      <button id="prev">Previous</button>
      <small id="range" role="status"></small>
      <button id="next">Next</button>
    </nav>
    <pre id="routing" role="status"></pre>
  </section>
</main>
<script>
const byId = id => document.getElementById(id);
const number = n => n.toLocaleString();
const state = {chunks:new Map(), tiers:new Map(), offset:0};
const pageSize = 50;
const trim = (text,size=120) => text.length>size ? text.slice(0,size-1)+'…' : text;
const escapeHtml = text => String(text).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const element = (tag,text) => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};

async function api(url) {
  const response = await fetch(url,{cache:'no-store'});
  const data = await response.json();
  if(!response.ok) throw new Error(data.error || response.statusText);
  return data;
}

// A slow model response must not repaint the index after a newer action.
let busy = false;
async function run(action) {
  if(busy) return;
  busy = true;
  const buttons = ['refresh','score','retrieve'].map(byId);
  buttons.forEach(button => button.disabled = true);
  byId('error').textContent = '';
  try { await action(); }
  catch(error) { byId('error').textContent = error.message; }
  finally {
    busy = false;
    buttons.forEach(button => button.disabled = false);
  }
}

let mark;
function updateMark() {
  if(document.hidden || byId('empty-msg').hidden) {
    mark?.stop();
    mark = undefined;
  } else if(!mark && window.SpaceFoldingLogo) {
    mark = SpaceFoldingLogo.mount(byId('empty-mark'),{points:2400,span:72,seed:15});
  }
}
document.addEventListener('visibilitychange',updateMark);

async function load() {
  const [chunks,stats] = await Promise.all([api('/api/chunks'),api('/api/stats')]);
  state.chunks = new Map(chunks.map(chunk => [chunk.id,chunk]));
  state.tiers.clear();
  byId('stats-count').replaceChildren(...[number(stats.files.length)+' files', number(stats.totalChunks)+' chunks',
    number(stats.totalTokensEstimate)+' estimated tokens'].map(text => {
      const pill = element('span',text);
      pill.className = 'pill';
      return pill;
    }));
  const dates = stats.oldestTimestamp ? [new Date(stats.oldestTimestamp).toLocaleString()+' – '+new Date(stats.newestTimestamp).toLocaleString()] : [];
  byId('stats-info').textContent = dates.concat(stats.files.slice(0,5).map(file =>
    file.path+' · '+number(file.chunkCount)+' chunks · '+number(file.tokensEstimate)+' tokens')).join('\n');
  selected = undefined;
  byId('empty-msg').hidden = chunks.length>0;
  updateMark();
  byId('chunk-table').hidden = !chunks.length;
  byId('deps').textContent = byId('routing').textContent = '';
  clearPack('Run a query to see which source lines fit.');
  renderRows();
}

function renderRows(offset=0) {
  // Keep matches in pack order, followed by the rest of the index.
  state.offset = offset;
  const ids = new Set([...state.tiers.keys(), ...state.chunks.keys()]);
  const rows = [];
  let skipped = 0;
  for(const id of ids) {
    const chunk = state.chunks.get(id);
    if(!chunk || skipped++ < offset) continue;
    const tier = escapeHtml(state.tiers.get(id)||'');
    rows.push('<tr class="'+tier+'"><td><button class="mono" data-id="'+escapeHtml(chunk.id)+'">'+escapeHtml(chunk.id.slice(0,8))+'</button><small>'+tier+'</small></td>'
      +'<td class="mono">'+escapeHtml(chunk.path||chunk.source||'')+'<small>'+escapeHtml(trim(chunk.text.replace(/\s+/g,' ')))+'</small></td>'
      +'<td>'+escapeHtml(chunk.tokensEstimate||0)+'<small>'+escapeHtml(chunk.type)+'</small><small>'+escapeHtml(new Date(chunk.timestamp).toLocaleDateString())+'</small></td></tr>');
    if(rows.length===pageSize) break;
  }
  byId('rows').innerHTML = rows.join('');
  byId('chunk-table').parentElement.scrollTop = 0;
  byId('pages').hidden = state.chunks.size<=pageSize;
  byId('prev').disabled = !offset;
  byId('next').disabled = offset+pageSize>=state.chunks.size;
  byId('range').textContent = number(offset+1)+'–'+number(offset+rows.length)+' of '+number(state.chunks.size);
}

async function score() {
  const task = byId('task').value.trim();
  if(!task) return;
  const result = await api('/api/score?'+new URLSearchParams({task}));
  state.tiers.clear();
  for(const tier of ['hot','warm','cold']) for(const id of result[tier]) state.tiers.set(id,tier);
  byId('routing').textContent = 'Hot '+result.hot.length+'   Warm '+result.warm.length+'   Cold '+result.cold.length;
  renderRows();
}

function clearPack(message) {
  byId('retrieval').textContent = message;
  byId('usage').textContent = '';
  byId('meter').replaceChildren();
  byId('results').replaceChildren();
}

function renderMatch(chunk, budget, first) {
  const compressed = chunk.tier==='compressed';
  const sourceId = compressed && chunk.compressedFrom ? chunk.compressedFrom : chunk.id;
  state.tiers.set(sourceId,chunk.tier);
  const name = chunk.path || chunk.type;
  const label = chunk.tier+' · '+number(chunk.tokensEstimate)+' tokens';
  const segment = element('span','');
  segment.title = name+' · '+label;
  segment.className = chunk.tier;
  segment.style.width = (100*chunk.tokensEstimate/budget)+'%';
  byId('meter').append(segment);
  const details = element('details','');
  details.className = chunk.tier;
  details.open = first;
  const heading = element('summary','');
  heading.append(element('small',label),element('code',name));
  details.append(heading,element('pre',chunk.text));
  if(compressed) {
    const original = state.chunks.get(sourceId);
    const comparison = element('details','');
    comparison.className = 'original';
    comparison.append(element('summary','Compare with indexed chunk '+sourceId.slice(0,8)),
      element('pre',original ? original.text : 'The index changed. Refresh it and run the query again.'));
    details.append(comparison);
  }
  const reasons = element('details','');
  const why = element('p',chunk.retrievalReasons.join('\n'));
  why.className = 'why';
  reasons.append(element('summary','Ranking details · '+chunk.retrievalSources.join(' + ')),why);
  details.append(reasons);
  byId('results').append(details);
}

async function retrieve() {
  const query = byId('retrieve-query').value.trim();
  if(!query) return;
  const params = new URLSearchParams({query,mode:byId('retrieve-mode').value});
  const budget = byId('retrieve-budget');
  if(budget.value) params.set('maxTokens',String(budget.valueAsNumber));
  clearPack('Retrieving source…');
  state.tiers.clear();
  byId('routing').textContent = '';
  try {
    const result = await api('/api/retrieve?'+params);
    const target = result.targetBudget;
    byId('usage').textContent = number(result.totalTokens)+' / '+number(target)+' estimated tokens'
      +(target<result.hardBudget?' · limit '+number(result.hardBudget):'');
    const summary = [result.plan.strategy,result.plan.intent,result.selectionPolicy.mode];
    if(!result.chunks.length) summary.unshift('No source returned. Try a symbol name or a larger limit.');
    if(result.omittedCount) summary.push(result.omittedCount+' omitted by budget');
    if(result.droppedCount) summary.push(result.droppedCount+' filtered');
    if(result.compressedCount) summary.push(result.compressedCount+' compressed');
    byId('retrieval').textContent = summary.join(' · ');
    result.chunks.forEach((chunk,i)=>renderMatch(chunk,target,i===0));
  } catch(error) {
    clearPack('Retrieval failed.');
    throw error;
  } finally { renderRows(); }
}

let selected;
byId('rows').onclick = async event => {
  const button = event.target.closest('button[data-id]');
  if(!button) return;
  const id = selected = button.dataset.id;
  try {
    const links = await api('/api/dependencies?'+new URLSearchParams({id}));
    if(selected===id) byId('deps').textContent = 'Dependencies for '+id.slice(0,8)+'\n'+JSON.stringify(links,null,2);
  } catch(error) { if(selected===id) byId('deps').textContent = error.message; }
};
byId('find').onsubmit = event => { event.preventDefault(); return run(retrieve); };
byId('route').onsubmit = event => { event.preventDefault(); return run(score); };
byId('refresh').onclick = () => run(load);
byId('prev').onclick = () => renderRows(state.offset-pageSize);
byId('next').onclick = () => renderRows(state.offset+pageSize);
</script>
<script>${mark}</script>
<script>run(load);</script>
</body></html>`;
}

interface WebRequest {
  headers?: http.IncomingHttpHeaders;
  method?: string;
  url?: string;
}

interface WebResponse {
  writeHead(status: number, headers: http.OutgoingHttpHeaders): void;
  end(data: string): void;
}

function sendJson(res: WebResponse, status: number, data: unknown, headers: http.OutgoingHttpHeaders = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
}

function sendHtml(res: WebResponse, html: string): void {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

function parseRetrievalMode(value: string | null): { mode?: RetrievalMode; error?: string } {
  if (value === null || value === '') return {};
  if (RETRIEVAL_MODES.includes(value as RetrievalMode)) {
    return { mode: value as RetrievalMode };
  }
  return { error: `mode must be one of: ${RETRIEVAL_MODES.join(', ')}` };
}

function parseRetrievalStrategy(value: string | null): { strategy?: RetrievalStrategy; error?: string } {
  if (value === null || value === '') return {};
  if (RETRIEVAL_STRATEGIES.includes(value as RetrievalStrategy)) {
    return { strategy: value as RetrievalStrategy };
  }
  return { error: `strategy must be one of: ${RETRIEVAL_STRATEGIES.join(', ')}` };
}

function parseIntegerParam(
  value: string | null,
  name: string,
  options: { allowZero?: boolean } = {}
): { value?: number; error?: string } {
  if (value === null || value === '') return {};
  if (!/^\d+$/.test(value)) {
    return { error: `${name} must be a ${options.allowZero ? 'non-negative' : 'positive'} integer` };
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || (!options.allowZero && parsed <= 0)) {
    return { error: `${name} must be a ${options.allowZero ? 'non-negative' : 'positive'} integer` };
  }
  return { value: parsed };
}

function retrievalDiagnosticsByChunkId(retrieval: RetrievalResult[]): Map<string, RetrievalResult> {
  return new Map(retrieval.map((result) => [result.chunkId, result]));
}

export function createWebRequestHandler(pipeline: PipelineOrchestrator, options: HttpPolicyOptions = {}) {
  const policy = httpPolicyOptions(options);
  return async (req: WebRequest, res: WebResponse): Promise<void> => {
    const denied = validateHttpRequest(req.headers ?? {}, policy);
    if (denied) {
      sendJson(res, denied.status, { error: denied.error }, denied.status === 401 ? { 'WWW-Authenticate': 'Basic realm="Spacefolding"' } : {});
      return;
    }
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }

      if (url.pathname === '/') {
        sendHtml(res, inspectorPage ??= renderInspector());
        return;
      }

      if (url.pathname === '/api/chunks') {
        sendJson(res, 200, pipeline.getAllChunks());
        return;
      }

      if (url.pathname === '/api/stats') {
        sendJson(res, 200, pipeline.getStats());
        return;
      }

      if (url.pathname === '/api/score') {
        const task = url.searchParams.get('task')?.trim();
        if (!task) {
          sendJson(res, 400, { error: 'Missing task query parameter' });
          return;
        }
        sendJson(res, 200, await pipeline.processContext({ text: task }));
        return;
      }

      if (url.pathname === '/api/dependencies') {
        const chunkId = url.searchParams.get('id')?.trim();
        if (!chunkId) {
          sendJson(res, 400, { error: 'Missing id query parameter' });
          return;
        }
        sendJson(res, 200, pipeline.getDependencies(chunkId));
        return;
      }

      if (url.pathname === '/api/retrieve') {
        const query = url.searchParams.get('query')?.trim();
        if (!query) {
          sendJson(res, 400, { error: 'Missing query parameter' });
          return;
        }
        const mode = parseRetrievalMode(url.searchParams.get('mode'));
        if (mode.error) {
          sendJson(res, 400, { error: mode.error });
          return;
        }
        const strategy = parseRetrievalStrategy(url.searchParams.get('strategy'));
        if (strategy.error) {
          sendJson(res, 400, { error: strategy.error });
          return;
        }
        const maxTokens = parseIntegerParam(url.searchParams.get('maxTokens'), 'maxTokens');
        if (maxTokens.error) {
          sendJson(res, 400, { error: maxTokens.error });
          return;
        }
        const topK = parseIntegerParam(url.searchParams.get('topK'), 'topK');
        if (topK.error) {
          sendJson(res, 400, { error: topK.error });
          return;
        }
        const returnLimit = parseIntegerParam(url.searchParams.get('returnLimit'), 'returnLimit');
        if (returnLimit.error) {
          sendJson(res, 400, { error: returnLimit.error });
          return;
        }
        const maxHops = parseIntegerParam(url.searchParams.get('maxHops'), 'maxHops', { allowZero: true });
        if (maxHops.error) {
          sendJson(res, 400, { error: maxHops.error });
          return;
        }

        const result = await pipeline.retrieve(query, maxTokens.value, {
          strategy: strategy.strategy,
          mode: mode.mode,
          topK: topK.value,
          returnLimit: returnLimit.value,
          maxHops: maxHops.value,
        });
        const retrievalByChunk = retrievalDiagnosticsByChunkId(result.retrieval);
        sendJson(res, 200, {
          chunks: result.chunks.map((c) => ({
            id: c.id,
            type: c.type,
            text: c.text,
            path: c.path,
            tokensEstimate: c.tokensEstimate,
            tier: result.tiers.get(c.id) ?? 'warm',
            compressedFrom: c.metadata?.compressedFrom ?? undefined,
            retrievalSources: retrievalByChunk.get(originalChunkId(c))?.sources ?? [],
            retrievalScores: retrievalByChunk.get(originalChunkId(c))?.sourceScores ?? undefined,
            retrievalReasons: retrievalByChunk.get(originalChunkId(c))?.reasons ?? [],
          })),
          totalTokens: result.totalTokens,
          budget: result.budget,
          hardBudget: result.hardBudget,
          targetBudget: result.targetBudget,
          utilization: result.utilization,
          omittedCount: result.omitted.length,
          omitted: result.omitted,
          droppedCount: result.dropped.length,
          dropped: result.dropped,
          compressedCount: result.compressed.length,
          compressedSummaries: result.compressed.map((c) => ({
            originalChunkId: c.chunkId,
            tokensEstimate: c.tokensEstimate,
          })),
          plan: result.plan,
          selectionPolicy: result.selectionPolicy,
        });
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (error) {
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  };
}

export function startWebServer(options: {
  port: number;
  host?: string;
  pipeline: PipelineOrchestrator;
} & HttpPolicyOptions): http.Server {
  const policy = httpPolicyOptions(options);
  assertHttpBinding(options.host ?? '127.0.0.1', policy);
  const handler = createWebRequestHandler(options.pipeline, policy);
  const server = http.createServer((req, res) => {
    void handler(req, res);
  });
  const host = options.host ?? '127.0.0.1';

  // Without an 'error' listener, an async listen failure (e.g. EADDRINUSE when
  // WEB_PORT is already taken) surfaces as an uncaught exception. When the web
  // inspector is embedded in the MCP server process, that crashes the whole
  // server. Log and disable the inspector instead of taking the host down.
  server.on('error', (error: NodeJS.ErrnoException) => {
    const detail = error.code === 'EADDRINUSE'
      ? `port ${options.port} is already in use`
      : error.message ?? String(error);
    process.stderr.write(`Web inspector disabled: ${detail}\n`);
  });

  server.listen(options.port, host);
  return server;
}
