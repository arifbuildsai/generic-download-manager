# Generic Download Manager (GDM)

A fast, segmented, resumable download manager for **Windows, macOS and Linux** —
an original implementation written from scratch in TypeScript on top of Electron,
with a browser extension that takes over downloads from Chrome, Edge and Firefox.

No third-party download-engine code, no bundled binaries from other managers: the
engine, the UI and the browser bridge are all written here.

![GDM — Generic Download Manager banner](build/social-preview.png)

```
┌─────────────┐   native messaging    ┌──────────────────────────────┐
│  Browser    │◄─────────────────────►│  GDM app                     │
│  extension  │   length-prefixed     │  ┌────────────────────────┐  │
└─────────────┘   JSON over stdio     │  │ HTTP bridge 127.0.0.1  │  │
                                      │  │ :46713                 │  │
                                      │  ├────────────────────────┤  │
                                      │  │ segmented engine       │  │
                                      │  │ (dynamic splitting)    │  │
                                      │  └────────────────────────┘  │
                                      └──────────────────────────────┘
```

## Features

- **Dynamic segmentation** — a file starts with N connections and any worker that
  finishes early splits the largest remaining range in half, so throughput stays
  saturated on slow servers and fast local mirrors alike.
- **Really fast** — unlimited by default, 8 connections; on a local server a 12 MB
  file downloads in ~70 ms (≈165 MB/s). No artificial cap unless you set one.
- **Crash-safe resume** — a JSON checkpoint every 10 s records exactly which byte
  ranges are on disk. Kill the app, restart, and it continues from the same
  offsets (verified by SHA-256 in the test suite).
- **Pause / resume** — pause keeps the partial file and its segment map.
- **Browser takeover** — the extension cancels the browser's download only after
  GDM has accepted it, and forwards cookies, referrer and user agent so logins
  keep working. Right-click **Download with GDM** on any link, image or video.
- **Native messaging host** — ships as a compiled relay on Windows and a shell
  launcher on macOS/Linux; it can start a closed GDM and hand the download over.
- **Queue manager** — configurable concurrency, queued items start automatically.
- **Categories** — programs, documents, audio, video, archives and images land in
  their own subfolders automatically.
- **Speed limiter** — a global cap in KB/s right in the toolbar (`0` = unlimited).
  It applies live — running downloads adapt on the next chunk, no restart — and
  is remembered between launches.
- **Scheduler** — set a daily start/end window (Ctrl+T): paused downloads resume
  automatically at the start time, active downloads pause at the end time, and
  optionally the PC shuts down when the queue finishes.
- **Single-stream fallback** — servers without `Range` support are downloaded in
  one stream instead of being retried forever.

## Install

### From a release

Download the installer for your platform from the
[Releases](../../releases) page:

| Platform | Architecture | Artifact |
| --- | --- | --- |
| Windows 10/11 | x64 + ARM64 (one installer, picks automatically) | `Generic-Download-Manager-Setup-<version>.exe` |
| Windows 10/11 (portable) | x64 | `GDM-<version>-portable.exe` |
| macOS (Intel) | x64 | `Generic-Download-Manager-<version>.dmg` / `.zip` |
| macOS (Apple Silicon) | arm64 | `Generic-Download-Manager-<version>-arm64.dmg` / `-arm64-mac.zip` |
| Linux (Debian/Ubuntu) | x64 (amd64) | `generic-download-manager_<version>_amd64.deb` |
| Linux (any distro) | x64 + arm64 | `Generic-Download-Manager-<version>.AppImage` / `...-arm64.AppImage` |

### Build from source

```bash
npm install
npm start          # build + run in development
npm run dist       # build installers for the current OS  -> release/
```

Cross-builds need the usual electron-builder tooling; CI (`.github/workflows/build.yml`)
builds Windows, macOS and Linux on every push.

## Browser extension

The extension lives in `extension/` and shares a fixed ID derived from the public
key in `extension/manifest.json`, so native host registration is stable across
installs.

1. Start GDM once — it writes the native host manifest and registers it with
   Chrome, Chromium, Edge, Brave and Firefox automatically.
2. Open `chrome://extensions` → enable **Developer mode** → **Load unpacked** →
   select the `extension/` folder (on a packaged install the same folder is in
   the app's `resources` directory; the **Help** menu shows the path).
3. Click any download link. The browser's download is cancelled and the file
   appears in GDM with its cookies, referrer and user agent intact.

If GDM is closed, the native host starts it for you and the download is not lost.
If GDM cannot be reached at all, the download is left to the browser.

Firefox uses the same `extension/` folder (`about:debugging` → *Load Temporary
Add-on*) and the `.firefox.json` manifest that GDM registers.

## How the engine works

`src/main/engine/Downloader.ts`

1. **Probe** with `Range: bytes=0-0` to read `Content-Length`, `Accept-Ranges`
   and a filename (from `Content-Disposition` or the URL).
2. **Plan** N starting segments over the byte range.
3. **Claim** a segment per request; when a request ends early and range remains,
   the unfinished tail is put back and the largest free range is split in half.
4. **Write** at absolute offsets into a preallocated sparse file; a `writing`
   flag guarantees one chunk is in flight per socket so counts can never
   double-count or leave holes.
5. **Checkpoint** the segment map to JSON every 10 s (`PHOTON_CHECKPOINT_MS`
   overrides this, used by the crash test) and atomically.
6. **Finish** only when the union of segments covers the whole file — a coverage
   check, not a byte count, so a corrupt completion is refused rather than
   silently produced.
7. **Rename** the temporary file into the download folder.

Flow control on the unlimited path never pauses the socket — a speed limit is the
only thing that schedules reads, using virtual-time pacing rather than a token
bucket so the achieved rate equals the configured cap instead of overshooting it.

## Tests

```bash
node test/range-server.js        # local Range-capable server on :4661
node test/timing.js 8            # probe + throughput, 8 connections
node test/pause-test.js          # pause/resume + speed limit   -> PAUSE-RESUME OK
node test/crash-test.js          # hard kill, resume, hash match-> CRASH-RECOVERY OK
node test/norange-test.js        # single-stream fallback       -> NORANGE OK
node test/native-host-test.js    # browser protocol end-to-end
node test/stall-diag.js          # 1..32 connection sweep
```

Every test compares the downloaded file against a curl reference with SHA-256.

## Project layout

```
src/main/
  engine/Downloader.ts      segmented engine
  engine/TaskManager.ts    queue, persistence, categories
  nativeMessaging.ts       HTTP bridge + native host registration (3 OSes)
  nativeHost.ts            in-app relay for macOS/Linux (`gdm --native-host`)
  index.ts                 Electron main process, IPC, menus
src/renderer/              UI (IDM-style segment progress bars)
extension/                 MV3 extension (downloads.onCreated takeover)
native-host/host-relay.cs  Windows native messaging relay (compiled at build time)
test/                      engine and integration tests
research/                  behavioral notes
```

## License

MIT — see [LICENSE](LICENSE).
