import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("gdm", {
  listTasks: () => ipcRenderer.invoke("tasks:list"),
  addTask: (url: string, saveDir?: string) => ipcRenderer.invoke("tasks:add", url, saveDir),
  pause: (id: string) => ipcRenderer.invoke("tasks:pause", id),
  resume: (id: string) => ipcRenderer.invoke("tasks:resume", id),
  remove: (id: string) => ipcRenderer.invoke("tasks:remove", id),
  openFile: (p: string) => ipcRenderer.invoke("tasks:openFile", p),
  openFolder: (p: string) => ipcRenderer.invoke("tasks:openFolder", p),
  appInfo: () => ipcRenderer.invoke("app:info"),
  pickFolder: () => ipcRenderer.invoke("dialog:pickFolder"),
  getSettings: () => ipcRenderer.invoke("settings:get"),
  setSettings: (patch: unknown) => ipcRenderer.invoke("settings:set", patch),
  integrationStatus: () =>
    Promise.all([
      ipcRenderer.invoke("integration:hostRegistered"),
      ipcRenderer.invoke("integration:bridgeUp"),
      ipcRenderer.invoke("integration:detectBrowsers"),
      ipcRenderer.invoke("integration:storeUrl"),
    ]).then(([host, bridge, browsers, storeUrl]) => ({ host, bridge, browsers, storeUrl })),
  registerHost: () => ipcRenderer.invoke("integration:registerHost"),
  openExternal: (url: string) => ipcRenderer.invoke("integration:openExternal", url),
  onIntegration: (cb: () => void) => ipcRenderer.on("ui:integration", () => cb()),
  onUpdate: (cb: (t: unknown) => void) => ipcRenderer.on("task:update", (_e, t) => cb(t)),
  onCompleted: (cb: (t: unknown) => void) => ipcRenderer.on("task:completed", (_e, t) => cb(t)),
  onAddUrl: (cb: () => void) => ipcRenderer.on("ui:addurl", () => cb()),
  onScheduler: (cb: () => void) => ipcRenderer.on("ui:scheduler", () => cb()),
  onNotice: (cb: (n: unknown) => void) => ipcRenderer.on("ui:notice", (_e, n) => cb(n)),
  onSettingsUpdate: (cb: (s: unknown) => void) => ipcRenderer.on("settings:update", (_e, s) => cb(s)),
});
