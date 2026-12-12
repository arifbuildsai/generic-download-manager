/**
 * Generic Download Manager (GDM) — main process.
 *
 * One binary serves two roles:
 *  - normal GUI download manager
 *  - browser native messaging host when started with `--native-host`
 */
import { app, BrowserWindow, ipcMain, dialog, shell, Menu, Tray, nativeImage } from "electron";
import path from "path";
import { TaskManager } from "./engine/TaskManager";
import {
  startBridge,
  registerNativeHost,
  extensionIdFromManifest,
  nativeHostRegistered,
  IncomingDownload,
  BRIDGE_PORT,
  NATIVE_HOST_ID,
} from "./nativeMessaging";
import { detectBrowsers, STORE_URL } from "./browserIntegration";
import { runNativeHost } from "./nativeHost";
import { CATEGORIES } from "./categories";
import { Scheduler } from "./scheduler";
import { SettingsStore } from "./settings";
import fs from "fs";

const NATIVE_HOST_MODE = process.argv.includes("--native-host");

let win: BrowserWindow | null = null;
let tm: TaskManager;
let settings: SettingsStore;
let scheduler: Scheduler;
/** true while quitting for real, so the close-to-tray handler steps aside */
let isQuitting = false;
let tray: Tray | null = null;

const appDir = __dirname; // dist/main (dev) or app.asar/dist/main (packaged)
// In a packaged app the extension + native host live in resources/ (extraResources)
const rootDir = app.isPackaged ? process.resourcesPath : path.join(__dirname, "..", "..");
const extensionManifest = path.join(rootDir, "extension", "manifest.json");
const extensionId = extensionIdFromManifest(extensionManifest);
const userData = app.getPath("userData");
const downloadDir = path.join(app.getPath("downloads"), "GDM");
const tempDir = path.join(userData, "tasks");
function createWindow() {
  win = new BrowserWindow({
    width: 1080,
    height: 680,
    minWidth: 780,
    title: "Generic Download Manager",
    backgroundColor: "#f7f7f9",
    icon: winIcon(),
    webPreferences: {
      preload: path.join(appDir, "..", "renderer", "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // A download manager keeps running when its window is closed (downloads
  // must continue). Hide to the tray instead of destroying the only window,
  // which used to leave a windowless process that could never be shown again.
  win.on("close", (e) => {
    if (isQuitting) return;
    e.preventDefault();
    win?.hide();
    tray?.displayBalloon?.({
      title: "GDM is still running",
      content: "Downloads continue in the background. Click the tray icon to reopen.",
    });
  });
  win.on("closed", () => {
    win = null;
  });
  win.loadFile(path.join(appDir, "..", "renderer", "index.html"));
}

/** Recreate the window if it is gone, so a second launch always shows the app. */
function ensureWindow(): BrowserWindow {
  if (!win || win.isDestroyed()) createWindow();
  return win!;
}

function showWindow() {
  const w = ensureWindow();
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
}

/** Window/taskbar icon: bundled icon.png next to the app (dev) or in resources (packaged). */
function winIcon(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, "icon.png")
    : path.join(rootDir, "build", "icon.png");
}

function broadcast(channel: string, payload: unknown) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/** Scheduler option: when the window closed and the queue drained, shut the PC down. */
function maybeShutdownWhenDone() {
  const s = settings?.value.schedule;
  if (!s?.enabled || !s.shutdownWhenDone) return;
  if (!tm.hasActive()) {
    broadcast("ui:notice", { text: "Schedule finished — shutting down in 60s (cancel with: shutdown /a)" });
    Scheduler.shutdownPC();
  }
}

/* ------------------------------------------------------------------ */
/* native messaging mode: speak the browser protocol and relay to the  */
/* app bridge (starting the GUI if it is not running yet)              */
/* ------------------------------------------------------------------ */
if (NATIVE_HOST_MODE) {
  app.disableHardwareAcceleration(); // fast, quiet startup
  app.whenReady().then(() => {
    registerNativeHost({
      exePath: process.execPath,
      args: app.isPackaged ? ["--native-host"] : [app.getAppPath(), "--native-host"],
      hostDir: path.join(rootDir, "native-host"),
      extensionId,
    });
    runNativeHost();
  });
} else {
  // Windows: proper taskbar grouping + notifications
  app.setAppUserModelId("com.gdm.app");

  // one download manager per user; a second launch focuses the existing window
  if (!app.requestSingleInstanceLock()) {
    // app.quit() would still fire whenReady in this Electron version, which
    // briefly opened a window and then died (looked like a crash). exit now,
    // before anything starts; the running instance gets "second-instance".
    app.exit(0);
  }
  app.on("second-instance", () => {
    // The window may have been closed to the tray (or destroyed): reopening
    // must always bring the UI back — this is what "app won't open" was.
    showWindow();
  });

  app.on("before-quit", () => {
    isQuitting = true;
  });

  app.whenReady().then(() => {
    tm = new TaskManager({ downloadDir, tempDir, maxConnections: 16 });
    tm.on("update", (st: unknown) => broadcast("task:update", st));
    tm.on("completed", (st: any) => {
      if (win && !win.isDestroyed())
        win.webContents.send("task:completed", { id: st.id, fileName: st.fileName, filePath: st.filePath });
      maybeShutdownWhenDone();
    });

    // settings: speed limit + scheduler, persisted in userData/settings.json
    settings = new SettingsStore(path.join(userData, "settings.json"));
    tm.setSpeedLimit(settings.value.speedLimitBytes);
    scheduler = new Scheduler(
      () => settings.value.schedule,
      () => void tm.resumeAll(), // start of window: wake every paused task
      () => void tm.pauseAll() // end of window: stop everything
    );
    if (settings.value.schedule.enabled) scheduler.run();

    // Same URL handed over twice (the extension retries over native messaging
    // when the HTTP reply is slow) must not create a second identical task.
    const inflight = new Map<string, Promise<unknown>>();
    startBridge(async (d: IncomingDownload) => {
      const headers: Record<string, string> = {};
      if (d.userAgent) headers["User-Agent"] = d.userAgent;
      if (d.referer) headers.Referer = d.referer;
      if (d.cookies) headers.Cookie = d.cookies;
      const key = `${d.url}|${d.fileName || ""}`;
      let job = inflight.get(key);
      if (!job) {
        job = tm.add(d.url, undefined, headers, true, d.fileName);
        inflight.set(
          key,
          job.finally(() => inflight.delete(key))
        );
      }
      await job;
      showWindow();
    }, extensionId);

    registerNativeHost({
      exePath: process.execPath,
      args: app.isPackaged ? ["--native-host"] : [app.getAppPath(), "--native-host"],
      hostDir: path.join(rootDir, "native-host"),
      extensionId,
    });

    // Tray: the window hides here on close, downloads keep running, and there
    // is always a visible way back in (plus an explicit Quit).
    try {
      tray = new Tray(nativeImage.createFromPath(winIcon()));
      tray.setToolTip("Generic Download Manager");
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: "Open GDM", click: () => showWindow() },
          { type: "separator" },
          {
            label: "Quit GDM",
            click: () => {
              isQuitting = true;
              app.quit();
            },
          },
        ])
      );
      tray.on("click", () => showWindow());
      tray.on("double-click", () => showWindow());
    } catch {
      /* tray unsupported in this session: window close still hides */
    }

    createWindow();

    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: "File",
          submenu: [
            {
              label: "Add URL...",
              accelerator: "CmdOrCtrl+N",
              click: () => win?.webContents.send("ui:addurl"),
            },
            { type: "separator" },
            { label: "Exit", role: "quit" },
          ],
        },
        {
          label: "Downloads",
          submenu: [
            {
              label: "Scheduler...",
              accelerator: "CmdOrCtrl+T",
              click: () => win?.webContents.send("ui:scheduler"),
            },
          ],
        },
        {
          label: "Tools",
          submenu: [
            {
              label: "Browser Integration...",
              accelerator: "CmdOrCtrl+B",
              click: () => win?.webContents.send("ui:integration"),
            },
          ],
        },
        {
          label: "Help",
          submenu: [
            { label: `Browser bridge: 127.0.0.1:${BRIDGE_PORT}`, enabled: false },
            { label: `Native host: ${NATIVE_HOST_ID}`, enabled: false },
          ],
        },
      ])
    );
  });

  app.on("window-all-closed", () => {
    // keep running in background like a download manager should
  });

  // macOS: clicking the dock icon reopens the window
  app.on("activate", () => {
    if (!isQuitting) showWindow();
  });
}

/* ---------- IPC ---------- */

ipcMain.handle("tasks:list", () => tm.list());

ipcMain.handle("tasks:add", async (_e, url: string, saveDir?: string) => {
  return tm.add(url, saveDir);
});

ipcMain.handle("tasks:pause", (_e, id: string) => tm.pause(id));
ipcMain.handle("tasks:resume", (_e, id: string) => tm.resume(id));
ipcMain.handle("tasks:remove", (_e, id: string) => tm.remove(id));

ipcMain.handle("tasks:openFile", (_e, filePath: string) => {
  shell.openPath(filePath);
});

ipcMain.handle("tasks:openFolder", (_e, filePath: string) => {
  shell.showItemInFolder(filePath);
});

ipcMain.handle("app:info", () => ({
  downloadDir,
  categories: CATEGORIES,
  bridgePort: BRIDGE_PORT,
  extensionId,
  nativeHostMode: NATIVE_HOST_MODE,
}));

ipcMain.handle("settings:get", () => settings?.value);

ipcMain.handle("settings:set", (_e, patch: Record<string, unknown>) => {
  if (!settings || !tm) return null;
  const next = settings.update(patch);
  if ("speedLimitBytes" in patch) void tm.setSpeedLimit(next.speedLimitBytes);
  // run the scheduler only while a window is enabled; stop its timer otherwise
  if (next.schedule.enabled) scheduler.run();
  else scheduler.stop();
  broadcast("settings:update", next); // keep every window's UI in sync
  return next;
});

ipcMain.handle("dialog:pickFolder", async () => {
  const r = await dialog.showOpenDialog({ properties: ["openDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle("app:writeExtension", () => {
  // path of the unpacked extension for "Load unpacked"
  const dir = path.join(rootDir, "extension");
  return fs.existsSync(dir) ? dir : null;
});

/* ---------- browser integration (setup wizard) ---------- */

/** Is the native host registered with at least one browser? */
ipcMain.handle("integration:hostRegistered", () => nativeHostRegistered());

/** Is the bridge alive (i.e. will the extension find the app)? */
ipcMain.handle("integration:bridgeUp", async () => {
  // Our own bridge answers /ping; ask it to prove the full loop works.
  return await new Promise<boolean>((resolve) => {
    const req = require("http").request(
      { host: "127.0.0.1", port: BRIDGE_PORT, path: "/ping", method: "GET", timeout: 2000 },
      (res: import("http").IncomingMessage) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on("error", () => resolve(false));
    req.on("timeout", () => { req.destroy(); resolve(false); });
    req.end();
  });
});

/** Re-register the native host (Setup wizard "Register host" step). */
ipcMain.handle("integration:registerHost", () => {
  try {
    registerNativeHost({
      exePath: process.execPath,
      args: app.isPackaged ? ["--native-host"] : [app.getAppPath(), "--native-host"],
      hostDir: path.join(rootDir, "native-host"),
      extensionId,
    });
    return { ok: nativeHostRegistered() };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

/** Open a URL in the user's default browser (store page / extension folder guide). */
ipcMain.handle("integration:openExternal", (_e, url: string) => {
  if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
});

/** Which browsers are installed, and which already have the host manifest. */
ipcMain.handle("integration:detectBrowsers", () => detectBrowsers());

/** The Chrome Web Store listing URL (also used by the renderer's "Add to Chrome"). */
ipcMain.handle("integration:storeUrl", () => STORE_URL);
