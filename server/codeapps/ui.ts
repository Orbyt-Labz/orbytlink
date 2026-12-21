// An app, as an MCP App view (ui://orbytlink/code-app). orbytlink__app_open answers with the
// app's name and an embed link (/a/<session>/, the only kind of app link another site may frame),
// and this view shows the app in a frame: inline in the chat, or in Claude's side panel after
// "Expand" (the host allows fullscreen only right after a click). The frame is the same sandboxed
// page people open in OrbytLink. Self-contained: no outside scripts, styles or requests. No
// backticks or dollar-brace inside: this is a String.raw template.

export const CODE_APP_UI = "ui://orbytlink/code-app";

export const CODE_APP_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OrbytLink app</title>
<style>
:root {
  color-scheme: light;
  --surface: var(--color-background-primary, #ffffff);
  --text: var(--color-text-primary, #191919);
  --text-2: var(--color-text-secondary, #666666);
  --border: var(--color-border-primary, #e3e3e3);
  --font: var(--font-sans, Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif);
}
:root[data-theme="dark"] { color-scheme: dark; }
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--surface); color: var(--text); font: 14px/1.5 var(--font); }
header { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--border); }
header b { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
header small { color: var(--text-2); }
button { font: inherit; font-size: 13px; padding: 4px 10px; border: 1px solid var(--border); border-radius: 8px; background: transparent; color: var(--text); cursor: pointer; }
button:hover { background: color-mix(in srgb, var(--text) 6%, transparent); }
iframe { display: block; width: 100%; height: 560px; border: 0; background: #fff; }
body.full iframe { height: calc(100vh - 47px); }
.note { padding: 10px 12px; color: var(--text-2); font-size: 13px; }
.err { padding: 16px 12px; color: #b42318; }
</style>
</head>
<body>
<header><b id="name">Loading app…</b><small id="mode"></small><button id="expand" hidden>Expand</button><button id="browser" hidden>Open in browser</button></header>
<div id="err" class="err" hidden></div>
<div id="frame"></div>
<p class="note" id="note" hidden>If the app doesn't appear here, open it in your browser.</p>
<script>
(function () {
  var state = null, nextId = 1, pending = {}, modes = ["inline"];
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
    if (ctx.displayMode) document.body.classList.toggle("full", ctx.displayMode === "fullscreen");
    $("expand").hidden = !state || modes.indexOf("fullscreen") < 0 || document.body.classList.contains("full");
    reportSize();
  }
  function reportSize() { notify("ui/notifications/size-changed", { height: Math.ceil(document.documentElement.getBoundingClientRect().height) }); }
  request("ui/initialize", { appInfo: { name: "OrbytLink app", version: "1.0.0" }, appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] }, protocolVersion: "2026-01-26" })
    .then(function (r) { applyContext(r && r.hostContext); notify("ui/notifications/initialized", {}); reportSize(); })
    .catch(function () { notify("ui/notifications/initialized", {}); });
  function textOf(r) { return ((r && r.content) || []).filter(function (c) { return c.type === "text"; }).map(function (c) { return c.text; }).join(" "); }
  function onResult(r) {
    if (!r) return;
    if (r.isError || !r.structuredContent || !r.structuredContent.url) {
      $("err").textContent = textOf(r) || "The app could not be opened.";
      $("err").hidden = false;
      return;
    }
    state = r.structuredContent;
    $("name").textContent = state.name;
    $("mode").textContent = state.mode === "draft" ? "Draft" : "";
    $("browser").hidden = !state.link;
    $("expand").hidden = modes.indexOf("fullscreen") < 0 || document.body.classList.contains("full");
    $("note").hidden = false;
    var f = document.createElement("iframe");
    f.title = state.name;
    f.src = state.url;
    f.setAttribute("sandbox", "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads");
    f.setAttribute("referrerpolicy", "no-referrer");
    $("frame").textContent = "";
    $("frame").appendChild(f);
    reportSize();
  }
  $("expand").addEventListener("click", function () {
    request("ui/request-display-mode", { mode: "fullscreen" }).then(function (r) { document.body.classList.toggle("full", r && r.mode === "fullscreen"); applyContext({}); }).catch(function () {});
  });
  $("browser").addEventListener("click", function () { if (state) request("ui/open-link", { url: state.link }).catch(function () {}); });
})();
</script>
</body>
</html>`;
