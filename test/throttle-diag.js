/* Throttle + pause diagnostics */
const path = require("path");
const fs = require("fs");
const os = require("os");
const { SegmentedDownloader } = require(path.join(__dirname, "..", "dist", "main", "engine", "Downloader"));

const url = "http://127.0.0.1:4661/big.bin";
const limit = parseInt(process.argv[2] || "2000000", 10);
const doPause = process.argv[3] === "pause";
const conns = parseInt(process.argv[4] || "8", 10);
const tmp = path.join(os.tmpdir(), "photondm-thr.part");
const dest = path.join(os.tmpdir(), "photondm-thr-out.bin");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  for (const f of [tmp, tmp + ".photon.json", dest]) { try { fs.unlinkSync(f); } catch {} }
  const state = {
    id: "thr", url, filePath: dest, tempPath: tmp, fileName: "thr.bin",
    status: "queued", fileSize: 0, resumable: false, segments: [],
    totalDownloaded: 0, speedBps: 0, createdAt: Date.now(),
  };
  const opts = { url, filePath: dest, tempPath: tmp, connections: conns, maxBytesPerSecond: limit };
  const dl = new SegmentedDownloader(state, opts);
  dl.on("completed", () => { console.log("COMPLETED total=", state.totalDownloaded, "segs=", JSON.stringify(state.segments)); process.exit(0); });

  const t0 = Date.now();
  await dl.start();
  console.log("start resolved status=", state.status, "fileSize=", state.fileSize, "resumable=", state.resumable);

  const mon = setInterval(() => {
    const dt = (Date.now() - t0) / 1000;
    console.log(`t=${dt.toFixed(1)}s status=${state.status} bytes=${state.totalDownloaded} rate=${Math.round(state.totalDownloaded / dt / 1024)}KB/s workers=${dl["seg"].workers.size} segs=${state.segments.length}`);
    const ws = [...dl["seg"].workers].map((w) => w.segment ? `${w.segment.start}+${w.segment.downloaded}/${w.segment.end}` : "idle").join(" ");
    console.log(`   W: ${ws}`);
    console.log(`   S: ${state.segments.map((s) => `${s.start}+${s.downloaded}/${s.end}`).join(" ")} err=${state.error || "-"}`);
  }, 1000);

  if (doPause) {
    await sleep(1500);
    console.log(">>> pausing at", state.totalDownloaded);
    await dl.pause();
    clearInterval(mon);
    console.log("after pause status=", state.status, "total=", state.totalDownloaded, "segments=", JSON.stringify(state.segments));
    const cp = tmp + ".photon.json";
    console.log("checkpoint exists=", fs.existsSync(cp), fs.existsSync(cp) ? "segSaved=" + JSON.parse(fs.readFileSync(cp, "utf8")).segments.length : "");
    process.exit(0);
  }

  await sleep(15000);
  clearInterval(mon);
  console.log("still running", state.status, state.totalDownloaded);
  process.exit(0);
})();
