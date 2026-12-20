// The HTML of OrbytLink's MCP App views. Each is one self-contained page (no outside scripts,
// styles or requests), rendered by the host in a sandboxed iframe. It talks to the host over
// postMessage JSON-RPC (ui/initialize, ui/notifications/tool-result, tools/call…), written out
// here directly rather than bundling the SDK, to keep the page small.
// No backticks or dollar-brace inside: this is a String.raw template.

export const ANALYTICS_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Google Analytics chart</title>
<style>
:root {
  color-scheme: light;
  --surface: var(--color-background-primary, #ffffff);
  --surface-2: var(--color-background-secondary, #f6f6f6);
  --text: var(--color-text-primary, #191919);
  --text-2: var(--color-text-secondary, #666666);
  --border: var(--color-border-primary, #e3e3e3);
  --grid: #ececec;
  --series: #257de0;
  --font: var(--font-sans, Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif);
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --surface: var(--color-background-primary, #191919);
  --surface-2: var(--color-background-secondary, #232323);
  --text: var(--color-text-primary, #efefef);
  --text-2: var(--color-text-secondary, #9c9c9c);
  --border: var(--color-border-primary, #333333);
  --grid: #2b2b2b;
  --series: #338ced;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { margin: 0; background: var(--surface); color: var(--text); font: 14px/1.4 var(--font); }
.app { padding: 16px; display: grid; gap: 12px; }
.head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px; }
.title { font-size: 12px; color: var(--text-2); }
.hero { font-size: 30px; font-weight: 600; line-height: 1.1; font-variant-numeric: tabular-nums; }
.sub { font-size: 12px; color: var(--text-2); }
.controls { display: flex; flex-wrap: wrap; gap: 8px; }
select, button { font: 12px var(--font); color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; cursor: pointer; }
button[aria-pressed="true"] { background: var(--surface-2); font-weight: 600; }
select:focus-visible, button:focus-visible { outline: 2px solid var(--series); outline-offset: 1px; }
.seg { display: inline-flex; gap: 4px; }
.chart { position: relative; min-height: 120px; }
svg { display: block; width: 100%; overflow: visible; }
.axis { font-size: 12px; fill: var(--text-2); font-variant-numeric: tabular-nums; }
.tip { position: absolute; pointer-events: none; background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; font-size: 12px; white-space: nowrap; box-shadow: 0 2px 8px rgba(0,0,0,.08); display: none; }
.tip strong { display: block; font-size: 14px; font-variant-numeric: tabular-nums; }
.bars { display: grid; gap: 6px; }
.bar { display: grid; grid-template-columns: minmax(80px, 34%) 1fr auto; align-items: center; gap: 8px; font-size: 12px; }
.bar .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar .track { height: 16px; }
.bar .fill { height: 100%; background: var(--series); border-radius: 0 4px 4px 0; min-width: 2px; }
.bar .val { font-variant-numeric: tabular-nums; color: var(--text); }
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th, td { text-align: left; padding: 4px 8px; border-bottom: 1px solid var(--border); }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
.note { font-size: 12px; color: var(--text-2); }
.err { font-size: 12px; color: #c62828; }
.busy { opacity: .55; transition: opacity .15s; }
@media (max-width: 420px) { .app { padding: 12px; } .hero { font-size: 24px; } }
</style>
</head>
<body>
<div class="app" id="app">
  <div class="head">
    <div>
      <div class="title" id="title">Google Analytics</div>
      <div class="hero" id="hero">–</div>
      <div class="sub" id="sub">Waiting for the report…</div>
    </div>
    <div class="controls" id="controls" hidden>
      <label class="sr" hidden for="property">Property</label>
      <select id="property" aria-label="Property"></select>
      <select id="metric" aria-label="Metric"></select>
      <select id="dimension" aria-label="Breakdown"></select>
      <span class="seg" role="group" aria-label="Period">
        <button type="button" data-days="7">7d</button>
        <button type="button" data-days="28">28d</button>
        <button type="button" data-days="90">90d</button>
      </span>
      <button type="button" id="tableToggle" aria-pressed="false">Table</button>
    </div>
  </div>
  <div class="chart" id="chart"></div>
  <div id="table" hidden></div>
  <div class="err" id="err" hidden></div>
</div>
<script>
(function () {
  var TOOL = "orbytlink__analytics_chart";
  var state = null, showTable = false, nextId = 1, pending = {};

  // ── The host bridge (MCP Apps, protocol 2026-01-26) ──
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
    else if (m.method === "ui/notifications/tool-input") setBusy(true);
    else if (m.method === "ui/notifications/tool-cancelled") { setBusy(false); showError("The report was cancelled."); }
    else if (m.method === "ui/notifications/host-context-changed") applyContext(m.params);
    // Requests from the host (teardown, ping) get an empty answer.
    if (m.id !== undefined && m.method) post({ id: m.id, result: {} });
  });
  function applyContext(ctx) {
    if (!ctx) return;
    if (ctx.theme) document.documentElement.setAttribute("data-theme", ctx.theme);
    var vars = ctx.styles && ctx.styles.variables;
    if (vars) for (var k in vars) if (/^--[a-z0-9-]+$/i.test(k) && typeof vars[k] === "string") document.documentElement.style.setProperty(k, vars[k]);
    if (state) render();
  }
  function reportSize() { notify("ui/notifications/size-changed", { height: Math.ceil(document.documentElement.getBoundingClientRect().height) }); }
  if (window.ResizeObserver) new ResizeObserver(reportSize).observe(document.body);

  request("ui/initialize", { appInfo: { name: "OrbytLink analytics chart", version: "1.0.0" }, appCapabilities: {}, protocolVersion: "2026-01-26" })
    .then(function (r) { applyContext(r && r.hostContext); notify("ui/notifications/initialized", {}); reportSize(); })
    .catch(function () { notify("ui/notifications/initialized", {}); });

  // ── Data ──
  function onResult(result) {
    setBusy(false);
    if (!result) return;
    if (result.isError || !result.structuredContent) {
      var t = (result.content || []).filter(function (c) { return c.type === "text"; }).map(function (c) { return c.text; }).join(" ");
      return showError(t || "The report could not be loaded.");
    }
    state = result.structuredContent;
    hideError();
    render();
  }
  function rerun(change) {
    if (!state) return;
    var args = { property: state.property, metric: state.metric, dimension: state.dimension, days: state.days };
    for (var k in change) args[k] = change[k];
    // A chart opened in another of the user's workspaces keeps asking that workspace.
    if (state.workspace) args.workspace = state.workspace;
    setBusy(true);
    request("tools/call", { name: TOOL, arguments: args }).then(function (r) {
      onResult(r);
      if (r && !r.isError && state) {
        // Tell the model what the user is now looking at, so follow-up questions refer to it.
        request("ui/update-model-context", { content: [{ type: "text", text: "The user changed the Google Analytics chart. It now shows " + state.metricLabel + " by " + state.dimensionLabel.toLowerCase() + " for the last " + state.days + " days, for " + state.propertyName + "." + (state.total !== null ? " Total: " + fmt(state.total) + "." : "") }] }).catch(function () {});
      }
    }, function (e) { setBusy(false); showError(e.message); });
  }

  // ── Formatting ──
  function fmt(v) {
    if (state.metricKind === "ratio") return (v * 100).toFixed(1) + "%";
    if (state.metricKind === "seconds") { var s = Math.round(v); return Math.floor(s / 60) + "m " + String(s % 60).padStart(2, "0") + "s"; }
    return Math.round(v).toLocaleString();
  }
  function short(v) {
    if (state.metricKind !== "count") return fmt(v);
    var a = Math.abs(v);
    if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 0 : 1) + "M";
    if (a >= 1e3) return (v / 1e3).toFixed(a >= 1e4 ? 0 : 1) + "K";
    return String(Math.round(v));
  }
  function day(label) {
    var d = new Date(label + "T00:00:00");
    return isNaN(d) ? label : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
  function niceMax(v) {
    if (v <= 0) return 1;
    var p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
  }

  // ── Rendering ──
  function el(tag, attrs, text) {
    var ns = /^(svg|path|line|text|circle|rect|g)$/.test(tag) ? "http://www.w3.org/2000/svg" : null;
    var n = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
    for (var k in attrs || {}) n.setAttribute(k, attrs[k]);
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function fill(select, options, value) {
    select.textContent = "";
    options.forEach(function (o) { var opt = el("option", { value: o.value }, o.label); if (o.value === value) opt.selected = true; select.appendChild(opt); });
  }
  function render() {
    var s = state;
    document.getElementById("title").textContent = s.propertyName + " · Google Analytics";
    var trend = s.dimension === "date";
    var peak = s.rows.length ? s.rows.reduce(function (a, b) { return b.value > a.value ? b : a; }) : null;
    document.getElementById("hero").textContent = s.total !== null ? fmt(s.total) : peak ? fmt(peak.value) : "–";
    document.getElementById("sub").textContent = s.metricLabel + (s.total !== null ? "" : trend ? " (highest day)" : " (top " + s.dimensionLabel.toLowerCase() + ")") + " · last " + s.days + " days" + (trend ? "" : " · by " + s.dimensionLabel.toLowerCase());
    var controls = document.getElementById("controls");
    controls.hidden = false;
    var prop = document.getElementById("property");
    fill(prop, s.options.properties, s.property);
    prop.hidden = s.options.properties.length < 2;
    fill(document.getElementById("metric"), s.options.metrics, s.metric);
    fill(document.getElementById("dimension"), s.options.dimensions, s.dimension);
    Array.prototype.forEach.call(document.querySelectorAll("[data-days]"), function (b) { b.setAttribute("aria-pressed", String(Number(b.dataset.days) === s.days)); });
    var chart = document.getElementById("chart");
    chart.textContent = "";
    if (!s.rows.length) chart.appendChild(el("div", { class: "note" }, "No data for this period."));
    else if (trend) line(chart, s.rows);
    else bars(chart, s.rows);
    table();
    reportSize();
  }
  function line(box, rows) {
    var W = Math.max(280, box.clientWidth || 600), H = 200, L = 44, R = 8, T = 8, B = 24;
    var max = niceMax(Math.max.apply(null, rows.map(function (r) { return r.value; })));
    var x = function (i) { return L + (rows.length < 2 ? (W - L - R) / 2 : i * (W - L - R) / (rows.length - 1)); };
    var y = function (v) { return T + (H - T - B) * (1 - v / max); };
    var svg = el("svg", { viewBox: "0 0 " + W + " " + H, height: H, role: "img", "aria-label": state.metricLabel + " by day, last " + state.days + " days" });
    for (var g = 0; g <= 4; g++) {
      var v = max * g / 4, gy = y(v);
      svg.appendChild(el("line", { x1: L, x2: W - R, y1: gy, y2: gy, stroke: "var(--grid)", "stroke-width": 1 }));
      svg.appendChild(el("text", { x: L - 6, y: gy + 4, "text-anchor": "end", class: "axis" }, short(v)));
    }
    var ticks = rows.length > 2 ? [0, Math.floor((rows.length - 1) / 2), rows.length - 1] : rows.map(function (_, i) { return i; });
    ticks.forEach(function (i, n) {
      svg.appendChild(el("text", { x: x(i), y: H - 6, "text-anchor": n === 0 && ticks.length > 1 ? "start" : n === ticks.length - 1 && ticks.length > 1 ? "end" : "middle", class: "axis" }, day(rows[i].label)));
    });
    var d = rows.map(function (r, i) { return (i ? "L" : "M") + x(i).toFixed(1) + " " + y(r.value).toFixed(1); }).join(" ");
    svg.appendChild(el("path", { d: d, fill: "none", stroke: "var(--series)", "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    var hair = el("line", { y1: T, y2: H - B, stroke: "var(--text-2)", "stroke-width": 1, "stroke-dasharray": "2 3", visibility: "hidden" });
    var dot = el("circle", { r: 4, fill: "var(--series)", stroke: "var(--surface)", "stroke-width": 2, visibility: "hidden" });
    svg.appendChild(hair); svg.appendChild(dot);
    var hit = el("rect", { x: L, y: T, width: W - L - R, height: H - T - B, fill: "transparent", tabindex: 0 });
    svg.appendChild(hit);
    box.appendChild(svg);
    var tip = el("div", { class: "tip" });
    box.appendChild(tip);
    var current = rows.length - 1;
    function show(i) {
      current = Math.max(0, Math.min(rows.length - 1, i));
      var px = x(current), py = y(rows[current].value);
      hair.setAttribute("x1", px); hair.setAttribute("x2", px); hair.setAttribute("visibility", "visible");
      dot.setAttribute("cx", px); dot.setAttribute("cy", py); dot.setAttribute("visibility", "visible");
      tip.textContent = "";
      tip.appendChild(el("strong", {}, fmt(rows[current].value)));
      tip.appendChild(document.createTextNode(day(rows[current].label)));
      tip.style.display = "block";
      var scale = box.clientWidth / W, left = px * scale + 10;
      if (left + tip.offsetWidth > box.clientWidth) left = px * scale - tip.offsetWidth - 10;
      tip.style.left = Math.max(0, left) + "px";
      tip.style.top = Math.max(0, py * scale - tip.offsetHeight - 8) + "px";
    }
    function hide() { hair.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); tip.style.display = "none"; }
    hit.addEventListener("pointermove", function (e) {
      var rect = svg.getBoundingClientRect(), sx = (e.clientX - rect.left) * W / rect.width;
      show(Math.round((sx - L) / ((W - L - R) / Math.max(1, rows.length - 1))));
    });
    hit.addEventListener("pointerleave", hide);
    hit.addEventListener("focus", function () { show(current); });
    hit.addEventListener("blur", hide);
    hit.addEventListener("keydown", function (e) {
      if (e.key === "ArrowLeft") { show(current - 1); e.preventDefault(); }
      if (e.key === "ArrowRight") { show(current + 1); e.preventDefault(); }
    });
  }
  function bars(box, rows) {
    var max = Math.max.apply(null, rows.map(function (r) { return r.value; })) || 1;
    var list = el("div", { class: "bars", role: "list" });
    rows.forEach(function (r) {
      var row = el("div", { class: "bar", role: "listitem", title: r.label + ": " + fmt(r.value) });
      row.appendChild(el("span", { class: "name" }, r.label));
      var track = el("span", { class: "track" });
      var f = el("span", { class: "fill" });
      f.style.display = "block";
      f.style.width = (100 * r.value / max).toFixed(1) + "%";
      track.appendChild(f);
      row.appendChild(track);
      row.appendChild(el("span", { class: "val" }, fmt(r.value)));
      list.appendChild(row);
    });
    box.appendChild(list);
  }
  function table() {
    var box = document.getElementById("table");
    box.hidden = !showTable;
    document.getElementById("tableToggle").setAttribute("aria-pressed", String(showTable));
    box.textContent = "";
    if (!showTable) return;
    var t = el("table"), head = el("tr");
    head.appendChild(el("th", {}, state.dimensionLabel));
    head.appendChild(el("th", { class: "num" }, state.metricLabel));
    t.appendChild(head);
    state.rows.forEach(function (r) {
      var tr = el("tr");
      tr.appendChild(el("td", {}, state.dimension === "date" ? day(r.label) : r.label));
      tr.appendChild(el("td", { class: "num" }, fmt(r.value)));
      t.appendChild(tr);
    });
    box.appendChild(t);
  }
  function setBusy(on) { document.getElementById("app").classList.toggle("busy", !!on); }
  function showError(msg) { var e = document.getElementById("err"); e.textContent = msg; e.hidden = false; reportSize(); }
  function hideError() { document.getElementById("err").hidden = true; }

  document.getElementById("property").addEventListener("change", function (e) { rerun({ property: e.target.value }); });
  document.getElementById("metric").addEventListener("change", function (e) { rerun({ metric: e.target.value }); });
  document.getElementById("dimension").addEventListener("change", function (e) { rerun({ dimension: e.target.value }); });
  Array.prototype.forEach.call(document.querySelectorAll("[data-days]"), function (b) { b.addEventListener("click", function () { rerun({ days: Number(b.dataset.days) }); }); });
  document.getElementById("tableToggle").addEventListener("click", function () { showTable = !showTable; table(); reportSize(); });
  window.addEventListener("resize", function () { if (state) render(); });
})();
</script>
</body>
</html>`;
