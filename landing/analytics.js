// Visitor analytics (Google Analytics 4), on every page from this one file. Off until GA_ID is set.
// Before setting it, update the website part of privacy.html: it says there are no analytics or cookies.
// Google's script and cookies load only after the visitor accepts. Only the page, the button's label
// and utm_ tags are sent: never an email address or anything typed into a form.
(function () {
  var GA_ID = ""; // looks like G-XXXXXXXXXX
  if (!/^G-[A-Z0-9]+$/.test(GA_ID)) return;
  var KEY = "ol-analytics", BUTTONS = ["get started", "create your workspace", "book a demo"];
  var saved = null;
  try { saved = localStorage.getItem(KEY); } catch (e) { /* storage is off: ask on each page */ }
  function start() {
    var here = new URLSearchParams(location.search), keep = new URLSearchParams();
    ["utm_source", "utm_medium", "utm_campaign"].forEach(function (k) {
      var v = here.get(k);
      if (v && v.indexOf("@") < 0) keep.set(k, v.slice(0, 80));
    });
    var q = keep.toString();
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag("js", new Date());
    window.gtag("config", GA_ID, { page_location: location.origin + location.pathname + (q ? "?" + q : "") });
    var s = document.createElement("script");
    s.async = true;
    s.src = "https://www.googletagmanager.com/gtag/js?id=" + GA_ID;
    document.head.appendChild(s);
    document.addEventListener("click", function (e) {
      var el = e.target.closest("a, button");
      var label = el && el.textContent.trim().toLowerCase();
      if (BUTTONS.indexOf(label) >= 0) window.gtag("event", "button_click", { button: label, page: location.pathname, transport_type: "beacon" });
    }, true);
  }
  function choose(value) {
    try { localStorage.setItem(KEY, value); } catch (e) { /* asked again next time */ }
    bar.remove();
    if (value === "yes") start();
  }
  if (saved === "yes") return start();
  if (saved === "no") return;
  var bar = document.createElement("div");
  bar.setAttribute("role", "region");
  bar.setAttribute("aria-label", "Analytics cookies");
  bar.style.cssText = "position:fixed;left:16px;right:16px;bottom:16px;z-index:50;max-width:480px;margin-inline:auto;padding:16px;border:1px solid var(--border);border-radius:12px;background:var(--bg);color:var(--text);font-size:14px;line-height:20px;box-shadow:0 12px 32px rgb(32 33 34 / .12)";
  bar.innerHTML = '<p style="margin:0">May we use Google Analytics cookies to count visits and button clicks? <a href="/privacy" style="text-decoration:underline">Privacy</a></p><div style="display:flex;gap:8px;margin-top:12px"></div>';
  [["Accept", "yes"], ["Decline", "no"]].forEach(function (c) {
    var b = document.createElement("button");
    b.type = "button";
    b.textContent = c[0];
    b.style.cssText = "flex:1;padding:8px 12px;border:1px solid var(--border);border-radius:8px;background:transparent;color:inherit;font:inherit;font-weight:500;cursor:pointer";
    b.addEventListener("click", function () { choose(c[1]); });
    bar.lastChild.appendChild(b);
  });
  document.body.appendChild(bar);
})();
