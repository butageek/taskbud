// Generates Taskbud's icons with zero dependencies: a tiny anti-aliased shape
// rasterizer + minimal PNG encoder. Two outputs, one scene:
//   app-icon.png         1024x1024 — the source `tauri icon` derives every
//                        platform size from (src-tauri/icons/); generated, ignored
//   public/app-icon.png   128x128  — the copy the UI loads as /app-icon.png
//                        (sidebar logo, empty list); tracked, so a fresh
//                        checkout has it
// Run: `npm run icon`  (this script, then `tauri icon` for the platform sizes)
//
// The mark: an outliner in two greens on transparency — a deep parent row and
// two lighter children. No tile: the glyph is the brand. The composition is
// the one explored as Rows · duo in logo-mockups/, scaled up for icon sizes.
import { mkdirSync, writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

const SCENE = 1024; // coordinate space the layout below is drawn in
const SS = 4; // supersampling per axis

// ---------------------------------------------------------------- SDF helpers
const sdSegment = (px, py, ax, ay, bx, by, r) => {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
};

// -------------------------------------------------------------------- palette
const PARENT = [6, 122, 83]; // #067a53
const CHILD = [47, 191, 143]; // #2fbf8f

// The mark, in scene space: a parent row and two rows indented under it.
// Each row is [ax, ay, bx, by, radius, color]: a capsule from a to b. The
// mockup footprint was 65% of the canvas; at icon sizes that read too light,
// so the same composition is scaled to ~80% here.
const ROWS = [
  [155.75, 309.5, 868.25, 309.5, 62.5, PARENT], // parent
  [440.75, 529.5, 883.25, 529.5, 47.5, CHILD], // child
  [440.75, 729.5, 660.75, 729.5, 47.5, CHILD], // child, shorter
];

function sample(x, y) {
  // returns [r,g,b,a]; the near capsule owns the pixel, everything else is clear
  let nearest = Infinity;
  let color = null;
  for (const [ax, ay, bx, by, r, c] of ROWS) {
    const d = sdSegment(x, y, ax, ay, bx, by, r);
    if (d < nearest) {
      nearest = d;
      color = c;
    }
  }
  return nearest < 0 ? [color[0], color[1], color[2], 255] : [0, 0, 0, 0];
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
