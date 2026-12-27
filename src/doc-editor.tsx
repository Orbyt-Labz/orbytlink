// The doc editor (src/doc-page.tsx): Markdown, which agents write too, with a toolbar that inserts
// every block the renderer knows (callouts, tables, tasks, badges, columns, charts…), a live
// preview drawn by the same renderer the server uses (server/docs/render.ts), a visual editor
// for tables, and a draft kept in the browser so a closed tab loses nothing.
import { useDeferredValue, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { render } from "../server/docs/render";
import { Bold, ChartLine, ChevronDown, Code2, Heading, Highlighter, Italic, Link2 as Link, List, ListChecks, ListOrdered, Minus, Plus, Quote, Table, Tag, Trash2 as Trash, X } from "./icons";

type ModalType = ComponentType<{ title: string; subtitle?: string; children: ReactNode; onClose: () => void; wide?: boolean }>;
type Edit = { text: string; select?: [number, number] };

const DRAFT = (id: string) => `orbytlink:doc-draft:${id}`;
export function savedDraft(id: string, version: number): string | null {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT(id)) || "null");
    return d && d.version === version && typeof d.text === "string" ? d.text : null;
  } catch {
    return null;
  }
}
export function clearDraft(id: string) {
  try {
    localStorage.removeItem(DRAFT(id));
  } catch {
    // nothing kept
  }
}

// Text changes, each returning the new text and what to select after it.
const lineStart = (t: string, at: number) => t.lastIndexOf("\n", at - 1) + 1;
function wrap(t: string, s: number, e: number, before: string, after: string, placeholder: string): Edit {
  const inner = t.slice(s, e) || placeholder;
  // Already wrapped: unwrap.
  if (t.slice(s - before.length, s) === before && t.slice(e, e + after.length) === after)
    return { text: t.slice(0, s - before.length) + t.slice(s, e) + t.slice(e + after.length), select: [s - before.length, e - before.length] };
  return { text: t.slice(0, s) + before + inner + after + t.slice(e), select: [s + before.length, s + before.length + inner.length] };
}
// Put a prefix on every selected line (or take it off when all have it).
function prefixLines(t: string, s: number, e: number, prefix: (n: number) => string, test: RegExp): Edit {
  const from = lineStart(t, s);
  const to = e > s && t[e - 1] === "\n" ? e - 1 : e;
  const end = t.indexOf("\n", to) < 0 ? t.length : t.indexOf("\n", to);
  const lines = t.slice(from, end).split("\n");
  const all = lines.every((l) => test.test(l));
  const out = lines.map((l, n) => (all ? l.replace(test, "") : prefix(n) + l.replace(test, ""))).join("\n");
  return { text: t.slice(0, from) + out + t.slice(end), select: [from, from + out.length] };
}
// A block on its own lines, with blank lines around it.
function block(t: string, s: number, e: number, md: string, selectFrom?: number, selectLength?: number): Edit {
  const before = t.slice(0, s).replace(/\n*$/, ""),
    after = t.slice(e).replace(/^\n*/, "");
  const head = before ? `${before}\n\n` : "";
  const text = `${head}${md}\n\n${after}`.replace(/\n+$/, "\n");
  const at = head.length + (selectFrom ?? md.length);
  return { text, select: [at, at + (selectLength ?? 0)] };
}

const CALLOUTS = [
  ["SUMMARY", "Summary: the bottom line"],
  ["DECISION", "Decision"],
  ["NOTE", "Note"],
  ["TIP", "Tip"],
  ["IMPORTANT", "Important"],
  ["WARNING", "Warning"],
  ["CAUTION", "Caution"],
  ["QUESTION", "Open question"],
] as const;
const BADGES = [
  ["green", "On track"],
  ["amber", "At risk"],
  ["red", "Blocked"],
  ["blue", "In progress"],
  ["gray", "Not started"],
] as const;

// A small dropdown for the toolbar.
function Menu({ label, icon, children }: { label: string; icon: ReactNode; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", off);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", off);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      <button type="button" className="tool" title={label} aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        {icon}
        <ChevronDown size={12} />
      </button>
      {open && (
        <div className="menu-list" role="menu">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function DocEditor({
  id,
  version,
  value,
  onChange,
  onSave,
  Modal,
}: {
  id: string;
  version: number;
  value: string;
  onChange: (text: string) => void;
  onSave: () => void;
  Modal: ModalType;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [view, setView] = useState<"write" | "split" | "preview">(() => (window.innerWidth >= 1100 ? "split" : "write")),
    [table, setTable] = useState<{ rows: string[][]; align: string[]; from: number; to: number } | null>(null);
  const preview = useDeferredValue(value);
  const html = render(preview).html;
  // Keep a draft in the browser while editing.
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        localStorage.setItem(DRAFT(id), JSON.stringify({ version, text: value, at: Date.now() }));
      } catch {
        // storage full or blocked: nothing kept
      }
    }, 400);
    return () => clearTimeout(t);
  }, [id, version, value]);

  const apply = (fn: (t: string, s: number, e: number) => Edit) => {
    const el = area.current;
    if (!el) return;
    const r = fn(value, el.selectionStart, el.selectionEnd);
    onChange(r.text);
    requestAnimationFrame(() => {
      el.focus();
      if (r.select) el.setSelectionRange(r.select[0], r.select[1]);
    });
  };
  const link = () =>
    apply((t, s, e) => {
      const label = t.slice(s, e) || "link text";
      const md = `[${label}](https://)`;
      return { text: t.slice(0, s) + md + t.slice(e), select: [s + label.length + 3, s + md.length - 1] };
    });
  // The Markdown table around the cursor, if any, for the table editor.
  const openTable = () => {
    const el = area.current!;
    const lines = value.split("\n");
    let pos = 0,
      at = 0;
    for (; at < lines.length; at++) {
      if (pos + lines[at].length >= el.selectionStart) break;
      pos += lines[at].length + 1;
    }
    const isRow = (l?: string) => !!l && l.trim().startsWith("|");
    if (isRow(lines[at])) {
      let a = at,
        b = at;
      while (isRow(lines[a - 1])) a--;
      while (isRow(lines[b + 1])) b++;
      const cells = (l: string) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim());
      const rows = lines.slice(a, b + 1).map(cells);
      if (rows.length >= 2 && rows[1].every((c) => /^:?-{2,}:?$/.test(c))) {
        const align = rows[1].map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : "left"));
        const from = lines.slice(0, a).join("\n").length + (a ? 1 : 0);
        const to = from + lines.slice(a, b + 1).join("\n").length;
        const body = [rows[0], ...rows.slice(2)];
        const width = Math.max(...body.map((r) => r.length));
        setTable({ rows: body.map((r) => Array.from({ length: width }, (_x, n) => r[n] ?? "")), align: Array.from({ length: width }, (_x, n) => align[n] ?? "left"), from, to });
        return;
      }
    }
    setTable({ rows: [["Column 1", "Column 2", "Column 3"], ["", "", ""], ["", "", ""]], align: ["left", "left", "left"], from: el.selectionStart, to: el.selectionEnd });
  };
  const tool = (label: string, icon: ReactNode, fn: () => void, shortcut?: string) => (
    <button type="button" className="tool" title={shortcut ? `${label} (${shortcut})` : label} aria-label={label} onMouseDown={(e) => e.preventDefault()} onClick={fn}>
      {icon}
    </button>
  );
  const hasProps = /^---[ \t]*\n[\s\S]*?\n---/.test(value);
  return (
    <div className={`doc-editor view-${view}`}>
      <div className="doc-toolbar" role="toolbar" aria-label="Formatting">
        {tool("Heading", <Heading size={16} />, () => apply((t, s, e) => prefixLines(t, s, e, () => "## ", /^#{1,4}\s/)))}
        {tool("Bold", <Bold size={16} />, () => apply((t, s, e) => wrap(t, s, e, "**", "**", "bold text")), "⌘B")}
        {tool("Italic", <Italic size={16} />, () => apply((t, s, e) => wrap(t, s, e, "*", "*", "italic text")), "⌘I")}
        {tool("Highlight", <Highlighter size={16} />, () => apply((t, s, e) => wrap(t, s, e, "==", "==", "highlighted")))}
        {tool("Link", <Link size={16} />, link, "⌘K")}
        <span className="tool-sep" />
        {tool("Bulleted list", <List size={16} />, () => apply((t, s, e) => prefixLines(t, s, e, () => "- ", /^\s*[-*+]\s(?!\[)/)))}
        {tool("Numbered list", <ListOrdered size={16} />, () => apply((t, s, e) => prefixLines(t, s, e, (n) => `${n + 1}. `, /^\s*\d+[.)]\s/)))}
        {tool("Task list", <ListChecks size={16} />, () => apply((t, s, e) => prefixLines(t, s, e, () => "- [ ] ", /^\s*[-*+]\s\[[ xX]\]\s/)))}
        {tool("Quote", <Quote size={16} />, () => apply((t, s, e) => prefixLines(t, s, e, () => "> ", /^>\s?/)))}
        <span className="tool-sep" />
        {tool("Table", <Table size={16} />, openTable)}
        <Menu label="Callout" icon={<span className="tool-text">Callout</span>}>
          {(close) =>
            CALLOUTS.map(([k, label]) => (
              <button
                key={k}
                role="menuitem"
                onClick={() => {
                  close();
                  apply((t, s, e) => {
                    const inner = t.slice(s, e).trim() || "Write it here.";
                    return block(t, s, e, `> [!${k}]\n${inner.split("\n").map((l) => `> ${l}`).join("\n")}`, k.length + 7, inner.length);
                  });
                }}
              >
                {label}
              </button>
            ))
          }
        </Menu>
        <Menu label="Status badge" icon={<Tag size={16} />}>
          {(close) =>
            BADGES.map(([color, label]) => (
              <button
                key={color}
                role="menuitem"
                onClick={() => {
                  close();
                  apply((t, s, e) => {
                    const text = t.slice(s, e) || label;
                    const md = `:badge[${text}]{${color}}`;
                    return { text: t.slice(0, s) + md + t.slice(e), select: [s + 7, s + 7 + text.length] };
                  });
                }}
              >
                <span className={`badge badge-${color}`}>{label}</span>
              </button>
            ))
          }
        </Menu>
        <Menu label="Insert" icon={<Plus size={16} />}>
          {(close) => {
            const item = (label: string, fn: (t: string, s: number, e: number) => Edit) => (
              <button
                role="menuitem"
                onClick={() => {
                  close();
                  apply(fn);
                }}
              >
                {label}
              </button>
            );
            return (
              <>
                {!hasProps &&
                  item("Doc properties (status, owner…)", (t) => {
                    const md = "---\nstatus: Draft\nowner: \nreviewers: \n---\n";
                    return { text: md + t.replace(/^\n+/, ""), select: [26, 26] };
                  })}
                {item("Table of contents", (t, s, e) => block(t, s, e, "[[toc]]"))}
                {item("Collapsible section", (t, s, e) => block(t, s, e, `:::details Details\n${t.slice(s, e).trim() || "Hidden until opened."}\n:::`, 11, 7))}
                {item("Two columns", (t, s, e) => block(t, s, e, ":::columns\nLeft column\n+++\nRight column\n:::", 11, 11))}
                {item("Chart", (t, s, e) => block(t, s, e, '```chart\n{"type":"bar","title":"Title","x":["Q1","Q2","Q3"],"series":[{"name":"Revenue","values":[120,150,190]}]}\n```', 33, 5))}
                {item("Code block", (t, s, e) => block(t, s, e, `\`\`\`\n${t.slice(s, e) || "code"}\n\`\`\``, 4, (t.slice(s, e) || "code").length))}
                {item("Image (https link)", (t, s, e) => {
                  const md = "![Describe the image](https://)";
                  return { text: t.slice(0, s) + md + t.slice(e), select: [s + 2, s + 20] };
                })}
                {item("Divider", (t, s, e) => block(t, s, e, "---"))}
                {item("Page break (print and PDF)", (t, s, e) => block(t, s, e, "\\newpage"))}
              </>
            );
          }}
        </Menu>
        {tool("Code", <Code2 size={16} />, () => apply((t, s, e) => wrap(t, s, e, "`", "`", "code")))}
        {tool("Divider", <Minus size={16} />, () => apply((t, s, e) => block(t, s, e, "---")))}
        {tool("Chart", <ChartLine size={16} />, () => apply((t, s, e) => block(t, s, e, '```chart\n{"type":"line","title":"Title","x":["Jan","Feb","Mar"],"series":[{"name":"Users","values":[120,180,260]}]}\n```', 34, 5)))}
        <div className="segmented doc-view-switch" role="radiogroup" aria-label="Editor view">
          {(["write", "split", "preview"] as const).map((v) => (
            <button key={v} type="button" role="radio" aria-checked={view === v} className={view === v ? "active" : ""} onClick={() => setView(v)}>
              {v === "write" ? "Write" : v === "split" ? "Split" : "Preview"}
            </button>
          ))}
        </div>
      </div>
      <div className="doc-editor-panes">
        <textarea
          ref={area}
          className="markdown-editor docpage-editor"
          aria-label="Doc text (Markdown)"
          value={value}
          spellCheck
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            const mod = e.metaKey || e.ctrlKey;
            if (mod && e.key === "s") {
              e.preventDefault();
              onSave();
            } else if (mod && e.key === "b") {
              e.preventDefault();
              apply((t, s, en) => wrap(t, s, en, "**", "**", "bold text"));
            } else if (mod && e.key === "i") {
              e.preventDefault();
              apply((t, s, en) => wrap(t, s, en, "*", "*", "italic text"));
            } else if (mod && e.key === "k") {
              e.preventDefault();
              link();
            } else if (e.key === "Enter" && !e.shiftKey && !mod) {
              // Continue a list on Enter; an empty item ends it.
              const el = e.currentTarget;
              const s = el.selectionStart;
              const line = value.slice(lineStart(value, s), s);
              const m = /^(\s*)([-*+] \[[ xX]\] |[-*+] |(\d+)[.)] |> )/.exec(line);
              if (!m || el.selectionEnd !== s) return;
              e.preventDefault();
              if (line.trim() === m[0].trim()) {
                const from = lineStart(value, s);
                onChange(value.slice(0, from) + value.slice(s));
                requestAnimationFrame(() => el.setSelectionRange(from, from));
                return;
              }
              const next = m[3] ? `${m[1]}${Number(m[3]) + 1}. ` : m[0].replace(/\[[xX]\]/, "[ ]");
              const text = `${value.slice(0, s)}\n${next}${value.slice(s)}`;
              onChange(text);
              requestAnimationFrame(() => el.setSelectionRange(s + 1 + next.length, s + 1 + next.length));
            }
          }}
          autoFocus
        />
        {/* The renderer escapes every piece of doc text; only its own tags remain. */}
        <div className="doc-preview">
          <article className="doc-body" dangerouslySetInnerHTML={{ __html: html || "<p class='muted'>Nothing to preview yet.</p>" }} />
        </div>
      </div>
      <small className="docpage-hint">Markdown. Select text and use the toolbar, or type it: **bold**, - lists, | tables |. ⌘S saves. Your draft is kept in this browser until you save.</small>
      {table && (
        <TableEditor
          Modal={Modal}
          initial={table}
          onClose={() => setTable(null)}
          onDone={(md) => {
            const { from, to } = table;
            setTable(null);
            const replacing = value.slice(from, to).trim().startsWith("|");
            const r = replacing ? { text: value.slice(0, from) + md + value.slice(to), select: [from, from + md.length] as [number, number] } : block(value, from, to, md);
            onChange(r.text);
            requestAnimationFrame(() => {
              area.current?.focus();
              if (r.select) area.current?.setSelectionRange(r.select[0], r.select[0]);
            });
          }}
        />
      )}
    </div>
  );
}

// A grid editor for one Markdown table: cells, rows, columns and column alignment.
function TableEditor({ Modal, initial, onClose, onDone }: { Modal: ModalType; initial: { rows: string[][]; align: string[] }; onClose: () => void; onDone: (markdown: string) => void }) {
  const [rows, setRows] = useState(initial.rows),
    [align, setAlign] = useState(initial.align);
  const width = rows[0]?.length ?? 0;
  const set = (r: number, c: number, v: string) => setRows(rows.map((row, i) => (i === r ? row.map((x, j) => (j === c ? v : x)) : row)));
  const addCol = () => {
    setRows(rows.map((r, i) => [...r, i === 0 ? `Column ${width + 1}` : ""]));
    setAlign([...align, "left"]);
  };
  const removeCol = (c: number) => {
    if (width <= 1) return;
    setRows(rows.map((r) => r.filter((_x, j) => j !== c)));
    setAlign(align.filter((_x, j) => j !== c));
  };
  const markdown = () => {
    const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ").trim();
    const line = (r: string[]) => `| ${r.map(cell).join(" | ")} |`;
    const sep = `|${align.map((a) => (a === "center" ? ":--:" : a === "right" ? "--:" : ":--")).join("|")}|`;
    return [line(rows[0]), sep, ...rows.slice(1).map(line)].join("\n");
  };
  return (
    <Modal title="Table" subtitle="The first row is the header. Readers can sort and filter the table." onClose={onClose} wide>
      <div className="form-body">
        <div className="table-editor">
          <table>
            <thead>
              <tr>
                {align.map((a, c) => (
                  <th key={c}>
                    <select className="table-select" aria-label={`Column ${c + 1} alignment`} value={a} onChange={(e) => setAlign(align.map((x, j) => (j === c ? e.target.value : x)))}>
                      <option value="left">Left</option>
                      <option value="center">Center</option>
                      <option value="right">Right</option>
                    </select>
                    <button type="button" className="icon-button" aria-label={`Remove column ${c + 1}`} title="Remove column" disabled={width <= 1} onClick={() => removeCol(c)}>
                      <X size={14} />
                    </button>
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className={i === 0 ? "header-row" : ""}>
                  {r.map((v, c) => (
                    <td key={c}>
                      <input aria-label={`Row ${i + 1}, column ${c + 1}`} value={v} onChange={(e) => set(i, c, e.target.value)} placeholder={i === 0 ? "Header" : ""} />
                    </td>
                  ))}
                  <td>
                    {i > 0 && (
                      <button type="button" className="icon-button" aria-label={`Remove row ${i + 1}`} title="Remove row" onClick={() => setRows(rows.filter((_x, j) => j !== i))}>
                        <Trash size={14} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="table-editor-actions">
          <button type="button" className="secondary compact" onClick={() => setRows([...rows, Array.from({ length: width }, () => "")])}>
            <Plus size={14} /> Row
          </button>
          <button type="button" className="secondary compact" onClick={addCol}>
            <Plus size={14} /> Column
          </button>
        </div>
        <div className="form-footer">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="primary" onClick={() => onDone(markdown())}>
            Insert table
          </button>
        </div>
      </div>
    </Modal>
  );
}
