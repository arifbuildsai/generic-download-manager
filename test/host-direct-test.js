/* Direct test: spawn the app in --native-host mode and speak the protocol. */
const path = require("path");
const { spawn } = require("child_process");

const exe = path.join(__dirname, "..", "node_modules", "electron", "dist", "electron.exe");
const appPath = path.join(__dirname, "..");

function frame(msg) {
  const raw = Buffer.from(JSON.stringify(msg), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32LE(raw.length, 0);
  return Buffer.concat([head, raw]);
}

const child = spawn(exe, [appPath, "--native-host"], { stdio: ["pipe", "pipe", "pipe"] });
let buf = Buffer.alloc(0);
child.stdout.on("data", (c) => {
  console.log("[stdout]", c.length, "bytes");
  buf = Buffer.concat([buf, c]);
  for (;;) {
    if (buf.length < 4) return;
    const len = buf.readUInt32LE(0);
    if (len > 1e6) { console.log("bad len", len, buf.subarray(0, 80).toString()); return; }
    if (buf.length < 4 + len) return;
    console.log("reply:", buf.subarray(4, 4 + len).toString("utf8"));
    buf = buf.subarray(4 + len);
  }
});
child.stderr.on("data", (d) => console.log("[stderr]", d.toString().trim().slice(0, 300)));
child.on("error", (e) => console.log("[spawn error]", e.message));

child.stdin.write(frame({ type: "ping" }));
setTimeout(() => { console.log("closing stdin"); child.stdin.end(); }, 5000);
child.on("exit", (c) => { console.log("exit", c); process.exit(0); });
