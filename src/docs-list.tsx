// The console's Docs page: every doc the person can open, newest first. A doc itself opens on its
// own page (/d/<id>, src/doc-page.tsx), which is also the link people are sent when it is shared.
import { useEffect, useState } from "react";
import { FileText, LoaderCircle } from "./icons";
import { Empty, Toolbar } from "./main";

type Data = Record<string, any>;
type Call = (path: string, body?: unknown, method?: string) => Promise<any>;
const ACCESS: Record<string, string> = { owner: "Owner", edit: "Can edit", view: "Can view" };
const WORKSPACE: Record<string, string> = { none: "Private", view: "Workspace can view", edit: "Workspace can edit" };
const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return "Just now";
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
};
export const openDoc = (id: string, edit = false) => (location.href = `/d/${id}${edit ? "?edit=1" : ""}`);

export function DocsPage({ state: s, call }: { state: Data; call: Call }) {
  const [scope, setScope] = useState<"current" | "all">("current"),
    [docs, setDocs] = useState<Data[] | null>(null),
    [error, setError] = useState(""),
    [search, setSearch] = useState("");
  const me = (s.identity.email || "").toLowerCase();
  useEffect(() => {
    setDocs(null);
    call(`/docs${scope === "current" ? "?workspace=current" : ""}`).then(
      (r) => {
        setDocs(r.docs);
        setError("");
      },
      (e) => setError((e as Error).message),
    );
  }, [scope, s.identity.workspace]);
  const q = search.trim().toLowerCase();
  const shown = (docs || []).filter((d) => `${d.title} ${d.preview} ${d.owner}`.toLowerCase().includes(q));
  const scopeSwitch = (
    <div className="segmented" role="radiogroup" aria-label="Which docs">
      {([["current", s.identity.workspaceName], ["all", "All workspaces"]] as const).map(([v, label]) => (
        <button type="button" role="radio" aria-checked={scope === v} className={scope === v ? "active" : ""} key={v} onClick={() => setScope(v)}>{label}</button>
      ))}
    </div>
  );
  return (
    <>
      <Toolbar search={search} setSearch={setSearch} placeholder="Search docs…" count={docs ? `${docs.length} ${docs.length === 1 ? "doc" : "docs"}` : ""} control={scopeSwitch} />
      <section className="panel">
        {error ? (
          <Empty icon={FileText} title="Docs aren't available">{error}</Empty>
        ) : !docs ? (
          <div className="docs-loading"><LoaderCircle className="spin" size={18} /> Loading docs…</div>
        ) : shown.length ? (
          <div className="table-scroll">
            <table className="docs-table">
              <thead><tr><th>Doc</th><th>Owner</th><th>Your access</th>{scope === "all" && <th>Workspace</th>}<th>Edited</th></tr></thead>
              <tbody>
                {shown.map((d) => (
                  <tr key={d.id} onClick={() => openDoc(d.id)}>
                    <td>
                      <a className="docs-title" href={`/d/${d.id}`} onClick={(e) => e.stopPropagation()}>{d.title}</a>
                      <small className="docs-preview">{d.preview || "Empty"}</small>
                    </td>
                    <td>{d.owner === me ? "You" : d.owner}</td>
                    <td>{ACCESS[d.role]}<small>{WORKSPACE[d.workspaceAccess]}</small></td>
                    {scope === "all" && <td>{d.workspaceName}</td>}
                    <td>{ago(d.updatedAt)}<small>{d.updatedBy === me ? "by you" : `by ${d.updatedBy}`}</small></td>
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
    </>
  );
}
