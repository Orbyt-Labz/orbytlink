// Docs are Markdown. This turns one into HTML for the doc view inside agents and the shared page.
// It is the only place doc text becomes HTML: every piece of text is escaped, and only the tags
// written here are produced, so a doc can't carry scripts, styles or event handlers. Links must
// be http(s) or mailto, and images https.
//
// Supported: # headings (1–4), paragraphs, **bold**, *italic*, ~~strike~~, ==highlight==, `code`,
// [links](url), ![images](https://…), :badge[text]{color}, - and 1. lists (nested by indent,
// - [ ] / - [x] tasks), > quotes, > [!NOTE] / [!TIP] / [!WARNING] / [!IMPORTANT] / [!CAUTION] /
// [!SUMMARY] / [!DECISION] / [!QUESTION] callouts, ``` code blocks, | tables | with :--: alignment,
// --- rules, ```chart blocks (chart.ts), a front-matter block of properties at the very top,
// [[toc]], :::details Title … :::, :::columns … +++ … :::, and \newpage page breaks.
import { chartHtml } from "./chart.js";

export type Heading = { level: number; text: string; id: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const safeUrl = (url: string, image = false) => {
  const u = url.trim();
  if (image) return /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : null;
  return /^(https?:\/\/|mailto:)[^\s"'<>]+$/i.test(u) || /^#[A-Za-z0-9_-]+$/.test(u) ? u : null;
};
export const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/<[^>]*>/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60) || "section";

// Inline marks. Code spans are cut out first so nothing inside them is treated as markup.
export function inline(text: string): string {
  const codes: string[] = [];
  let s = text.replace(/`([^`\n]+)`/g, (_m, c: string) => `\uE000${codes.push(`<code>${esc(c)}</code>`) - 1}\uE000`);
  const links: string[] = [];
  const keep = (html: string) => `\uE001${links.push(html) - 1}\uE001`;
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt: string, url: string) => {
    const u = safeUrl(url, true);
    // An image address that isn't https stays as plain text (and isn't turned into a link).
    return keep(u ? `<img src="${esc(u)}" alt="${esc(alt)}" loading="lazy">` : esc(m));
  });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label: string, url: string) => {
    const u = safeUrl(url);
    if (!u) return m;
    const external = !u.startsWith("#");
    return keep(`<a href="${esc(u)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ""}>${marks(esc(label))}</a>`);
  });
  s = marks(esc(s));
  s = s.replace(/\uE001(\d+)\uE001/g, (_m, n: string) => links[Number(n)]);
  return s.replace(/\uE000(\d+)\uE000/g, (_m, n: string) => codes[Number(n)]);
}
const BADGE_COLORS = new Set(["green", "amber", "red", "blue", "gray"]);
const marks = (s: string) =>
  s
    .replace(/:badge\[([^\]\n]{1,60})\](?:\{([a-z]+)\})?/g, (_m, text: string, color?: string) => `<span class="badge badge-${color && BADGE_COLORS.has(color) ? color : "gray"}">${text}</span>`)
    .replace(/==([^=\n]+)==/g, "<mark>$1</mark>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_([^_\s][^_]*)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>");

const CALLOUTS: Record<string, string> = { NOTE: "Note", TIP: "Tip", IMPORTANT: "Important", WARNING: "Warning", CAUTION: "Caution", SUMMARY: "Summary", DECISION: "Decision", QUESTION: "Open question" };
const CALLOUT = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|SUMMARY|DECISION|QUESTION)\]\s*(.*)$/i;
const listItem = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const special = /^(#{1,4}\s|```|\s*([-*+]|\d+[.)])\s|(-{3,}|\*{3,})\s*$|>|\||:::|\\newpage\s*$|\[\[toc\]\]\s*$)/i;
// Doc properties: a front-matter block at the very top. `status` is shown as a coloured badge.
const STATUS: Record<string, string> = {
  draft: "gray", "in review": "amber", review: "amber", "in progress": "blue", proposed: "blue", open: "blue",
  approved: "green", accepted: "green", final: "green", done: "green", published: "green", "on track": "green", active: "green",
  blocked: "red", rejected: "red", "off track": "red", "at risk": "amber", superseded: "gray", archived: "gray", deprecated: "gray",
};
export type DocProps = { key: string; value: string }[];
export function frontMatter(markdown: string): { props: DocProps; body: string } {
  const m = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(markdown);
  if (!m) return { props: [], body: markdown };
  const props: DocProps = [];
  for (const line of m[1].split("\n")) {
    const kv = /^\s*([A-Za-z][\w -]{0,40}?)\s*:\s*(.*)$/.exec(line);
    // Not a list of properties after all (e.g. a doc that starts with a rule): leave it alone.
    if (!kv) {
      if (line.trim()) return { props: [], body: markdown };
      continue;
    }
    props.push({ key: kv[1].trim(), value: kv[2].trim().replace(/^["']|["']$/g, "") });
  }
  return props.length ? { props: props.slice(0, 30), body: markdown.slice(m[0].length) } : { props: [], body: markdown };
}
const propsHtml = (props: DocProps) =>
  `<dl class="doc-props">${props
    .map(({ key, value }) => {
      const label = key.replace(/[_-]+/g, " ").replace(/^./, (c) => c.toUpperCase());
      const v = /^status$/i.test(key) ? `<span class="badge badge-${STATUS[value.toLowerCase()] ?? "gray"}">${esc(value)}</span>` : inline(value);
      return `<div><dt>${esc(label)}</dt><dd>${v}</dd></div>`;
    })
    .join("")}</dl>`;
// A task line, as the toggle in tasks.ts finds it: inside quotes and lists, outside code blocks.
export const TASK_LINE = /^((?:\s*>\s?)*\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\](\s)/;

function cells(row: string) {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));
}
type Ctx = { tasks: number };
function list(lines: string[], ctx: Ctx): string {
  // Items at the first item's indent; deeper lines belong to the item above them.
  const base = listItem.exec(lines[0])![1].length;
  const ordered = /^\d/.test(listItem.exec(lines[0])![2]);
  const items: { text: string; children: string[] }[] = [];
  for (const line of lines) {
    const m = listItem.exec(line);
    if (m && m[1].length <= base) items.push({ text: m[3], children: [] });
    else if (items.length) items[items.length - 1].children.push(line);
  }
  const start = ordered ? Number(/^\d+/.exec(listItem.exec(lines[0])![2])![0]) : 1;
  const tag = ordered ? "ol" : "ul";
  const body = items
    .map(({ text, children }) => {
      const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
      const n = task ? ctx.tasks++ : -1;
      const nested = children.some((c) => listItem.test(c)) ? list(children.filter((c) => c.trim()), ctx) : children.map((c) => " " + inline(c.trim())).join("");
      if (task)
        return `<li class="task${task[1] !== " " ? " done" : ""}"><input type="checkbox" data-task="${n}" disabled${task[1] !== " " ? " checked" : ""}> ${inline(task[2])}${nested}</li>`;
      return `<li>${inline(text)}${nested}</li>`;
    })
    .join("");
  return `<${tag}${ordered && start !== 1 ? ` start="${start}"` : ""}>${body}</${tag}>`;
}

export function render(markdown: string): { html: string; headings: Heading[]; props: DocProps; tasks: number } {
  const { props, body } = frontMatter(markdown.replace(/\r\n?/g, "\n"));
  const ctx: Ctx = { tasks: 0 };
  const headings: Heading[] = [];
  let html = blocks(body.split("\n"), ctx, headings, new Map());
  // The table of contents is filled in last, once every heading is known.
  const toc = headings.filter((h) => h.level > 1);
  html = html.replace(/<nav class="toc"><\/nav>/g, () =>
    toc.length ? `<nav class="toc" aria-label="Contents"><p>Contents</p>${toc.map((h) => `<a href="#${h.id}" class="l${h.level}">${inline(h.text)}</a>`).join("")}</nav>` : "",
  );
  return { html: (props.length ? propsHtml(props) + "\n" : "") + html, headings, props, tasks: ctx.tasks };
}

// Lines up to a closing ::: at the same depth (nested :::blocks inside are kept whole).
function container(lines: string[], from: number) {
  const inner: string[] = [];
  let depth = 1,
    i = from;
  for (; i < lines.length; i++) {
    const l = lines[i].trim();
    if (/^:::\s*[a-z]/i.test(l)) depth++;
    else if (/^:::\s*$/.test(l) && --depth === 0) break;
    inner.push(lines[i]);
  }
  return { inner, next: i + 1 };
}

function blocks(lines: string[], ctx: Ctx, headings: Heading[], used: Map<string, number>): string {
  const out: string[] = [];
  const sub = (md: string[]) => blocks(md, ctx, headings, used);
  for (let i = 0; i < lines.length; ) {
    const l = lines[i];
    const directive = /^:::\s*(details|columns)\b\s*(.*)$/i.exec(l.trim());
    if (directive) {
      const { inner, next } = container(lines, i + 1);
      i = next;
      if (directive[1].toLowerCase() === "details") {
        out.push(`<details class="details"><summary>${inline(directive[2].trim() || "Details")}</summary>${sub(inner)}</details>`);
      } else {
        const cols: string[][] = [[]];
        for (const line of inner) if (/^\+{3,}\s*$/.test(line.trim())) cols.push([]); else cols[cols.length - 1].push(line);
        out.push(`<div class="columns" style="--cols:${Math.min(cols.length, 4)}">${cols.slice(0, 4).map((c) => `<div>${sub(c)}</div>`).join("")}</div>`);
      }
      continue;
    }
    if (/^\[\[toc\]\]\s*$/i.test(l.trim())) {
      out.push('<nav class="toc"></nav>');
      i++;
      continue;
    }
    if (/^\\newpage\s*$/.test(l.trim())) {
      out.push('<div class="pagebreak" aria-hidden="true"></div>');
      i++;
      continue;
    }
    const fence = /^```\s*([A-Za-z0-9_+-]*)\s*$/.exec(l);
    if (fence) {
      const code: string[] = [];
      for (i++; i < lines.length && !/^```\s*$/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      if (fence[1].toLowerCase() === "chart") out.push(chartHtml(code.join("\n")));
      else out.push(`<pre${fence[1] ? ` data-lang="${esc(fence[1])}"` : ""}><code>${esc(code.join("\n"))}</code></pre>`);
    } else if (/^#{1,4}\s/.test(l)) {
      const level = l.indexOf(" ");
      const text = l.slice(level + 1).replace(/\s+#+\s*$/, "").trim();
      const base = slugify(text);
      const n = used.get(base) ?? 0;
      used.set(base, n + 1);
      const id = n ? `${base}-${n}` : base;
      headings.push({ level, text, id });
      out.push(`<h${level} id="${id}">${inline(text)}</h${level}>`);
      i++;
    } else if (/^(-{3,}|\*{3,})\s*$/.test(l)) {
      out.push("<hr>");
      i++;
    } else if (l.startsWith(">")) {
      const quote: string[] = [];
      for (; i < lines.length && lines[i].startsWith(">"); i++) quote.push(lines[i].replace(/^>\s?/, ""));
      const kind = CALLOUT.exec(quote[0] || "");
      if (kind) {
        const k = kind[1].toUpperCase();
        // An optional title after the marker: > [!DECISION] Ship in March
        out.push(`<aside class="callout callout-${k.toLowerCase()}"><p class="callout-title">${kind[2].trim() ? inline(kind[2].trim()) : CALLOUTS[k]}</p>${sub(quote.slice(1))}</aside>`);
      } else out.push(`<blockquote>${sub(quote)}</blockquote>`);
    } else if (l.trim().startsWith("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      const head = cells(l);
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : ""));
      const at = (n: number) => (align[n] ? ` style="text-align:${align[n]}"` : "");
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].trim().startsWith("|"); i++) rows.push(cells(lines[i]));
      out.push(
        `<div class="table"><table><thead><tr>${head.map((c, n) => `<th${at(n)}>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows
          .map((r) => `<tr>${head.map((_c, n) => `<td${at(n)}>${inline(r[n] ?? "")}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`,
      );
    } else if (listItem.test(l)) {
      const block: string[] = [];
      const first = listItem.exec(l)!;
      // A numbered item after bullets (or the reverse) at the same indent starts a new list.
      const sameKind = (line: string) => {
        const m = listItem.exec(line);
        return !m || m[1].length > first[1].length || /^\d/.test(m[2]) === /^\d/.test(first[2]);
      };
      for (; i < lines.length && sameKind(lines[i]) && (listItem.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && block.length) || (!lines[i].trim() && i + 1 < lines.length && /^\s+([-*+]|\d+[.)])\s/.test(lines[i + 1]))); i++)
        block.push(lines[i]);
      out.push(list(block.filter((b) => b.trim()), ctx));
    } else if (!l.trim()) {
      i++;
    } else {
      const para: string[] = [];
      for (; i < lines.length && lines[i].trim() && !special.test(lines[i]); i++) para.push(lines[i].trim());
      if (!para.length) {
        // A line that looks special but isn't a block (e.g. a lone "|"): show it as text.
        para.push(lines[i].trim());
        i++;
      }
      out.push(`<p>${para.map(inline).join(" ")}</p>`);
    }
  }
  return out.join("\n");
}

// Plain text of a doc, for search snippets and agents' summaries.
export const plain = (markdown: string) =>
  frontMatter(markdown)
    .body.replace(/:::\s*\w*/g, " ")
    .replace(/:badge\[([^\]]*)\](\{\w+\})?/g, "$1")
    .replace(/\[\[toc\]\]|\\newpage/gi, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`|~-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
