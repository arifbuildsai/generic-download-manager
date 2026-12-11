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

    // name cell
    const name = document.createElement("td");
    name.textContent = t.fileName || t.url;
    name.title = t.url;

    // progress with segment visualization
    const prog = document.createElement("td");
    prog.appendChild(buildProgress(t));

    const size = document.createElement("td");
    size.textContent = fmtSize(t.fileSize || t.totalDownloaded);

    const speed = document.createElement("td");
    speed.textContent = t.status === "downloading" ? fmtSpeed(t.speedBps) : "-";

    const status = document.createElement("td");
    status.className = "status " + (t.status || "");
    status.textContent = t.status || "";

    tr.append(name, prog, size, speed, status);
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
  if (size > 0 && Array.isArray(t.segments)) {
    for (const s of t.segments) {
      const len = s.end - s.start;
      const doneW = Math.min(s.downloaded / len, 1) * (100 / t.segments.length);
      const fill = document.createElement("div");
      fill.className = "fill";
      fill.style.left = (s.start / size) * 100 + "%";
      fill.style.width = (s.downloaded / size) * 100 + "%";
      box.appendChild(fill);
      const marker = document.createElement("div");
      marker.className = "marker";
      marker.style.left = (s.start / size) * 100 + "%";
      box.appendChild(marker);
    }
  } else if (t.status === "downloading") {
    const fill = document.createElement("div");
    fill.className = "fill";
    fill.style.width = "100%";
    fill.style.background = "linear-gradient(90deg,#8ab4f8,#4285f4)";
    box.appendChild(fill);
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
