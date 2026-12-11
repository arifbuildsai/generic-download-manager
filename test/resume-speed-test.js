/* Is a plain pause+resume (unlimited->unlimited) back to full speed? */
process.env.GDM_CHECKPOINT_MS = "400";
const os = require("os");
const path = require("path");
const fs = require("fs");
const { TaskManager } = require("../dist/main/engine/TaskManager");

const URL_ = "http://127.0.0.1:4661/big.bin";
const root = path.join(os.tmpdir(), "gdm-resume-speed-" + Date.now());
fs.mkdirSync(root, { recursive: true });
const tm = new TaskManager({ downloadDir: root, tempDir: root, maxConnections: 8 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const st = await tm.add(URL_);
  while (st.totalDownloaded < 300_000 && st.status !== "error") await sleep(20);
  console.log("phase1 (fresh):", st.status, (st.totalDownloaded / 1e6).toFixed(2) + "MB");

  const p0 = Date.now();
  await tm.pause(st.id);
  console.log("paused in", Date.now() - p0, "ms; segs:", st.segments.length);

  const r0 = Date.now();
  await tm.resume(st.id);
  const b0 = st.totalDownloaded, t0 = Date.now();
  while (st.status === "downloading" || st.status === "connecting") {
    await sleep(50);
    if (Date.now() - t0 > 15000) break;
  }
  const el = (Date.now() - t0) / 1000;
  console.log(`resumed: ${((st.totalDownloaded - b0) / el / 1e6).toFixed(1)} MB/s over ${el.toFixed(2)}s, status=${st.status}, segs=${st.segments.length}`);
  await tm.remove(st.id).catch(() => {});
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
})();
