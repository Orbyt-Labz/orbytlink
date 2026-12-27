// A doc opened by its link (/d/<id>): the reading page for anyone who can open it, signed in or
// (for a public doc) not. Editors get the editor (src/doc-editor.tsx); reviewers comment on
// selected text (src/doc-comments.tsx); owners choose who can open it. Like the consent screen it
// stands alone, without the sidebar (docs/DESIGN.md §9). The doc's HTML is made by the server's
// renderer (server/docs/render.ts), which escapes all doc text.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { anchorOf, CommentsPanel, highlight, type Anchor } from "./doc-comments";
import { clearDraft, DocEditor, savedDraft } from "./doc-editor";
import { ArrowLeft, Clock3 as Clock, Download, Ellipsis, Globe, Link2 as Link, LoaderCircle, LockKeyhole, MessageSquare, Printer, SquarePen, Trash2 as Trash, Users, X } from "./icons";

type Data = Record<string, any>;
type Call = (path: string, body?: unknown, method?: string) => Promise<any>;
type ModalType = ComponentType<{ title: string; subtitle?: string; children: ReactNode; onClose: () => void; wide?: boolean }>;
const when = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const ROLES: Record<string, string> = { view: "Can view", comment: "Can comment", edit: "Can edit" };
const ROLE_TAG: Record<string, string> = { view: "View only", comment: "Can comment" };

// A doc link opened while signed out survives sign-in (including Google's redirect back to /).
const DOC_KEY = "orbytlink:doc";
export function docFromPath() {
  const m = /^\/d\/([A-Za-z0-9_-]{8,40})\/?$/.exec(location.pathname);
  try {
    if (m) sessionStorage.setItem(DOC_KEY, m[1]);
    else {
      const kept = sessionStorage.getItem(DOC_KEY);
      if (kept && location.pathname === "/" && !location.hash) {
        history.replaceState(null, "", `/d/${kept}`);
        return kept;
      }
    }
  } catch {
    // Storage blocked: the link still works when opened while signed in.
  }
  return m?.[1] ?? null;
}
const forgetDoc = () => {
  try {
    sessionStorage.removeItem(DOC_KEY);
  } catch {
    // nothing kept
  }
};

// A small dropdown for the page bar.
function BarMenu({ label, icon, className = "icon-button", wrap = "", children }: { label: string; icon: ReactNode; className?: string; wrap?: string; children: (close: () => void) => ReactNode }) {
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
    <div className={`menu ${wrap}`.trim()} ref={ref}>
      <button className={className} title={label} aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        {icon}
      </button>
      {open && (
        <div className="menu-list menu-right" role="menu">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

// Tables readers can sort (click a header) and filter (tables with more than six rows), and tasks
// editors can tick. Added to the rendered doc after it is drawn; the doc's text is untouched.
function enhance(root: HTMLElement, onTask?: (index: number, checked: boolean) => void) {
  for (const table of Array.from(root.querySelectorAll<HTMLTableElement>(".table table"))) {
    const body = table.tBodies[0];
    if (!body) continue;
    const rows = Array.from(body.rows);
    const original = [...rows];
    Array.from(table.tHead?.rows[0]?.cells || []).forEach((th, col) => {
      th.classList.add("sortable");
      th.tabIndex = 0;
      th.setAttribute("aria-sort", "none");
      const sort = () => {
        const dir = th.getAttribute("aria-sort") === "ascending" ? "descending" : th.getAttribute("aria-sort") === "descending" ? "none" : "ascending";
        table.tHead!.querySelectorAll("th").forEach((x) => x.setAttribute("aria-sort", "none"));
        th.setAttribute("aria-sort", dir);
        const value = (r: HTMLTableRowElement) => r.cells[col]?.textContent?.trim() ?? "";
        const num = (s: string) => Number(s.replace(/[,$€£₹%\s]/g, ""));
        const sorted = dir === "none" ? original : [...original].sort((a, b) => {
          const x = value(a),
            y = value(b);
          const c = x !== "" && y !== "" && !isNaN(num(x)) && !isNaN(num(y)) ? num(x) - num(y) : x.localeCompare(y, undefined, { numeric: true, sensitivity: "base" });
          return dir === "ascending" ? c : -c;
        });
        for (const r of sorted) body.appendChild(r);
      };
      th.addEventListener("click", sort);
      th.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), sort()));
    });
    if (rows.length > 6) {
      const bar = document.createElement("div");
      bar.className = "table-filter";
      bar.dataset.ui = "";
      const input = document.createElement("input");
      input.type = "search";
      input.placeholder = `Filter ${rows.length} rows…`;
      input.setAttribute("aria-label", "Filter table rows");
      input.addEventListener("input", () => {
        const q = input.value.trim().toLowerCase();
        for (const r of rows) r.hidden = !!q && !(r.textContent || "").toLowerCase().includes(q);
      });
      bar.appendChild(input);
      table.closest(".table")!.before(bar);
    }
  }
  for (const box of Array.from(root.querySelectorAll<HTMLInputElement>("input[data-task]"))) {
    if (!onTask) continue;
    box.disabled = false;
    box.setAttribute("aria-label", "Done");
    box.addEventListener("change", () => onTask(Number(box.dataset.task), box.checked));
  }
}

export function DocPage({ id, state: s, call, Modal, notify, onSignOut, onSignIn }: { id: string; state: Data | null; call: Call; Modal: ModalType; notify: (m: string) => void; onSignOut: () => void; onSignIn: () => void }) {
  const anon = !s;
  const [doc, setDoc] = useState<Data | null>(null),
    [error, setError] = useState(""),
    [editing, setEditing] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [panel, setPanel] = useState<"share" | "history" | null>(null),
    [version, setVersion] = useState<number | null>(null),
    [comments, setComments] = useState<Data | null>(null),
    [commentsOpen, setCommentsOpen] = useState(false),
    [draft, setDraft] = useState<Anchor | null>(null),
    [active, setActive] = useState<string | null>(null),
    [missing, setMissing] = useState<Set<string>>(new Set()),
    [selection, setSelection] = useState<{ anchor: Anchor; top: number; left: number } | null>(null),
    [recover, setRecover] = useState<string | null>(null);
  const article = useRef<HTMLElement>(null);
  // The same object for the same HTML: React sets innerHTML again whenever this object changes,
  // which would wipe the highlights, sortable tables and tickable tasks drawn onto it.
  const docHtml = useMemo(() => ({ __html: doc?.html || "<p class='muted'>This doc is empty.</p>" }), [doc?.html]);
  const load = (v: number | null = version) =>
    call(`${anon ? "/public" : ""}/docs/${id}${v ? `?version=${v}` : ""}`).then(
      (d) => {
        setDoc(d);
        setError("");
        // A doc just made from the console's Docs page opens in the editor.
        if (new URLSearchParams(location.search).has("edit")) {
          history.replaceState(null, "", location.pathname);
          if (d.role === "owner" || d.role === "edit") setEditing(d.content);
        }
        document.title = `${d.title} · OrbytLink`;
        return d;
      },
      (e) => {
        // Not public: sign in to open it.
        if (anon) onSignIn();
        else setError((e as Error).message);
      },
    );
  const loadComments = useCallback(() => call(`/docs/${id}/comments?resolved=1`).then(setComments, () => setComments(null)), [id, call]);
  useEffect(() => {
    forgetDoc();
    void load();
  }, [id]);
  useEffect(() => {
    if (doc?.canComment) void loadComments();
  }, [doc?.canComment, loadComments]);
  const canEdit = !!doc && (doc.role === "owner" || doc.role === "edit") && !doc.viewingVersion;
  const canComment = !!doc?.canComment && !doc.viewingVersion;
  // An unsaved draft from an earlier visit, offered when the editor opens.
  const startEditing = () => {
    const kept = savedDraft(id, doc!.version);
    setRecover(kept && kept !== doc!.content ? kept : null);
    setEditing(doc!.content);
    window.scrollTo(0, 0);
  };
  const save = async () => {
    if (editing === null || !doc) return;
    if (editing === doc.content) {
      clearDraft(id);
      return setEditing(null);
    }
    setBusy(true);
    try {
      setDoc(await call(`/docs/${id}`, { content: editing, baseVersion: doc.version, note: "Edited by hand" }, "PUT"));
      clearDraft(id);
      setEditing(null);
      notify("Saved");
    } catch (e) {
      setError(`${(e as Error).message} Your text is kept in this browser.`);
    } finally {
      setBusy(false);
    }
  };
  const showVersion = (v: number | null) => {
    setVersion(v);
    setPanel(null);
    void load(v);
  };
  const tick = (index: number, checked: boolean) =>
    void call(`/docs/${id}/tasks`, { index, checked, baseVersion: doc!.version }).then(setDoc, (e) => {
      setError((e as Error).message);
      void load();
    });

  // Draw the doc's extras once its HTML is in place: sortable tables, tickable tasks.
  useLayoutEffect(() => {
    if (article.current && editing === null) enhance(article.current, canEdit ? tick : undefined);
  }, [doc?.html, editing, canEdit]);
  // Highlight what open comments are on.
  useLayoutEffect(() => {
    if (!article.current || editing !== null) return;
    setMissing(highlight(article.current, commentsOpen || canComment ? comments?.threads || [] : [], active));
  }, [doc?.html, comments, active, editing, commentsOpen, canComment]);
  // Select text to comment on it.
  useEffect(() => {
    if (!canComment || editing !== null) return;
    const onUp = () =>
      setTimeout(() => {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || !sel.rangeCount || !article.current) return setSelection(null);
        const range = sel.getRangeAt(0);
        const anchor = anchorOf(article.current, range);
        if (!anchor) return setSelection(null);
        const rect = range.getBoundingClientRect();
        setSelection({ anchor, top: rect.top + window.scrollY - 44, left: Math.min(window.innerWidth - 140, Math.max(8, rect.left + rect.width / 2 - 60)) });
      });
    document.addEventListener("mouseup", onUp);
    document.addEventListener("keyup", onUp);
    return () => {
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("keyup", onUp);
    };
  }, [canComment, editing]);

  if (error && !doc)
    return (
      <div className="auth">
        <main className="auth-main">
          <div className="auth-card consent-card">
            <div className="auth-brand">
              <img src="/assets/logo.svg" alt="" aria-hidden="true" />
              <span>OrbytLink</span>
            </div>
            <h1>Can’t open this doc</h1>
            <p className="consent-lead">It isn’t shared with {s?.identity.email}, or it was deleted. Ask the person who sent the link to share it with this address.</p>
            <div className="consent-actions">
              <button className="secondary" onClick={onSignOut}>Use another account</button>
              <a className="primary" href="/">Open OrbytLink</a>
            </div>
          </div>
        </main>
      </div>
    );
  if (!doc)
    return (
      <div className="loading">
        <LoaderCircle className="spin" /> Loading doc…
      </div>
    );
  const outline = (doc.headings || []).filter((h: Data) => h.level > 1);
  const exportBase = anon ? `/api/public/docs/${id}/export` : `/api/docs/${id}/markdown`;
  const access = doc.linkAccess === "public" ? "Anyone with the link" : doc.linkAccess === "signed_in" ? "Anyone signed in with the link" : null;
  return (
    <div className={`docpage${commentsOpen && editing === null && canComment ? " with-comments" : ""}`}>
      <header className="docpage-bar">
        <a className="icon-button" href={anon ? "/" : "/#docs"} title={anon ? "OrbytLink" : "All docs"} aria-label={anon ? "OrbytLink" : "All docs"}>
          <img src="/assets/logo.svg" alt="" width={20} height={20} />
        </a>
        <div className="docpage-title">
          <strong>
            {doc.title}
            {doc.status && <span className={`badge badge-${statusColor(doc.status)}`}>{doc.status}</span>}
          </strong>
          <small>
            {doc.viewingVersion ? `Version ${doc.viewingVersion} of ${doc.version} · ` : ""}
            Edited {when(doc.updatedAt)} by {doc.updatedByName} · {doc.workspaceName}
            {ROLE_TAG[doc.role] ? ` · ${ROLE_TAG[doc.role]}` : ""}
            {access && !anon ? ` · ${access}` : ""}
          </small>
        </div>
        {editing === null ? (
          <div className="docpage-actions">
            {doc.viewingVersion ? (
              <>
                <button className="secondary" onClick={() => showVersion(null)}>
                  <ArrowLeft size={16} /> Latest
                </button>
                {(doc.role === "owner" || doc.role === "edit") && (
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await call(`/docs/${id}/revert`, { version: doc.viewingVersion });
                        notify(`Restored version ${doc.viewingVersion}`);
                        showVersion(null);
                      } catch (e) {
                        setError((e as Error).message);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Restore this version
                  </button>
                )}
              </>
            ) : (
              <>
                {canComment && (
                  <button className={`secondary comments-toggle${commentsOpen ? " active" : ""}`} title="Comments" aria-label={`Comments (${comments?.open ?? 0} open)`} aria-pressed={commentsOpen} onClick={() => setCommentsOpen(!commentsOpen)}>
                    <MessageSquare size={16} />
                    {comments?.open ? <span>{comments.open}</span> : null}
                  </button>
                )}
                {!anon && (
                  <button className="icon-button doc-extra" title="History" aria-label="History" onClick={() => setPanel("history")}>
                    <Clock size={16} />
                  </button>
                )}
                <BarMenu label="Download or print" icon={<Download size={16} />} wrap="doc-extra">
                  {(close) => (
                    <>
                      <a role="menuitem" href={`${exportBase}?format=word`} onClick={close}>Word document (.doc)</a>
                      <a role="menuitem" href={`${exportBase}?format=html`} onClick={close}>Web page (.html)</a>
                      <a role="menuitem" href={`${exportBase}?format=md`} onClick={close}>Markdown (.md)</a>
                      <button
                        role="menuitem"
                        onClick={() => {
                          close();
                          setTimeout(() => window.print(), 50);
                        }}
                      >
                        <Printer size={14} /> Print or save as PDF
                      </button>
                    </>
                  )}
                </BarMenu>
                <button className="icon-button doc-extra" title="Copy link" aria-label="Copy link" onClick={() => void navigator.clipboard.writeText(doc.link).then(() => notify("Link copied"))}>
                  <Link size={16} />
                </button>
                {anon && (
                  <button className="primary" onClick={onSignIn}>
                    {doc.linkRole === "comment" ? "Sign in to comment" : "Sign in"}
                  </button>
                )}
                {canEdit && (
                  <button className="secondary" onClick={startEditing}>
                    <SquarePen size={16} /> Edit
                  </button>
                )}
                {canEdit && (
                  <button className="primary" onClick={() => setPanel("share")}>
                    {doc.linkAccess === "public" ? <Globe size={16} /> : <Users size={16} />} Share
                  </button>
                )}
                {doc.role === "owner" && (
                  <BarMenu label="More" icon={<Ellipsis size={16} />}>
                    {(close) => (
                      <button
                        role="menuitem"
                        className="danger"
                        onClick={() => {
                          close();
                          if (!confirm(`Delete “${doc.title}”? Its link stops working for everyone. You can restore it from Trash for 30 days.`)) return;
                          void call(`/docs/${id}`, undefined, "DELETE").then(
                            () => (location.href = "/#docs"),
                            (e) => setError((e as Error).message),
                          );
                        }}
                      >
                        <Trash size={14} /> Delete doc
                      </button>
                    )}
                  </BarMenu>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="docpage-actions">
            <button
              className="secondary"
              disabled={busy}
              onClick={() => {
                if (editing !== doc.content && !confirm("Discard your changes?")) return;
                clearDraft(id);
                setEditing(null);
              }}
            >
              Cancel
            </button>
            <button className="primary" disabled={busy} onClick={() => void save()}>
              {busy ? <LoaderCircle className="spin" size={16} /> : "Save"}
            </button>
          </div>
        )}
      </header>
      {error && (
        <div className="auth-error docpage-error" role="alert">
          {error}
          <button className="icon-button" aria-label="Dismiss" onClick={() => setError("")}>
            <X size={14} />
          </button>
        </div>
      )}
      {editing !== null ? (
        <main className="docpage-main editing">
          {recover && (
            <div className="info-row doc-recover" role="status">
              You have unsaved changes from an earlier visit.
              <button className="compact secondary" onClick={() => (setEditing(recover), setRecover(null))}>
                Restore them
              </button>
              <button className="text-button" onClick={() => (clearDraft(id), setRecover(null))}>
                Discard
              </button>
            </div>
          )}
          <DocEditor id={id} version={doc.version} value={editing} onChange={setEditing} onSave={() => void save()} Modal={Modal} />
        </main>
      ) : (
        <main className="docpage-main">
          {/* The server's renderer escapes every piece of doc text; only its own tags remain. */}
          <article
            ref={article}
            className="doc-body"
            onClick={(e) => {
              const mark = (e.target as HTMLElement).closest("mark.comment-anchor") as HTMLElement | null;
              if (mark && window.getSelection()?.isCollapsed) {
                setActive(mark.dataset.thread!);
                setCommentsOpen(true);
              }
            }}
            dangerouslySetInnerHTML={docHtml}
          />
          {commentsOpen && canComment ? (
            <CommentsPanel
              id={id}
              call={call}
              data={comments}
              missing={missing}
              draft={draft}
              active={active}
              onActive={setActive}
              onChange={setComments}
              onDraftDone={() => setDraft(null)}
              onClose={() => {
                setCommentsOpen(false);
                setDraft(null);
                setActive(null);
              }}
              notify={notify}
            />
          ) : (
            outline.length > 1 && (
              <nav className="doc-outline" aria-label="On this page">
                <p>On this page</p>
                {outline.map((h: Data) => (
                  <a key={h.id} href={`#${h.id}`} className={`l${h.level}`}>
                    {h.text}
                  </a>
                ))}
              </nav>
            )
          )}
        </main>
      )}
      {selection && canComment && editing === null && (
        <button
          className="primary compact comment-float"
          style={{ top: selection.top, left: selection.left }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setDraft(selection.anchor);
            setActive(null);
            setCommentsOpen(true);
            setSelection(null);
            window.getSelection()?.removeAllRanges();
          }}
        >
          <MessageSquare size={14} /> Comment
        </button>
      )}
      {panel === "share" && <SharePanel doc={doc} id={id} call={call} Modal={Modal} notify={notify} onChanged={() => void load()} onClose={() => setPanel(null)} />}
      {panel === "history" && <HistoryPanel id={id} call={call} Modal={Modal} onShow={showVersion} onClose={() => setPanel(null)} />}
    </div>
  );
}

const STATUS: Record<string, string> = { draft: "gray", "in review": "amber", review: "amber", "at risk": "amber", "in progress": "blue", proposed: "blue", open: "blue", approved: "green", accepted: "green", final: "green", done: "green", published: "green", "on track": "green", active: "green", blocked: "red", rejected: "red", "off track": "red" };
export const statusColor = (status: string) => STATUS[status.toLowerCase()] ?? "gray";

function SharePanel({ doc, id, call, Modal, notify, onChanged, onClose }: { doc: Data; id: string; call: Call; Modal: ModalType; notify: (m: string) => void; onChanged: () => void; onClose: () => void }) {
  const [email, setEmail] = useState(""),
    [role, setRole] = useState("view"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const owner = doc.role === "owner";
  const policy: Data = doc.policy || { publicLinks: true, signedInLinks: true, outsideSharing: true };
  const run = async (fn: () => Promise<any>, done?: (r: any) => string) => {
    setBusy(true);
    setError("");
    try {
      const r = await fn();
      if (done) notify(done(r));
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const setting = doc.linkSetting ?? doc.linkAccess;
  const LINK: Record<string, [string, string]> = {
    restricted: ["Restricted", "Only the people added here can open it."],
    signed_in: ["Anyone signed in with the link", "Anyone with an OrbytLink account who has the link, inside or outside your workspace."],
    public: ["Anyone with the link", "No sign-in needed. People without an account can only view it, and never see comments."],
  };
  return (
    <Modal title={`Share “${doc.title}”`} subtitle="Add people by email, open it to your workspace, or share it by link." onClose={onClose}>
      {error && <div className="auth-error modal-error" role="alert">{error}</div>}
      <div className="form-body">
        <form
          className="doc-share-add"
          onSubmit={(e) => {
            e.preventDefault();
            void run(
              () => call(`/docs/${id}/shares`, { email, role }),
              (r) => {
                setEmail("");
                return r.emailed ? `Shared with ${r.sharedWith}; they got an email with the link` : `Shared with ${r.sharedWith}. ${r.note || ""}`.trim();
              },
            );
          }}
        >
          <input type="email" required placeholder="name@company.com" aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy} />
          <select aria-label="Access" value={role} onChange={(e) => setRole(e.target.value)} disabled={busy}>
            {Object.entries(ROLES).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          <button className="primary" disabled={busy || !email}>
            Share
          </button>
        </form>
        {!policy.outsideSharing && <small className="muted">{doc.workspaceName} only allows sharing with its members.</small>}
        <div className="panel doc-share-list">
          <table>
            <tbody>
              <tr>
                <td>
                  <strong>{doc.ownerName}</strong>
                  <small>{doc.owner}</small>
                </td>
                <td className="muted">Owner</td>
                <td />
              </tr>
              {(doc.shares || []).map((p: Data) => (
                <tr key={p.email}>
                  <td>{p.email}</td>
                  <td>
                    <select className="table-select" aria-label={`Access for ${p.email}`} value={p.role} disabled={busy} onChange={(e) => void run(() => call(`/docs/${id}/shares`, { email: p.email, role: e.target.value, notify: false }), () => "Access changed")}>
                      {Object.entries(ROLES).map(([v, l]) => (
                        <option key={v} value={v}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <button className="icon-button" aria-label={`Remove ${p.email}`} title="Remove" disabled={busy} onClick={() => void run(() => call(`/docs/${id}/shares/${encodeURIComponent(p.email)}`, undefined, "DELETE"), () => `${p.email} removed`)}>
                      <Trash size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <section className="doc-share-section">
          <h3>Workspace</h3>
          <label className="doc-share-row">
            <span>
              <strong>Everyone in {doc.workspaceName}</strong>
              <small>Members open it from their Docs list.</small>
            </span>
            <select value={doc.workspaceAccess} disabled={busy || !owner} aria-label="Workspace access" onChange={(e) => void run(() => call(`/docs/${id}/access`, { workspaceAccess: e.target.value }, "PUT"), () => "Workspace access changed")}>
              <option value="none">No access</option>
              <option value="view">Can view</option>
              <option value="comment">Can comment</option>
              <option value="edit">Can edit</option>
            </select>
          </label>
        </section>
        <section className="doc-share-section">
          <h3>General access</h3>
          <div className="doc-share-row">
            <span className="doc-share-icon">{setting === "public" ? <Globe size={16} /> : setting === "signed_in" ? <Users size={16} /> : <LockKeyhole size={16} />}</span>
            <span>
              <select
                className="doc-link-select"
                value={setting}
                disabled={busy || !owner}
                aria-label="General access"
                onChange={(e) => {
                  const next = e.target.value;
                  if (next === "public" && !confirm("Anyone with the link will be able to read this doc without signing in. Continue?")) return;
                  void run(() => call(`/docs/${id}/link`, { linkAccess: next }, "PUT"), () => (next === "restricted" ? "Only people added can open it now" : "Link sharing on"));
                }}
              >
                {Object.entries(LINK).map(([v, [label]]) => (
                  <option key={v} value={v} disabled={(v === "public" && !policy.publicLinks) || (v === "signed_in" && !policy.signedInLinks)}>
                    {label}
                    {(v === "public" && !policy.publicLinks) || (v === "signed_in" && !policy.signedInLinks) ? " (turned off by an admin)" : ""}
                  </option>
                ))}
              </select>
              <small>{LINK[setting]?.[1]}</small>
            </span>
            {setting !== "restricted" && (
              <select value={doc.linkRole} disabled={busy || !owner} aria-label="What link readers can do" onChange={(e) => void run(() => call(`/docs/${id}/link`, { linkRole: e.target.value }, "PUT"), () => "Link access changed")}>
                <option value="view">Can view</option>
                <option value="comment">{setting === "public" ? "Can comment (signed in)" : "Can comment"}</option>
              </select>
            )}
          </div>
          {!owner && <small className="muted">Only the owner can change workspace and general access.</small>}
        </section>
        <div className="doc-share-foot">
          <button className="secondary" onClick={() => void navigator.clipboard.writeText(doc.link).then(() => notify("Link copied"))}>
            <Link size={16} /> Copy link
          </button>
          <button className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}

function HistoryPanel({ id, call, Modal, onShow, onClose }: { id: string; call: Call; Modal: ModalType; onShow: (v: number | null) => void; onClose: () => void }) {
  const [h, setH] = useState<Data | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    call(`/docs/${id}/versions`).then(setH, (e) => setError((e as Error).message));
  }, [id, call]);
  return (
    <Modal title="History" subtitle="Every change is kept. Open a version to read it or restore it." onClose={onClose}>
      {error && <div className="auth-error modal-error" role="alert">{error}</div>}
      <div className="form-body">
        {!h ? (
          <LoaderCircle className="spin" />
        ) : (
          <div className="panel">
            <table>
              <tbody>
                {h.versions.map((v: Data) => (
                  <tr key={v.version} className="clickable" onClick={() => onShow(v.version === h.version ? null : v.version)}>
                    <td>
                      <strong>Version {v.version}</strong>
                      {v.version === h.version && <span className="tag">Current</span>}
                      <small>{v.note || (v.title !== h.title ? `Titled “${v.title}”` : "Edited")}</small>
                    </td>
                    <td className="muted">{v.by}</td>
                    <td className="muted">{when(v.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Modal>
  );
}
