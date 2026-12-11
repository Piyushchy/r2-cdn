/**
 * The owner dashboard served at /admin (behind Cloudflare Access / Google).
 *
 * Deliberately dependency-free: one HTML document with inline CSS and JS,
 * talking to /admin/api/*. All user-controlled strings are inserted with
 * textContent, never innerHTML.
 */
import { applySecurityHeaders } from "./http";

export function adminPage(identity: string): Response {
  const headers = applySecurityHeaders(new Headers({ "Content-Type": "text/html; charset=utf-8" }));
  headers.set("Cache-Control", "no-store");
  headers.set(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
  return new Response(HTML.replace("{{IDENTITY}}", escapeHtml(identity.replace(/^google:/, ""))), { headers });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const HTML = /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CDN dashboard</title>
<style>
  :root { --bg:#f7f7f5; --panel:#fff; --ink:#1b1b1a; --muted:#6b6b66; --line:#e3e2dd; --accent:#f38020; --danger:#c62828; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#141413; --panel:#1d1d1b; --ink:#ecebe6; --muted:#9a9993; --line:#2e2e2b; --danger:#ef5350; }
  }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 960px; margin: 0 auto; padding: 32px 16px 64px; }
  header { display:flex; justify-content:space-between; align-items:baseline; gap:16px; flex-wrap:wrap; margin-bottom:24px; }
  h1 { font-size:22px; margin:0; }
  .who { color:var(--muted); font-size:13px; }
  .who a { color:inherit; }
  .drop { border:2px dashed var(--line); border-radius:12px; background:var(--panel); padding:28px; text-align:center; transition:border-color .15s; }
  .drop.over { border-color: var(--accent); }
  .row { display:flex; gap:8px; flex-wrap:wrap; justify-content:center; margin-top:12px; }
  input[type=text] { font:inherit; padding:8px 10px; border:1px solid var(--line); border-radius:8px; background:var(--bg); color:var(--ink); min-width:220px; }
  button { font:inherit; padding:8px 14px; border-radius:8px; border:1px solid var(--line); background:var(--panel); color:var(--ink); cursor:pointer; }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  button.danger { color:var(--danger); }
  button:focus-visible, input:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
  .queue { margin-top:16px; font-size:13px; color:var(--muted); text-align:left; }
  progress { width:100%; height:6px; }
  .toolbar { display:flex; gap:8px; margin:28px 0 8px; flex-wrap:wrap; }
  .toolbar input { flex:1; }
  table { width:100%; border-collapse:collapse; background:var(--panel); border-radius:12px; overflow:hidden; }
  th, td { padding:10px 12px; border-bottom:1px solid var(--line); text-align:left; font-size:14px; vertical-align:middle; }
  th { font-size:12px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); font-weight:600; }
  td.key { word-break:break-all; }
  td.num { white-space:nowrap; color:var(--muted); font-variant-numeric: tabular-nums; }
  td.actions { white-space:nowrap; text-align:right; }
  td.actions button { padding:4px 10px; font-size:13px; }
  .empty { text-align:center; color:var(--muted); padding:32px; }
  .toast { position:fixed; bottom:16px; left:50%; transform:translateX(-50%); background:var(--ink); color:var(--bg); padding:8px 14px; border-radius:8px; font-size:14px; opacity:0; transition:opacity .2s; pointer-events:none; }
  .toast.show { opacity:1; }
  @media (max-width: 640px) { .hide-sm { display:none; } }
</style>
</head>
<body>
<main>
  <header>
    <h1>CDN dashboard</h1>
    <div class="who">Signed in as {{IDENTITY}} · <a href="/cdn-cgi/access/logout">Sign out</a></div>
  </header>

  <section class="drop" id="drop" aria-label="Upload files">
    <p><strong>Drop files here</strong> or choose them below.</p>
    <div class="row">
      <input type="text" id="prefix" placeholder="Folder (optional), e.g. img/2026" aria-label="Folder">
      <input type="file" id="picker" multiple hidden>
      <button class="primary" id="choose">Choose files</button>
    </div>
    <div class="queue" id="queue"></div>
  </section>

  <div class="toolbar">
    <input type="text" id="filter" placeholder="Filter by prefix" aria-label="Filter by prefix">
    <button id="refresh">Refresh</button>
  </div>
  <table>
    <thead><tr><th>Key</th><th class="hide-sm">Size</th><th class="hide-sm">Uploaded</th><th></th></tr></thead>
    <tbody id="files"></tbody>
  </table>
  <div class="row"><button id="more" hidden>Load more</button></div>
</main>
<div class="toast" id="toast" role="status"></div>

<script>
const $ = (id) => document.getElementById(id);
const encodeKey = (k) => k.split("/").map(encodeURIComponent).join("/");
let cursor;

function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove("show"), 1800);
}

function fmtSize(n) {
  const u = ["B","KB","MB","GB"]; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i ? n.toFixed(1) : n) + " " + u[i];
}

async function load(reset) {
  if (reset) { cursor = undefined; $("files").replaceChildren(); }
  const q = new URLSearchParams({ prefix: $("filter").value.trim() });
  if (cursor) q.set("cursor", cursor);
  const res = await fetch("/admin/api/files?" + q);
  if (!res.ok) { toast("Could not load files (" + res.status + ")"); return; }
  const data = await res.json();
  cursor = data.cursor;
  $("more").hidden = !cursor;
  for (const f of data.files) $("files").append(row(f));
  if (!$("files").children.length) {
    const tr = document.createElement("tr"); const td = document.createElement("td");
    td.colSpan = 4; td.className = "empty"; td.textContent = "No files yet.";
    tr.append(td); $("files").append(tr);
  }
}

function cell(text, cls) { const td = document.createElement("td"); td.textContent = text; if (cls) td.className = cls; return td; }
function btn(label, fn, cls) { const b = document.createElement("button"); b.textContent = label; b.onclick = fn; if (cls) b.className = cls; return b; }

function row(f) {
  const tr = document.createElement("tr");
  const key = cell(f.key, "key");
  const size = cell(fmtSize(f.size), "num hide-sm");
  const when = cell(new Date(f.uploaded).toLocaleString(), "num hide-sm");
  const actions = document.createElement("td"); actions.className = "actions";
  actions.append(
    btn("Copy URL", () => navigator.clipboard.writeText(f.url).then(() => toast("URL copied"))),
    " ",
    btn("Copy curl", () => navigator.clipboard.writeText("curl -fLO " + JSON.stringify(f.url)).then(() => toast("curl command copied"))),
    " ",
    btn("Delete", async () => {
      if (!confirm("Delete " + f.key + "?")) return;
      const res = await fetch("/admin/api/files/" + encodeKey(f.key), { method: "DELETE" });
      if (res.ok) { tr.remove(); toast("Deleted"); } else toast("Delete failed (" + res.status + ")");
    }, "danger"),
  );
  tr.append(key, size, when, actions);
  return tr;
}

function upload(file) {
  const prefix = $("prefix").value.trim().replace(/^\\/+|\\/+$/g, "");
  const key = (prefix ? prefix + "/" : "") + file.name;
  const line = document.createElement("div");
  const label = document.createElement("div"); label.textContent = key;
  const bar = document.createElement("progress"); bar.max = 1; bar.value = 0;
  line.append(label, bar); $("queue").append(line);
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", "/admin/api/files/" + encodeKey(key));
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) bar.value = e.loaded / e.total; };
    xhr.onload = () => {
      label.textContent = key + (xhr.status < 300 ? " — done" : " — failed (" + xhr.status + ": " + xhr.responseText.trim() + ")");
      if (xhr.status < 300) setTimeout(() => line.remove(), 3000);
      resolve();
    };
    xhr.onerror = () => { label.textContent = key + " — network error"; resolve(); };
    xhr.send(file);
  });
}

async function uploadAll(files) {
  for (const f of files) await upload(f);
  load(true);
}

$("choose").onclick = () => $("picker").click();
$("picker").onchange = (e) => uploadAll([...e.target.files]);
$("refresh").onclick = () => load(true);
$("more").onclick = () => load(false);
$("filter").onkeydown = (e) => { if (e.key === "Enter") load(true); };
const drop = $("drop");
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
drop.ondragleave = () => drop.classList.remove("over");
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); uploadAll([...e.dataTransfer.files]); };
load(true);
</script>
</body>
</html>`;
