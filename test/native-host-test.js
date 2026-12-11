/* Simulates the browser talking to GDM's native messaging host.
 * Usage: node test/native-host-test.js [url]
 */
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");

const exe = path.join(__dirname, "..", "native-host", "gdm-host.exe");
const url = process.argv[2] || "http://127.0.0.1:4661/big.bin";

function frame(msg) {
  const raw = Buffer.from(JSON.stringify(msg), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32LE(raw.length, 0);
  return Buffer.concat([head, raw]);
}

const child = spawn(exe, [], { stdio: ["pipe", "pipe", "pipe"] });
let buf = Buffer.alloc(0);
let replies = [];
let finished = false;
function maybeDone() {
  if (finished) return;
  const ping = replies.find((r) => r.app === "GDM");
  const add = replies.find((r) => r.ok === true && r.error === undefined && r.app === undefined);
  if (ping && add) {
    finished = true;
    child.stdin.end();
  }
}
child.stdout.on("data", (c) => {
  buf = Buffer.concat([buf, c]);
  for (;;) {
    if (buf.length < 4) return;
    const len = buf.readUInt32LE(0);
    if (buf.length < 4 + len) return;
    const body = JSON.parse(buf.subarray(4, 4 + len).toString("utf8"));
    buf = buf.subarray(4 + len);
    replies.push(body);
    console.log("reply:", JSON.stringify(body));
    maybeDone();
  }
});
child.stderr.on("data", (d) => process.stderr.write(d));

const t0 = Date.now();
child.stdin.write(frame({ type: "ping" }));
setTimeout(() => child.stdin.write(frame({ type: "add", url, fileName: "host-test.bin" })), 1200);
setTimeout(() => child.stdin.end(), 9000);

child.on("exit", (code) => {
  const ping = replies.find((r) => r.app === "GDM" && r.mode === "native");
  const add = replies.find((r) => r.ok === true && r.error === undefined);
  const ok = !!ping && !!add;
  console.log(`elapsed ${Date.now() - t0}ms, replies=${replies.length}`);
  console.log(ok ? "NATIVE-HOST OK" : "NATIVE-HOST FAILED");
  process.exit(ok ? 0 : 1);
});
