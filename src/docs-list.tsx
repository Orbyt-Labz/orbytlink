// The console's Docs page: every doc the person can open, newest first, and their Trash. A doc
// itself opens on its own page (/d/<id>, src/doc-page.tsx), which is also the link people are
// sent when it is shared. Workspace admins set how docs may be shared here.
import { useEffect, useState } from "react";
import { FileText, Globe, LoaderCircle, RotateCcw, ShieldCheck, Trash2 as Trash, Users } from "./icons";
import { Empty, Modal, Toolbar } from "./main";
import { statusColor } from "./doc-page";

type Data = Record<string, any>;
type Call = (path: string, body?: unknown, method?: string) => Promise<any>;
const ACCESS: Record<string, string> = { owner: "Owner", edit: "Can edit", comment: "Can comment", view: "Can view" };
const WORKSPACE: Record<string, string> = { none: "Private", view: "Workspace can view", comment: "Workspace can comment", edit: "Workspace can edit" };
const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return "Just now";
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
};
const days = (t: number) => Math.max(0, Math.ceil((t - Date.now()) / 86_400_000));
export const openDoc = (id: string, edit = false) => (location.href = `/d/${id}${edit ? "?edit=1" : ""}`);

export function DocsPage({ state: s, call }: { state: Data; call: Call }) {
  const [scope, setScope] = useState<"current" | "all" | "trash">("current"),
    [docs, setDocs] = useState<Data[] | null>(null),
    [error, setError] = useState(""),
    [search, setSearch] = useState(""),
    [busy, setBusy] = useState(""),
    [policy, setPolicy] = useState<Data | null>(null),
    [policyOpen, setPolicyOpen] = useState(false),
    [notice, setNotice] = useState("");
  const me = (s.identity.email || "").toLowerCase();
  const load = () => {
    setDocs(null);
    call(scope === "trash" ? "/docs/trash" : `/docs${scope === "current" ? "?workspace=current" : ""}`).then(
      (r) => {
        setDocs(r.docs);
        setError("");
      },
      (e) => setError((e as Error).message),
    );
  };
  useEffect(load, [scope, s.identity.workspace]);
  useEffect(() => {
    call("/docs/policy").then(setPolicy, () => setPolicy(null));
  }, [s.identity.workspace]);
  const act = async (key: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try {
      await fn();
      setNotice(done);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const q = search.trim().toLowerCase();
  const shown = (docs || []).filter((d) => `${d.title} ${d.preview || ""} ${d.owner || ""} ${d.status || ""}`.toLowerCase().includes(q));
  const scopeSwitch = (
    <div className="docs-controls">
      <div className="segmented" role="radiogroup" aria-label="Which docs">
        {([["current", s.identity.workspaceName], ["all", "All workspaces"], ["trash", "Trash"]] as const).map(([v, label]) => (
          <button type="button" role="radio" aria-checked={scope === v} className={scope === v ? "active" : ""} key={v} onClick={() => setScope(v)}>{label}</button>
        ))}
      </div>
      {policy?.canChange && (
        <button className="icon-button" title="Sharing settings" aria-label="Sharing settings" onClick={() => setPolicyOpen(true)}>
          <ShieldCheck size={16} />
        </button>
      )}
    </div>
  );
  return (
    <>
      <Toolbar search={search} setSearch={setSearch} placeholder={scope === "trash" ? "Search Trash…" : "Search docs…"} count={docs ? `${docs.length} ${docs.length === 1 ? "doc" : "docs"}` : ""} control={scopeSwitch} />
      {notice && (
        <div className="info-row docs-notice" role="status">
          {notice}
          <button className="text-button" onClick={() => setNotice("")}>Dismiss</button>
        </div>
      )}
      <section className="panel">
        {error ? (
          <Empty icon={FileText} title="Docs aren't available">{error}</Empty>
        ) : !docs ? (
          <div className="docs-loading"><LoaderCircle className="spin" size={18} /> Loading docs…</div>
        ) : scope === "trash" ? (
          shown.length ? (
            <div className="table-scroll">
              <table className="docs-table">
                <thead><tr><th>Doc</th><th>Workspace</th><th>Deleted</th><th /></tr></thead>
                <tbody>
                  {shown.map((d) => (
                    <tr key={d.id} className="static">
                      <td><strong>{d.title}</strong><small>Deleted for good in {days(d.purgeAt)} {days(d.purgeAt) === 1 ? "day" : "days"}</small></td>
                      <td>{d.workspaceName}</td>
                      <td>{ago(d.deletedAt)}</td>
                      <td className="docs-row-actions">
                        <button className="compact secondary" disabled={!!busy} onClick={() => void act(d.id, () => call(`/docs/${d.id}/restore`, {}), `Restored “${d.title}”`)}>
                          <RotateCcw size={14} /> Restore
                        </button>
                        <button
                          className="compact danger"
                          disabled={!!busy}
                          onClick={() => {
                            if (!confirm(`Delete “${d.title}” for good? Its text, versions, sharing and comments are destroyed. This can't be undone.`)) return;
                            void act(d.id, () => call(`/docs/${d.id}/purge`, undefined, "DELETE"), `Deleted “${d.title}” for good`);
                          }}
                        >
                          Delete forever
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty icon={Trash} title="Trash is empty">Docs you delete stay here for 30 days, then are deleted for good.</Empty>
          )
        ) : shown.length ? (
          <div className="table-scroll">
            <table className="docs-table">
              <thead><tr><th>Doc</th><th>Owner</th><th>Access</th>{scope === "all" && <th>Workspace</th>}<th>Edited</th><th /></tr></thead>
              <tbody>
                {shown.map((d) => (
                  <tr key={d.id} onClick={() => openDoc(d.id)}>
                    <td>
                      <a className="docs-title" href={`/d/${d.id}`} onClick={(e) => e.stopPropagation()}>{d.title}</a>
                      {d.status && <span className={`badge badge-${statusColor(d.status)}`}>{d.status}</span>}
                      <small className="docs-preview">{d.preview || "Empty"}</small>
                    </td>
                    <td>{d.owner === me ? "You" : d.ownerName}</td>
                    <td>
                      {ACCESS[d.role]}
                      <small className="docs-access">
                        {d.linkAccess === "public" ? <><Globe size={12} /> Anyone with the link</> : d.linkAccess === "signed_in" ? <><Users size={12} /> Anyone signed in with the link</> : WORKSPACE[d.workspaceAccess]}
                      </small>
                    </td>
                    {scope === "all" && <td>{d.workspaceName}</td>}
                    <td>
                      {ago(d.updatedAt)}
                      <small>{d.updatedBy === me ? "by you" : `by ${d.updatedByName}`}{d.openComments ? ` · ${d.openComments} open ${d.openComments === 1 ? "comment" : "comments"}` : ""}</small>
                    </td>
                    <td className="docs-row-actions">
                      {d.role === "owner" && (
                        <button
                          className="icon-button"
                          title="Delete"
                          aria-label={`Delete ${d.title}`}
                          disabled={!!busy}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!confirm(`Delete “${d.title}”? Its link stops working for everyone. You can restore it from Trash for 30 days.`)) return;
                            void act(d.id, () => call(`/docs/${d.id}`, undefined, "DELETE"), `“${d.title}” moved to Trash`);
                          }}
                        >
                          {busy === d.id ? <LoaderCircle className="spin" size={16} /> : <Trash size={16} />}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : docs.length ? (
          <Empty icon={FileText} title="No docs match">Try another search.</Empty>
        ) : (
          <Empty icon={FileText} title="No docs yet">
            Ask Claude to write one through OrbytLink, or start one here. Docs stay private until you share them.
          </Empty>
        )}
      </section>
      {policyOpen && policy && (
        <PolicyModal
          workspace={s.identity.workspaceName}
          policy={policy}
          onClose={() => setPolicyOpen(false)}
          onSave={(next) =>
            call("/docs/policy", next, "PUT").then((p) => {
              setPolicy(p);
              setNotice("Sharing settings saved");
            })
          }
        />
      )}
    </>
  );
}

// Workspace admins: how this workspace's docs may be shared.
function PolicyModal({ workspace, policy, onClose, onSave }: { workspace: string; policy: Data; onClose: () => void; onSave: (p: Data) => Promise<unknown> }) {
  const [p, setP] = useState(policy),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const row = (key: string, label: string, hint: string) => (
    <label className="doc-share-row policy-row">
      <span>
        <strong>{label}</strong>
        <small>{hint}</small>
      </span>
      <input type="checkbox" checked={!!p[key]} onChange={(e) => setP({ ...p, [key]: e.target.checked })} aria-label={label} />
    </label>
  );
  return (
    <Modal title="Doc sharing settings" subtitle={`How docs made in ${workspace} can be shared. Changes apply to existing docs straight away.`} onClose={onClose}>
      {error && <div className="auth-error modal-error" role="alert">{error}</div>}
      <div className="form-body">
        <div className="panel policy-list">
          {row("publicLinks", "Public links", "Owners can let anyone with the link read a doc without signing in.")}
          {row("signedInLinks", "Links for anyone signed in", "Owners can let anyone with an OrbytLink account open a doc by its link.")}
          {row("outsideSharing", "Sharing outside the workspace", "Docs can be shared by email with people who aren't members.")}
        </div>
        <div className="form-footer">
          <button className="secondary" onClick={onClose}>Cancel</button>
          <button
            className="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onSave({ publicLinks: p.publicLinks, signedInLinks: p.signedInLinks, outsideSharing: p.outsideSharing });
                onClose();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Save settings
          </button>
        </div>
      </div>
    </Modal>
  );
}

// The New doc dialog: blank, or one of the templates (server/docs/templates.ts).
export function NewDocForm({ call, onCreated }: { call: Call; onCreated: (doc: Data) => void }) {
  const [templates, setTemplates] = useState<Data[] | null>(null),
    [busy, setBusy] = useState(""),
    [error, setError] = useState("");
  useEffect(() => {
    call("/docs/templates").then((r) => setTemplates(r.templates), (e) => setError((e as Error).message));
  }, [call]);
  const create = async (template: string) => {
    setBusy(template);
    try {
      onCreated(await call("/docs", { template }));
    } catch (e) {
      setError((e as Error).message);
      setBusy("");
    }
  };
  return (
    <div className="form-body">
      {error && <div className="auth-error modal-error" role="alert">{error}</div>}
      {!templates ? (
        <LoaderCircle className="spin" />
      ) : (
        <div className="template-grid">
          {templates.map((t) => (
            <button key={t.id} className="template-card" disabled={!!busy} onClick={() => void create(t.id)}>
              <strong>{busy === t.id ? <LoaderCircle className="spin" size={14} /> : <FileText size={16} />} {t.name}</strong>
              <small>{t.description}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
