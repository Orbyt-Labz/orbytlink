// Comments on a doc (src/doc-page.tsx): threads anchored to a quote of the doc's text, the way
// reviewers comment in Google Docs or Word. A thread keeps its quote with a little of the text
// before and after it, found again in the rendered doc and highlighted; when the text it was on
// has changed, the thread stays in the panel, marked as such. The server keeps the threads
// (server/docs/service.ts); people who can comment or edit see them.
import { useEffect, useRef, useState } from "react";
import { Check, LoaderCircle, MessageSquare, RotateCcw, Trash2 as Trash, X } from "./icons";

type Data = Record<string, any>;
type Call = (path: string, body?: unknown, method?: string) => Promise<any>;
export type Anchor = { quote: string; prefix: string; suffix: string };

const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

// The doc's text as one string, with where each text node starts in it. Controls the page adds
// (table filters and the like, marked data-ui) aren't part of the text.
function textIndex(root: HTMLElement) {
  const nodes: { node: Text; start: number }[] = [];
  let text = "";
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => ((n.parentElement?.closest("[data-ui], svg, .chart-data") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)),
  });
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    nodes.push({ node: n, start: text.length });
    text += n.data;
  }
  return { nodes, text };
}

// The quote, prefix and suffix of a selection inside the doc, or null when it isn't in the doc.
export function anchorOf(root: HTMLElement, range: Range): Anchor | null {
  if (!root.contains(range.commonAncestorContainer)) return null;
  const { nodes, text } = textIndex(root);
  const offset = (container: Node, at: number) => {
    if (container.nodeType === Node.TEXT_NODE) {
      const hit = nodes.find((n) => n.node === container);
      return hit ? hit.start + at : null;
    }
    // A selection boundary between elements: the first text node at or after it.
    const child = container.childNodes[at] ?? null;
    const after = nodes.find((n) => (child ? child === n.node || child.contains(n.node) || !!(child.compareDocumentPosition(n.node) & Node.DOCUMENT_POSITION_FOLLOWING) : !!(container.compareDocumentPosition(n.node) & Node.DOCUMENT_POSITION_FOLLOWING)));
    return after ? after.start : text.length;
  };
  const start = offset(range.startContainer, range.startOffset),
    end = offset(range.endContainer, range.endOffset);
  if (start === null || end === null || end <= start) return null;
  const quote = text.slice(start, end);
  if (!quote.trim()) return null;
  // Trim spaces off the ends, so the quote starts and ends on words.
  const lead = quote.length - quote.trimStart().length,
    trail = quote.length - quote.trimEnd().length;
  const s = start + lead,
    e = end - trail;
  return { quote: text.slice(s, Math.min(e, s + 500)), prefix: text.slice(Math.max(0, s - 40), s), suffix: text.slice(e, e + 40) };
}

// Where a quote is in the doc now: of all its occurrences, the one whose surrounding text best
// matches what was around it when the comment was made.
function locate(text: string, a: { quote: string; prefix?: string | null; suffix?: string | null }) {
  if (!a.quote) return -1;
  let best = -1,
    bestScore = -1;
  for (let at = text.indexOf(a.quote); at >= 0; at = text.indexOf(a.quote, at + 1)) {
    let score = 0;
    const before = text.slice(0, at),
      after = text.slice(at + a.quote.length);
    const p = a.prefix ?? "",
      s = a.suffix ?? "";
    while (score < p.length && before[before.length - 1 - score] === p[p.length - 1 - score]) score++;
    let k = 0;
    while (k < s.length && after[k] === s[k]) k++;
    if (score + k > bestScore) [best, bestScore] = [at, score + k];
  }
  return best;
}

// Mark each open thread's quote in the doc. Returns the ids of threads whose text is gone.
export function highlight(root: HTMLElement, threads: Data[], active: string | null): Set<string> {
  for (const m of Array.from(root.querySelectorAll("mark.comment-anchor"))) {
    const parent = m.parentNode!;
    while (m.firstChild) parent.insertBefore(m.firstChild, m);
    parent.removeChild(m);
    parent.normalize();
  }
  const missing = new Set<string>();
  for (const t of threads) {
    if (!t.quote || t.resolved) continue;
    const { nodes, text } = textIndex(root);
    const at = locate(text, { quote: t.quote, prefix: t.prefix, suffix: t.suffix });
    if (at < 0) {
      missing.add(t.id);
      continue;
    }
    const end = at + t.quote.length;
    for (const { node, start } of nodes) {
      // The node's length before it is split below.
      const length = node.data.length;
      const from = Math.max(at, start),
        to = Math.min(end, start + length);
      if (from >= to) continue;
      let target = node;
      if (from > start) target = target.splitText(from - start);
      if (to < start + length) target.splitText(to - from);
      const mark = document.createElement("mark");
      mark.className = `comment-anchor${t.id === active ? " active" : ""}`;
      mark.dataset.thread = t.id;
      target.parentNode!.insertBefore(mark, target);
      mark.appendChild(target);
    }
  }
  return missing;
}

// Comment text with @email mentions shown as such. Plain text otherwise (React escapes it).
function Body({ text }: { text: string }) {
  const parts = text.split(/(@[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g);
  return (
    <p className="comment-body">
      {parts.map((p, n) => (n % 2 ? <span key={n} className="mention">{p}</span> : p))}
    </p>
  );
}

function Composer({ placeholder, busy, onSend, onCancel, autoFocus }: { placeholder: string; busy: boolean; onSend: (text: string) => Promise<unknown>; onCancel?: () => void; autoFocus?: boolean }) {
  const [text, setText] = useState("");
  const send = () => {
    if (!text.trim() || busy) return;
    void onSend(text.trim()).then(() => setText(""), () => undefined);
  };
  return (
    <div className="comment-composer">
      <textarea
        rows={2}
        placeholder={placeholder}
        value={text}
        autoFocus={autoFocus}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
          if (e.key === "Escape" && onCancel) onCancel();
        }}
        aria-label={placeholder}
      />
      <div className="comment-composer-actions">
        {onCancel && (
          <button className="text-button" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
        <button className="compact primary" onClick={send} disabled={busy || !text.trim()}>
          {busy ? <LoaderCircle className="spin" size={14} /> : "Comment"}
        </button>
      </div>
    </div>
  );
}

export function CommentsPanel({
  id,
  call,
  data,
  missing,
  draft,
  active,
  onActive,
  onChange,
  onDraftDone,
  onClose,
  notify,
}: {
  id: string;
  call: Call;
  data: Data | null;
  missing: Set<string>;
  draft: Anchor | null;
  active: string | null;
  onActive: (thread: string | null) => void;
  onChange: (data: Data) => void;
  onDraftDone: () => void;
  onClose: () => void;
  notify: (m: string) => void;
}) {
  const [showResolved, setShowResolved] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [replying, setReplying] = useState<string | null>(null),
    [general, setGeneral] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) list.current?.querySelector(`[data-thread-card="${active}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [active]);
  const run = async (fn: () => Promise<Data>, done?: string) => {
    setBusy(true);
    setError("");
    try {
      const r = await fn();
      onChange(r);
      if (r.note) notify(r.note);
      else if (done) notify(done);
      return r;
    } catch (e) {
      setError((e as Error).message);
      throw e;
    } finally {
      setBusy(false);
    }
  };
  const threads: Data[] = (data?.threads || []).filter((t: Data) => showResolved || !t.resolved);
  // Threads in the order their text appears in the doc, then those on the whole doc or on text
  // that's gone.
  const order = (t: Data) => {
    const el = document.querySelector(`mark.comment-anchor[data-thread="${t.id}"]`);
    return el ? el.getBoundingClientRect().top + window.scrollY : Number.MAX_SAFE_INTEGER - (t.createdAt || 0) / 1e6;
  };
  const sorted = [...threads].sort((a, b) => order(a) - order(b));
  return (
    <aside className="comments-panel" aria-label="Comments">
      <div className="comments-head">
        <strong>Comments</strong>
        <span className="tag">{data ? data.open : "…"} open</span>
        <label className="comments-resolved">
          <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Resolved
        </label>
        <button className="icon-button" aria-label="Close comments" title="Close" onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      {error && (
        <div className="auth-error comments-error" role="alert">
          {error}
        </div>
      )}
      <div className="comments-list" ref={list}>
        {draft && (
          <div className="comment-thread active">
            <blockquote className="comment-quote">{draft.quote}</blockquote>
            <Composer
              placeholder="Add a comment… @name@company.com to mention"
              busy={busy}
              autoFocus
              onCancel={onDraftDone}
              onSend={(body) => run(() => call(`/docs/${id}/comments`, { body, ...draft }), "Comment added").then((r) => { onDraftDone(); onActive(r.added); })}
            />
          </div>
        )}
        {!draft && (general ? (
          <div className="comment-thread active">
            <p className="comment-quote muted">On the whole doc</p>
            <Composer placeholder="Add a comment on the whole doc…" busy={busy} autoFocus onCancel={() => setGeneral(false)} onSend={(body) => run(() => call(`/docs/${id}/comments`, { body }), "Comment added").then(() => setGeneral(false))} />
          </div>
        ) : (
          <button className="secondary comments-new" onClick={() => setGeneral(true)}>
            <MessageSquare size={16} /> Comment on the doc
          </button>
        ))}
        {!data ? (
          <div className="comments-empty">
            <LoaderCircle className="spin" size={16} />
          </div>
        ) : !sorted.length && !draft ? (
          <p className="comments-empty muted">{showResolved ? "No comments yet." : "No open comments."} Select text in the doc to comment on it.</p>
        ) : (
          sorted.map((t) => (
            <div
              key={t.id}
              data-thread-card={t.id}
              className={`comment-thread${t.id === active ? " active" : ""}${t.resolved ? " resolved" : ""}`}
              onClick={() => onActive(t.id)}
            >
              {t.quote ? (
                <blockquote className="comment-quote">{t.quote}</blockquote>
              ) : (
                <p className="comment-quote muted">On the whole doc</p>
              )}
              {t.quote && missing.has(t.id) && !t.resolved && <small className="comment-orphan">The text this was on has changed.</small>}
              {t.comments.map((c: Data, n: number) => (
                <div className="comment" key={c.id}>
                  <div className="comment-meta">
                    <strong title={c.author}>{c.authorName}</strong>
                    <small>
                      {ago(c.createdAt)}
                      {c.editedAt ? " · edited" : ""}
                    </small>
                    {n === 0 && (
                      <button
                        className="icon-button"
                        title={t.resolved ? "Reopen" : "Resolve"}
                        aria-label={t.resolved ? "Reopen thread" : "Resolve thread"}
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void run(() => call(`/docs/${id}/comments/${t.id}/resolve`, { resolved: !t.resolved }), t.resolved ? "Reopened" : "Resolved").catch(() => undefined);
                        }}
                      >
                        {t.resolved ? <RotateCcw size={15} /> : <Check size={15} />}
                      </button>
                    )}
                    {c.canDelete && (
                      <button
                        className="icon-button"
                        title={n === 0 ? "Delete thread" : "Delete"}
                        aria-label={n === 0 ? "Delete thread" : "Delete comment"}
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (n === 0 && t.comments.length > 1 && !confirm("Delete this thread and its replies?")) return;
                          void run(() => call(`/docs/${id}/comments/${c.id}`, undefined, "DELETE"), "Deleted").catch(() => undefined);
                        }}
                      >
                        <Trash size={15} />
                      </button>
                    )}
                  </div>
                  <Body text={c.body} />
                </div>
              ))}
              {t.resolved && <small className="comment-resolved-by">Resolved by {t.resolvedBy}</small>}
              {replying === t.id ? (
                <Composer placeholder="Reply…" busy={busy} autoFocus onCancel={() => setReplying(null)} onSend={(body) => run(() => call(`/docs/${id}/comments`, { body, thread: t.id })).then(() => setReplying(null))} />
              ) : (
                <button
                  className="text-button comment-reply"
                  onClick={(e) => {
                    e.stopPropagation();
                    setReplying(t.id);
                  }}
                >
                  Reply
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </aside>
  );
}
