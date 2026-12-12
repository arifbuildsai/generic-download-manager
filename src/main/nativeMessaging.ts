/**
 * GDM browser bridge — extension ⇄ app transport.
 *
 * Two channels, both our own protocol (same shape IDM uses, no IDM code):
 *  1. Direct HTTP: the extension POSTs download metadata to 127.0.0.1:46713.
 *  2. Native messaging: the app registers itself as a native host and speaks
 *     the length-prefixed stdio protocol when launched with `--native-host`.
 *
 * Everything here is cross-platform: registry on Windows, manifest files in the
 * browser profile directories on macOS/Linux.
 */
import http from "http";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { execSync } from "child_process";

export const BRIDGE_PORT = 46713;
export const NATIVE_HOST_ID = "com.gdm.host";

export interface IncomingDownload {
  url: string;
  cookies?: string;
  referer?: string;
  userAgent?: string;
  fileName?: string;
}

/** Chrome extension id derived from the public key in extension/manifest.json. */
export function extensionIdFromManifest(manifestPath: string): string | null {
  try {
    const m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (!m.key) return null;
    const der = Buffer.from(m.key, "base64");
    return crypto
      .createHash("sha256")
      .update(der)
      .digest()
      .subarray(0, 16)
      .toString("hex")
      .replace(/[0-9a-f]/g, (c) => "abcdefghijklmnop"[parseInt(c, 16)]);
  } catch {
    return null;
  }
}

/** Small HTTP server the extension and the native host relay talk to. */
export function startBridge(
  onDownload: (d: IncomingDownload) => void | Promise<void>,
  extensionId: string | null
): http.Server {
  const server = http.createServer((req, res) => {
    const origin = req.headers.origin || "";
    // Web pages must never be able to queue downloads: only extension origins
    // or local callers (native host / CLI, which send no Origin) are allowed.
    if (origin.startsWith("http://") || origin.startsWith("https://")) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end('{"ok":false,"error":"forbidden origin"}');
      return;
    }
    if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    // the extension pings this to decide whether to take a download over
    if (req.method === "GET" && req.url === "/ping") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, app: "GDM", port: BRIDGE_PORT, extensionId }));
      return;
    }
    if (req.method === "POST" && (req.url === "/add" || req.url === "/")) {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        // Answer only after the download is actually queued: the extension
        // cancels the browser's own copy on {"ok":true}. Replying early (as
        // this used to) meant a failed add silently lost the file.
        void (async () => {
          let d: IncomingDownload;
          try {
            d = JSON.parse(body);
          } catch {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end('{"ok":false,"error":"bad json"}');
            return;
          }
          if (!d || typeof d.url !== "string" || !/^https?:/i.test(d.url)) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end('{"ok":false,"error":"bad url"}');
            return;
          }
          try {
            await onDownload(d);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end('{"ok":true}');
          } catch (e) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: String((e as Error)?.message || e) }));
          }
        })();
      });
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("GDM bridge");
  });
  server.listen(BRIDGE_PORT, "127.0.0.1");
  // Port already taken (e.g. a second GDM instance racing the single-instance
  // lock, or a leftover test process): log and continue — the app must not
  // crash over the bridge, downloads simply come through the other instance.
  server.on("error", (e: NodeJS.ErrnoException) => {
    console.error(`[gdm] bridge port ${BRIDGE_PORT} unavailable: ${e.code || e.message}`);
  });
  return server;
}

export interface HostRegistration {
  /** App executable (Electron binary in dev, the packaged app in production). */
  exePath: string;
  /** Arguments that put the app into native-host mode. */
  args: string[];
  /** Directory that holds the host manifests (resources/native-host). */
  hostDir: string;
  extensionId: string | null;
}

function browserManifestDirs(): { chrome: string[]; firefox: string[] } {
  const home = os.homedir();
  if (process.platform === "darwin") {
    const base = path.join(home, "Library", "Application Support");
    return {
      chrome: [
        path.join(base, "Google", "Chrome"),
        path.join(base, "Chromium"),
        path.join(base, "Microsoft Edge"),
        path.join(base, "BraveSoftware", "Brave-Browser"),
      ].map((d) => path.join(d, "NativeMessagingHosts")),
      firefox: [path.join(base, "Mozilla", "NativeMessagingHosts")],
    };
  }
  // linux (and anything unix-like)
  const base = path.join(home, ".config");
  return {
    chrome: [
      path.join(base, "google-chrome"),
      path.join(base, "chromium"),
      path.join(base, "microsoft-edge"),
      path.join(base, "BraveSoftware", "Brave-Browser"),
    ].map((d) => path.join(d, "NativeMessagingHosts")),
    firefox: [path.join(home, ".mozilla", "native-messaging-hosts")],
  };
}

const WIN_VENDORS = [
  "HKCU\\SOFTWARE\\Google\\Chrome\\NativeMessagingHosts\\",
  "HKCU\\SOFTWARE\\Chromium\\NativeMessagingHosts\\",
  "HKCU\\SOFTWARE\\Microsoft\\Edge\\NativeMessagingHosts\\",
  "HKCU\\SOFTWARE\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\",
];

/**
 * Register the native host with every known extension ID:
 *  - the fixed dev ID (derived from the manifest `key`, used by "Load unpacked")
 *  - the Chrome Web Store ID(s), discovered from an env var or a settings file,
 *    so the store build and the dev build can coexist.
 */
export function extensionIds(reg: HostRegistration): string[] {
  const ids = new Set<string>();
  if (reg.extensionId) ids.add(reg.extensionId);
  // GDM_STORE_EXTENSION_ID=... lets us add the store ID without a code change
  const env = process.env.GDM_STORE_EXTENSION_ID;
  if (env) ids.add(env.trim());
  // persisted list of store IDs (written once the store ID is known)
  const listFile = path.join(hostDirOrTemp(), "store-ids.txt");
  try {
    for (const line of fs.readFileSync(listFile, "utf8").split(/\r?\n/)) {
      const id = line.trim();
      if (/^[a-p]{32}$/.test(id)) ids.add(id);
    }
  } catch {
    /* no store IDs yet */
  }
  return [...ids];
}

function hostDirOrTemp(): string {
  return process.env.GDM_HOST_DIR || path.join(appTmp(), "gdm");
}
/** userData inside the app (persistent), temp dir for plain-node tests. */
function appTmp(): string {
  try {
    return require("electron").app.getPath("userData");
  } catch {
    return os.tmpdir();
  }
}

/** Persist a Chrome Web Store extension ID so the native host accepts it. */
export function addStoreExtensionId(id: string): void {
  if (!/^[a-p]{32}$/.test(id)) throw new Error(`not an extension id: ${id}`);
  const listFile = path.join(hostDirOrTemp(), "store-ids.txt");
  fs.mkdirSync(path.dirname(listFile), { recursive: true });
  const have = new Set(
    fs.existsSync(listFile) ? fs.readFileSync(listFile, "utf8").split(/\r?\n/) : []
  );
  have.add(id);
  have.delete("");
  fs.writeFileSync(listFile, [...have].join("\n") + "\n", "utf8");
}

/** True when at least one browser has the native host registered. */
export function nativeHostRegistered(): boolean {
  if (process.platform === "win32") {
    for (const key of WIN_VENDORS) {
      try {
        execSync(`reg query "${key}${NATIVE_HOST_ID}"`, { stdio: "ignore" });
        return true; // reg exits 0 only when the key exists
      } catch {
        /* try the next browser */
      }
    }
    return false;
  }
  const dirs = browserManifestDirs();
  for (const dir of [...dirs.chrome, ...dirs.firefox]) {
    try {
      if (fs.existsSync(path.join(dir, NATIVE_HOST_ID + ".json"))) return true;
    } catch {}
  }
  return false;
}

/** Write the host launcher + manifests and register them with the browsers. */
export function registerNativeHost(reg: HostRegistration): void {
  const hostDir = reg.hostDir;
  fs.mkdirSync(hostDir, { recursive: true });

  let launcher: string;

  if (process.platform === "win32") {
    // Chrome needs a real executable; the launcher forwards stdio to the app.
    const exe = path.join(hostDir, "gdm-host.exe");
    const cfg = path.join(hostDir, "launcher.cfg");
    fs.writeFileSync(cfg, [reg.exePath, ...reg.args].join("\r\n"), "utf8");
    launcher = fs.existsSync(exe) ? exe : reg.exePath;
  } else {
    // macOS/Linux can execute a script directly (no Node dependency).
    launcher = path.join(hostDir, "gdm-host.sh");
    const quoted = [reg.exePath, ...reg.args].map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(" ");
    fs.writeFileSync(launcher, `#!/bin/sh\nexec ${quoted}\n`, { mode: 0o755 });
  }

  const ids = extensionIds(reg);
  const chromeManifest = {
    name: NATIVE_HOST_ID,
    description: "GDM native messaging host",
    path: launcher,
    type: "stdio",
    allowed_origins: ids.map((id) => `chrome-extension://${id}/`),
  };
  const manifestPath = path.join(hostDir, NATIVE_HOST_ID + ".json");
  fs.writeFileSync(manifestPath, JSON.stringify(chromeManifest, null, 2));

  // Firefox manifest (path without arguments; the launcher handles that)
  const firefoxManifest = {
    name: NATIVE_HOST_ID,
    description: "GDM native messaging host",
    path: launcher,
    type: "stdio",
    allowed_extensions: ["gdm@gdm.local"],
  };
  const firefoxPath = path.join(hostDir, NATIVE_HOST_ID + ".firefox.json");
  fs.writeFileSync(firefoxPath, JSON.stringify(firefoxManifest, null, 2));

  if (process.platform === "win32") {
    for (const key of WIN_VENDORS) {
      try {
        execSync(`reg add "${key}${NATIVE_HOST_ID}" /ve /t REG_SZ /d "${manifestPath}" /f`, {
          stdio: "ignore",
        });
      } catch {
        /* registry may be restricted; non-fatal */
      }
    }
    try {
      execSync(
        `reg add "HKCU\\SOFTWARE\\Mozilla\\NativeMessagingHosts\\${NATIVE_HOST_ID}" /ve /t REG_SZ /d "${firefoxPath}" /f`,
        { stdio: "ignore" }
      );
    } catch {}
    return;
  }

  // macOS / Linux: copy manifests into each browser's profile directory
  const dirs = browserManifestDirs();
  for (const dir of dirs.chrome) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(manifestPath, path.join(dir, NATIVE_HOST_ID + ".json"));
    } catch {}
  }
  for (const dir of dirs.firefox) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(firefoxPath, path.join(dir, NATIVE_HOST_ID + ".json"));
    } catch {}
  }
  try {
    fs.chmodSync(launcher, 0o755);
  } catch {}
}

/** Folder handed to chrome://extensions → "Load unpacked". */
export function extensionDir(rootDir: string): string {
  return path.join(rootDir, "extension");
}
