// Charts in docs: a ```chart block holds a small JSON description, drawn here as inline SVG.
// Like the rest of the renderer, every piece of text is escaped and only the tags written here are
// produced. Colours are classes (s1…s8) whose light and dark values live in the doc styles, in a
// fixed order that stays readable with colour-blindness; hover titles and a data table give exact
// values, so no series is told apart by colour alone.
//
// {"type":"bar","title":"MRR","x":["Jan","Feb"],"series":[{"name":"MRR","values":[1200,1800]}],"prefix":"$"}
// type: bar | line | area | pie. bar takes "stacked" and "horizontal"; area stacks its series.
import { z } from "zod";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const text = z.string().trim().max(80);
const spec = z
  .object({
    type: z.enum(["bar", "line", "area", "pie"]),
    title: z.string().trim().max(120).optional(),
    x: z.array(z.union([text, z.number()]).transform(String)).min(1).max(500),
    series: z.array(z.object({ name: text.min(1), values: z.array(z.number().finite().nullable()).max(500) })).min(1).max(8),
    stacked: z.boolean().optional(),
    horizontal: z.boolean().optional(),
    prefix: z.string().max(4).optional(),
    suffix: z.string().max(8).optional(),
    yLabel: text.optional(),
  })
  .strict()
  .superRefine((c, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: "custom", message });
    if (c.series.some((s) => s.values.length !== c.x.length)) bad("each series needs one value per x label");
    if (c.type === "bar" && c.x.length > 60) bad("a bar chart can have up to 60 bars per series; use a line chart");
    if (c.type === "pie" && (c.series.length !== 1 || c.x.length > 8)) bad("a pie chart takes one series of up to 8 slices");
    if ((c.type === "pie" || c.type === "area" || c.stacked) && c.series.some((s) => s.values.some((v) => (v ?? 0) < 0))) bad(`a ${c.type === "pie" ? "pie" : "stacked"} chart can't show negative values`);
  });
export type ChartSpec = z.infer<typeof spec>;

const W = 560,
  H = 260;
const r1 = (n: number) => Math.round(n * 10) / 10;
function compact(n: number) {
  const a = Math.abs(n);
  const [d, s] = a >= 1e9 ? [1e9, "B"] : a >= 1e6 ? [1e6, "M"] : a >= 1e4 ? [1e3, "k"] : [1, ""];
  const v = n / d;
  return (Number.isInteger(v) ? String(v) : v.toFixed(Math.abs(v) >= 100 || s === "" ? (Number.isInteger(n) ? 0 : 2) : 1).replace(/\.?0+$/, "")) + s;
}
const fmt = (c: ChartSpec, n: number | null) => (n === null ? "–" : `${n < 0 ? "−" : ""}${c.prefix ?? ""}${compact(Math.abs(n))}${c.suffix ?? ""}`);
const full = (c: ChartSpec, n: number | null) => (n === null ? "–" : `${n < 0 ? "−" : ""}${c.prefix ?? ""}${Math.abs(n).toLocaleString("en")}${c.suffix ?? ""}`);

// Round axis bounds and 4–6 ticks.
function ticks(lo: number, hi: number) {
  if (lo === hi) hi = lo + 1;
  const raw = (hi - lo) / 5,
    mag = 10 ** Math.floor(Math.log10(raw)),
    step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let t = Math.floor(lo / step) * step; t <= hi + step * 1e-9; t += step) out.push(Math.round(t / step) * step);
  if (out[out.length - 1] < hi) out.push(out[out.length - 1] + step);
  return out;
}
// A bar with its data end rounded (4px) and its base square.
function bar(x: number, y: number, w: number, h: number, end: "top" | "bottom" | "right" | "left" | "none") {
  const r = Math.min(4, w / 2, h / 2);
  if (end === "none" || r < 0.5) return `M${r1(x)},${r1(y)}h${r1(w)}v${r1(h)}h${r1(-w)}z`;
  if (end === "top") return `M${r1(x)},${r1(y + h)}v${r1(-(h - r))}q0,${-r} ${r},${-r}h${r1(w - 2 * r)}q${r},0 ${r},${r}v${r1(h - r)}z`;
  if (end === "bottom") return `M${r1(x)},${r1(y)}v${r1(h - r)}q0,${r} ${r},${r}h${r1(w - 2 * r)}q${r},0 ${r},${-r}v${r1(-(h - r))}z`;
  if (end === "right") return `M${r1(x)},${r1(y)}h${r1(w - r)}q${r},0 ${r},${r}v${r1(h - 2 * r)}q0,${r} ${-r},${r}h${r1(-(w - r))}z`;
  return `M${r1(x + w)},${r1(y)}h${r1(-(w - r))}q${-r},0 ${-r},${r}v${r1(h - 2 * r)}q0,${r} ${r},${r}h${r1(w - r)}z`;
}

function legend(c: ChartSpec, names: string[]) {
  return `<div class="chart-legend">${names.map((n, i) => `<span><i class="s${i + 1}"></i>${esc(n)}</span>`).join("")}</div>`;
}
function dataTable(c: ChartSpec) {
  const head = `<tr><th></th>${c.series.map((s) => `<th style="text-align:right">${esc(s.name)}</th>`).join("")}</tr>`;
  const rows = c.x.map((x, i) => `<tr><td>${esc(x)}</td>${c.series.map((s) => `<td style="text-align:right">${esc(full(c, s.values[i]))}</td>`).join("")}</tr>`).join("");
  return `<details class="chart-data"><summary>Data</summary><div class="table"><table><thead>${head}</thead><tbody>${rows}</tbody></table></div></details>`;
}
const svg = (c: ChartSpec, body: string, h = H) =>
  `<svg viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(c.title || `${c.type} chart`)}" preserveAspectRatio="xMidYMid meet">${body}</svg>`;
// Show at most ~10 category labels, evenly spaced.
const every = (n: number, room: number) => Math.max(1, Math.ceil(n / room));

function cartesian(c: ChartSpec) {
  const stacked = c.type === "area" || (c.type === "bar" && !!c.stacked);
  const horizontal = c.type === "bar" && !!c.horizontal;
  const n = c.x.length;
  let lo = 0,
    hi = 0;
  for (let i = 0; i < n; i++) {
    if (stacked) hi = Math.max(hi, c.series.reduce((t, s) => t + (s.values[i] ?? 0), 0));
    else
      for (const s of c.series) {
        const v = s.values[i];
        if (v === null) continue;
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
  }
  if (c.type === "line" && lo > 0) {
    // A line needn't start at zero; keep some room below its lowest point.
    const vals = c.series.flatMap((s) => s.values.filter((v): v is number => v !== null));
    const min = Math.min(...vals);
    lo = min > hi * 0.5 ? min - (hi - min) * 0.15 : 0;
  }
  const t = ticks(lo, hi),
    [t0, t1] = [t[0], t[t.length - 1]];
  const ends = c.type !== "bar" && c.series.length > 1 && c.series.length <= 4;
  const endRoom = ends ? Math.min(120, 12 + 7.5 * Math.max(...c.series.map((s) => s.name.length))) : 12;
  const tickW = 10 + 7.5 * Math.max(...t.map((v) => fmt(c, v).length));
  const catW = horizontal ? Math.min(160, 12 + 7.5 * Math.max(...c.x.map((x) => x.length))) : 0;
  const h = horizontal ? Math.max(H, 40 + n * c.series.length * 14 + n * 8) : H;
  const L = horizontal ? catW : tickW,
    R = W - endRoom,
    T = 12,
    B = h - (horizontal ? 28 : 30);
  const out: string[] = [];
  // Value axis: recessive grid lines and labels.
  const val = (v: number) => (horizontal ? L + ((v - t0) / (t1 - t0)) * (R - L) : B - ((v - t0) / (t1 - t0)) * (B - T));
  for (const v of t) {
    const p = r1(val(v));
    out.push(horizontal ? `<line class="grid${v === 0 ? " zero" : ""}" x1="${p}" x2="${p}" y1="${T}" y2="${B}"/>` : `<line class="grid${v === 0 ? " zero" : ""}" x1="${L}" x2="${R}" y1="${p}" y2="${p}"/>`);
    out.push(horizontal ? `<text x="${p}" y="${B + 18}" text-anchor="middle">${esc(fmt(c, v))}</text>` : `<text x="${L - 8}" y="${p + 4}" text-anchor="end">${esc(fmt(c, v))}</text>`);
  }
  // Category axis.
  const band = ((horizontal ? B - T : R - L) / n),
    pos = (i: number) => (horizontal ? T : L) + band * i + (c.type === "bar" ? 0 : band / 2);
  const step = every(n, horizontal ? 60 : Math.floor((R - L) / 64));
  c.x.forEach((x, i) => {
    if (i % step) return;
    const label = x.length > 14 && !horizontal ? x.slice(0, 13) + "…" : x;
    if (horizontal) out.push(`<text x="${L - 8}" y="${r1(pos(i) + band / 2 + 4)}" text-anchor="end">${esc(label)}</text>`);
    else out.push(`<text x="${r1(c.type === "bar" ? pos(i) + band / 2 : pos(i))}" y="${B + 20}" text-anchor="middle">${esc(label)}</text>`);
  });

  if (c.type === "bar") {
    const pad = band * (n > 20 ? 0.12 : 0.22),
      groups = stacked ? 1 : c.series.length,
      gap = groups > 1 ? 2 : 0,
      thick = Math.max(1, (band - 2 * pad - gap * (groups - 1)) / groups);
    c.x.forEach((x, i) => {
      let base = 0;
      const top = stacked ? c.series.map((s) => s.values[i] ?? 0).reduce((a, v, k) => (v > 0 ? k : a), -1) : -1;
      c.series.forEach((s, k) => {
        const v = s.values[i];
        if (v === null || v === 0) return;
        const from = stacked ? base : 0,
          to = stacked ? base + v : v;
        if (stacked) base += v;
        const a = val(Math.min(from, to)),
          b = val(Math.max(from, to));
        const along = pos(i) + pad + (stacked ? 0 : k * (thick + gap));
        // Stacked segments are parted by a 2px gap; only the top one gets the rounded end.
        const cut = stacked && k !== top ? 2 : 0;
        const end = stacked && k !== top ? "none" : horizontal ? (v < 0 ? "left" : "right") : v < 0 ? "bottom" : "top";
        const d = horizontal ? bar(Math.min(a, b), along, Math.max(1, Math.abs(b - a) - cut), thick, end) : bar(along, Math.min(a, b) + cut, thick, Math.max(1, Math.abs(b - a) - cut), end);
        out.push(`<path class="s${k + 1}" d="${d}"><title>${esc(`${x} · ${s.name}: ${full(c, v)}`)}</title></path>`);
      });
    });
  } else {
    // line / area: areas stack, lines don't.
    const cum = c.x.map(() => 0);
    const tops = c.series.map((s) =>
      s.values.map((v, i) => {
        if (c.type === "area") return (cum[i] += v ?? 0);
        return v;
      }),
    );
    const pt = (i: number, v: number) => `${r1(pos(i))},${r1(val(v))}`;
    if (c.type === "area")
      for (let k = tops.length - 1; k >= 0; k--) {
        const upper = tops[k].map((v, i) => pt(i, v ?? 0));
        const lower = (k ? tops[k - 1] : c.x.map(() => 0)).map((v, i) => pt(i, v ?? 0)).reverse();
        out.push(`<path class="s${k + 1} area" d="M${upper.join("L")}L${lower.join("L")}Z"/>`);
        out.push(`<path class="s${k + 1} line" d="M${upper.join("L")}"/>`);
      }
    else
      tops.forEach((vals, k) => {
        // A missing value breaks the line.
        const parts: string[] = [];
        let open = false;
        vals.forEach((v, i) => {
          if (v === null) return void (open = false);
          parts.push(`${open ? "L" : "M"}${pt(i, v)}`);
          open = true;
        });
        out.push(`<path class="s${k + 1} line" d="${parts.join("")}"/>`);
        if (n <= 24) vals.forEach((v, i) => v !== null && out.push(`<circle class="s${k + 1} dot" cx="${r1(pos(i))}" cy="${r1(val(v))}" r="4"/>`));
      });
    // End labels, nudged apart, name each series where its line ends.
    if (ends) {
      const last = tops.map((vals, k) => ({ k, y: val(vals[n - 1] ?? 0) })).sort((a, b) => a.y - b.y);
      for (let j = 1; j < last.length; j++) last[j].y = Math.max(last[j].y, last[j - 1].y + 14);
      for (const e of last) out.push(`<text class="end" x="${R + 8}" y="${r1(e.y + 4)}">${esc(c.series[e.k].name)}</text>`);
    }
    // Hover: a column per x value, wider than the marks, titled with every series' value.
    c.x.forEach((x, i) => {
      const lines = c.series.map((s) => `${s.name}: ${full(c, s.values[i])}`).join("\n");
      out.push(`<rect class="hit" x="${r1(pos(i) - band / 2)}" y="${T}" width="${r1(band)}" height="${B - T}"><title>${esc(`${x}\n${lines}`)}</title></rect>`);
    });
  }
  if (c.yLabel) out.push(`<text class="axis-label" x="${horizontal ? R : L}" y="${horizontal ? h - 2 : T - 2}" text-anchor="${horizontal ? "end" : "start"}">${esc(c.yLabel)}</text>`);
  return svg(c, out.join(""), h);
}

function pie(c: ChartSpec) {
  const vals = c.series[0].values.map((v) => v ?? 0),
    total = vals.reduce((a, b) => a + b, 0) || 1;
  const cx = W / 2,
    cy = H / 2,
    ro = 110,
    ri = 66;
  let a0 = -Math.PI / 2;
  const out = vals.map((v, i) => {
    const a1 = a0 + (v / total) * Math.PI * 2;
    const p = (r: number, a: number) => `${r1(cx + r * Math.cos(a))},${r1(cy + r * Math.sin(a))}`;
    const big = a1 - a0 > Math.PI ? 1 : 0;
    const d = v / total >= 0.9999 ? `M${cx},${cy - ro}a${ro},${ro} 0 1,1 0,${2 * ro}a${ro},${ro} 0 1,1 0,${-2 * ro}M${cx},${cy - ri}a${ri},${ri} 0 1,0 0,${2 * ri}a${ri},${ri} 0 1,0 0,${-2 * ri}` : `M${p(ro, a0)}A${ro},${ro} 0 ${big},1 ${p(ro, a1)}L${p(ri, a1)}A${ri},${ri} 0 ${big},0 ${p(ri, a0)}Z`;
    a0 = a1;
    return v ? `<path class="s${i + 1} slice" d="${d}"><title>${esc(`${c.x[i]}: ${full(c, v)} (${Math.round((v / total) * 100)}%)`)}</title></path>` : "";
  });
  // The total, unless the slices are already shares of 100.
  if (c.suffix !== "%") out.push(`<text class="total" x="${cx}" y="${cy + 6}" text-anchor="middle">${esc(fmt(c, vals.reduce((a, b) => a + b, 0)))}</text>`);
  return svg(c, out.join(""));
}

export function chartHtml(source: string): string {
  let c: ChartSpec;
  try {
    const parsed = spec.safeParse(JSON.parse(source));
    if (!parsed.success) throw new Error(parsed.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ` : "") + i.message).join("; "));
    c = parsed.data;
  } catch (e) {
    const why = e instanceof SyntaxError ? "it isn't valid JSON" : (e as Error).message;
    return `<div class="chart-error"><strong>This chart couldn't be drawn:</strong> ${esc(why.slice(0, 300))}</div><pre data-lang="chart"><code>${esc(source)}</code></pre>`;
  }
  const names = c.type === "pie" ? c.x : c.series.map((s) => s.name);
  const showLegend = c.type === "pie" || (c.series.length > 1 && (c.type === "bar" || c.series.length > 4));
  return `<figure class="chart">${c.title ? `<figcaption>${esc(c.title)}</figcaption>` : ""}${showLegend ? legend(c, names) : ""}${c.type === "pie" ? pie(c) : cartesian(c)}${dataTable(c)}</figure>`;
}
