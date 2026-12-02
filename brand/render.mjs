// Renders every PNG in brand/logo/png/ from the living logo, so they match the moving mark exactly.
// No dependencies: it writes one harness page per still, screenshots each with the headless Chromium
// shell, and packs favicon.ico itself (16/32/48 px PNG entries). The stills are the engine's
// reduced-motion frame (t = 5 s): the fold lifted, the orbit as the brand sheet shows it.
//
//   node brand/render.mjs            # writes brand/logo/png/*
//   node brand/render.mjs --check    # exits 1 naming any file whose bytes differ, writes nothing
//
// CHROME must be a Chromium/Chrome binary that takes --headless --screenshot (Playwright's
// chromium_headless_shell is what this was written against). If it is missing the stills are pending,
// not faked: the script says so and exits 2.

import * as NodeFS from 'node:fs';
import * as NodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const brand = NodePath.resolve(import.meta.dirname);
const pngDir = NodePath.join(brand, 'logo', 'png');
const engine = NodePath.join(brand, 'logo', 'spacefolding-logo.js');
const tokens = JSON.parse(NodeFS.readFileSync(NodePath.join(brand, 'colour', 'tokens.json'), 'utf8'));
const FIELD = tokens.field.value, TILE = tokens.tile.value;

const CHROME = process.env.CHROME
  || '/home/ben/.cache/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-linux64/chrome-headless-shell';

// The app icon is the mark cropped to the sheet (span 60) on the tile, full bleed. Point counts follow
// the brand sheet's recipe for the sizes it names (64 px 1,200; 88 px 1,700; 32 px 500; 16 px 180) and
// step towards the hero's 9,000 as the icon grows, so small sizes stay dense enough to read.
const ICON_N = { 16: 180, 32: 500, 48: 800, 64: 1200, 128: 2400, 180: 3300, 192: 3500, 256: 4600, 512: 9000, 1024: 9000 };
const RADIUS = 22 / 96;

const stills = [];
for (const size of Object.keys(ICON_N).map(Number)) {
  stills.push({ file: `app-icon-${size}.png`, px: size, points: ICON_N[size], span: 60, bg: TILE });
}
stills.push({ file: 'app-icon-rounded-512.png', px: 512, points: 9000, span: 60, bg: TILE, radius: RADIUS });
for (const size of [512, 1024, 2048]) {
  stills.push({ file: `mark-${size}.png`, px: size, points: 9000, span: 76, bg: FIELD });
}
stills.push({ file: 'mark-transparent-1024.png', px: 1024, points: 9000, span: 76 });
stills.push({ file: 'mark-mono-1024.png', px: 1024, points: 9000, span: 76, mode: 'mono', bg: FIELD });
stills.push({ file: 'mark-nebnet-palette-1024.png', px: 1024, points: 9000, span: 76, mode: 'nebnet', bg: FIELD });

const page = (s) => `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:transparent}canvas{display:block}</style></head>
<body><canvas width="${s.px}" height="${s.px}"></canvas>
<script src="file://${engine}"></script>
<script>SpaceFoldingLogo.mount(document.querySelector('canvas'), ${JSON.stringify({
  points: s.points, span: s.span, seed: 15, still: true, time: 5, pixels: s.px,
  mode: s.mode || 'folding', bg: s.bg || '', radius: s.radius || 0 })});</script></body></html>`;

const shot = (s, work) => {
  const html = NodePath.join(work, s.file.replace('.png', '.html'));
  NodeFS.writeFileSync(html, page(s));
  const out = NodePath.join(work, s.file);
  const r = spawnSync(CHROME, ['--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--default-background-color=00000000',
    `--window-size=${s.px},${s.px}`, '--virtual-time-budget=4000', `--screenshot=${out}`, `file://${html}`],
    { encoding: 'utf8', maxBuffer: 1 << 24 });
  if (r.status !== 0 || !NodeFS.existsSync(out)) { throw new Error(`chromium failed for ${s.file}: ${r.stderr || r.status}`); }
  const png = NodeFS.readFileSync(out);
  if (png.readUInt32BE(16) !== s.px || png.readUInt32BE(20) !== s.px) { throw new Error(`${s.file} is not ${s.px}px square`); }
  return png;
};

// favicon.ico: an ICONDIR of PNG entries (PNG-compressed icons are accepted by every modern browser;
// Windows Vista+ reads them too). Same layout as BD Code's kit favicon.
const pngIco = (renditions) => {
  const dir = Buffer.alloc(6 + 16 * renditions.length);
  dir.writeUInt16LE(1, 2); dir.writeUInt16LE(renditions.length, 4);
  let offset = dir.length;
  renditions.forEach(({ size, contents }, i) => {
    const e = 6 + 16 * i;
    dir.writeUInt8(size, e); dir.writeUInt8(size, e + 1); dir.writeUInt16LE(1, e + 4); dir.writeUInt16LE(32, e + 6);
    dir.writeUInt32LE(contents.length, e + 8); dir.writeUInt32LE(offset, e + 12);
    offset += contents.length;
  });
  return Buffer.concat([dir, ...renditions.map((r) => r.contents)]);
};

const renderAll = () => {
  const work = NodeFS.mkdtempSync(NodePath.join(tmpdir(), 'sf-brand-'));
  const done = {};
  try {
    for (const s of stills) { done[s.file] = shot(s, work); }
  } finally {
    NodeFS.rmSync(work, { recursive: true, force: true });
  }
  done['favicon.ico'] = pngIco([16, 32, 48].map((size) => ({ size, contents: done[`app-icon-${size}.png`] })));
  return done;
};

if (!NodeFS.existsSync(CHROME)) {
  console.error(`No headless Chromium at ${CHROME}; set CHROME=<binary>. The stills are pending, not rendered.`);
  process.exit(2);
}

const done = renderAll();
if (process.argv.includes('--check')) {
  const stale = Object.keys(done).filter((f) => !NodeFS.existsSync(NodePath.join(pngDir, f))
    || !NodeFS.readFileSync(NodePath.join(pngDir, f)).equals(done[f]));
  if (stale.length) { console.error(`Stale stills (run node brand/render.mjs):\n${stale.map((f) => `  ${f}`).join('\n')}`); process.exit(1); }
  console.log(`All ${Object.keys(done).length} stills match brand/logo/png.`);
} else {
  NodeFS.mkdirSync(pngDir, { recursive: true });
  for (const [f, b] of Object.entries(done)) { NodeFS.writeFileSync(NodePath.join(pngDir, f), b); }
  console.log(`Wrote ${Object.keys(done).length} stills to brand/logo/png from ${NodePath.basename(engine)} (t = 5 s, seed 15).`);
}
