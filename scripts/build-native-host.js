/**
 * Compiles native-host/host-relay.cs into native-host/gdm-host.exe on Windows.
 *
 * Chrome on Windows can only launch an executable as a native messaging host,
 * so the relay is compiled with the .NET Framework C# compiler that ships with
 * Windows (v4.0.30319) — no SDK, no npm dependency.
 *
 * No-op on macOS/Linux (they use the shell launcher) and when csc.exe is
 * missing (the app still falls back to its own `--native-host` mode).
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.join(__dirname, "..");
const src = path.join(root, "native-host", "host-relay.cs");
const out = path.join(root, "native-host", "gdm-host.exe");

if (process.platform !== "win32") {
  console.log("[native-host] not Windows, skipping relay compile");
  process.exit(0);
}
if (!fs.existsSync(src)) {
  console.log("[native-host] host-relay.cs missing, skipping");
  process.exit(0);
}

const candidates = [
  process.env.WINDIR + "\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe",
  process.env.WINDIR + "\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe",
];
const csc = candidates.find((p) => p && fs.existsSync(p));

if (!csc) {
  console.log("[native-host] csc.exe not found, skipping relay compile");
  process.exit(0);
}

const res = spawnSync(csc, ["/nologo", "/target:winexe", "/optimize+", `/out:${out}`, src], {
  stdio: "inherit",
});
if (res.status !== 0) {
  console.error("[native-host] compile failed with code", res.status);
  process.exit(res.status || 1);
}
console.log("[native-host] compiled gdm-host.exe");
