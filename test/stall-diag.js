/* Stall diagnostics: dumps internal engine state to a file every 2s */
const path = require("path");
const fs = require("fs");
const { SegmentedDownloader } = require(path.join(__dirname, "..", "dist", "main", "engine", "Downloader"));

const DIAG = "D:\\OpenCode\\IDM\\test\\diag.log";
try { fs.unlinkSync(DIAG); } catch {}
const out = (s) => fs.appendFileSync(DIAG, s + "\n");

const url = process.argv[2] || "http://127.0.0.1:4661/big.bin";
const conns = parseInt(process.argv[3] || "8", 10);
const os = require("os");
const tmp = path.join(os.tmpdir(), "photondm-test.part");
const dest = path.join(os.tmpdir(), "photondm-test-out.bin");

(async () => {
  console.log = out; // route everything to the diag file
  out(`diag: starting, url ${url} conns ${conns}`);
  const state = {
    id: "test", url, filePath: dest, tempPath: tmp, fileName: "test.bin",
    status: "queued", fileSize: 0, resumable: false, segments: [],
    totalDownloaded: 0, speedBps: 0, createdAt: Date.now(),
  };
  const dl = new SegmentedDownloader(state, { url, filePath: dest, tempPath: tmp, connections: conns });
  let lastBytes = -1, lastChange = Date.now();
  dl.on("update", (st) => {
    if (st.totalDownloaded !== lastBytes) { lastBytes = st.totalDownloaded; lastChange = Date.now(); }
  });
  dl.on("completed", () => { out("DONE"); process.exit(0); });
  await dl.start();
  out("start resolved");
  setTimeout(() => out("timer 1s fired"), 1000);
  setTimeout(() => out("timer 3s fired"), 3000);

  setInterval(() => {
    try {
      const seg = dl["seg"];
      const workers = [...seg.workers];
      const wInfo = workers.map((w) => {
        const s = w.segment;
        return s ? `W(${s.start},${s.downloaded},${s.end})` : "W(null)";
      }).join(" ");
      const segs = state.segments.map((s) => `[${s.start}+${s.downloaded}<${s.end}]`).join("");
      out(`--- bytes=${state.totalDownloaded} workers=${workers.length} idleFor=${Date.now() - lastChange}ms`);
      out(`SEGS: ${segs}`);
      out(`WORKERS: ${wInfo || "(none)"}`);
    } catch (e) { out("DIAG ERR " + e.stack); }
  }, 2500);
})();
