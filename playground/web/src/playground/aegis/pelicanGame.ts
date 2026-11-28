/**
 * "Pelican Rider": the whole game as one HTML document, run inside a sandboxed iframe the way an
 * Aegis program would be. It nods to the "pelican riding a bicycle" prompt people use to test
 * models. A side-scroller on an endless coast road: jump the obstacles, and the longest ride is
 * kept for as long as the page stays open. English only.
 *
 * Drawn like the LittlePress site: ink on paper, hairlines, and dot-matrix (halftone) shading in a
 * few ink tones. The scene is laid out in fixed units 420 high and scaled to the frame, so it looks
 * the same at any size and pixel density.
 */
export const pelicanGameHtml = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; height: 100%; background: #f7f6f2; overflow: hidden; }
  canvas { display: block; width: 100%; height: 100%; touch-action: manipulation; cursor: pointer; }
</style>
</head>
<body>
<canvas id="game" data-state="ready" aria-label="Pelican Rider: press Space or click to jump"></canvas>
<script>
"use strict";
const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const C = {
  page: "#f7f6f2", paper: "#ffffff", ink: "#1b1a17", soft: "#3d3b36", mid: "#64615a",
  muted: "#8e8b83", faint: "#b6b2aa", rule: "#e8e6e0", ruleSoft: "#f0eee9", tint: "#f2f0eb",
};
const TAU = Math.PI * 2;
const SANS = "Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif";
// The scene in fixed units: 420 high, as wide as the frame allows.
const VH = 420, HORIZON = 222, WALL = 292, CURB = 320, GROUND = 374, LANE = 402;
let W = 0, H = 0, ratio = 1, s = 1, VW = 0;

function resize() {
  ratio = window.devicePixelRatio || 1;
  W = canvas.clientWidth; H = canvas.clientHeight;
  canvas.width = Math.round(W * ratio); canvas.height = Math.round(H * ratio);
  s = H / VH; VW = W / s;
}
window.addEventListener("resize", resize);
resize();

/** A stable pseudo-random number for an integer, so scenery is the same every time it scrolls by. */
function hash(n) {
  let t = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b);
  t ^= t >>> 13; t = Math.imul(t, 0xc2b2ae35); t ^= t >>> 16;
  return (t >>> 0) / 4294967296;
}
const mod = (a, b) => ((a % b) + b) % b;

/** Halftone fills: a tile of dots (or lines) drawn at 8x and scaled down, sharp at any zoom. */
function pattern(cell, draw) {
  const k = 8, c = document.createElement("canvas");
  c.width = c.height = Math.round(cell * k);
  const g = c.getContext("2d");
  g.scale(k, k); draw(g, cell);
  const p = ctx.createPattern(c, "repeat");
  p.setTransform(new DOMMatrix([1 / k, 0, 0, 1 / k, 0, 0]));
  return p;
}
const dotTile = (r, color) => (g, cell) => {
  g.fillStyle = color;
  for (const [x, y] of [[cell / 4, cell / 4], [cell * 3 / 4, cell * 3 / 4]]) { g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); }
};
const HT = {
  light: pattern(2.6, dotTile(0.36, C.mid)),
  mid: pattern(2.2, dotTile(0.55, C.soft)),
  dark: pattern(2, dotTile(0.78, C.ink)),
  hatch: pattern(3, (g, cell) => { g.strokeStyle = C.soft; g.lineWidth = 0.45; g.beginPath(); g.moveTo(0, cell); g.lineTo(cell, 0); g.moveTo(-1, 1); g.lineTo(1, -1); g.moveTo(cell - 1, cell + 1); g.lineTo(cell + 1, cell - 1); g.stroke(); }),
  stipple: pattern(48, (g) => {
    for (let i = 0; i < 140; i++) {
      g.fillStyle = i % 5 ? C.faint : C.muted;
      g.beginPath(); g.arc(hash(i * 3) * 48, hash(i * 3 + 1) * 48, 0.25 + hash(i * 3 + 2) * 0.45, 0, TAU); g.fill();
    }
  }),
};
function shift(p, x, y) { p.setTransform(new DOMMatrix([1 / 8, 0, 0, 1 / 8, x, y || 0])); return p; }

// ---- Game state ----------------------------------------------------------------------------------
const KINDS = [
  { name: "cone", w: 22, h: 34 },
  { name: "crate", w: 42, h: 30 },
  { name: "pothole", w: 46, h: 6 },
  { name: "bollard", w: 14, h: 40 },
  { name: "sandbags", w: 50, h: 28 },
  { name: "barrier", w: 50, h: 36 },
];
const RIDER_X = () => Math.max(130, VW * 0.24);
/** The rider is drawn a little larger than the scenery around it. */
const K = 1.22;
let state = "ready", best = 0, last = 0, isBest = false;
let traveled, speed, jumpY, vy, obstacles, nextGap, particles, crashAt, time = 0, airborne = false;

function reset() {
  traveled = 0; speed = 300; jumpY = 0; vy = 0; obstacles = []; nextGap = 560; particles = []; crashAt = 0; airborne = false;
}
reset();

function jump() {
  if (state === "crashed" && time - crashAt < 0.45) return;
  if (state !== "running") { reset(); state = "running"; canvas.dataset.state = state; return; }
  if (jumpY === 0) { vy = -640; airborne = true; puff(10, 0.6); }
}
// Space or a click. Until the game has been clicked, the page holds the keyboard, so it passes
// Space in as a message (AegisWorkspace.tsx); nothing else is read from it.
window.addEventListener("keydown", (event) => {
  if (event.code === "Space") { event.preventDefault(); jump(); }
});
window.addEventListener("message", (event) => {
  if (event.data === "pelican:jump") jump();
});
canvas.addEventListener("pointerdown", (event) => { event.preventDefault(); jump(); });

const meters = () => Math.floor(traveled / 30);

function puff(count, strength) {
  const x = RIDER_X() - 30 * K;
  for (let i = 0; i < count; i++) {
    particles.push({ kind: "dust", x: x + Math.random() * 60, y: GROUND - Math.random() * 3, vx: -40 - Math.random() * 120 * strength, vy: -20 - Math.random() * 70 * strength, life: 0.5 + Math.random() * 0.5, age: 0, r: 0.6 + Math.random() * 1.1 });
  }
}

function step(dt) {
  speed = Math.min(840, speed + 9 * dt);
  traveled += speed * dt;
  vy += 1750 * dt; jumpY = Math.min(0, jumpY + vy * dt);
  if (jumpY === 0) { if (airborne) { puff(16, 1); airborne = false; } vy = 0; }
  if (jumpY === 0 && Math.random() < dt * 9) particles.push({ kind: "dust", x: RIDER_X() - 34 * K, y: GROUND - 1, vx: -30 - Math.random() * 40, vy: -8 - Math.random() * 16, life: 0.5, age: 0, r: 0.5 + Math.random() * 0.6 });
  nextGap -= speed * dt;
  if (nextGap <= 0) {
    const kind = KINDS[Math.floor(Math.random() * KINDS.length)];
    obstacles.push({ ...kind, x: VW + 40, seed: Math.floor(Math.random() * 1e6) });
    // Far enough apart to land and jump again at the current speed.
    nextGap = speed * (0.8 + Math.random() * 1.1) + kind.w + 90;
  }
  for (const o of obstacles) o.x -= speed * dt;
  obstacles = obstacles.filter((o) => o.x + o.w > -60);
  const x = RIDER_X(), bottom = GROUND + jumpY;
  for (const o of obstacles) {
    if (x + 44 * K > o.x + 4 && x - 42 * K < o.x + o.w - 4 && bottom > GROUND - o.h + 3) {
      state = "crashed"; crashAt = time; canvas.dataset.state = state;
      isBest = meters() > best; best = Math.max(best, meters());
      for (let i = 0; i < 7; i++) particles.push({ kind: "feather", x: x + Math.random() * 30, y: GROUND - 80 - Math.random() * 30, vx: -20 + Math.random() * 60, vy: -60 - Math.random() * 60, life: 2.4, age: 0, r: 4 + Math.random() * 3, spin: Math.random() * TAU });
      puff(22, 1.3);
      break;
    }
  }
}

function stepParticles(dt) {
  const drift = state === "running" ? speed : 0;
  for (const p of particles) {
    p.age += dt;
    p.x += (p.vx - (p.kind === "dust" ? drift * 0.25 : 0)) * dt; p.y += p.vy * dt;
    if (p.kind === "dust") p.vy += 120 * dt; else { p.vy = Math.min(26, p.vy + 90 * dt); p.vx *= 0.98; p.spin += dt * 2; }
  }
  particles = particles.filter((p) => p.age < p.life);
}

// ---- Drawing helpers ---------------------------------------------------------------------------
function dot(x, y, r) { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU); }
function line(points, width, color) {
  ctx.beginPath(); ctx.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
  ctx.lineWidth = width; ctx.strokeStyle = color; ctx.stroke();
}
function shape(build, fill, stroke, width) {
  ctx.beginPath(); build();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.lineWidth = width || 1; ctx.strokeStyle = stroke; ctx.stroke(); }
}

// ---- Far layer: sky, sun, clouds, birds, headlands, lighthouse, sea ------------------------------
function drawSky() {
  ctx.fillStyle = C.page; ctx.fillRect(0, 0, VW, VH);
  // A halftone haze that thickens toward the horizon.
  ctx.beginPath();
  for (let y = HORIZON - 70, row = 0; y < HORIZON - 2; y += 5, row++) {
    const r = 0.2 + ((y - (HORIZON - 70)) / 70) * 0.55;
    for (let x = (row % 2) * 2.5; x < VW; x += 5) dot(x, y, r);
  }
  ctx.fillStyle = "rgba(182,178,170,0.55)"; ctx.fill();

  // The sun in rings of dots, each ring turning slowly.
  const sx = VW * 0.76, sy = 92;
  for (let k = 0; k < 9; k++) {
    const R = k * 5.2, n = Math.max(1, Math.round((TAU * R) / 4.6));
    const r = k < 4 ? 1.35 : 1.35 - (k - 3) * 0.17;
    const turn = time * 0.06 * (k % 2 ? 1 : -1);
    ctx.beginPath();
    for (let i = 0; i < n; i++) dot(sx + Math.cos(turn + (i / n) * TAU) * R, sy + Math.sin(turn + (i / n) * TAU) * R, r);
    ctx.fillStyle = k < 4 ? C.soft : k < 6 ? C.mid : C.muted; ctx.fill();
  }

  // Clouds: clusters of dots on a lattice, flat underneath.
  const clouds = [[0, 96, 1], [330, 74, 0.8], [620, 128, 1.15], [930, 84, 0.9]];
  for (const [base, cy, size] of clouds) {
    const span = VW + 260;
    const cx = mod(base - time * 5 - traveled * 0.015, span) - 130;
    const parts = [[-22, 2, 13], [-6, -6, 17], [14, -1, 14], [30, 4, 9]];
    ctx.beginPath();
    for (let gy = -24; gy <= 10; gy += 3.4) {
      for (let gx = -40; gx <= 44; gx += 3.4) {
        let inside = 0;
        for (const [px, py, pr] of parts) {
          const d = Math.hypot(gx - px * size, gy - py * size) / (pr * size);
          inside = Math.max(inside, 1 - d);
        }
        if (inside > 0 && gy < 8 * size) dot(cx + gx, cy + gy, 0.45 + Math.min(1, inside * 3) * 0.55);
      }
    }
    ctx.fillStyle = C.faint; ctx.fill();
    line([cx - 34 * size, cy + 8 * size, cx + 36 * size, cy + 8 * size], 0.5, C.faint);
  }

  // Gulls.
  for (let i = 0; i < 4; i++) {
    const bx = mod(140 + i * 210 - time * (10 + i * 3) - traveled * 0.03, VW + 120) - 60;
    const by = 78 + hash(i + 7) * 60 + Math.sin(time * 0.7 + i) * 4;
    const flap = Math.sin(time * (5 + i) + i * 2) * 3.2, size = 4 + hash(i) * 2.2;
    ctx.beginPath();
    ctx.moveTo(bx - size * 1.3, by - flap * 0.5); ctx.quadraticCurveTo(bx - size * 0.6, by - size * 0.7 - flap, bx, by);
    ctx.quadraticCurveTo(bx + size * 0.6, by - size * 0.7 - flap, bx + size * 1.3, by - flap * 0.5);
    ctx.lineWidth = 0.9; ctx.strokeStyle = C.soft; ctx.lineCap = "round"; ctx.stroke();
  }
}

function headland(xw) {
  const h = 52 * (Math.sin(xw / 230) + 0.4 * Math.sin(xw / 83 + 1.3) + 0.18 * Math.sin(xw / 31) - 0.25);
  return Math.max(0, h);
}

function drawFar() {
  const off = traveled * 0.06 + time * 1.5, g = 4.2;
  // Headlands drawn in halftone: dots grow toward the waterline, the ridge picked out in a darker row.
  ctx.beginPath();
  const ridge = [];
  for (let x = -mod(off, g); x < VW + g; x += g) {
    const h = headland(x + off);
    if (h < 2) continue;
    const top = HORIZON - h;
    ridge.push(x, top);
    for (let y = HORIZON - 1, row = 0; y > top + 2; y -= g, row++) {
      const depth = Math.min(1, (y - top) / 34);
      const shade = 0.25 + depth * 0.62 + (headland(x + off + 6) > h ? 0.12 : 0);
      dot(x + (row % 2) * g * 0.5, y, 0.3 + shade * 1.05);
    }
  }
  ctx.fillStyle = C.faint; ctx.fill();
  ctx.beginPath();
  for (let i = 0; i < ridge.length; i += 2) dot(ridge[i], ridge[i + 1], 0.85);
  ctx.fillStyle = C.mid; ctx.fill();

  // A lighthouse on some of the headlands, its lamp turning.
  const period = 900;
  for (let k = Math.floor(off / period) - 1; k <= Math.floor((off + VW) / period) + 1; k++) {
    const xw = k * period + 380 + hash(k) * 300;
    const x = xw - off, h = headland(xw);
    if (h < 26 || x < -40 || x > VW + 40) continue;
    const base = HORIZON - h + 4, top = base - 48;
    shape(() => { ctx.moveTo(x - 7, base); ctx.lineTo(x - 4.2, top); ctx.lineTo(x + 4.2, top); ctx.lineTo(x + 7, base); ctx.closePath(); }, C.paper, C.soft, 0.9);
    for (let b = 0; b < 3; b++) {
      const y0 = base - 8 - b * 14, y1 = y0 - 7, t0 = (base - y0) / 48, t1 = (base - y1) / 48;
      shape(() => { ctx.moveTo(x - 7 + 2.8 * t0, y0); ctx.lineTo(x - 7 + 2.8 * t1, y1); ctx.lineTo(x + 7 - 2.8 * t1, y1); ctx.lineTo(x + 7 - 2.8 * t0, y0); ctx.closePath(); }, shift(HT.dark, 0, 0));
    }
    line([x - 6.5, top, x + 6.5, top], 1.2, C.soft);
    shape(() => ctx.rect(x - 3.2, top - 7, 6.4, 7), C.paper, C.soft, 0.8);
    shape(() => { ctx.moveTo(x - 4.2, top - 7); ctx.lineTo(x, top - 12); ctx.lineTo(x + 4.2, top - 7); ctx.closePath(); }, C.soft);
    const beam = Math.sin(time * 1.6);
    ctx.save(); ctx.globalAlpha = 0.5 + 0.5 * Math.abs(beam);
    for (let i = 1; i < 6; i++) { ctx.beginPath(); dot(x + beam * i * 7, top - 3.5 - i * 0.4, 0.9 - i * 0.1); ctx.fillStyle = C.mid; ctx.fill(); }
    ctx.restore();
  }

  // Sailing boats far out.
  for (let i = 0; i < 2; i++) {
    const bx = mod(260 + i * 520 - traveled * 0.09 - time * 3, VW + 200) - 100, by = HORIZON + 7 + i * 6;
    shape(() => { ctx.moveTo(bx - 7, by); ctx.lineTo(bx + 7, by); ctx.lineTo(bx + 5, by + 2.5); ctx.lineTo(bx - 5, by + 2.5); ctx.closePath(); }, C.soft);
    shape(() => { ctx.moveTo(bx, by - 1); ctx.lineTo(bx, by - 17); ctx.lineTo(bx + 8, by - 1); ctx.closePath(); }, C.paper, C.soft, 0.7);
    shape(() => { ctx.moveTo(bx - 1, by - 2); ctx.lineTo(bx - 1, by - 13); ctx.lineTo(bx - 7, by - 2); ctx.closePath(); }, shift(HT.mid, 0, 0));
  }

  // The horizon, and the sea as short runs of dots that move faster as they come nearer.
  line([0, HORIZON, VW, HORIZON], 0.6, C.mid);
  ctx.beginPath();
  for (let row = 0, y = HORIZON + 5; y < WALL - 4; y += 4.5, row++) {
    const near = (y - HORIZON) / (WALL - HORIZON), pace = 0.08 + near * 0.35, step = 3.4 + near * 1.4;
    const o = traveled * pace + time * (4 + near * 6);
    const first = Math.floor(o / step);
    for (let i = first; i * step - o < VW; i++) {
      const run = hash(i * 31 + row * 977);
      if (run < 0.42 - near * 0.12) continue;
      dot(i * step - o, y + Math.sin(time * 1.4 + i * 0.6 + row) * 0.5, 0.35 + near * 0.5);
    }
  }
  ctx.fillStyle = C.faint; ctx.fill();
}

// ---- Middle layer: the promenade with its railing, lamps, trees and benches ---------------------
function drawMid() {
  const off = traveled * 0.5;
  // Pavement.
  ctx.fillStyle = C.tint; ctx.fillRect(0, WALL, VW, CURB - WALL);
  ctx.fillStyle = shift(HT.stipple, -off, 0); ctx.fillRect(0, WALL, VW, CURB - WALL);
  ctx.beginPath();
  for (let x = -mod(off, 46); x < VW; x += 46) { ctx.moveTo(x, WALL + 3); ctx.lineTo(x - 9, CURB); }
  ctx.lineWidth = 0.5; ctx.strokeStyle = C.faint; ctx.stroke();
  // Railing along the sea wall.
  line([0, WALL, VW, WALL], 1.1, C.soft);
  line([0, WALL - 24, VW, WALL - 24], 1, C.mid);
  line([0, WALL - 12, VW, WALL - 12], 0.6, C.muted);
  ctx.beginPath();
  for (let x = -mod(off, 22); x < VW; x += 22) { ctx.moveTo(x, WALL); ctx.lineTo(x, WALL - 24); }
  ctx.lineWidth = 0.9; ctx.strokeStyle = C.mid; ctx.stroke();
  // Things along the promenade, placed by segment so they stay put as they scroll by.
  const seg = 120;
  for (let k = Math.floor(off / seg) - 1; k <= Math.floor((off + VW) / seg) + 1; k++) {
    const r = hash(k * 7 + 3), x = k * seg - off + 30 + hash(k * 7 + 4) * 50;
    const y = WALL + 10;
    if (r < 0.36) lamp(x, y);
    else if (r < 0.68) tree(x, y, k);
    else if (r < 0.82) bench(x, y);
  }
}

function lamp(x, y) {
  shape(() => { ctx.moveTo(x - 3.5, y); ctx.lineTo(x - 1.6, y - 10); ctx.lineTo(x + 1.6, y - 10); ctx.lineTo(x + 3.5, y); ctx.closePath(); }, C.soft);
  line([x, y - 10, x, y - 118], 1.6, C.soft);
  ctx.beginPath(); ctx.moveTo(x, y - 112); ctx.quadraticCurveTo(x, y - 124, x + 12, y - 122); ctx.lineWidth = 1.3; ctx.strokeStyle = C.soft; ctx.stroke();
  shape(() => { ctx.moveTo(x + 7, y - 122); ctx.lineTo(x + 17, y - 122); ctx.lineTo(x + 15, y - 114); ctx.lineTo(x + 9, y - 114); ctx.closePath(); }, C.paper, C.soft, 1);
  shape(() => { ctx.moveTo(x + 6, y - 122); ctx.lineTo(x + 12, y - 127); ctx.lineTo(x + 18, y - 122); ctx.closePath(); }, C.soft);
  ctx.beginPath(); for (let i = 0; i < 8; i++) dot(x + 12 + Math.cos(i / 8 * TAU) * 7, y - 116 + Math.sin(i / 8 * TAU) * 7, 0.45); ctx.fillStyle = C.faint; ctx.fill();
  for (const b of [y - 40, y - 80]) line([x - 2.2, b, x + 2.2, b], 1, C.soft);
}

function tree(x, y, k) {
  const tall = 58 + hash(k * 5) * 24, R = 20 + hash(k * 5 + 1) * 8, cy = y - tall;
  // Planter and trunk.
  shape(() => ctx.rect(x - 9, y - 9, 18, 9), C.paper, C.mid, 0.9);
  ctx.fillStyle = shift(HT.hatch, 0, 0); ctx.fillRect(x - 9, y - 9, 18, 9);
  line([x, y - 9, x, cy + R * 0.4], 2.2, C.soft);
  line([x, cy + R * 0.8, x - 6, cy + R * 0.2], 1, C.soft);
  // The crown in halftone: lit from the upper left, dots heavier toward the lower right.
  ctx.beginPath();
  for (let gy = -R; gy <= R; gy += 3) {
    for (let gx = -R; gx <= R; gx += 3) {
      const ox = gx + (Math.floor(gy / 3) % 2 ? 1.5 : 0);
      const d = Math.hypot(ox, gy * 1.08) / R;
      if (d > 1) continue;
      const lightness = (ox + gy) / (2 * R);
      dot(x + ox, cy + gy, 0.45 + Math.max(0, lightness + 0.3) * 0.9);
    }
  }
  ctx.fillStyle = C.mid; ctx.fill();
}

function bench(x, y) {
  line([x - 18, y - 9, x + 18, y - 9], 1.6, C.soft);
  line([x - 18, y - 14, x + 18, y - 14], 0.9, C.mid);
  line([x - 18, y - 19, x + 18, y - 19], 0.9, C.mid);
  line([x - 14, y, x - 14, y - 19, x + 14, y, x + 14, y - 19], 1.1, C.soft);
  ctx.beginPath(); ctx.moveTo(x - 14, y); ctx.lineTo(x - 14, y - 19); ctx.moveTo(x + 14, y); ctx.lineTo(x + 14, y - 19); ctx.stroke();
}

// ---- Near layer: the road -----------------------------------------------------------------------
function drawRoad() {
  ctx.fillStyle = C.paper; ctx.fillRect(0, CURB, VW, VH - CURB);
  ctx.fillStyle = shift(HT.stipple, -traveled, 0); ctx.fillRect(0, CURB + 6, VW, VH - CURB - 6);
  // Kerb stones.
  ctx.fillStyle = C.ruleSoft; ctx.fillRect(0, CURB, VW, 6);
  ctx.beginPath();
  for (let x = -mod(traveled, 30); x < VW; x += 30) { ctx.moveTo(x, CURB); ctx.lineTo(x, CURB + 6); }
  ctx.lineWidth = 0.7; ctx.strokeStyle = C.muted; ctx.stroke();
  line([0, CURB, VW, CURB], 1.4, C.ink);
  line([0, CURB + 6, VW, CURB + 6], 0.7, C.mid);
  // The kerb's shadow on the road, in halftone.
  ctx.beginPath();
  for (let row = 0; row < 3; row++) for (let x = -mod(traveled, 3) + row * 1.5; x < VW; x += 3) dot(x, CURB + 8.5 + row * 2.4, 0.7 - row * 0.2);
  ctx.fillStyle = C.faint; ctx.fill();
  // Lane markings and a dotted edge line.
  ctx.fillStyle = C.soft;
  for (let x = -mod(traveled, 76); x < VW; x += 76) ctx.fillRect(x, LANE - 1.2, 34, 2.4);
  ctx.beginPath();
  for (let x = -mod(traveled, 5); x < VW; x += 5) dot(x, VH - 6, 0.55);
  ctx.fillStyle = C.mid; ctx.fill();
}

// ---- Obstacles ----------------------------------------------------------------------------------
function drawObstacle(o) {
  const x = o.x, G = GROUND, top = G - o.h;
  // Every obstacle casts a halftone shadow on the road.
  ctx.save(); ctx.globalAlpha = 0.8;
  shape(() => ctx.ellipse(x + o.w / 2 + 4, G + 1.5, o.w / 2 + 4, 2.6, 0, 0, TAU), shift(HT.mid, 0, 0));
  ctx.restore();
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  if (o.name === "cone") {
    const cx = x + o.w / 2;
    shape(() => ctx.rect(x - 3, G - 3, o.w + 6, 3), C.ink);
    const body = () => { ctx.moveTo(x + 2, G - 3); ctx.lineTo(cx - 2.5, top); ctx.lineTo(cx + 2.5, top); ctx.lineTo(x + o.w - 2, G - 3); ctx.closePath(); };
    shape(body, C.paper);
    shape(body, shift(HT.mid, 0, 0));
    ctx.save(); shape(body); ctx.clip();
    ctx.fillStyle = shift(HT.dark, 0, 0); ctx.fillRect(cx + 2, top, o.w, o.h);
    ctx.fillStyle = C.paper; ctx.fillRect(x, top + 9, o.w, 4.5); ctx.fillRect(x, top + 18, o.w, 4.5);
    ctx.restore();
    shape(body, null, C.ink, 1.2);
  } else if (o.name === "crate") {
    // A crate of fish, tails up.
    for (let i = 0; i < 3; i++) {
      const fx = x + 9 + i * 12, tilt = (i - 1) * 0.25;
      ctx.save(); ctx.translate(fx, top + 2); ctx.rotate(tilt - Math.PI / 2 + 0.15);
      shape(() => { ctx.ellipse(0, 0, 10, 3.6, 0, 0, TAU); }, C.paper, C.ink, 0.9);
      shape(() => { ctx.moveTo(9, 0); ctx.lineTo(15, -4); ctx.lineTo(13.5, 0); ctx.lineTo(15, 4); ctx.closePath(); }, C.soft, C.ink, 0.8);
      ctx.save(); shape(() => ctx.ellipse(0, 0, 10, 3.6, 0, 0, TAU)); ctx.clip(); ctx.fillStyle = shift(HT.light, 0, 0); ctx.fillRect(-10, 0, 20, 4); ctx.restore();
      ctx.restore();
    }
    shape(() => ctx.rect(x, top, o.w, o.h), C.paper, C.ink, 1.2);
    ctx.fillStyle = shift(HT.hatch, 0, 0); ctx.fillRect(x + 4, top + 1, o.w - 8, o.h - 2);
    ctx.fillStyle = C.paper;
    for (const sy of [top + 3, top + 13, top + 23]) { ctx.fillRect(x + 1, sy, o.w - 2, 5); line([x, sy, x + o.w, sy], 0.6, C.mid); line([x, sy + 5, x + o.w, sy + 5], 0.6, C.mid); }
    shape(() => { ctx.rect(x, top, 4, o.h); ctx.rect(x + o.w - 4, top, 4, o.h); }, C.soft);
    ctx.fillStyle = C.ink; ctx.font = "600 5.2px " + SANS; ctx.textAlign = "center"; ctx.fillText("FISH", x + o.w / 2, top + 19.6);
  } else if (o.name === "pothole") {
    const cx = x + o.w / 2;
    shape(() => ctx.ellipse(cx, G + 1, o.w / 2, 5, 0, 0, TAU), C.paper, C.ink, 1.1);
    shape(() => ctx.ellipse(cx, G + 1.6, o.w / 2 - 2, 3.9, 0, 0, TAU), shift(HT.dark, 0, 0));
    shape(() => ctx.ellipse(cx + 2, G + 2.4, o.w / 2 - 7, 2.2, 0, 0, TAU), C.soft);
    line([x - 2, G - 2, x - 8, G - 4, x - 12, G - 3], 0.6, C.mid);
    line([x + o.w + 1, G + 2, x + o.w + 8, G + 5], 0.6, C.mid);
    ctx.beginPath(); for (let i = 0; i < 9; i++) dot(x - 6 + hash(o.seed + i) * (o.w + 14), G - 5 + hash(o.seed + i + 40) * 3, 0.5 + hash(i + o.seed) * 0.6); ctx.fillStyle = C.soft; ctx.fill();
    // A warning chevron over the pothole, so it can be seen in time.
    line([cx - 6, top - 6, cx, top - 10, cx + 6, top - 6], 1.1, C.mid);
  } else if (o.name === "bollard") {
    const body = () => { ctx.moveTo(x, G); ctx.lineTo(x, top + 6); ctx.quadraticCurveTo(x, top, x + o.w / 2, top); ctx.quadraticCurveTo(x + o.w, top, x + o.w, top + 6); ctx.lineTo(x + o.w, G); ctx.closePath(); };
    shape(body, C.paper);
    ctx.save(); shape(body); ctx.clip();
    ctx.fillStyle = shift(HT.mid, 0, 0); ctx.fillRect(x + o.w * 0.55, top, o.w, o.h);
    ctx.fillStyle = shift(HT.light, 0, 0); ctx.fillRect(x, top, o.w * 0.55, o.h);
    ctx.fillStyle = C.ink; ctx.fillRect(x, top + 9, o.w, 6);
    ctx.fillStyle = C.paper; ctx.fillRect(x, top + 11, o.w, 2);
    ctx.restore();
    shape(body, null, C.ink, 1.2);
    shape(() => ctx.rect(x - 2, G - 4, o.w + 4, 4), C.soft);
  } else if (o.name === "sandbags") {
    const bag = (bx, by, bw, bh) => {
      const b = () => { ctx.moveTo(bx + 3, by); ctx.quadraticCurveTo(bx + bw / 2, by - 3, bx + bw - 3, by); ctx.quadraticCurveTo(bx + bw + 2, by + bh / 2, bx + bw - 3, by + bh); ctx.quadraticCurveTo(bx + bw / 2, by + bh + 1.5, bx + 3, by + bh); ctx.quadraticCurveTo(bx - 2, by + bh / 2, bx + 3, by); };
      shape(b, C.paper);
      ctx.save(); shape(b); ctx.clip(); ctx.fillStyle = shift(HT.light, 0, 0); ctx.fillRect(bx, by + bh * 0.45, bw, bh); ctx.restore();
      shape(b, null, C.ink, 1.1);
      ctx.setLineDash([1.6, 1.6]); line([bx + 5, by + 2.5, bx + bw - 5, by + 2.5], 0.6, C.mid); ctx.setLineDash([]);
      line([bx + 1, by + 2, bx - 2, by - 1], 0.8, C.ink);
    };
    bag(x, G - 14, o.w / 2, 14); bag(x + o.w / 2, G - 14, o.w / 2, 14); bag(x + o.w / 4, top, o.w / 2, 14);
  } else if (o.name === "barrier") {
    line([x + 5, G, x + 11, top + 10, x + 17, G], 1.4, C.ink);
    line([x + o.w - 17, G, x + o.w - 11, top + 10, x + o.w - 5, G], 1.4, C.ink);
    const board = () => ctx.rect(x, top + 8, o.w, 11);
    shape(board, C.paper);
    ctx.save(); shape(board); ctx.clip();
    ctx.beginPath();
    for (let i = -2; i < 10; i++) { const bx = x + i * 9; ctx.moveTo(bx, top + 19); ctx.lineTo(bx + 11, top + 8); ctx.lineTo(bx + 15.5, top + 8); ctx.lineTo(bx + 4.5, top + 19); ctx.closePath(); }
    ctx.fillStyle = C.ink; ctx.fill(); ctx.restore();
    shape(board, null, C.ink, 1.2);
    line([x + o.w / 2, top + 8, x + o.w / 2, top + 3], 1, C.ink);
    const on = Math.floor(time * 2.5) % 2 === 0;
    shape(() => ctx.arc(x + o.w / 2, top + 1, 3.2, 0, TAU), on ? C.ink : C.paper, C.ink, 1);
    if (on) { ctx.beginPath(); for (let i = 0; i < 10; i++) dot(x + o.w / 2 + Math.cos(i / 10 * TAU) * 6.5, top + 1 + Math.sin(i / 10 * TAU) * 6.5, 0.5); ctx.fillStyle = C.mid; ctx.fill(); }
  }
}

// ---- The pelican on its bicycle -----------------------------------------------------------------
/** Two-bone leg: the knee for a hip and a foot, bent forward. */
function knee(hx, hy, fx, fy, a, b) {
  const dx = fx - hx, dy = fy - hy, d = Math.min(a + b - 0.01, Math.hypot(dx, dy));
  const base = Math.atan2(dy, dx), bend = Math.acos((a * a + d * d - b * b) / (2 * a * d));
  return [hx + Math.cos(base - bend) * a, hy + Math.sin(base - bend) * a];
}

function wheel(cx, cy, turn) {
  shape(() => ctx.arc(cx, cy, 18, 0, TAU), null, C.ink, 3.4);
  shape(() => ctx.arc(cx, cy, 15.4, 0, TAU), null, C.soft, 0.8);
  ctx.beginPath();
  for (let i = 0; i < 16; i++) {
    const a = turn + (i / 16) * TAU, h = turn + ((i % 2 ? 1 : -1) * 0.5) + (i / 16) * TAU;
    ctx.moveTo(cx + Math.cos(h) * 2.2, cy + Math.sin(h) * 2.2); ctx.lineTo(cx + Math.cos(a) * 15.2, cy + Math.sin(a) * 15.2);
  }
  ctx.lineWidth = 0.4; ctx.strokeStyle = C.mid; ctx.stroke();
  shape(() => ctx.arc(cx, cy, 2.6, 0, TAU), C.paper, C.ink, 1);
  shape(() => ctx.arc(cx + Math.cos(turn) * 16.2, cy + Math.sin(turn) * 16.2, 0.9, 0, TAU), C.ink);
}

function drawRider() {
  const crashed = state === "crashed", riding = state === "running";
  const x = RIDER_X(), base = GROUND + jumpY;
  const turn = traveled / 18, crank = traveled / 30;
  const bob = riding && jumpY === 0 ? Math.sin(crank * 2) * 0.7 : 0;
  // Shadow on the road, smaller the higher the jump.
  const lift = Math.min(1, -jumpY / 140);
  ctx.save(); ctx.globalAlpha = 0.9 - lift * 0.5;
  shape(() => ctx.ellipse(x + 4, GROUND + 2, 64 * (1 - lift * 0.4), 3.4 * (1 - lift * 0.3), 0, 0, TAU), shift(HT.mid, 0, 0));
  ctx.restore();

  ctx.save();
  ctx.translate(x, base); ctx.scale(K, K);
  const tilt = crashed ? 0.32 : Math.max(-0.16, Math.min(0.12, vy * 0.00022));
  if (tilt) { ctx.translate(32, -2); ctx.rotate(tilt); ctx.translate(-32, 2); }
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  const R = [-31, -18], F = [33, -18], B = [-2, -17], S = [-10, -47], HT_TOP = [23, -49], HT_LOW = [25, -40];
  const p1 = [B[0] + Math.cos(crank) * 8.5, B[1] + Math.sin(crank) * 8.5];
  const p2 = [B[0] - Math.cos(crank) * 8.5, B[1] - Math.sin(crank) * 8.5];
  const hip = [1, -55 + bob];

  // Far leg and far crank, in a lighter ink behind the frame.
  const k2 = knee(hip[0], hip[1], p2[0], p2[1], 22, 24);
  line([hip[0], hip[1], k2[0], k2[1], p2[0], p2[1]], 2.4, C.faint);
  line([B[0], B[1], p2[0], p2[1]], 1.8, C.faint);

  wheel(R[0], R[1], turn); wheel(F[0], F[1], turn);
  // Mudguards.
  shape(() => ctx.arc(R[0], R[1], 21.5, Math.PI * 1.02, Math.PI * 1.75), null, C.soft, 1.1);
  shape(() => ctx.arc(F[0], F[1], 21.5, Math.PI * 1.2, Math.PI * 1.95), null, C.soft, 1.1);

  // Chain: a dashed loop that runs with the pedals.
  ctx.setLineDash([1.4, 1.1]); ctx.lineDashOffset = -traveled * 0.45;
  line([B[0], B[1] - 7, R[0], R[1] - 3.4], 0.9, C.soft);
  line([B[0], B[1] + 7, R[0], R[1] + 3.4], 0.9, C.soft);
  ctx.setLineDash([]);
  shape(() => ctx.arc(R[0], R[1], 3.6, 0, TAU), null, C.ink, 1);

  // The diamond frame.
  ctx.beginPath();
  ctx.moveTo(R[0], R[1]); ctx.lineTo(B[0], B[1]); ctx.lineTo(S[0], S[1]); ctx.lineTo(R[0], R[1]);
  ctx.moveTo(S[0], S[1]); ctx.lineTo(HT_TOP[0], HT_TOP[1] + 2);
  ctx.moveTo(B[0], B[1]); ctx.lineTo(HT_LOW[0], HT_LOW[1]);
  ctx.lineWidth = 2.6; ctx.strokeStyle = C.ink; ctx.stroke();
  line([HT_TOP[0], HT_TOP[1], HT_LOW[0], HT_LOW[1] + 1], 3.6, C.ink);
  ctx.beginPath(); ctx.moveTo(HT_LOW[0], HT_LOW[1]); ctx.quadraticCurveTo(HT_LOW[0] + 2, -26, F[0], F[1]); ctx.lineWidth = 2.2; ctx.stroke();
  // Seat post and saddle.
  line([S[0], S[1], S[0] - 1.8, S[1] - 5], 2, C.ink);
  shape(() => { ctx.moveTo(-21, -53); ctx.quadraticCurveTo(-14, -56, -3, -53.5); ctx.quadraticCurveTo(-8, -50.5, -14, -51); ctx.quadraticCurveTo(-19, -51, -21, -53); }, C.ink);
  // Basket on the front rack, with a fish for later.
  line([F[0], F[1], 40, -44, 30, -44], 1, C.soft);
  ctx.save(); ctx.translate(37, -52); ctx.rotate(-0.5 + Math.sin(time * 3) * 0.05);
  shape(() => { ctx.ellipse(0, 0, 3, 8, 0, 0, TAU); }, C.paper, C.ink, 0.8);
  shape(() => { ctx.moveTo(0, -7); ctx.lineTo(-3.5, -12); ctx.lineTo(0, -10.5); ctx.lineTo(3.5, -12); ctx.closePath(); }, C.soft, C.ink, 0.7);
  ctx.restore();
  const basket = () => { ctx.moveTo(29, -54); ctx.lineTo(46, -54); ctx.lineTo(44, -44); ctx.lineTo(31, -44); ctx.closePath(); };
  shape(basket, C.paper);
  ctx.save(); shape(basket); ctx.clip();
  ctx.beginPath(); for (let i = 0; i < 8; i++) { ctx.moveTo(26 + i * 3, -56); ctx.lineTo(31 + i * 3, -42); ctx.moveTo(31 + i * 3, -56); ctx.lineTo(26 + i * 3, -42); }
  ctx.lineWidth = 0.45; ctx.strokeStyle = C.mid; ctx.stroke(); ctx.restore();
  shape(basket, null, C.ink, 1);
  // Stem and handlebars.
  line([HT_TOP[0], HT_TOP[1], 22, -56], 2, C.ink);
  ctx.beginPath(); ctx.moveTo(18, -57); ctx.quadraticCurveTo(28, -59, 30, -54); ctx.lineWidth = 2; ctx.strokeStyle = C.ink; ctx.stroke();

  // Chainring with its teeth turning, then the near crank and pedal.
  shape(() => ctx.arc(B[0], B[1], 6.6, 0, TAU), C.paper, C.ink, 1.2);
  ctx.beginPath();
  for (let i = 0; i < 14; i++) { const a = crank + (i / 14) * TAU; dot(B[0] + Math.cos(a) * 7.6, B[1] + Math.sin(a) * 7.6, 0.55); }
  ctx.fillStyle = C.ink; ctx.fill();
  ctx.beginPath();
  for (let i = 0; i < 5; i++) { const a = crank + (i / 5) * TAU; ctx.moveTo(B[0], B[1]); ctx.lineTo(B[0] + Math.cos(a) * 6, B[1] + Math.sin(a) * 6); }
  ctx.lineWidth = 0.7; ctx.strokeStyle = C.soft; ctx.stroke();

  drawPelican(hip, bob, crashed);

  // Near leg: thigh, shin and a webbed foot on the pedal.
  line([B[0], B[1], p1[0], p1[1]], 2.4, C.ink);
  shape(() => ctx.rect(p1[0] - 3.5, p1[1] - 0.9, 7, 1.8), C.ink);
  const k1 = knee(hip[0], hip[1], p1[0], p1[1], 22, 24);
  line([hip[0], hip[1], k1[0], k1[1]], 3.4, C.soft);
  line([k1[0], k1[1], p1[0], p1[1] - 1], 2.1, C.soft);
  shape(() => ctx.arc(k1[0], k1[1], 1.9, 0, TAU), C.soft);
  shape(() => { ctx.moveTo(p1[0] - 2, p1[1] - 1.5); ctx.lineTo(p1[0] + 7, p1[1] - 2.6); ctx.lineTo(p1[0] + 5.5, p1[1] - 0.6); ctx.lineTo(p1[0] + 7.5, p1[1] + 0.2); ctx.lineTo(p1[0] - 1.5, p1[1] + 0.2); ctx.closePath(); }, C.soft);
  ctx.restore();
}

function drawPelican(hip, bob, crashed) {
  const air = jumpY < 0 ? Math.min(1, -jumpY / 60) : 0;
  ctx.save(); ctx.translate(0, bob);
  // Tail.
  shape(() => { ctx.moveTo(-22, -70); ctx.lineTo(-36, -67); ctx.lineTo(-35, -62); ctx.lineTo(-22, -61); ctx.closePath(); }, shift(HT.mid, 0, 0), C.ink, 1);
  // Body, white, with halftone shading along the belly.
  const body = () => ctx.ellipse(-2, -68, 25, 14.5, -0.16, 0, TAU);
  shape(body, C.paper);
  ctx.save(); shape(body); ctx.clip();
  ctx.fillStyle = shift(HT.light, 0, 0); ctx.beginPath(); ctx.ellipse(0, -55, 30, 9, -0.16, 0, TAU); ctx.fill();
  ctx.restore();
  shape(body, null, C.ink, 1.3);

  // The wing: dark primaries, then grey secondaries, then scalloped coverts. It lifts in a jump
  // and beats a little with the pedals.
  const beat = state === "running" ? Math.sin(time * 9) * 0.04 : Math.sin(time * 2) * 0.02;
  const lift = crashed ? -0.9 + Math.sin(time * 14) * 0.25 : -air * (0.75 + Math.sin(time * 18) * 0.2);
  ctx.save(); ctx.translate(10, -76); ctx.rotate(beat + lift);
  for (let i = 4; i >= 0; i--) {
    const spread = air * i * 4 + (crashed ? i * 5 : 0);
    ctx.save(); ctx.translate(-26, 4 + i * 0.6); ctx.rotate(0.12 + i * 0.07 + spread * 0.02);
    shape(() => ctx.ellipse(-12 - i * 0.6, 0, 15 + i * 0.4, 2.5, 0, 0, TAU), C.ink);
    ctx.restore();
  }
  shape(() => { ctx.moveTo(-4, 4); ctx.bezierCurveTo(-16, 13, -32, 13, -42, 7); ctx.lineTo(-30, 2); ctx.closePath(); }, C.paper);
  shape(() => { ctx.moveTo(-4, 4); ctx.bezierCurveTo(-16, 13, -32, 13, -42, 7); ctx.lineTo(-30, 2); ctx.closePath(); }, shift(HT.mid, 0, 0), C.ink, 0.9);
  const coverts = () => { ctx.moveTo(2, 0); ctx.bezierCurveTo(-8, -7, -28, -6, -38, 3); ctx.bezierCurveTo(-28, 9, -12, 11, 0, 6); ctx.closePath(); };
  shape(coverts, C.tint, C.ink, 1);
  ctx.beginPath();
  for (let i = 0; i < 6; i++) { ctx.moveTo(-6 - i * 5, 5); ctx.arc(-8.5 - i * 5, 5, 2.5, 0, Math.PI); }
  for (let i = 0; i < 4; i++) { ctx.moveTo(-10 - i * 5.5, 0.5); ctx.arc(-12.5 - i * 5.5, 0.5, 2.5, 0, Math.PI); }
  ctx.lineWidth = 0.5; ctx.strokeStyle = C.muted; ctx.stroke();
  ctx.restore();

  // Neck and head, nodding with the pedals.
  const nod = state === "running" ? Math.sin(time * 9) * 0.6 : 0;
  ctx.translate(0, nod);
  const neck = () => { ctx.moveTo(4, -75); ctx.bezierCurveTo(0, -86, 9, -92, 7, -103); ctx.lineTo(19, -102); ctx.bezierCurveTo(22, -92, 13, -86, 18, -73); ctx.closePath(); };
  shape(neck, C.paper, C.ink, 1.2);
  ctx.save(); shape(neck); ctx.clip(); ctx.fillStyle = shift(HT.light, 0, 0); ctx.fillRect(4, -96, 5, 22); ctx.restore();
  shape(() => ctx.ellipse(13.5, -104, 9.5, 7.6, -0.1, 0, TAU), C.paper, C.ink, 1.2);
  // Crest: a loose tuft at the back of the head.
  ctx.beginPath();
  ctx.moveTo(8, -109); ctx.quadraticCurveTo(3, -113, -1, -111);
  ctx.moveTo(10, -110.5); ctx.quadraticCurveTo(6, -116, 1, -115.5);
  ctx.moveTo(12.5, -111); ctx.quadraticCurveTo(10, -117, 6, -118);
  ctx.lineWidth = 0.9; ctx.strokeStyle = C.soft; ctx.stroke();
  // Pouch under the bill, shaded, swinging a little.
  const sway = Math.sin(time * 3.2) * 1.2 + (crashed ? 3 : 0);
  const pouch = () => { ctx.moveTo(19, -101); ctx.bezierCurveTo(24, -86 + sway, 44, -84 + sway, 57, -96); ctx.bezierCurveTo(45, -98, 32, -100, 19, -101); ctx.closePath(); };
  shape(pouch, C.paper);
  ctx.save(); shape(pouch); ctx.clip(); ctx.fillStyle = shift(HT.mid, 0, 0); ctx.fillRect(18, -95 + sway * 0.5, 40, 14); ctx.fillStyle = shift(HT.light, 0, 0); ctx.fillRect(18, -100, 40, 6); ctx.restore();
  shape(pouch, null, C.ink, 1.1);
  // Upper bill with its ridge and hooked tip.
  shape(() => { ctx.moveTo(19, -108); ctx.bezierCurveTo(32, -106, 48, -102, 59, -99); ctx.quadraticCurveTo(63, -98, 61, -94.5); ctx.lineTo(58.5, -96.2); ctx.bezierCurveTo(46, -98.4, 32, -100.6, 19, -101.5); ctx.closePath(); }, C.tint, C.ink, 1.1);
  ctx.beginPath(); ctx.moveTo(22, -105.4); ctx.bezierCurveTo(34, -103.4, 47, -100.6, 57.5, -98); ctx.lineWidth = 0.5; ctx.strokeStyle = C.mid; ctx.stroke();
  // Eye: a pale ring and a dark pupil; it blinks now and then, and squeezes shut in a crash.
  const blink = crashed || (time % 4.2) < 0.12;
  shape(() => ctx.ellipse(16.5, -105, 3.2, 2.8, 0, 0, TAU), C.tint, C.mid, 0.5);
  if (blink) line([14, -105, 19, -105], 1, C.ink);
  else { shape(() => ctx.arc(16.8, -105, 1.4, 0, TAU), C.ink); shape(() => ctx.arc(17.3, -105.5, 0.45, 0, TAU), C.paper); }
  ctx.restore();
}

function drawParticles() {
  for (const p of particles) {
    const fade = 1 - p.age / p.life;
    ctx.save(); ctx.globalAlpha = fade;
    if (p.kind === "dust") { ctx.beginPath(); dot(p.x, p.y, p.r); ctx.fillStyle = C.mid; ctx.fill(); }
    else {
      ctx.translate(p.x, p.y); ctx.rotate(Math.sin(p.spin) * 0.8);
      shape(() => ctx.ellipse(0, 0, p.r, p.r * 0.32, 0, 0, TAU), C.paper, C.ink, 0.7);
      line([-p.r, 0, p.r * 1.2, 0], 0.5, C.mid);
    }
    ctx.restore();
  }
}

// ---- Interface: score and paper cards, in screen pixels ------------------------------------------
function font(size, weight) { ctx.font = (weight || 400) + " " + size + "px " + SANS; }
function label(text, x, y, align, color) {
  font(10, 600); ctx.fillStyle = color || C.muted; ctx.textAlign = align;
  if ("letterSpacing" in ctx) ctx.letterSpacing = "1.2px";
  ctx.fillText(text.toUpperCase(), x, y);
  if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
}
function wrap(text, x, y, width, lineHeight) {
  const words = text.split(" "); let lineText = "";
  for (const word of words) {
    const test = lineText ? lineText + " " + word : word;
    if (ctx.measureText(test).width > width && lineText) { ctx.fillText(lineText, x, y); lineText = word; y += lineHeight; }
    else lineText = test;
  }
  ctx.fillText(lineText, x, y);
  return y;
}

function drawHud() {
  const pad = Math.max(16, W * 0.025);
  label("Distance", pad, pad + 8, "left");
  font(24, 600); ctx.fillStyle = C.ink; ctx.textAlign = "left"; ctx.fillText(meters() + " m", pad, pad + 34);
  label("Best", W - pad, pad + 8, "right");
  font(24, 600); ctx.fillStyle = C.ink; ctx.textAlign = "right"; ctx.fillText(best + " m", W - pad, pad + 34);
  // Speed, as a row of dots that fill in.
  const filled = Math.round(((speed - 300) / 540) * 12), mx = W / 2 - 44;
  label("Speed", W / 2, pad + 8, "center");
  ctx.beginPath(); for (let i = 0; i < 12; i++) if (i <= filled) dot(mx + i * 8, pad + 26, 2.4); ctx.fillStyle = C.ink; ctx.fill();
  ctx.beginPath(); for (let i = 0; i < 12; i++) if (i > filled) dot(mx + i * 8, pad + 26, 2.4); ctx.fillStyle = C.rule; ctx.fill();
}

function card(width, height) {
  const x = Math.round((W - width) / 2), y = Math.round(Math.max(H * 0.12 + 12, H * 0.34 - height / 2));
  ctx.save();
  ctx.shadowColor = "rgba(60,50,30,0.16)"; ctx.shadowBlur = 48; ctx.shadowOffsetY = 18;
  ctx.fillStyle = C.paper; ctx.fillRect(x, y, width, height);
  ctx.restore();
  ctx.strokeStyle = "rgba(60,50,30,0.09)"; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, width - 1, height - 1);
  // Crop marks at the corners, as on a proof.
  ctx.beginPath();
  for (const [cx, cy, dx, dy] of [[x, y, -1, -1], [x + width, y, 1, -1], [x, y + height, -1, 1], [x + width, y + height, 1, 1]]) {
    ctx.moveTo(cx + dx * 6, cy + 0.5 * dy); ctx.lineTo(cx + dx * 18, cy + 0.5 * dy);
    ctx.moveTo(cx + 0.5 * dx, cy + dy * 6); ctx.lineTo(cx + 0.5 * dx, cy + dy * 18);
  }
  ctx.lineWidth = 1; ctx.strokeStyle = C.mid; ctx.stroke();
  return { x, y };
}

function key(text, x, y) {
  font(12, 600);
  const w = Math.max(24, ctx.measureText(text).width + 16);
  ctx.fillStyle = C.tint; ctx.strokeStyle = C.faint; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.roundRect(x + 0.5, y - 15.5, w, 23, 5); ctx.fill(); ctx.stroke();
  line([x + 4, y + 7, x + w - 3, y + 7], 1, C.faint);
  ctx.fillStyle = C.ink; ctx.textAlign = "center"; ctx.fillText(text, x + w / 2 + 0.5, y);
  return x + w;
}

function hints(x, y, after) {
  const at = key("Space", x, y) + 10;
  font(13, 400); ctx.fillStyle = C.mid; ctx.textAlign = "left"; ctx.fillText(after, at, y);
}

function drawCard() {
  const width = Math.min(400, W - 48);
  const pad = 28;
  if (state === "ready") {
    const { x, y } = card(width, 184);
    font(28, 650); ctx.fillStyle = C.ink; ctx.textAlign = "left";
    if ("letterSpacing" in ctx) ctx.letterSpacing = "-0.4px";
    ctx.fillText("Pelican Rider", x + pad, y + 48);
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
    font(14, 400); ctx.fillStyle = C.mid;
    const end = wrap("Ride the coast road and jump whatever is on it. The road gets faster the longer you ride.", x + pad, y + 76, width - pad * 2, 21);
    line([x + pad, end + 20.5, x + width - pad, end + 20.5], 1, C.rule);
    hints(x + pad, end + 52, "or click to start");
  } else if (state === "crashed") {
    const { x, y } = card(width, 178);
    label(isBest ? "New best ride" : "Crashed", x + pad, y + 36, "left", C.mid);
    font(54, 650); ctx.fillStyle = C.ink; ctx.textAlign = "left";
    if ("letterSpacing" in ctx) ctx.letterSpacing = "-1.5px";
    const value = String(meters());
    ctx.fillText(value, x + pad - 2, y + 90);
    const w = ctx.measureText(value).width;
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
    font(20, 500); ctx.fillStyle = C.mid; ctx.fillText("m", x + pad + w + 4, y + 90);
    label("Best", x + width - pad, y + 36, "right");
    font(18, 600); ctx.fillStyle = C.ink; ctx.textAlign = "right"; ctx.fillText(best + " m", x + width - pad, y + 60);
    line([x + pad, y + 112.5, x + width - pad, y + 112.5], 1, C.rule);
    hints(x + pad, y + 146, "or click to ride again");
  }
}

// ---- Loop -----------------------------------------------------------------------------------------
function frame(now) {
  // The frame can get its size after this script first measured it (an iframe laid out late),
  // and a missed resize event would leave the scene scaled to nothing. Re-measure when it changed.
  if (canvas.clientWidth !== W || canvas.clientHeight !== H || (window.devicePixelRatio || 1) !== ratio) resize();
  const dt = Math.min(0.05, (now - (last || now)) / 1000);
  last = now; time += dt;
  if (state === "running") step(dt);
  stepParticles(dt);
  ctx.setTransform(ratio * s, 0, 0, ratio * s, 0, 0);
  drawSky(); drawFar(); drawMid(); drawRoad();
  const behind = obstacles.filter((o) => o.name === "pothole");
  behind.forEach(drawObstacle);
  drawRider();
  obstacles.filter((o) => o.name !== "pothole").forEach(drawObstacle);
  drawParticles();
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  drawHud();
  drawCard();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
</script>
</body>
</html>`;
