// SEO (/seo): keyword research, rank tracking, competitors, backlinks, site audits and AI visibility
// for the workspace's sites, on a page of its own like Outreach (and styled like it). Research runs
// on the workspace's own DataForSEO connection; every paid result says what it cost. The server side
// is server/seo/; each button here is one action of server/seo/tools.ts, the same ones agents use.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpRight, ChartLine, Download, Filter, LoaderCircle, Plus, RefreshCw, Search, ShieldCheck, Sparkles, SquarePen, Trash2, Link2, Tag, Upload, MapPin } from "./icons";
import { Empty, Modal } from "./main";

type Data = Record<string, any>;
type Call = (path: string, body?: unknown, method?: string) => Promise<any>;
const VIEWS = [
  ["overview", "Overview"],
  ["keywords", "Keywords"],
  ["rankings", "Rankings"],
  ["search", "Search Console"],
  ["competitors", "Competitors"],
  ["backlinks", "Backlinks"],
  ["audit", "Audit"],
  ["local", "Local"],
  ["ai", "AI visibility"],
] as const;
type View = (typeof VIEWS)[number][0];
const routeOf = () => {
  const m = /^#([a-z]+)=(\d+)$/.exec(location.hash);
  if (m && VIEWS.some(([v]) => v === m[1])) return { view: m[1] as View, project: Number(m[2]) };
  return { view: null, project: 0 };
};
export const isSeoPath = () => /^\/seo\/?$/.test(location.pathname);

// ── Formatting ───────────────────────────────────────────────────────────────
const n = (v: unknown) => (typeof v === "number" ? (v >= 10000 ? `${(v / 1000).toFixed(v >= 100000 ? 0 : 1)}K` : v.toLocaleString()) : "–");
const usd = (v: unknown) => (typeof v === "number" ? (v === 0 ? "$0" : v < 0.01 ? `$${v.toFixed(4)}` : v < 1 ? `$${v.toFixed(3)}` : `$${v.toFixed(2)}`) : "–");
const money = (v: unknown) => (typeof v === "number" ? `$${v >= 1000 ? `${(v / 1000).toFixed(1)}K` : v.toFixed(2)}` : "–");
const when = (t?: number | null) => (t ? new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "Never");
const pathOf = (u: string) => {
  try {
    const x = new URL(u);
    return x.pathname + x.search || "/";
  } catch {
    return u;
  }
};
const costNote = (r: Data | null) => (!r ? "" : r.cached ? "From the last 7 days' results, free" : `Cost ${usd(r.cost)}`);
const INTENT: Record<string, string> = { informational: "Info", navigational: "Nav", commercial: "Commercial", transactional: "Transactional" };

function Spark({ values, invert = false }: { values: number[]; invert?: boolean }) {
  if (!values?.length || values.length < 2) return <span className="muted">–</span>;
  const max = Math.max(...values),
    min = Math.min(...values);
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 60 + 2},${18 - (((invert ? max - v : v - min) / (max - min || 1)) * 14 + 2)}`).join(" ");
  return (
    <svg className="seo-spark" width="64" height="20" viewBox="0 0 64 20" aria-hidden="true">
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}
const Change = ({ v }: { v: number | null }) => (v == null || v === 0 ? <span className="muted">–</span> : v > 0 ? <span className="seo-up"><ArrowUp size={12} />{v}</span> : <span className="seo-down"><ArrowDown size={12} />{-v}</span>);
const Section = ({ title, action, children }: { title: ReactNode; action?: ReactNode; children: ReactNode }) => (
  <section className="panel">
    <div className="section-heading"><h2>{title}</h2>{action}</div>
    {children}
  </section>
);
const Stats = ({ items }: { items: [string, ReactNode, ReactNode?][] }) => (
  <div className="outreach-stats seo-stats">
    {items.map(([label, value, hint]) => (
      <div className="panel outreach-stat" key={label}>
        <small>{label}</small>
        <strong>{value}</strong>
        {hint && <small>{hint}</small>}
      </div>
    ))}
  </div>
);
const Loading = () => <div className="seo-loading"><LoaderCircle className="spin" size={18} /> Loading…</div>;
const Ext = ({ href, children }: { href: string; children: ReactNode }) => (
  <a className="seo-link" href={href} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>{children}</a>
);

type Ctx = { call: Call; act: (action: string, body?: Data) => Promise<any>; base: Data; refresh: () => void; notify: (m: string) => void; setError: (m: string) => void };

export function SeoPage({ call, workspaceName, notify }: { call: Call; workspaceName: string; notify: (m: string) => void }) {
  const [route, setRoute] = useState(routeOf);
  const [base, setBase] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const refresh = () => setTick((x) => x + 1);
  useEffect(() => {
    const fn = () => setRoute(routeOf());
    window.addEventListener("hashchange", fn);
    // Back from connecting DataForSEO in another tab.
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("hashchange", fn);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  useEffect(() => {
    call("/seo").then(setBase, (e) => setError((e as Error).message));
  }, [tick]);
  const act = (action: string, body: Data = {}) => call(`/seo/do/${action}`, body);
  const project = base?.projects?.find((p: Data) => p.id === route.project);
  const ctx: Ctx | null = base ? { call, act, base, refresh, notify, setError } : null;
  return (
    <div className="docpage outreach seo">
      <header className="docpage-bar">
        <a className="icon-button" href="/" title="Back to OrbytLink" aria-label="Back to OrbytLink">
          <img src="/assets/logo.svg" alt="" width={20} height={20} />
        </a>
        <div className="docpage-title">
          <strong><a href="#" className="seo-home">SEO</a></strong>
          <small>{workspaceName}</small>
        </div>
        {project && (
          <>
            <select className="seo-project-select" aria-label="Project" value={project.id} onChange={(e) => (location.hash = `${route.view}=${e.target.value}`)}>
              {base!.projects.map((p: Data) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <nav className="outreach-nav" aria-label="SEO">
              {VIEWS.map(([v, label]) => (
                <a key={v} href={`#${v}=${project.id}`} className={route.view === v ? "active" : ""} aria-current={route.view === v ? "page" : undefined}>{label}</a>
              ))}
            </nav>
          </>
        )}
      </header>
      <main className="outreach-main">
        {error && <div className="error" role="alert" onClick={() => setError("")}>{error}</div>}
        {!ctx ? (
          <Loading />
        ) : (
          <>
            {(!ctx.base.dataforseo.ready || ctx.base.dataforseo.ownProblem) && <ConnectNote d={ctx.base.dataforseo} />}
            {!route.view || !project ? (
              <ProjectsView {...ctx} missing={!!route.project && !project} />
            ) : route.view === "overview" ? (
              <OverviewView key={project.id} p={project} {...ctx} />
            ) : route.view === "keywords" ? (
              <KeywordsView key={project.id} p={project} {...ctx} />
            ) : route.view === "rankings" ? (
              <RankingsView key={project.id} p={project} {...ctx} />
            ) : route.view === "competitors" ? (
              <CompetitorsView key={project.id} p={project} {...ctx} />
            ) : route.view === "backlinks" ? (
              <BacklinksView key={project.id} p={project} {...ctx} />
            ) : route.view === "audit" ? (
              <AuditView key={project.id} p={project} {...ctx} />
            ) : route.view === "search" ? (
              <SearchView key={project.id} p={project} {...ctx} />
            ) : route.view === "local" ? (
              <LocalView key={project.id} p={project} {...ctx} />
            ) : (
              <AiView key={project.id} p={project} {...ctx} />
            )}
          </>
        )}
      </main>
    </div>
  );
}

// Shown only when SEO can't get data, or when the workspace's own DataForSEO connection needs fixing
// (Instant serves meanwhile).
function ConnectNote({ d }: { d: Data }) {
  return (
    <div className="panel info-row seo-connect">
      <Link2 size={16} />
      <span>{d.ownProblem ? `${d.ownProblem} Until then SEO uses OrbytLink credit.` : d.hint}</span>
      <a className="secondary compact button-link" href={d.ownProblem ? "/#connections" : "/#connect=mcp:dataforseo"} target="_blank" rel="noopener">
        {d.ownProblem ? "Open Connections" : "Connect DataForSEO"} <ArrowUpRight size={14} />
      </a>
    </div>
  );
}

// Where SEO's data comes from, for the Overview page.
function SourceRow({ d }: { d: Data }) {
  return (
    <div className="outreach-setting">
      <div>
        <span>Data</span>
        <small>
          {d.via === "own"
            ? `DataForSEO, on this workspace's own account (${d.name}). Remove that connection to use OrbytLink credit instead.`
            : d.via === "instant"
              ? "DataForSEO through OrbytLink, paid from this workspace's credit. Connect your own DataForSEO account to be billed there instead."
              : d.hint}
        </small>
      </div>
      {d.via === "own" ? (
        <a className="text-button" href="/#connections" target="_blank" rel="noopener">Connections</a>
      ) : (
        <a className="text-button" href="/#connect=mcp:dataforseo" target="_blank" rel="noopener">Use my own account</a>
      )}
    </div>
  );
}

// ── Projects ─────────────────────────────────────────────────────────────────
function ProjectsView({ base, act, refresh, notify, setError, missing }: Ctx & { missing: boolean }) {
  const [creating, setCreating] = useState(false);
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>SEO</h1>
          <p>Keywords, rankings, competitors, site health and AI visibility for your sites.</p>
        </div>
        {base.canEdit && <button className="primary" onClick={() => setCreating(true)}><Plus size={16} /> New project</button>}
      </div>
      {missing && <div className="error" role="alert">That project doesn't exist or was deleted.</div>}
      <Stats items={[["Projects", base.projects.length], ["Spent today", usd(base.spend.today)], ["Spent this month", usd(base.spend.month)], ["Last 30 days", usd(base.spend.last30)]]} />
      <section className="panel">
        {base.projects.length ? (
          <div className="table-scroll">
            <table className="docs-table">
              <thead><tr><th>Project</th><th>Market</th><th>Saved keywords</th><th>Tracked</th><th>In top 10</th><th>Site health</th></tr></thead>
              <tbody>
                {base.projects.map((p: Data) => (
                  <tr key={p.id} onClick={() => (location.hash = `overview=${p.id}`)}>
                    <td><a className="docs-title" href={`#overview=${p.id}`} onClick={(e) => e.stopPropagation()}>{p.name}</a><small>{p.domain}</small></td>
                    <td>{p.market.label}</td>
                    <td>{p.keywords}</td>
                    <td>{p.tracked}</td>
                    <td>{p.top10}</td>
                    <td>{p.audit?.score != null ? `${p.audit.score} / 100` : p.audit?.status === "running" ? "Auditing…" : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={ChartLine} title="No SEO projects yet">A project is one site in one market: its keywords, rankings, audits and AI visibility.</Empty>
        )}
      </section>
      {creating && (
        <ProjectModal
          base={base}
          onClose={() => setCreating(false)}
          onSave={async (v) => {
            try {
              const r = await act("create_project", v);
              notify("Project created");
              refresh();
              location.hash = `keywords=${r.project.id}`;
            } catch (e) {
              setError((e as Error).message);
            }
            setCreating(false);
          }}
        />
      )}
    </>
  );
}

function ProjectModal({ base, p, onClose, onSave, onDelete }: { base: Data; p?: Data; onClose: () => void; onSave: (v: Data) => Promise<void>; onDelete?: () => void }) {
  const [v, setV] = useState<Data>({
    name: p?.name ?? "",
    domain: p?.domain ?? "",
    location: p?.location_code ?? 2840,
    language: p?.language_code ?? "en",
    competitors: (p?.competitors ?? []).join("\n"),
    brands: (p?.brands ?? []).join(", "),
  });
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <Modal title={p ? "Project settings" : "New project"} subtitle="One site in one market. Research and rank checks use this market." onClose={onClose}>
      <form
        className="form-body"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          await onSave({ ...v, location: Number(v.location), competitors: v.competitors.split(/[\n,]/), brands: v.brands.split(",") });
          setBusy(false);
        }}
      >
        <label className="field"><span>Domain</span><input autoFocus={!p} required value={v.domain} onChange={set("domain")} placeholder="example.com" /></label>
        <label className="field"><span>Name</span><input value={v.name} onChange={set("name")} placeholder="Defaults to the domain" /></label>
        <div className="seo-row">
          <label className="field"><span>Country</span><select value={v.location} onChange={set("location")}>{base.locations.map((l: Data) => <option key={l.code} value={l.code}>{l.name}</option>)}</select></label>
          <label className="field"><span>Language</span><select value={v.language} onChange={set("language")}>{base.languages.map((l: Data) => <option key={l.code} value={l.code}>{l.name}</option>)}</select></label>
        </div>
        <label className="field"><span>Competitors</span><textarea rows={3} value={v.competitors} onChange={set("competitors")} placeholder={"rival.com\nanother-rival.com"} /><small>Up to 10 domains, one per line. Used for the keyword gap and AI visibility.</small></label>
        <label className="field"><span>Brand names</span><input value={v.brands} onChange={set("brands")} placeholder="Acme, Acme Tools" /><small>How AI answers might name you, besides the domain.</small></label>
        <div className="form-footer">
          {onDelete && <button type="button" className="secondary danger seo-left" onClick={onDelete}><Trash2 size={16} /> Delete project</button>}
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy || !v.domain.trim()}>{p ? "Save" : "Create project"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ── Overview ─────────────────────────────────────────────────────────────────
function OverviewView({ p, base, act, refresh, notify, setError }: Ctx & { p: Data }) {
  const [info, setInfo] = useState<Data | null>(null);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    Promise.all([act("get_project", { project: p.id }), act("rank_history", { project: p.id, days: 30 }), act("audit", { project: p.id }), act("ai_visibility", { project: p.id })]).then(
      ([proj, ranks, audit, ai]) => setInfo({ proj, ranks, audit, ai }),
      (e) => setError(e.message),
    );
  }, [p.id, p.updated_at]);
  const last = info?.ranks.days.at(-1);
  const lastRun = info?.ai.runs?.[0];
  const steps: [boolean, string, string, string][] = [
    [p.keywords > 0, "Research keywords", "Find what people search for and save the ones worth winning.", `#keywords=${p.id}`],
    [p.tracked > 0, "Track rankings", "Turn on tracking for your target keywords and check where you stand.", `#rankings=${p.id}`],
    [!!info?.audit.audit, "Audit the site", "Find broken pages, missing titles and what blocks crawlers. Free.", `#audit=${p.id}`],
    [!!lastRun, "Check AI visibility", "See whether ChatGPT and Google's AI answers mention you.", `#ai=${p.id}`],
  ];
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>{p.name}</h1>
          <p><Ext href={`https://${p.domain}`}>{p.domain}</Ext> · {p.market.label}</p>
        </div>
        {base.canEdit && <button className="secondary" onClick={() => setEditing(true)}>Project settings</button>}
      </div>
      {p.schedule_error && <div className="error" role="alert">{p.schedule_error}</div>}
      {!info ? (
        <Loading />
      ) : (
        <>
          <Stats
            items={[
              ["Tracked keywords", p.tracked, `${p.keywords} saved`],
              ["In top 10", last ? last.top10 : p.top10, last ? `${last.top3} in the top 3` : undefined],
              ["Average position", last?.avg ?? "–", last ? `on ${last.day}` : "No checks yet"],
              ["Site health", info.audit.audit?.score != null ? `${info.audit.audit.score} / 100` : "–", info.audit.audit ? `${info.audit.audit.pages} pages read` : "Not audited"],
              ["AI mentions", lastRun?.mentionRate != null ? `${lastRun.mentionRate}%` : "–", lastRun ? `of ${lastRun.answers} answers` : "No runs yet"],
            ]}
          />
          {steps.some(([done]) => !done) && (
            <Section title="Next steps">
              <div className="seo-steps">
                {steps.map(([done, title, text, href]) => (
                  <a key={title} href={href} className={done ? "done" : ""}>
                    <span className={`status ${done ? "good" : ""}`}><i />{done ? "Done" : "To do"}</span>
                    <strong>{title}</strong>
                    <small>{text}</small>
                  </a>
                ))}
              </div>
            </Section>
          )}
          <ContextPanel p={p} base={base} act={act} notify={notify} setError={setError} />
          <Section title="Schedules">
            <div className="outreach-settings">
              <div className="outreach-setting">
                <div><span>Rank checks</span><small>{p.rank_schedule === "off" ? "Run by hand from Rankings." : `${p.rank_schedule === "daily" ? "Every day" : "Every week"}, ${p.rank_device}, top ${p.rank_depth} results. About ${usd(info.proj.rankCheck.usd)} a check.`}</small></div>
                <a className="text-button" href={`#rankings=${p.id}`}>Change</a>
              </div>
              <div className="outreach-setting">
                <div><span>AI visibility</span><small>{p.ai_schedule === "off" ? "Run by hand from AI visibility." : `Every week on ${info.proj.aiRun.prompts} prompts. About ${usd(info.proj.aiRun.usd)} a run.`}</small></div>
                <a className="text-button" href={`#ai=${p.id}`}>Change</a>
              </div>
              <div className="outreach-setting">
                <div><span>Site audits</span><small>{p.audit_schedule === "off" ? "Run by hand from Audit." : `${p.audit_schedule === "weekly" ? "Every week" : "Every month"}, up to ${p.audit_pages} pages${p.audit_lighthouse ? `, Lighthouse on ${p.audit_lighthouse}` : ""}.`}</small></div>
                <a className="text-button" href={`#audit=${p.id}`}>Change</a>
              </div>
              <SourceRow d={base.dataforseo} />
              <div className="outreach-setting">
                <div><span>Competitors</span><small>{p.competitors.length ? p.competitors.join(", ") : "None yet. Add them in Project settings, or from Competitors."}</small></div>
              </div>
            </div>
          </Section>
        </>
      )}
      {editing && (
        <ProjectModal
          base={base}
          p={p}
          onClose={() => setEditing(false)}
          onDelete={() => {
            setEditing(false);
            setDeleting(true);
          }}
          onSave={async (v) => {
            try {
              await act("update_project", { project: p.id, ...v });
              notify("Project saved");
              refresh();
            } catch (e) {
              setError((e as Error).message);
            }
            setEditing(false);
          }}
        />
      )}
      {deleting && (
        <Modal title={`Delete ${p.name}?`} subtitle="Its saved keywords, rank history, audits and AI visibility runs go with it. Spend records stay." onClose={() => setDeleting(false)}>
          <div className="form-body">
            <div className="form-footer">
              <button className="secondary" onClick={() => setDeleting(false)}>Cancel</button>
              <button
                className="danger"
                onClick={async () => {
                  try {
                    await act("delete_project", { project: p.id });
                    notify("Project deleted");
                    location.hash = "";
                    refresh();
                  } catch (e) {
                    setError((e as Error).message);
                  }
                }}
              >
                Delete project
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

// ── Keywords: research and the saved list ───────────────────────────────────
// A spreadsheet download of what's on screen.
function downloadCsv(name: string, header: string[], rows: unknown[][]) {
  const cell = (v: unknown) => {
    const t = v == null ? "" : Array.isArray(v) ? v.join("; ") : String(v);
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const blob = new Blob([[header, ...rows].map((r) => r.map(cell).join(",")).join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

// Filters for any keyword list: words in or out, volume, difficulty, intent.
type KwFilter = { include: string; exclude: string; minVolume: string; maxKd: string; intent: string };
const NO_FILTER: KwFilter = { include: "", exclude: "", minVolume: "", maxKd: "", intent: "" };
const filterKeywords = (rows: Data[], f: KwFilter) => {
  const inc = f.include.toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
  const exc = f.exclude.toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
  return rows.filter(
    (r) =>
      (!inc.length || inc.some((w) => r.keyword.includes(w))) &&
      !exc.some((w) => r.keyword.includes(w)) &&
      (!f.minVolume || (r.volume ?? 0) >= Number(f.minVolume)) &&
      (!f.maxKd || (r.kd != null && r.kd <= Number(f.maxKd))) &&
      (!f.intent || r.intent === f.intent),
  );
};
function FilterBar({ f, setF, children }: { f: KwFilter; setF: (f: KwFilter) => void; children?: ReactNode }) {
  const set = (k: keyof KwFilter) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const on = Object.values(f).some(Boolean);
  return (
    <div className="seo-filters">
      <input value={f.include} onChange={set("include")} placeholder="Include words" aria-label="Include words" />
      <input value={f.exclude} onChange={set("exclude")} placeholder="Exclude words" aria-label="Exclude words" />
      <input value={f.minVolume} onChange={set("minVolume")} inputMode="numeric" placeholder="Min volume" aria-label="Minimum volume" />
      <input value={f.maxKd} onChange={set("maxKd")} inputMode="numeric" placeholder="Max KD" aria-label="Maximum difficulty" />
      <select value={f.intent} onChange={set("intent")} aria-label="Intent">
        <option value="">Any intent</option>
        {Object.entries(INTENT).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      {on && <button type="button" className="text-button" onClick={() => setF(NO_FILTER)}>Clear</button>}
      {children}
    </div>
  );
}

type Col = [string, (r: Data) => ReactNode, ((r: Data) => number | string | null)?];
function KeywordTable({ rows, selected, setSelected, extra, onOpen }: { rows: Data[]; selected?: Set<string>; setSelected?: (s: Set<string>) => void; extra?: Col[]; onOpen?: (r: Data) => void }) {
  const [sort, setSort] = useState<{ col: string; dir: 1 | -1 } | null>(null);
  const keys: Record<string, (r: Data) => number | string | null> = { Keyword: (r) => r.keyword, Volume: (r) => r.volume, KD: (r) => r.kd, CPC: (r) => r.cpc, Intent: (r) => r.intent };
  for (const [h, , k] of extra ?? []) if (k) keys[h] = k;
  const sorted = useMemo(() => {
    if (!sort || !keys[sort.col]) return rows;
    const get = keys[sort.col];
    // Empty values go last whichever way.
    return [...rows].sort((a, b) => {
      const x = get(a),
        y = get(b);
      if (x == null || x === "") return y == null || y === "" ? 0 : 1;
      if (y == null || y === "") return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  }, [rows, sort]);
  const all = selected && rows.length > 0 && rows.every((r) => selected.has(r.keyword));
  const toggle = (k: string) => {
    const s = new Set(selected);
    if (s.has(k)) s.delete(k);
    else s.add(k);
    setSelected!(s);
  };
  const head = (h: string, title?: string) =>
    keys[h] ? (
      <th key={h} title={title} aria-sort={sort?.col === h ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
        <button type="button" className="seo-sort" onClick={() => setSort(sort?.col === h ? (sort.dir === -1 ? { col: h, dir: 1 } : null) : { col: h, dir: h === "Keyword" || h === "Rank" ? 1 : -1 })}>
          {h}
          {sort?.col === h && (sort.dir === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
        </button>
      </th>
    ) : (
      <th key={h} title={title}>{h}</th>
    );
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            {selected && <th className="check-cell"><input type="checkbox" aria-label="Select all" checked={!!all} onChange={() => setSelected!(all ? new Set() : new Set(rows.map((r) => r.keyword)))} /></th>}
            {head("Keyword")}{head("Volume")}{head("KD", "Keyword difficulty, 0–100")}{head("CPC")}{head("Intent")}<th>Trend</th>
            {extra?.map(([h]) => head(h))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.keyword}>
              {selected && <td className="check-cell"><input type="checkbox" aria-label={`Select ${r.keyword}`} checked={selected.has(r.keyword)} onChange={() => toggle(r.keyword)} /></td>}
              <td>
                {onOpen ? <button className="text-button seo-kw" onClick={() => onOpen(r)}>{r.keyword}</button> : r.keyword}
                {r.tags?.length ? <small>{r.tags.join(", ")}</small> : null}
              </td>
              <td>{n(r.volume)}</td>
              <td>{r.kd == null ? "–" : <span className={`seo-kd ${r.kd >= 70 ? "hard" : r.kd >= 40 ? "mid" : "easy"}`}>{Math.round(r.kd)}</span>}</td>
              <td>{r.cpc == null ? "–" : `$${r.cpc.toFixed(2)}`}</td>
              <td>{INTENT[r.intent] ?? "–"}</td>
              <td><Spark values={r.trend} /></td>
              {extra?.map(([h, f]) => <td key={h}>{f(r)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function KeywordsView({ p, base, act, refresh, notify, setError }: Ctx & { p: Data }) {
  const [seeds, setSeeds] = useState("");
  const [mode, setMode] = useState("ideas");
  const [busy, setBusy] = useState("");
  const [research, setResearch] = useState<Data | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [saved, setSaved] = useState<Data | null>(null);
  const [mine, setMine] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [serp, setSerp] = useState<string | null>(null);
  const [n2, setN2] = useState(0);
  const [rf, setRf] = useState<KwFilter>(NO_FILTER);
  const [sf, setSf] = useState<KwFilter>(NO_FILTER);
  const [tag, setTag] = useState("");
  const [modal, setModal] = useState<"" | "import" | "tag" | { rename: string }>("");
  useEffect(() => {
    act("keywords", { project: p.id }).then(setSaved, (e) => setError(e.message));
  }, [p.id, n2]);
  const reload = () => {
    setN2((x) => x + 1);
    refresh();
  };
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy("");
  };
  const savedSet = useMemo(() => new Set((saved?.keywords ?? []).map((k: Data) => k.keyword)), [saved]);
  const shown = filterKeywords((saved?.keywords ?? []).filter((k: Data) => (!search || k.keyword.includes(search.toLowerCase())) && (!tag || k.tags.includes(tag))), sf);
  const researched = research ? filterKeywords(research.rows, rf) : [];
  const saveRows = (track: boolean) =>
    run("save", async () => {
      const rows = researched.filter((r: Data) => picked.has(r.keyword));
      const r = await act("save_keywords", { project: p.id, rows, track });
      notify(`${r.added} saved${r.updated ? `, ${r.updated} updated` : ""}${track ? " and tracked" : ""}`);
      if (r.note) setError(r.note);
      setPicked(new Set());
      reload();
    });
  const bulk = (action: string, body: Data, done: string) =>
    run(action, async () => {
      const r = await act(action, { project: p.id, keywords: [...mine], ...body });
      notify(done);
      if (r?.note) setError(r.note);
      setMine(new Set());
      reload();
    });
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Keywords</h1>
          <p>Find what people search for in {p.market.label}, then save and track the keywords worth winning.</p>
        </div>
      </div>
      {base.canEdit && (
        <Section title="Research" action={research && <small className="muted">{costNote(research)}</small>}>
          <form
            className="outreach-inline-form seo-research"
            onSubmit={(e) => {
              e.preventDefault();
              void run("research", async () => {
                const r = await act("keyword_research", { project: p.id, seeds: seeds.split(","), mode, limit: 200 });
                setResearch(r);
                setPicked(new Set());
              });
            }}
          >
            <input value={seeds} onChange={(e) => setSeeds(e.target.value)} placeholder={mode === "ideas" ? "Seed keywords, separated by commas" : "One seed keyword"} aria-label="Seed keywords" />
            <div className="segmented" role="radiogroup" aria-label="Kind of research">
              {[["ideas", "Ideas"], ["suggestions", "Long-tail"], ["related", "Related"]].map(([v, l]) => (
                <button type="button" role="radio" aria-checked={mode === v} className={mode === v ? "active" : ""} key={v} onClick={() => setMode(v)}>{l}</button>
              ))}
            </div>
            <button className="primary" disabled={!seeds.trim() || !!busy || !base.dataforseo.ready}>{busy === "research" ? <LoaderCircle className="spin" size={16} /> : <Search size={16} />} Research</button>
          </form>
          {research &&
            (research.rows.length ? (
              <>
                <div className="seo-bar">
                  <span className="muted">{researched.length === research.rows.length ? `${research.rows.length} keywords` : `${researched.length} of ${research.rows.length} keywords`} · {picked.size} selected</span>
                  <button className="secondary compact" title="Download as a spreadsheet" onClick={() => downloadCsv(`keywords-${seeds.split(",")[0].trim() || "research"}.csv`, ["keyword", "volume", "kd", "cpc", "intent"], researched.map((r: Data) => [r.keyword, r.volume, r.kd, r.cpc, r.intent]))}><Download size={14} /> CSV</button>
                  <button className="secondary compact" disabled={!picked.size || !!busy} onClick={() => void saveRows(false)}>Save</button>
                  <button className="secondary compact" disabled={!picked.size || !!busy} onClick={() => void saveRows(true)}>Save and track</button>
                </div>
                <FilterBar f={rf} setF={setRf} />
                <KeywordTable rows={researched} selected={picked} setSelected={setPicked} onOpen={(r) => setSerp(r.keyword)} extra={[["", (r) => (savedSet.has(r.keyword) ? <span className="tag">Saved</span> : null)]]} />
              </>
            ) : (
              <p className="outreach-pad muted">No keywords found for that. Try a broader seed.</p>
            ))}
        </Section>
      )}
      <Section
        title={<>Saved keywords <span className="count">{saved?.keywords.length ?? 0}</span></>}
        action={
          base.canEdit ? (
            <div className="seo-actions">
              <button className="secondary compact" onClick={() => setModal("import")}><Upload size={14} /> Import</button>
              {saved?.keywords.length ? <button className="secondary compact" title="Download as a spreadsheet" onClick={() => downloadCsv(`${p.domain}-keywords.csv`, ["keyword", "volume", "kd", "cpc", "intent", "position", "url", "best", "tracked", "tags"], shown.map((r: Data) => [r.keyword, r.volume, r.kd, r.cpc, r.intent, r.position, r.url, r.best, r.tracked ? "yes" : "no", r.tags]))}><Download size={14} /> CSV</button> : null}
              {mine.size > 0 && (
                <>
                  <button className="secondary compact" disabled={!!busy} onClick={() => setModal("tag")}><Tag size={14} /> Tags</button>
                  <button className="secondary compact" disabled={!!busy} onClick={() => void bulk("track_keywords", { on: true }, "Tracking on")}>Track</button>
                  <button className="secondary compact" disabled={!!busy} onClick={() => void bulk("track_keywords", { on: false }, "Tracking off")}>Untrack</button>
                  <button className="secondary compact danger" disabled={!!busy} onClick={() => void bulk("remove_keywords", {}, "Removed")}>Remove</button>
                </>
              )}
              {saved?.keywords.length ? <button className="secondary compact" title="Fresh volume, difficulty and CPC for every saved keyword (paid)" disabled={!!busy || !base.dataforseo.ready} onClick={() => void run("refresh", async () => { const r = await act("refresh_metrics", { project: p.id }); notify(`Metrics refreshed for ${r.updated} keywords (${usd(r.cost)})`); reload(); })}>
                {busy === "refresh" ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />} Refresh metrics
              </button> : null}
            </div>
          ) : null
        }
      >
        {!saved ? (
          <Loading />
        ) : saved.keywords.length ? (
          <>
            {saved.tags.length > 0 && (
              <div className="seo-chips">
                <button className={`tag${tag ? "" : " active"}`} onClick={() => setTag("")}>All</button>
                {saved.tags.map((t: string) => (
                  <span key={t} className="seo-chip">
                    <button className={`tag${tag === t ? " active" : ""}`} onClick={() => setTag(tag === t ? "" : t)}>{t}</button>
                    {base.canEdit && <button className="icon-button" aria-label={`Rename or delete ${t}`} title="Rename or delete" onClick={() => setModal({ rename: t })}><SquarePen size={13} /></button>}
                  </span>
                ))}
              </div>
            )}
            <FilterBar f={sf} setF={setSf}>
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search" aria-label="Search saved keywords" />
            </FilterBar>
            <KeywordTable
              rows={shown}
              selected={base.canEdit ? mine : undefined}
              setSelected={setMine}
              onOpen={(r) => setSerp(r.keyword)}
              extra={[
                ["Rank", (r) => (r.position ?? (r.checked_at ? ">" + p.rank_depth : "–")), (r) => r.position],
                ["Tracked", (r) => (r.tracked ? <span className="status good"><i />Tracked</span> : <span className="muted">–</span>), (r) => (r.tracked ? 0 : 1)],
              ]}
            />
          </>
        ) : (
          <Empty icon={Tag} title="No saved keywords">Research above and save the keywords worth targeting, or import a list you already have.</Empty>
        )}
      </Section>
      {serp && <SerpModal keyword={serp} p={p} act={act} onClose={() => setSerp(null)} />}
      {modal === "import" && (
        <ImportModal
          onClose={() => setModal("")}
          onImport={async (v) => {
            const r = await act("import_keywords", { project: p.id, ...v });
            notify(`${r.added} imported${r.updated ? `, ${r.updated} updated` : ""} (${usd(r.cost)})`);
            if (r.note) setError(r.note);
            setModal("");
            reload();
          }}
        />
      )}
      {modal === "tag" && (
        <TagModal
          count={mine.size}
          tags={saved?.tags ?? []}
          onClose={() => setModal("")}
          onSave={async (add, remove) => {
            await act("tag_keywords", { project: p.id, keywords: [...mine], add, remove });
            notify("Tags changed");
            setModal("");
            setMine(new Set());
            reload();
          }}
        />
      )}
      {typeof modal === "object" && (
        <RenameTagModal
          tag={modal.rename}
          onClose={() => setModal("")}
          onSave={async (to) => {
            const r = await act("rename_tag", { project: p.id, from: modal.rename, to });
            notify(to ? `Renamed on ${r.changed} keywords` : `Removed from ${r.changed} keywords`);
            if (tag === modal.rename) setTag(to);
            setModal("");
            reload();
          }}
        />
      )}
    </>
  );
}

// Small forms for the saved-keyword list. Each shows its own error and stays open on failure.
function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr("");
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  return { busy, err, submit };
}
function ImportModal({ onClose, onImport }: { onClose: () => void; onImport: (v: Data) => Promise<void> }) {
  const [text, setText] = useState("");
  const [tags, setTags] = useState("");
  const [track, setTrack] = useState(false);
  const { busy, err, submit } = useSubmit();
  const count = text.split("\n").map((x) => x.trim()).filter(Boolean).length;
  return (
    <Modal title="Import keywords" subtitle="Paste a list you already have. Each keyword is saved with its volume, difficulty and CPC (paid)." onClose={onClose}>
      <form className="form-body" onSubmit={(e) => { e.preventDefault(); void submit(() => onImport({ keywords: text, tags: tags.split(","), track })); }}>
        {err && <div className="error">{err}</div>}
        <label className="field"><span>Keywords, one per line</span><textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder={"coffee beans\nespresso beans"} /></label>
        <label className="field"><span>Tags</span><input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Optional, separated by commas" /></label>
        <label className="check-row"><input type="checkbox" checked={track} onChange={(e) => setTrack(e.target.checked)} /><span>Track their rankings</span></label>
        <div className="form-footer">
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!count || busy}>{busy ? <LoaderCircle className="spin" size={16} /> : <Upload size={16} />} Import {count || ""}</button>
        </div>
      </form>
    </Modal>
  );
}
function TagModal({ count, tags, onClose, onSave }: { count: number; tags: string[]; onClose: () => void; onSave: (add: string[], remove: string[]) => Promise<void> }) {
  const [add, setAdd] = useState("");
  const [remove, setRemove] = useState<Set<string>>(new Set());
  const { busy, err, submit } = useSubmit();
  const adding = add.split(",").map((x) => x.trim()).filter(Boolean);
  return (
    <Modal title="Tags" subtitle={`For the ${count} selected keyword${count === 1 ? "" : "s"}.`} onClose={onClose}>
      <form className="form-body" onSubmit={(e) => { e.preventDefault(); void submit(() => onSave(adding, [...remove])); }}>
        {err && <div className="error">{err}</div>}
        <label className="field"><span>Add tags</span><input value={add} onChange={(e) => setAdd(e.target.value)} placeholder="Separated by commas" list="seo-tags" /></label>
        <datalist id="seo-tags">{tags.map((t) => <option key={t} value={t} />)}</datalist>
        {tags.length > 0 && (
          <div className="field">
            <span>Remove tags</span>
            <div className="outreach-checks">
              {tags.map((t) => (
                <label key={t} className="check"><input type="checkbox" checked={remove.has(t)} onChange={() => { const s = new Set(remove); if (s.has(t)) s.delete(t); else s.add(t); setRemove(s); }} /> {t}</label>
              ))}
            </div>
          </div>
        )}
        <div className="form-footer">
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={(!adding.length && !remove.size) || busy}>Save</button>
        </div>
      </form>
    </Modal>
  );
}
function RenameTagModal({ tag, onClose, onSave }: { tag: string; onClose: () => void; onSave: (to: string) => Promise<void> }) {
  const [to, setTo] = useState(tag);
  const { busy, err, submit } = useSubmit();
  return (
    <Modal title={`Tag "${tag}"`} subtitle="Rename it on every keyword that has it, or delete it." onClose={onClose}>
      <form className="form-body" onSubmit={(e) => { e.preventDefault(); void submit(() => onSave(to.trim())); }}>
        {err && <div className="error">{err}</div>}
        <label className="field"><span>Name</span><input value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <div className="form-footer">
          <button type="button" className="secondary danger seo-left" disabled={busy} onClick={() => void submit(() => onSave(""))}>Delete tag</button>
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!to.trim() || to.trim() === tag || busy}>Rename</button>
        </div>
      </form>
    </Modal>
  );
}

function SerpModal({ keyword, p, act, onClose }: { keyword: string; p: Data; act: Ctx["act"]; onClose: () => void }) {
  const [r, setR] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [device, setDevice] = useState("desktop");
  useEffect(() => {
    setR(null);
    act("serp", { project: p.id, keyword, device }).then(setR, (e) => setErr(e.message));
  }, [keyword, device]);
  return (
    <Modal title={keyword} subtitle={`Google results now, ${p.market.label}. ${r ? costNote(r).replace("7 days'", "day's") : ""}`} wide onClose={onClose}>
      <div className="form-body">
        <div className="seo-bar flush">
          <div className="segmented" role="radiogroup" aria-label="Device">
            {["desktop", "mobile"].map((d) => <button type="button" role="radio" aria-checked={device === d} className={device === d ? "active" : ""} key={d} onClick={() => setDevice(d)}>{d === "desktop" ? "Desktop" : "Mobile"}</button>)}
          </div>
          {r && <span className="muted">{r.position ? `${p.domain} is at #${r.position}` : `${p.domain} isn't in the top ${r.rows.filter((x: Data) => x.type === "organic").length || 10}`}</span>}
        </div>
        {err ? <div className="error">{err}</div> : !r ? <Loading /> : (
          <>
            {r.features.length > 0 && <p className="muted seo-features">On the page: {r.features.map((f: string) => f.replace(/_/g, " ")).join(", ")}</p>}
            {r.positionUnsure && <p className="muted">{r.positionUnsure}</p>}
            <ol className="seo-serp">
              {r.rows.filter((x: Data) => x.title).map((x: Data, i: number) => (
                <li key={i} className={x.domain && (x.domain === p.domain || x.domain.endsWith(`.${p.domain}`)) ? "mine" : ""}>
                  <span className="seo-rank">{x.type === "organic" ? x.rank : x.type.replace(/_/g, " ")}</span>
                  <div>{x.url || x.domain ? <Ext href={x.url || `https://${x.domain}/`}>{x.title}</Ext> : x.title}<small>{x.domain || "address unknown"}{x.url && pathOf(x.url) !== "/" ? pathOf(x.url) : ""}</small></div>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </Modal>
  );
}

// ── Rankings ─────────────────────────────────────────────────────────────────
function Bars({ days }: { days: Data[] }) {
  if (!days.length) return null;
  const max = Math.max(1, ...days.map((d) => d.ranked));
  return (
    <div className="seo-bars" role="img" aria-label="Keywords in the top 10 by day">
      {days.slice(-30).map((d) => (
        <div key={d.day} title={`${d.day}: ${d.top3} in top 3, ${d.top10} in top 10, ${d.ranked} ranked`}>
          <span style={{ height: `${(d.ranked / max) * 100}%` }} className="ranked" />
          <span style={{ height: `${(d.top10 / max) * 100}%` }} className="top10" />
        </div>
      ))}
    </div>
  );
}

function RankingsView({ p, base, act, refresh, notify, setError }: Ctx & { p: Data }) {
  const [kws, setKws] = useState<Data[] | null>(null);
  const [hist, setHist] = useState<Data | null>(null);
  const [est, setEst] = useState<Data | null>(null);
  const [open, setOpen] = useState<Data | null>(null);
  const [busy, setBusy] = useState(false);
  const [n2, setN2] = useState(0);
  const [days, setDays] = useState(7);
  const [changes, setChanges] = useState<Data | null>(null);
  useEffect(() => {
    Promise.all([act("keywords", { project: p.id, tracked: true }), act("rank_history", { project: p.id }), act("get_project", { project: p.id })]).then(
      ([k, h, g]) => {
        setKws(k.keywords);
        setHist(h);
        setEst(g.rankCheck);
      },
      (e) => setError(e.message),
    );
  }, [p.id, n2, p.updated_at]);
  useEffect(() => {
    act("rank_changes", { project: p.id, days }).then(setChanges, () => setChanges(null));
  }, [p.id, n2, days, p.updated_at]);
  const both = p.rank_device === "both";
  // While checks wait in DataForSEO's queue, look again every 20 seconds.
  useEffect(() => {
    if (!hist?.pending) return;
    const t = setTimeout(() => setN2((x) => x + 1), 20_000);
    return () => clearTimeout(t);
  }, [hist]);
  const last = hist?.days.at(-1);
  const save = async (patch: Data) => {
    try {
      await act("update_project", { project: p.id, ...patch });
      notify("Saved");
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Rankings</h1>
          <p>Where {p.domain} ranks on Google in {p.market.label}. {p.rank_checked_at ? `Last checked ${when(p.rank_checked_at)}.` : "Not checked yet."}</p>
        </div>
        {base.canEdit && (
          <button
            className="primary"
            disabled={busy || !kws?.length || !base.dataforseo.ready}
            title={est ? `About ${usd(est.usd)} for ${est.keywords} keywords` : undefined}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await act("check_rankings", { project: p.id });
                notify(r.posted ? `Checking ${r.posted} keywords; results arrive within a few minutes` : r.note);
                setN2((x) => x + 1);
              } catch (e) {
                setError((e as Error).message);
              }
              setBusy(false);
            }}
          >
            {busy ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />} Check rankings
          </button>
        )}
      </div>
      {!kws || !hist ? (
        <Loading />
      ) : (
        <>
          <Stats
            items={[
              ["Tracked", kws.length, est && est.usd > 0 ? `About ${usd(est.usd)} a check` : undefined],
              ["Top 3", last?.top3 ?? "–"],
              ["Top 10", last?.top10 ?? "–"],
              ["Ranked", last?.ranked ?? "–", p.rank_depth ? `in the top ${p.rank_depth}` : undefined],
              ["Average position", last?.avg ?? "–", hist.pending ? `${hist.pending} checks in progress` : undefined],
            ]}
          />
          {hist.days.length > 1 && (
            <Section title="Visibility" action={<small className="muted"><span className="seo-key top10" /> Top 10 <span className="seo-key ranked" /> Ranked</small>}>
              <Bars days={hist.days} />
            </Section>
          )}
          {changes && changes.compared > 0 && <ChangesPanel c={changes} days={days} setDays={setDays} onOpen={(id) => setOpen(kws.find((k) => k.id === id) ?? null)} />}
          {base.canEdit && (
            <Section title="Checks">
              <div className="outreach-settings">
                <div className="outreach-setting">
                  <div><span>Schedule</span><small>Scheduled checks run as you and are paid like a check by hand.</small></div>
                  <select value={p.rank_schedule} onChange={(e) => void save({ rank_schedule: e.target.value })} aria-label="Schedule">
                    <option value="off">Off</option><option value="daily">Every day</option><option value="weekly">Every week</option>
                  </select>
                </div>
                <div className="outreach-setting">
                  <div><span>Device and depth</span><small>Deeper checks find lower positions and cost more (priced per 10 results).</small></div>
                  <div className="seo-actions">
                    <select value={p.rank_device} onChange={(e) => void save({ rank_device: e.target.value })} aria-label="Device"><option value="desktop">Desktop</option><option value="mobile">Mobile</option><option value="both">Desktop and mobile</option></select>
                    <select value={p.rank_depth} onChange={(e) => void save({ rank_depth: Number(e.target.value) })} aria-label="Depth">{[10, 20, 30, 50, 100].map((d) => <option key={d} value={d}>Top {d}</option>)}</select>
                  </div>
                </div>
              </div>
            </Section>
          )}
          <section className="panel">
            {kws.length ? (
              <div className="table-scroll">
                <table className="docs-table">
                  <thead><tr><th>Keyword</th><th>{both ? "Desktop" : "Position"}</th><th>Change</th>{both && <><th>Mobile</th><th>Change</th></>}<th>Best</th><th>Volume</th><th>Ranking page</th><th>Checked</th></tr></thead>
                  <tbody>
                    {kws.map((k) => (
                      <tr key={k.id} onClick={() => setOpen(k)}>
                        <td><span className="docs-title">{k.keyword}</span></td>
                        <td>{k.position ?? (k.unsure ? <span className="muted" title="Google hid the address of some results in the last check, so it isn’t known whether your site was among them.">Unknown</span> : k.checked_at ? <span className="muted">Not in top {p.rank_depth}</span> : "–")}</td>
                        <td><Change v={k.change} /></td>
                        {both && <><td>{k.m_position ?? (k.m_unsure ? <span className="muted">Unknown</span> : k.checked_at ? <span className="muted">Not in top {p.rank_depth}</span> : "–")}</td><td><Change v={k.m_change} /></td></>}
                        <td>{k.best ?? "–"}</td>
                        <td>{n(k.volume)}</td>
                        <td>{k.url ? <Ext href={k.url}>{pathOf(k.url)}</Ext> : "–"}</td>
                        <td>{k.checked_at ? when(k.checked_at) : "–"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty icon={ChartLine} title="No tracked keywords">Save keywords in Keywords and choose Track, then check rankings here.</Empty>
            )}
          </section>
        </>
      )}
      {open && <HistoryModal k={open} p={p} act={act} onClose={() => setOpen(null)} />}
    </>
  );
}

// What moved over a period: the counts, the biggest gains and drops, and the spread of positions.
const BUCKETS = [["1-3", "1–3"], ["4-10", "4–10"], ["11-20", "11–20"], ["21-50", "21–50"], ["51-100", "51–100"], ["none", "Not ranked"]] as const;
function ChangesPanel({ c, days, setDays, onOpen }: { c: Data; days: number; setDays: (d: number) => void; onOpen: (id: number) => void }) {
  const max = Math.max(1, ...BUCKETS.flatMap(([k]) => [c.distribution.now[k], c.distribution.then[k] ?? 0]));
  const list = (title: string, rows: Data[]) => (
    <div className="seo-movers">
      <strong>{title}</strong>
      {rows.length ? (
        <table>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} onClick={() => onOpen(r.id)}>
                <td>{r.keyword}</td>
                <td className="muted">{r.then ?? "–"} → {r.now ?? "–"}</td>
                <td>{r.change != null ? <Change v={r.change} /> : r.now != null ? <span className="seo-up">New</span> : <span className="seo-down">Lost</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">None.</p>
      )}
    </div>
  );
  const gainers = [...c.up, ...c.gained.filter((g: Data) => !c.up.some((u: Data) => u.id === g.id)).map((g: Data) => ({ ...g, then: null, change: null }))].slice(0, 10);
  const losers = [...c.down, ...c.lost.filter((g: Data) => !c.down.some((u: Data) => u.id === g.id)).map((g: Data) => ({ ...g, now: null, change: null }))].slice(0, 10);
  return (
    <Section
      title="What changed"
      action={
        <div className="segmented" role="radiogroup" aria-label="Compare with">
          {[[1, "1 day"], [7, "7 days"], [30, "30 days"], [90, "90 days"]].map(([d, l]) => (
            <button type="button" role="radio" aria-checked={days === d} className={days === d ? "active" : ""} key={d} onClick={() => setDays(Number(d))}>{l}</button>
          ))}
        </div>
      }
    >
      <div className="seo-bar">
        <span><span className="seo-up">{c.improved} up</span> · <span className="seo-down">{c.declined} down</span> · <span className="muted">{c.compared - c.improved - c.declined} unchanged, of {c.compared} compared with {days === 1 ? "yesterday" : `${days} days ago`}</span></span>
      </div>
      <div className="seo-three">
        {list("Biggest gains", gainers)}
        {list("Biggest drops", losers)}
        <div className="seo-movers">
          <strong>Positions, then and now</strong>
          <div className="seo-dist" role="img" aria-label="Keywords by position, then and now">
            {BUCKETS.map(([k, l]) => (
              <div key={k} title={`${l}: ${c.distribution.then[k] ?? 0} then, ${c.distribution.now[k]} now`}>
                <small>{l}</small>
                <span><i className="then" style={{ width: `${((c.distribution.then[k] ?? 0) / max) * 100}%` }} /></span>
                <span><i style={{ width: `${(c.distribution.now[k] / max) * 100}%` }} /></span>
                <small>{c.distribution.now[k]}</small>
              </div>
            ))}
          </div>
          <small className="muted"><span className="seo-key ranked" /> Then <span className="seo-key top10" /> Now</small>
        </div>
      </div>
    </Section>
  );
}

function HistoryModal({ k, p, act, onClose }: { k: Data; p: Data; act: Ctx["act"]; onClose: () => void }) {
  const [h, setH] = useState<Data | null>(null);
  useEffect(() => {
    act("rank_history", { project: p.id, keyword_id: k.id, days: 180 }).then(setH, () => setH({ points: [] }));
  }, [k.id]);
  const pts = (h?.points ?? []).filter((x: Data) => x.position != null && (p.rank_device !== "both" || x.device !== "mobile"));
  return (
    <Modal title={k.keyword} subtitle={`Position on Google over the last 6 months. Best: ${k.best ?? "–"}.`} onClose={onClose}>
      <div className="form-body">
        {!h ? <Loading /> : pts.length > 1 ? (
          <div className="seo-history">
            <Spark values={pts.map((x: Data) => x.position)} invert />
            <span className="muted">{pts[0].position} → {pts.at(-1).position}</span>
          </div>
        ) : null}
        {h && (
          <div className="table-scroll">
            <table>
              <thead><tr><th>Checked</th><th>Device</th><th>Position</th><th>Page</th></tr></thead>
              <tbody>
                {[...h.points].reverse().slice(0, 50).map((x: Data, i: number) => (
                  <tr key={i}><td>{when(x.checked_at)}</td><td>{x.device === "mobile" ? "Mobile" : "Desktop"}</td><td>{x.position ?? "–"}</td><td>{x.url ? <Ext href={x.url}>{pathOf(x.url)}</Ext> : "–"}</td></tr>
                ))}
              </tbody>
            </table>
            {!h.points.length && <p className="muted">No checks yet.</p>}
          </div>
        )}
      </div>
    </Modal>
  );
}

// ── Competitors ──────────────────────────────────────────────────────────────
function CompetitorsView({ p, base, act, refresh, notify, setError }: Ctx & { p: Data }) {
  const [domain, setDomain] = useState(p.domain);
  const [d, setD] = useState<Data | null>(null);
  const [busy, setBusy] = useState("");
  const [rival, setRival] = useState(p.competitors[0] ?? "");
  const [gap, setGap] = useState<Data | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const go = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy("");
  };
  const analyze = (target: string) =>
    go("domain", async () => {
      setDomain(target);
      setD(await act("domain_overview", { project: p.id, domain: target, limit: 100 }));
    });
  const addCompetitor = (c: string) =>
    go("add", async () => {
      await act("update_project", { project: p.id, competitors: [...p.competitors, c] });
      notify(`${c} added as a competitor`);
      refresh();
    });
  const save = (rows: Data[]) =>
    go("save", async () => {
      const r = await act("save_keywords", { project: p.id, rows: rows.filter((x) => picked.has(x.keyword)) });
      notify(`${r.added} saved to Keywords`);
      setPicked(new Set());
      refresh();
    });
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Competitors</h1>
          <p>Any domain's search traffic, the keywords it ranks for and who it competes with, and the keywords your rivals win that you don't.</p>
        </div>
      </div>
      <Section title="Domain overview" action={d && <small className="muted">{costNote(d)}</small>}>
        <form className="outreach-inline-form" onSubmit={(e) => { e.preventDefault(); void analyze(domain); }}>
          <input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="example.com" aria-label="Domain" />
          <button className="primary" disabled={!domain.trim() || !!busy || !base.dataforseo.ready}>{busy === "domain" ? <LoaderCircle className="spin" size={16} /> : <Search size={16} />} Analyze</button>
        </form>
        {(p.competitors.length > 0 || domain !== p.domain) && (
          <div className="seo-chips">
            {[p.domain, ...p.competitors].map((c: string) => <button key={c} className={`tag${c === domain ? " tag-strong" : ""}`} onClick={() => void analyze(c)}>{c}</button>)}
          </div>
        )}
        {!d && <p className="outreach-pad muted">Paid per lookup; the answer is kept for 7 days, so looking again is free.</p>}
      </Section>
      {d && (
        <>
          <Stats
            items={[
              ["Organic keywords", n(d.metrics.keywords), d.metrics.newKeywords != null ? `+${d.metrics.newKeywords} new, −${d.metrics.lostKeywords} lost` : undefined],
              ["Traffic a month", n(d.metrics.traffic), "estimated"],
              ["Traffic value", money(d.metrics.trafficValue), "a month, as ads"],
              ["Top 3", n(d.metrics.top3)],
              ["Top 10", n(d.metrics.top10)],
            ]}
          />
          <RankedKeywords key={d.domain} d={d} p={p} act={act} base={base} busy={!!busy} picked={picked} setPicked={setPicked} onSave={save} setError={setError} />
          <div className="seo-two">
            <Section title="Competing domains">
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Domain</th><th>Shared keywords</th><th>Traffic</th><th /></tr></thead>
                  <tbody>
                    {d.competitors.map((c: Data) => (
                      <tr key={c.domain}>
                        <td><button className="text-button seo-kw" onClick={() => void analyze(c.domain)}>{c.domain}</button><small>avg. position {c.avgPosition ?? "–"}</small></td>
                        <td>{n(c.common)}</td>
                        <td>{n(c.traffic)}</td>
                        <td className="row-actions">{base.canEdit && !p.competitors.includes(c.domain) && c.domain !== p.domain && <button className="secondary compact" disabled={!!busy} onClick={() => void addCompetitor(c.domain)}>Add</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!d.competitors.length && <p className="outreach-pad muted">No competitors found.</p>}
              </div>
            </Section>
            <Section title="Top pages">
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Page</th><th>Keywords</th><th>Traffic</th></tr></thead>
                  <tbody>
                    {d.pages.map((x: Data) => <tr key={x.url}><td><Ext href={x.url}>{pathOf(x.url)}</Ext></td><td>{n(x.keywords)}</td><td>{n(x.traffic)}</td></tr>)}
                  </tbody>
                </table>
                {!d.pages.length && <p className="outreach-pad muted">No pages found.</p>}
              </div>
            </Section>
          </div>
        </>
      )}
      <Section title="Keyword gap" action={gap && <small className="muted">{costNote(gap)}</small>}>
        <form className="outreach-inline-form" onSubmit={(e) => { e.preventDefault(); void go("gap", async () => { setGap(await act("keyword_gap", { project: p.id, competitor: rival, limit: 100 })); setPicked(new Set()); }); }}>
          <input list="seo-rivals" value={rival} onChange={(e) => setRival(e.target.value)} placeholder="A competitor's domain" aria-label="Competitor" />
          <datalist id="seo-rivals">{p.competitors.map((c: string) => <option key={c} value={c} />)}</datalist>
          <button className="primary" disabled={!rival.trim() || !!busy || !base.dataforseo.ready}>{busy === "gap" ? <LoaderCircle className="spin" size={16} /> : <Search size={16} />} Find the gap</button>
        </form>
        {gap &&
          (gap.rows.length ? (
            <>
              <div className="seo-bar">
                <span className="muted">Keywords {gap.competitor} ranks for and {gap.domain} doesn't</span>
                {base.canEdit && <button className="secondary compact" disabled={!picked.size || !!busy} onClick={() => void save(gap.rows)}>Save {picked.size || ""} to Keywords</button>}
              </div>
              <KeywordTable rows={gap.rows} selected={base.canEdit ? picked : undefined} setSelected={setPicked} extra={[["Their position", (r) => r.theirPosition ?? "–"], ["Their page", (r) => (r.theirUrl ? <Ext href={r.theirUrl}>{pathOf(r.theirUrl)}</Ext> : "–")]]} />
            </>
          ) : (
            <p className="outreach-pad muted">No gap found: {gap.domain} ranks for everything {gap.competitor} does, or neither has data in this market.</p>
          ))}
      </Section>
    </>
  );
}

// Every keyword a domain ranks for: filtered and sorted by DataForSEO, a page at a time.
function RankedKeywords({ d, p, act, base, busy, picked, setPicked, onSave, setError }: { d: Data; p: Data; act: Ctx["act"]; base: Data; busy: boolean; picked: Set<string>; setPicked: (s: Set<string>) => void; onSave: (rows: Data[]) => void; setError: (m: string) => void }) {
  const [rows, setRows] = useState<Data[]>(d.keywords);
  const [total, setTotal] = useState<number | null>(d.totalKeywords);
  const [f, setF] = useState({ include: "", exclude: "", min_volume: "", max_kd: "", max_position: "", sort: "traffic" });
  const [loading, setLoading] = useState(false);
  const [cost, setCost] = useState(0);
  const load = async (offset: number) => {
    setLoading(true);
    try {
      const r = await act("ranked_keywords", { project: p.id, domain: d.domain, offset, limit: 100, ...f });
      setRows(offset ? [...rows, ...r.rows] : r.rows);
      setTotal(r.total);
      setCost((c) => c + r.cost);
      if (!offset) setPicked(new Set());
    } catch (e) {
      setError((e as Error).message);
    }
    setLoading(false);
  };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Section
      title={<>Keywords it ranks for <span className="count">{n(total)}</span></>}
      action={
        <div className="seo-actions">
          {cost > 0 && <small className="muted">{usd(cost)} so far</small>}
          <button className="secondary compact" title="Download as a spreadsheet" onClick={() => downloadCsv(`${d.domain}-ranked-keywords.csv`, ["keyword", "position", "volume", "kd", "cpc", "traffic", "url"], rows.map((r) => [r.keyword, r.position, r.volume, r.kd, r.cpc, r.traffic, r.url]))}><Download size={14} /> CSV</button>
          {base.canEdit && picked.size > 0 && <button className="secondary compact" disabled={busy} onClick={() => onSave(rows)}>Save {picked.size} to Keywords</button>}
        </div>
      }
    >
      <form className="seo-filters" onSubmit={(e) => { e.preventDefault(); void load(0); }}>
        <input value={f.include} onChange={set("include")} placeholder="Include word" aria-label="Include word" />
        <input value={f.exclude} onChange={set("exclude")} placeholder="Exclude word" aria-label="Exclude word" />
        <input value={f.min_volume} onChange={set("min_volume")} inputMode="numeric" placeholder="Min volume" aria-label="Minimum volume" />
        <input value={f.max_kd} onChange={set("max_kd")} inputMode="numeric" placeholder="Max KD" aria-label="Maximum difficulty" />
        <input value={f.max_position} onChange={set("max_position")} inputMode="numeric" placeholder="Best position" aria-label="Positions up to" />
        <select value={f.sort} onChange={set("sort")} aria-label="Order"><option value="traffic">Most traffic</option><option value="volume">Most searched</option><option value="position">Best position</option></select>
        <button className="secondary compact" disabled={loading || !base.dataforseo.ready}>{loading ? <LoaderCircle className="spin" size={14} /> : <Filter size={14} />} Apply</button>
      </form>
      <KeywordTable
        rows={rows}
        selected={base.canEdit ? picked : undefined}
        setSelected={setPicked}
        extra={[
          ["Position", (r) => r.position ?? "–", (r) => r.position],
          ["Traffic", (r) => n(r.traffic), (r) => r.traffic],
          ["Page", (r) => (r.url ? <Ext href={r.url}>{pathOf(r.url)}</Ext> : "–")],
        ]}
      />
      {!rows.length && <p className="outreach-pad muted">No keywords match.</p>}
      {total != null && rows.length < total && (
        <div className="seo-more"><button className="secondary compact" disabled={loading} onClick={() => void load(rows.length)}>{loading ? <LoaderCircle className="spin" size={14} /> : null} Load 100 more ({n(total - rows.length)} left, paid)</button></div>
      )}
    </Section>
  );
}

// ── Backlinks ────────────────────────────────────────────────────────────────
function BacklinksView({ p, base, act, setError }: Ctx & { p: Data }) {
  const [target, setTarget] = useState(p.domain);
  const [b, setB] = useState<Data | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (t: string) => {
    setBusy(true);
    setTarget(t);
    try {
      setB(await act("backlinks", { project: p.id, target: t }));
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Backlinks</h1>
          <p>Who links to a site: its authority, referring domains and strongest links.</p>
        </div>
      </div>
      <Section title="Look up a domain" action={b && <small className="muted">{costNote(b)}</small>}>
        <form className="outreach-inline-form" onSubmit={(e) => { e.preventDefault(); void run(target); }}>
          <input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="example.com" aria-label="Domain" />
          <button className="primary" disabled={!target.trim() || busy || !base.dataforseo.ready}>{busy ? <LoaderCircle className="spin" size={16} /> : <Search size={16} />} Analyze</button>
        </form>
        {p.competitors.length > 0 && (
          <div className="seo-chips">{[p.domain, ...p.competitors].map((c: string) => <button key={c} className={`tag${c === target ? " tag-strong" : ""}`} onClick={() => void run(c)}>{c}</button>)}</div>
        )}
        {!b && <p className="outreach-pad muted">Paid per lookup; kept for 7 days.</p>}
      </Section>
      {b && (
        <>
          <Stats
            items={[
              ["Domain rank", b.summary.rank ?? "–", "out of 100"],
              ["Backlinks", n(b.summary.backlinks), b.summary.nofollow != null ? `${n(b.summary.nofollow)} nofollow` : undefined],
              ["Referring domains", n(b.summary.referringDomains)],
              ["Broken backlinks", n(b.summary.brokenBacklinks), "worth reclaiming"],
              ["Spam score", b.summary.spamScore ?? "–", "lower is better"],
            ]}
          />
          {b.history.length > 1 && <LinkHistory history={b.history} />}
          <BacklinkLists key={b.target} b={b} p={p} act={act} base={base} setError={setError} />
        </>
      )}
    </>
  );
}

// A year of links: referring domains each month, and the links gained and lost.
function LinkHistory({ history }: { history: Data[] }) {
  const max = Math.max(1, ...history.map((h) => h.referringDomains ?? 0));
  const flow = Math.max(1, ...history.flatMap((h) => [h.newDomains ?? 0, h.lostDomains ?? 0]));
  const month = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", year: "2-digit", timeZone: "UTC" });
  const first = history[0],
    last = history.at(-1)!;
  const delta = (last.referringDomains ?? 0) - (first.referringDomains ?? 0);
  return (
    <Section
      title="Over the last year"
      action={<small className="muted">{delta >= 0 ? "+" : "−"}{n(Math.abs(delta))} referring domains since {month(first.date)} <span className="seo-key top10" /> Referring domains <span className="seo-key gained" /> Gained <span className="seo-key lost" /> Lost</small>}
    >
      <div className="seo-bars seo-link-bars" role="img" aria-label="Referring domains by month">
        {history.map((h) => (
          <div key={h.date} title={`${month(h.date)}: ${n(h.referringDomains)} referring domains, ${n(h.backlinks)} links; +${n(h.newDomains)} / −${n(h.lostDomains)} domains`}>
            <span className="top10" style={{ height: `${((h.referringDomains ?? 0) / max) * 70}%` }} />
            <em className="gained" style={{ height: `${((h.newDomains ?? 0) / flow) * 14}%` }} />
            <em className="lost" style={{ height: `${((h.lostDomains ?? 0) / flow) * 14}%` }} />
            <small>{month(h.date)}</small>
          </div>
        ))}
      </div>
    </Section>
  );
}

const LINK_TABS = [["domains", "Referring domains"], ["backlinks", "Backlinks"], ["new", "New"], ["lost", "Lost"], ["pages", "Top pages"]] as const;
function BacklinkLists({ b, p, act, base, setError }: { b: Data; p: Data; act: Ctx["act"]; base: Data; setError: (m: string) => void }) {
  const [tab, setTab] = useState<string>("domains");
  const first: Record<string, Data> = {
    domains: { rows: b.domains, total: b.domainsTotal },
    backlinks: { rows: b.links, total: b.linksTotal },
    new: { rows: b.newLinks, total: null },
    pages: { rows: b.pages, total: null },
  };
  const [lists, setLists] = useState<Record<string, Data>>(first);
  const [dofollow, setDofollow] = useState(false);
  const [maxSpam, setMaxSpam] = useState("");
  const [loading, setLoading] = useState(false);
  const filtered = dofollow || maxSpam !== "";
  const load = async (which: string, offset: number, filters = { dofollow, max_spam: maxSpam === "" ? undefined : Number(maxSpam) }) => {
    setLoading(true);
    try {
      const r = await act("backlinks_list", { project: p.id, target: b.target, list: which, offset, limit: 50, ...filters });
      setLists((l) => ({ ...l, [which]: { rows: offset ? [...(l[which]?.rows ?? []), ...r.rows] : r.rows, total: r.total } }));
    } catch (e) {
      setError((e as Error).message);
    }
    setLoading(false);
  };
  const open = (t: string) => {
    setTab(t);
    if (!lists[t]) void load(t, 0);
  };
  const cur = lists[tab];
  const links = tab === "backlinks" || tab === "new" || tab === "lost";
  return (
    <section className="panel">
      <div className="section-heading">
        <div className="segmented" role="tablist" aria-label="Lists">
          {LINK_TABS.map(([t, l]) => <button type="button" role="tab" aria-selected={tab === t} className={tab === t ? "active" : ""} key={t} onClick={() => open(t)}>{l}</button>)}
        </div>
        {tab !== "pages" && (
          <form className="seo-actions" onSubmit={(e) => { e.preventDefault(); setLists({}); void load(tab, 0); }}>
            {links && <label className="check"><input type="checkbox" checked={dofollow} onChange={(e) => setDofollow(e.target.checked)} /> Dofollow only</label>}
            <input className="seo-narrow" value={maxSpam} onChange={(e) => setMaxSpam(e.target.value.replace(/\D/g, ""))} inputMode="numeric" placeholder="Max spam" aria-label="Highest spam score" />
            <button className="secondary compact" disabled={loading || !base.dataforseo.ready}><Filter size={14} /> Apply</button>
            {filtered && <button type="button" className="text-button" onClick={() => { setDofollow(false); setMaxSpam(""); setLists(first); }}>Clear</button>}
          </form>
        )}
      </div>
      {!cur ? (
        <Loading />
      ) : (
        <div className="table-scroll">
          {tab === "domains" ? (
            <table>
              <thead><tr><th>Domain</th><th>Rank</th><th>Links</th><th>Spam</th><th>First seen</th></tr></thead>
              <tbody>{cur.rows.map((x: Data) => <tr key={x.domain}><td><Ext href={`https://${x.domain}`}>{x.domain}</Ext></td><td>{x.rank ?? "–"}</td><td>{n(x.backlinks)}</td><td>{x.spamScore ?? "–"}</td><td>{x.firstSeen ? String(x.firstSeen).slice(0, 10) : "–"}</td></tr>)}</tbody>
            </table>
          ) : tab === "pages" ? (
            <table>
              <thead><tr><th>Page</th><th>Referring domains</th><th>Links</th><th>Rank</th></tr></thead>
              <tbody>{cur.rows.map((x: Data) => <tr key={x.url}><td><Ext href={x.url}>{pathOf(x.url)}</Ext></td><td>{n(x.referringDomains)}</td><td>{n(x.backlinks)}</td><td>{x.rank ?? "–"}</td></tr>)}</tbody>
            </table>
          ) : (
            <table>
              <thead><tr><th>From</th><th>Anchor</th><th>Rank</th><th>Spam</th><th>{tab === "lost" ? "Lost" : "First seen"}</th></tr></thead>
              <tbody>
                {cur.rows.map((x: Data, i: number) => (
                  <tr key={i}>
                    <td><Ext href={x.from}>{x.domain}</Ext><small>{x.dofollow ? "dofollow" : "nofollow"} → {pathOf(x.to)}</small></td>
                    <td className="seo-anchor">{x.anchor || <span className="muted">(none)</span>}</td>
                    <td>{x.rank ?? "–"}</td>
                    <td>{x.spamScore ?? "–"}</td>
                    <td>{String((tab === "lost" ? x.lastSeen : x.firstSeen) ?? "–").slice(0, 10)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!cur.rows.length && <p className="outreach-pad muted">{tab === "new" ? "No new links lately." : tab === "lost" ? "No lost links found." : "Nothing found."}</p>}
          {/* The first view's short lists (newest links, top pages) don't say how many there are. */}
          {(cur.total != null ? cur.rows.length < cur.total : cur.rows.length >= 20) && (
            <div className="seo-more"><button className="secondary compact" disabled={loading} onClick={() => void load(tab, cur.rows.length)}>{loading ? <LoaderCircle className="spin" size={14} /> : null} Load more{cur.total != null ? ` (${n(cur.total - cur.rows.length)} left)` : ""}</button></div>
          )}
        </div>
      )}
    </section>
  );
}

// ── Site audit ───────────────────────────────────────────────────────────────
function AuditView({ p, base, act, refresh, notify, setError }: Ctx & { p: Data }) {
  const [a, setA] = useState<Data | null>(null);
  const [issue, setIssue] = useState("");
  const [speed, setSpeed] = useState<Data | null>(null);
  const [options, setOptions] = useState(false);
  const [lhEach, setLhEach] = useState<number | null>(null);
  useEffect(() => {
    act("get_project", { project: p.id }).then((x) => setLhEach(x.lighthouseEach), () => undefined);
  }, [p.id]);
  const [busy, setBusy] = useState("");
  const [n2, setN2] = useState(0);
  useEffect(() => {
    act("audit", { project: p.id }).then(setA, (e) => setError(e.message));
  }, [p.id, n2]);
  const running = a?.audit?.status === "running";
  useEffect(() => {
    if (!running) return;
    const t = setTimeout(() => setN2((x) => x + 1), 3000);
    return () => clearTimeout(t);
  }, [a]);
  useEffect(() => {
    if (a?.audit && !running) refresh();
  }, [a?.audit?.status]);
  const s = a?.audit?.summary ?? {};
  const groups = useMemo(() => {
    const out: { code: string; severity: string; title: string; fix: string; count: number; site?: boolean }[] = [];
    for (const code of s.site ?? []) out.push({ code, ...base.siteIssues[code], count: 1, site: true });
    for (const [code, count] of Object.entries(s.issues ?? {})) if (base.issues[code]) out.push({ code, ...base.issues[code], count: count as number });
    const rank: Record<string, number> = { error: 0, warning: 1, notice: 2 };
    return out.sort((x, y) => rank[x.severity] - rank[y.severity] || y.count - x.count);
  }, [a]);
  const pages = (a?.pages ?? []).filter((x: Data) => !issue || x.issues.includes(issue));
  const sev = (k: string) => (k === "error" ? "bad" : k === "warning" ? "pending" : "");
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Audit</h1>
          <p>OrbytLink reads {p.domain} the way search engines do and lists what to fix. Free.</p>
        </div>
        {base.canEdit && (
          <div className="seo-actions">
            <button className="primary" disabled={running || !!busy} onClick={() => setOptions(true)}>
              {running ? <LoaderCircle className="spin" size={16} /> : <ShieldCheck size={16} />} {running ? "Auditing…" : "Run audit"}
            </button>
          </div>
        )}
      </div>
      {!a ? (
        <Loading />
      ) : !a.audit ? (
        <section className="panel"><Empty icon={ShieldCheck} title="No audit yet">Run one to check titles, descriptions, headings, broken links, speed, robots.txt, the sitemap and AI crawler access.</Empty></section>
      ) : running ? (
        <section className="panel"><div className="seo-loading"><LoaderCircle className="spin" size={18} /> {a.audit.summary?.phase === "lighthouse" ? `Running Lighthouse on the top ${a.audit.lighthouse} pages…` : `Reading pages… ${a.audit.pages} of up to ${a.audit.max_pages}`}</div></section>
      ) : a.audit.status === "failed" ? (
        <div className="error" role="alert">{a.audit.error}</div>
      ) : (
        <>
          <Stats
            items={[
              ["Health score", `${a.audit.score} / 100`, `on ${when(a.audit.finished_at)}`],
              ["Pages read", a.audit.pages, s.scope ? `under ${s.scope}` : s.unreached ? `${s.unreached} more found` : undefined],
              ["Errors", s.bySeverity?.error ?? 0],
              ["Warnings", s.bySeverity?.warning ?? 0],
              ["Average response", `${s.avgMs ?? "–"} ms`],
            ]}
          />
          <div className="seo-two">
            <Section title="Issues">
              {groups.length ? (
                <div className="seo-issues">
                  {groups.map((g) => (
                    <button key={g.code} className={issue === g.code ? "active" : ""} disabled={g.site} onClick={() => setIssue(issue === g.code ? "" : g.code)} title={g.fix}>
                      <span className={`status ${sev(g.severity)}`}><i /></span>
                      <span><strong>{g.title}</strong><small>{g.fix}</small></span>
                      <span className="count">{g.site ? "Site" : g.count}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="outreach-pad muted">Nothing to fix on the pages read.</p>
              )}
            </Section>
            <Section title="Crawlers and speed">
              <div className="outreach-settings">
                <div className="outreach-setting"><div><span>HTTPS</span></div><span className={`status ${s.https ? "good" : "bad"}`}><i />{s.https ? "Yes" : "No"}</span></div>
                <div className="outreach-setting"><div><span>robots.txt</span></div><span className={`status ${s.robots ? "good" : ""}`}><i />{s.robots ? "Found" : "Missing"}</span></div>
                <div className="outreach-setting"><div><span>Sitemap</span><small>{s.sitemapUrls ? `${s.sitemapUrls} pages listed` : "None found"}</small></div><span className={`status ${s.sitemapUrls ? "good" : "pending"}`}><i />{s.sitemapUrls ? "Found" : "Missing"}</span></div>
                <div className="outreach-setting wide">
                  <div><span>AI crawlers</span><small>Blocked crawlers can't read the site for AI answers.</small></div>
                  <div className="seo-chips flush">{Object.entries(s.aiBots ?? {}).map(([bot, ok]) => <span key={bot} className={`status ${ok ? "good" : "bad"}`}><i />{bot}</span>)}</div>
                </div>
                {s.lighthouse && (
                  <div className="outreach-setting">
                    <div><span>Lighthouse, top {s.lighthouse.tested} pages (mobile)</span><small>{s.lighthouse.stopped ? s.lighthouse.stopped : `Averages. LCP ${s.lighthouse.lcpMs ? `${(s.lighthouse.lcpMs / 1000).toFixed(1)} s` : "–"}. Cost ${usd(s.lighthouse.cost)}.`}</small></div>
                    <div className="seo-chips flush">{[["Performance", s.lighthouse.performance], ["SEO", s.lighthouse.seo], ["Accessibility", s.lighthouse.accessibility]].map(([l, v]) => <span key={l as string} className={`status ${v == null ? "" : (v as number) >= 90 ? "good" : (v as number) >= 50 ? "pending" : "bad"}`}><i />{l} {v ?? "–"}</span>)}</div>
                  </div>
                )}
                {!s.lighthouse?.tested && <div className="outreach-setting">
                  <div><span>Page speed (home page, mobile)</span><small>{speed ? `${costNote(speed)}. LCP ${speed.metrics.lcpMs ? `${(speed.metrics.lcpMs / 1000).toFixed(1)} s` : "–"}` : "Google Lighthouse, paid per test."}</small></div>
                  {speed ? (
                    <div className="seo-chips flush">{[["Performance", speed.scores.performance], ["SEO", speed.scores.seo], ["Accessibility", speed.scores.accessibility]].map(([l, v]) => <span key={l as string} className={`status ${(v as number) >= 90 ? "good" : (v as number) >= 50 ? "pending" : "bad"}`}><i />{l} {v ?? "–"}</span>)}</div>
                  ) : (
                    base.canEdit && <button className="secondary compact" disabled={!!busy || !base.dataforseo.ready} onClick={async () => { setBusy("speed"); try { setSpeed(await act("page_speed", { project: p.id })); } catch (e) { setError((e as Error).message); } setBusy(""); }}>{busy === "speed" ? <LoaderCircle className="spin" size={14} /> : null} Test</button>
                  )}
                </div>}
              </div>
            </Section>
          </div>
          <Section title={<>Pages <span className="count">{pages.length}</span></>} action={issue && <button className="text-button" onClick={() => setIssue("")}>Show all pages</button>}>
            <div className="table-scroll">
              <table>
                <thead><tr><th>Page</th><th>Status</th><th>Words</th><th>Response</th>{s.lighthouse?.tested ? <th>Performance</th> : null}<th>Issues</th></tr></thead>
                <tbody>
                  {pages.slice(0, 300).map((x: Data) => (
                    <tr key={x.url}>
                      <td><Ext href={x.url}>{pathOf(x.url)}</Ext><small className="seo-ellipsis">{x.title || "(no title)"}</small></td>
                      <td><span className={`status ${x.status >= 400 || !x.status ? "bad" : x.status >= 300 ? "pending" : "good"}`}><i />{x.status || "Failed"}</span></td>
                      <td>{x.words ?? "–"}</td>
                      <td>{x.ms ? `${x.ms} ms` : "–"}</td>
                      {s.lighthouse?.tested ? <td>{x.lh ? <span className={`status ${x.lh.scores.performance >= 90 ? "good" : x.lh.scores.performance >= 50 ? "pending" : "bad"}`} title={x.lh.metrics.lcpMs ? `LCP ${(x.lh.metrics.lcpMs / 1000).toFixed(1)} s` : undefined}><i />{x.lh.scores.performance ?? "–"}</span> : <span className="muted">–</span>}</td> : null}
                      <td className="seo-issue-tags">{x.issues.length ? x.issues.map((k: string) => <span key={k} className="tag" title={base.issues[k]?.fix}>{base.issues[k]?.title ?? k}</span>) : <span className="muted">None</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
          {a.history?.length > 1 && (
            <Section title="Past audits">
              <div className="table-scroll">
                <table><thead><tr><th>Run</th><th>Score</th><th>Pages</th></tr></thead>
                  <tbody>{a.history.map((h: Data) => <tr key={h.id}><td>{when(h.started_at)}</td><td>{h.score ?? (h.status === "failed" ? "Failed" : "–")}</td><td>{h.pages}</td></tr>)}</tbody>
                </table>
              </div>
            </Section>
          )}
        </>
      )}
      {a && base.canEdit && <AuditSchedule p={p} lhEach={lhEach} act={act} refresh={refresh} setError={setError} />}
      {options && (
        <AuditModal
          lhEach={lhEach}
          onClose={() => setOptions(false)}
          onRun={async (v) => {
            setA(await act("start_audit", { project: p.id, ...v }));
            notify("Audit started");
            setOptions(false);
          }}
        />
      )}
    </>
  );
}
const LH_CHOICES = [0, 5, 10, 20];
function AuditSchedule({ p, lhEach, act, refresh, setError }: { p: Data; lhEach: number | null; act: Ctx["act"]; refresh: () => void; setError: (m: string) => void }) {
  const save = async (v: Data) => {
    try {
      await act("update_project", { project: p.id, ...v });
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Section title="Scheduled audits">
      <div className="outreach-settings">
        <div className="outreach-setting">
          <div><span>Schedule</span><small>{p.audit_schedule === "off" ? "Run by hand." : `Runs ${p.audit_schedule === "weekly" ? "every week" : "every month"} as you.${p.audit_lighthouse && lhEach ? ` Lighthouse costs about ${usd(p.audit_lighthouse * lhEach)} a run.` : " Free without Lighthouse."}`}</small></div>
          <div className="seo-actions">
            <select value={p.audit_pages} onChange={(e) => void save({ audit_pages: Number(e.target.value) })} aria-label="Pages to read">{[50, 100, 250, 500].map((m) => <option key={m} value={m}>Up to {m} pages</option>)}</select>
            <select value={p.audit_lighthouse} onChange={(e) => void save({ audit_lighthouse: Number(e.target.value) })} aria-label="Lighthouse">{LH_CHOICES.map((m) => <option key={m} value={m}>{m ? `Lighthouse on ${m}` : "No Lighthouse"}</option>)}</select>
            <select value={p.audit_schedule} onChange={(e) => void save({ audit_schedule: e.target.value })} aria-label="Schedule"><option value="off">Off</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select>
          </div>
        </div>
      </div>
    </Section>
  );
}
function AuditModal({ lhEach, onClose, onRun }: { lhEach: number | null; onClose: () => void; onRun: (v: Data) => Promise<void> }) {
  const [max, setMax] = useState(100);
  const [lh, setLh] = useState(0);
  const [scope, setScope] = useState("");
  const [exclude, setExclude] = useState("");
  const { busy, err, submit } = useSubmit();
  return (
    <Modal title="Run an audit" subtitle="OrbytLink reads the site itself, free. Lighthouse tests are paid per page." onClose={onClose}>
      <form className="form-body" onSubmit={(e) => { e.preventDefault(); void submit(() => onRun({ max_pages: max, lighthouse: lh, scope: scope || undefined, exclude: exclude || undefined })); }}>
        {err && <div className="error">{err}</div>}
        <div className="seo-row">
          <label className="field"><span>Pages to read</span><select value={max} onChange={(e) => setMax(Number(e.target.value))}>{[50, 100, 250, 500].map((m) => <option key={m} value={m}>Up to {m}</option>)}</select></label>
          <label className="field"><span>Lighthouse</span><select value={lh} onChange={(e) => setLh(Number(e.target.value))}>{LH_CHOICES.map((m) => <option key={m} value={m}>{m ? `Top ${m} pages${lhEach ? `, about ${usd(m * lhEach)}` : ""}` : "Off"}</option>)}</select></label>
        </div>
        <label className="field"><span>Only under</span><input value={scope} onChange={(e) => setScope(e.target.value)} placeholder="Optional, e.g. /blog" /></label>
        <label className="field"><span>Skip</span><input value={exclude} onChange={(e) => setExclude(e.target.value)} placeholder="Optional paths, separated by commas, e.g. /tag, /search" /></label>
        <div className="form-footer">
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy}>{busy ? <LoaderCircle className="spin" size={16} /> : <ShieldCheck size={16} />} Run audit</button>
        </div>
      </form>
    </Modal>
  );
}

// ── AI visibility ────────────────────────────────────────────────────────────
function AiView({ p, base, act, refresh, notify, setError }: Ctx & { p: Data }) {
  const [v, setV] = useState<Data | null>(null);
  const [list, setList] = useState<Data[] | null>(null);
  const [est, setEst] = useState<Data | null>(null);
  const [adding, setAdding] = useState("");
  const [answer, setAnswer] = useState<number | null>(null);
  const [history, setHistory] = useState<Data | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [n2, setN2] = useState(0);
  useEffect(() => {
    Promise.all([act("ai_visibility", { project: p.id }), act("prompts", { project: p.id }), act("get_project", { project: p.id })]).then(
      ([vis, pr, g]) => {
        setV(vis);
        setList(pr.prompts);
        setEst(g.aiRun);
      },
      (e) => setError(e.message),
    );
  }, [p.id, n2, p.updated_at]);
  const running = v?.run?.status === "running";
  useEffect(() => {
    if (!running) return;
    const t = setTimeout(() => setN2((x) => x + 1), 5000);
    return () => clearTimeout(t);
  }, [v]);
  const save = async (patch: Data) => {
    try {
      await act("update_project", { project: p.id, ...patch });
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const engines: Data[] = base.engines;
  const runEngines: string[] = v?.run?.engines ?? p.ai_engines;
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>AI visibility</h1>
          <p>Whether ChatGPT, Gemini, Claude, Perplexity and Google's AI answers mention or cite {p.domain} when people ask about your market.</p>
        </div>
        {base.canEdit && (
          <button
            className="primary"
            disabled={busy || running || !list?.length || !base.dataforseo.ready}
            title={est ? `About ${usd(est.usd)}: ${est.prompts} prompts × ${est.engines} engines` : undefined}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await act("run_ai_visibility", { project: p.id });
                notify(r.note ?? "Run started");
                setN2((x) => x + 1);
              } catch (e) {
                setError((e as Error).message);
              }
              setBusy(false);
            }}
          >
            {running ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />} {running ? `Asking… ${v!.run.total - v!.run.pending} of ${v!.run.total}` : "Run now"}
          </button>
        )}
      </div>
      {!v || !list ? (
        <Loading />
      ) : (
        <>
          {v.run && (
            <Stats
              items={v.engines.map((e: Data) => [e.name, e.answers ? `${Math.round((e.mentioned / e.answers) * 100)}%` : "–", `mentioned in ${e.mentioned} of ${e.answers}, cited in ${e.cited}${e.citedUnknown ? ` (${e.citedUnknown} unclear)` : ""}${e.failed ? `, ${e.failed} failed` : ""}`] as [string, ReactNode, string])}
            />
          )}
          {v.runs.filter((r: Data) => r.status === "done").length > 1 && <AiTrend runs={v.runs} engines={engines} />}
          {v.run && v.prompts.length > 0 && (
            <Section title="Answers" action={<small className="muted">{when(v.run.started_at)} · {usd(v.run.cost)}</small>}>
              <div className="table-scroll">
                <table className="seo-matrix">
                  <thead><tr><th>Prompt</th>{runEngines.map((e) => <th key={e}>{engines.find((x) => x.id === e)?.name ?? e}</th>)}</tr></thead>
                  <tbody>
                    {v.prompts.map((q: Data) => (
                      <tr key={q.id}>
                        <td><button className="text-button seo-kw" title="This prompt over time" onClick={() => setHistory(q)}>{q.prompt}</button></td>
                        {runEngines.map((e) => {
                          const c = q.engines[e];
                          if (!c) return <td key={e}>–</td>;
                          if (c.status === "pending" || c.status === "asking") return <td key={e}><span className="status pending"><i />Asking</span></td>;
                          if (c.status === "failed") return <td key={e}><span className="status bad" title={c.error}><i />Failed</span></td>;
                          return (
                            <td key={e}>
                              <button className="text-button seo-cell" onClick={() => setAnswer(c.id)}>
                                <span className={`status ${c.mentioned ? "good" : ""}`}><i />{c.mentioned ? "Mentioned" : c.status === "empty" ? "No answer" : "Not mentioned"}</span>
                                {c.cited && <small>Cited</small>}
                                {c.others.length > 0 && <small>{c.others.join(", ")}</small>}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>
          )}
          {v.gaps?.length > 0 && (
            <Section title={<>Gaps <span className="count">{v.gaps.length}</span></>} action={<small className="muted">Answers that name a competitor but not you</small>}>
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Prompt</th><th>Where</th><th>Named instead</th></tr></thead>
                  <tbody>
                    {v.gaps.map((g: Data) => (
                      <tr key={g.id}>
                        <td><button className="text-button seo-kw" onClick={() => setHistory(g)}>{g.prompt}</button></td>
                        <td>
                          <div className="seo-chips flush">
                            {g.engines.map((e: Data) => <button key={e.engine} className="tag" title="Read the answer" onClick={() => setAnswer(e.answer)}>{engines.find((x) => x.id === e.engine)?.name ?? e.engine}</button>)}
                          </div>
                        </td>
                        <td>{[...new Set(g.engines.flatMap((e: Data) => e.competitors))].join(", ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>
          )}
          {v.run && (
            <div className="seo-two">
              <Section title="Share of answers">
                <div className="table-scroll">
                  <table>
                    <thead><tr><th>Brand</th><th>Mentioned</th><th>Cited</th></tr></thead>
                    <tbody>{v.competitors.map((c: Data) => <tr key={c.domain}><td>{c.domain}{c.own && <small>You</small>}</td><td>{c.share}%<small>{c.mentioned} answers</small></td><td>{c.cited}</td></tr>)}</tbody>
                  </table>
                </div>
              </Section>
              <Section title="Most cited sources">
                <div className="table-scroll">
                  <table>
                    <thead><tr><th>Domain</th><th>Answers</th></tr></thead>
                    <tbody>{v.topSources.map((s: Data) => <tr key={s.domain}><td>{s.domain}{s.own && <small>You</small>}</td><td>{s.answers}</td></tr>)}</tbody>
                  </table>
                  {!v.topSources.length && <p className="outreach-pad muted">No sources cited yet.</p>}
                </div>
              </Section>
            </div>
          )}
          <Section
            title={<>Prompts <span className="count">{list.length}</span></>}
            action={base.canEdit ? <button className="secondary compact" onClick={() => setSuggesting(true)}><Sparkles size={14} /> Suggest prompts</button> : null}
          >
            {base.canEdit && (
              <form
                className="outreach-inline-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    const r = await act("add_prompts", { project: p.id, prompts: adding.split("\n") });
                    notify(`${r.added} added`);
                    if (r.note) setError(r.note);
                    setAdding("");
                    setN2((x) => x + 1);
                  } catch (err) {
                    setError((err as Error).message);
                  }
                }}
              >
                <textarea rows={2} value={adding} onChange={(e) => setAdding(e.target.value)} placeholder={"Questions your customers ask AI, one per line\nbest project management tool for small teams"} aria-label="New prompts" />
                <button className="secondary" disabled={!adding.trim()}><Plus size={16} /> Add</button>
              </form>
            )}
            {list.length ? (
              <div className="table-scroll">
                <table>
                  <tbody>
                    {list.map((q) => (
                      <tr key={q.id}>
                        <td>{q.prompt}</td>
                        <td className="row-actions">{base.canEdit && <button className="icon-button" aria-label="Remove prompt" title="Remove" onClick={async () => { await act("remove_prompts", { project: p.id, ids: [q.id] }).catch((e) => setError(e.message)); setN2((x) => x + 1); }}><Trash2 size={15} /></button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty icon={Sparkles} title="No prompts yet">Add the questions people ask AI assistants when they're looking for what you sell.</Empty>
            )}
          </Section>
          {base.canEdit && (
            <Section title="Engines and schedule">
              <div className="outreach-settings">
                <div className="outreach-setting">
                  <div><span>Engines</span><small>Each prompt is asked of each engine. Claude costs several times more per answer than the others.</small></div>
                  <div className="outreach-checks">
                    {engines.map((e) => (
                      <label key={e.id} className="check">
                        <input type="checkbox" checked={p.ai_engines.includes(e.id)} onChange={(x) => void save({ ai_engines: x.target.checked ? [...p.ai_engines, e.id] : p.ai_engines.filter((y: string) => y !== e.id) })} />
                        {e.name}
                      </label>
                    ))}
                  </div>
                </div>
                <div className="outreach-setting">
                  <div><span>Schedule</span><small>{est && est.usd > 0 ? `About ${usd(est.usd)} a run. ` : ""}Weekly runs show the trend.</small></div>
                  <select value={p.ai_schedule} onChange={(e) => void save({ ai_schedule: e.target.value })} aria-label="Schedule"><option value="off">Off</option><option value="weekly">Every week</option></select>
                </div>
              </div>
            </Section>
          )}
          {v.runs.length > 1 && (
            <Section title="Past runs">
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Run</th><th>Mentioned</th><th>Cited</th><th>Cost</th></tr></thead>
                  <tbody>{v.runs.map((r: Data) => <tr key={r.id}><td>{when(r.started_at)}<small>{r.status === "running" ? "In progress" : `${r.answers} answers`}</small></td><td>{r.mentionRate ?? "–"}%</td><td>{r.citationRate ?? "–"}%</td><td>{usd(r.cost)}</td></tr>)}</tbody>
                </table>
              </div>
            </Section>
          )}
        </>
      )}
      {answer && <AnswerModal id={answer} act={act} base={base} onClose={() => setAnswer(null)} />}
      {history && <PromptHistoryModal q={history} p={p} act={act} base={base} onOpen={(id) => setAnswer(id)} onClose={() => setHistory(null)} />}
      {suggesting && (
        <SuggestModal
          p={p}
          act={act}
          room={base.limits.prompts - (list?.length ?? 0)}
          onClose={() => setSuggesting(false)}
          onAdd={async (chosen) => {
            const r = await act("add_prompts", { project: p.id, prompts: chosen });
            notify(`${r.added} added`);
            if (r.note) setError(r.note);
            setSuggesting(false);
            setN2((x) => x + 1);
          }}
        />
      )}
    </>
  );
}

// Mention and citation rates run by run, overall and for each engine.
function AiTrend({ runs, engines }: { runs: Data[]; engines: Data[] }) {
  const done = runs.filter((r) => r.status === "done").reverse();
  const [engine, setEngine] = useState("");
  const pick = (r: Data) => (engine ? r.byEngine?.[engine] ?? {} : r);
  const used = engines.filter((e) => done.some((r) => r.byEngine?.[e.id]));
  return (
    <Section
      title="Trend"
      action={
        <div className="seo-actions">
          <small className="muted"><span className="seo-key top10" /> Mentioned <span className="seo-key ranked" /> Cited</small>
          <select value={engine} onChange={(e) => setEngine(e.target.value)} aria-label="Engine"><option value="">All engines</option>{used.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select>
        </div>
      }
    >
      <div className="seo-bars seo-pair-bars" role="img" aria-label="Mention and citation rates by run">
        {done.map((r) => {
          const x = pick(r);
          return (
            <div key={r.id} title={`${when(r.started_at)}: mentioned in ${x.mentionRate ?? "–"}%, cited in ${x.citationRate ?? "–"}%`}>
              <span className="top10" style={{ height: `${x.mentionRate ?? 0}%` }} />
              <span className="ranked" style={{ height: `${x.citationRate ?? 0}%` }} />
              <small>{new Date(r.started_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</small>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function PromptHistoryModal({ q, p, act, base, onOpen, onClose }: { q: Data; p: Data; act: Ctx["act"]; base: Data; onOpen: (id: number) => void; onClose: () => void }) {
  const [h, setH] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    act("prompt_history", { project: p.id, prompt: q.id }).then(setH, (e) => setErr(e.message));
  }, [q.id]);
  const order: string[] = base.engines.map((e: Data) => e.id);
  const engines: string[] = h ? ([...new Set(h.runs.flatMap((r: Data) => Object.keys(r.engines)))] as string[]).sort((a, b) => order.indexOf(a) - order.indexOf(b)) : [];
  const name = (e: string) => base.engines.find((x: Data) => x.id === e)?.name ?? e;
  return (
    <Modal title={q.prompt} subtitle={h ? `Mentioned in ${h.mentionRate ?? "–"}% of answers, cited in ${h.citationRate ?? "–"}%, over the last ${h.runs.length} runs.` : undefined} wide onClose={onClose}>
      <div className="form-body">
        {err ? <div className="error">{err}</div> : !h ? <Loading /> : (
          <div className="table-scroll">
            <table className="seo-matrix">
              <thead><tr><th>Run</th>{engines.map((e) => <th key={e}>{name(e)}</th>)}</tr></thead>
              <tbody>
                {h.runs.map((r: Data) => (
                  <tr key={r.run}>
                    <td>{when(r.started_at)}</td>
                    {engines.map((e) => {
                      const c = r.engines[e];
                      if (!c) return <td key={e}>–</td>;
                      if (c.status !== "done" && c.status !== "empty") return <td key={e}><span className={`status ${c.status === "failed" ? "bad" : "pending"}`} title={c.error ?? undefined}><i />{c.status === "failed" ? "Failed" : "Asking"}</span></td>;
                      return (
                        <td key={e}>
                          <button className="text-button seo-cell" onClick={() => onOpen(c.id)}>
                            <span className={`status ${c.mentioned ? "good" : ""}`}><i />{c.mentioned ? "Mentioned" : "Not mentioned"}</span>
                            {c.cited && <small>Cited</small>}
                            {c.others.length > 0 && <small>{c.others.join(", ")}</small>}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            {!h.runs.length && <p className="muted">Not asked yet: run AI visibility to see answers.</p>}
          </div>
        )}
      </div>
    </Modal>
  );
}

function SuggestModal({ p, act, room, onClose, onAdd }: { p: Data; act: Ctx["act"]; room: number; onClose: () => void; onAdd: (prompts: string[]) => Promise<void> }) {
  const [topics, setTopics] = useState("");
  const [r, setR] = useState<Data | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const { busy, err, submit } = useSubmit();
  const suggest = () =>
    submit(async () => {
      const out = await act("suggest_prompts", { project: p.id, keywords: topics.trim() ? topics : undefined, count: 15 });
      setR(out);
      setChosen(new Set(out.prompts.slice(0, Math.max(0, room))));
    });
  useEffect(() => {
    void suggest();
  }, []);
  return (
    <Modal
      title="Suggest prompts"
      subtitle={r ? (r.via === "ai" ? `Written by an AI model from your keywords (${usd(r.cost)} of credit). Pick the ones to track.` : "Built from your keywords. Pick the ones to track, or edit them after adding.") : "Questions buyers ask AI assistants, from your saved keywords."}
      wide
      onClose={onClose}
    >
      <div className="form-body">
        {err && <div className="error">{err}</div>}
        <form className="outreach-inline-form flush" onSubmit={(e) => { e.preventDefault(); void suggest(); }}>
          <input value={topics} onChange={(e) => setTopics(e.target.value)} placeholder="Topics or keywords (optional; your saved keywords otherwise)" aria-label="Topics" />
          <button className="secondary" disabled={busy}>{busy ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />} Suggest</button>
        </form>
        {busy && !r ? <Loading /> : r && (
          <div className="seo-suggest">
            {r.prompts.map((q: string) => (
              <label key={q} className="check-row">
                <input type="checkbox" checked={chosen.has(q)} onChange={() => { const s = new Set(chosen); if (s.has(q)) s.delete(q); else s.add(q); setChosen(s); }} />
                <span>{q}</span>
              </label>
            ))}
            {!r.prompts.length && <p className="muted">No new suggestions: try other topics.</p>}
          </div>
        )}
        <div className="form-footer">
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!chosen.size || busy || chosen.size > room} title={chosen.size > room ? `Room for ${room} more prompts` : undefined} onClick={() => void submit(() => onAdd([...chosen]))}><Plus size={16} /> Add {chosen.size || ""}</button>
        </div>
      </div>
    </Modal>
  );
}

function AnswerModal({ id, act, base, onClose }: { id: number; act: Ctx["act"]; base: Data; onClose: () => void }) {
  const [a, setA] = useState<Data | null>(null);
  useEffect(() => {
    act("ai_answer", { answer: id }).then(setA, () => setA({ answer: "Couldn't load this answer.", sources: [] }));
  }, [id]);
  const engine = base.engines.find((e: Data) => e.id === a?.engine)?.name ?? "";
  return (
    <Modal title={a?.prompt ?? "Answer"} subtitle={a ? `${engine}: ${a.mentioned ? "mentions you" : "doesn't mention you"}${a.cited ? ", cites your site" : a.cited === null ? ", and some of its sources couldn’t be identified" : ""}.` : undefined} wide onClose={onClose}>
      <div className="form-body">
        {!a ? <Loading /> : (
          <>
            <pre className="seo-answer">{a.answer || "No answer was given for this prompt."}</pre>
            {a.sources?.length > 0 && (
              <div className="seo-sources">
                <strong>Sources</strong>
                <ol>{a.sources.map((s: Data) => <li key={s.url || `${s.domain} ${s.title}`}>{s.url || s.domain ? <Ext href={s.url || `https://${s.domain}/`}>{s.title || s.domain}</Ext> : s.title} <small>{s.domain || "address unknown"}</small></li>)}</ol>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

// ── Project context ──────────────────────────────────────────────────────────
// What the business is and what it's working toward: agents read it before SEO work, and prompt
// suggestions use it. People write it here; agents can write it too (set_context).
function ContextPanel({ p, base, act, notify, setError }: Pick<Ctx, "act" | "base" | "notify" | "setError"> & { p: Data }) {
  const [c, setC] = useState<Data | null>(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    act("project_context", { project: p.id }).then(setC, (e) => setError(e.message));
  }, [p.id]);
  if (!c) return null;
  const written = Object.entries(c.sections as Record<string, string>).filter(([, v]) => v);
  return (
    <Section title="About the business" action={base.canEdit && <button className="secondary compact" onClick={() => setEditing(true)}><SquarePen size={14} /> Edit</button>}>
      {!written.length && !c.key_pages.length ? (
        <p className="outreach-pad muted">Describe the business, who it's for and the current goal. Agents read this before SEO work, and prompt suggestions use it.</p>
      ) : (
        <div className="outreach-settings">
          {written.map(([k, v]) => (
            <div className="outreach-setting seo-context-row" key={k}><div><span>{c.labels[k]}</span><small className="seo-prose">{v}</small></div></div>
          ))}
          {c.key_pages.length > 0 && (
            <div className="outreach-setting seo-context-row">
              <div>
                <span>Key pages</span>
                <div className="seo-key-pages">
                  {c.key_pages.map((k: Data) => <span key={k.url}><span className="tag">{k.role}</span> <Ext href={k.url}>{pathOf(k.url)}</Ext>{k.topic && <small> · {k.topic}</small>}</span>)}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      {c.log.length > 0 && (
        <div className="seo-log">
          <strong>Notes</strong>
          {c.log.slice(0, 5).map((l: Data, i: number) => <div key={i}><small>{when(l.at)} · {l.by}</small><span>{l.text}</span></div>)}
        </div>
      )}
      {editing && (
        <ContextModal
          c={c}
          onClose={() => setEditing(false)}
          onSave={async (v) => {
            setC(await act("set_context", { project: p.id, ...v }));
            notify("Saved");
            setEditing(false);
          }}
        />
      )}
    </Section>
  );
}
const ROLE_OF: Record<string, string> = { money: "money", hub: "hub", spoke: "spoke", other: "other" };
function ContextModal({ c, onClose, onSave }: { c: Data; onClose: () => void; onSave: (v: Data) => Promise<void> }) {
  const [s, setS] = useState<Record<string, string>>({ ...c.sections });
  const [pages, setPages] = useState(c.key_pages.map((k: Data) => [k.url, k.role, k.topic].filter(Boolean).join(" | ")).join("\n"));
  const [note, setNote] = useState("");
  const { busy, err, submit } = useSubmit();
  const HINTS: Record<string, string> = {
    business_overview: "What the business does, where, and since when.",
    audience: "Who buys, and what they need.",
    offerings: "The main products or services, and prices if useful.",
    positioning: "Why people choose it over the alternatives.",
    current_goal: "What SEO should achieve now, e.g. more bookings from local searches.",
    writing_preferences: "Tone, words to use or avoid, reading level.",
  };
  return (
    <Modal title="About the business" subtitle="Agents read this before SEO work on the project. Keep it short and current." onClose={onClose}>
      <form
        className="form-body"
        onSubmit={(e) => {
          e.preventDefault();
          const parsed = pages
            .split("\n")
            .map((l: string) => l.split("|").map((x) => x.trim()))
            .filter(([u]: string[]) => u)
            .map(([url, role, topic]: string[]) => (ROLE_OF[role?.toLowerCase()] ? { url, role: role.toLowerCase(), topic: topic ?? "" } : { url, topic: [role, topic].filter(Boolean).join(" ") }));
          const keep = new Set(parsed.map((x: Data) => x.url));
          void submit(() => onSave({ sections: s, key_pages: parsed, remove_pages: c.key_pages.map((k: Data) => k.url).filter((u: string) => !keep.has(u)), note }));
        }}
      >
        {err && <div className="error">{err}</div>}
        {Object.keys(c.labels).map((k) => (
          <label className="field" key={k}><span>{c.labels[k]}</span><textarea rows={2} value={s[k] ?? ""} onChange={(e) => setS({ ...s, [k]: e.target.value })} placeholder={HINTS[k]} maxLength={4000} /></label>
        ))}
        <label className="field"><span>Key pages</span><textarea rows={3} value={pages} onChange={(e) => setPages(e.target.value)} placeholder={"https://example.com/pricing | money | pricing\nhttps://example.com/guides | hub"} /><small>One per line: address | money, hub, spoke or other | topic.</small></label>
        <label className="field"><span>Add a note</span><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional: a finding or decision to remember" maxLength={1000} /></label>
        <div className="form-footer">
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy}>{busy && <LoaderCircle className="spin" size={16} />} Save</button>
        </div>
      </form>
    </Modal>
  );
}

// ── Search Console ───────────────────────────────────────────────────────────
const pctChange = (now: number, then: number) => (!then ? null : Math.round(((now - then) / then) * 100));
const Delta = ({ now, then, invert = false }: { now: number | null; then: number | null; invert?: boolean }) => {
  if (now == null || then == null) return null;
  const d = pctChange(now, then);
  if (d == null || d === 0) return <>no change</>;
  const good = invert ? d < 0 : d > 0;
  return <span className={good ? "seo-up" : "seo-down"}>{d > 0 ? "+" : ""}{d}% vs before</span>;
};
function SearchView({ p, act, refresh, notify, setError, base }: Ctx & { p: Data }) {
  const [d, setD] = useState<Data | null>(null);
  const [days, setDays] = useState(28);
  const [device, setDevice] = useState("");
  const [tab, setTab] = useState("striking");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState("");
  const load = (fresh = false) => {
    setD(null);
    act("search_console", { project: p.id, days, device: device || undefined, fresh }).then(setD, (e) => setError(e.message));
  };
  useEffect(() => load(), [p.id, days, device, p.gsc_site]);
  const save = async (r: Data) => {
    setBusy(r.query);
    try {
      await act("save_keywords", { project: p.id, keywords: [r.query], track: true, tags: ["search console"] });
      notify(`Tracking “${r.query}”`);
      setD((x) => x && { ...x, [tab]: x[tab].map((y: Data) => (y.query === r.query ? { ...y, saved: true, tracked: true } : y)) });
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy("");
  };
  const pick = async (site: string) => {
    try {
      await act("update_project", { project: p.id, gsc_site: site });
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const t = d?.totals;
  const max = Math.max(1, ...(d?.daily ?? []).map((x: Data) => x.clicks));
  const rows: Data[] = !d?.connected ? [] : tab === "queries" ? d.queries.filter((r: Data) => !q || r.query.includes(q.toLowerCase())) : (d[tab] ?? []);
  const qCols = (
    <tr><th>Query</th><th>Clicks</th><th>Impressions</th><th>CTR</th><th>Position</th>{tab === "gainers" || tab === "losers" ? <th>Change</th> : null}<th></th></tr>
  );
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Search Console</h1>
          <p>The searches that really bring people to {p.domain}, from Google. Free.</p>
        </div>
        {d?.connected && (
          <div className="seo-actions">
            {d.sites.length > 1 && <select value={d.site} onChange={(e) => void pick(e.target.value)} aria-label="Property">{d.sites.map((s: string) => <option key={s} value={s}>{s.replace(/^sc-domain:/, "")}</option>)}</select>}
            <select value={device} onChange={(e) => setDevice(e.target.value)} aria-label="Device"><option value="">All devices</option><option value="desktop">Desktop</option><option value="mobile">Mobile</option><option value="tablet">Tablet</option></select>
            <div className="segmented" role="radiogroup" aria-label="Period">
              {[7, 28, 90].map((x) => <button type="button" role="radio" aria-checked={days === x} key={x} className={days === x ? "active" : ""} onClick={() => setDays(x)}>{x} days</button>)}
            </div>
          </div>
        )}
      </div>
      {!d ? (
        <Loading />
      ) : !d.connected ? (
        <section className="panel">
          <Empty icon={ChartLine} title="Connect Search Console">
            {d.hint}
            <div className="seo-actions seo-center">
              {d.sites.length > 0 && (
                <select defaultValue="" onChange={(e) => e.target.value && void pick(e.target.value)} aria-label="Property">
                  <option value="">Pick a property…</option>
                  {d.sites.map((s: string) => <option key={s} value={s}>{s.replace(/^sc-domain:/, "")}</option>)}
                </select>
              )}
              {base.canEdit && <a className="primary button-link" href={d.connect} target="_blank" rel="noopener noreferrer">Connect Google Search Console</a>}
            </div>
          </Empty>
        </section>
      ) : (
        <>
          <Stats
            items={[
              ["Clicks", n(t.now.clicks), <Delta key="c" now={t.now.clicks} then={t.then.clicks} />],
              ["Impressions", n(t.now.impressions), <Delta key="i" now={t.now.impressions} then={t.then.impressions} />],
              ["Click-through rate", `${t.now.ctr}%`, `${t.then.ctr}% before`],
              ["Average position", t.now.position ?? "–", t.then.position != null ? `${t.then.position} before` : undefined],
              ["Branded clicks", `${d.branded.share}%`, "searches naming you"],
            ]}
          />
          <Section title="Clicks a day" action={<small className="muted">{d.period.startDate} to {d.period.endDate} · Google's data lags 2–3 days</small>}>
            <div className="seo-bars">
              {d.daily.map((x: Data) => <div key={x.date} title={`${x.date}: ${x.clicks} clicks, ${x.impressions} impressions, position ${x.position}`}><span className="top10" style={{ height: `${(x.clicks / max) * 100}%` }} /></div>)}
            </div>
          </Section>
          <section className="panel">
            <div className="seo-bar">
              <div className="segmented" role="radiogroup" aria-label="List">
                {[["striking", `Striking distance ${d.striking.length}`], ["gainers", "Gaining"], ["losers", "Losing"], ["queries", "All queries"], ["pages", "Pages"]].map(([v, l]) => (
                  <button type="button" role="radio" aria-checked={tab === v} key={v} className={tab === v ? "active" : ""} onClick={() => setTab(v)}>{l}</button>
                ))}
              </div>
              {tab === "queries" && <input className="seo-narrow seo-wide" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search queries" />}
              <button className="secondary compact" onClick={() => tab === "pages" ? downloadCsv(`${p.domain}-pages`, ["Page", "Clicks", "Impressions", "CTR", "Position"], d.pages.map((r: Data) => [r.page, r.clicks, r.impressions, r.ctr, r.position])) : downloadCsv(`${p.domain}-${tab}`, ["Query", "Clicks", "Impressions", "CTR", "Position"], rows.map((r) => [r.query, r.clicks, r.impressions, r.ctr, r.position]))}><Download size={14} /> CSV</button>
            </div>
            {tab === "striking" && <p className="outreach-pad muted seo-tight">Queries already on page 1–2 (positions 5–20) that people see. Improving these pages is usually the quickest win.</p>}
            <div className="table-scroll">
              {tab === "pages" ? (
                <table>
                  <thead><tr><th>Page</th><th>Clicks</th><th>Impressions</th><th>CTR</th><th>Position</th></tr></thead>
                  <tbody>{d.pages.map((r: Data) => <tr key={r.page}><td><Ext href={r.page}>{pathOf(r.page)}</Ext></td><td>{n(r.clicks)}</td><td>{n(r.impressions)}</td><td>{r.ctr}%</td><td>{r.position}</td></tr>)}</tbody>
                </table>
              ) : rows.length ? (
                <table>
                  <thead>{qCols}</thead>
                  <tbody>
                    {rows.slice(0, 200).map((r) => (
                      <tr key={r.query}>
                        <td>{r.query}{r.branded && <small className="muted"> · brand</small>}</td>
                        <td>{n(r.clicks)}</td>
                        <td>{n(r.impressions)}</td>
                        <td>{r.ctr}%</td>
                        <td>{r.position}{r.positionBefore != null && <small className="muted"> (was {r.positionBefore})</small>}</td>
                        {tab === "gainers" || tab === "losers" ? <td><Change v={r.change} /></td> : null}
                        <td className="seo-cell-right">
                          {r.tracked ? <span className="status good"><i />Tracked</span> : base.canEdit && <button className="text-button" disabled={busy === r.query} onClick={() => void save(r)}>Track</button>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="outreach-pad muted">Nothing here for this period.</p>
              )}
            </div>
          </section>
          <div className="seo-right"><button className="text-button" onClick={() => load(true)}><RefreshCw size={14} /> Refresh from Google</button></div>
        </>
      )}
    </>
  );
}

// ── Local SEO ────────────────────────────────────────────────────────────────
const rankClass = (r: number | null | undefined) => (r == null ? "none" : r <= 3 ? "top" : r <= 10 ? "mid" : "low");
function LocalView({ p, base, act, notify, setError }: Ctx & { p: Data }) {
  const [list, setList] = useState<Data | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [est, setEst] = useState<Data | null>(null);
  const [n2, setN2] = useState(0);
  useEffect(() => {
    act("local_grids", { project: p.id }).then((x) => { setList(x); if (open == null && x.grids[0]) setOpen(x.grids[0].id); }, (e) => setError(e.message));
  }, [p.id, n2]);
  useEffect(() => {
    act("get_project", { project: p.id }).then((x) => setEst(x.localScan), () => undefined);
  }, [p.id]);
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Local</h1>
          <p>Where a business shows up on Google Maps across its area: the same search from a grid of points around it.</p>
        </div>
        {base.canEdit && <button className="primary" onClick={() => setCreating(true)}><Plus size={16} /> New grid</button>}
      </div>
      {!list ? (
        <Loading />
      ) : !list.grids.length ? (
        <section className="panel"><Empty icon={MapPin} title="No local grids yet">Find the business on Maps, pick a keyword like “dentist” or “coffee shop”, and see where it ranks across its neighborhood. A 5×5 grid is 25 Maps searches, about {usd(est?.[5])} a scan.</Empty></section>
      ) : (
        <>
          <section className="panel">
            <div className="table-scroll">
              <table>
                <thead><tr><th>Keyword</th><th>Business</th><th>Grid</th><th>Average rank</th><th>In the top 3</th><th>Found</th><th>Last scan</th></tr></thead>
                <tbody>
                  {list.grids.map((g: Data) => {
                    const s = g.latest;
                    return (
                      <tr key={g.id} className={open === g.id ? "selected" : ""} onClick={() => setOpen(g.id)}>
                        <td><button className="seo-kw">{g.keyword}</button></td>
                        <td>{g.business}</td>
                        <td>{g.size}×{g.size}, {g.spacing_km} km</td>
                        <td>{s?.avg_rank ?? "–"}{s && g.previous?.avg_rank != null && <> <Change v={Math.round((g.previous.avg_rank - s.avg_rank) * 10) / 10} /></>}</td>
                        <td>{s?.status === "done" ? `${s.top3} of ${s.total}` : "–"}</td>
                        <td>{s?.status === "done" ? `${s.found} of ${s.total}` : "–"}</td>
                        <td>{s ? (s.status === "running" ? "Scanning…" : s.status === "failed" ? "Failed" : when(s.started_at)) : "Never"}{g.schedule !== "off" && <small className="muted"> · weekly</small>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
          {open != null && list.grids.some((g: Data) => g.id === open) && <GridDetail key={open} id={open} base={base} act={act} notify={notify} setError={setError} onChange={() => setN2((x) => x + 1)} />}
        </>
      )}
      {creating && (
        <NewGridModal
          p={p}
          act={act}
          est={est}
          onClose={() => setCreating(false)}
          onCreate={async (v, scan) => {
            const g = await act("create_grid", { project: p.id, ...v });
            if (scan) await act("scan_grid", { grid: g.grid.id });
            notify(scan ? "Grid saved; scanning" : "Grid saved");
            setCreating(false);
            setOpen(g.grid.id);
            setN2((x) => x + 1);
          }}
        />
      )}
    </>
  );
}
function GridDetail({ id, base, act, notify, setError, onChange }: { id: number; base: Data; act: Ctx["act"]; notify: (m: string) => void; setError: (m: string) => void; onChange: () => void }) {
  const [d, setD] = useState<Data | null>(null);
  const [scanId, setScanId] = useState<number | undefined>();
  const [n2, setN2] = useState(0);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    act("local_grid", { grid: id, scan: scanId }).then(setD, (e) => setError(e.message));
  }, [id, scanId, n2]);
  const running = d?.scan?.status === "running";
  useEffect(() => {
    if (!running) return;
    const t = setTimeout(() => setN2((x) => x + 1), 3000);
    return () => clearTimeout(t);
  }, [d]);
  // When a scan finishes, the list above shows its numbers too.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) onChange();
    wasRunning.current = running;
  }, [running]);
  if (!d) return <Loading />;
  const g = d.grid,
    s = d.scan;
  const at = new Map<string, Data>((s?.points ?? []).map((x: Data) => [`${x.row}:${x.col}`, x]));
  const mid = (g.size - 1) / 2;
  const update = async (v: Data) => {
    try {
      setD({ ...d, ...(await act("update_grid", { grid: id, ...v })) });
      onChange();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <>
      <div className="seo-grid-head">
        <h2>“{g.keyword}” near {g.business}</h2>
        {base.canEdit && (
          <div className="seo-actions">
            <select value={g.schedule} onChange={(e) => void update({ schedule: e.target.value })} aria-label="Schedule"><option value="off">Scan by hand</option><option value="weekly">Every week</option></select>
            <button className="secondary" onClick={() => setDeleting(true)} aria-label="Delete grid" title="Delete grid"><Trash2 size={16} /></button>
            <button className="primary" disabled={running || !base.dataforseo.ready} onClick={async () => { try { setScanId(undefined); setD(await act("scan_grid", { grid: id })); notify("Scanning"); } catch (e) { setError((e as Error).message); } }}>
              {running ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />} {running ? `Scanning… ${s.points.length} of ${s.total}` : `Scan (${usd(g.estimate)})`}
            </button>
          </div>
        )}
      </div>
      {g.schedule_error && <div className="error" role="alert">{g.schedule_error}</div>}
      {s?.error && <div className={s.status === "failed" ? "error" : "info-row panel"} role="alert">{s.error}</div>}
      {s && s.status !== "failed" && (
        <Stats
          items={[
            ["Average rank", s.avg_rank ?? "–", "not found counts as 21"],
            ["In the top 3", s.status === "done" || s.points.length ? `${Math.round(((s.top3 ?? 0) / s.total) * 100)}%` : "–", `${s.top3 ?? 0} of ${s.total} points`],
            ["Found", `${s.found ?? 0} of ${s.total}`, "in the top 20"],
            ["Cost", usd(s.cost), when(s.started_at)],
          ]}
        />
      )}
      <div className="seo-two">
        <Section title="Rank across the area" action={<small className="muted">{g.size}×{g.size}, {g.spacing_km} km apart · center is the business</small>}>
          <div className="seo-heat-wrap">
            <div className="seo-heat" style={{ gridTemplateColumns: `repeat(${g.size}, 1fr)` }}>
              {g.points.map((pt: Data) => {
                const r = at.get(`${pt.row}:${pt.col}`);
                const center = pt.row === mid && pt.col === mid;
                return (
                  <div key={`${pt.row}:${pt.col}`} className={`seo-heat-cell ${r ? (r.error ? "err" : rankClass(r.rank)) : "wait"}${center ? " center" : ""}`} title={r ? (r.error ? r.error : `${r.rank ? `Rank ${r.rank}` : "Not in the top 20"}${r.top.length ? `. Top here: ${r.top.join(", ")}` : ""}`) : "Not scanned"}>
                    {r ? (r.error ? "!" : r.rank ?? "20+") : ""}
                  </div>
                );
              })}
            </div>
            <div className="seo-heat-key"><span className="top" />1–3<span className="mid" />4–10<span className="low" />11–20<span className="none" />Not in the top 20</div>
          </div>
        </Section>
        <Section title="Who wins the area">
          {s?.competitors?.length ? (
            <div className="table-scroll">
              <table>
                <thead><tr><th>Business</th><th>Top 3</th><th>Found</th><th>Average</th></tr></thead>
                <tbody>{s.competitors.map((c: Data) => <tr key={c.title}><td>{c.title}</td><td>{c.top3}</td><td>{c.points}</td><td>{c.avg}</td></tr>)}</tbody>
              </table>
            </div>
          ) : (
            <p className="outreach-pad muted">{s ? "No other businesses found yet." : "Scan the grid to see who ranks around the business."}</p>
          )}
        </Section>
      </div>
      {d.history.length > 1 && (
        <Section title="Past scans">
          <div className="table-scroll">
            <table>
              <thead><tr><th>Scan</th><th>Average rank</th><th>In the top 3</th><th>Found</th><th>Cost</th></tr></thead>
              <tbody>{d.history.map((h: Data) => <tr key={h.id} className={s?.id === h.id ? "selected" : ""} onClick={() => setScanId(h.id)}><td>{when(h.started_at)}</td><td>{h.avg_rank ?? (h.status === "failed" ? "Failed" : "–")}</td><td>{h.top3 ?? "–"} of {h.total}</td><td>{h.found ?? "–"}</td><td>{usd(h.cost)}</td></tr>)}</tbody>
            </table>
          </div>
        </Section>
      )}
      {deleting && (
        <Modal title="Delete this grid?" subtitle="Its scans go with it." onClose={() => setDeleting(false)}>
          <div className="form-body">
            <div className="form-footer">
              <button className="secondary" onClick={() => setDeleting(false)}>Cancel</button>
              <button className="danger" onClick={async () => { try { await act("delete_grid", { grid: id }); notify("Grid deleted"); setDeleting(false); onChange(); } catch (e) { setError((e as Error).message); } }}>Delete grid</button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
function NewGridModal({ p, act, est, onClose, onCreate }: { p: Data; act: Ctx["act"]; est: Data | null; onClose: () => void; onCreate: (v: Data, scan: boolean) => Promise<void> }) {
  const [query, setQuery] = useState(p.brands?.[0] ?? "");
  const [found, setFound] = useState<Data | null>(null);
  const [pick, setPick] = useState<Data | null>(null);
  const [keyword, setKeyword] = useState("");
  const [size, setSize] = useState(5);
  const [km, setKm] = useState(1);
  const find = useSubmit();
  const save = useSubmit();
  return (
    <Modal title="New local grid" subtitle={`Find the business on Google Maps in ${p.market.label}, then the search to check around it.`} onClose={onClose}>
      <form
        className="form-body"
        onSubmit={(e) => {
          e.preventDefault();
          if (!pick) return;
          void save.submit(() => onCreate({ keyword, business: pick.title, cid: pick.cid, place_id: pick.place_id, address: pick.address, lat: pick.lat, lng: pick.lng, size, spacing_km: km }, true));
        }}
      >
        {(find.err || save.err) && <div className="error">{find.err || save.err}</div>}
        <div className="field">
          <span>Business</span>
          <div className="outreach-inline-form flush">
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Business name, and town if common" />
            <button type="button" className="secondary" disabled={!query.trim() || find.busy} onClick={() => void find.submit(async () => { const r = await act("find_business", { project: p.id, business: query }); setFound(r); setPick(r.businesses[0] ?? null); })}>
              {find.busy ? <LoaderCircle className="spin" size={16} /> : <Search size={16} />} Find
            </button>
          </div>
          <small>One Maps search{found ? `: ${costNote(found)}` : ""}.</small>
        </div>
        {found && (
          found.businesses.length ? (
            <div className="seo-pick">
              {found.businesses.map((b: Data) => (
                <label key={b.cid || b.place_id || b.title} className={pick === b ? "active" : ""}>
                  <input type="radio" name="biz" checked={pick === b} onChange={() => setPick(b)} />
                  <span><strong>{b.title}</strong><small>{[b.category, b.address, b.rating ? `${b.rating}★ (${b.reviews ?? 0})` : ""].filter(Boolean).join(" · ")}</small></span>
                </label>
              ))}
            </div>
          ) : <p className="muted">No Maps listing matched. Try the exact name with its town.</p>
        )}
        <label className="field"><span>Search to check</span><input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="What customers type, e.g. coffee shop" /></label>
        <div className="seo-row">
          <label className="field"><span>Grid</span><select value={size} onChange={(e) => setSize(Number(e.target.value))}>{[3, 5, 7].map((x) => <option key={x} value={x}>{x}×{x}{est ? `, ${usd(est[x])} a scan` : ""}</option>)}</select></label>
          <label className="field"><span>Distance between points</span><select value={km} onChange={(e) => setKm(Number(e.target.value))}>{[0.5, 1, 2, 3, 5].map((x) => <option key={x} value={x}>{x} km</option>)}</select></label>
        </div>
        <div className="form-footer">
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!pick || !keyword.trim() || save.busy}>{save.busy && <LoaderCircle className="spin" size={16} />} Save and scan</button>
        </div>
      </form>
    </Modal>
  );
}
