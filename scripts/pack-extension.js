/* Packs the browser extension into dist/gdm-extension.zip for the Chrome Web Store.
 * Files must sit at the ZIP ROOT (no wrapping folder) — a classic upload rejection.
 * No dependencies: writes stored-zip entries manually (CRC-32 + deflate).
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const root = path.join(__dirname, "..");
const extDir = path.join(root, "extension");
const outPath = path.join(root, "dist", "gdm-extension.zip");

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

/** collect relative paths of allowed files inside extDir */
function walk(dir, base = "") {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    if (fs.statSync(full).isDirectory()) out.push(...walk(full, rel));
    else out.push({ rel, full });
  }
  return out;
}

/** Manifest tweaks required by the Chrome Web Store:
 *  - `key` is a local-dev convenience and is REJECTED on upload;
 *    the store assigns its own ID from the uploaded key.
 */
function storeManifest() {
  const m = JSON.parse(fs.readFileSync(path.join(extDir, "manifest.json"), "utf8"));
  delete m.key;
  return JSON.stringify(m, null, 2);
}

const files = walk(extDir).filter((f) => f.rel !== "manifest.json");
files.unshift({ rel: "manifest.json", full: path.join(extDir, "manifest.json") }); // content replaced below
console.log("packing", files.length, "files:");

/* local file header + deflated data per entry; data descriptor not needed */
const chunks = [];
const central = [];
let offset = 0;

const dosTime = (d) =>
  ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff;
const dosDate = (d) =>
  (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;

for (const f of files) {
  let data = fs.readFileSync(f.full);
  if (f.rel === "manifest.json") data = Buffer.from(storeManifest(), "utf8");
  const comp = zlib.deflateRawSync(data, { level: 9 });
  const name = Buffer.from(f.rel, "utf8");
  const useDeflate = comp.length < data.length;
  const payload = useDeflate ? comp : data;
  const method = useDeflate ? 8 : 0;
  const crc = crc32(data);
  const d = fs.statSync(f.full).mtime;

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4); // version needed
  local.writeUInt16LE(0, 6); // flags
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(dosTime(d), 10);
  local.writeUInt16LE(dosDate(d), 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(payload.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(0, 28); // extra len

  chunks.push(local, name, payload);

  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0);
  cen.writeUInt16LE(20, 4); // version made by
  cen.writeUInt16LE(20, 6); // version needed
  cen.writeUInt16LE(0, 8);
  cen.writeUInt16LE(method, 10);
  cen.writeUInt16LE(dosTime(d), 12);
  cen.writeUInt16LE(dosDate(d), 14);
  cen.writeUInt32LE(crc, 16);
  cen.writeUInt32LE(payload.length, 20);
  cen.writeUInt32LE(data.length, 24);
  cen.writeUInt16LE(name.length, 28);
  cen.writeUInt16LE(0, 30); // extra
  cen.writeUInt16LE(0, 32); // comment
  cen.writeUInt16LE(0, 34); // disk
  cen.writeUInt16LE(0, 36); // internal attrs
  cen.writeUInt32LE(0, 38); // external attrs
  cen.writeUInt32LE(offset, 42);
  central.push(Buffer.concat([cen, name]));

  offset += local.length + name.length + payload.length;
  console.log(`  ${f.rel} (${data.length}b${useDeflate ? ` -> ${payload.length}b` : ""})`);
}

const centralBuf = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(0, 4);
end.writeUInt16LE(0, 6);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralBuf.length, 12);
end.writeUInt32LE(offset, 16);
end.writeUInt16LE(0, 20);

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, Buffer.concat([...chunks, centralBuf, end]));
console.log("wrote", outPath, fs.statSync(outPath).size, "bytes");
