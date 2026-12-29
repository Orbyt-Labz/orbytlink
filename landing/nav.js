// The menu's drop-downs: one open at a time, closed by a click elsewhere, a chosen link or Escape.
(function () {
  var menus = Array.prototype.slice.call(document.querySelectorAll(".nav details"));
  function close(except) { menus.forEach(function (m) { if (m !== except) m.open = false; }); }
  menus.forEach(function (m) {
    m.addEventListener("toggle", function () { if (m.open) close(m); });
    m.addEventListener("click", function (e) { if (e.target.closest("a")) m.open = false; });
    m.addEventListener("focusout", function (e) { if (e.relatedTarget && !m.contains(e.relatedTarget)) m.open = false; });
  });
  document.addEventListener("click", function (e) { if (!e.target.closest(".nav details")) close(); });
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    menus.forEach(function (m) { if (m.open) { m.open = false; m.querySelector("summary").focus(); } });
  });
})();
