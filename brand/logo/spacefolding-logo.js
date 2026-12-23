/*
 * Space Folding living logo. A sheet of space with one corner folded in, drawn as a cloud of points.
 * No dependencies. Works in any browser with <canvas>. The point maths is the foldingBuild/foldingDraw
 * pair from ../logo.js (the Nebnet living-marks engine); this file adds a one-canvas mount() for apps.
 *
 *   <canvas id="logo" style="width: 320px; height: 320px"></canvas>
 *   <script src="spacefolding-logo.js"></script>
 *   <script>SpaceFoldingLogo.mount(document.getElementById('logo'));</script>
 *
 * Options (all optional):
 *   points  number of points. 9000 for a hero; 1700 at 88 px; 1200 / 500 / 180 at 64 / 32 / 16 px
 *   seed    point-layout seed. 15 (the mark's own)
 *   mode    'folding' (default), 'mono' (starlight only) or 'nebnet' (Nebnet's palette)
 *   span    how much of the scene fits the canvas. 74 to 76 shows the orbit ring; 56 to 60 crops to the sheet
 *   bg      a background colour to fill first, e.g. '#060410'. Leave out for a transparent canvas
 *   radius  with bg, the corner radius as a share of the width, e.g. 0.22 for an app icon
 *   disc    a colour for a round disc behind the mark
 *   hud     true draws the faint guide ring under the mark
 *   pixels  render at a fixed pixel size regardless of the canvas's CSS size (for stills)
 *   speed   1 is normal
 *   still   true draws one frame and stops. Reduced motion always does this
 *   time    the moment, in seconds, a still frame shows. 5 is the engine's still frame: the fold lifted
 *
 * mount() returns { stop(), drawAt(seconds) }.
 */
(function (root) {
'use strict';
function orbit(p, R, g) {
  p.a = R() * 6.2832;
  p.dim = R() < 0.2;
  p.rad = 29 + g() * (p.dim ? 2.2 : 0.55);
  p.h = g() * (p.dim ? 0.9 : 0.45);
  p.w = 0.16 * 29 / p.rad;
}

class Renderer {
constructor() {
this.COLS = {
folding: ['#B0A0EA', '#F4EFE6', '#6E9FE8', '#B388FF', '#DCC8FF', '#4A3F7A'],
mono: ['#F4EFE6', '#F4EFE6', '#F4EFE6', '#F4EFE6', '#F4EFE6', '#F4EFE6'],
nebnet: ['#3FE0F5', '#F4EFE6', '#33A9FF', '#FFB020', '#FF4FA3', '#33A9FF']
};
this.bk = [];
for (var i = 0; i < 18; i++) { this.bk.push([]); }
}
rng(seed) {
  var a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
build(n, seed) {
  var R = this.rng(seed), P = [], i, D = 2.0, SQ = Math.SQRT1_2;
  var g = function () { return (R() + R() + R() + R() - 2) * 1.732; };
  var S = 16, CX = 4, CY = -4, CR = 20, ZC = D + 0.6;
  var inSheet = function (x, y) { return Math.abs(x) <= S && Math.abs(y) <= S && x - y <= CR; };
  var inFlap = function (x, y) { return x >= CX && x <= S && y >= -S && y <= CY && x - y <= CR; };
  var SEG = [
    [-S, S, S, S, 32, 0],
    [S, S, S, CY, S - CY, 0],
    [S, CY, CX, -S, (S - CX) * Math.SQRT2, 1],
    [CX, -S, -S, -S, S + CX, 0],
    [-S, -S, -S, S, 32, 0],
    [S, CY, CX, CY, S - CX, 2],
    [CX, -S, CX, CY, S + CY, 2]
  ];
  var LP = 0, w;
  for (w = 0; w < SEG.length; w++) { LP += SEG[w][4] * (SEG[w][5] === 1 ? 2.5 : 1); }
  var col = function (k, u) {
    if (k === 1) { return u < 0.75 ? 3 : 4; }
    if (k === 2) { return u < 0.28 ? 2 : u < 0.68 ? 0 : 3; }
    if (k === 3) { return u < 0.35 ? 2 : u < 0.6 ? 5 : u < 0.8 ? 0 : u < 0.9 ? 3 : 1; }
    return u < 0.7 ? 0 : u < 0.82 ? 1 : 5;
  };
  for (i = 0; i < n; i++) {
    var roll = R(), k, x = 0, y = 0, z = 0, p = {}, c;
    if (roll < 0.16) {
      k = 0;
      if (roll < 0.12) {
        do { x = R() * 32 - 16; y = R() * 32 - 16; } while (!inSheet(x, y));
        z = R() < 0.25 ? (R() * 2 - 1) * D : (R() < 0.5 ? -D : D) + g() * 0.25;
        c = col(0, R());
      } else {
        do { x = CX + R() * (S - CX); y = -S + R() * (S + CY); } while (!inFlap(x, y));
        z = D + 0.4 + g() * 0.15; p.flap = 1;
        c = 3;
      }
    } else if (roll < 0.56) {
      k = 4;
      var L = R() * LP, seg = SEG[SEG.length - 1], u = R();
      for (w = 0; w < SEG.length; w++) { L -= SEG[w][4] * (SEG[w][5] === 1 ? 2.5 : 1); if (L <= 0) { seg = SEG[w]; break; } }
      x = seg[0] + (seg[2] - seg[0]) * u; y = seg[1] + (seg[3] - seg[1]) * u;
      if (seg[5] === 1) { z = D + g() * 0.2; c = R() < 0.7 ? 3 : 4; }
      else if (seg[5] === 2) { z = D + 0.4; p.flap = 1; c = R() < 0.8 ? 3 : 4; }
      else { z = (R() * 2 - 1) * D; c = R() < 0.58 ? 0 : R() < 0.9 ? 3 : 1; }
      x += g() * 0.2; y += g() * 0.2;
    } else if (roll < 0.59) {
      k = 1;
      var rc = 3 * Math.pow(R(), 1.6), th = R() * 6.2832, ph = Math.acos(2 * R() - 1);
      x = CX + rc * Math.sin(ph) * Math.cos(th); y = CY + rc * Math.cos(ph); z = ZC + rc * Math.sin(ph) * Math.sin(th); p.flap = 1;
    } else if (roll < 0.94) {
      k = 2;
      orbit(p, R, g);
    } else {
      k = 3;
      x = R() * 72 - 36; y = R() * 72 - 36; z = R() * 72 - 36;
      p.vx = g() * 0.35; p.vy = -0.3 + g() * 0.3; p.vz = g() * 0.35;
    }
    if (p.flap) { p.d = (CR - (x - y)) * SQ; }
    var len = Math.sqrt(x * x + y * y + z * z) || 1;
    p.k = k; p.x = x; p.y = y; p.z = z;
    p.dx = x / len * 0.7 + g() * 0.3; p.dy = y / len * 0.7 + g() * 0.3; p.dz = z / len * 0.7 + g() * 0.3;
    p.c = k === 0 || k === 4 ? c : col(k, R());
    p.s = R() < 0.025 ? 1.4 + R() * 0.7 : k === 2 ? 0.42 + R() * 0.42 : 0.55 + R() * 0.5;
    p.ph = R() * 6.2832;
    if (!p.w) { p.w = 0.6 + R() * 1.8; }
    P.push(p);
  }
  return P;
}
draw(v, t) {
  var c = v.c, ctx = v.ctx, i, p, b;
  var dpr = Math.min(window.devicePixelRatio || 1, 2);
  var W = v.fixed || Math.round((c.clientWidth || c.width) * dpr);
  if (W < 8) { return; }
  if (c.width !== W || c.height !== W) { c.width = W; c.height = W; }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, W, W);
  if (v.bg) {
    ctx.fillStyle = v.bg;
    if (v.radius && ctx.roundRect) { ctx.beginPath(); ctx.roundRect(0, 0, W, W, v.radius * W); ctx.fill(); }
    else { ctx.fillRect(0, 0, W, W); }
  }
  ctx.save();
  if (v.disc) {
    ctx.fillStyle = v.disc;
    ctx.beginPath(); ctx.arc(W / 2, W / 2, W / 2, 0, 6.2832); ctx.fill();
    ctx.beginPath(); ctx.arc(W / 2, W / 2, W / 2 - 0.5, 0, 6.2832); ctx.clip();
  }
  var k = W / v.span, cx = W / 2, cy = W / 2, cam = 120, SQ = Math.SQRT1_2, D = 2.0, CX = 4, CY = -4, ZC = D + 0.6, DA = 12 * SQ;
  var yaw = 0.26 * Math.sin(t * 0.21), pitch = 0.08 * Math.sin(t * 0.16 + 1);
  var cyw = Math.cos(yaw), syw = Math.sin(yaw), cpt = Math.cos(pitch), spt = Math.sin(pitch);
  var bp = (t % 12) / 12, sc = bp < 0.2 ? Math.sin(bp / 0.2 * Math.PI) : 0;
  sc = sc * sc * 1.1;
  var cra = Math.cos(0.38), sra = Math.sin(0.38), crz = Math.cos(-0.43), srz = Math.sin(-0.43);
  var spin = t * 1.4, csp = Math.cos(spin), ssp = Math.sin(spin);
  var fw = Math.sin(Math.PI * t / 16), th = 0.06 + 0.42 * fw * fw, ct = Math.cos(th), st = Math.sin(th), dot = Math.max(dpr, W * 0.003);
  var proj = function (x, y, z) {
    var xr = x * cyw + z * syw, zr = -x * syw + z * cyw;
    var yr = y * cpt - zr * spt;
    zr = y * spt + zr * cpt;
    var f = cam / (cam - zr);
    return [cx + xr * f * k, cy + yr * f * k, zr, f];
  };
  var wrap = function (a) { return ((a + 36) % 72 + 72) % 72 - 36; };
  for (b = 0; b < 18; b++) { this.bk[b].length = 0; }
  for (i = 0; i < v.pts.length; i++) {
    p = v.pts[i];
    var x, y, z;
    if (p.k === 2) {
      var a = p.a + t * p.w, x0 = p.rad * Math.cos(a), z0 = p.rad * Math.sin(a), y0 = p.h;
      var y2 = y0 * cra + z0 * sra;
      z = z0 * cra - y0 * sra;
      x = x0 * crz - y2 * srz;
      y = x0 * srz + y2 * crz - 3;
    } else if (p.k === 3) {
      x = wrap(p.x + p.vx * t); y = wrap(p.y + p.vy * t); z = wrap(p.z + p.vz * t);
    } else {
      x = p.x; y = p.y; z = p.z;
      if (p.k === 1) { var xs = (x - CX) * csp - (z - ZC) * ssp; z = ZC + (x - CX) * ssp + (z - ZC) * csp; x = CX + xs; }
      x += 0.12 * Math.sin(t * p.w + p.ph) + p.dx * sc;
      y += 0.12 * Math.cos(t * p.w * 0.8 + p.ph * 1.3) + p.dy * sc;
      z += p.dz * sc;
      if (p.flap) { var lift = p.d * (1 - ct); x += lift * SQ; y -= lift * SQ; z = D + p.d * st + (z - D) * ct; }
    }
    var q = proj(x, y, z);
    var depth = (q[2] + 30) / 60;
    var lvl = p.k === 0 || p.k === 3 || p.dim || depth < 0.33 ? 0 : depth < 0.6 ? 1 : 2;
    if (p.k === 4) { lvl = depth < 0.5 ? 1 : 2; }
    var s = p.s * q[3] * dot;
    if (Math.sin(t * p.w * 2.3 + p.ph * 5) > 0.985) { lvl = 2; s *= 1.65; }
    this.bk[p.c * 3 + lvl].push(q[0], q[1], s);
  }
  ctx.globalCompositeOperation = 'lighter';
  var cols = this.COLS[v.mode] || this.COLS.folding, al = [0.3, 0.58, 0.95], list, h;
  for (b = 0; b < 18; b++) {
    list = this.bk[b];
    if (!list.length) { continue; }
    ctx.fillStyle = cols[(b / 3) | 0];
    ctx.globalAlpha = al[b % 3];
    for (i = 0; i < list.length; i += 3) {
      h = list[i + 2];
      ctx.fillRect(list[i] - h / 2, list[i + 1] - h / 2, h, h);
    }
  }
  var lA = DA * (1 - ct), core = proj(CX + lA * SQ, CY - lA * SQ, D + DA * st), gr = ctx.createRadialGradient(core[0], core[1], 0, core[0], core[1], 7 * k);
  gr.addColorStop(0, cols[4]);
  gr.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.globalAlpha = 0.68;
  ctx.fillStyle = gr;
  ctx.fillRect(core[0] - 7 * k, core[1] - 7 * k, 14 * k, 14 * k);
  if (v.hud) {
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 0.3;
    ctx.strokeStyle = cols[0];
    ctx.lineWidth = dpr;
    ctx.beginPath();
    for (i = 0; i <= 72; i++) {
      var e = proj(24 * Math.cos(i / 72 * 6.2832), 25, 24 * Math.sin(i / 72 * 6.2832));
      if (i === 0) { ctx.moveTo(e[0], e[1]); } else { ctx.lineTo(e[0], e[1]); }
    }
    for (i = 0; i < 8; i++) {
      var ta = i / 8 * 6.2832 + t * 0.1;
      var u0 = proj(24 * Math.cos(ta), 25, 24 * Math.sin(ta)), u1 = proj(24 * Math.cos(ta), 27.5, 24 * Math.sin(ta));
      ctx.moveTo(u0[0], u0[1]); ctx.lineTo(u1[0], u1[1]);
    }
    ctx.stroke();
  }
  ctx.restore();
}
}

function mount(canvas, opts) {
opts = opts || {};
var r = new Renderer();
var v = {
c: canvas, ctx: canvas.getContext('2d'), mode: opts.mode || 'folding', disc: opts.disc || '',
hud: !!opts.hud, span: opts.span || 76, bg: opts.bg || '', radius: opts.radius || 0,
fixed: opts.pixels || 0, pts: null
};
v.pts = r.build(opts.points || 9000, opts.seed || 15);
var reduced = typeof window !== 'undefined' && window.matchMedia &&
window.matchMedia('(prefers-reduced-motion: reduce)');
var speed = opts.speed > 0 ? opts.speed : 1, T = opts.time || 0, dead = false, raf = 0;
var last = performance.now();
function loop(now) {
if (dead) { return; }
var dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
last = now;
T += dt * speed;
r.draw(v, T);
raf = requestAnimationFrame(loop);
}
function start() {
if (raf) { cancelAnimationFrame(raf); raf = 0; }
if (opts.still || (reduced && reduced.matches)) {
T = opts.time == null ? 5 : opts.time;
r.draw(v, T);
} else {
last = performance.now();
raf = requestAnimationFrame(loop);
}
}
if (!opts.still && reduced && reduced.addEventListener) { reduced.addEventListener('change', start); }
start();
return {
stop: function () {
dead = true;
if (raf) { cancelAnimationFrame(raf); }
if (reduced && reduced.removeEventListener) { reduced.removeEventListener('change', start); }
},
drawAt: function (t) { r.draw(v, t); }
};
}

var api = { mount: mount };
root.SpaceFoldingLogo = api;
if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
})(typeof window !== 'undefined' ? window : this);
