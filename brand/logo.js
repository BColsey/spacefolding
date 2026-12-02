/*
 * Nebnet living marks — particle-canopy logos ported verbatim from the brand sheets:
 *   data-mark="nebnet"   "a door made of a cloud of points, with an orbit"  (Nebnet living logo: Orbit)
 *   data-mark="bd"       "a grey cat's head made of a cloud of points, with an orbit"  (BD Code living logo)
 *   data-mark="keyhole"  "a keyhole made of a cloud of points, with an orbit"  (Keyhole living logo: a glint travels the rim)
 *   data-mark="folding"  "a folded sheet of space made of a cloud of points, with an orbit"  (Space Folding living logo: the fold lifts and settles)
 * The React lifecycle is replaced by one shared requestAnimationFrame loop that only
 * draws canvases that are on screen.
 *
 * Animates every <canvas class="mark">. Attributes:
 *   data-mark   nebnet | bd | keyhole | folding (default nebnet)
 *   data-n      point count (default 1000)     data-mode  colour palette (see COLS; default space / bd / keyhole / folding)
 *   data-span   world units across the canvas  data-disc  fill colour behind the mark
 *   data-hud    "1" draws the faint orbit ring  data-seed  point-layout seed
 */
window.NebnetMark = (() => {
  const COLS = {
    space: ['#3FE0F5', '#F4EFE6', '#33A9FF', '#FF4FA3', '#FFB020', '#FF5A4E'],
    mono: ['#F4EFE6', '#F4EFE6', '#F4EFE6', '#F4EFE6', '#F4EFE6', '#F4EFE6'],
    keyhole: ['#FFB020', '#F4EFE6', '#AFCBD0', '#FFB020', '#FFB020', '#F4EFE6'],
    bd: ['#C9D1DC', '#F4EFE6', '#7E97BC', '#D6DC5C', '#EAA0AE', '#5C6F8C'],
    nebnet: ['#3FE0F5', '#F4EFE6', '#33A9FF', '#FFB020', '#FF4FA3', '#33A9FF'],
    folding: ['#B0A0EA', '#F4EFE6', '#6E9FE8', '#B388FF', '#DCC8FF', '#4A3F7A'],
  };
  const MARKS = {
    nebnet: { build: nebnetBuild, draw: nebnetDraw },
    bd: { build: bdBuild, draw: bdDraw },
    keyhole: { build: keyholeBuild, draw: keyholeDraw },
    folding: { build: foldingBuild, draw: foldingDraw },
  };
  const bk = [];
  for (var i = 0; i < 18; i++) { bk.push([]); }
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const io = !reduced && 'IntersectionObserver' in window
    ? new IntersectionObserver(function (es) { es.forEach(function (e) { e.target._view.visible = e.isIntersecting; }); }, { rootMargin: '80px' })
    : null;
  let views = [], T = 0, raf = 0, last = 0;

  function find() {
    var out = [], list = document.querySelectorAll('canvas.mark'), c, v;
    for (var i = 0; i < list.length; i++) {
      c = list[i];
      if (!c.getContext || c._view) { continue; }
      var mark = c.getAttribute('data-mark') || 'nebnet';
      v = { c: c, ctx: c.getContext('2d'), visible: !io, mark: MARKS[mark] || MARKS.nebnet,
        n: Number(c.getAttribute('data-n')) || 1000,
        mode: c.getAttribute('data-mode') || (mark === 'bd' ? 'bd' : mark === 'keyhole' ? 'keyhole' : mark === 'folding' ? 'folding' : 'space'), disc: c.getAttribute('data-disc') || '',
        hud: c.getAttribute('data-hud') === '1',
        span: Number(c.getAttribute('data-span')) || 72,
        seed: Number(c.getAttribute('data-seed')) || (mark === 'bd' ? 11 : mark === 'keyhole' ? 13 : mark === 'folding' ? 15 : 7), pts: null };
      c._view = v;
      if (io) { io.observe(c); }
      out.push(v);
    }
    return out;
  }

  function frame(t, all) {
    for (var i = 0; i < views.length; i++) {
      var v = views[i];
      if (!v.pts) { v.pts = v.mark.build(v.n, v.seed); }
      if (all || v.visible) { v.mark.draw(v, t); }
    }
  }

  function loop(now) {
    var dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    T += dt;
    if (!document.hidden) { frame(T); }
    raf = requestAnimationFrame(loop);
  }

  function start() {
    views = views.filter(function (v) { return v.c.isConnected; }).concat(find());
    if (!views.length) { return; }
    if (reduced) { frame(5, true); return; }  // one still frame on every canvas, as the brand sheets do
    if (!raf) { last = performance.now(); raf = requestAnimationFrame(loop); }
  }

  // ---- cores below are verbatim from the brand sheets (rng, build, draw) ----
  function rng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Nebnet mark: the door and its orbit
function nebnetBuild(n, seed) {
var R = rng(seed), P = [], i, D = 3.2;
var g = function () { return (R() + R() + R() + R() - 2) * 1.732; };
var inDoor = function (x, y) { return y >= -5 ? Math.abs(x) <= 14 : x * x + (y + 5) * (y + 5) <= 196; };
var inHole = function (x, y) { return x * x + (y + 5) * (y + 5) <= 30.25; };
var col = function (k, u) {
if (k === 1) { return u < 0.55 ? 4 : 1; }
if (k === 2) { return u < 0.45 ? 0 : u < 0.68 ? 2 : u < 0.86 ? 3 : u < 0.95 ? 1 : 4; }
if (k === 3) { return u < 0.35 ? 0 : u < 0.6 ? 1 : u < 0.8 ? 5 : u < 0.9 ? 3 : 2; }
if (k === 4) { return u < 0.45 ? 1 : u < 0.85 ? 0 : u < 0.93 ? 2 : 5; }
return u < 0.55 ? 0 : u < 0.78 ? 1 : u < 0.88 ? 2 : u < 0.94 ? 3 : u < 0.97 ? 5 : 4;
};
for (i = 0; i < n; i++) {
var roll = R(), k, x = 0, y = 0, z = 0, p = {};
if (roll < 0.1) {
k = 0;
do { x = R() * 28 - 14; y = R() * 38 - 19; } while (!inDoor(x, y) || inHole(x, y));
z = R() < 0.25 ? (R() * 2 - 1) * D : (R() < 0.5 ? -D : D) + g() * 0.25;
} else if (roll < 0.3) {
k = 4;
var L = R() * 154.5;
if (L < 24) { x = -14; y = -5 + L; }
else if (L < 48) { x = 14; y = -5 + (L - 24); }
else if (L < 76) { x = -14 + (L - 48); y = 19; }
else if (L < 120) { var a1 = Math.PI + (L - 76) / 14; x = 14 * Math.cos(a1); y = -5 + 14 * Math.sin(a1); }
else { var a2 = (L - 120) / 5.5; x = 5.5 * Math.cos(a2); y = -5 + 5.5 * Math.sin(a2); }
x += g() * 0.28; y += g() * 0.28; z = (R() * 2 - 1) * D;
} else if (roll < 0.34) {
k = 1;
var rc = 3 * Math.pow(R(), 1.6), th = R() * 6.2832, ph = Math.acos(2 * R() - 1);
x = rc * Math.sin(ph) * Math.cos(th); y = -5 + rc * Math.cos(ph); z = rc * Math.sin(ph) * Math.sin(th);
} else if (roll < 0.94) {
k = 2;
var u2 = R(), rr, ang, cr;
if (u2 < 0.12) {
rr = 7 * Math.pow(R(), 1.8); ang = R() * 6.2832; p.h = g() * 1.6 * (1 - rr / 8);
cr = R() < 0.6 ? 4 : 1;
} else if (u2 < 0.88) {
rr = 4 + 30 * Math.pow(R(), 0.9);
var arm = (R() < 0.5 ? 0 : Math.PI) + (R() < 0.15 ? Math.PI / 2 : 0);
var off = g() * (0.11 + 0.004 * rr);
if (off < -0.05 && off > -0.17 && R() < 0.85) { off = -off + 0.07; }
ang = arm + 3.6 * Math.log(rr / 4) + off;
p.h = g() * 0.35;
var knot = R() < 0.07;
cr = knot ? (R() < 0.6 ? 3 : 5) : rr < 14 ? (R() < 0.5 ? 1 : R() < 0.6 ? 0 : 4) : (R() < 0.5 ? 0 : R() < 0.7 ? 2 : 1);
} else {
rr = 5 + 29 * R(); ang = R() * 6.2832; p.h = g() * 0.5; p.dim = 1;
cr = R() < 0.5 ? 2 : R() < 0.7 ? 0 : 1;
}
p.rad = rr; p.a = ang; p.cr = cr; p.w = 0.13;
} else {
k = 3;
x = R() * 72 - 36; y = R() * 72 - 36; z = R() * 72 - 36;
p.vx = g() * 0.35; p.vy = -0.3 + g() * 0.3; p.vz = g() * 0.35;
}
var len = Math.sqrt(x * x + y * y + z * z) || 1;
p.k = k; p.x = x; p.y = y; p.z = z;
p.dx = x / len * 0.7 + g() * 0.3; p.dy = y / len * 0.7 + g() * 0.3; p.dz = z / len * 0.7 + g() * 0.3;
p.c = p.cr !== undefined ? p.cr : col(k, R());
p.s = R() < 0.04 ? 1.6 + R() * 0.8 : k === 2 ? 0.42 + R() * 0.42 : 0.55 + R() * 0.5;
p.ph = R() * 6.2832;
if (!p.w) { p.w = 0.6 + R() * 1.8; }
P.push(p);
}
return P;
}
function nebnetDraw(v, t) {
var c = v.c, ctx = v.ctx, i, p, b;
var dpr = Math.min(window.devicePixelRatio || 1, 2);
var W = Math.round((c.clientWidth || c.width) * dpr);
if (W < 8) { return; }
if (c.width !== W) { c.width = W; c.height = W; }
ctx.setTransform(1, 0, 0, 1, 0, 0);
ctx.globalCompositeOperation = 'source-over';
ctx.globalAlpha = 1;
ctx.clearRect(0, 0, W, W);
ctx.save();
if (v.disc) {
ctx.fillStyle = v.disc;
ctx.beginPath(); ctx.arc(W / 2, W / 2, W / 2, 0, 6.2832); ctx.fill();
ctx.beginPath(); ctx.arc(W / 2, W / 2, W / 2 - 0.5, 0, 6.2832); ctx.clip();
}
var k = W / v.span, cx = W / 2, cy = W / 2, cam = 120;
var yaw = 0.5 * Math.sin(t * 0.21), pitch = 0.14 * Math.sin(t * 0.16 + 1);
var cyw = Math.cos(yaw), syw = Math.sin(yaw), cpt = Math.cos(pitch), spt = Math.sin(pitch);
var bp = (t % 12) / 12, sc = bp < 0.2 ? Math.sin(bp / 0.2 * Math.PI) : 0;
sc = sc * sc * 3;
var cra = Math.cos(0.95), sra = Math.sin(0.95), crz = Math.cos(-0.6), srz = Math.sin(-0.6);
var spin = t * 1.4, csp = Math.cos(spin), ssp = Math.sin(spin);
var dot = Math.max(1, W * 0.0028);
var proj = function (x, y, z) {
var xr = x * cyw + z * syw, zr = -x * syw + z * cyw;
var yr = y * cpt - zr * spt;
zr = y * spt + zr * cpt;
var f = cam / (cam - zr);
return [cx + xr * f * k, cy + yr * f * k, zr, f];
};
var wrap = function (a) { return ((a + 36) % 72 + 72) % 72 - 36; };
for (b = 0; b < 18; b++) { bk[b].length = 0; }
for (i = 0; i < v.pts.length; i++) {
p = v.pts[i];
var x, y, z;
if (p.k === 2) {
var a = p.a + t * p.w, x0 = p.rad * Math.cos(a), z0 = p.rad * Math.sin(a), y0 = p.h;
var y2 = y0 * cra - z0 * sra;
z = y0 * sra + z0 * cra;
x = x0 * crz - y2 * srz;
y = x0 * srz + y2 * crz - 5;
} else if (p.k === 3) {
x = wrap(p.x + p.vx * t); y = wrap(p.y + p.vy * t); z = wrap(p.z + p.vz * t);
} else {
x = p.x; y = p.y; z = p.z;
if (p.k === 1) { var xs = x * csp - z * ssp; z = x * ssp + z * csp; x = xs; }
x += 0.22 * Math.sin(t * p.w + p.ph) + p.dx * sc;
y += 0.22 * Math.cos(t * p.w * 0.8 + p.ph * 1.3) + p.dy * sc;
z += p.dz * sc;
}
var q = proj(x, y, z);
var depth = (q[2] + 30) / 60;
var lvl = p.k === 3 || p.dim ? 0 : depth < 0.33 ? 0 : depth < 0.6 ? 1 : 2;
if (p.k === 0 || p.k === 4) { lvl = depth < 0.7 ? 0 : 1; }
var s = p.s * q[3] * dot;
if (Math.sin(t * p.w * 2.3 + p.ph * 5) > 0.985) { lvl = 2; s *= 1.9; }
bk[p.c * 3 + lvl].push(q[0], q[1], s);
}
ctx.globalCompositeOperation = 'lighter';
var cols = COLS[v.mode] || COLS.space, al = [0.3, 0.58, 0.95], list, h;
for (b = 0; b < 18; b++) {
list = bk[b];
if (!list.length) { continue; }
ctx.fillStyle = cols[(b / 3) | 0];
ctx.globalAlpha = al[b % 3];
for (i = 0; i < list.length; i += 3) {
h = list[i + 2];
ctx.fillRect(list[i] - h / 2, list[i + 1] - h / 2, h, h);
}
}
var core = proj(0, -5, 0), gr = ctx.createRadialGradient(core[0], core[1], 0, core[0], core[1], 8 * k);
gr.addColorStop(0, cols[4]);
gr.addColorStop(1, 'rgba(0,0,0,0)');
ctx.globalAlpha = 0.45;
ctx.fillStyle = gr;
ctx.fillRect(core[0] - 8 * k, core[1] - 8 * k, 16 * k, 16 * k);
if (v.hud) {
ctx.globalCompositeOperation = 'source-over';
ctx.globalAlpha = 0.3;
ctx.strokeStyle = cols[0];
ctx.lineWidth = dpr;
ctx.beginPath();
for (i = 0; i <= 72; i++) {
var e = proj(24 * Math.cos(i / 72 * 6.2832), 24, 24 * Math.sin(i / 72 * 6.2832));
if (i === 0) { ctx.moveTo(e[0], e[1]); } else { ctx.lineTo(e[0], e[1]); }
}
for (i = 0; i < 8; i++) {
var ta = i / 8 * 6.2832 + t * 0.1;
var u0 = proj(24 * Math.cos(ta), 24, 24 * Math.sin(ta)), u1 = proj(24 * Math.cos(ta), 26.5, 24 * Math.sin(ta));
ctx.moveTo(u0[0], u0[1]); ctx.lineTo(u1[0], u1[1]);
}
ctx.stroke();
}
ctx.restore();
}

  // BD Code mark: the cat and its features (blinking eyes, ear twitches, whiskers)
function bdBuild(n, seed) {
var R = rng(seed), P = [], i;
var g = function () { return (R() + R() + R() + R() - 2) * 1.732; };
var EARS = [[-16.5, -2, -12.5, -21, -3, -10.5], [16.5, -2, 12, -21.5, 3, -10.5]];
var headIn = function (x, y) { return Math.pow(Math.abs(x) / 16, 2.4) + Math.pow(Math.abs(y - 2) / 13, 2.2) <= 1; };
var inTri = function (x, y, t) {
var d1 = (x - t[2]) * (t[1] - t[3]) - (t[0] - t[2]) * (y - t[3]);
var d2 = (x - t[4]) * (t[3] - t[5]) - (t[2] - t[4]) * (y - t[5]);
var d3 = (x - t[0]) * (t[5] - t[1]) - (t[4] - t[0]) * (y - t[1]);
return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};
var earOf = function (x, y) { return headIn(x, y) ? 0 : inTri(x, y, EARS[0]) ? -1 : inTri(x, y, EARS[1]) ? 1 : 0; };
var surf = function (x, y) { return 5 * Math.sqrt(Math.max(0, 1 - (x / 17) * (x / 17) - ((y - 2) / 15) * ((y - 2) / 15))); };
var inEyeBox = function (x, y) { return Math.abs(y - 1) < 2.6 && Math.abs(x) > 2.6 && Math.abs(x) < 10.6; };
for (i = 0; i < n; i++) {
var roll = R(), k, x = 0, y = 0, z = 0, p = {}, c = 0, guard = 0;
if (roll < 0.14) {
k = 0;
do { x = R() * 34 - 17; y = R() * 37 - 22; guard++; }
while (guard < 60 && (!(headIn(x, y) || inTri(x, y, EARS[0]) || inTri(x, y, EARS[1])) || inEyeBox(x, y)));
z = surf(x, y) * (R() < 0.75 ? 1 : -0.6) + g() * 0.3;
c = R() < 0.6 ? 0 : R() < 0.6 ? 5 : 2;
} else if (roll < 0.5) {
k = 4;
do {
guard++;
if (R() < 0.62) {
var an = R() * 6.2832, ca = Math.cos(an), sa = Math.sin(an);
x = 16 * (ca < 0 ? -1 : 1) * Math.pow(Math.abs(ca), 2 / 2.4);
y = 2 + 13 * (sa < 0 ? -1 : 1) * Math.pow(Math.abs(sa), 2 / 2.2);
if (inTri(x, y, EARS[0]) || inTri(x, y, EARS[1])) { x = NaN; }
} else {
var e = EARS[R() < 0.5 ? 0 : 1], u = R();
if (R() < 0.55) { x = e[0] + (e[2] - e[0]) * u; y = e[1] + (e[3] - e[1]) * u; }
else { x = e[2] + (e[4] - e[2]) * u; y = e[3] + (e[5] - e[3]) * u; }
if (headIn(x, y)) { x = NaN; }
}
} while (isNaN(x) && guard < 60);
if (isNaN(x)) { x = 0; y = 15; }
x += g() * 0.25; y += g() * 0.25; z = g() * 1.1;
c = R() < 0.45 ? 1 : R() < 0.7 ? 0 : 2;
} else if (roll < 0.62) {
k = 1;
p.side = R() < 0.5 ? -1 : 1;
var lid = R();
p.v = lid < 0.22 ? 0 : lid < 0.4 ? 1 : R();
do { p.u = R(); } while (p.v > 0 && p.v < 1 && Math.abs(p.u - 0.5) < 0.07);
c = p.v === 0 ? (R() < 0.6 ? 1 : 0) : (R() < 0.88 ? 3 : 1);
} else if (roll < 0.76) {
k = 5;
var f = R();
if (f < 0.16) {
var a1 = R(), b1 = R();
if (a1 + b1 > 1) { a1 = 1 - a1; b1 = 1 - b1; }
x = -1.4 + 2.8 * a1 + 1.4 * b1; y = 5.4 + 1.6 * b1; c = 4;
} else if (f < 0.27) {
var m = R();
if (m < 0.3) { x = 0; y = 7 + m / 0.3 * 1.3; }
else { var s2 = m < 0.65 ? -1 : 1, w2 = ((m < 0.65 ? m - 0.3 : m - 0.65) / 0.35); x = s2 * 2.3 * w2; y = 8.3 + 1.1 * Math.sin(w2 * 1.4); }
c = R() < 0.7 ? 1 : 0;
} else if (f < 0.5) {
var ra = Math.sqrt(R()), th = R() * 6.2832;
if (R() < 0.5) { x = ra * 4.6 * Math.cos(th); y = 10 + ra * 2.8 * Math.sin(th); }
else { var sd = R() < 0.5 ? -1 : 1; x = sd * 2.3 + ra * 2.4 * Math.cos(th); y = 8.3 + ra * 1.6 * Math.sin(th); }
c = R() < 0.85 ? 1 : 0;
} else if (f < 0.74) {
var sw = R() < 0.5 ? -1 : 1, wi = Math.floor(R() * 3), wu = R();
x = sw * (3.6 + (17 + wi * 2) * wu); y = 8 + wi * 0.6 + wu * (wi * 2.6 - 2.4) + wu * wu * 1.6;
p.thin = 1; c = R() < 0.8 ? 1 : 0;
} else if (f < 0.86) {
var st = Math.floor(R() * 3) - 1;
x = st * 2.2 + g() * 0.18; y = -9.5 + R() * (st === 0 ? 5.5 : 4.2); c = 5;
} else {
var ee = EARS[R() < 0.5 ? 0 : 1], q1 = R(), q2 = R();
if (q1 + q2 > 1) { q1 = 1 - q1; q2 = 1 - q2; }
var cx0 = (ee[0] + ee[2] + ee[4]) / 3, cy0 = (ee[1] + ee[3] + ee[5]) / 3;
var px = ee[0] + (ee[2] - ee[0]) * q1 + (ee[4] - ee[0]) * q2, py = ee[1] + (ee[3] - ee[1]) * q1 + (ee[5] - ee[1]) * q2;
x = cx0 + (px - cx0) * 0.55; y = cy0 + (py - cy0) * 0.55 + 1; c = R() < 0.7 ? 4 : 0;
}
z = surf(x, y) + 0.4;
} else if (roll < 0.94) {
k = 2;
p.a = R() * 6.2832; p.rad = 26 + g() * 1.4; p.h = g() * 0.45; p.w = 0.25 * 26 / p.rad;
var rc = R(); c = rc < 0.4 ? 2 : rc < 0.7 ? 0 : rc < 0.9 ? 5 : 3;
} else {
k = 3;
x = R() * 72 - 36; y = R() * 72 - 36; z = R() * 72 - 36;
p.vx = g() * 0.35; p.vy = -0.3 + g() * 0.3; p.vz = g() * 0.35;
var sc2 = R(); c = sc2 < 0.4 ? 0 : sc2 < 0.7 ? 2 : sc2 < 0.85 ? 3 : 1;
}
var len = Math.sqrt(x * x + y * y + z * z) || 1;
p.k = k; p.x = x; p.y = y; p.z = z; p.c = c;
p.ear = (k === 0 || k === 4 || k === 5) ? earOf(x, y) : 0;
p.dx = x / len * 0.7 + g() * 0.3; p.dy = y / len * 0.7 + g() * 0.3; p.dz = z / len * 0.7 + g() * 0.3;
p.s = p.thin ? 0.4 + R() * 0.25 : R() < 0.04 ? 1.6 + R() * 0.8 : k === 2 ? 0.45 + R() * 0.4 : 0.55 + R() * 0.5;
p.ph = R() * 6.2832;
if (!p.w) { p.w = 0.6 + R() * 1.8; }
P.push(p);
}
return P;
}
function bdDraw(v, t) {
var c = v.c, ctx = v.ctx, i, p, b;
var dpr = Math.min(window.devicePixelRatio || 1, 2);
var W = Math.round((c.clientWidth || c.width) * dpr);
if (W < 8) { return; }
if (c.width !== W) { c.width = W; c.height = W; }
ctx.setTransform(1, 0, 0, 1, 0, 0);
ctx.globalCompositeOperation = 'source-over';
ctx.globalAlpha = 1;
ctx.clearRect(0, 0, W, W);
ctx.save();
if (v.disc) {
ctx.fillStyle = v.disc;
ctx.beginPath(); ctx.arc(W / 2, W / 2, W / 2, 0, 6.2832); ctx.fill();
ctx.beginPath(); ctx.arc(W / 2, W / 2, W / 2 - 0.5, 0, 6.2832); ctx.clip();
}
var k = W / v.span, cx = W / 2, cy = W / 2 + 0.03 * W, cam = 120;
var yaw = 0.35 * Math.sin(t * 0.23), pitch = 0.1 * Math.sin(t * 0.16 + 1), rollA = 0.06 * Math.sin(t * 0.3);
var cyw = Math.cos(yaw), syw = Math.sin(yaw), cpt = Math.cos(pitch), spt = Math.sin(pitch), crl = Math.cos(rollA), srl = Math.sin(rollA);
var bp = (t % 12) / 12, sc = bp < 0.2 ? Math.sin(bp / 0.2 * Math.PI) : 0;
sc = sc * sc * 1.6;
var bl = t % 9, open = bl < 0.6 ? 0.5 + 0.5 * Math.cos(bl / 0.6 * 6.2832) : 1;
var tw1 = t % 7, twR = tw1 < 0.35 ? Math.sin(tw1 / 0.35 * Math.PI) : 0;
var tw2 = (t + 4) % 11, twL = tw2 < 0.35 ? Math.sin(tw2 / 0.35 * Math.PI) : 0;
var cra = Math.cos(1.05), sra = Math.sin(1.05), crz = Math.cos(-0.45), srz = Math.sin(-0.45);
var dot = Math.max(1, W * 0.0028);
var proj = function (x, y, z) {
var xl = x * crl - y * srl, yl = x * srl + y * crl;
var xr = xl * cyw + z * syw, zr = -xl * syw + z * cyw;
var yr = yl * cpt - zr * spt;
zr = yl * spt + zr * cpt;
var f = cam / (cam - zr);
return [cx + xr * f * k, cy + yr * f * k, zr, f];
};
var wrap = function (a) { return ((a + 36) % 72 + 72) % 72 - 36; };
for (b = 0; b < 18; b++) { bk[b].length = 0; }
for (i = 0; i < v.pts.length; i++) {
p = v.pts[i];
var x, y, z;
if (p.k === 2) {
var a = p.a + t * p.w, x0 = p.rad * Math.cos(a), z0 = p.rad * Math.sin(a), y0 = p.h;
var y2 = y0 * cra - z0 * sra;
z = y0 * sra + z0 * cra;
x = x0 * crz - y2 * srz;
y = x0 * srz + y2 * crz + 1;
} else if (p.k === 3) {
x = wrap(p.x + p.vx * t); y = wrap(p.y + p.vy * t); z = wrap(p.z + p.vz * t);
} else if (p.k === 1) {
var sd = p.side, xi = sd * 3.2, xo = sd * 10;
x = xi + (xo - xi) * p.u;
var up = 0.9 - 1.6 * p.u, lo = 1.1 + 2.1 * Math.sin(Math.PI * p.u) - 0.6 * p.u;
y = lo - (1 - p.v) * (lo - up) * open;
z = 4.4 + 0.18 * Math.sin(t * p.w + p.ph);
} else {
x = p.x; y = p.y; z = p.z;
if (p.ear) {
var pv = p.ear * (p.ear > 0 ? twR : twL) * -0.28, bx = p.ear * 9, by = -9;
var ex = x - bx, ey = y - by, cs = Math.cos(pv), sn = Math.sin(pv);
x = bx + ex * cs - ey * sn; y = by + ex * sn + ey * cs;
}
x += 0.2 * Math.sin(t * p.w + p.ph) + p.dx * sc;
y += 0.2 * Math.cos(t * p.w * 0.8 + p.ph * 1.3) + p.dy * sc;
z += p.dz * sc;
}
var q = proj(x, y, z);
var depth = (q[2] + 30) / 60;
var lvl = p.k === 3 ? 0 : depth < 0.33 ? 0 : depth < 0.6 ? 1 : 2;
if (p.k === 0 || p.thin) { lvl = Math.min(lvl, 1); }
var s = p.s * q[3] * dot;
if (Math.sin(t * p.w * 2.3 + p.ph * 5) > 0.985) { lvl = 2; s *= 1.9; }
bk[p.c * 3 + lvl].push(q[0], q[1], s);
}
ctx.globalCompositeOperation = 'lighter';
var cols = COLS[v.mode] || COLS.bd, al = [0.3, 0.58, 0.95], list, h;
for (b = 0; b < 18; b++) {
list = bk[b];
if (!list.length) { continue; }
ctx.fillStyle = cols[(b / 3) | 0];
ctx.globalAlpha = al[b % 3];
for (i = 0; i < list.length; i += 3) {
h = list[i + 2];
ctx.fillRect(list[i] - h / 2, list[i + 1] - h / 2, h, h);
}
}
for (i = -1; i <= 1; i += 2) {
var eg = proj(i * 6.6, 1.4, 4.4), rad = 5 * k;
var gr = ctx.createRadialGradient(eg[0], eg[1], 0, eg[0], eg[1], rad);
gr.addColorStop(0, cols[3]);
gr.addColorStop(1, 'rgba(0,0,0,0)');
ctx.globalAlpha = 0.32 * open;
ctx.fillStyle = gr;
ctx.fillRect(eg[0] - rad, eg[1] - rad, rad * 2, rad * 2);
}
if (v.hud) {
ctx.globalCompositeOperation = 'source-over';
ctx.globalAlpha = 0.3;
ctx.strokeStyle = cols[2];
ctx.lineWidth = dpr;
ctx.beginPath();
for (i = 0; i <= 72; i++) {
var e = proj(22 * Math.cos(i / 72 * 6.2832), 22, 22 * Math.sin(i / 72 * 6.2832));
if (i === 0) { ctx.moveTo(e[0], e[1]); } else { ctx.lineTo(e[0], e[1]); }
}
for (i = 0; i < 8; i++) {
var ta = i / 8 * 6.2832 + t * 0.1;
var u0 = proj(22 * Math.cos(ta), 22, 22 * Math.sin(ta)), u1 = proj(22 * Math.cos(ta), 24.5, 22 * Math.sin(ta));
ctx.moveTo(u0[0], u0[1]); ctx.lineTo(u1[0], u1[1]);
}
ctx.stroke();
}
ctx.restore();
}

  // Keyhole mark: the keyhole (a circle with a flaring slot below) and its orbit; a glint travels the rim
  function keyholeBuild(n, seed) {
    var R = rng(seed), P = [], i, D = 3.2;
    var g = function () { return (R() + R() + R() + R() - 2) * 1.732; };
    var CY = -8, RAD = 10, TOP = 19, NECK = 3.2, BASE = 8, Y0 = 0;
    var EX = 3.54, EY = 1.35, A0 = 1.2094, LA = 55.57, LS = 18.2, LB = 16, LP = 108;
    var halfW = function (y) { return y <= Y0 ? NECK : NECK + (BASE - NECK) * (y - Y0) / (TOP - Y0); };
    var inCircle = function (x, y) { return x * x + (y - CY) * (y - CY) <= RAD * RAD; };
    var inSlot = function (x, y) { return y >= CY && y <= TOP && Math.abs(x) <= halfW(y); };
    var col = function (k, u) {
      if (k === 0) { return u < 0.5 ? 0 : u < 0.8 ? 1 : 2; }
      if (k === 1) { return u < 0.6 ? 0 : 1; }
      if (k === 2) { return u < 0.4 ? 0 : u < 0.7 ? 1 : u < 0.9 ? 2 : 3; }
      if (k === 3) { return u < 0.35 ? 0 : u < 0.6 ? 1 : u < 0.8 ? 5 : u < 0.9 ? 2 : 3; }
      return u < 0.5 ? 1 : u < 0.85 ? 0 : 2;
    };
    for (i = 0; i < n; i++) {
      var roll = R(), k, x = 0, y = 0, z = 0, p = {};
      if (roll < 0.11) {
        k = 0;
        do { x = R() * 22 - 11; y = R() * 38 - 19; } while (!inCircle(x, y) && !inSlot(x, y));
        z = R() < 0.25 ? (R() * 2 - 1) * D : (R() < 0.5 ? -D : D) + g() * 0.25;
      } else if (roll < 0.35) {
        k = 4;
        var L = R() * LP;
        if (L < LA) { var a = A0 - L / RAD; x = RAD * Math.cos(a); y = CY + RAD * Math.sin(a); }
        else if (L < LA + LS) { var u1 = (L - LA) / LS; x = -EX - (BASE - EX) * u1; y = EY + (TOP - EY) * u1; }
        else if (L < LA + LS + LB) { x = -BASE + 2 * BASE * (L - LA - LS) / LB; y = TOP; }
        else { var u2 = (L - LA - LS - LB) / LS; x = BASE - (BASE - EX) * u2; y = TOP - (TOP - EY) * u2; }
        p.L = L;
        x += g() * 0.28; y += g() * 0.28; z = (R() * 2 - 1) * D;
      } else if (roll < 0.39) {
        k = 1;
        var rc = 3.2 * Math.pow(R(), 1.6), th = R() * 6.2832, ph = Math.acos(2 * R() - 1);
        x = rc * Math.sin(ph) * Math.cos(th); y = CY + rc * Math.cos(ph); z = rc * Math.sin(ph) * Math.sin(th);
      } else if (roll < 0.94) {
        k = 2;
        p.a = R() * 6.2832; p.h = g() * 0.45;
        var u3 = R(), cr;
        if (u3 < 0.92) { p.rad = 26 + g() * 0.9; cr = R() < 0.45 ? 0 : R() < 0.75 ? 1 : R() < 0.9 ? 2 : 3; }
        else { p.rad = 13 + 11 * R(); p.h = g() * 1.4; p.dim = 1; cr = R() < 0.5 ? 0 : R() < 0.8 ? 2 : 1; }
        p.w = 0.25 * 26 / p.rad; p.cr = cr;
      } else {
        k = 3;
        x = R() * 72 - 36; y = R() * 72 - 36; z = R() * 72 - 36;
        p.vx = g() * 0.35; p.vy = -0.3 + g() * 0.3; p.vz = g() * 0.35;
      }
      var len = Math.sqrt(x * x + y * y + z * z) || 1;
      p.k = k; p.x = x; p.y = y; p.z = z;
      p.dx = x / len * 0.7 + g() * 0.3; p.dy = y / len * 0.7 + g() * 0.3; p.dz = z / len * 0.7 + g() * 0.3;
      p.c = p.cr !== undefined ? p.cr : col(k, R());
      p.s = R() < 0.04 ? 1.6 + R() * 0.8 : k === 2 ? 0.42 + R() * 0.42 : 0.55 + R() * 0.5;
      p.ph = R() * 6.2832;
      if (!p.w) { p.w = 0.6 + R() * 1.8; }
      P.push(p);
    }
    return P;
  }
  function keyholeDraw(v, t) {
    var c = v.c, ctx = v.ctx, i, p, b;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var W = Math.round((c.clientWidth || c.width) * dpr);
    if (W < 8) { return; }
    if (c.width !== W) { c.width = W; c.height = W; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, W, W);
    ctx.save();
    if (v.disc) {
      ctx.fillStyle = v.disc;
      ctx.beginPath(); ctx.arc(W / 2, W / 2, W / 2, 0, 6.2832); ctx.fill();
      ctx.beginPath(); ctx.arc(W / 2, W / 2, W / 2 - 0.5, 0, 6.2832); ctx.clip();
    }
    var k = W / v.span, cx = W / 2, cy = W / 2, cam = 120;
    var yaw = 0.5 * Math.sin(t * 0.21), pitch = 0.14 * Math.sin(t * 0.16 + 1);
    var cyw = Math.cos(yaw), syw = Math.sin(yaw), cpt = Math.cos(pitch), spt = Math.sin(pitch);
    var bp = (t % 12) / 12, sc = bp < 0.2 ? Math.sin(bp / 0.2 * Math.PI) : 0;
    sc = sc * sc * 3;
    var cra = Math.cos(1.05), sra = Math.sin(1.05), crz = Math.cos(-0.5), srz = Math.sin(-0.5);
    var spin = t * 1.4, csp = Math.cos(spin), ssp = Math.sin(spin);
    var gl = (t * 15) % 108, dot = Math.max(1, W * 0.0028);
    var proj = function (x, y, z) {
      var xr = x * cyw + z * syw, zr = -x * syw + z * cyw;
      var yr = y * cpt - zr * spt;
      zr = y * spt + zr * cpt;
      var f = cam / (cam - zr);
      return [cx + xr * f * k, cy + yr * f * k, zr, f];
    };
    var wrap = function (a) { return ((a + 36) % 72 + 72) % 72 - 36; };
    for (b = 0; b < 18; b++) { bk[b].length = 0; }
    for (i = 0; i < v.pts.length; i++) {
      p = v.pts[i];
      var x, y, z, cc = p.c;
      if (p.k === 2) {
        var a = p.a + t * p.w, x0 = p.rad * Math.cos(a), z0 = p.rad * Math.sin(a), y0 = p.h;
        var y2 = y0 * cra - z0 * sra;
        z = y0 * sra + z0 * cra;
        x = x0 * crz - y2 * srz;
        y = x0 * srz + y2 * crz - 2;
      } else if (p.k === 3) {
        x = wrap(p.x + p.vx * t); y = wrap(p.y + p.vy * t); z = wrap(p.z + p.vz * t);
      } else {
        x = p.x; y = p.y; z = p.z;
        if (p.k === 1) { var xs = x * csp - z * ssp; z = x * ssp + z * csp; x = xs; }
        x += 0.22 * Math.sin(t * p.w + p.ph) + p.dx * sc;
        y += 0.22 * Math.cos(t * p.w * 0.8 + p.ph * 1.3) + p.dy * sc;
        z += p.dz * sc;
      }
      var q = proj(x, y, z);
      var depth = (q[2] + 30) / 60;
      var lvl = p.k === 3 || p.dim ? 0 : depth < 0.33 ? 0 : depth < 0.6 ? 1 : 2;
      if (p.k === 0 || p.k === 4) { lvl = depth < 0.45 ? 0 : depth < 0.8 ? 1 : 2; }
      var s = p.s * q[3] * dot;
      if (p.k === 4) {
        var dL = (p.L - gl) % 108;
        if (dL < 0) { dL += 108; }
        if (dL > 54) { dL = 108 - dL; }
        if (dL < 6.5) { var w = 1 - dL / 6.5; lvl = w > 0.4 ? 2 : 1; cc = 1; s *= 1 + 0.5 * w; }
      }
      if (Math.sin(t * p.w * 2.3 + p.ph * 5) > 0.985) { lvl = 2; s *= 1.9; }
      bk[cc * 3 + lvl].push(q[0], q[1], s);
    }
    ctx.globalCompositeOperation = 'lighter';
    var cols = COLS[v.mode] || COLS.keyhole, al = [0.3, 0.58, 0.95], list, h;
    for (b = 0; b < 18; b++) {
      list = bk[b];
      if (!list.length) { continue; }
      ctx.fillStyle = cols[(b / 3) | 0];
      ctx.globalAlpha = al[b % 3];
      for (i = 0; i < list.length; i += 3) {
        h = list[i + 2];
        ctx.fillRect(list[i] - h / 2, list[i + 1] - h / 2, h, h);
      }
    }
    var core = proj(0, -8, 0), gr = ctx.createRadialGradient(core[0], core[1], 0, core[0], core[1], 7 * k);
    gr.addColorStop(0, cols[4]);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = 0.45;
    ctx.fillStyle = gr;
    ctx.fillRect(core[0] - 7 * k, core[1] - 7 * k, 14 * k, 14 * k);
    if (v.hud) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 0.3;
      ctx.strokeStyle = cols[0];
      ctx.lineWidth = dpr;
      ctx.beginPath();
      for (i = 0; i <= 72; i++) {
        var e = proj(24 * Math.cos(i / 72 * 6.2832), 24, 24 * Math.sin(i / 72 * 6.2832));
        if (i === 0) { ctx.moveTo(e[0], e[1]); } else { ctx.lineTo(e[0], e[1]); }
      }
      for (i = 0; i < 8; i++) {
        var ta = i / 8 * 6.2832 + t * 0.1;
        var u0 = proj(24 * Math.cos(ta), 24, 24 * Math.sin(ta)), u1 = proj(24 * Math.cos(ta), 26.5, 24 * Math.sin(ta));
        ctx.moveTo(u0[0], u0[1]); ctx.lineTo(u1[0], u1[1]);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // Space Folding mark: a sheet of space with one corner folded in (the crease is the fold, the folded corner the
  // core) and its orbit. The fold lifts and settles: the flap turns about the crease, every 16 s.
  function foldingBuild(n, seed) {
    var R = rng(seed), P = [], i, D = 3.2, SQ = Math.SQRT1_2;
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
      if (k === 1) { return u < 0.6 ? 4 : 1; }
      if (k === 2) { return u < 0.38 ? 2 : u < 0.68 ? 0 : u < 0.88 ? 3 : 1; }
      if (k === 3) { return u < 0.35 ? 2 : u < 0.6 ? 5 : u < 0.8 ? 0 : u < 0.9 ? 3 : 1; }
      return u < 0.7 ? 0 : u < 0.82 ? 1 : 5;
    };
    for (i = 0; i < n; i++) {
      var roll = R(), k, x = 0, y = 0, z = 0, p = {}, c;
      if (roll < 0.2) {
        k = 0;
        if (roll < 0.17) {
          do { x = R() * 32 - 16; y = R() * 32 - 16; } while (!inSheet(x, y));
          z = R() < 0.25 ? (R() * 2 - 1) * D : (R() < 0.5 ? -D : D) + g() * 0.25;
          c = col(0, R());
        } else {
          do { x = CX + R() * (S - CX); y = -S + R() * (S + CY); } while (!inFlap(x, y));
          z = D + 0.4 + g() * 0.15; p.flap = 1;
          c = R() < 0.5 ? 0 : R() < 0.6 ? 3 : 1;
        }
      } else if (roll < 0.42) {
        k = 4;
        var L = R() * LP, seg = SEG[SEG.length - 1], u = R();
        for (w = 0; w < SEG.length; w++) { L -= SEG[w][4] * (SEG[w][5] === 1 ? 2.5 : 1); if (L <= 0) { seg = SEG[w]; break; } }
        x = seg[0] + (seg[2] - seg[0]) * u; y = seg[1] + (seg[3] - seg[1]) * u;
        if (seg[5] === 1) { z = D + g() * 0.2; c = R() < 0.7 ? 3 : 4; }
        else if (seg[5] === 2) { z = D + 0.4; p.flap = 1; c = R() < 0.6 ? 3 : 1; }
        else { z = (R() * 2 - 1) * D; c = R() < 0.6 ? 0 : R() < 0.85 ? 1 : 2; }
        x += g() * 0.28; y += g() * 0.28;
      } else if (roll < 0.46) {
        k = 1;
        var rc = 3 * Math.pow(R(), 1.6), th = R() * 6.2832, ph = Math.acos(2 * R() - 1);
        x = CX + rc * Math.sin(ph) * Math.cos(th); y = CY + rc * Math.cos(ph); z = ZC + rc * Math.sin(ph) * Math.sin(th); p.flap = 1;
      } else if (roll < 0.94) {
        k = 2;
        p.a = R() * 6.2832; p.h = g() * 0.45;
        var u3 = R(), cr;
        if (u3 < 0.92) { p.rad = 26 + g() * 0.9; cr = R() < 0.45 ? 0 : R() < 0.75 ? 1 : R() < 0.9 ? 2 : 3; }
        else { p.rad = 13 + 11 * R(); p.h = g() * 1.4; p.dim = 1; cr = R() < 0.5 ? 0 : R() < 0.8 ? 2 : 1; }
        p.w = 0.25 * 26 / p.rad; p.cr = cr;
      } else {
        k = 3;
        x = R() * 72 - 36; y = R() * 72 - 36; z = R() * 72 - 36;
        p.vx = g() * 0.35; p.vy = -0.3 + g() * 0.3; p.vz = g() * 0.35;
      }
      if (p.flap) { p.d = (CR - (x - y)) * SQ; }
      var len = Math.sqrt(x * x + y * y + z * z) || 1;
      p.k = k; p.x = x; p.y = y; p.z = z;
      p.dx = x / len * 0.7 + g() * 0.3; p.dy = y / len * 0.7 + g() * 0.3; p.dz = z / len * 0.7 + g() * 0.3;
      p.c = p.cr !== undefined ? p.cr : c;
      p.s = R() < 0.04 ? 1.6 + R() * 0.8 : k === 2 ? 0.42 + R() * 0.42 : 0.55 + R() * 0.5;
      p.ph = R() * 6.2832;
      if (!p.w) { p.w = 0.6 + R() * 1.8; }
      P.push(p);
    }
    return P;
  }
  function foldingDraw(v, t) {
    var c = v.c, ctx = v.ctx, i, p, b;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var W = Math.round((c.clientWidth || c.width) * dpr);
    if (W < 8) { return; }
    if (c.width !== W) { c.width = W; c.height = W; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, W, W);
    ctx.save();
    if (v.disc) {
      ctx.fillStyle = v.disc;
      ctx.beginPath(); ctx.arc(W / 2, W / 2, W / 2, 0, 6.2832); ctx.fill();
      ctx.beginPath(); ctx.arc(W / 2, W / 2, W / 2 - 0.5, 0, 6.2832); ctx.clip();
    }
    var k = W / v.span, cx = W / 2, cy = W / 2, cam = 120, SQ = Math.SQRT1_2, D = 3.2, CX = 4, CY = -4, ZC = D + 0.6, DA = 12 * SQ;
    var yaw = 0.5 * Math.sin(t * 0.21), pitch = 0.14 * Math.sin(t * 0.16 + 1);
    var cyw = Math.cos(yaw), syw = Math.sin(yaw), cpt = Math.cos(pitch), spt = Math.sin(pitch);
    var bp = (t % 12) / 12, sc = bp < 0.2 ? Math.sin(bp / 0.2 * Math.PI) : 0;
    sc = sc * sc * 3;
    var cra = Math.cos(1.05), sra = Math.sin(1.05), crz = Math.cos(-0.5), srz = Math.sin(-0.5);
    var spin = t * 1.4, csp = Math.cos(spin), ssp = Math.sin(spin);
    var fw = Math.sin(Math.PI * t / 16), th = 0.06 + 0.42 * fw * fw, ct = Math.cos(th), st = Math.sin(th), dot = Math.max(1, W * 0.0028);
    var proj = function (x, y, z) {
      var xr = x * cyw + z * syw, zr = -x * syw + z * cyw;
      var yr = y * cpt - zr * spt;
      zr = y * spt + zr * cpt;
      var f = cam / (cam - zr);
      return [cx + xr * f * k, cy + yr * f * k, zr, f];
    };
    var wrap = function (a) { return ((a + 36) % 72 + 72) % 72 - 36; };
    for (b = 0; b < 18; b++) { bk[b].length = 0; }
    for (i = 0; i < v.pts.length; i++) {
      p = v.pts[i];
      var x, y, z;
      if (p.k === 2) {
        var a = p.a + t * p.w, x0 = p.rad * Math.cos(a), z0 = p.rad * Math.sin(a), y0 = p.h;
        var y2 = y0 * cra - z0 * sra;
        z = y0 * sra + z0 * cra;
        x = x0 * crz - y2 * srz;
        y = x0 * srz + y2 * crz;
      } else if (p.k === 3) {
        x = wrap(p.x + p.vx * t); y = wrap(p.y + p.vy * t); z = wrap(p.z + p.vz * t);
      } else {
        x = p.x; y = p.y; z = p.z;
        if (p.k === 1) { var xs = (x - CX) * csp - (z - ZC) * ssp; z = ZC + (x - CX) * ssp + (z - ZC) * csp; x = CX + xs; }
        x += 0.22 * Math.sin(t * p.w + p.ph) + p.dx * sc;
        y += 0.22 * Math.cos(t * p.w * 0.8 + p.ph * 1.3) + p.dy * sc;
        z += p.dz * sc;
        if (p.flap) { var lift = p.d * (1 - ct); x += lift * SQ; y -= lift * SQ; z = D + p.d * st + (z - D) * ct; }
      }
      var q = proj(x, y, z);
      var depth = (q[2] + 30) / 60;
      var lvl = p.k === 3 || p.dim ? 0 : depth < 0.33 ? 0 : depth < 0.6 ? 1 : 2;
      if (p.k === 0 || p.k === 4) { lvl = depth < 0.45 ? 0 : depth < 0.8 ? 1 : 2; }
      var s = p.s * q[3] * dot;
      if (Math.sin(t * p.w * 2.3 + p.ph * 5) > 0.985) { lvl = 2; s *= 1.9; }
      bk[p.c * 3 + lvl].push(q[0], q[1], s);
    }
    ctx.globalCompositeOperation = 'lighter';
    var cols = COLS[v.mode] || COLS.folding, al = [0.3, 0.58, 0.95], list, h;
    for (b = 0; b < 18; b++) {
      list = bk[b];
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
    ctx.globalAlpha = 0.45;
    ctx.fillStyle = gr;
    ctx.fillRect(core[0] - 7 * k, core[1] - 7 * k, 14 * k, 14 * k);
    if (v.hud) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 0.3;
      ctx.strokeStyle = cols[0];
      ctx.lineWidth = dpr;
      ctx.beginPath();
      for (i = 0; i <= 72; i++) {
        var e = proj(24 * Math.cos(i / 72 * 6.2832), 24, 24 * Math.sin(i / 72 * 6.2832));
        if (i === 0) { ctx.moveTo(e[0], e[1]); } else { ctx.lineTo(e[0], e[1]); }
      }
      for (i = 0; i < 8; i++) {
        var ta = i / 8 * 6.2832 + t * 0.1;
        var u0 = proj(24 * Math.cos(ta), 24, 24 * Math.sin(ta)), u1 = proj(24 * Math.cos(ta), 26.5, 24 * Math.sin(ta));
        ctx.moveTo(u0[0], u0[1]); ctx.lineTo(u1[0], u1[1]);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', start); } else { start(); }
  return { start: start, refresh: start };
})();
