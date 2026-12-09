// Generates Taskbud's icons with zero dependencies: a tiny anti-aliased shape
// rasterizer + minimal PNG and ICO encoders. Four outputs, one scene:
//   app-icon.png         1024x1024 — the generated source; ignored
//   public/app-icon.png   128x128  — the copy the UI loads as /app-icon.png
//                        (sidebar logo, empty list); tracked, so a fresh
//                        checkout has it
//   icons/icon.ico                 — the .ico in the exe's resources (the
//                        shortcut, taskbar and Explorer icon; see
//                        scripts/winres.mjs); tracked
//   icons/tray.png       32x32     — the system tray's icon; tracked
// Run: `npm run icon`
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
const kb = (buffer) => `${(buffer.length / 1024).toFixed(1)} KB`;

// ----------------------------------------------------------------- ICO encode
// The sizes Windows asks an icon for, at the DPI settings it offers; the
// same set `mygo build` embeds for its apps.
export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

// A .ico of PNG payloads (Windows Vista and later): a directory with one
// entry per image, then the images themselves. A 256-pixel dimension is
// written as 0.
export function encodeIco(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(pngs.length, 4);
  const entries = Buffer.alloc(16 * pngs.length);
  let offset = header.length + entries.length;
  pngs.forEach(([size, png], i) => {
    const e = i * 16;
    const dim = size >= 256 ? 0 : size;
    entries[e] = dim;
    entries[e + 1] = dim;
    entries.writeUInt16LE(1, e + 4); // color planes
    entries.writeUInt16LE(32, e + 6); // bits per pixel
    entries.writeUInt32LE(png.length, e + 8);
    entries.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([header, entries, ...pngs.map(([, png]) => png)]);
}

// -------------------------------------------------------------------- write
const source = encodePng(1024, render(1024));
writeFileSync(out("app-icon.png"), source);
console.log(`wrote app-icon.png (${kb(source)})`);

// The in-app copy: the same scene rendered at 128px (16 samples per pixel).
const ui = encodePng(128, render(128));
mkdirSync(out("public/"), { recursive: true });
writeFileSync(out("public/app-icon.png"), ui);
console.log(`wrote public/app-icon.png (${ui.length} B)`);

// The exe's icon, each size rendered from the scene rather than scaled down
// from the 1024 source, and the tray's 32px image (the same render).
mkdirSync(out("icons/"), { recursive: true });
const images = new Map(ICO_SIZES.map((size) => [size, encodePng(size, render(size))]));
writeFileSync(out("icons/icon.ico"), encodeIco([...images]));
console.log(`wrote icons/icon.ico (${kb(encodeIco([...images]))}, ${ICO_SIZES.join("/")}px)`);
writeFileSync(out("icons/tray.png"), images.get(32));
console.log(`wrote icons/tray.png (${images.get(32).length} B)`);
