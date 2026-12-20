// Docs are Markdown. This turns one into HTML for the doc view inside agents and the shared page.
// It is the only place doc text becomes HTML: every piece of text is escaped, and only the tags
// written here are produced, so a doc can't carry scripts, styles or event handlers. Links must
// be http(s) or mailto, and images https.
//
// Supported: # headings (1–4), paragraphs, **bold**, *italic*, ~~strike~~, `code`, [links](url),
// ![images](https://…), - and 1. lists (nested by indent, - [ ] / - [x] tasks), > quotes,
// > [!NOTE] / [!TIP] / [!WARNING] / [!IMPORTANT] / [!CAUTION] callouts, ``` code blocks,
// | tables | with :--: alignment, --- rules, and ```chart blocks (chart.ts).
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
const marks = (s: string) =>
  s
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_([^_\s][^_]*)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>");

const CALLOUTS: Record<string, string> = { NOTE: "Note", TIP: "Tip", IMPORTANT: "Important", WARNING: "Warning", CAUTION: "Caution" };
const listItem = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const special = /^(#{1,4}\s|```|\s*([-*+]|\d+[.)])\s|(-{3,}|\*{3,})\s*$|>|\|)/;

function cells(row: string) {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));
}
function list(lines: string[]): string {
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
      const nested = children.some((c) => listItem.test(c)) ? list(children.filter((c) => c.trim())) : children.map((c) => " " + inline(c.trim())).join("");
      if (task)
        return `<li class="task"><input type="checkbox" disabled${task[1] !== " " ? " checked" : ""}> ${inline(task[2])}${nested}</li>`;
      return `<li>${inline(text)}${nested}</li>`;
    })
    .join("");
  return `<${tag}${ordered && start !== 1 ? ` start="${start}"` : ""}>${body}</${tag}>`;
}

export function render(markdown: string): { html: string; headings: Heading[] } {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  const headings: Heading[] = [];
  const used = new Map<string, number>();
  for (let i = 0; i < lines.length; ) {
    const l = lines[i];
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
      const kind = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i.exec(quote[0] || "");
      if (kind) {
        const k = kind[1].toUpperCase();
        out.push(`<aside class="callout callout-${k.toLowerCase()}"><p class="callout-title">${CALLOUTS[k]}</p>${render(quote.slice(1).join("\n")).html}</aside>`);
      } else out.push(`<blockquote>${render(quote.join("\n")).html}</blockquote>`);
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
      out.push(list(block.filter((b) => b.trim())));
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
  return { html: out.join("\n"), headings };
}

// Plain text of a doc, for search snippets and agents' summaries.
export const plain = (markdown: string) =>
  markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`|~-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
