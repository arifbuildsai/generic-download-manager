/**
 * Browser Integration setup wizard support.
 *
 * Detects installed browsers, reports integration status (native host
 * registered + bridge alive) and opens the Chrome Web Store listing.
 */
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { app, shell } from "electron";

/** Chrome Web Store listing (filled in after store approval). */
export const STORE_URL =
  "https://chromewebstore.google.com/detail/apiilkbdoalijmejedeigpeeaahdfhfd";

export interface DetectedBrowser {
  name: string;
  /** true when the native host manifest is installed for this browser */
  integrated: boolean;
}

/** Does a Windows registry key exist? (exit 0 = exists) */
function regValueExists(key: string): boolean {
  try {
    execFileSync("reg", ["query", key], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return true;
  } catch {
    return false;
  }
}

function detectWindows(): DetectedBrowser[] {
  const out: DetectedBrowser[] = [];
  const browsers: Array<{ name: string; keys: string[] }> = [
    { name: "Google Chrome", keys: ["HKCU\\SOFTWARE\\Google\\Chrome", "HKLM\\SOFTWARE\\Google\\Chrome"] },
    { name: "Microsoft Edge", keys: ["HKCU\\SOFTWARE\\Microsoft\\Edge", "HKLM\\SOFTWARE\\Microsoft\\Edge"] },
    { name: "Brave", keys: ["HKCU\\SOFTWARE\\BraveSoftware\\Brave-Browser", "HKLM\\SOFTWARE\\BraveSoftware\\Brave-Browser"] },
    { name: "Vivaldi", keys: ["HKCU\\SOFTWARE\\Vivaldi", "HKLM\\SOFTWARE\\Vivaldi"] },
    { name: "Opera", keys: ["HKCU\\SOFTWARE\\Opera Software"] },
    { name: "Mozilla Firefox", keys: ["HKCU\\SOFTWARE\\Mozilla\\Mozilla Firefox", "HKLM\\SOFTWARE\\Mozilla\\Mozilla Firefox"] },
  ];
  for (const b of browsers) {
    const hit = b.keys.some((k) => regValueExists(k));
    if (hit) out.push({ name: b.name, integrated: hostManifestExistsWindows(b.name) });
  }
  return out;
}

/** Chrome-family browsers share the NativeMessagingHosts registry layout. */
function hostManifestExistsWindows(name: string): boolean {
  const vendor =
    name === "Google Chrome" ? "Google\\Chrome" :
    name === "Microsoft Edge" ? "Microsoft\\Edge" :
    name === "Brave" ? "BraveSoftware\\Brave-Browser" :
    name === "Vivaldi" ? "Vivaldi" :
    name === "Opera" ? "Opera Software" : null;
  if (!vendor) {
    // Firefox: manifest lives under Mozilla\NativeMessagingHosts
    try {
      execFileSync("reg", ["query", `HKCU\\SOFTWARE\\Mozilla\\NativeMessagingHosts\\com.gdm.host`], { stdio: "ignore" });
      return true;
    } catch { return false; }
  }
  for (const hive of ["HKCU", "HKLM"]) {
    try {
      execFileSync(
        "reg",
        ["query", `${hive}\\SOFTWARE\\${vendor}\\NativeMessagingHosts\\com.gdm.host`],
        { stdio: "ignore" }
      );
      return true;
    } catch { /* next hive */ }
  }
  return false;
}

function detectMac(): DetectedBrowser[] {
  const appsDir = "/Applications";
  const userApps = path.join(app.getPath("home"), "Applications");
  const dirs = [appsDir, userApps];
  const found = (sub: string): boolean =>
    dirs.some((d) => { try { return fs.existsSync(path.join(d, sub)); } catch { return false; } });
  const chromeDir = path.join(app.getPath("home"), "Library/Application Support/Google/Chrome/NativeMessagingHosts");
  const has = (p: string): boolean => { try { return fs.existsSync(p); } catch { return false; } };
  const out: DetectedBrowser[] = [];
  if (found("Google Chrome.app")) out.push({ name: "Google Chrome", integrated: has(path.join(chromeDir, "com.gdm.host.json")) });
  if (found("Microsoft Edge.app")) out.push({ name: "Microsoft Edge", integrated: has(path.join(app.getPath("home"), "Library/Application Support/Microsoft Edge/NativeMessagingHosts/com.gdm.host.json")) });
  if (found("Brave Browser.app")) out.push({ name: "Brave", integrated: has(path.join(app.getPath("home"), "Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts/com.gdm.host.json")) });
  if (found("Vivaldi.app")) out.push({ name: "Vivaldi", integrated: has(path.join(app.getPath("home"), "Library/Application Support/Vivaldi/NativeMessagingHosts/com.gdm.host.json")) });
  if (found("Opera.app")) out.push({ name: "Opera", integrated: has(path.join(app.getPath("home"), "Library/Application Support/com.operasoftware/Opera/NativeMessagingHosts/com.gdm.host.json")) });
  if (found("Firefox.app")) out.push({ name: "Mozilla Firefox", integrated: has(path.join(app.getPath("home"), "Library/Application Support/Mozilla/NativeMessagingHosts/com.gdm.host.json")) });
  return out;
}

function detectLinux(): DetectedBrowser[] {
  const home = app.getPath("home");
  const which = (bin: string): boolean => {
    try {
      execFileSync("which", [bin], { stdio: "ignore" });
      return true;
    } catch { return false; }
  };
  const has = (p: string): boolean => { try { return fs.existsSync(p); } catch { return false; } };
  const chromeBase = path.join(home, ".config/google-chrome/NativeMessagingHosts");
  const out: DetectedBrowser[] = [];
  if (which("google-chrome") || which("google-chrome-stable"))
    out.push({ name: "Google Chrome", integrated: has(path.join(chromeBase, "com.gdm.host.json")) });
  if (which("microsoft-edge") || which("microsoft-edge-stable"))
    out.push({ name: "Microsoft Edge", integrated: has(path.join(home, ".config/microsoft-edge/NativeMessagingHosts/com.gdm.host.json")) });
  if (which("brave-browser"))
    out.push({ name: "Brave", integrated: has(path.join(home, ".config/BraveSoftware/Brave-Browser/NativeMessagingHosts/com.gdm.host.json")) });
  if (which("vivaldi"))
    out.push({ name: "Vivaldi", integrated: has(path.join(home, ".config/vivaldi/NativeMessagingHosts/com.gdm.host.json")) });
  if (which("opera"))
    out.push({ name: "Opera", integrated: has(path.join(home, ".config/opera/NativeMessagingHosts/com.gdm.host.json")) });
  if (which("firefox"))
    out.push({ name: "Mozilla Firefox", integrated: has(path.join(home, ".mozilla/native-messaging-hosts/com.gdm.host.json")) });
  return out;
}

export function detectBrowsers(): DetectedBrowser[] {
  try {
    if (process.platform === "win32") return detectWindows();
    if (process.platform === "darwin") return detectMac();
    return detectLinux();
  } catch {
    return [];
  }
}

/** Open the Chrome Web Store listing in the user's default browser. */
export function openStorePage(): void {
  void shell.openExternal(STORE_URL);
}
