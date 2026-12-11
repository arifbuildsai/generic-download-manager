/* Single-stream fallback: server ignores Range (no Accept-Ranges header). */
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const { SegmentedDownloader } = require(path.join(__dirname, "..", "dist", "main", "engine", "Downloader"));

const url = process.argv[2] || "http://127.0.0.1:4661/norange.bin";
const tmp = path.join(os.tmpdir(), "photondm-nr.part");
const dest = path.join(os.tmpdir(), "photondm-nr-out.bin");
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");

(async () => {
  for (const f of [tmp, tmp + ".photon.json", dest]) { try { fs.unlinkSync(f); } catch {} }
  const state = { id: "nr", url, filePath: dest, tempPath: tmp, fileName: "nr.bin", status: "queued", fileSize: 0, resumable: false, segments: [], totalDownloaded: 0, speedBps: 0, createdAt: Date.now() };
  const dl = new SegmentedDownloader(state, { url, filePath: dest, tempPath: tmp, connections: 8 });
  const t0 = Date.now();
  await dl.start();
  await new Promise((r) => dl.on("completed", r));
  const ok = state.status === "completed"
    && state.segments.length === 1
    && state.resumable === false
    && sha(dest) === sha(path.join(os.tmpdir(), "photondm-ref.bin"));
  console.log(`single-stream ${((Date.now() - t0) / 1000).toFixed(2)}s segments=${state.segments.length} resumable=${state.resumable} size=${state.fileSize}`);
  console.log(ok ? "NORANGE OK" : "NORANGE FAILED");
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
