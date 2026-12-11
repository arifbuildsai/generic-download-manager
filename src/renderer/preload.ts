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
  onUpdate: (cb: (t: unknown) => void) => ipcRenderer.on("task:update", (_e, t) => cb(t)),
  onCompleted: (cb: (t: unknown) => void) => ipcRenderer.on("task:completed", (_e, t) => cb(t)),
  onAddUrl: (cb: () => void) => ipcRenderer.on("ui:addurl", () => cb()),
});
