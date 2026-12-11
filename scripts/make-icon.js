/* Generates the GDM icon at every size we need — no dependencies.
 *   build/icon.png (1024)          electron-builder (exe/dmg/AppImage embed)
 *   extension/icons/icon*.png      browser extension toolbar/store icons
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const mix = (a, b, t) => a + (b - a) * t;

// signed distance helpers, in normalized [0..1] units
const roundedRect = (x, y, x0, y0, x1, y1, r) => {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const hx = (x1 - x0) / 2 - r, hy = (y1 - y0) / 2 - r;
  const dx = Math.max(Math.abs(x - cx) - hx, 0);
  const dy = Math.max(Math.abs(y - cy) - hy, 0);
  return Math.hypot(dx, dy) - r;
};
const distSeg = (px_, py_, ax, ay, bx, by) => {
  const vx = bx - ax, vy = by - ay;
  const wx = px_ - ax, wy = py_ - ay;
  const t = clamp((wx * vx + wy * vy) / (vx * vx + vy * vy), 0, 1);
  return Math.hypot(px_ - (ax + t * vx), py_ - (ay + t * vy));
};
/** signed distance to a polygon (negative inside) */
const poly = (x, y, pts) => {
  let inside = false;
  let best = Infinity;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    best = Math.min(best, distSeg(x, y, xi, yi, xj, yj));
  }
  return inside ? -best : best;
};

const bgTop = [0.086, 0.137, 0.247];   // #16233f
const bgBot = [0.141, 0.251, 0.478];   // #24407a
const white = [1, 1, 1];
const segs = [
  [0.298, 0.553, 1.0],   // #4c8dff
  [0.137, 0.776, 0.627], // #23c6a0
  [1.0, 0.690, 0.125],   // #ffb020
];

/** Render the icon at size S and return PNG bytes. */
function renderIcon(S) {
  const SS = S >= 64 ? 3 : 6; // supersampling: stronger for tiny sizes
  const W = S * SS;
  const px = new Float64Array(W * W * 4); // premultiplied rgba 0..1

  const blend = (x, y, r, g, b, a) => {
    if (a <= 0 || x < 0 || y < 0 || x >= W || y >= W) return;
    const i = (y * W + x) * 4;
    const ia = 1 - a;
    px[i] = r * a + px[i] * ia;
    px[i + 1] = g * a + px[i + 1] * ia;
    px[i + 2] = b * a + px[i + 2] * ia;
    px[i + 3] = a + px[i + 3] * ia;
  };

  const arrowPoly = [
    [0.452, 0.14], [0.548, 0.14], [0.548, 0.40], [0.685, 0.40],
    [0.5, 0.66], [0.315, 0.40], [0.452, 0.40],
  ];

  for (let y = 0; y < W; y++) {
    const ny = y / W;
    for (let x = 0; x < W; x++) {
      const nx = x / W;

      // background: rounded square with a soft vertical gradient
      const d = roundedRect(nx, ny, 0.045, 0.045, 0.955, 0.955, 0.2);
      const aa = clamp(0.5 - d * W * 0.5);
      if (aa > 0) {
        const t = clamp((ny - 0.05) / 0.9);
        blend(x, y, mix(bgTop[0], bgBot[0], t), mix(bgTop[1], bgBot[1], t), mix(bgTop[2], bgBot[2], t), aa);
      }

      // inner highlight ring
      const ring = Math.abs(roundedRect(nx, ny, 0.075, 0.075, 0.925, 0.925, 0.175)) - 0.006;
      blend(x, y, 1, 1, 1, clamp(0.5 - ring * W * 0.5) * 0.14);

      // download arrow: shaft + head as one polygon
      const arrow = poly(nx, ny, arrowPoly);
      const arrowA = clamp(0.5 - arrow * W * 0.5);
      if (arrowA > 0) blend(x, y, white[0], white[1], white[2], arrowA);

      // segmented progress bars
      const by0 = 0.74, by1 = 0.812;
      for (let i = 0; i < 3; i++) {
        const x0 = 0.17 + i * 0.23, x1 = x0 + 0.2;
        const rr = roundedRect(nx, ny, x0, by0, x1, by1, 0.028);
        const ba = clamp(0.5 - rr * W * 0.5);
        if (ba > 0) blend(x, y, segs[i][0], segs[i][1], segs[i][2], ba);
      }
    }
  }

  // downsample (box filter) and un-premultiply
  const out = Buffer.alloc(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const i = ((y * SS + sy) * W + (x * SS + sx)) * 4;
          r += px[i]; g += px[i + 1]; b += px[i + 2]; a += px[i + 3];
        }
      }
      const n = SS * SS;
      const o = (y * S + x) * 4;
      const alpha = a / n;
      out[o] = Math.round(alpha > 0 ? (r / n / alpha) * 255 : 0);
      out[o + 1] = Math.round(alpha > 0 ? (g / n / alpha) * 255 : 0);
      out[o + 2] = Math.round(alpha > 0 ? (b / n / alpha) * 255 : 0);
      out[o + 3] = Math.round(alpha * 255);
    }
  }

  // PNG encode
  const raw = Buffer.alloc(S * (S * 4 + 1));
  for (let y = 0; y < S; y++) {
    raw[y * (S * 4 + 1)] = 0;
    out.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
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
  ihdr.writeUInt32BE(S, 0);
  ihdr.writeUInt32BE(S, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const root = path.join(__dirname, "..");

if (require.main === module) {
  fs.mkdirSync(path.join(root, "build"), { recursive: true });
  fs.writeFileSync(path.join(root, "build", "icon.png"), renderIcon(1024));
  console.log("wrote build/icon.png (1024)");

  const extIcons = path.join(root, "extension", "icons");
  fs.mkdirSync(extIcons, { recursive: true });
  for (const s of [16, 32, 48, 128]) {
    fs.writeFileSync(path.join(extIcons, `icon${s}.png`), renderIcon(s));
    console.log(`wrote extension/icons/icon${s}.png`);
  }
}

module.exports = { renderIcon };
