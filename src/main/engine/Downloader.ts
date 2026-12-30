/**
 * GDM segmented download engine.
 *
 * Behavior modeled on IDM's public documentation (dynamic file segmentation,
 * in-half division rule, connection reuse, crash-safe checkpoints) — original
 * implementation, no third-party code.
 */
import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { EventEmitter } from "events";
import http from "http";
import https from "https";
import { URL } from "url";

export interface Segment {
  start: number; // absolute file offset
  end: number; // exclusive end offset
  downloaded: number; // bytes fetched within this segment
}

export type TaskStatus =
  | "connecting"
  | "downloading"
  | "paused"
  | "completed"
  | "error"
  | "queued";

/**
 * Filename a server asked for via Content-Disposition. Download endpoints like
 * GitHub release assets redirect to opaque object-store URLs (signed query,
 * UUID basename), so this header is the only place the real name survives.
 * Handles RFC 5987 `filename*=UTF-8''...` and the plain/quoted form.
 */
export function nameFromDisposition(cd?: string): string | undefined {
  if (!cd) return undefined;
  const star = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(cd);
  if (star) {
    const raw = star[2].trim().replace(/^"|"$/g, "");
    try {
      const decoded = decodeURIComponent(raw);
      if (decoded.trim()) return decoded.trim();
    } catch {
      if (raw) return raw;
    }
  }
  const plain = /filename\s*=\s*("([^"]*)"|([^;]+))/i.exec(cd);
  if (plain) {
    const name = (plain[2] ?? plain[3] ?? "").trim();
    if (name) return name;
  }
  return undefined;
}

export interface TaskOptions {
  url: string;
  /** the pre-redirect source URL (huggingface.co/.../resolve/...): kept so a
   *  403 from an expired signed CDN URL can be re-resolved at any time,
   *  including after a restart or pause/resume */
  sourceUrl?: string;
  filePath: string; // final destination
  tempPath: string; // sparse part file
  connections?: number;
  headers?: Record<string, string>;
  maxBytesPerSecond?: number; // 0 = unlimited
  /** shared virtual-time limiter clock (TaskManager passes one for all tasks,
   *  so a global speed limit stays global across concurrent downloads) */
  limiter?: { nextAt: number };
  /** probe() result from the queue (avoids a second round trip before start) */
  probed?: { size: number; resumable: boolean; finalUrl: string; fileName?: string };
}

export interface TaskState {
  id: string;
  url: string;
  /** pre-redirect original URL — survives restarts so signed CDN URLs can
   *  always be re-resolved (see refreshSignedUrl) */
  sourceUrl?: string;
  filePath: string;
  tempPath: string;
  fileName: string;
  status: TaskStatus;
  fileSize: number; // 0 = unknown
  resumable: boolean;
  segments: Segment[];
  totalDownloaded: number;
  error?: string;
  speedBps: number;
  createdAt: number;
  completedAt?: number;
  category?: string;
}

const MIN_SPLIT = 1 << 20; // 1 MB minimum segment to split
// persist positions several times per minute (GDM_CHECKPOINT_MS speeds up tests)
const CHECKPOINT_MS = Number(process.env.GDM_CHECKPOINT_MS || process.env.GDM_CHECKPOINT_MS || 10_000);
const RETRIES = 8;
const RETRY_DELAY_MS = 1500;
const STALL_TIMEOUT_MS = 10_000; // no data for 10s -> destroy request and re-issue
// (6s was too aggressive on high-latency links: a slow TLS handshake or a
// congested trans-continental hop can legitimately exceed it)

type Seg = {
  index: string;
  file: fs.promises.FileHandle | null;
  state: TaskState;
  opts: TaskOptions;
  events: EventEmitter;
  workers: Set<{ aborted: boolean }>;
  checkpointTimer: NodeJS.Timeout | null;
  limiter: { nextAt: number };
  aborted: boolean;
  wakeScheduled: boolean;
  /** pooled keep-alive sockets, reused across range requests */
  agents: { http: http.Agent; https: https.Agent } | null;
};

function httpGet(
  url: string,
  headers: Record<string, string>,
  sink: (res: http.IncomingMessage) => void,
  onError: (e: Error) => void,
  onHeaders?: (res: http.IncomingMessage) => boolean,
  agent?: http.Agent | false
) {
  const u = new URL(url);
  const mod = u.protocol === "https:" ? https : http;
  const req = mod.get(
    u,
    {
      headers: {
        "User-Agent": headers["User-Agent"] || "Mozilla/5.0 (Windows NT 10.0; Win64; x64) GDM/0.1",
        ...headers,
      },
      // keep-alive agent by default: re-issuing a range request reuses the warm
      // TCP+TLS connection instead of paying a fresh handshake every time
      // (a mid-stream destroy closes only that request's own socket — a pooled
      // free socket never has an in-flight response, so reuse is safe).
      agent: agent === undefined ? false : agent,
    },
    (res) => {
      // When the caller wants to inspect headers (probe, segment workers) it
      // handles redirects itself — calling sink() here would swallow the 3xx
      // and leave the caller waiting forever.
      if (onHeaders) {
        if (!onHeaders(res)) {
          res.resume();
          return;
        }
        sink(res);
        return;
      }
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        sink(res);
        return;
      }
      sink(res);
    }
  );
  req.on("error", onError);
  req.on("socket", (s: any) => {
    // small packets (TLS handshake tail, range-request headers) must not wait
    // for Nagle's algorithm on high-latency links
    s.setNoDelay?.(true);
    if (process.env.PHOTON_DEBUG) {
      s.on("close", (e: any) => console.error("[dbg] socket close", e));
      s.on("timeout", () => console.error("[dbg] socket TIMEOUT"));
    }
  });
  return req;
}

export class SegmentedDownloader extends EventEmitter {
  private seg: Seg;

  constructor(public state: TaskState, private opts: TaskOptions) {
    super();
    // The URL a download STARTED from (e.g. huggingface.co/.../resolve/...)
    // usually redirects to a signed CDN URL that expires. Keep the original
    // so a 403 late in a huge download can re-resolve a fresh one. It comes
    // from state.sourceUrl so it survives restarts and pause/resume.
    this.originalUrl = opts.sourceUrl || opts.url;
    this.seg = {
      index: state.id,
      file: null,
      state,
      opts,
      events: this,
      workers: new Set(),
      checkpointTimer: null,
      limiter: opts.limiter || { nextAt: Date.now() },
      aborted: false,
      wakeScheduled: false,
      agents: null,
    };
  }

  /** Probe the server: size, accept-ranges, final URL after redirects, filename. */
  async probe(startUrl?: string): Promise<{ size: number; resumable: boolean; finalUrl: string; fileName?: string }> {
    return new Promise((resolve, reject) => {
      let redirects = 0;
      const attempt = (url: string) => {
        if (redirects > 5) return reject(new Error("Too many redirects"));
        httpGet(
          url,
          { ...this.opts.headers, Range: "bytes=0-0" },
          () => {},
          (e) => reject(e),
          (res) => {
            if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
              redirects++;
              res.resume();
              attempt(new URL(res.headers.location as string, url).toString());
              return false;
            }
            const code = res.statusCode || 0;
            const acceptRanges = (res.headers["accept-ranges"] || "").includes("bytes");
            const cr = res.headers["content-range"];
            const size = cr
              ? parseInt(String(cr).split("/")[1] || "0", 10)
              : parseInt(res.headers["content-length"] || "0", 10);
            const fileName = nameFromDisposition(res.headers["content-disposition"] as string | undefined);
            res.resume();
            if (code === 206) {
              resolve({ size, resumable: true, finalUrl: url, fileName });
            } else if (code === 200) {
              // server ignored Range: download whole file single stream
              resolve({ size, resumable: acceptRanges, finalUrl: url, fileName });
            } else {
              reject(new Error(`HTTP ${code} ${res.statusMessage || ""}`));
            }
            return false;
          }
        );
      };
      attempt(startUrl || this.opts.url);
    });
  }

  async start(): Promise<void> {
    const dbg = process.env.PHOTON_DEBUG ? (m: string) => console.error("[dbg:start] " + m) : () => {};
    const st = this.state;
    st.status = "connecting";
    this.emit("update", st);
    dbg("probing...");
    // A takeover source may be an already-signed CDN URL: if it redirects,
    // remember WHERE it came from so expiry can always be re-resolved.
    await this.ensureResolvableSource();
    const info = this.opts.probed ?? (await this.probe());
    dbg(`probe done size=${info.size} resumable=${info.resumable}`);
    st.resumable = info.resumable;
    st.fileSize = info.size;
    (this.seg.opts as TaskOptions & { url: string }).url = info.finalUrl;

    dbg("mkdir+open...");
    await fsp.mkdir(path.dirname(this.opts.tempPath), { recursive: true });
    await fsp.mkdir(path.dirname(this.opts.filePath), { recursive: true });

    if (!this.seg.file) {
      const exists = fs.existsSync(this.opts.tempPath);
      this.seg.file = await fsp.open(this.opts.tempPath, exists ? "r+" : "w+");
    }
    // Pre-allocate so segments can write at offsets
    if (st.fileSize > 0) {
      const cur = (await this.seg.file.stat()).size;
      if (cur < st.fileSize) await this.seg.file.truncate(st.fileSize);
    }

    if (st.segments.length === 0) {
      st.segments = [{ start: 0, end: st.fileSize || Number.MAX_SAFE_INTEGER, downloaded: 0 }];
    }
    st.status = "downloading";
    this.startCheckpoint();
    this.emit("update", st);

    const n = st.resumable ? Math.max(1, this.opts.connections ?? 8) : 1;
    dbg(`spawning up to ${n} workers`);
    this.scheduleWake();
    dbg("start() complete");
  }

  private startCheckpoint() {
    if (this.seg.checkpointTimer) return;
    this.seg.checkpointTimer = setInterval(() => {
      try {
        fs.writeFileSync(
          this.opts.tempPath + ".gdm.json",
          JSON.stringify(this.state, null, 2)
        );
      } catch {
        /* transient */
      }
    }, CHECKPOINT_MS);
  }

  /** Dynamic segmentation: take an unclaimed segment, or split the largest in half. */
  private claimSegment(worker: { aborted: boolean }): Segment | null {
    const st = this.state;
    if (!st.resumable) {
      // single stream: one segment, and only while it still needs bytes
      const s = st.segments[0];
      return s && s.end - s.start > s.downloaded ? s : null;
    }

    const claimed = this.claimedSegments();
    // 1. reuse: an unclaimed, unfinished segment
    const free = st.segments.find(
      (s) => s.downloaded < s.end - s.start && !claimed.has(s)
    );
    if (free) return free;

    // 2. in-half division of the largest segment (never leave a sliver)
    const largest = st.segments
      .filter((s) => s.end - s.start - s.downloaded > 2 * MIN_SPLIT)
      .sort((a, b) => b.end - b.start - (a.end - a.start))[0];
    if (!largest) return null;

    const left = largest.end - largest.start - largest.downloaded;
    const mid = largest.start + largest.downloaded + Math.floor(left / 2);
    if (mid <= largest.start + largest.downloaded || mid >= largest.end) return null;
    const right: Segment = { start: mid, end: largest.end, downloaded: 0 };
    largest.end = mid;
    st.segments.push(right);
    this.emit("update", st);
    return right;
  }

  private claimedSegments(): Set<Segment> {
    // Segments currently owned by live workers are tracked via association map
    return new Set([...this.seg.workers].map((w) => (w as any).segment).filter(Boolean));
  }

  private spawnWorker() {
    if (this.seg.aborted) return;
    const worker: any = { aborted: false, segment: null as Segment | null };
    this.seg.workers.add(worker);
    const done = () => {
      this.seg.workers.delete(worker);
      // Connection reuse: the freed slot may pick up remaining work, but the
      // next spawn must happen on a macrotask — chaining promise callbacks
      // here starves the event loop (timers and I/O polling never run).
      this.scheduleWake();
    };
    this.workerLoop(worker).then(done, done);
  }

  /**
   * Coalesce worker start/restart decisions onto a macrotask.
   * Never spawn from a promise continuation directly: a worker that finds no
   * claimable work would exit and immediately respawn forever inside the
   * microtask queue, freezing timers, sockets and the UI.
   */
  private scheduleWake() {
    if (this.seg.wakeScheduled) return;
    this.seg.wakeScheduled = true;
    setTimeout(() => {
      this.seg.wakeScheduled = false;
      this.pump();
    }, 0);
  }

  /** True when some segment is unfinished and either unowned or big enough to split. */
  private hasClaimableWork(): boolean {
    const claimed = this.claimedSegments();
    return this.state.segments.some((s) => {
      const left = s.end - s.start - s.downloaded;
      return left > 0 && (!claimed.has(s) || left > 2 * MIN_SPLIT);
    });
  }

  private pump() {
    const st = this.state;
    if (this.seg.aborted || st.status !== "downloading") return;
    const desired = st.resumable ? Math.max(1, this.opts.connections ?? 8) : 1;
    let guard = 0;
    while (
      this.seg.workers.size < desired &&
      this.hasClaimableWork() &&
      guard++ < desired
    ) {
      this.spawnWorker();
    }
    const unfinished = st.segments.some((s) => s.end - s.start > s.downloaded);
    if (!unfinished && this.seg.workers.size === 0) void this.maybeComplete();
  }

  private async workerLoop(worker: { aborted: boolean; segment: Segment | null }): Promise<void> {
    while (!worker.aborted && !this.seg.aborted && this.state.status === "downloading") {
      const segment = this.claimSegment(worker);
      if (!segment) {
        await this.maybeComplete();
        return;
      }
      worker.segment = segment;
      try {
        await this.downloadSegment(segment, worker);
      } catch (e: any) {
        if (worker.aborted || this.seg.aborted) return;
        // error recovery: rewind segment progress, retry
        this.state.totalDownloaded -= segment.downloaded;
        segment.downloaded = 0;
        this.state.error = String(e?.message || e);
        this.emit("update", this.state);
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
      } finally {
        worker.segment = null;
      }
    }
  }

  private originalUrl = "";
  private lastSignedRefresh = 0;

  /**
   * The original URL redirected to a signed, expiring CDN URL (HuggingFace,
   * S3-style links). A 403 late in a multi-GB download means the signature
   * expired, not that the server is gone: follow the ORIGINAL URL's redirect
   * chain again for a fresh signature and keep going. Throttled so parallel
   * workers don't stampede the origin.
   */
  private async refreshSignedUrl(): Promise<void> {
    if (!this.originalUrl || Date.now() - this.lastSignedRefresh < 30_000) return;
    this.lastSignedRefresh = Date.now();
    // the stored source may itself turn out to be a signed URL (takeover):
    // each refresh first walks one redirect level back if needed
    await this.ensureResolvableSource();
    try {
      const info = await this.probe(this.originalUrl);
      if (info.finalUrl) {
        (this.seg.opts as { url: string }).url = info.finalUrl;
        // persist the fresh signed URL so a later restart/resume starts warm
        this.state.url = info.finalUrl;
      }
      if (process.env.PHOTON_DEBUG) console.error("[dbg] signed URL refreshed");
    } catch {
      /* origin unreachable right now: the retry loop keeps trying */
    }
  }

  /**
   * A takeover download can arrive with an ALREADY-REDIRECTED signed URL
   * (Chrome resolves huggingface.co/.../resolve/... to a signed CDN link).
   * If that URL itself redirects to a different host, it is not the stable
   * origin: follow it once and store the redirect source as the real
   * originalUrl so expired signatures can be re-resolved forever.
   */
  private async ensureResolvableSource(): Promise<void> {
    const src = this.originalUrl;
    if (!src) return;
    // already a stable origin (huggingface.co/.../resolve/..., a GitHub
    // release, any non-signed link): nothing to fix
    if (!/Expires=|Signature=|Key-Pair-Id=|X-Amz-/i.test(src)) return;
    try {
      const head = await new Promise<string>((resolve) => {
        let redirects = 0;
        const walk = (url: string) => {
          if (redirects > 5) return resolve(url);
          httpGet(
            url,
            { ...(this.opts.headers || {}), Range: "bytes=0-0" },
            () => {},
            () => resolve(url),
            (res) => {
              if (res.statusCode! >= 300 && res.statusCode! < 400 && res.headers.location) {
                redirects++;
                res.resume();
                walk(new URL(res.headers.location as string, url).toString());
                return false;
              }
              res.resume();
              resolve(url);
              return false;
            }
          );
        };
        walk(src);
      });
      if (head !== src) this.originalUrl = head;
    } catch {
      /* keep the current source; the retry loop keeps the download alive */
    }
  }

  private async downloadSegment(segment: Segment, worker: { aborted: boolean }): Promise<void> {
    const st = this.state;
    for (let attempt = 0; attempt < RETRIES; attempt++) {
      if (worker.aborted || this.seg.aborted) return;
      const from = segment.start + segment.downloaded;
      const to = segment.end - 1;
      const isWhole = st.fileSize === 0 && st.segments.length === 1;
      const rangeHeader: Record<string, string> = isWhole || st.resumable === false
        ? {}
        : { Range: to === Number.MAX_SAFE_INTEGER - 1 ? `bytes=${from}-` : `bytes=${from}-${to}` };
      const wholeStream = !("Range" in rangeHeader);
      // Exhausted retries with work still left: surface WHY instead of
      // failing silently — but do NOT flip the whole task to error here:
      // other workers are usually still healthy and a respawned worker will
      // re-claim this segment (and heal an expired URL) on its next attempt.
      if (attempt === RETRIES - 1) {
        st.error = `segment ${segment.start}-${segment.end} failed after ${RETRIES} retries — still retrying in background`;
        this.emit("update", st);
      }
      // per-request, per-worker: must never be shared between workers, or one
      // worker's clean EOF would truncate another worker's segment
      let naturalEnd = false;
      let closedEarly = false;
      // Pause the socket only when a speed limit is active (needed for exact
      // pacing). Without a limit the unthrottled path must stay lock-free:
      // pausing every chunk costs a round trip each and halves throughput.
      // Read LIVE each chunk: the user can change the limit mid-download and
      // the very next chunk adapts — no restart, no closed-file race.
      const flowControl = () => (this.opts.maxBytesPerSecond || 0) > 0;

      const ok = await new Promise<boolean>((resolve) => {
        let settled = false;
        let writing = false;
        const settle = (v: boolean) => { if (!settled) { settled = true; clearTimeout(stallTimer); resolve(v); } };
        // inactivity watchdog: no chunk for STALL_TIMEOUT_MS -> destroy & retry
        let stallTimer: NodeJS.Timeout | undefined;
        let currentReq: http.ClientRequest | null = null;
        const stallMs = this.opts.maxBytesPerSecond
          ? Math.max(STALL_TIMEOUT_MS, Math.ceil((262144 / this.opts.maxBytesPerSecond) * 1000))
          : STALL_TIMEOUT_MS;
        const armStall = (req: http.ClientRequest) => {
          clearTimeout(stallTimer);
          stallTimer = setTimeout(() => {
            if (!settled) {
              if (process.env.PHOTON_DEBUG) console.error("[dbg] STALL timeout seg", segment.start, "+", segment.downloaded);
              req.destroy();
              settle(false);
            }
          }, stallMs);
        };
        let redirects = 0;
        const attempt = (url: string) => {
          if (redirects > 5) { settle(false); return; }
          currentReq = httpGet(
            url,
            { ...(this.opts.headers || {}), ...rangeHeader },
            (res) => res.resume(),
            () => settle(false),
            (res) => {
              if (res.statusCode! >= 300 && res.statusCode! < 400 && res.headers.location) {
                redirects++;
                attempt(new URL(res.headers.location as string, url).toString());
                return false;
              }
              if (res.statusCode! >= 400) {
                res.resume();
                if (res.statusCode === 403 || res.statusCode === 401) {
                  // expired signed URL: re-resolve from the original link,
                  // THEN let the retry loop re-read the fresh URL
                  void this.refreshSignedUrl().then(() => settle(false));
                  return false;
                }
                settle(false);
                return false;
              }
              res.on("data", (chunk: Buffer) => {
                if (settled) return;
                // Backpressure: exactly one chunk in flight per request. Without
                // this, throttle() queues writes while the socket keeps reading
                // and the segment position drifts out of order.
                writing = true;
                if (flowControl()) { res.pause(); clearTimeout(stallTimer); }
                if (worker.aborted || this.seg.aborted) { res.destroy(); settle(false); return; }
                if (process.env.PHOTON_DEBUG) console.error("[dbg] chunk", chunk.length, "seg", segment.start, "+", segment.downloaded);
                this.throttle(chunk.length).then(() => {
                  if (settled) return;
                  // pause() may have aborted us while this chunk waited on the
                  // limiter: drop it, never write to a closed/stale file
                  if (worker.aborted || this.seg.aborted) { res.destroy(); settle(false); return; }
                  // Stop at the CURRENT segment end: other workers may have
                  // split this segment while our request was in flight. Write
                  // only up to the boundary, discard the overflow.
                  const remaining = segment.end - (segment.start + segment.downloaded);
                  if (remaining <= 0) {
                    res.destroy();
                    settle(true);
                    return;
                  }
                  const take = Math.min(chunk.length, remaining);
                  const piece = take === chunk.length ? chunk : chunk.subarray(0, take);
                  if (!this.seg.file) { settle(false); return; }
                  try {
                    fs.writeSync(this.seg.file.fd, piece, 0, piece.length, segment.start + segment.downloaded);
                  } catch (e: any) {
                    this.state.error = String(e?.message || e);
                    res.destroy();
                    settle(false);
                    return;
                  }
                  segment.downloaded += piece.length;
                  st.totalDownloaded += piece.length;
                  this.tick(piece.length);
                  writing = false;
                  // re-arm inactivity watchdog
                  clearTimeout(stallTimer);
                  if (currentReq && !naturalEnd) armStall(currentReq);
                  if (closedEarly) { settle(false); return; }
                  if (segment.start + segment.downloaded >= segment.end || naturalEnd) {
                    res.destroy();
                    settle(true);
                    return;
                  }
                  // ALWAYS resume: the limit may have been lifted while this
                  // chunk waited on the limiter — gating on flowControl() here
                  // would leave a paused socket parked forever (stall + retry).
                  // resuming a stream that was never paused is a no-op.
                  res.resume();
                }, () => { res.destroy(); settle(false); });
              });
              res.on("end", () => {
                if (process.env.PHOTON_DEBUG) console.error("[dbg] res end seg", segment.start, "+", segment.downloaded);
                naturalEnd = true;
                // the trailing chunk may still be queued behind the limiter:
                // settle only after it is written, or its bytes are lost
                if (!writing) settle(true);
              });
              res.on("error", (e) => { if (process.env.PHOTON_DEBUG) console.error("[dbg] res error", (e as Error).message); settle(false); });
              res.on("aborted", () => { if (process.env.PHOTON_DEBUG) console.error("[dbg] res ABORTED seg", segment.start); settle(false); });
              res.on("close", () => {
                if (process.env.PHOTON_DEBUG && !res.complete) console.error("[dbg] res close INCOMPLETE seg", segment.start, "+", segment.downloaded);
                // a destroyed response never emits "end": flush the promise
                if (!res.complete) { closedEarly = true; if (!writing) settle(true); }
              });
              return true;
            },
            this.getAgents()[url.startsWith("https:") ? "https" : "http"]
          );
          if (currentReq) armStall(currentReq);
        };
        attempt((this.opts as any).url);
      });

      if (ok) {
        if (segment.start + segment.downloaded >= segment.end) break; // segment done
        if (naturalEnd && wholeStream) {
          // Clean EOF on a single-stream request (unknown size or a server
          // that ignores Range): this segment really is finished.
          segment.downloaded = Math.min(segment.downloaded, segment.end - segment.start);
          segment.end = segment.start + segment.downloaded;
          if (st.fileSize === 0) st.fileSize = st.totalDownloaded;
          this.emit("update", st);
          break;
        }
        // Boundary reached by another worker splitting us, or a short body on
        // an explicit range: loop to re-request from the new position.
      } else {
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS * Math.min(attempt + 1, 5)));
      }
    }
  }

  /** Speed limiter + periodic progress/emit. */
  private lastEmit = 0;
  private windowStart = Date.now();
  private windowBytes = 0;
  private tick(bytes = 0) {
    const now = Date.now();
    this.windowBytes += bytes;
    if (now - this.lastEmit > 250) {
      const dt = Math.max(now - this.windowStart, 1);
      this.state.speedBps = Math.round((this.state.totalDownloaded - (this.lastSnapshotBytes ?? 0)) / (dt / 1000));
      if (this.state.speedBps < 0) this.state.speedBps = 0;
      this.lastSnapshotBytes = this.state.totalDownloaded;
      this.windowStart = now;
      this.lastEmit = now;
      this.emit("update", this.state);
    }
  }
  private lastSnapshotBytes: number | null = null;

  /** Live speed-limit change: takes effect on the next chunk, no restart. */
  setSpeedLimit(bps: number): void {
    const v = Math.max(0, Math.floor(bps || 0));
    if ((this.opts.maxBytesPerSecond || 0) > 0 === v > 0) {
      this.opts.maxBytesPerSecond = v;
    } else {
      // crossing the limited/unlimited boundary: reset the virtual-time line
      this.opts.maxBytesPerSecond = v;
      this.seg.limiter.nextAt = 0;
    }
  }

  /**
   * Pooled keep-alive sockets shared by all this download's range requests.
   * Re-issuing a request reuses a warm TCP+TLS connection instead of paying a
   * fresh handshake — on high-latency links that is seconds saved per
   * segment boundary. Sockets are per-origin inside the Agent, so redirects
   * to another host just pool separately.
   */
  private getAgents(): { http: http.Agent; https: https.Agent } {
    if (!this.seg.agents) {
      const o = {
        keepAlive: true,
        keepAliveMsecs: 30_000,
        maxSockets: Math.max(16, (this.opts.connections ?? 8) * 2),
      };
      this.seg.agents = { http: new http.Agent(o), https: new https.Agent(o) };
    }
    return this.seg.agents;
  }

  /** Close pooled idle sockets so nothing is left hanging after the task ends. */
  private disposeAgents(): void {
    try { this.seg.agents?.http.destroy(); } catch {}
    try { this.seg.agents?.https.destroy(); } catch {}
    this.seg.agents = null;
  }

  private async throttle(n: number): Promise<void> {
    const max = this.opts.maxBytesPerSecond || 0;
    if (!max) return; // unlimited: never touch the hot path
    // Virtual-time scheduler: every chunk reserves its own slot on a shared
    // timeline, so TOTAL throughput is exactly `max` no matter how many
    // connections are active (token buckets overshoot under concurrency).
    const lim = this.seg.limiter;
    const now = Date.now();
    const startAt = Math.max(now, lim.nextAt);
    lim.nextAt = startAt + (n / max) * 1000;
    const wait = startAt - now;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }

  private async maybeComplete(): Promise<void> {
    const st = this.state;
    if (this.seg.aborted || st.status !== "downloading") return;
    // Any remaining byte means another worker (or a retry) is still on it.
    if (st.segments.some((s) => s.end - s.start > s.downloaded)) return;

    // Verify real coverage before declaring success: contiguous, complete and
    // (when the size is known) byte-for-byte the whole file. A partial file
    // must never be renamed to the final name.
    const ordered = [...st.segments].sort((a, b) => a.start - b.start);
    let covered = 0;
    let cursor = 0;
    for (const s of ordered) {
      if (s.start !== cursor) { st.error = `gap at ${cursor}`; this.emit("update", st); return; }
      if (s.end <= s.start) { st.error = `empty segment at ${s.start}`; this.emit("update", st); return; }
      covered += s.end - s.start;
      cursor = s.end;
    }
    if (st.fileSize > 0 && covered < st.fileSize) {
      st.error = `incomplete ${covered}/${st.fileSize}`;
      this.emit("update", st);
      return;
    }

    st.status = "completed";
    st.completedAt = Date.now();
    st.speedBps = 0;
    if (this.seg.checkpointTimer) clearInterval(this.seg.checkpointTimer);
    this.seg.checkpointTimer = null;
    await this.seg.file?.close();
    this.seg.file = null;
    this.disposeAgents();
    // assemble: the temp sparse file IS the final file
    try {
      await fsp.unlink(st.filePath);
    } catch {}
    await fsp.rename(st.tempPath, st.filePath);
    try { fs.unlinkSync(this.opts.tempPath + ".gdm.json"); } catch {}
    this.emit("update", st);
    this.emit("completed", st);
  }

  async pause(): Promise<void> {
    if (this.state.status !== "downloading" && this.state.status !== "connecting") return;
    this.seg.aborted = true;
    for (const w of this.seg.workers) w.aborted = true;
    this.state.status = "paused";
    if (this.seg.checkpointTimer) clearInterval(this.seg.checkpointTimer);
    this.seg.checkpointTimer = null;
    try { fs.writeFileSync(this.opts.tempPath + ".gdm.json", JSON.stringify(this.state, null, 2)); } catch {}
    await this.seg.file?.close().catch(() => {});
    this.seg.file = null;
    this.disposeAgents();
    this.emit("update", this.state);
  }

  /** Resume from persisted state (crash-safe: segments restored from checkpoint). */
  static resumeFrom(state: TaskState, opts: TaskOptions): SegmentedDownloader {
    state.status = "queued";
    state.speedBps = 0;
    return new SegmentedDownloader(state, opts);
  }
}
