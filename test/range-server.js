/* Local test server with HTTP Range support (memory-backed, deterministic). */
const http = require("http");

const SIZE = 12 * 1024 * 1024;
const HUGE = 200 * 1024 * 1024; // streamed on demand, not held in memory
const buf = Buffer.alloc(SIZE);
for (let i = 0; i < buf.length; i++) buf[i] = i % 251;

/** stream `end-start+1` deterministic bytes of the pattern starting at `start` */
function streamPattern(res, start, end) {
  const CHUNK = 1024 * 1024;
  let pos = start;
  const step = () => {
    while (pos <= end) {
      const n = Math.min(CHUNK, end - pos + 1);
      const c = Buffer.alloc(n);
      for (let i = 0; i < n; i++) c[i] = (pos + i) % 251;
      pos += n;
      if (pos > end) return res.end(c); // last chunk (copies; fine for tests)
      if (!res.write(c)) return void res.once("drain", step);
    }
    res.end();
  };
  step();
}

http
  .createServer((req, res) => {
    const huge = req.url.startsWith("/huge");
    const size = huge ? HUGE : SIZE;
    const range = req.headers.range;
    res.on("error", () => {});
    req.on("error", () => {}); // client aborts are normal here, never crash
    req.socket.on("error", () => {});
    const ignoresRanges = req.url.startsWith("/norange");
    if (ignoresRanges) {
      // simulate a CDN/script that ignores Range: one full 200 response
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": SIZE,
      });
      res.on("close", () => { try { res.destroy(); } catch {} });
      return res.end(buf);
    }
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      let start = m[1] ? parseInt(m[1], 10) : 0;
      let end = m[2] ? parseInt(m[2], 10) : size - 1;
      if (!m[1] && !m[2]) { start = 0; end = size - 1; }
      end = Math.min(end, size - 1);
      if (start >= size) {
        res.writeHead(416, { "Content-Range": `bytes */${size}` });
        return res.end();
      }
      res.writeHead(206, {
        "Content-Type": "application/octet-stream",
        "Content-Length": end - start + 1,
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Accept-Ranges": "bytes",
      });
      res.on("close", () => { try { res.destroy(); } catch {} });
      if (huge) return streamPattern(res, start, end);
      res.end(buf.subarray(start, end + 1));
    } else {
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": size,
        "Accept-Ranges": "bytes",
      });
      res.on("close", () => { try { res.destroy(); } catch {} });
      if (huge) return streamPattern(res, 0, size - 1);
      res.end(buf);
    }
  })
  .on("clientError", (err, socket) => { try { socket.end(); } catch {} })
  .listen(4661, "127.0.0.1", () => console.log("range server (memory) on http://127.0.0.1:4661/big.bin"));
