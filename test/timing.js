const path = require("path");
const os = require("os");
const { SegmentedDownloader } = require(path.join(__dirname, "..", "dist", "main", "engine", "Downloader"));
const url = "http://127.0.0.1:4661/big.bin";
const tmp = path.join(os.tmpdir(), "photondm-t2.part");
const dest = path.join(os.tmpdir(), "photondm-t2-out.bin");
const state = { id: "t2", url, filePath: dest, tempPath: tmp, fileName: "t2.bin", status: "queued", fileSize: 0, resumable: false, segments: [], totalDownloaded: 0, speedBps: 0, createdAt: Date.now() };
const dl = new SegmentedDownloader(state, { url, filePath: dest, tempPath: tmp, connections: parseInt(process.argv[2] || "8", 10), maxBytesPerSecond: parseInt(process.argv[3] || "0", 10) });
(async () => {
  const t0 = Date.now();
  const info = await dl.probe();
  const t1 = Date.now();
  console.log(`probe ${t1 - t0}ms size=${info.size}`);
  // hand the probe result over, like TaskManager does (no second round trip)
  const dl2 = new SegmentedDownloader(state, { url: info.finalUrl, filePath: dest, tempPath: tmp, connections: parseInt(process.argv[2] || "8", 10), maxBytesPerSecond: parseInt(process.argv[3] || "0", 10), probed: info });
  dl2.on("completed", () => {
    const t2 = Date.now();
    console.log(`download ${t2 - t1}ms  total ${t2 - t0}ms  rate ${(info.size / ((t2 - t1) / 1000) / 1048576).toFixed(1)}MB/s`);
    process.exit(0);
  });
  await dl2.start();
})();
