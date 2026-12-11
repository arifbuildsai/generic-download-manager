/* Quick CLI test of the segmented engine: node test/engine-test.js <url> [connections] */
const path = require("path");
const { SegmentedDownloader } = require(path.join(__dirname, "..", "dist", "main", "engine", "Downloader"));

const url = process.argv[2] || "https://ash-speed.hetzner.com/10MB.bin";
const conns = parseInt(process.argv[3] || "8", 10);
const os = require("os");
const tmp = path.join(os.tmpdir(), "photondm-test.part");
const dest = path.join(os.tmpdir(), "photondm-test-out.bin");

(async () => {
  const state = {
    id: "test", url, filePath: dest, tempPath: tmp, fileName: "test.bin",
    status: "queued", fileSize: 0, resumable: false, segments: [],
    totalDownloaded: 0, speedBps: 0, createdAt: Date.now(),
  };
  const dl = new SegmentedDownloader(state, { url, filePath: dest, tempPath: tmp, connections: conns });
  const t0 = Date.now();
  dl.on("update", (st) => {
    const pct = st.fileSize ? ((st.totalDownloaded / st.fileSize) * 100).toFixed(1) : "?";
    process.stdout.write(`\r${pct}%  ${st.segments.length} segments  ${st.status}   `);
  });
  dl.on("completed", () => {
    const dt = (Date.now() - t0) / 1000;
    console.log(`\nDONE in ${dt.toFixed(1)}s -> ${dest}`);
    process.exit(0);
  });
  await dl.start();
})();
