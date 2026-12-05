// Generates Taskbud's icons with zero dependencies: a tiny anti-aliased shape
// rasterizer + minimal PNG encoder. Two outputs, one scene:
//   app-icon.png         1024x1024 — the source `tauri icon` derives every
//                        platform size from (src-tauri/icons/); generated, ignored
//   public/app-icon.png   128x128  — the copy the UI loads as /app-icon.png
//                        (sidebar logo, empty list); tracked, so a fresh
//                        checkout has it
// Run: `npm run icon`  (this script, then `tauri icon` for the platform sizes)
import { mkdirSync, writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

const SCENE = 1024; // coordinate space the layout below is drawn in
const SS = 4; // supersampling per axis

// ---------------------------------------------------------------- SDF helpers
const sdCircle = (px, py, cx, cy, r) => Math.hypot(px - cx, py - cy) - r;
const sdRoundRect = (px, py, cx, cy, hw, hh, r) => {
  const qx = Math.abs(px - cx) - hw + r;
  const qy = Math.abs(py - cy) - hh + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
};
const sdSegment = (px, py, ax, ay, bx, by, r) => {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
};
const sdPolyline = (px, py, pts, r) => {
  let d = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    d = Math.min(d, sdSegment(px, py, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], r));
  }
  return d;
};

// -------------------------------------------------------------------- palette
const lerp = (a, b, t) => a + (b - a) * t;
const mix = (c1, c2, t) => [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
const EMERALD_TOP = [52, 211, 153]; // emerald-400
const EMERALD_BOTTOM = [5, 150, 105]; // emerald-600
const EMERALD_DEEP = [4, 120, 87]; // emerald-700
const WHITE = [255, 255, 255];

// Tree layout (in scene space): root node with two children, plus a check mark.
const ROOT = [512, 350, 96];
const L = [352, 650, 72];
const R = [672, 650, 72];
const EDGE_W = 46;
const CHECK = [
  [474, 352],
  [503, 382],
  [556, 316],
];

function sample(x, y) {
  // returns [r,g,b,a]
  const bg = sdRoundRect(x, y, 512, 512, 512, 512, 230);
  if (bg > 0) return [0, 0, 0, 0];
  const t = Math.min(1, Math.max(0, (y - 60) / 900));
  let color = mix(EMERALD_TOP, EMERALD_BOTTOM, t);
  // soft highlight top-left
  const hl = sdCircle(x, y, 380, 260, 520);
  if (hl < 0) color = mix(color, WHITE, 0.08 * Math.min(1, -hl / 300));

  const inRoot = sdCircle(x, y, ROOT[0], ROOT[1], ROOT[2]);
  const inL = sdCircle(x, y, L[0], L[1], L[2]);
  const inR = sdCircle(x, y, R[0], R[1], R[2]);
  const inEdge = Math.min(
    sdSegment(x, y, ROOT[0], ROOT[1] + ROOT[2] * 0.6, L[0], L[1] - L[2] * 0.6, EDGE_W / 2),
    sdSegment(x, y, ROOT[0], ROOT[1] + ROOT[2] * 0.6, R[0], R[1] - R[2] * 0.6, EDGE_W / 2),
  );
  const inCheck = sdPolyline(x, y, CHECK, 17);
  if (inRoot < 0 || inL < 0 || inR < 0 || inEdge < 0) color = WHITE;
  if (inRoot < 0 && inCheck < 0) color = EMERALD_DEEP;
  // subtle inner shadow at the bottom of the tile for depth
  const sh = sdRoundRect(x, y, 512, 560, 512, 512, 230);
  if (sh < 0 && sh > -40 && bg < 0) color = mix(color, [0, 0, 0], 0.06 * (1 + sh / 40));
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
      const n = SS * SS;
      const o = y * (size * 4 + 1) + 1 + x * 4;
      const aa = a / n;
      raw[o] = aa ? Math.round(r / a) : 0;
      raw[o + 1] = aa ? Math.round(g / a) : 0;
      raw[o + 2] = aa ? Math.round(b / a) : 0;
      raw[o + 3] = Math.round(aa);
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
