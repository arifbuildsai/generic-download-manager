/* GDM renderer — plain ES module, talks to preload via window.gdm */
const $ = (sel) => document.querySelector(sel);

const state = {
  tasks: new Map(), // id -> task
  filter: "All",
  selected: null,
};

const fmtSize = (b) => {
  if (!b || b <= 0) return "-";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0, n = b;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(n >= 100 ? 0 : 1) + " " + u[i];
};
const fmtSpeed = (b) => (b ? fmtSize(b) + "/s" : "0 KB/s");

const STATUS_LABEL = {
  queued: "Queued",
  downloading: "Downloading",
  paused: "Paused",
  completed: "Complete",
  error: "Error",
};

const KIND = {
  Compressed: { letter: "Z", color: "#8e6bd6" },
  Documents: { letter: "D", color: "#1a73e8" },
  Programs: { letter: "P", color: "#e8710a" },
  Music: { letter: "M", color: "#12a594" },
  Video: { letter: "V", color: "#c2410c" },
  Images: { letter: "I", color: "#0f766e" },
  Other: { letter: "F", color: "#6b7280" },
};

/** Bytes actually on disk for a task (never more than its own segment length). */
function doneBytes(t) {
  if (!Array.isArray(t.segments) || !t.segments.length) return t.totalDownloaded || 0;
  let n = 0;
  for (const s of t.segments) n += Math.min(s.downloaded || 0, s.end - s.start);
  return n;
}

function render() {
  const tbody = $("#rows");
  const rows = [...state.tasks.values()].filter(
    (t) => state.filter === "All" || (t.category || "Other") === state.filter
  );
  $("#empty").style.display = rows.length ? "none" : "block";
  tbody.innerHTML = "";
  for (const t of rows) {
    const tr = document.createElement("tr");
    tr.dataset.id = t.id;
    if (t.id === state.selected) tr.classList.add("selected");

    const size = t.fileSize || 0;
    const done = doneBytes(t);
    const pct = size > 0 ? Math.min(100, (done / size) * 100) : 0;

    // type badge
    const ico = document.createElement("td");
    ico.className = "cell-ico";
    const kind = KIND[t.category] || KIND.Other;
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = kind.letter;
    badge.style.background = kind.color;
    badge.title = t.category || "Other";
    ico.appendChild(badge);

    // name cell
    const name = document.createElement("td");
    name.className = "cell-name";
    name.textContent = t.fileName || t.url;
    name.title = (t.fileName ? t.fileName + "\n" : "") + t.url;

    // progress: one fixed-width cell = segmented bar + percent, nothing may overflow
    const prog = document.createElement("td");
    prog.className = "cell-progress";
    const wrap = document.createElement("div");
    wrap.className = "pwrap";
    const bar = buildProgress(t);
    bar.title = `${pct.toFixed(1)}% · ${fmtSize(done)} of ${size ? fmtSize(size) : "?"}` +
      (t.segments && t.segments.length > 1 ? ` · ${t.segments.length} connections` : "");
    const pctText = document.createElement("span");
    pctText.className = "pct";
    pctText.textContent = size > 0 ? Math.floor(pct) + "%" : "";
    wrap.append(bar, pctText);
    prog.appendChild(wrap);

    const sizeCell = document.createElement("td");
    sizeCell.className = "cell-size";
    if (!size) sizeCell.textContent = fmtSize(done);
    else if (t.status === "completed") sizeCell.textContent = fmtSize(size);
    else sizeCell.textContent = `${fmtSize(done)} / ${fmtSize(size)}`;
    sizeCell.title = sizeCell.textContent;

    const speed = document.createElement("td");
    speed.className = "cell-speed";
    speed.textContent = t.status === "downloading" ? fmtSpeed(t.speedBps) : "-";

    const status = document.createElement("td");
    status.className = "cell-status status " + (t.status || "");
    status.textContent = STATUS_LABEL[t.status] || t.status || "";
    if (t.error) status.title = t.error;

    tr.append(ico, name, prog, sizeCell, speed, status);
    tr.addEventListener("click", () => {
      state.selected = t.id;
      render();
    });
    tr.addEventListener("dblclick", () => {
      if (t.status === "completed") window.gdm.openFile(t.filePath);
    });
    tbody.appendChild(tr);
  }
  const total = [...state.tasks.values()].reduce((s, t) => s + (t.status === "downloading" ? t.speedBps : 0), 0);
  $("#global-speed").textContent = fmtSpeed(total);
}

function buildProgress(t) {
  const box = document.createElement("div");
  box.className = "progress";
  const size = t.fileSize || 0;
  if (size > 0 && Array.isArray(t.segments) && t.segments.length) {
    for (const s of t.segments) {
      const downloaded = Math.min(s.downloaded || 0, s.end - s.start);
      const fill = document.createElement("div");
      fill.className = "fill";
      fill.style.left = (s.start / size) * 100 + "%";
      fill.style.width = (downloaded / size) * 100 + "%";
      box.appendChild(fill);
      if (s.start > 0) {
        const marker = document.createElement("div");
        marker.className = "marker";
        marker.style.left = (s.start / size) * 100 + "%";
        box.appendChild(marker);
      }
    }
  }
  return box;
}

async function refresh() {
  const list = await window.gdm.listTasks();
  state.tasks = new Map(list.map((t) => [t.id, t]));
  render();
}

/* toolbar */
$("#btn-add").addEventListener("click", () => $("#add-dialog").showModal());
$("#add-cancel").addEventListener("click", () => $("#add-dialog").close());
$("#add-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const url = $("#add-url").value.trim();
  if (url) {
    await window.gdm.addTask(url);
    $("#add-url").value = "";
    await refresh();
  }
});
$("#btn-pause").addEventListener("click", async () => {
  if (state.selected) { await window.gdm.pause(state.selected); refresh(); }
});
$("#btn-resume").addEventListener("click", async () => {
  if (state.selected) { await window.gdm.resume(state.selected); refresh(); }
});
$("#btn-remove").addEventListener("click", async () => {
  if (state.selected) { await window.gdm.remove(state.selected); refresh(); }
});

/* ---- speed limiter (global, live; 0 = unlimited) ---- */
const limitInput = $("#limit-input");
async function initLimit() {
  const s = await window.gdm.getSettings();
  limitInput.value = s ? Math.round(s.speedLimitBytes / 1024) : 0;
}
let limitTimer = null;
limitInput.addEventListener("change", () => {
  const kbps = Math.max(0, Math.floor(Number(limitInput.value) || 0));
  limitInput.value = kbps; // normalise (empty, negative, junk -> 0)
  clearTimeout(limitTimer);
  limitTimer = setTimeout(async () => {
    await window.gdm.setSettings({ speedLimitBytes: kbps * 1024 });
  }, 250);
});
// keep the box in sync when settings change from elsewhere (main, other windows)
window.gdm.onSettingsUpdate?.((s) => {
  if (s && typeof s.speedLimitBytes === "number") {
    const kbps = Math.round(s.speedLimitBytes / 1024);
    if (document.activeElement !== limitInput) limitInput.value = kbps;
  }
});

/* ---- scheduler dialog ---- */
const schDlg = $("#scheduler-dialog");
async function openScheduler() {
  const s = await window.gdm.getSettings();
  if (!s) return;
  $("#sch-enabled").checked = s.schedule.enabled;
  $("#sch-start").value = pad2(s.schedule.startHour) + ":" + pad2(s.schedule.startMinute);
  $("#sch-end").value = pad2(s.schedule.endHour) + ":" + pad2(s.schedule.endMinute);
  $("#sch-shutdown").checked = s.schedule.shutdownWhenDone;
  schDlg.showModal();
}
const pad2 = (n) => String(n).padStart(2, "0");
$("#btn-scheduler").addEventListener("click", openScheduler);
window.gdm.onScheduler(openScheduler);
$("#sch-cancel").addEventListener("click", () => schDlg.close());
$("#scheduler-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const [sh, sm] = $("#sch-start").value.split(":").map(Number);
  const [eh, em] = $("#sch-end").value.split(":").map(Number);
  const schedule = {
    enabled: $("#sch-enabled").checked,
    startHour: sh || 0, startMinute: sm || 0,
    endHour: eh || 0, endMinute: em || 0,
    shutdownWhenDone: $("#sch-shutdown").checked,
  };
  await window.gdm.setSettings({ schedule });
  schDlg.close();
});
window.gdm.onNotice((n) => alert(n?.text || String(n)));

/* ---- browser integration dialog ---- */
const intDlg = $("#integration-dialog");
function intStatus(host, bridge) {
  const el = $("#integration-status");
  if (host && bridge) {
    el.textContent = "Connected — browser extension can hand downloads to GDM.";
    el.className = "int-status ok";
  } else if (bridge) {
    el.textContent = "App bridge is live, but the native host is not registered yet — press Register host.";
    el.className = "int-status warn";
  } else if (host) {
    el.textContent = "Native host registered, but the app bridge is not reachable. Is GDM running?";
    el.className = "int-status warn";
  } else {
    el.textContent = "Not integrated yet — install the extension, then Register host.";
    el.className = "int-status warn";
  }
}
function renderBrowsers(browsers) {
  const ul = $("#integration-browsers");
  ul.textContent = "";
  for (const b of browsers || []) {
    const li = document.createElement("li");
    li.textContent = `${b.integrated ? "✓" : "•"} ${b.name}`;
    li.className = b.integrated ? "integrated" : "detected";
    ul.appendChild(li);
  }
  if (!ul.children.length) {
    const li = document.createElement("li");
    li.textContent = "No supported browser detected";
    ul.appendChild(li);
  }
}
async function refreshIntegration() {
  const s = await window.gdm.integrationStatus();
  intStatus(s.host, s.bridge);
  renderBrowsers(s.browsers);
  return s;
}
async function openIntegration() {
  intDlg.showModal();
  await refreshIntegration();
}
$("#btn-integration").addEventListener("click", openIntegration);
window.gdm.onIntegration(openIntegration);
$("#int-close").addEventListener("click", () => intDlg.close());
$("#int-add").addEventListener("click", async () => {
  const s = await window.gdm.integrationStatus();
  window.gdm.openExternal(s.storeUrl);
});
$("#int-register").addEventListener("click", async () => {
  $("#int-register").disabled = true;
  try { await window.gdm.registerHost(); } catch {}
  $("#int-register").disabled = false;
  await refreshIntegration();
});
$("#int-test").addEventListener("click", refreshIntegration);

initLimit();

/* sidebar filter */
document.querySelectorAll(".cat").forEach((el) =>
  el.addEventListener("click", () => {
    document.querySelectorAll(".cat").forEach((c) => c.classList.remove("active"));
    el.classList.add("active");
    state.filter = el.dataset.cat;
    render();
  })
);

/* live updates from main process */
window.gdm.onUpdate((t) => {
  state.tasks.set(t.id, t);
  render();
});
window.gdm.onAddUrl(() => $("#add-dialog").showModal());

refresh();
setInterval(refresh, 2000);
