/**
 * Native messaging relay, executed by the app itself (`GDM --native-host`).
 *
 * Chrome/Edge/Firefox start this process and speak a length-prefixed JSON
 * protocol over stdin/stdout. We forward each message to the in-app HTTP bridge
 * (starting the GUI if it is not running yet, like IDM does) and answer with
 * the result. No separate Node/bat launcher is needed, so the same binary works
 * on Windows, macOS and Linux.
 *
 * Electron on Windows is a GUI-subsystem process: the `process.stdin` stream
 * reports EOF immediately even though file descriptor 0 is a valid pipe. So we
 * read the descriptor directly (async `fs.read`, which blocks a thread-pool
 * worker, not the event loop) and write with `fs.writeSync`.
 */
import { app } from "electron";
import fs from "fs";
import { spawn } from "child_process";
import { BRIDGE_PORT } from "./nativeMessaging";

const MAX_FRAME = 8 * 1024 * 1024; // Chrome refuses bigger messages anyway
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let launchTried = false;

function launchApp(): void {
  if (launchTried) return;
  launchTried = true;
  try {
    const args = app.isPackaged ? [] : [app.getAppPath()];
    const child = spawn(process.execPath, args, { detached: true, stdio: "ignore" });
    child.unref();
  } catch {
    /* best effort */
  }
}

async function ping(): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/ping`, {
      signal: AbortSignal.timeout(600),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Wait for the app (starting it once) so the browser's download isn't lost. */
async function ensureBridge(timeoutMs = 8000): Promise<boolean> {
  if (await ping()) return true;
  launchApp();
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await sleep(250);
    if (await ping()) return true;
  }
  return false;
}

function writeFrame(msg: unknown): void {
  const raw = Buffer.from(JSON.stringify(msg), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32LE(raw.length, 0);
  try {
    fs.writeSync(1, Buffer.concat([head, raw]));
  } catch {
    /* browser closed the pipe */
  }
}

async function forward(payload: unknown): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/add`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      // the bridge replies after the app has queued the download (it probes
      // first), so this must outlast the extension's own HTTP attempt
      signal: AbortSignal.timeout(20000),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    return { ok: body.ok !== false, error: body.error };
  } catch {
    return { ok: false, error: "GDM app is not reachable" };
  }
}

function handle(msg: any): void {
  if (msg && msg.type === "ping") {
    void ensureBridge(3000).then((up) =>
      writeFrame({ ok: up, app: "GDM", mode: "native", running: up })
    );
    return;
  }
  void (async () => {
    const up = await ensureBridge();
    if (!up) {
      writeFrame({ ok: false, error: "GDM app did not start" });
      return;
    }
    writeFrame(await forward(msg));
  })();
}

/** Read frames from fd 0 until the browser closes it. */
export function runNativeHost(): void {
  let pending = Buffer.alloc(0);
  const chunk = Buffer.alloc(64 * 1024);
  const fd = 0;

  const readNext = () => {
    fs.read(fd, chunk, 0, chunk.length, null, (err, n) => {
      if (err) {
        if ((err as NodeJS.ErrnoException).code === "EAGAIN") {
          setTimeout(readNext, 5);
          return;
        }
        process.exit(0);
      }
      if (!n) {
        process.exit(0);
        return;
      }
      pending = Buffer.concat([pending, chunk.subarray(0, n)]);
      for (;;) {
        if (pending.length < 4) break;
        const len = pending.readUInt32LE(0);
        if (len <= 0 || len > MAX_FRAME) process.exit(0);
        if (pending.length < 4 + len) break;
        const raw = pending.subarray(4, 4 + len);
        pending = pending.subarray(4 + len);
        let msg: any = null;
        try {
          msg = JSON.parse(raw.toString("utf8"));
        } catch {
          writeFrame({ ok: false, error: "bad json" });
          continue;
        }
        handle(msg);
      }
      readNext();
    });
  };

  readNext();
}
