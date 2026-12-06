// Generates Taskbud's icons with zero dependencies: a tiny anti-aliased shape
// rasterizer + minimal PNG encoder. Two outputs, one scene:
//   app-icon.png         1024x1024 — the source `tauri icon` derives every
//                        platform size from (src-tauri/icons/); generated, ignored
//   public/app-icon.png   128x128  — the copy the UI loads as /app-icon.png
//                        (sidebar logo, empty list); tracked, so a fresh
//                        checkout has it
// Run: `npm run icon`  (this script, then `tauri icon` for the platform sizes)
//
// The mark: a task row with two rows nested under it — the outliner.
// Tile: squircle (superellipse), emerald-400 → emerald-700 diagonal gradient,
// soft highlight top-left.
import { mkdirSync, writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

const SCENE = 1024; // coordinate space the layout below is drawn in
const SS = 4; // supersampling per axis

// ---------------------------------------------------------------- SDF helpers
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const sdCircle = (px, py, cx, cy, r) => Math.hypot(px - cx, py - cy) - r;
const sdSegment = (px, py, ax, ay, bx, by, r) => {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
};
// iOS-style squircle: superellipse |x/a|^p + |y/a|^p = 1 (p = 5). The sign is
// exact; the magnitude is only approximately a distance, which is all the
// supersampled edge needs.
const sdSuperellipse = (px, py, cx, cy, a, p = 5) => {
  const nx = Math.abs(px - cx) / a;
  const ny = Math.abs(py - cy) / a;
  return ((nx ** p + ny ** p) ** (1 / p) - 1) * a;
};

// -------------------------------------------------------------------- palette
const lerp = (a, b, t) => a + (b - a) * t;
const mix = (c1, c2, t) => [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
const EMERALD_LIGHT = [52, 211, 153]; // emerald-400
const EMERALD_DEEP = [4, 120, 87]; // emerald-700
const WHITE = [255, 255, 255];

// The mark, in scene space: a row, and two rows indented under it.
// Each row is [ax, ay, bx, by, radius]: a capsule from a to b.
const ROWS = [
  [330, 392, 694, 392, 44], // parent
  [470, 524, 694, 524, 36], // child
  [470, 640, 610, 640, 36], // child, shorter
];
const CENTER = SCENE / 2;

function sample(x, y) {
  // returns [r,g,b,a]
  if (sdSuperellipse(x, y, CENTER, CENTER, 504) > 0) return [0, 0, 0, 0]; // outside the tile
  // diagonal gradient, light at the top-left
  const t = clamp((x - CENTER + (y - CENTER)) / (2 * SCENE) + 0.5, 0, 1);
  let color = mix(EMERALD_LIGHT, EMERALD_DEEP, t);
  // soft highlight top-left
  const highlight = sdCircle(x, y, 380, 230, 540);
  if (highlight < 0) color = mix(color, WHITE, 0.1 * Math.min(1, -highlight / 300));
  let mark = Infinity;
  for (const [ax, ay, bx, by, r] of ROWS) mark = Math.min(mark, sdSegment(x, y, ax, ay, bx, by, r));
  if (mark < 0) color = WHITE;
  return [Math.round(color[0]), Math.round(color[1]), Math.round(color[2]), 255];
}

// ----------------------------------------------------------------- rasterize
function render(size) {
  const k = SCENE / size; // scene units per pixel
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const [pr, pg, pb, pa] = sample((x + (sx + 0.5) / SS) * k, (y + (sy + 0.5) / SS) * k);
          // premultiplied accumulation for correct edge colors
          r += pr * pa;
          g += pg * pa;
          b += pb * pa;
          a += pa;
        }
      }
      const o = y * (size * 4 + 1) + 1 + x * 4;
      const aa = a / (SS * SS * 255);
      raw[o] = aa ? Math.round(r / a) : 0;
      raw[o + 1] = aa ? Math.round(g / a) : 0;
      raw[o + 2] = aa ? Math.round(b / a) : 0;
      raw[o + 3] = Math.round(aa * 255);
    }
  }
  return raw;
}

// ----------------------------------------------------------------- PNG encode
function encodePng(size, raw) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const out = (rel) => new URL(`../${rel}`, import.meta.url);
const source = encodePng(1024, render(1024));
writeFileSync(out("app-icon.png"), source);
console.log(`wrote app-icon.png (${(source.length / 1024).toFixed(1)} KB)`);

// The in-app copy: the same scene rendered at 128px (16 samples per pixel).
const ui = encodePng(128, render(128));
mkdirSync(out("public/"), { recursive: true });
writeFileSync(out("public/app-icon.png"), ui);
console.log(`wrote public/app-icon.png (${ui.length} B)`);
