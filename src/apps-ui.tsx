// The console's Apps: the list of apps a person can open (published to everyone, shared with the
// workspace, their own), each app's page with the app itself in a sandboxed frame, and the short
// list under Apps in the sidebar. Apps are built by Claude through OrbytLink (server/codeapps/).
import { useEffect, useState } from "react";
import { AppWindow, ArrowLeft, ArrowUpRight, ChevronDown, LoaderCircle, ScrollText } from "./icons";
import { Empty, Modal, Toolbar } from "./main";

type Data = Record<string, any>;
type Call = (path: string, body?: unknown, method?: string) => Promise<any>;
export type AppSummary = { id: string; name: string; description: string; visibility: "private" | "workspace" | "platform"; version: number; createdBy: string; mine: boolean; canEdit: boolean; updatedAt: number };

export const WHO: Record<AppSummary["visibility"], string> = { private: "Only you", workspace: "Your workspace", platform: "Everyone on OrbytLink" };
const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return "Just now";
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};
export const appOfPage = (page: string) => (page.startsWith("app=") ? decodeURIComponent(page.slice(4)) : "");

// The apps a person can open, refreshed when the workspace changes or `key` does.
export function useApps(call: Call, workspace: string | undefined, key: unknown) {
  const [state, setState] = useState<{ apps: AppSummary[]; runner: boolean; operator: boolean } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!workspace) return;
    call("/code-apps").then(
      (r) => {
        setState(r);
        setError("");
      },
      (e) => setError((e as Error).message),
    );
  }, [workspace, key]);
  return { ...state, error, loaded: !!state };
}

export function SidebarApps({ apps, current }: { apps: AppSummary[]; current: string }) {
  if (!apps.length) return null;
  const shown = apps.slice(0, 8);
  return (
    <div className="sidebar-apps" aria-label="Apps">
      {shown.map((a) => (
        <a key={a.id} href={`#app=${a.id}`} className={current === a.id ? "active" : ""} aria-current={current === a.id ? "page" : undefined}>
          <span className="app-initial" aria-hidden="true">{a.name.slice(0, 1).toUpperCase()}</span>
          <span>{a.name}</span>
        </a>
      ))}
      {apps.length > shown.length && <a href="#apps" className="more">{apps.length - shown.length} more</a>}
    </div>
  );
}

export function AppsPage({ apps, error, loaded, runner }: { apps: AppSummary[]; error: string; loaded: boolean; runner: boolean }) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | AppSummary["visibility"]>("all");
  const q = search.trim().toLowerCase();
  const shown = apps.filter((a) => (filter === "all" || a.visibility === filter) && `${a.name} ${a.description}`.toLowerCase().includes(q));
  const filters = (
    <div className="segmented" role="radiogroup" aria-label="Which apps">
      {([["all", "All"], ["platform", "Published"], ["workspace", "Workspace"], ["private", "Yours"]] as const).map(([v, label]) => (
        <button type="button" role="radio" aria-checked={filter === v} className={filter === v ? "active" : ""} key={v} onClick={() => setFilter(v)}>{label}</button>
      ))}
    </div>
  );
  return (
    <>
      <Toolbar search={search} setSearch={setSearch} placeholder="Search apps…" count={loaded ? `${apps.length} ${apps.length === 1 ? "app" : "apps"}` : ""} control={filters} />
      <section className="panel">
        {error ? (
          <Empty icon={AppWindow} title="Apps aren't available">{error}</Empty>
        ) : !loaded ? (
          <div className="docs-loading"><LoaderCircle className="spin" size={18} /> Loading apps…</div>
        ) : shown.length ? (
          <div className="table-scroll">
            <table className="docs-table">
              <thead><tr><th>App</th><th>Who can open it</th><th>Made by</th><th>Updated</th></tr></thead>
              <tbody>
                {shown.map((a) => (
                  <tr key={a.id} onClick={() => (location.hash = `app=${a.id}`)}>
                    <td>
                      <a className="docs-title" href={`#app=${a.id}`} onClick={(e) => e.stopPropagation()}>{a.name}</a>
                      <small className="docs-preview">{a.description || "No description"}</small>
                    </td>
                    <td>{WHO[a.visibility]}</td>
                    <td>{a.mine ? "You" : a.createdBy}</td>
                    <td>{ago(a.updatedAt)}<small>Version {a.version}</small></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : apps.length ? (
          <Empty icon={AppWindow} title="No apps match">Try another search or filter.</Empty>
        ) : (
          <Empty icon={AppWindow} title="No apps yet">
            {runner
              ? "Ask Claude to build one through OrbytLink: a tracker, a form, a dashboard over your connected apps, anything your team needs. It is hosted here, keeps its own data and stays private until you share it."
              : "Apps can't run on this server yet: the apps runner isn't set up."}
          </Empty>
        )}
      </section>
    </>
  );
}

export function AppView({ id, call, operator, onChanged }: { id: string; call: Call; operator: boolean; onChanged: () => void }) {
  const [app, setApp] = useState<Data | null>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [logs, setLogs] = useState<Data[] | null>(null);
  useEffect(() => {
    setApp(null);
    setUrl("");
    setError("");
    setLogs(null);
    Promise.all([call(`/code-apps/${id}`), call(`/code-apps/${id}/session`, {})]).then(
      ([a, s]) => {
        setApp(a);
        setUrl(s.url);
      },
      (e) => setError((e as Error).message),
    );
  }, [id]);
  const share = async (visibility: string) => {
    try {
      setApp({ ...app, ...(await call(`/code-apps/${id}/visibility`, { visibility }, "PUT")) });
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const showLogs = async () => {
    try {
      setLogs((await call(`/code-apps/${id}/logs?limit=200`)).logs);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <>
      <div className="page-heading">
        <div>
          <a className="text-button back-link" href="#apps"><ArrowLeft size={16} /> Apps</a>
          <h1>{app?.name || (error ? "App" : "Loading…")}</h1>
          {app && <p>{app.description || WHO[app.visibility as AppSummary["visibility"]]}</p>}
        </div>
        {app && (
          <div className="heading-actions">
            {app.canEdit ? (
              <div className="catalog-select-wrap">
                <select aria-label="Who can open it" value={app.visibility} onChange={(e) => void share(e.target.value)}>
                  <option value="private">Only you</option>
                  <option value="workspace">Your workspace</option>
                  {(operator || app.visibility === "platform") && <option value="platform">Everyone on OrbytLink</option>}
                </select>
                <ChevronDown size={16} />
              </div>
            ) : (
              <span className="tag">{WHO[app.visibility as AppSummary["visibility"]]}</span>
            )}
            <button className="secondary" onClick={() => void showLogs()}><ScrollText size={16} /> Log</button>
            {url && <a className="secondary button-link" href={url} target="_blank" rel="noopener noreferrer"><ArrowUpRight size={16} /> New tab</a>}
          </div>
        )}
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {url && (
        <section className="panel app-frame">
          <iframe title={app?.name || "App"} src={url} sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads" referrerPolicy="no-referrer" />
        </section>
      )}
      {logs && (
        <Modal title="Log" subtitle="What the app logged, and its errors. Newest first." wide onClose={() => setLogs(null)}>
          <div className="app-log">
            {logs.length ? (
              <pre>{logs.map((l) => `${new Date(l.at).toLocaleString()}  ${l.level === "error" ? "ERROR  " : ""}${l.message}${l.user ? `  (${l.user})` : ""}`).join("\n")}</pre>
            ) : (
              <p className="muted">Nothing logged yet.</p>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
