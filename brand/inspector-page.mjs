// Rewrites the web inspector page (the PAGE string in src/web/server.ts) from the brand folder, so the
// page self-hosts everything with no CDN: the three OFL fonts and the icon are inlined as data URIs, and
// the living mark is the one-canvas variant from brand/logo/spacefolding-logo.js, inlined verbatim.
// Branding only: every element id and the page's script are left as they are.
//
//   node brand/inspector-page.mjs           # rewrite the PAGE block in src/web/server.ts
//   node brand/inspector-page.mjs --check   # exit 1 if the PAGE block is not what this would write

import * as NodeFS from 'node:fs';
import * as NodePath from 'node:path';

const root = NodePath.resolve(import.meta.dirname, '..');
const brand = NodePath.join(root, 'brand');
const target = NodePath.join(root, 'src', 'web', 'server.ts');
const tokens = JSON.parse(NodeFS.readFileSync(NodePath.join(brand, 'colour', 'tokens.json'), 'utf8'));
const t = (name) => tokens[name].value;

const font = (file) => `data:font/woff2;base64,${NodeFS.readFileSync(NodePath.join(brand, 'fonts', file)).toString('base64')}`;
// The favicon is brand/icon.svg, URL-encoded so it can be a data URI. '#' and '%' are the only characters
// in it that need escaping beyond the usual <>"; spaces and quotes are encoded for safety.
const icon = `data:image/svg+xml,${NodeFS.readFileSync(NodePath.join(brand, 'icon.svg'), 'utf8').trim()
  .replace(/%/g, '%25').replace(/#/g, '%23').replace(/"/g, '%22').replace(/</g, '%3C').replace(/>/g, '%3E').replace(/\s+/g, '%20')}`;
const logo = NodeFS.readFileSync(NodePath.join(brand, 'logo', 'spacefolding-logo.js'), 'utf8').trim();
if (/[`]|\$\{/.test(logo)) { throw new Error('spacefolding-logo.js contains a backtick or ${ and cannot be inlined in String.raw'); }
// The file's header comment shows a usage example with a literal </script>, which would end the inline
// element. In a comment, <\/script> reads the same to JavaScript and is not a tag to the HTML parser.
const logoInline = logo.replace(/<\/script/gi, '<\\/script');

const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Spacefolding Inspector</title>
<link rel="icon" type="image/svg+xml" href="${icon}">
<meta name="theme-color" content="${t('field')}">
<style>
/* Space Folding, a tool by Nebnet. Tokens: brand/colour/tokens.css. Fonts: Figtree, Fraunces italic and
   Martian Mono, latin subsets under the SIL Open Font License 1.1 (brand/fonts/OFL.txt), self-hosted here
   as data URIs so the page makes no third-party requests. */
@font-face{font-family:'Figtree';font-style:normal;font-weight:400 600;font-display:swap;src:url(${font('figtree.woff2')}) format('woff2')}
@font-face{font-family:'Fraunces';font-style:italic;font-weight:400 600;font-display:swap;src:url(${font('fraunces-italic.woff2')}) format('woff2')}
@font-face{font-family:'Martian Mono';font-style:normal;font-weight:400 500;font-display:swap;src:url(${font('martian-mono.woff2')}) format('woff2')}
:root{--bg:${t('field')};--tile:${t('tile')};--border:${t('border')};--fg:${t('starlight')};--lavender:${t('lavender')};--blue:${t('blue')};--accent:${t('accent')};--accent-hover:${t('accent-hover')};--muted:${t('muted')};--hot:#FF5A4E;--warm:#FFB020;--cold:#33A9FF;--compressed:#FF4FA3}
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
.row{display:grid;grid-template-columns:2fr 1fr;gap:16px}
@media (max-width:900px){.row{grid-template-columns:1fr}}
section{background:var(--tile);border:1px solid var(--border);border-radius:12px;padding:12px;overflow:auto}
h2{font:italic 500 15px/1.2 Fraunces,Georgia,serif;margin:0 0 8px;color:var(--fg)}
table{width:100%;border-collapse:collapse}
th{font:500 11px/1 'Martian Mono',ui-monospace,monospace;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);text-align:left}
th,td{padding:8px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
tr:hover{background:var(--border);cursor:pointer;outline:none}
.hot{background:#FF5A4E22}.warm{background:#FFB02018}.cold{background:#33A9FF22}.compressed{background:#FF4FA322}
.muted{color:var(--muted)}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;background:var(--border);margin-right:6px;color:var(--lavender)}
.stats{display:flex;flex-wrap:wrap;gap:8px}
.mono{font-family:'Martian Mono',ui-monospace,SFMono-Regular,monospace;font-size:12px}
.small{font-size:12px;white-space:pre-wrap}
.empty-state{padding:40px 32px;text-align:center;color:var(--muted)}
.empty-state canvas{width:220px;height:220px;display:block;margin:0 auto 16px}
.empty-state .eyebrow{display:block;margin-bottom:8px}
.empty-state p{margin:0;color:var(--fg)}
</style></head>
<body>
<header>
  <div><span class="eyebrow">space folding · a tool by nebnet</span><h1>Spacefolding Inspector</h1></div>
  <div style="display:flex;gap:8px;flex-wrap:wrap"><input id="task" placeholder="Score chunks against a task" aria-label="Task to score chunks against" style="flex:1;min-width:260px"><button id="score" class="primary">Score</button><button id="refresh">Refresh</button></div>
  <div style="display:flex;gap:8px;flex-wrap:wrap"><input id="retrieve-query" placeholder="Retrieve context for a query" aria-label="Query to retrieve context for" style="flex:1;min-width:260px"><select id="retrieve-mode" aria-label="Retrieval mode"><option value="focused">focused</option><option value="broad">broad</option><option value="exhaustive">exhaustive</option></select><button id="retrieve" class="primary">Retrieve</button></div>
  <div id="stats" class="stats"></div>
</header>
<main class="row">
  <section>
    <div id="empty-msg" class="empty-state" style="display:none">
      <canvas id="empty-mark" width="440" height="440" role="img" aria-label="Space Folding mark: a folded sheet of space made of a cloud of points, with an orbit"></canvas>
      <span class="eyebrow">nothing indexed yet</span>
      <p>No chunks ingested.</p>
    </div>
    <table id="chunk-table"><thead><tr><th>ID</th><th>Path</th><th>Type</th><th>Tokens</th><th>Text</th><th>Timestamp</th></tr></thead><tbody id="rows"></tbody></table>
  </section>
  <section>
    <h2>Retrieval</h2>
    <pre id="retrieval" class="small muted">No retrieval result.</pre>
    <h2 style="margin-top:12px">Dependencies</h2>
    <pre id="deps" class="small muted">No chunk selected.</pre>
    <h2 style="margin-top:12px">Routing</h2>
    <pre id="routing" class="small muted">No routing result.</pre>
  </section>
</main>
<script>
const state={chunks:[],tiers:{}};
const trim=(text,size=120)=>text&&text.length>size?text.slice(0,size-1)+'…':text||'';
const escapeHtml=text=>String(text).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const tierOf=id=>state.tiers[id]||'';
async function load(){
  const [chunks,stats]=await Promise.all([fetch('/api/chunks').then(r=>r.json()),fetch('/api/stats').then(r=>r.json())]);
  state.chunks=chunks; renderStats(stats); renderRows();
  document.getElementById('empty-msg').style.display=chunks.length===0?'block':'none';
  document.getElementById('chunk-table').style.display=chunks.length===0?'none':'table';
}
function renderStats(stats){
  const pills=['Chunks '+stats.totalChunks,'~Tokens '+stats.totalTokensEstimate,'Files '+stats.files.length];
  if(stats.oldestTimestamp)pills.push('From '+new Date(stats.oldestTimestamp).toLocaleDateString());
  if(stats.newestTimestamp)pills.push('To '+new Date(stats.newestTimestamp).toLocaleDateString());
  for(const file of stats.files.slice(0,5))pills.push(file.path+' '+file.chunkCount+' chunks ~'+file.tokensEstimate);
  document.getElementById('stats').innerHTML=pills.map(v=>'<span class="pill">'+escapeHtml(v)+'</span>').join('');
}
function renderRows(){
  document.getElementById('rows').innerHTML=state.chunks.map(chunk=>{
    const tier=tierOf(chunk.id);
    return '<tr class="'+escapeHtml(tier)+'" data-id="'+escapeHtml(chunk.id)+'" tabindex="0"><td class="mono">'+escapeHtml(chunk.id.slice(0,8))+'</td><td class="mono small">'+escapeHtml(chunk.path||chunk.source||'')+'</td><td>'+escapeHtml(chunk.type)+'</td><td>'+escapeHtml(chunk.tokensEstimate||0)+'</td><td>'+escapeHtml(trim(chunk.text.replace(/\\s+/g,' ')))+'</td><td class="muted">'+escapeHtml(new Date(chunk.timestamp).toLocaleString())+'</td></tr>';
  }).join('');
}
async function score(){
  const task=document.getElementById('task').value.trim();
  if(!task)return;
  const result=await fetch('/api/score?task='+encodeURIComponent(task)).then(r=>r.json());
  state.tiers={};
  for(const id of result.hot)state.tiers[id]='hot';
  for(const id of result.warm)state.tiers[id]='warm';
  for(const id of result.cold)state.tiers[id]='cold';
  document.getElementById('routing').textContent=JSON.stringify({hot:result.hot.length,warm:result.warm.length,cold:result.cold.length},null,2);
  renderRows();
}
async function retrieve(){
  const query=document.getElementById('retrieve-query').value.trim();
  if(!query)return;
  const mode=document.getElementById('retrieve-mode').value;
  const result=await fetch('/api/retrieve?query='+encodeURIComponent(query)+'&mode='+mode).then(r=>r.json());
  if(result.error){document.getElementById('retrieval').textContent='Error: '+result.error;return;}
  const lines=[];
  lines.push('Intent: '+(result.plan?.intent||'?')+' | Strategy: '+(result.plan?.strategy||'?')+' | Mode: '+(result.selectionPolicy?.mode||mode));
  lines.push('Tokens: '+result.totalTokens+' / '+result.targetBudget+' target ('+result.budget+' hard cap)');
  if(result.chunks&&result.chunks.length>0){
    lines.push('');
    for(const c of result.chunks){
      const tier=c.tier||'warm';
      const reasons=(c.retrievalReasons||[]).join(', ');
      const scores=c.retrievalScores?' score '+Number(c.retrievalScores.final||0).toFixed(3):'';
      lines.push('['+tier.toUpperCase()+'] '+c.id.slice(0,8)+' '+(c.path||c.type)+' ~'+(c.tokensEstimate||0)+' tokens'+scores+(reasons?' ('+reasons+')':''));
    }
  } else {
    lines.push('No chunks returned.');
  }
  if(result.omittedCount>0)lines.push('\\n'+result.omittedCount+' chunks omitted: '+result.omitted.slice(0,3).map(o=>o.reason).join(', '));
  if(result.droppedCount>0)lines.push(result.droppedCount+' candidates dropped: '+result.dropped.slice(0,3).map(o=>o.reason).join(', '));
  if(result.compressedCount>0)lines.push(result.compressedCount+' chunks compressed');
  document.getElementById('retrieval').textContent=lines.join('\\n');
  state.tiers={};
  if(result.chunks)for(const c of result.chunks)state.tiers[c.id]=c.tier||'warm';
  renderRows();
}
async function showDependencies(id){
  const deps=await fetch('/api/dependencies?id='+encodeURIComponent(id)).then(r=>r.json());
  document.getElementById('deps').textContent=JSON.stringify(deps,null,2);
}
addEventListener('click',event=>{
  const row=event.target.closest('tr[data-id]');
  if(row)showDependencies(row.dataset.id);
});
addEventListener('keydown',event=>{
  if(event.key!=='Enter')return;
  const row=event.target.closest('tr[data-id]');
  if(row)showDependencies(row.dataset.id);
});
document.getElementById('score').onclick=score;
document.getElementById('retrieve').onclick=retrieve;
document.getElementById('refresh').onclick=load;
document.getElementById('task').addEventListener('keydown',event=>{if(event.key==='Enter')score();});
document.getElementById('retrieve-query').addEventListener('keydown',event=>{if(event.key==='Enter')retrieve();});
load();
</script>
<!-- The living mark on the empty state: brand/logo/spacefolding-logo.js inlined verbatim (it is the folding mark
     from brand/logo.js). It draws one still frame under prefers-reduced-motion. -->
<script>${logoInline}</script>
<script>SpaceFoldingLogo.mount(document.getElementById('empty-mark'),{points:2400,span:72,seed:15});</script>
</body></html>`;

const src = NodeFS.readFileSync(target, 'utf8');
const start = src.indexOf('const PAGE = String.raw`');
const end = src.indexOf('`;', start);
if (start < 0 || end < 0) { throw new Error('PAGE block not found in ' + target); }
const next = src.slice(0, start) + 'const PAGE = String.raw`' + page + src.slice(end);
const current = src.slice(start, end + 2);
const candidate = 'const PAGE = String.raw`' + page + '`;';
if (process.argv.includes('--check')) {
  if (current !== candidate) { console.error('src/web/server.ts PAGE differs from brand/; run node brand/inspector-page.mjs'); process.exit(1); }
  console.log('The web inspector page matches brand/.');
} else {
  NodeFS.writeFileSync(target, next);
  console.log(`Wrote the inspector page into ${NodePath.relative(root, target)} (${(page.length / 1024).toFixed(0)} KB, fonts and mark inlined).`);
}
