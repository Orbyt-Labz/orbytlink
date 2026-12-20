// The page of any app, as an MCP App view (ui://orbytlink/app): it draws the views a manifest
// lists, stats, tables (with an add form and row commands) and the activity log, from the
// structuredContent of orbytlink__open_app, and acts through tools/call (app_rows, app_command,
// app_control), then reloads. One component library for every app; nothing here knows any app.
// Self-contained (no outside scripts, styles or requests). No backticks or dollar-brace inside:
// this is a String.raw template.

export const APP_UI = "ui://orbytlink/app";

export const APP_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OrbytLink app</title>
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
html, body { margin: 0; background: var(--surface); color: var(--text); font: 14px/1.4 var(--font); }
.app { padding: 16px; display: grid; gap: 20px; }
.head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 12px; }
.kind { font-size: 12px; color: var(--text-2); }
h1 { margin: 0; font-size: 16px; font-weight: 600; }
.status { font-size: 12px; color: var(--text-2); }
.hold { font-size: 12px; color: #b26a00; }
.box { border: 1px solid var(--border); border-radius: 8px; padding: 12px; display: grid; gap: 8px; }
.box h2 { margin: 0; font-size: 14px; font-weight: 600; }
.stats { display: flex; flex-wrap: wrap; gap: 20px; }
.stat .v { font-size: 30px; font-weight: 600; line-height: 1.1; font-variant-numeric: tabular-nums; }
.stat .l { font-size: 12px; color: var(--text-2); }
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th, td { text-align: left; padding: 4px 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
th { font-weight: 500; color: var(--text-2); }
button, input { font: 12px var(--font); color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; }
button { cursor: pointer; }
button.primary { background: var(--text); color: var(--surface); border-color: var(--text); }
form { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.log { display: grid; gap: 4px; font-size: 12px; }
.log .at { color: var(--text-2); font-variant-numeric: tabular-nums; margin-right: 8px; }
.err { font-size: 12px; color: #c62828; }
.busy { opacity: .55; transition: opacity .15s; }
</style>
</head>
<body>
<div class="app" id="app"><div class="status">Loading the app…</div></div>
<div class="err" id="err" hidden></div>
<script>
(function () {
  var state = null, nextId = 1, pending = {};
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
  function applyContext(ctx) {
    if (!ctx) return;
    if (ctx.theme) document.documentElement.setAttribute("data-theme", ctx.theme);
    var vars = ctx.styles && ctx.styles.variables;
    if (vars) for (var k in vars) if (/^--[a-z0-9-]+$/i.test(k) && typeof vars[k] === "string") document.documentElement.style.setProperty(k, vars[k]);
  }
  function reportSize() { notify("ui/notifications/size-changed", { height: Math.ceil(document.documentElement.getBoundingClientRect().height) }); }
  if (window.ResizeObserver) new ResizeObserver(reportSize).observe(document.body);
  request("ui/initialize", { appInfo: { name: "OrbytLink app", version: "1.0.0" }, appCapabilities: {}, protocolVersion: "2026-01-26" })
    .then(function (r) { applyContext(r && r.hostContext); notify("ui/notifications/initialized", {}); reportSize(); })
    .catch(function () { notify("ui/notifications/initialized", {}); });

  function textOf(r) { return ((r && r.content) || []).filter(function (c) { return c.type === "text"; }).map(function (c) { return c.text; }).join(" "); }
  function onResult(r) {
    document.getElementById("app").classList.remove("busy");
    if (!r) return;
    if (r.isError || !r.structuredContent) return showError(textOf(r) || "The app could not be loaded.");
    state = r.structuredContent;
    document.getElementById("err").hidden = true;
    render();
  }
  function showError(t) { var e = document.getElementById("err"); e.textContent = t; e.hidden = false; }
  // A view opened in another of the user's workspaces carries its id; follow-up calls go there too.
  function inWorkspace(args) { if (state && state.workspace) { var a = {}; for (var k in args) a[k] = args[k]; a.workspace = state.workspace; return a; } return args; }
  function call(name, args) {
    document.getElementById("app").classList.add("busy");
    return request("tools/call", { name: name, arguments: inWorkspace(args) }).then(function (r) {
      if (r && r.isError) { document.getElementById("app").classList.remove("busy"); showError(textOf(r)); return; }
      return reload();
    }, function (e) { document.getElementById("app").classList.remove("busy"); showError(e.message); });
  }
  function reload() { return request("tools/call", { name: "orbytlink__open_app", arguments: inWorkspace({ app: state.app.id }) }).then(onResult, function (e) { showError(e.message); }); }

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    for (var k in attrs || {}) { if (k === "text") n.textContent = attrs[k]; else if (k.slice(0, 2) === "on") n.addEventListener(k.slice(2), attrs[k]); else n.setAttribute(k, attrs[k]); }
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }
  function render() {
    var a = state.app, root = document.getElementById("app");
    root.textContent = "";
    var controls = el("div", { class: "head-actions" }, [
      a.status === "active" ? el("button", { text: "Pause", onclick: function () { call("orbytlink__app_control", { app: a.id, action: "pause" }); } })
        : el("button", { class: "primary", text: a.status === "paused" ? "Resume" : "Start", onclick: function () { call("orbytlink__app_control", { app: a.id, action: "start" }); } }),
      el("button", { text: "Refresh", onclick: reload })
    ]);
    root.appendChild(el("div", { class: "head" }, [
      el("div", {}, [el("div", { class: "kind", text: a.app.name }), el("h1", { text: a.name }), el("div", { class: "status", text: a.status }), a.holdReason ? el("div", { class: "hold", text: "Held: " + a.holdReason }) : null]),
      controls
    ]));
    state.views.forEach(function (v) { root.appendChild(view(v, a)); });
    reportSize();
  }
  function view(v, a) {
    if (v.type === "stats") return el("div", { class: "box" }, [v.label ? el("h2", { text: v.label }) : null, el("div", { class: "stats" }, v.items.map(function (it) {
      return el("div", { class: "stat" }, [el("div", { class: "v", text: String(it.value) }), el("div", { class: "l", text: it.label })]);
    }))]);
    if (v.type === "table") {
      var head = el("tr", {}, v.columns.map(function (c) { return el("th", { text: c }); }).concat(v.commands.length ? [el("th", { text: "" })] : []));
      var rows = v.rows.map(function (r) {
        return el("tr", {}, r.cells.map(function (c) { return el("td", { text: c }); }).concat(v.commands.length ? [el("td", {}, v.commands.map(function (c) {
          return el("button", { text: c.label, onclick: function () { call("orbytlink__app_command", { app: a.id, row: r.id, command: c.name }); } });
        }))] : []));
      });
      var form = null;
      if (v.add && v.add.length) {
        var inputs = v.add.map(function (f) { return el("input", { name: f.name, placeholder: f.label + (f.required ? "" : " (optional)"), type: f.type === "email" ? "email" : f.type === "number" || f.type === "integer" ? "number" : "text" }); });
        form = el("form", { onsubmit: function (e) {
          e.preventDefault();
          var row = {};
          inputs.forEach(function (i, n) { if (i.value !== "") row[v.add[n].name] = v.add[n].type === "number" || v.add[n].type === "integer" ? Number(i.value) : i.value; });
          call("orbytlink__app_rows", { app: a.id, table: v.table, rows: [row] });
        } }, inputs.concat([el("button", { type: "submit", text: "Add" })]));
      }
      return el("div", { class: "box" }, [el("h2", { text: v.label }), form, v.rows.length ? el("table", {}, [el("thead", {}, [head]), el("tbody", {}, rows)]) : el("div", { class: "status", text: "Nothing yet." })]);
    }
    return el("div", { class: "box" }, [el("h2", { text: v.label }), v.events.length ? el("div", { class: "log" }, v.events.map(function (e) {
      return el("div", {}, [el("span", { class: "at", text: e.at.slice(0, 16).replace("T", " ") }), el("span", { text: e.kind + (e.detail ? " · " + e.detail : "") })]);
    })) : el("div", { class: "status", text: "No activity yet." })]);
  }
})();
</script>
</body>
</html>`;
