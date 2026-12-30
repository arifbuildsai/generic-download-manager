/**
 * GDM Integration extension — background service worker.
 *
 * Takeover model (same behavior category as IDM's integration module, original
 * implementation):
 *   1. Browser starts a download -> chrome.downloads.onCreated fires.
 *   2. Ask the GDM app to accept it: direct HTTP bridge first, native messaging
 *      second (which can launch the app).
 *   3. Only cancel the browser's download after the app said yes, so a download
 *      is never lost when GDM is not installed/running.
 *   4. Context menu "Download with GDM" for any link.
 */

const HOST_ID = "com.gdm.host";
const BRIDGE = "http://127.0.0.1:46713";
const BADGE_OK = "#2f6fed";

function badge(text, title) {
  try {
    chrome.action.setBadgeText({ text });
    chrome.action.setTitle({ title: title || "GDM" });
    if (text) chrome.action.setBadgeBackgroundColor({ color: BADGE_OK });
  } catch {}
}

async function appPing() {
  try {
    const r = await fetch(`${BRIDGE}/ping`, { cache: "no-store", signal: AbortSignal.timeout(900) });
    return r.ok;
  } catch {
    return false;
  }
}

async function postDirect(payload) {
  try {
    const r = await fetch(`${BRIDGE}/add`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      // The app only answers once the download is actually queued (probe +
      // file decision), so allow for a slow server before giving up.
      signal: AbortSignal.timeout(15000),
    });
    const body = await r.json().catch(() => ({}));
    return body && body.ok === true;
  } catch {
    return false;
  }
}

function sendNative(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(HOST_ID, msg, (reply) => {
        const err = chrome.runtime.lastError;
        resolve(err ? { ok: false, error: err.message } : reply || { ok: false });
      });
    } catch (e) {
      resolve({ ok: false, error: String(e) });
    }
  });
}

/** Hand a download over; returns true only when the app accepted it. */
async function sendToApp(payload) {
  const msg = { type: "add", ...payload };
  if (await appPing()) {
    if (await postDirect(msg)) return true;
  }
  const reply = await sendNative(msg);
  return !!(reply && reply.ok);
}

async function cookiesFor(url) {
  try {
    const jars = await chrome.cookies.getAll({ url });
    return jars.map((c) => `${c.name}=${c.value}`).join("; ") || undefined;
  } catch {
    return undefined;
  }
}

/** Chrome's placeholder before the server's filename is known. */
function unconfirmed(name) {
  return !name || /^Unconfirmed(\s+\d+)?/i.test(name) || /\.crdownload$/i.test(name);
}

/**
 * chrome.downloads.onCreated fires before Chrome has resolved the file name —
 * item.filename is empty or "Unconfirmed 123.crdownload" ("filename" only
 * changes once the response headers arrive). Waiting a moment here is what
 * keeps the site's real name (and its .exe/.zip) instead of a redirect UUID.
 */
async function settledItem(item) {
  let last = item;
  for (let i = 0; i < 25; i++) {
    const base = last.filename ? last.filename.split(/[\\/]/).pop() : "";
    if (!unconfirmed(base) || last.state === "interrupted" || last.state === "complete") return last;
    await new Promise((r) => setTimeout(r, 80));
    try {
      const [fresh] = await chrome.downloads.search({ id: item.id });
      if (fresh) last = fresh;
    } catch {
      break;
    }
  }
  return last;
}

async function takeover(created) {
  const firstUrl = created.url || created.finalUrl || "";
  if (!/^https?:/i.test(firstUrl)) return;
  // GDM is not a torrent client: keep .torrent downloads in the browser
  if (/\.torrent(?:$|\?)/i.test(firstUrl)) return;

  const item = await settledItem(created);
  // Prefer Chrome's ORIGINAL url (the page's resolve/redirect source, e.g.
  // huggingface.co/.../resolve/...). finalUrl is the already-signed CDN link
  // which EXPIRES — GDM re-resolves redirects itself, so handing it the
  // signed URL permanently orphans the download once the signature dies.
  const url = item.url || item.finalUrl || firstUrl;
  const base = item.filename ? item.filename.split(/[\\/]/).pop() : "";

  const payload = {
    url,
    referer: item.referrer && item.referrer !== "" ? item.referrer : undefined,
    cookies: await cookiesFor(url),
    userAgent: navigator.userAgent,
    fileName: unconfirmed(base) ? undefined : base,
  };

  const accepted = await sendToApp(payload);
  if (!accepted) {
    badge("", "GDM is not running — download left to the browser");
    return;
  }

  try {
    if (item.state === "in_progress" || item.state === "complete") {
      chrome.downloads.cancel(item.id, () => void chrome.runtime.lastError);
    }
    chrome.downloads.erase({ id: item.id }, () => void chrome.runtime.lastError);
  } catch {}
  badge("✓", "GDM: last download taken over");
}

chrome.downloads.onCreated.addListener((item) => {
  takeover(item).catch((e) => console.warn("GDM takeover failed", e));
});

/* context menu */
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "gdm-download",
      title: "Download with GDM",
      contexts: ["link", "image", "video", "audio"],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId !== "gdm-download") return;
  const url = info.linkUrl || info.srcUrl;
  if (!url || !/^https?:/i.test(url)) return;
  const accepted = await sendToApp({
    url,
    referer: info.pageUrl,
    userAgent: navigator.userAgent,
    cookies: await cookiesFor(url),
  });
  badge(accepted ? "✓" : "!", accepted ? "GDM: download queued" : "GDM is not running");
});

/* keep the toolbar badge honest */
chrome.runtime.onStartup.addListener(() => {
  appPing().then((up) => badge("", up ? "GDM: connected" : "GDM: app not running"));
});
