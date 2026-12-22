// Served as a single document. All data and styles stay on the inspector origin.
export const PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Spacefolding Inspector</title>
<style>
:root{color-scheme:dark;--bg:#0d1626;--surface:#152136;--rule:#31445d;--text:#e6edf7;--muted:#a2b4cb;--blue:#79cefc;--violet:#c2a5ff;--mono:ui-monospace,"SFMono-Regular",Consolas,monospace}
*{box-sizing:border-box}
body{max-width:1600px;margin:auto;padding:0 3%;font:14px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--text)}
header,form,.bar{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header{padding:18px 0;border-bottom:1px solid var(--rule)}
h1,h2{margin:0;font-weight:620}h1{font-size:19px;letter-spacing:-.5px}h1 span,.muted,small,label{color:var(--muted)}h2{font-size:16px}
#stats,.count{margin-left:auto}.count,#stats,small,label{font-size:13px;font-variant-numeric:tabular-nums}
#stats{border:0}#stats summary{padding:0}#stats pre{white-space:pre-wrap;overflow-wrap:anywhere}
form{align-items:end}#find{margin:22px 0 26px}
label{display:grid;gap:5px}.stretch{flex:1;min-width:min(240px,100%)}
input,select,button{min-width:0;min-height:39px;padding:8px 12px;font:14px system-ui;border-radius:6px;border:1px solid var(--rule);background:var(--surface);color:var(--text)}
input::placeholder{color:var(--muted)}#retrieve-budget{width:114px}
button,summary{cursor:pointer}button:hover{border-color:var(--blue)}button:disabled{opacity:.55;cursor:wait}
:focus-visible{outline:2px solid var(--blue);outline-offset:3px}
#retrieve{background:var(--blue);color:var(--bg);font-weight:650;border:0;padding-inline:22px}
main{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:3%;align-items:start;padding-bottom:24px}
section{min-width:0}.bar{justify-content:space-between}p{margin:8px 0}#error{color:#ffb1ae;overflow-wrap:anywhere}
#meter{display:flex;height:9px;border-radius:3px;background:var(--rule);overflow:hidden;margin:12px 0}
#meter span{background:var(--blue);box-shadow:inset -1px 0 var(--bg)}#meter .compressed{background:var(--violet)}
#results{margin-top:16px}details{border-top:1px solid var(--rule)}
summary{padding:12px 0;overflow-wrap:anywhere}summary::marker{color:var(--muted)}
summary small{float:right;margin-left:8px;color:var(--blue)}
.compressed>summary small,tr.compressed td:first-child small{color:var(--violet)}
code,pre,.mono{font:13px/1.55 var(--mono)}
pre{tab-size:2;padding:12px;margin:0 0 12px;background:var(--surface);border-radius:5px;overflow:auto;max-height:400px}
#results details details{padding-left:14px;border:0;margin-bottom:10px}
#results details details summary{padding:4px;color:var(--blue);font-size:13px}
#results details .original summary{color:var(--violet)}
.why,#deps,#routing{overflow-wrap:anywhere;white-space:pre-wrap;font-size:12px;color:var(--muted)}
#deps:empty,#routing:empty,#error:empty{display:none}
#route{gap:8px;margin-top:14px}#route button{margin-top:8px}
#pages button{min-height:32px;padding:4px 10px}#pages button:disabled{cursor:default}#pages[hidden]{display:none}
.scroll{max-height:530px;overflow:auto;margin:12px 0}
table{width:100%;border-collapse:collapse;text-align:left;font-size:13px}
th{position:sticky;top:0;background:var(--surface);color:var(--muted);font-weight:500}
td,th{padding:8px;vertical-align:top}td{border-bottom:1px solid var(--rule)}
td:nth-child(2){max-width:260px;overflow-wrap:anywhere}td:last-child,th:last-child{text-align:right}
td small{display:block;font-size:12px;color:var(--muted)}
td:nth-child(2) small{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
td button{border:0;min-height:30px;padding:4px 6px;color:var(--blue)}
td button:hover{text-decoration:underline}tr.compressed button{color:var(--violet)}
tr.warm{box-shadow:inset 3px 0 var(--blue)}
tr.hot{box-shadow:inset 3px 0 #ff9f98}tr.cold{box-shadow:inset 3px 0 var(--muted)}tr.compressed{box-shadow:inset 3px 0 var(--violet)}
@media(max-width:900px){main{grid-template-columns:minmax(0,1fr);gap:30px}#stats{order:3;margin:0;width:100%}#refresh{margin-left:auto}}
@media(max-width:600px){
  header,form{gap:8px}h1{font-size:16px}#refresh{font-size:13px;padding:6px 10px}
  #find{display:grid;grid-template-columns:minmax(0,1fr) 35%}
  #find .stretch,#retrieve{grid-column:1/-1}#retrieve-budget{width:100%}
  summary small{float:none;margin:0}summary code{display:block;margin:3px 0 0 16px}
  th,td{padding:6px}
}
</style>
</head>
<body>
<header>
  <h1>Spacefolding <span>Inspector</span></h1>
  <details id="stats" class="muted">
    <summary id="stats-count">Reading the index…</summary>
    <pre id="stats-info"></pre>
  </details>
  <button id="refresh" aria-label="Refresh index">Refresh</button>
</header>
<form id="find">
  <label class="stretch">Query<input id="retrieve-query" required placeholder="Search for a symbol or describe a task" autocomplete="off"></label>
  <label>Mode<select id="retrieve-mode"><option value="focused">Focused</option><option value="broad">Broad</option><option value="exhaustive">Exhaustive</option></select></label>
  <label>Token limit<input id="retrieve-budget" type="number" min="1" step="1" inputmode="numeric" placeholder="Auto"></label>
  <button id="retrieve">Retrieve</button>
</form>
<p id="error" role="alert"></p>
<main>
  <section aria-labelledby="pack-title">
    <div class="bar"><h2 id="pack-title">Context pack</h2><span class="count" id="usage"></span></div>
    <div id="meter" aria-hidden="true"></div>
    <p id="retrieval" class="muted" role="status">Run a query to see which source lines fit.</p>
    <div id="results"></div>
  </section>
  <section aria-labelledby="index-title">
    <div class="bar"><h2 id="index-title">Indexed chunks</h2><small>Choose an ID to inspect dependencies</small></div>
    <p id="empty-msg" class="muted" hidden>No chunks ingested. Ingest a project, then refresh the index.</p>
    <pre id="deps" role="status"></pre>
    <div class="scroll">
      <table id="chunk-table"><thead><tr><th>ID / tier</th><th>Source</th><th>Tokens</th></tr></thead><tbody id="rows"></tbody></table>
    </div>
    <nav id="pages" class="bar" aria-label="Index pages" hidden>
      <button id="prev">Previous</button>
      <small id="range" role="status"></small>
      <button id="next">Next</button>
    </nav>
    <form id="route">
      <label class="stretch">Routing task<input id="task" required placeholder="Score the index against a task" autocomplete="off"></label>
      <button id="score">Score</button>
    </form>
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

async function load() {
  const [chunks,stats] = await Promise.all([api('/api/chunks'),api('/api/stats')]);
  state.chunks = new Map(chunks.map(chunk => [chunk.id,chunk]));
  state.tiers.clear();
  byId('stats-count').textContent = [number(stats.files.length)+' files', number(stats.totalChunks)+' chunks',
    number(stats.totalTokensEstimate)+' estimated tokens'].join('  ·  ');
  const dates = stats.oldestTimestamp ? [new Date(stats.oldestTimestamp).toLocaleString()+' – '+new Date(stats.newestTimestamp).toLocaleString()] : [];
  byId('stats-info').textContent = dates.concat(stats.files.slice(0,5).map(file =>
    file.path+' · '+number(file.chunkCount)+' chunks · '+number(file.tokensEstimate)+' tokens')).join('\n');
  selected = undefined;
  byId('empty-msg').hidden = chunks.length>0;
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
run(load);
</script>
</body></html>`;
