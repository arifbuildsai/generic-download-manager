/**
 * GDM TaskManager — owns all download tasks, persists them, routes files
 * into categories, and exposes an IPC surface to the renderer.
 */
import { EventEmitter } from "events";
import path from "path";
import fsp from "fs/promises";
import fs from "fs";
import crypto from "crypto";
import { SegmentedDownloader, TaskState, TaskOptions } from "./Downloader";
import { categorize } from "../categories";

export interface TaskManagerOptions {
  downloadDir: string; // e.g. C:\\Users\\X\\Downloads\\GDM
  tempDir: string;
  maxConnections: number; // global default (1..32)
}

/**
 * Turn a candidate name into something safe to write on every platform.
 * Returns undefined for names that carry no information (Chrome's
 * "Unconfirmed 123.crdownload" placeholder, empty strings, dot-only names).
 */
export function safeFileName(candidate?: string): string | undefined {
  if (!candidate) return undefined;
  let name = candidate.trim().split(/[\\/]/).pop()?.trim() ?? "";
  if (!name) return undefined;
  // Chrome names a download this way until the server's name is known.
  if (/^Unconfirmed(\s+\d+)?/i.test(name) || /\.crdownload$/i.test(name)) return undefined;
  name = name
    .replace(/[\u0000-\u001f<>:"|?*]/g, "_") // illegal on Windows, unwise elsewhere
    .replace(/[. ]+$/, ""); // Windows drops trailing dots/spaces
  if (!name || name === "." || name === "..") return undefined;
  return name;
}

export class TaskManager extends EventEmitter {
  private tasks = new Map<string, { state: TaskState; dl?: SegmentedDownloader }>();
  private opts: TaskManagerOptions;
  private concurrency = 3; // concurrent active downloads (queue processor)
  private running = 0;
  /** global speed limit (bytes/sec), 0 = unlimited — applied to every task */
  private limitBps = 0;
  /** one virtual-time clock shared by ALL tasks: keeps the global limit global */
  private limiter = { nextAt: Date.now() };

  constructor(opts: TaskManagerOptions) {
    super();
    this.opts = opts;
    fs.mkdirSync(opts.downloadDir, { recursive: true });
    fs.mkdirSync(opts.tempDir, { recursive: true });
    void this.restoreFromDisk();
  }

  /** Change the global speed limit live. The engine reads the limit per chunk,
   *  so running downloads adapt on the next chunk — no restart needed. */
  setSpeedLimit(bps: number): number {
    this.limitBps = Math.max(0, Math.floor(bps || 0));
    for (const t of this.tasks.values()) t.dl?.setSpeedLimit(this.limitBps);
    // reset the shared clock so a newly enabled limit starts pacing immediately
    this.limiter.nextAt = Date.now();
    return this.limitBps;
  }

  get speedLimit() {
    return this.limitBps;
  }

  private stateFile(id: string) {
    return path.join(this.opts.tempDir, id + ".task.json");
  }

  private async restoreFromDisk() {
    let files: string[] = [];
    try {
      files = await fsp.readdir(this.opts.tempDir);
    } catch {
      return;
    }
    for (const f of files.filter((x) => x.endsWith(".task.json"))) {
      try {
        const raw = await fsp.readFile(path.join(this.opts.tempDir, f), "utf8");
        // strip a UTF-8 BOM if present: hand-edited or PowerShell-written
        // state files otherwise fail to parse and silently vanish from the UI
        const st: TaskState = JSON.parse(raw.replace(/^\uFEFF/, ""));
        if (st.status === "downloading" || st.status === "connecting") st.status = "paused";
        this.tasks.set(st.id, { state: st });
        this.emit("update", st);
      } catch {
        /* corrupt checkpoint: skip */
      }
    }
  }

  async add(
    url: string,
    saveDir?: string,
    headers?: Record<string, string>,
    autoStart = true,
    /** browser-suggested filename (from the extension) — beats the URL guess */
    fileNameHint?: string
  ): Promise<TaskState> {
    const id = crypto.randomUUID();
    const dl = new SegmentedDownloader(
      {
        id,
        url,
        filePath: "",
        tempPath: "",
        fileName: "",
        status: "queued",
        fileSize: 0,
        resumable: false,
        segments: [],
        totalDownloaded: 0,
        speedBps: 0,
        createdAt: Date.now(),
      },
      { url, sourceUrl: url, filePath: "", tempPath: "", connections: this.opts.maxConnections, headers }
    );

    // Probe first to learn the filename, then decide destination (like IDM's
    // "Download File Info" dialog — download starts while the user chooses).
    const info = await dl.probe();
    const urlPath = new URL(info.finalUrl).pathname;
    const urlName = decodeURIComponent(path.basename(urlPath)) || "download";
    // Name priority: what the browser saw (Chrome resolves the site's name),
    // then the server's Content-Disposition, then the URL basename. Redirect
    // targets like GitHub's object store end in a UUID, so a URL guess alone
    // silently loses the real name and its extension.
    const fileName =
      safeFileName(fileNameHint) || safeFileName(info.fileName) || urlName;

    const category = categorize(fileName);
    const dir = saveDir || path.join(this.opts.downloadDir, category);
    const filePath = await this.uniquePath(path.join(dir, fileName));
    const tempPath = path.join(this.opts.tempDir, id + ".part");

    const state: TaskState = {
      id,
      url: info.finalUrl,
      // pre-redirect original URL — survives restarts so expired signed CDN
      // URLs can always be re-resolved on resume (HuggingFace etc.)
      sourceUrl: url,
      filePath,
      tempPath,
      fileName,
      status: "queued",
      fileSize: info.size,
      resumable: info.resumable,
      segments: [],
      totalDownloaded: 0,
      speedBps: 0,
      createdAt: Date.now(),
      category,
    };

    const dl2 = new SegmentedDownloader(state, {
      url: info.finalUrl,
      sourceUrl: url,
      filePath,
      tempPath,
      connections: this.opts.maxConnections,
      headers,
      probed: info,
      maxBytesPerSecond: this.limitBps,
      limiter: this.limiter, // one clock for ALL tasks → the limit is truly global
    });
    dl2.on("update", (st: TaskState) => {
      this.persist(st);
      this.emit("update", st);
    });
    dl2.on("completed", (st: TaskState) => {
      this.running--;
      this.persist(st);
      this.emit("completed", st);
      this.emit("update", st);
      this.pump();
    });

    this.tasks.set(id, { state, dl: dl2 });
    this.persist(state);
    this.emit("update", state);

    if (autoStart) this.pump();
    return state;
  }

  private async uniquePath(p: string): Promise<string> {
    let candidate = p;
    let i = 1;
    while (fs.existsSync(candidate)) {
      const dir = path.dirname(p);
      const ext = path.extname(p);
      const base = path.basename(p, ext);
      candidate = path.join(dir, `${base} (${i})${ext}`);
      i++;
    }
    return candidate;
  }

  private pump() {
    while (this.running < this.concurrency) {
      const next = [...this.tasks.values()].find(
        (t) => t.state.status === "queued" && t.dl
      );
      if (!next) return;
      this.running++;
      next.state.status = "connecting";
      next.dl!.start().catch((e) => {
        next.state.status = "error";
        next.state.error = String(e?.message || e);
        this.running--;
        this.emit("update", next.state);
        this.pump();
      });
    }
  }

  async pause(id: string) {
    const t = this.tasks.get(id);
    if (!t?.dl) return;
    if (t.state.status === "downloading" || t.state.status === "connecting") this.running--;
    await t.dl.pause();
    this.pump();
  }

  async resume(id: string) {
    const t = this.tasks.get(id);
    if (!t) return;
    t.state.status = "queued";
    const dl = SegmentedDownloader.resumeFrom(t.state, {
      url: t.state.url,
      sourceUrl: t.state.sourceUrl,
      filePath: t.state.filePath,
      tempPath: t.state.tempPath,
      connections: this.opts.maxConnections,
      maxBytesPerSecond: this.limitBps,
      limiter: this.limiter, // stay on the shared global clock
    });
    dl.on("update", (st: TaskState) => {
      this.persist(st);
      this.emit("update", st);
    });
    dl.on("completed", (st: TaskState) => {
      this.running--;
      this.persist(st);
      this.emit("completed", st);
      this.emit("update", st);
      this.pump();
    });
    t.dl = dl;
    this.emit("update", t.state);
    this.pump();
  }

  async remove(id: string) {
    const t = this.tasks.get(id);
    if (!t) return;
    if (t.dl) await t.dl.pause();
    this.tasks.delete(id);
    try { await fsp.unlink(this.stateFile(id)); } catch {}
    this.emit("removed", id);
  }

  list(): TaskState[] {
    return [...this.tasks.values()].map((t) => t.state);
  }

  /** Scheduler "stop window": pause everything that is actively downloading. */
  async pauseAll() {
    for (const [id, t] of this.tasks) {
      if (t.state.status === "downloading" || t.state.status === "connecting") {
        await this.pause(id); // pause() also decrements `running`
      }
    }
  }

  /** Scheduler "start window": queue up everything waiting, queue pump does the rest. */
  async resumeAll() {
    for (const [id, t] of this.tasks) {
      if (t.state.status === "paused" && t.dl) {
        await this.resume(id); // resume() calls pump()
      }
    }
  }

  /** True while any task is queued/connecting/downloading (shutdown-when-done gate). */
  hasActive(): boolean {
    for (const t of this.tasks.values()) {
      const s = t.state.status;
      if (s === "queued" || s === "connecting" || s === "downloading") return true;
    }
    return false;
  }

  private persist(st: TaskState) {
    try {
      if (st.status !== "completed") {
        fs.writeFileSync(this.stateFile(st.id), JSON.stringify(st, null, 2));
      } else {
        try { fs.unlinkSync(this.stateFile(st.id)); } catch {}
      }
    } catch {
      /* transient */
    }
  }

  get downloadDir() {
    return this.opts.downloadDir;
  }
}
