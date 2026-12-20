// A doc opened by its link (/d/<id>): the reading page for anyone it is shared with, with a plain
// Markdown editor for editors, sharing by email, and the version history. Like the consent screen
// it stands alone, without the sidebar (docs/DESIGN.md §9). The doc's HTML is made by the server's
// renderer (server/docs/render.ts), which escapes all doc text.
import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { ArrowLeft, Clock3 as Clock, Download, Link2 as Link, LoaderCircle, SquarePen, Trash2 as Trash, Users, X } from "./icons";

type Data = Record<string, any>;
type Call = (path: string, body?: unknown, method?: string) => Promise<any>;
type ModalType = ComponentType<{ title: string; subtitle?: string; children: ReactNode; onClose: () => void; wide?: boolean }>;
const when = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const ROLES: Record<string, string> = { view: "Can view", edit: "Can edit" };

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

export function DocPage({ id, state: s, call, Modal, notify, onSignOut }: { id: string; state: Data; call: Call; Modal: ModalType; notify: (m: string) => void; onSignOut: () => void }) {
  const [doc, setDoc] = useState<Data | null>(null),
    [error, setError] = useState(""),
    [editing, setEditing] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [panel, setPanel] = useState<"share" | "history" | null>(null),
    [version, setVersion] = useState<number | null>(null);
  const load = (v: number | null = version) =>
    call(`/docs/${id}${v ? `?version=${v}` : ""}`).then(
      (d) => {
        setDoc(d);
        setError("");
        // A doc just made from the console's Docs page opens in the editor.
        if (new URLSearchParams(location.search).has("edit")) {
          history.replaceState(null, "", location.pathname);
          if (d.role !== "view") setEditing(d.content);
        }
        document.title = `${d.title} · OrbytLink`;
      },
      (e) => setError((e as Error).message),
    );
  useEffect(() => {
    forgetDoc();
    void load();
  }, [id]);
  const canEdit = doc && (doc.role === "owner" || doc.role === "edit") && !doc.viewingVersion;
  const save = async () => {
    if (editing === null || !doc) return;
    if (editing === doc.content) return setEditing(null);
    setBusy(true);
    try {
      setDoc(await call(`/docs/${id}`, { content: editing, baseVersion: doc.version, note: "Edited by hand" }, "PUT"));
      setEditing(null);
      notify("Saved");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const showVersion = (v: number | null) => {
    setVersion(v);
    setPanel(null);
    void load(v);
  };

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
            <p className="consent-lead">It isn’t shared with {s.identity.email}, or it was deleted. Ask the person who sent the link to share it with this address.</p>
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
  return (
    <div className="docpage">
      <header className="docpage-bar">
        <a className="icon-button" href="/#docs" title="All docs" aria-label="All docs">
          <img src="/assets/logo.svg" alt="" width={20} height={20} />
        </a>
        <div className="docpage-title">
          <strong>{doc.viewingVersion ? doc.title : doc.title}</strong>
          <small>
            {doc.viewingVersion ? `Version ${doc.viewingVersion} of ${doc.version} · ` : ""}
            Edited {when(doc.updatedAt)} by {doc.updatedBy} · {doc.workspaceName}
            {doc.role === "view" ? " · View only" : ""}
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
                <button className="icon-button" title="History" aria-label="History" onClick={() => setPanel("history")}>
                  <Clock size={16} />
                </button>
                <a className="icon-button doc-extra" title="Download as Markdown" aria-label="Download as Markdown" href={`/api/docs/${id}/markdown`}>
                  <Download size={16} />
                </a>
                <button className="icon-button doc-extra" title="Copy link" aria-label="Copy link" onClick={() => void navigator.clipboard.writeText(doc.link).then(() => notify("Link copied"))}>
                  <Link size={16} />
                </button>
                {canEdit && (
                  <button className="secondary" onClick={() => setEditing(doc.content)}>
                    <SquarePen size={16} /> Edit
                  </button>
                )}
                {canEdit && (
                  <button className="primary" onClick={() => setPanel("share")}>
                    <Users size={16} /> Share
                  </button>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="docpage-actions">
            <button className="secondary" disabled={busy} onClick={() => setEditing(null)}>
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
          <textarea
            className="markdown-editor docpage-editor"
            aria-label="Doc text (Markdown)"
            value={editing}
            onChange={(e) => setEditing(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "s") {
                e.preventDefault();
                void save();
              }
            }}
            autoFocus
          />
          <small className="docpage-hint">Markdown: # headings, **bold**, - lists, | tables |, &gt; [!NOTE] callouts, ```chart blocks. ⌘S saves.</small>
        </main>
      ) : (
        <main className="docpage-main">
          {/* The server's renderer escapes every piece of doc text; only its own tags remain. */}
          <article className="doc-body" dangerouslySetInnerHTML={{ __html: doc.html || "<p class='muted'>This doc is empty.</p>" }} />
          {outline.length > 1 && (
            <nav className="doc-outline" aria-label="On this page">
              <p>On this page</p>
              {outline.map((h: Data) => (
                <a key={h.id} href={`#${h.id}`} className={`l${h.level}`}>
                  {h.text}
                </a>
              ))}
            </nav>
          )}
        </main>
      )}
      {panel === "share" && <SharePanel doc={doc} id={id} call={call} Modal={Modal} notify={notify} onChanged={() => void load()} onClose={() => setPanel(null)} />}
      {panel === "history" && <HistoryPanel id={id} call={call} Modal={Modal} onShow={showVersion} onClose={() => setPanel(null)} />}
    </div>
  );
}

function SharePanel({ doc, id, call, Modal, notify, onChanged, onClose }: { doc: Data; id: string; call: Call; Modal: ModalType; notify: (m: string) => void; onChanged: () => void; onClose: () => void }) {
  const [email, setEmail] = useState(""),
    [role, setRole] = useState("view"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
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
  return (
    <Modal title={`Share “${doc.title}”`} subtitle="People open it by signing in to OrbytLink with the email you add." onClose={onClose}>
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
            <option value="view">Can view</option>
            <option value="edit">Can edit</option>
          </select>
          <button className="primary" disabled={busy || !email}>
            Share
          </button>
        </form>
        <div className="panel doc-share-list">
          <table>
            <tbody>
              <tr>
                <td>
                  <strong>{doc.owner}</strong>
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
        {doc.role === "owner" && (
          <label className="field">
            <span>Everyone in {doc.workspaceName}</span>
            <select value={doc.workspaceAccess} disabled={busy} onChange={(e) => void run(() => call(`/docs/${id}/access`, { workspaceAccess: e.target.value }, "PUT"), () => "Workspace access changed")}>
              <option value="none">No access</option>
              <option value="view">Can view</option>
              <option value="edit">Can edit</option>
            </select>
          </label>
        )}
        <div className="doc-share-foot">
          <button className="secondary" onClick={() => void navigator.clipboard.writeText(doc.link).then(() => notify("Link copied"))}>
            <Link size={16} /> Copy link
          </button>
          {doc.role === "owner" && (
            <button
              className="danger"
              disabled={busy}
              onClick={() => {
                if (!confirm(`Delete “${doc.title}”? Its link stops working for everyone.`)) return;
                void run(() => call(`/docs/${id}`, undefined, "DELETE")).then(() => (location.href = "/#docs"));
              }}
            >
              Delete doc
            </button>
          )}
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
