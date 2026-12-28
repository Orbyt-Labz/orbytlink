// A doc, as an MCP App view (ui://orbytlink/doc). It shows in the chat from the structuredContent
// of the orbytlink__doc_* tools; "Open" asks the host for fullscreen, which Claude shows in its
// side panel (the host only allows it right after a click). Editors can change the Markdown by
// hand; saving goes through orbytlink__doc_edit with the version they started from, so nobody's
// change is lost. The doc's HTML comes from server/docs/render.ts, which escapes all doc text.
// Self-contained (no outside scripts, styles or requests). No backticks or dollar-brace inside:
// this is a String.raw template.

export const DOC_UI = "ui://orbytlink/doc";

export const DOC_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OrbytLink doc</title>
<style>
:root {
  color-scheme: light;
  --surface: var(--color-background-primary, #ffffff);
  --surface-2: var(--color-background-secondary, #f6f6f6);
  --text: var(--color-text-primary, #191919);
  --text-2: var(--color-text-secondary, #666666);
  --border: var(--color-border-primary, #e3e3e3);
  --accent: #257de0;
  --font: var(--font-sans, Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif);
  --mono: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --surface: var(--color-background-primary, #191919);
  --surface-2: var(--color-background-secondary, #232323);
  --text: var(--color-text-primary, #efefef);
  --text-2: var(--color-text-secondary, #9c9c9c);
  --border: var(--color-border-primary, #333333);
  --accent: #338ced;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { margin: 0; background: var(--surface); color: var(--text); font: 14px/1.5 var(--font); }
.bar { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: 8px; padding: 10px 16px; background: var(--surface); border-bottom: 1px solid var(--border); }
.bar .title { flex: 1; min-width: 0; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bar .meta { color: var(--text-2); font-size: 12px; white-space: nowrap; }
button { font: inherit; font-size: 12px; font-weight: 500; padding: 5px 10px; border-radius: 6px; border: 1px solid var(--border); background: var(--surface); color: var(--text); cursor: pointer; }
button:hover { background: var(--surface-2); }
button.primary { background: var(--text); color: var(--surface); border-color: var(--text); }
button:disabled { opacity: .5; cursor: default; }
.page { display: grid; grid-template-columns: minmax(0, 1fr); gap: 24px; padding: 20px 16px 28px; }
body.full .page { grid-template-columns: minmax(0, 720px) 200px; justify-content: center; padding: 32px 24px 48px; }
/* No outline to show, or a side panel too narrow for one: the doc takes the whole width. */
body.full.no-outline .page { grid-template-columns: minmax(0, 720px); }
@media (max-width: 760px) { body.full .page { grid-template-columns: minmax(0, 1fr); padding: 24px 16px 40px; } body.full .outline { display: none; } }
body:not(.full) .doc { max-height: 420px; overflow: hidden; -webkit-mask-image: linear-gradient(#000 80%, transparent); mask-image: linear-gradient(#000 80%, transparent); }
body:not(.full).short .doc { max-height: none; -webkit-mask-image: none; mask-image: none; }
.outline { display: none; }
body.full .outline { display: block; position: sticky; top: 72px; align-self: start; font-size: 12px; }
.outline p { margin: 0 0 8px; color: var(--text-2); font-weight: 500; }
.outline a { display: block; padding: 3px 0; color: var(--text-2); text-decoration: none; }
.outline a:hover { color: var(--text); }
.outline a.l3 { padding-left: 12px; } .outline a.l4 { padding-left: 24px; }
.doc { min-width: 0; font-size: 16px; line-height: 1.65; }
.doc > :first-child { margin-top: 0; }
.doc h1 { font-size: 30px; line-height: 1.25; margin: 28px 0 12px; }
.doc h2 { font-size: 20px; line-height: 1.3; margin: 28px 0 10px; }
.doc h3 { font-size: 16px; margin: 22px 0 8px; }
.doc h4 { font-size: 14px; margin: 18px 0 6px; }
.doc p, .doc ul, .doc ol, .doc pre, .doc blockquote, .doc .table, .doc .callout { margin: 0 0 14px; }
.doc ul, .doc ol { padding-left: 22px; }
.doc li > ul, .doc li > ol { margin: 4px 0 0; }
.doc li.task { list-style: none; margin-left: -20px; }
.doc a { color: var(--accent); }
.doc img { max-width: 100%; border-radius: 6px; }
.doc code { font-family: var(--mono); font-size: 14px; background: var(--surface-2); padding: 1px 4px; border-radius: 4px; }
.doc pre { background: var(--surface-2); padding: 12px 14px; border-radius: 8px; overflow-x: auto; }
.doc pre code { background: none; padding: 0; }
.doc blockquote { border-left: 3px solid var(--border); padding-left: 12px; color: var(--text-2); }
/* Charts in docs (server/docs/chart.ts). Series colours in a fixed, colour-blind-safe order. */
.doc .chart { margin: 0 0 16px; --s1: #257de0; --s2: #f47230; --s3: #00b894; --s4: #f2a600; --s5: #ee7fac; --s6: #008a17; --s7: #6a4ce2; --s8: #ec4647; }
:root[data-theme="dark"] .doc .chart { --s1: #338ced; --s2: #e76624; --s3: #00a888; --s4: #d28e05; --s5: #e24d8b; --s6: #0aac23; --s7: #9887ef; --s8: #eb6263; }
.doc .chart figcaption { font-weight: 600; margin-bottom: 8px; }
.doc .chart svg { display: block; width: 100%; max-width: 600px; height: auto; overflow: visible; font-size: 13px; }
.doc .chart svg text { fill: var(--text-2); }
.doc .chart svg text.end, .doc .chart svg text.total { fill: currentColor; font-weight: 500; }
.doc .chart svg text.total { font-size: 20px; }
.doc .chart .grid { stroke: var(--border); stroke-width: 1; }
.doc .chart .grid.zero { stroke: var(--text-2); }
.doc .chart path.line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.doc .chart .area { fill-opacity: .85; stroke: none; }
.doc .chart .dot { stroke: var(--surface); stroke-width: 2; }
.doc .chart .slice { stroke: var(--surface); stroke-width: 2; }
.doc .chart .hit { fill: transparent; }
.doc .chart .hit:hover { fill: var(--border); fill-opacity: .35; }
.doc .chart path:not(.line):not(.area):hover { opacity: .8; }
.doc .chart .s1 { fill: var(--s1); } .doc .chart .line.s1 { stroke: var(--s1); } .doc .chart-legend .s1 { background: var(--s1); }
.doc .chart .s2 { fill: var(--s2); } .doc .chart .line.s2 { stroke: var(--s2); } .doc .chart-legend .s2 { background: var(--s2); }
.doc .chart .s3 { fill: var(--s3); } .doc .chart .line.s3 { stroke: var(--s3); } .doc .chart-legend .s3 { background: var(--s3); }
.doc .chart .s4 { fill: var(--s4); } .doc .chart .line.s4 { stroke: var(--s4); } .doc .chart-legend .s4 { background: var(--s4); }
.doc .chart .s5 { fill: var(--s5); } .doc .chart .line.s5 { stroke: var(--s5); } .doc .chart-legend .s5 { background: var(--s5); }
.doc .chart .s6 { fill: var(--s6); } .doc .chart .line.s6 { stroke: var(--s6); } .doc .chart-legend .s6 { background: var(--s6); }
.doc .chart .s7 { fill: var(--s7); } .doc .chart .line.s7 { stroke: var(--s7); } .doc .chart-legend .s7 { background: var(--s7); }
.doc .chart .s8 { fill: var(--s8); } .doc .chart .line.s8 { stroke: var(--s8); } .doc .chart-legend .s8 { background: var(--s8); }
.doc .chart-legend { display: flex; flex-wrap: wrap; gap: 4px 16px; margin-bottom: 8px; font-size: 12px; color: var(--text-2); }
.doc .chart-legend span { display: inline-flex; align-items: center; gap: 6px; }
.doc .chart-legend i { width: 10px; height: 10px; border-radius: 2px; }
.doc .chart-data { margin-top: 8px; font-size: 12px; color: var(--text-2); }
.doc .chart-data summary { cursor: pointer; width: max-content; }
.doc .chart-data .table { margin-top: 8px; }
.doc .chart-error { border: 1px solid var(--border); border-radius: 8px; padding: 10px 14px; margin-bottom: 8px; font-size: 14px; }
.doc hr { border: 0; border-top: 1px solid var(--border); margin: 24px 0; }
.doc .table { overflow-x: auto; border: 1px solid var(--border); border-radius: 8px; }
.doc table { border-collapse: collapse; width: 100%; font-size: 14px; }
.doc th, .doc td { text-align: left; padding: 10px 14px; vertical-align: top; border-bottom: 1px solid var(--border); border-right: 1px solid var(--border); }
.doc th:last-child, .doc td:last-child { border-right: 0; }
.doc th { font-weight: 600; background: var(--surface-2); }
.doc tr:last-child td { border-bottom: 0; }
.doc .callout { border: 1px solid var(--border); border-radius: 8px; padding: 10px 14px; background: var(--surface-2); }
.doc .callout > :last-child { margin-bottom: 0; }
.doc .callout-title { font-weight: 600; margin-bottom: 4px; }
.doc .callout-note .callout-title, .doc .callout-important .callout-title { color: var(--accent); }
.doc .callout-warning .callout-title { color: #b45309; }
.doc .callout-caution .callout-title { color: #c41e24; }
.doc .callout-tip .callout-title { color: #047857; }
.doc mark { background: rgba(250, 204, 21, .35); color: inherit; border-radius: 3px; padding: 0 2px; }
.badge { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; margin: 0 2px; border-radius: 10px; font-size: 12px; font-weight: 500; vertical-align: 2px; white-space: nowrap; background: var(--surface-2); color: var(--text-2); }
.badge-green { background: rgba(16, 185, 129, .16); color: #047857; } .badge-amber { background: rgba(245, 158, 11, .2); color: #92400e; }
.badge-red { background: rgba(239, 68, 68, .15); color: #b91c1c; } .badge-blue { background: rgba(37, 125, 224, .15); color: #1d4ed8; }
:root[data-theme="dark"] .badge-green { color: #6ee7b7; } :root[data-theme="dark"] .badge-amber { color: #fcd34d; } :root[data-theme="dark"] .badge-red { color: #fca5a5; } :root[data-theme="dark"] .badge-blue { color: #93c5fd; }
.doc .doc-props { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px 20px; margin: 0 0 20px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 8px; }
.doc .doc-props dt { font-size: 12px; color: var(--text-2); } .doc .doc-props dd { margin: 0; font-size: 14px; font-weight: 500; }
.doc .toc { display: flex; flex-direction: column; gap: 2px; margin: 0 0 18px; padding: 8px 14px; border-left: 2px solid var(--border); font-size: 14px; }
.doc .toc p { margin: 0 0 4px; font-weight: 600; } .doc .toc a { text-decoration: none; color: var(--text-2); } .doc .toc a.l3 { padding-left: 14px; } .doc .toc a.l4 { padding-left: 28px; }
.doc .details { margin: 0 0 14px; border: 1px solid var(--border); border-radius: 8px; padding: 0 14px; }
.doc .details > summary { cursor: pointer; padding: 8px 0; font-weight: 500; font-size: 14px; }
.doc .columns { display: grid; grid-template-columns: repeat(var(--cols, 2), minmax(0, 1fr)); gap: 20px; margin: 0 0 14px; }
.doc .pagebreak { border-top: 1px dashed var(--border); margin: 24px 0; }
.doc .callout-summary { background: var(--surface); border-color: var(--text); } .doc .callout-decision .callout-title { color: #047857; }
.doc li.task.done { color: var(--text-2); }
.editor { display: grid; gap: 8px; }
textarea { width: 100%; min-height: 360px; resize: vertical; font: 14px/1.6 var(--mono); color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 12px; }
body.full textarea { min-height: 70vh; }
.err { margin: 12px 16px 0; padding: 8px 12px; border-radius: 6px; background: #fdecea; color: #a12a1e; font-size: 14px; }
.busy { opacity: .6; pointer-events: none; }
</style>
</head>
<body>
<div class="bar">
  <span class="title" id="title">Loading doc…</span>
  <span class="meta" id="meta"></span>
  <button id="edit" hidden>Edit</button>
  <button id="browser" hidden title="Open in your browser to share or read on any device">Open link</button>
  <button id="open" class="primary" hidden>Open</button>
</div>
<div class="err" id="err" hidden></div>
<div class="page" id="page">
  <article class="doc" id="doc"></article>
  <nav class="outline" id="outline"></nav>
</div>
<div class="page" id="editor" hidden>
  <div class="editor">
    <textarea id="text" spellcheck="true" aria-label="Doc text (Markdown)"></textarea>
    <div style="display:flex;gap:8px;justify-content:flex-end"><button id="cancel">Cancel</button><button id="save" class="primary">Save</button></div>
  </div>
</div>
<script>
(function () {
  var state = null, nextId = 1, pending = {}, mode = "inline", modes = ["inline"];
  function post(msg) { msg.jsonrpc = "2.0"; window.parent.postMessage(msg, "*"); }
  function request(method, params) {
    var id = nextId++;
    post({ id: id, method: method, params: params || {} });
    return new Promise(function (resolve, reject) {
      pending[id] = { resolve: resolve, reject: reject };
      setTimeout(function () { if (pending[id]) { delete pending[id]; reject(new Error("The host did not answer.")); } }, 60000);
    });
  }
  function notify(method, params) { post({ method: method, params: params || {} }); }
  window.addEventListener("message", function (e) {
    if (e.source !== window.parent) return;
    var m = e.data;
    if (!m || m.jsonrpc !== "2.0") return;
    if (m.id !== undefined && !m.method) {
      var p = pending[m.id];
      if (!p) return;
      delete pending[m.id];
      if (m.error) p.reject(new Error(m.error.message || "Request failed")); else p.resolve(m.result);
      return;
    }
    if (m.method === "ui/notifications/tool-result") onResult(m.params);
    else if (m.method === "ui/notifications/host-context-changed") applyContext(m.params);
    if (m.id !== undefined && m.method) post({ id: m.id, result: {} });
  });
  function $(id) { return document.getElementById(id); }
  function applyContext(ctx) {
    if (!ctx) return;
    if (ctx.theme) document.documentElement.setAttribute("data-theme", ctx.theme);
    var vars = ctx.styles && ctx.styles.variables;
    if (vars) for (var k in vars) if (/^--[a-z0-9-]+$/i.test(k) && typeof vars[k] === "string") document.documentElement.style.setProperty(k, vars[k]);
    if (ctx.availableDisplayModes) modes = ctx.availableDisplayModes;
    if (ctx.displayMode) setMode(ctx.displayMode);
    else drawButtons();
  }
  function setMode(m) { mode = m; document.body.classList.toggle("full", m === "fullscreen"); drawButtons(); reportSize(); }
  function reportSize() { notify("ui/notifications/size-changed", { height: Math.ceil(document.documentElement.getBoundingClientRect().height) }); }
  if (window.ResizeObserver) new ResizeObserver(reportSize).observe(document.body);
  request("ui/initialize", { appInfo: { name: "OrbytLink doc", version: "1.0.0" }, appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] }, protocolVersion: "2026-01-26" })
    .then(function (r) { applyContext(r && r.hostContext); notify("ui/notifications/initialized", {}); reportSize(); })
    .catch(function () { notify("ui/notifications/initialized", {}); });

  function textOf(r) { return ((r && r.content) || []).filter(function (c) { return c.type === "text"; }).map(function (c) { return c.text; }).join(" "); }
  function showError(t) { var e = $("err"); e.textContent = t; e.hidden = !t; }
  function onResult(r) {
    document.body.classList.remove("busy");
    if (!r) return;
    if (r.isError || !r.structuredContent || !r.structuredContent.id) return showError(textOf(r) || "The doc could not be loaded.");
    state = r.structuredContent;
    showError("");
    render();
  }
  function canEdit() { return state && (state.role === "owner" || state.role === "edit") && !state.viewingVersion; }
  function drawButtons() {
    $("open").hidden = !state || mode === "fullscreen" || modes.indexOf("fullscreen") < 0;
    $("browser").hidden = !state;
    $("edit").hidden = !canEdit() || !$("editor").hidden;
  }
  function render() {
    $("title").textContent = state.title;
    $("meta").textContent = (state.viewingVersion ? "version " + state.viewingVersion + " of " + state.version : "v" + state.version) + (state.role === "view" ? " · view only" : "");
    // The HTML is produced by OrbytLink's own renderer, which escapes every piece of doc text.
    $("doc").innerHTML = state.html || "<p style='color:var(--text-2)'>This doc is empty.</p>";
    var nav = $("outline");
    nav.textContent = "";
    var hs = (state.headings || []).filter(function (h) { return h.level > 1; });
    if (hs.length > 1) {
      var t = document.createElement("p"); t.textContent = "On this page"; nav.appendChild(t);
      hs.forEach(function (h) { var a = document.createElement("a"); a.href = "#" + h.id; a.className = "l" + h.level; a.textContent = h.text; nav.appendChild(a); });
    }
    document.body.classList.toggle("no-outline", hs.length < 2);
    document.body.classList.toggle("short", $("doc").scrollHeight < 440);
    drawButtons();
    reportSize();
  }
  // A view opened in another of the user's workspaces carries its id (set by the gateway).
  function withWorkspace(args) { if (state && typeof state.workspace === "string") args.workspace = state.workspace; return args; }
  $("open").addEventListener("click", function () {
    request("ui/request-display-mode", { mode: "fullscreen" }).then(function (r) { if (r && r.mode) setMode(r.mode); }, function () {});
  });
  $("browser").addEventListener("click", function () { if (state) request("ui/open-link", { url: state.link }).catch(function () {}); });
  $("doc").addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a[href]");
    if (!a) return;
    var href = a.getAttribute("href");
    if (href.charAt(0) === "#") return;
    e.preventDefault();
    request("ui/open-link", { url: href }).catch(function () {});
  });
  $("outline").addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a[href]");
    if (!a) return;
    e.preventDefault();
    var t = document.getElementById(a.getAttribute("href").slice(1));
    if (t) t.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("edit").addEventListener("click", function () {
    if (mode !== "fullscreen" && modes.indexOf("fullscreen") >= 0)
      request("ui/request-display-mode", { mode: "fullscreen" }).then(function (r) { if (r && r.mode) setMode(r.mode); }, function () {});
    $("text").value = state.content;
    $("page").hidden = true; $("editor").hidden = false; drawButtons(); $("text").focus(); reportSize();
  });
  function closeEditor() { $("editor").hidden = true; $("page").hidden = false; drawButtons(); reportSize(); }
  $("cancel").addEventListener("click", closeEditor);
  $("save").addEventListener("click", function () {
    var text = $("text").value;
    if (text === state.content) return closeEditor();
    document.body.classList.add("busy");
    request("tools/call", { name: "orbytlink__doc_edit", arguments: withWorkspace({ doc: state.id, content: text, baseVersion: state.version, note: "Edited by hand" }) }).then(function (r) {
      document.body.classList.remove("busy");
      if (!r || r.isError || !r.structuredContent) return showError(textOf(r) || "The doc could not be saved.");
      state = r.structuredContent;
      closeEditor(); showError(""); render();
      // Tell the model, so it reads the new text before changing the doc again.
      request("ui/update-model-context", { content: [{ type: "text", text: "The user edited the doc \u201c" + state.title + "\u201d by hand; it is now at version " + state.version + ". Read it again with orbytlink__doc_read before changing it." }] }).catch(function () {});
    }, function (e) { document.body.classList.remove("busy"); showError(e.message); });
  });
})();
</script>
</body>
</html>`;
