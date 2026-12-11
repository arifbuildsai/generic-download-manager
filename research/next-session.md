# PhotonDM — Next Session Notes

## Where we stopped (Dec 11, 2026)

The engine is now **verified end-to-end**. All four failure modes found in this
session are fixed, and the download speed is no longer compromised.

### Root causes found & fixed

1. **Event-loop starvation (app freeze / timers never fired)**
   A worker with no claimable work exited and `.finally()` respawned it
   synchronously → infinite microtask churn → `setTimeout`, sockets and the UI
   never got a turn. Fix: event-driven **pump** (`scheduleWake` → `setTimeout(0)`
   → `pump()`), plus `hasClaimableWork()` so a slot is only spawned when there is
   real work (unowned segment, or one big enough to split).

2. **`lastNaturalEnd` was shared between workers**
   One worker's clean EOF truncated another worker's segment → zero-length
   segments, gaps, "completed" with 65 KB of 12 MB. Now per-request local.

3. **Throttled writes raced with the socket**
   `throttle().then(write)` queued many writes per response while the socket kept
   reading; a re-request from a stale offset double-counted bytes. Fix: with a
   speed limit active the response is **paused** and exactly one chunk is in
   flight per request; resume after the write. Unthrottled downloads never pause
   (pausing every chunk costs a round trip and halves throughput).

4. **Trailing chunk lost at EOF**
   `end` fired in the same tick as the last `data` event and settled the request
   before the queued write ran → last few hundred bytes discarded → infinite
   re-request of the tail. Fix: `writing` flag; `end` only settles when no write
   is pending.

5. **Single-stream (server ignores Range) re-downloaded forever**
   `claimSegment` returned `segments[0]` even when complete. Fixed + covered by
   `test/norange-test.js`.

6. **Probe downloaded the whole file**
   `Range: bytes=0-` → now `bytes=0-0` (1 byte). Also `TaskManager` passes the
   probe result to the downloader (`opts.probed`) so `start()` doesn't re-probe.

### Speed results (localhost, 12 MB)

| mode | result |
| --- | --- |
| unlimited, 8 conns | **59 ms ≈ 203 MB/s** |
| limit 3 MB/s | 4.31 s ≈ 2.8 MB/s (accurate) |
| limit 1 MB/s | 12.9 s ≈ 0.9 MB/s (accurate) |
| 1…32 connections | all byte-identical, 0.12–0.15 s |

Limiter is a **virtual-time scheduler** (`limiter.nextAt`), not a token bucket:
total throughput is exactly `max` regardless of connection count.

### Tests (all passing)

```powershell
node test/range-server.js          # keep running (port 4661)
node test/stall-diag.js <url> 8    # DONE + diag.log
node test/pause-test.js            # PAUSE-RESUME OK
node test/crash-test.js            # CRASH-RECOVERY OK (hard kill + resume)
node test/norange-test.js          # NORANGE OK (single stream)
node test/timing.js 8 0            # probe + throughput report
```

### Next steps (in order)

1. `npm start` → first GUI launch (engine is ready now)
2. Chrome: load unpacked `extension/` → copy the extension ID into
   `native-host/com.photondm.host.json` → `allowed_origins` → restart PhotonDM
3. Test browser download takeover (`chrome.downloads.onCreated` → PhotonDM)
4. Then: scheduler UI, speed-limiter UI (engine already supports
   `maxBytesPerSecond`), batch download, site/video grabber

### Traps

- Don't `Stop-Process node` casually — kills the range server too; find the
  listener with `Get-NetTCPConnection -LocalPort 4661`.
- Background shell stdout on Windows loses piped output on early kills → write
  diagnostics to files (`test/*.log`) instead.
- `PHOTON_CHECKPOINT_MS=400` makes crash-recovery tests fast (default 10 s).
- `node test/timing.js` expects the reference file
  `%TEMP%\photondm-ref.bin` for hash checks (curl the test URL once).
