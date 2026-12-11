/* Crash recovery test: hard-kill a download, then resume from the checkpoint.
 * node test/crash-test.js            -> orchestrates
 * node test/crash-test.js phaseA     -> (internal) starts and gets killed
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { SegmentedDownloader } = require(path.join(__dirname, "..", "dist", "main", "engine", "Downloader"));

const url = "http://127.0.0.1:4661/big.bin";
const tmp = path.join(os.tmpdir(), "photondm-crash.part");
const dest = path.join(os.tmpdir(), "photondm-crash-out.bin");
const ckpt = tmp + ".photon.json";
const opts = () => ({ url, filePath: dest, tempPath: tmp, connections: 8, maxBytesPerSecond: 3000000 });

if (process.argv[2] === "phaseA") {
  // run with a fast checkpoint (env set by parent) and die hard
  const state = {
    id: "crash", url, filePath: dest, tempPath: tmp, fileName: "crash.bin",
    status: "queued", fileSize: 0, resumable: false, segments: [],
    totalDownloaded: 0, speedBps: 0, createdAt: Date.now(),
  };
  const dl = new SegmentedDownloader(state, opts());
  const logf = path.join(os.tmpdir(), "photondm-crash-diag.log");
  try { fs.unlinkSync(logf); } catch {}
  const t0 = Date.now();
  const mon = setInterval(() => {
    fs.appendFileSync(logf, `t=${Date.now() - t0}ms bytes=${state.totalDownloaded} status=${state.status} segs=${state.segments.length}\n`);
  }, 250);
  dl.on("completed", () => fs.appendFileSync(logf, `COMPLETED at ${Date.now() - t0}ms\n`));
  dl.start();
  setTimeout(() => { clearInterval(mon); process.exit(137); }, 2000); // simulated crash
  return;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");

(async () => {
  for (const f of [tmp, ckpt, dest]) { try { fs.unlinkSync(f); } catch {} }

  const child = spawn(process.execPath, [__filename, "phaseA"], {
    env: { ...process.env, PHOTON_CHECKPOINT_MS: "400" },
    stdio: "ignore",
  });
  await new Promise((r) => child.on("exit", r));

  const saved = fs.existsSync(ckpt) ? JSON.parse(fs.readFileSync(ckpt, "utf8")) : null;
  const partExists = fs.existsSync(tmp);
  const partSize = partExists ? fs.statSync(tmp).size : 0;

  if (!saved) { console.log("FAIL: no checkpoint after crash"); process.exit(1); }
  const crashBytes = saved.totalDownloaded;
  const crashFileSize = saved.fileSize;
  const crashSegs = saved.segments.length;
  const partSizeAtCrash = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0;
  console.log(`checkpoint: totalDownloaded=${crashBytes} fileSize=${crashFileSize} status=${saved.status} sum=${saved.segments.reduce((a, s) => a + s.downloaded, 0)} segs=${saved.segments.map((s) => `${s.start}+${s.downloaded}/${s.end}`).join(" ")}`);

  // resume exactly like the app would after a restart
  const state = saved;
  state.status = "queued";
  const dl = SegmentedDownloader.resumeFrom(state, opts());
  const done = new Promise((r) => dl.on("completed", r));
  const t0 = Date.now();
  await dl.start();
  await Promise.race([done, sleep(120000)]);
  const secs = (Date.now() - t0) / 1000;

  const hashOK = state.status === "completed" && sha(dest) === sha(path.join(os.tmpdir(), "photondm-ref.bin"));
  const checks = {
    checkpointSaved: crashSegs > 0,
    crashedMidway: crashBytes > 0 && crashBytes < crashFileSize,
    sparsePartKept: partExists && partSizeAtCrash === crashFileSize,
    resumedToCompletion: state.status === "completed",
    hashOK,
    noLeftovers: !fs.existsSync(tmp) && !fs.existsSync(ckpt),
  };
  console.log(`crash at ${(crashBytes / 1048576).toFixed(1)}MB / ${(crashFileSize / 1048576).toFixed(0)}MB, ${crashSegs} segments -> resumed in ${secs.toFixed(1)}s`);
  console.log(JSON.stringify(checks));
  const ok = Object.values(checks).every(Boolean);
  console.log(ok ? "CRASH-RECOVERY OK" : "CRASH-RECOVERY FAILED");
  process.exit(ok ? 0 : 1);
})();
