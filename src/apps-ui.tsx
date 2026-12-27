// The console's Apps: each app's page with the app itself in a sandboxed frame, the app's
// full-screen page at /apps/<id>, and the short list under Apps in the sidebar. Apps are built by
// Claude through OrbytLink (server/codeapps/). Builders switch between the live app and the draft
// (test data), deploy, and see versions; admins turn on background running and set secrets.
import { useEffect, useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronDown, LoaderCircle, ScrollText, Bolt, Link2, Copy } from "./icons";
import { Modal } from "./main";

type Data = Record<string, any>;
type Call = (path: string, body?: unknown, method?: string) => Promise<any>;
export type AppSummary = {
  id: string;
  name: string;
  description: string;
  visibility: "private" | "workspace" | "platform";
  version: number;
  liveVersion: number | null;
  createdBy: string;
  mine: boolean;
  canEdit: boolean;
  updatedAt: number;
};

export const WHO: Record<AppSummary["visibility"], string> = { private: "Only you", workspace: "Your workspace", platform: "Everyone on OrbytLink" };
const when = (t: number) => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
export const appOfPage = (page: string) => (page.startsWith("app=") ? decodeURIComponent(page.slice(4)) : "");
// /apps/<id>: the app on a page of its own, to bookmark.
export const appFromPath = () => /^\/apps\/(app_[A-Za-z0-9]{6,40})\/?$/.exec(location.pathname)?.[1] ?? null;
const versionLabel = (a: Data) => (a.liveVersion == null ? `Draft, version ${a.version}` : a.version !== a.liveVersion ? `Live: version ${a.liveVersion} · Draft: version ${a.version}` : `Version ${a.liveVersion}`);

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
  return (
    <div className="sidebar-apps" id="sidebar-apps" aria-label="Apps">
      <a href="/outreach" target="_blank" rel="noopener">
        <span className="app-initial" aria-hidden="true">O</span>
        <span>Outreach</span>
      </a>
      <a href="/seo" target="_blank" rel="noopener">
        <span className="app-initial" aria-hidden="true">S</span>
        <span>SEO</span>
      </a>
      {apps.map((a) => (
        <a key={a.id} href={`#app=${a.id}`} className={current === a.id ? "active" : ""} aria-current={current === a.id ? "page" : undefined}>
          <span className="app-initial" aria-hidden="true">{a.name.slice(0, 1).toUpperCase()}</span>
          <span>{a.name}</span>
        </a>
      ))}
    </div>
  );
}

// The app, its draft or live version, and what a builder or admin can do with it.
function useApp(id: string, call: Call) {
  const [app, setApp] = useState<Data | null>(null);
  const [mode, setMode] = useState<"live" | "draft" | null>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    setError("");
    call(`/code-apps/${id}`).then(
      (a) => {
        setApp(a);
        const m = mode === "draft" && a.canEdit ? "draft" : a.liveVersion == null ? "draft" : "live";
        return call(`/code-apps/${id}/session`, { mode: m }).then((s) => {
          setMode(s.mode);
          setUrl(s.url);
        });
      },
      (e) => setError((e as Error).message),
    ).catch((e) => setError((e as Error).message));
  }, [id, reload]);
  const switchTo = async (m: "live" | "draft") => {
    try {
      const s = await call(`/code-apps/${id}/session`, { mode: m });
      setMode(s.mode);
      setUrl(s.url);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return { app, setApp, mode, url, error, setError, switchTo, refresh: () => setReload((n) => n + 1) };
}

function AppActions({ id, call, operator, onChanged, s, compact = false }: { id: string; call: Call; operator: boolean; onChanged: () => void; s: ReturnType<typeof useApp>; compact?: boolean }) {
  const { app, mode } = s;
  const [panel, setPanel] = useState<"" | "log" | "settings">("");
  const [busy, setBusy] = useState(false);
  if (!app) return null;
  const share = async (visibility: string) => {
    try {
      s.setApp({ ...app, ...(await call(`/code-apps/${id}/visibility`, { visibility }, "PUT")) });
      onChanged();
    } catch (e) {
      s.setError((e as Error).message);
    }
  };
  const deploy = async (version?: number) => {
    setBusy(true);
    try {
      await call(`/code-apps/${id}/deploy`, { version });
      onChanged();
      s.refresh();
      if (version === undefined) void s.switchTo("live");
    } catch (e) {
      s.setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const draftAhead = app.canEdit && app.version !== app.liveVersion;
  return (
    <>
      {app.canEdit && app.liveVersion != null && (
        <div className="segmented" role="radiogroup" aria-label="Version shown">
          {(["live", "draft"] as const).map((m) => (
            <button type="button" role="radio" aria-checked={mode === m} key={m} className={mode === m ? "active" : ""} onClick={() => void s.switchTo(m)} title={m === "draft" ? "The newest version, on test data" : "What people use"}>
              {m === "live" ? "Live" : "Draft"}
            </button>
          ))}
        </div>
      )}
      {draftAhead && (
        <button className="primary" disabled={busy} onClick={() => void deploy()} title={`Make version ${app.version} live`}>
          {busy ? <LoaderCircle className="spin" size={16} /> : <Bolt size={16} />} Deploy
        </button>
      )}
      {!compact &&
        (app.canEdit ? (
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
        ))}
      <button className="secondary" onClick={() => setPanel("settings")}>Settings</button>
      <button className="secondary" onClick={() => setPanel("log")}><ScrollText size={16} /> Log</button>
      {panel === "log" && <LogPanel id={id} call={call} onClose={() => setPanel("")} />}
      {panel === "settings" && <SettingsPanel id={id} app={app} mode={mode} call={call} onDeploy={(v) => void deploy(v)} onClose={() => setPanel("")} />}
    </>
  );
}

function LogPanel({ id, call, onClose }: { id: string; call: Call; onClose: () => void }) {
  const [logs, setLogs] = useState<Data[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    call(`/code-apps/${id}/logs?limit=200`).then((r) => setLogs(r.logs), (e) => setError((e as Error).message));
  }, [id]);
  return (
    <Modal title="Log" subtitle="What the app logged, failed jobs, and its errors. Newest first; test runs are marked (test)." wide onClose={onClose}>
      <div className="app-log">
        {error && <div className="error" role="alert">{error}</div>}
        {!logs ? (
          <p className="muted"><LoaderCircle className="spin" size={14} /> Loading…</p>
        ) : logs.length ? (
          <pre>{logs.map((l) => `${new Date(l.at).toLocaleString()}  ${l.level === "error" ? "ERROR  " : ""}${l.message}${l.user ? `  (${l.user})` : ""}`).join("\n")}</pre>
        ) : (
          <p className="muted">Nothing logged yet.</p>
        )}
      </div>
    </Modal>
  );
}

const Section = ({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) => (
  <section className="app-settings-section">
    <h3>{title}</h3>
    {hint && <p className="muted">{hint}</p>}
    {children}
  </section>
);

function SettingsPanel({ id, app, mode, call, onDeploy, onClose }: { id: string; app: Data; mode: "live" | "draft" | null; call: Call; onDeploy: (version: number) => void; onClose: () => void }) {
  const [s, setS] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [secret, setSecret] = useState({ name: "", value: "" });
  const [copied, setCopied] = useState(false);
  const load = () => call(`/code-apps/${id}/settings?mode=${mode === "draft" ? "draft" : "live"}`).then(setS, (e) => setError((e as Error).message));
  useEffect(() => {
    void load();
  }, [id]);
  const act = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const schedules: Data[] = s?.declares?.schedules ?? [];
  return (
    <Modal title={`${app.name}: settings`} subtitle={versionLabel(app)} wide onClose={onClose}>
      <div className="app-settings">
        {error && <div className="error" role="alert">{error}</div>}
        {!s ? (
          <p className="muted"><LoaderCircle className="spin" size={14} /> Loading…</p>
        ) : (
          <>
            <Section
              title="Background running"
              hint={`Schedules, jobs started by public links, and webhooks run when nobody has the app open. They run as one person in this workspace: their connected accounts, this workspace's credit.${schedules.length ? ` This app runs ${schedules.map((x) => `${x.job} ${x.every ? `every ${x.every}` : `at ${x.at} (${x.tz})`}`).join(", ")}.` : ""}`}
            >
              <div className="app-settings-row">
                <span>{s.background.runsAs ? <>On, running as <b>{s.background.runsAs === s.background.you ? "you" : s.background.runsAs}</b></> : "Off"}</span>
                {s.canManage && (
                  <>
                    {s.background.runsAs !== s.background.you && <button className="secondary" onClick={() => void act(() => call(`/code-apps/${id}/background`, { on: true }, "PUT"))}>{s.background.runsAs ? "Run as me instead" : "Turn on, as me"}</button>}
                    {s.background.runsAs && <button className="secondary" onClick={() => void act(() => call(`/code-apps/${id}/background`, { on: false }, "PUT"))}>Turn off</button>}
                  </>
                )}
              </div>
            </Section>
            <Section title="Secrets" hint="Keys the app's code reads with env.OL.secret(name). Stored encrypted for this workspace; nobody can read one back here.">
              {s.secrets.length > 0 && (
                <table className="docs-table compact">
                  <tbody>
                    {s.secrets.map((x: Data) => (
                      <tr key={x.name}>
                        <td><code>{x.name}</code>{x.declared && !x.set && <small> The app needs this</small>}</td>
                        <td>{x.set ? `Set ${when(x.at)} by ${x.by}` : "Not set"}</td>
                        <td>{s.canManage && x.set && <button className="text-button" onClick={() => void act(() => call(`/code-apps/${id}/secrets`, { name: x.name, value: "" }, "PUT"))}>Remove</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {s.canManage && (
                <form
                  className="app-settings-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act(() => call(`/code-apps/${id}/secrets`, secret, "PUT")).then(() => setSecret({ name: "", value: "" }));
                  }}
                >
                  <input aria-label="Secret name" placeholder="NAME" value={secret.name} onChange={(e) => setSecret({ ...secret, name: e.target.value.toUpperCase() })} />
                  <input aria-label="Secret value" type="password" autoComplete="off" placeholder="Value" value={secret.value} onChange={(e) => setSecret({ ...secret, value: e.target.value })} />
                  <button className="secondary" disabled={!secret.name || !secret.value}>Save</button>
                </form>
              )}
            </Section>
            <Section title="Gmail accounts" hint="Addresses this workspace has connected, which the app can send from. Connect more in Catalog → APIs → Gmail, or from inside the app.">
              {s.gmail.length ? (
                <ul className="app-settings-list">
                  {s.gmail.map((g: Data) => (
                    <li key={g.api}>{g.account || g.name} · {g.connected ? (g.canSend ? "Can send" : "Read only: allow sending in Catalog → APIs") : "Needs signing in again"}</li>
                  ))}
                </ul>
              ) : (
                <p className="muted">None connected.</p>
              )}
            </Section>
            {s.publicUrl && (
              <Section title="Public link" hint="Anyone can open this, without signing in: the app's unsubscribe links, forms and webhooks.">
                <div className="app-settings-row">
                  <code className="app-public-url">{s.publicUrl}</code>
                  <button className="secondary" onClick={() => void navigator.clipboard.writeText(s.publicUrl).then(() => setCopied(true))}><Copy size={16} /> {copied ? "Copied" : "Copy"}</button>
                </div>
              </Section>
            )}
            <Section title={mode === "draft" ? "Test jobs" : "Jobs"} hint={Object.entries(s.jobs.counts as Data).map(([k, n]) => `${n} ${k}`).join(" · ") || "No jobs yet."}>
              {s.jobs.jobs.length > 0 && (
                <div className="table-scroll">
                  <table className="docs-table compact">
                    <thead><tr><th>Job</th><th>Status</th><th>Next or last run</th><th /></tr></thead>
                    <tbody>
                      {s.jobs.jobs.map((j: Data) => (
                        <tr key={j.id}>
                          <td>{j.name}{j.key && <small>{j.key}</small>}</td>
                          <td>{j.status}{j.error && <small title={j.error}>{j.error.slice(0, 120)}</small>}</td>
                          <td>{when(j.runAt)}{j.steps ? <small>{j.steps} steps done</small> : null}</td>
                          <td>{s.canManage && ["queued", "waiting"].includes(j.status) && <button className="text-button" onClick={() => void act(() => call(`/code-apps/${id}/jobs/${j.id}/cancel`, { mode }))}>Cancel</button>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>
            {app.canEdit && app.versions?.length > 0 && (
              <Section title="Versions" hint="Every save is a version. Deploy an older one to roll back.">
                <div className="table-scroll">
                  <table className="docs-table compact">
                    <tbody>
                      {app.versions.map((v: Data) => (
                        <tr key={v.version}>
                          <td>Version {v.version}{v.live && <small>Live</small>}</td>
                          <td>{v.note || "No note"}<small>{when(v.at)} · {v.by}</small></td>
                          <td>{!v.live && <button className="text-button" onClick={() => onDeploy(v.version)}>Deploy</button>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {mode === "draft" && <button className="text-button" onClick={() => void act(() => call(`/code-apps/${id}/reset-test-data`, {}))}>Empty the test data</button>}
              </Section>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

const frame = (title: string, url: string) => <iframe title={title} src={url} sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads" referrerPolicy="no-referrer" />;

export function AppView({ id, call, operator, onChanged }: { id: string; call: Call; operator: boolean; onChanged: () => void }) {
  const s = useApp(id, call);
  const { app, url, error, mode } = s;
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>{app?.name || (error ? "App" : "Loading…")}</h1>
          {app && <p>{mode === "draft" ? `Draft, version ${app.version}, on test data. People use ${app.liveVersion == null ? "nothing yet: deploy it first" : `version ${app.liveVersion}`}.` : app.description || WHO[app.visibility as AppSummary["visibility"]]}</p>}
        </div>
        {app && (
          <div className="heading-actions">
            <AppActions id={id} call={call} operator={operator} onChanged={onChanged} s={s} />
            <a className="secondary button-link" href={`/apps/${id}`} target="_blank" rel="noopener"><ArrowUpRight size={16} /> Full screen</a>
          </div>
        )}
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {url && <section className={`panel app-frame${mode === "draft" ? " draft" : ""}`}>{frame(app?.name || "App", url)}</section>}
    </>
  );
}

// /apps/<id>: the app filling the window, with a slim bar.
export function AppFullPage({ id, call }: { id: string; call: Call }) {
  const s = useApp(id, call);
  const { app, url, error, mode } = s;
  return (
    <div className="apppage">
      <header className="docpage-bar">
        <a className="icon-button" href={`/#app=${id}`} title="Back to OrbytLink" aria-label="Back to OrbytLink">
          <img src="/assets/logo.svg" alt="" width={20} height={20} />
        </a>
        <div className="docpage-title">
          <strong>{app?.name || (error ? "App" : "Loading…")}</strong>
          {app && <small>{mode === "draft" ? `Draft, version ${app.version}, on test data` : app.description || WHO[app.visibility as AppSummary["visibility"]]}</small>}
        </div>
        {app && (
          <div className="docpage-actions">
            <AppActions id={id} call={call} operator={false} onChanged={() => undefined} s={s} compact />
            <button className="icon-button" title="Copy link" aria-label="Copy link" onClick={() => void navigator.clipboard.writeText(location.href)}><Link2 size={16} /></button>
          </div>
        )}
      </header>
      {error && (
        <div className="docpage-error">
          <div className="error" role="alert">{error === "No such app, or you can't open it" ? "This app isn't in your current workspace, or you can't open it. Switch workspace in OrbytLink and open it from Apps in the sidebar." : error}</div>
          <a className="secondary button-link" href="/">Open OrbytLink</a>
        </div>
      )}
      {url && <main className={`apppage-frame${mode === "draft" ? " draft" : ""}`}>{frame(app?.name || "App", url)}</main>}
    </div>
  );
}
