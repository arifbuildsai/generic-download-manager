/* GitHub social preview banner (1280x640) — icon + wordmark, no dependencies. */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { renderIcon } = require("./make-icon.js");

const W = 1280, H = 640;
const px = Buffer.alloc(W * H * 4);

const set = (x, y, r, g, b, a) => {
  if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
  const i = (y * W + x) * 4;
  const ia = 1 - a;
  px[i] = r * a + px[i] * ia;
  px[i + 1] = g * a + px[i + 1] * ia;
  px[i + 2] = b * a + px[i + 2] * ia;
  px[i + 3] = Math.round(255 * (a + px[i + 3] / 255 * ia));
};

// background: vertical gradient #10182b -> #1d3358
for (let y = 0; y < H; y++) {
  const t = y / H;
  const r = Math.round((0x10 + (0x1d - 0x10) * t));
  const g = Math.round((0x18 + (0x33 - 0x18) * t));
  const b = Math.round((0x2b + (0x58 - 0x2b) * t));
  for (let x = 0; x < W; x++) set(x, y, r, g, b, 1);
}

// faint oversized download-arrow watermark on the right
const arrow = [
  [0.86, 0.10], [0.94, 0.10], [0.94, 0.55], [1.06, 0.55],
  [0.90, 0.82], [0.74, 0.55], [0.86, 0.55],
];
for (let y = 0; y < H; y++) {
  for (let x = 900; x < W; x++) {
    // map region into the polygon's normalized space
    const nx = x / W, ny = y / H;
    let inside = false;
    let best = Infinity;
    for (let i = 0, j = arrow.length - 1; i < arrow.length; j = i++) {
      const [xi, yi] = arrow[i];
      const [xj, yj] = arrow[j];
      const dx = x - xi * W, dy = y - yi * H;
      const ex = xj * W - xi * W, ey = yj * H - yi * H;
      const t = Math.max(0, Math.min(1, (dx * ex + dy * ey) / (ex * ex + ey * ey)));
      best = Math.min(best, Math.hypot(dx - t * ex, dy - t * ey));
      if (yi > ny !== yj > ny && nx < ((xj - xi) * (ny - yi)) / (yj - yi) + xi) inside = !inside;
    }
    const d = inside ? -best : best;
    set(x, y, 255, 255, 255, Math.max(0, Math.min(1, 0.5 - d)) * 0.07);
  }
}

// app icon, rendered natively at 300px and blitted centered-left
const ICON = 300;
const iconPng = renderIcon(ICON);
const iconRaw = decodePng(iconPng); // {w,h,data}
const ix0 = 110, iy0 = (H - ICON) / 2;
for (let y = 0; y < ICON; y++) {
  for (let x = 0; x < ICON; x++) {
    const i = (y * ICON + x) * 4;
    const a = iconRaw.data[i + 3] / 255;
    set(ix0 + x, iy0 + y, iconRaw.data[i], iconRaw.data[i + 1], iconRaw.data[i + 2], a);
  }
}

/* --- text: tiny 5x7 bitmap font, scaled up --- */
const FONT = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01111", "10000", "10000", "10111", "10001", "10001", "01111"],
  I: ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "11001", "10101", "10011", "10011", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  "-": ["00000", "00000", "00000", "01110", "00000", "00000", "00000"],
  ".": ["00000", "00000", "00000", "00000", "00000", "00000", "00100"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

function drawText(str, x0, y0, scale, color, alpha) {
  let cx = x0;
  for (const ch of str.toUpperCase()) {
    const glyph = FONT[ch];
    if (!glyph) { cx += 6 * scale; continue; }
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy][gx] !== "1") continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            set(cx + gx * scale + sx, y0 + gy * scale + sy, color[0], color[1], color[2], alpha);
          }
        }
      }
    }
    cx += 6 * scale;
  }
  return cx;
}

const white = [255, 255, 255];
const accent = [0x4c, 0x8d, 0xff];
drawText("GENERIC DOWNLOAD", 470, 220, 7, white, 1);
drawText("MANAGER", 470, 220 + 7 * 7 + 10, 7, white, 1);
drawText("SEGMENTED - RESUMABLE - FAST", 470, 448, 3, accent, 0.95);
drawText("WINDOWS . MACOS . LINUX", 470, 500, 3, white, 0.45);
/* --- PNG encode --- */
const raw = Buffer.alloc(H * (W * 4 + 1));
for (let y = 0; y < H; y++) {
  raw[y * (W * 4 + 1)] = 0;
  px.copy(raw, y * (W * 4 + 1) + 1, y * W * 4, (y + 1) * W * 4);
}
const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8;
ihdr[9] = 6;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

/** decode our own simple RGBA PNG output (we know its exact layout) */
function decodePng(buf) {
  // find IDAT chunks and inflate; we only ever produce filter-0 RGBA
  let pos = 8;
  const idat = [];
  let w = 0, h = 0;
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString("ascii");
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); }
    if (type === "IDAT") idat.push(data);
    pos += 12 + len;
  }
  const rawd = zlib.inflateSync(Buffer.concat(idat));
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const inRow = y * (w * 4 + 1) + 1; // skip filter byte
    rawd.copy(data, y * w * 4, inRow, inRow + w * 4);
  }
  return { w, h, data };
}

const out = path.join(__dirname, "..", "build", "social-preview.png");
fs.writeFileSync(out, png);
console.log("wrote build/social-preview.png", png.length, "bytes");
