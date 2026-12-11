# IDM Behavior Research (web sources, behavioral study only — no code copied)

Sources: internetdownloadmanager.com/support/segmentation.html, tonec.com features,
superuser.com q324117, idm news.html (v6.43, 2026), mobilemasr 2026 review.

## Core engine: dynamic segmented download
- **HTTP Range requests**: `Range: bytes=start-end` per segment, parallel TCP
  connections (up to 32). Bypasses per-connection ISP throttling.
- **Dynamic segmentation + in-half division rule**: at start, connection count
  unknown. When a connection frees up, IDM finds the LARGEST unfinished segment
  and splits it in half; the new connection downloads the second half.
  - If a connection finishes its segment and the next connection hasn't started
    its segment yet, the first connection takes over that segment (reuse, no
    reconnect/login).
  - If the next connection already started, the free one helps by splitting the
    largest segment in half.
  - Won't split below a minimum segment size for the connection type.
- **Connection reuse**: no extra connect/auth stages when reassigning segments.
- **Assembly**: when all segments finish, parts assemble into the final file.
- **Progress bar semantics**: pink lines = segment start positions, blue =
  downloaded parts, white = pending.
- **Crash safety**: positions saved several times per minute; resume after
  pause/crash/power-off reassembles correctly.

## Browser capture (integration)
- Official "IDM integration module" extension passes URL + cookies + Referer to
  the main program (idman.exe) via native messaging / local handshake.
- Advanced integration can catch downloads from ANY application (system-level).
- Separate click-monitor module for IE-based browsers (IEMonitor.exe).
- Clipboard URL monitoring, drag & drop links onto floating bar, command line.
- Takeover rules: file-type list (File Types tab), per-site exceptions,
  special keys (hold a key to force/avoid takeover).
- Browser-matching: IDM uses the same User-Agent as the browser it captured
  from, plus its cookies, so authenticated downloads keep working.
- Video grabber: detects video/audio streams on pages, shows "Download this
  video" panel, supports TS/MP4 formats, muxes audio+video streams, HTTP/2.

## Product features (2026 parity list)
1. One-click browser takeover + right-click menu + download panel.
2. Protocols: HTTP, HTTPS, FTP, MMS; HTTP/2; redirects; cookies; auth
   (Basic, Negotiate, NTLM, Kerberos).
3. Resume + comprehensive error recovery (auto-restart on lost connection).
4. Scheduler: multiple queues, start/stop times, dial-up/VPN/disconnect/shutdown
   when done, periodic file synchronization.
5. Categories: automatic folder routing by file type (Music, Video, Programs...).
6. Speed limiter; download quotas (FAP-friendly, auto-resume later).
7. Per-server connection limits (exceptions table).
8. Site logins (site password manager).
9. Proxy/SOCKS support (ISA, FTP proxy).
10. Batch download (all links on a page / patterns).
11. Site grabber: mirror entire sites or subsets with filters, schedulable.
12. Antivirus scan on completion (configurable scanner command).
13. Download starts while user is still choosing save location ("Download File
    Info" dialog; option: start immediately while dialog is open).
14. Queue processor, delete-all-completed, drag files out of the list.
15. Customizable UI: columns, toolbar skins, light/dark theme, multilingual.
16. Update checker (weekly), sounds on events, ignore mtime changes on resume.

## Architecture model (for our clone)
- Desktop app: main process (UI + task manager) + download engine (per-task
  segment scheduler) + persistence (task state journal) + browser bridge.
- Browser extension: detects download links / media, sends metadata to app.
- Protocol: extension ↔ app via native messaging host (Chrome/Edge/Firefox).

## Open questions (unknowns)
- Exact IDM→extension handshake (we will design our OWN protocol anyway).
- Segment minimum-size heuristic and per-connection-type tuning (we'll pick our
  own sane defaults, e.g. 1–8 MB minimum segment).
