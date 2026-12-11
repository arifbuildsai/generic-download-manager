/* Pause / resume / speed-limit test.
 * 1) download with a 2 MB/s cap, pause after ~1.5s
 * 2) verify status + checkpoint + partial file
 * 3) resume from checkpoint and verify the final bytes
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const { SegmentedDownloader } = require(path.join(__dirname, "..", "dist", "main", "engine", "Downloader"));

const url = process.argv[2] || "http://127.0.0.1:4661/big.bin";
const limit = parseInt(process.argv[3] || "2000000", 10); // 2 MB/s
const tmp = path.join(os.tmpdir(), "photondm-pause.part");
const dest = path.join(os.tmpdir(), "photondm-pause-out.bin");

const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  for (const f of [tmp, tmp + ".photon.json", dest]) { try { fs.unlinkSync(f); } catch {} }

  const state = {
    id: "pause", url, filePath: dest, tempPath: tmp, fileName: "pause.bin",
    status: "queued", fileSize: 0, resumable: false, segments: [],
    totalDownloaded: 0, speedBps: 0, createdAt: Date.now(),
  };
  const opts = { url, filePath: dest, tempPath: tmp, connections: 8, maxBytesPerSecond: limit };

  const dl = new SegmentedDownloader(state, opts);
  let peak = 0;
  const t0 = Date.now();
  dl.on("completed", () => { throw new Error("finished before pause — increase file size or lower limit"); });
  await dl.start();

  await sleep(1500);
  const mid = state.totalDownloaded;
  await dl.pause();
  const elapsed = (Date.now() - t0) / 1000;
  peak = Math.max(peak, state.speedBps);

  const checkpoint = tmp + ".photon.json";
  const saved = fs.existsSync(checkpoint) ? JSON.parse(fs.readFileSync(checkpoint, "utf8")) : null;
  const partial = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0;

  const s = (pt) => state.segments.reduce((a, g) => a + g.downloaded, 0);
  const checks1 = {
    statusPaused: state.status === "paused",
    partiallyDownloaded: mid > 0 && mid < state.fileSize,
    checkpointWritten: !!saved && saved.totalDownloaded === s(state),
    sparseFileSized: partial === state.fileSize,
    speedLimited: Math.round(mid / elapsed) <= limit * 1.6,
  };

  // ---- resume ----
  const dl2 = SegmentedDownloader.resumeFrom(state, opts);
  const done = new Promise((r) => dl2.on("completed", r));
  const tResume = Date.now();
  await dl2.start();
  await Promise.race([done, sleep(60000)]);
  const resumeTime = (Date.now() - tResume) / 1000;

  const finished = state.status === "completed";
  const finalHash = finished ? sha(dest) : null;
  const ref = sha(path.join(os.tmpdir(), "photondm-ref.bin"));

  const checks2 = {
    resumedToCompletion: finished,
    sizeOK: finished && fs.statSync(dest).size === state.fileSize,
    hashOK: finalHash === ref,
    noLeftovers: !fs.existsSync(tmp) && !fs.existsSync(checkpoint),
  };

  console.log("phase1", JSON.stringify(checks1), `mid=${(mid / 1048576).toFixed(1)}MB in ${elapsed.toFixed(1)}s  savedSegs=${saved ? saved.segments.length : 0}`);
  console.log("phase2", JSON.stringify(checks2), `resume took ${resumeTime.toFixed(1)}s`);
  const ok = Object.values(checks1).every(Boolean) && Object.values(checks2).every(Boolean);
  console.log(ok ? "PAUSE-RESUME OK" : "PAUSE-RESUME FAILED");
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error("ERR", e); process.exit(1); });
