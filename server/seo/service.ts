// SEO: keyword research, Google results, competitors, backlinks, rank tracking, site audits and AI
// visibility for a workspace's sites, on DataForSEO through Instant or the workspace's own account (dfs.ts).
// Everyone in a workspace shares its projects. The data:
//   seo_projects   a site: domain, market (location + language), competitors, brand names, schedules
//   seo_keywords   keywords saved to a project, with their metrics; "tracked" ones get rank checks
//   seo_ranks      each rank check of a tracked keyword (the history)
//   seo_rank_tasks rank checks waiting in DataForSEO's queue (engine.ts collects them)
//   seo_audits / seo_audit_pages   site audits and the pages each one read (crawl.ts)
//   seo_prompts / seo_ai_runs / seo_ai_answers   AI visibility: prompts, runs, each engine's answer
// The background work (scheduled rank checks and AI runs, collecting queued checks) is engine.ts;
// the routes are http.ts; the agent tool is tools.ts.
import { requirePlan } from "../limits.js";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import { DAY } from "./base.js";
import { cleanDomain, dfs, fail, instantPrice, items, num, source, type Ctx } from "./dfs.js";
import { LANGUAGES, LOCATIONS, languageName, locationName } from "./markets.js";
import { initLocalTables } from "./local.js";

export const MAX_PROJECTS = 50;
export const MAX_KEYWORDS = 2000;
export const MAX_TRACKED = 500;
export const MAX_PROMPTS = 100;
// DataForSEO's list prices (USD), for the estimates shown before something is spent. What a call
// really cost comes back with it and is what seo_spend records.
export const PRICE = {
  serpQueuedPage: 0.0006, // standard queue, per 10 results
  serpLivePage: 0.002,
  labsCall: 0.01,
  labsRow: 0.0001,
  backlinksCall: 0.02,
  aiAnswer: { chatgpt: 0.004, gemini: 0.004, google_ai_overview: 0.004, google_ai_mode: 0.004, claude: 0.025, perplexity: 0.006 } as Record<string, number>,
};
export const ENGINES = ["chatgpt", "gemini", "claude", "perplexity", "google_ai_overview", "google_ai_mode"] as const;
export type Engine = (typeof ENGINES)[number];
export const ENGINE_NAMES: Record<Engine, string> = { chatgpt: "ChatGPT", gemini: "Gemini", claude: "Claude", perplexity: "Perplexity", google_ai_overview: "Google AI Overview", google_ai_mode: "Google AI Mode" };
// The endpoint each engine's answer comes from.
export const PATHS: Record<Engine, string> = {
  chatgpt: "/v3/ai_optimization/chat_gpt/llm_scraper/live/advanced",
  gemini: "/v3/ai_optimization/gemini/llm_scraper/live/advanced",
  // Claude and Perplexity have no scraper: their API answers, with web search on.
  claude: "/v3/ai_optimization/claude/llm_responses/live",
  perplexity: "/v3/ai_optimization/perplexity/llm_responses/live",
  google_ai_overview: "/v3/serp/google/organic/live/advanced",
  google_ai_mode: "/v3/serp/google/ai_mode/live/advanced",
};
const round4 = (n: number) => Math.round(n * 10000) / 10000;
// The devices a project's rank checks cover; the first is the one shown as "the" position.
export const devicesOf = (p: Pick<Project, "rank_device">): ("desktop" | "mobile")[] => (p.rank_device === "both" ? ["desktop", "mobile"] : [p.rank_device]);

const now = () => Date.now();
const str = (v: unknown, max = 500) => String(v ?? "").trim().slice(0, max);
const list = (v: unknown, max: number, each = 200) =>
  [...new Set((Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\n,]/) : []).map((x) => str(x, each)).filter(Boolean))].slice(0, max);
const json = (v: unknown) => JSON.stringify(v ?? null);
const parse = <T>(s: unknown, fallback: T): T => {
  try {
    return s == null ? fallback : (JSON.parse(String(s)) as T);
  } catch {
    return fallback;
  }
};

export function initSeoTables(store: Store) {
  store.db.exec(`
CREATE TABLE IF NOT EXISTS seo_projects(id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, name TEXT NOT NULL, domain TEXT NOT NULL,
  location_code INTEGER NOT NULL DEFAULT 2840, language_code TEXT NOT NULL DEFAULT 'en', competitors TEXT NOT NULL DEFAULT '[]', brands TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '', rank_schedule TEXT NOT NULL DEFAULT 'off', rank_device TEXT NOT NULL DEFAULT 'desktop', rank_depth INTEGER NOT NULL DEFAULT 30,
  rank_next_at INTEGER, rank_checked_at INTEGER, ai_schedule TEXT NOT NULL DEFAULT 'off', ai_engines TEXT NOT NULL DEFAULT '["chatgpt","google_ai_overview"]',
  ai_next_at INTEGER, schedule_user TEXT, schedule_error TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER);
CREATE INDEX IF NOT EXISTS seo_projects_ws ON seo_projects(workspace, deleted_at);
CREATE TABLE IF NOT EXISTS seo_keywords(id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, project_id INTEGER NOT NULL, keyword TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '', volume INTEGER, kd REAL, cpc REAL, intent TEXT, trend TEXT, metrics_at INTEGER, tracked INTEGER NOT NULL DEFAULT 0,
  position INTEGER, url TEXT, previous INTEGER, best INTEGER, checked_at INTEGER, added_by TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(project_id, keyword));
CREATE INDEX IF NOT EXISTS seo_keywords_tracked ON seo_keywords(project_id, tracked);
CREATE TABLE IF NOT EXISTS seo_ranks(id INTEGER PRIMARY KEY AUTOINCREMENT, keyword_id INTEGER NOT NULL, project_id INTEGER NOT NULL, position INTEGER, url TEXT,
  features TEXT NOT NULL DEFAULT '[]', checked_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS seo_ranks_kw ON seo_ranks(keyword_id, checked_at);
CREATE TABLE IF NOT EXISTS seo_rank_tasks(task_id TEXT PRIMARY KEY, workspace TEXT NOT NULL, project_id INTEGER NOT NULL, keyword_id INTEGER NOT NULL,
  user TEXT NOT NULL, posted_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS seo_audits(id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, project_id INTEGER NOT NULL, status TEXT NOT NULL,
  max_pages INTEGER NOT NULL, pages INTEGER NOT NULL DEFAULT 0, score INTEGER, summary TEXT NOT NULL DEFAULT '{}', error TEXT, started_by TEXT NOT NULL,
  started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, finished_at INTEGER);
CREATE INDEX IF NOT EXISTS seo_audits_project ON seo_audits(project_id, started_at);
CREATE TABLE IF NOT EXISTS seo_audit_pages(audit_id INTEGER NOT NULL, url TEXT NOT NULL, status INTEGER, depth INTEGER NOT NULL DEFAULT 0, title TEXT, description TEXT,
  h1 INTEGER, words INTEGER, ms INTEGER, canonical TEXT, noindex INTEGER NOT NULL DEFAULT 0, issues TEXT NOT NULL DEFAULT '[]', PRIMARY KEY(audit_id, url));
CREATE TABLE IF NOT EXISTS seo_prompts(id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, project_id INTEGER NOT NULL, prompt TEXT NOT NULL,
  created_at INTEGER NOT NULL, UNIQUE(project_id, prompt));
CREATE TABLE IF NOT EXISTS seo_ai_runs(id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, project_id INTEGER NOT NULL, status TEXT NOT NULL,
  engines TEXT NOT NULL, user TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER, cost REAL NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS seo_ai_runs_project ON seo_ai_runs(project_id, started_at);
CREATE TABLE IF NOT EXISTS seo_ai_answers(id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, prompt_id INTEGER NOT NULL, prompt TEXT NOT NULL,
  engine TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', mentioned INTEGER, cited INTEGER, others TEXT NOT NULL DEFAULT '[]', answer TEXT,
  sources TEXT NOT NULL DEFAULT '[]', error TEXT, tries INTEGER NOT NULL DEFAULT 0, done_at INTEGER);
CREATE INDEX IF NOT EXISTS seo_ai_answers_run ON seo_ai_answers(run_id, status);`);
  // Added later: a column a database made before it doesn't have yet.
  const addColumn = (table: string, column: string, type: string) => {
    const has = (store.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
    if (!has) store.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  // Rank checks on both devices: desktop in position/previous/best/url, mobile in m_*.
  addColumn("seo_ranks", "device", "TEXT NOT NULL DEFAULT 'desktop'");
  addColumn("seo_rank_tasks", "device", "TEXT NOT NULL DEFAULT 'desktop'");
  // The last check found results whose site is unknown, so the position (if any) is the one from before.
  for (const c of ["unsure", "m_unsure"]) addColumn("seo_keywords", c, "INTEGER NOT NULL DEFAULT 0");
  for (const c of ["m_position INTEGER", "m_previous INTEGER", "m_best INTEGER", "m_url TEXT"]) addColumn("seo_keywords", c.split(" ")[0], c.split(" ")[1]);
  // Audits: Lighthouse on the top pages, a path scope and excluded paths; scheduled audits.
  addColumn("seo_audits", "lighthouse", "INTEGER NOT NULL DEFAULT 0");
  addColumn("seo_audits", "scope", "TEXT");
  addColumn("seo_audits", "exclude", "TEXT");
  addColumn("seo_audit_pages", "lh", "TEXT");
  addColumn("seo_projects", "audit_schedule", "TEXT NOT NULL DEFAULT 'off'");
  addColumn("seo_projects", "audit_next_at", "INTEGER");
  addColumn("seo_projects", "audit_pages", "INTEGER NOT NULL DEFAULT 100");
  addColumn("seo_projects", "audit_lighthouse", "INTEGER NOT NULL DEFAULT 0");
  // The project's context (what the business is, goals, key pages) and Search Console property.
  addColumn("seo_projects", "context", "TEXT NOT NULL DEFAULT '{}'");
  addColumn("seo_projects", "gsc_site", "TEXT");
  initLocalTables(store);
}

// ── Projects ─────────────────────────────────────────────────────────────────
export type Project = {
  id: number;
  workspace: string;
  name: string;
  domain: string;
  location_code: number;
  language_code: string;
  competitors: string[];
  brands: string[];
  notes: string;
  rank_schedule: "off" | "daily" | "weekly";
  rank_device: "desktop" | "mobile" | "both";
  rank_depth: number;
  rank_next_at: number | null;
  rank_checked_at: number | null;
  ai_schedule: "off" | "weekly";
  audit_schedule: "off" | "weekly" | "monthly";
  audit_next_at: number | null;
  audit_pages: number;
  audit_lighthouse: number;
  context: Record<string, any>;
  gsc_site: string | null;
  ai_engines: Engine[];
  ai_next_at: number | null;
  schedule_user: string | null;
  schedule_error: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
};
const projectOf = (r: any): Project => ({ ...r, competitors: parse(r.competitors, []), brands: parse(r.brands, []), ai_engines: parse(r.ai_engines, []), context: parse(r.context, {}) });
export function getProject(store: Store, w: string, id: unknown): Project {
  const r = store.db.prepare("SELECT * FROM seo_projects WHERE id=? AND workspace=? AND deleted_at IS NULL").get(Number(id) || 0, w);
  if (!r) throw fail("No such project.", 404);
  return projectOf(r);
}
// A project by its id, or by its site or name ("example.com"), as people write it in a workflow.
export function projectRef(store: Store, w: string, ref: unknown): unknown {
  const s = str(ref, 200);
  if (!s || /^\d+$/.test(s)) return ref;
  const domain = cleanDomain(s);
  const all = store.db.prepare("SELECT id, name, domain FROM seo_projects WHERE workspace=? AND deleted_at IS NULL ORDER BY id").all(w) as { id: number; name: string; domain: string }[];
  const hit = all.find((p) => p.domain === domain) ?? all.find((p) => p.name.toLowerCase() === s.toLowerCase());
  if (!hit) throw fail(`No SEO project for "${s.slice(0, 80)}". Add the site in OrbytLink → SEO first.`, 404);
  return hit.id;
}
export const marketLabel = (p: { location_code: number; language_code: string }) => `${locationName(p.location_code)} · ${languageName(p.language_code)}`;
const market = (p: { location_code: number; language_code: string }) => ({ location: p.location_code, language: p.language_code, label: `${locationName(p.location_code)} · ${languageName(p.language_code)}` });

export function projects(store: Store, w: string) {
  const rows = store.db.prepare("SELECT * FROM seo_projects WHERE workspace=? AND deleted_at IS NULL ORDER BY name COLLATE NOCASE").all(w) as any[];
  const counts = store.db.prepare("SELECT count(*) saved, sum(tracked) tracked, sum(CASE WHEN tracked=1 AND position BETWEEN 1 AND 10 THEN 1 ELSE 0 END) top10 FROM seo_keywords WHERE project_id=?");
  const audit = store.db.prepare("SELECT id, status, score, pages, started_at FROM seo_audits WHERE project_id=? ORDER BY id DESC LIMIT 1");
  return rows.map((r) => {
    const c = counts.get(r.id) as any;
    return { ...projectOf(r), market: market(r), keywords: c.saved || 0, tracked: c.tracked || 0, top10: c.top10 || 0, audit: audit.get(r.id) ?? null };
  });
}

function validMarket(location: unknown, language: unknown) {
  const loc = Number(location) || 2840;
  const lang = str(language, 8) || "en";
  if (!LOCATIONS.some((l) => l.code === loc)) throw fail(`Unknown location ${loc}. Use one of the listed markets.`, 400);
  if (!LANGUAGES.some((l) => l.code === lang)) throw fail(`Unknown language "${lang}".`, 400);
  return { loc, lang };
}
const domains = (v: unknown) => list(v, 10).map(cleanDomain).filter(Boolean);

export function createProject(store: Store, i: Identity, input: Record<string, unknown>) {
  const w = i.workspace;
  const domain = cleanDomain(input.domain);
  if (!domain || !domain.includes(".")) throw fail("Give the site's domain, like example.com.", 400);
  const n = (store.db.prepare("SELECT count(*) n FROM seo_projects WHERE workspace=? AND deleted_at IS NULL").get(w) as any).n;
  if (n >= MAX_PROJECTS) throw fail(`A workspace can have ${MAX_PROJECTS} SEO projects.`);
  const { loc, lang } = validMarket(input.location ?? input.location_code, input.language ?? input.language_code);
  const t = now();
  const r = store.db
    .prepare("INSERT INTO seo_projects(workspace,name,domain,location_code,language_code,competitors,brands,notes,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(w, str(input.name, 120) || domain, domain, loc, lang, json(domains(input.competitors).filter((d) => d !== domain)), json(list(input.brands, 10, 80)), str(input.notes, 4000), i.user, t, t);
  return getProject(store, w, r.lastInsertRowid);
}

// ── Project context ──────────────────────────────────────────────────────────
// What the business is, who it serves, what it's working toward, its key pages, and a short log of
// what was learned: written by people on the page or by agents, read back by agents before SEO work
// (and by prompt suggestions) so every session starts from the same understanding.
export const CONTEXT_SECTIONS = ["business_overview", "audience", "offerings", "positioning", "current_goal", "writing_preferences"] as const;
export const CONTEXT_LABELS: Record<string, string> = {
  business_overview: "Business overview",
  audience: "Audience",
  offerings: "Products and services",
  positioning: "Positioning",
  current_goal: "Current goal",
  writing_preferences: "Writing preferences",
};
export const PAGE_ROLES = ["money", "hub", "spoke", "other"];
export function projectContext(store: Store, w: string, projectId: unknown) {
  const p = getProject(store, w, projectId);
  const c = p.context || {};
  return {
    project: p.id,
    domain: p.domain,
    market: marketLabel(p),
    competitors: p.competitors,
    brands: p.brands,
    sections: Object.fromEntries(CONTEXT_SECTIONS.map((k) => [k, String(c.sections?.[k] ?? "")])),
    labels: CONTEXT_LABELS,
    key_pages: Array.isArray(c.key_pages) ? c.key_pages : [],
    log: Array.isArray(c.log) ? c.log : [],
    updated_at: c.updated_at ?? null,
    updated_by: c.updated_by ?? null,
  };
}
// input.sections: {key: text} ("" clears); input.key_pages: [{url, role?, topic?}] adds or updates
// by url; input.remove_pages: [url]; input.note: one line added to the log (newest first, 50 kept).
export function setContext(store: Store, i: Identity, projectId: unknown, input: Record<string, unknown>) {
  const w = i.workspace;
  const p = getProject(store, w, projectId);
  const c = { ...(p.context || {}) } as Record<string, any>;
  const sections = { ...(c.sections || {}) };
  if (input.sections && typeof input.sections === "object") {
    for (const [k, v] of Object.entries(input.sections as Record<string, unknown>)) {
      if (!(CONTEXT_SECTIONS as readonly string[]).includes(k)) throw fail(`Unknown context section "${k}". Sections: ${CONTEXT_SECTIONS.join(", ")}.`, 400);
      const text = str(v, 4000);
      if (text) sections[k] = text;
      else delete sections[k];
    }
  }
  let pages: any[] = Array.isArray(c.key_pages) ? [...c.key_pages] : [];
  const remove = new Set((Array.isArray(input.remove_pages) ? input.remove_pages : []).map((u) => str(u, 2000)));
  pages = pages.filter((x) => !remove.has(x.url));
  for (const raw of Array.isArray(input.key_pages) ? input.key_pages : []) {
    const url = str((raw as any)?.url ?? raw, 2000);
    if (!url) continue;
    const role = PAGE_ROLES.includes(String((raw as any)?.role)) ? String((raw as any).role) : undefined;
    const topic = (raw as any)?.topic !== undefined ? str((raw as any).topic, 200) : undefined;
    const at = pages.findIndex((x) => x.url === url);
    // An omitted role or topic keeps what was set before.
    if (at >= 0) pages[at] = { ...pages[at], ...(role ? { role } : {}), ...(topic !== undefined ? { topic } : {}) };
    else pages.push({ url, role: role ?? "other", topic: topic ?? "" });
  }
  if (pages.length > 50) throw fail("Keep up to 50 key pages.", 400);
  let log: any[] = Array.isArray(c.log) ? c.log : [];
  const note = str(input.note, 1000);
  if (note) log = [{ at: now(), by: i.displayName || i.user, text: note }, ...log].slice(0, 50);
  const next = { sections, key_pages: pages, log, updated_at: now(), updated_by: i.displayName || i.user };
  store.db.prepare("UPDATE seo_projects SET context=?, updated_at=? WHERE id=?").run(JSON.stringify(next), now(), p.id);
  return projectContext(store, w, p.id);
}
// The context as a few lines, for AI prompts.
export function contextBrief(p: Project) {
  const s = p.context?.sections || {};
  return CONTEXT_SECTIONS.filter((k) => s[k])
    .map((k) => `${CONTEXT_LABELS[k]}: ${String(s[k]).slice(0, 600)}`)
    .join("\n");
}

export function updateProject(store: Store, i: Identity, id: unknown, input: Record<string, unknown>) {
  const w = i.workspace;
  const p = getProject(store, w, id);
  const set: Record<string, unknown> = {};
  if (input.name !== undefined) set.name = str(input.name, 120) || p.domain;
  if (input.domain !== undefined) {
    const d = cleanDomain(input.domain);
    if (!d || !d.includes(".")) throw fail("Give the site's domain, like example.com.", 400);
    set.domain = d;
  }
  if (input.location !== undefined || input.language !== undefined || input.location_code !== undefined || input.language_code !== undefined) {
    const { loc, lang } = validMarket(input.location ?? input.location_code ?? p.location_code, input.language ?? input.language_code ?? p.language_code);
    set.location_code = loc;
    set.language_code = lang;
  }
  if (input.competitors !== undefined) set.competitors = json(domains(input.competitors).filter((d) => d !== (set.domain ?? p.domain)));
  if (input.brands !== undefined) set.brands = json(list(input.brands, 10, 80));
  if (input.notes !== undefined) set.notes = str(input.notes, 4000);
  // Schedules run as the person who set them, on their access.
  if (input.rank_schedule !== undefined) {
    const s = str(input.rank_schedule);
    if (!["off", "daily", "weekly"].includes(s)) throw fail("rank_schedule is off, daily or weekly.", 400);
    if (s !== "off" && s !== p.rank_schedule) requirePlan(store, w, "seo.schedules");
    set.rank_schedule = s;
    set.rank_next_at = s === "off" ? null : now() + 60_000;
    set.schedule_user = i.user;
    set.schedule_error = null;
  }
  if (input.rank_device !== undefined) {
    if (!["desktop", "mobile", "both"].includes(str(input.rank_device))) throw fail("rank_device is desktop, mobile or both.", 400);
    set.rank_device = str(input.rank_device);
  }
  if (input.rank_depth !== undefined) {
    const d = Number(input.rank_depth);
    if (![10, 20, 30, 50, 100].includes(d)) throw fail("rank_depth is 10, 20, 30, 50 or 100 results.", 400);
    set.rank_depth = d;
  }
  if (input.ai_schedule !== undefined) {
    const s = str(input.ai_schedule);
    if (!["off", "weekly"].includes(s)) throw fail("ai_schedule is off or weekly.", 400);
    if (s !== "off" && s !== p.ai_schedule) requirePlan(store, w, "seo.schedules");
    set.ai_schedule = s;
    set.ai_next_at = s === "off" ? null : now() + 60_000;
    set.schedule_user = i.user;
    set.schedule_error = null;
  }
  if (input.audit_schedule !== undefined) {
    const s = str(input.audit_schedule);
    if (!["off", "weekly", "monthly"].includes(s)) throw fail("audit_schedule is off, weekly or monthly.", 400);
    if (s !== "off" && s !== p.audit_schedule) requirePlan(store, w, "seo.schedules");
    set.audit_schedule = s;
    set.audit_next_at = s === "off" ? null : now() + 60_000;
    set.schedule_user = i.user;
    set.schedule_error = null;
  }
  if (input.audit_pages !== undefined) set.audit_pages = Math.max(10, Math.min(500, Number(input.audit_pages) || 100));
  if (input.audit_lighthouse !== undefined) set.audit_lighthouse = Math.max(0, Math.min(20, Number(input.audit_lighthouse) || 0));
  if (input.gsc_site !== undefined) set.gsc_site = str(input.gsc_site, 300) || null;
  if (input.ai_engines !== undefined) {
    const e = list(input.ai_engines, ENGINES.length).filter((x): x is Engine => (ENGINES as readonly string[]).includes(x));
    if (!e.length) throw fail(`ai_engines lists one or more of: ${ENGINES.join(", ")}.`, 400);
    set.ai_engines = json(e);
  }
  const keys = Object.keys(set);
  if (keys.length) {
    store.db.prepare(`UPDATE seo_projects SET ${keys.map((k) => `${k}=?`).join(",")}, updated_at=? WHERE id=?`).run(...(keys.map((k) => set[k]) as any[]), now(), p.id);
  }
  return getProject(store, w, p.id);
}

export function deleteProject(store: Store, w: string, id: unknown) {
  const p = getProject(store, w, id);
  store.db.prepare("UPDATE seo_projects SET deleted_at=?, rank_schedule='off', ai_schedule='off', audit_schedule='off' WHERE id=?").run(now(), p.id);
  store.db.prepare("DELETE FROM seo_rank_tasks WHERE project_id=?").run(p.id);
  store.db.prepare("UPDATE seo_ai_runs SET status='cancelled', finished_at=? WHERE project_id=? AND status='running'").run(now(), p.id);
  return { deleted: p.id };
}

// ── Market for a research call: a project's, or one given ───────────────────
export function marketFor(store: Store, w: string, input: Record<string, unknown>) {
  if (input.project) {
    const p = getProject(store, w, input.project);
    if (input.location === undefined && input.language === undefined) return { loc: p.location_code, lang: p.language_code, project: p };
  }
  const { loc, lang } = validMarket(input.location ?? 2840, input.language ?? "en");
  return { loc, lang, project: undefined };
}

// ── Keyword research ─────────────────────────────────────────────────────────
export type KeywordRow = { keyword: string; volume: number | null; kd: number | null; cpc: number | null; competition: string | null; intent: string | null; trend: number[] };
function trendOf(info: any): number[] {
  const months: any[] = Array.isArray(info?.monthly_searches) ? info.monthly_searches : [];
  return months
    .filter((m) => m && m.year && m.month)
    .sort((a, b) => a.year - b.year || a.month - b.month)
    .slice(-12)
    .map((m) => Number(m.search_volume) || 0);
}
export function keywordRow(item: any): KeywordRow | null {
  const data = item?.keyword_data ?? item;
  const keyword = str(data?.keyword, 300);
  if (!keyword) return null;
  const info = data.keyword_info ?? {};
  return {
    keyword,
    volume: num(info.search_volume),
    kd: num(data.keyword_properties?.keyword_difficulty),
    cpc: num(info.cpc),
    competition: info.competition_level ?? null,
    intent: data.search_intent_info?.main_intent ?? null,
    trend: trendOf(info),
  };
}
const RESEARCH_TTL = 7 * DAY;

export async function keywordResearch(ctx: Ctx, input: Record<string, unknown>) {
  const w = ctx.identity.workspace;
  const { loc, lang } = marketFor(ctx.store, w, input);
  const seeds = list(input.seeds ?? input.keywords ?? input.keyword, 20, 120).map((s) => s.toLowerCase());
  if (!seeds.length) throw fail("Give one or more seed keywords.", 400);
  const mode = str(input.mode) || "ideas";
  const limit = Math.max(10, Math.min(500, Number(input.limit) || 100));
  const base = { location_code: loc, language_code: lang, limit, include_serp_info: false };
  let r;
  if (mode === "ideas") r = await ctx_dfs(ctx, "/v3/dataforseo_labs/google/keyword_ideas/live", { ...base, keywords: seeds, order_by: ["keyword_info.search_volume,desc"] });
  else if (mode === "suggestions") r = await ctx_dfs(ctx, "/v3/dataforseo_labs/google/keyword_suggestions/live", { ...base, keyword: seeds[0], include_seed_keyword: true, order_by: ["keyword_info.search_volume,desc"] });
  else if (mode === "related") r = await ctx_dfs(ctx, "/v3/dataforseo_labs/google/related_keywords/live", { ...base, keyword: seeds[0], depth: 2 });
  else throw fail("mode is ideas, suggestions or related.", 400);
  const seen = new Set<string>();
  const rows: KeywordRow[] = [];
  const seed = keywordRow(r.result?.[0]?.seed_keyword_data ? { ...r.result[0].seed_keyword_data, keyword: r.result[0].seed_keyword } : null);
  for (const it of [...(seed ? [seed] : []), ...items(r.result).map(keywordRow)]) {
    if (it && !seen.has(it.keyword)) {
      seen.add(it.keyword);
      rows.push(it);
    }
  }
  return { mode, seeds, market: market({ location_code: loc, language_code: lang }), rows: rows.slice(0, limit), cost: r.cost, cached: r.cached };
}
// Metrics for keywords already known (saved keywords, a pasted list): Labs overview, up to 700.
export async function keywordMetrics(ctx: Ctx, input: Record<string, unknown>) {
  const w = ctx.identity.workspace;
  const { loc, lang } = marketFor(ctx.store, w, input);
  const keywords = list(input.keywords, 700, 120).map((s) => s.toLowerCase());
  if (!keywords.length) throw fail("Give the keywords to look up.", 400);
  const r = await ctx_dfs(ctx, "/v3/dataforseo_labs/google/keyword_overview/live", { keywords, location_code: loc, language_code: lang });
  const rows = items(r.result).map(keywordRow).filter(Boolean) as KeywordRow[];
  return { market: market({ location_code: loc, language_code: lang }), rows, missing: keywords.filter((k) => !rows.some((x) => x.keyword === k)), cost: r.cost, cached: r.cached };
}
const ctx_dfs = (ctx: Ctx, path: string, body: Record<string, unknown>, ttl = RESEARCH_TTL) => dfs(ctx, path, [body], { cacheFor: ttl });

// ── Google results for one keyword ───────────────────────────────────────────
export type SerpRow = { rank: number | null; type: string; title: string; url: string; domain: string; description: string; unknownAddress?: boolean };
export function serpRows(result: any[]): { rows: SerpRow[]; features: string[]; total: number | null } {
  const r0 = result?.[0] ?? {};
  const rows: SerpRow[] = items(result)
    .filter((it: any) => it && (it.url || it.domain || it.unknownAddress || it.type === "ai_overview" || it.type === "people_also_ask"))
    .map((it: any) => ({
      rank: num(it.rank_group) ?? num(it.rank_absolute),
      type: String(it.type ?? ""),
      title: str(it.title, 300),
      url: str(it.url, 1000),
      domain: str(it.domain, 200),
      description: str(it.description, 400),
      // The site behind Google's link couldn't be found (addresses.ts).
      ...(it.unknownAddress ? { unknownAddress: true } : {}),
    }));
  return { rows, features: Array.isArray(r0.item_types) ? r0.item_types.map(String) : [], total: num(r0.se_results_count) };
}
export async function serp(ctx: Ctx, input: Record<string, unknown>) {
  const w = ctx.identity.workspace;
  const { loc, lang, project } = marketFor(ctx.store, w, input);
  const keyword = str(input.keyword, 200).toLowerCase();
  if (!keyword) throw fail("Give a keyword.", 400);
  const device = input.device === "mobile" ? "mobile" : "desktop";
  const depth = [10, 20, 30, 50, 100].includes(Number(input.depth)) ? Number(input.depth) : 10;
  const r = await ctx_dfs(ctx, "/v3/serp/google/organic/live/advanced", { keyword, location_code: loc, language_code: lang, device, os: device === "desktop" ? "windows" : "android", depth }, DAY);
  const out = serpRows(r.result);
  const target = project?.domain;
  const mine = target ? out.rows.find((x) => x.type === "organic" && sameSiteLoose(x.domain, target)) : undefined;
  return { keyword, market: market({ location_code: loc, language_code: lang }), device, ...out, position: mine?.rank ?? null, ...(target && !mine && out.rows.some((x) => x.type === "organic" && x.unknownAddress) ? { positionUnsure: "Some results' sites couldn't be identified, so this doesn't mean the site isn't ranking." } : {}), cost: r.cost, cached: r.cached };
}
const sameSiteLoose = (d: string, target: string) => {
  const x = cleanDomain(d);
  return !!x && (x === target || x.endsWith(`.${target}`));
};

// ── A domain: traffic, keywords it ranks for, competitors, top pages ────────
export async function domainOverview(ctx: Ctx, input: Record<string, unknown>) {
  const w = ctx.identity.workspace;
  const { loc, lang, project } = marketFor(ctx.store, w, input);
  const target = cleanDomain(input.domain ?? project?.domain);
  if (!target) throw fail("Give a domain, like example.com.", 400);
  const limit = Math.max(10, Math.min(300, Number(input.limit) || 100));
  const m = { target, location_code: loc, language_code: lang };
  const [overview, ranked, competitors, pages] = await Promise.all([
    ctx_dfs(ctx, "/v3/dataforseo_labs/google/domain_rank_overview/live", { ...m, limit: 1 }),
    ctx_dfs(ctx, "/v3/dataforseo_labs/google/ranked_keywords/live", { ...m, limit, order_by: ["ranked_serp_element.serp_item.etv,desc"] }),
    ctx_dfs(ctx, "/v3/dataforseo_labs/google/competitors_domain/live", { ...m, limit: 12 }),
    ctx_dfs(ctx, "/v3/dataforseo_labs/google/relevant_pages/live", { ...m, limit: 20, order_by: ["metrics.organic.etv,desc"] }),
  ]);
  const org = items(overview.result)[0]?.metrics?.organic ?? {};
  const metrics = {
    keywords: num(org.count),
    traffic: num(org.etv) == null ? null : Math.round(org.etv),
    trafficValue: num(org.estimated_paid_traffic_cost) == null ? null : Math.round(org.estimated_paid_traffic_cost),
    top3: (num(org.pos_1) ?? 0) + (num(org.pos_2_3) ?? 0),
    top10: (num(org.pos_1) ?? 0) + (num(org.pos_2_3) ?? 0) + (num(org.pos_4_10) ?? 0),
    top20: (num(org.pos_1) ?? 0) + (num(org.pos_2_3) ?? 0) + (num(org.pos_4_10) ?? 0) + (num(org.pos_11_20) ?? 0),
    newKeywords: num(org.is_new),
    lostKeywords: num(org.is_lost),
  };
  const keywords = items(ranked.result)
    .map((it: any) => {
      const row = keywordRow(it.keyword_data);
      const s = it.ranked_serp_element?.serp_item ?? it.ranked_serp_element ?? {};
      return row && { ...row, position: num(s.rank_group) ?? num(s.rank_absolute), url: str(s.url, 1000), traffic: num(s.etv) == null ? null : Math.round(s.etv * 10) / 10 };
    })
    .filter(Boolean);
  const comp = items(competitors.result)
    .map((it: any) => {
      const o = it.full_domain_metrics?.organic ?? it.metrics?.organic ?? {};
      return { domain: str(it.domain, 200), common: num(it.intersections), avgPosition: num(it.avg_position) == null ? null : Math.round(it.avg_position * 10) / 10, keywords: num(o.count), traffic: num(o.etv) == null ? null : Math.round(o.etv) };
    })
    .filter((c: any) => c.domain && cleanDomain(c.domain) !== target)
    .slice(0, 10);
  const top = items(pages.result).map((it: any) => ({ url: str(it.page_address, 1000), keywords: num(it.metrics?.organic?.count), traffic: num(it.metrics?.organic?.etv) == null ? null : Math.round(it.metrics.organic.etv) }));
  const cost = overview.cost + ranked.cost + competitors.cost + pages.cost;
  return { domain: target, market: market({ location_code: loc, language_code: lang }), metrics, totalKeywords: num(ranked.result?.[0]?.total_count), keywords, competitors: comp, pages: top, cost, cached: cost === 0 };
}

// The keywords a domain ranks for, a page at a time, filtered.
export async function rankedKeywords(ctx: Ctx, input: Record<string, unknown>) {
  const w = ctx.identity.workspace;
  const { loc, lang, project } = marketFor(ctx.store, w, input);
  const target = cleanDomain(input.domain ?? project?.domain);
  if (!target) throw fail("Give a domain, like example.com.", 400);
  const limit = Math.max(10, Math.min(500, Number(input.limit) || 100));
  const offset = Math.max(0, Math.min(20_000, Number(input.offset) || 0));
  const f: unknown[][] = [];
  const like = (v: unknown) => `%${str(v, 80).replace(/[%_]/g, " ")}%`;
  if (str(input.include)) f.push(["keyword_data.keyword", "like", like(input.include)]);
  if (str(input.exclude)) f.push(["keyword_data.keyword", "not_like", like(input.exclude)]);
  if (Number(input.min_volume) > 0) f.push(["keyword_data.keyword_info.search_volume", ">=", Number(input.min_volume)]);
  if (Number(input.max_kd) > 0) f.push(["keyword_data.keyword_properties.keyword_difficulty", "<=", Number(input.max_kd)]);
  if (Number(input.max_position) > 0) f.push(["ranked_serp_element.serp_item.rank_group", "<=", Number(input.max_position)]);
  const r = await ctx_dfs(ctx, "/v3/dataforseo_labs/google/ranked_keywords/live", {
    target,
    location_code: loc,
    language_code: lang,
    limit,
    offset,
    order_by: [input.sort === "volume" ? "keyword_data.keyword_info.search_volume,desc" : input.sort === "position" ? "ranked_serp_element.serp_item.rank_group,asc" : "ranked_serp_element.serp_item.etv,desc"],
    filters: allOf(f),
  });
  const rows = items(r.result)
    .map((it: any) => {
      const row = keywordRow(it.keyword_data);
      const s = it.ranked_serp_element?.serp_item ?? it.ranked_serp_element ?? {};
      return row && { ...row, position: num(s.rank_group) ?? num(s.rank_absolute), url: str(s.url, 1000), traffic: num(s.etv) == null ? null : Math.round(s.etv * 10) / 10 };
    })
    .filter(Boolean);
  return { domain: target, market: market({ location_code: loc, language_code: lang }), offset, total: num(r.result?.[0]?.total_count), rows, cost: r.cost, cached: r.cached };
}

// Keywords a competitor ranks for and the site doesn't: the content gap.
export async function keywordGap(ctx: Ctx, input: Record<string, unknown>) {
  const w = ctx.identity.workspace;
  const { loc, lang, project } = marketFor(ctx.store, w, input);
  const target = cleanDomain(input.domain ?? project?.domain);
  const competitor = cleanDomain(input.competitor);
  if (!target || !competitor) throw fail("Give the site's domain and a competitor's domain.", 400);
  if (target === competitor) throw fail("Pick a different competitor.", 400);
  const limit = Math.max(10, Math.min(300, Number(input.limit) || 100));
  const r = await ctx_dfs(ctx, "/v3/dataforseo_labs/google/domain_intersection/live", {
    target1: competitor,
    target2: target,
    intersections: false,
    location_code: loc,
    language_code: lang,
    limit,
    order_by: ["keyword_data.keyword_info.search_volume,desc"],
  });
  const rows = items(r.result)
    .map((it: any) => {
      const row = keywordRow(it.keyword_data);
      const s = it.first_domain_serp_element ?? {};
      return row && { ...row, theirPosition: num(s.rank_group) ?? num(s.rank_absolute), theirUrl: str(s.url, 1000) };
    })
    .filter(Boolean);
  return { domain: target, competitor, market: market({ location_code: loc, language_code: lang }), rows, cost: r.cost, cached: r.cached };
}

// ── Backlinks ────────────────────────────────────────────────────────────────
export async function backlinks(ctx: Ctx, input: Record<string, unknown>) {
  const w = ctx.identity.workspace;
  const project = input.project ? getProject(ctx.store, w, input.project) : undefined;
  const target = cleanDomain(input.target ?? input.domain ?? project?.domain);
  if (!target) throw fail("Give a domain, like example.com.", 400);
  const base = { target, include_subdomains: true, rank_scale: "one_hundred" };
  const yearAgo = new Date(Date.now() - 365 * DAY);
  const [summary, domainsR, linksR, historyR, pagesR, newR] = await Promise.all([
    ctx_dfs(ctx, "/v3/backlinks/summary/live", base),
    ctx_dfs(ctx, "/v3/backlinks/referring_domains/live", { ...base, limit: 50, order_by: ["rank,desc"], exclude_internal_backlinks: true }),
    ctx_dfs(ctx, "/v3/backlinks/backlinks/live", { ...base, limit: 50, mode: "one_per_domain", order_by: ["rank,desc"] }),
    // Month by month for a year: links and referring domains, gained and lost.
    ctx_dfs(ctx, "/v3/backlinks/history/live", { target, date_from: `${yearAgo.getUTCFullYear()}-${String(yearAgo.getUTCMonth() + 1).padStart(2, "0")}-01` }).catch(() => null),
    ctx_dfs(ctx, "/v3/backlinks/domain_pages_summary/live", { ...base, limit: 20, order_by: ["referring_domains,desc"] }).catch(() => null),
    ctx_dfs(ctx, "/v3/backlinks/backlinks/live", { ...base, limit: 20, mode: "as_is", backlinks_status_type: "live", filters: ["is_new", "=", true], order_by: ["first_seen,desc"] }).catch(() => null),
  ]);
  const s = summary.result?.[0] ?? {};
  const attrs = s.referring_links_attributes ?? {};
  return {
    target,
    summary: {
      rank: num(s.rank),
      backlinks: num(s.backlinks),
      referringDomains: num(s.referring_domains),
      referringMainDomains: num(s.referring_main_domains),
      referringIps: num(s.referring_ips),
      brokenBacklinks: num(s.broken_backlinks),
      brokenPages: num(s.broken_pages),
      spamScore: num(s.backlinks_spam_score),
      nofollow: num(attrs.nofollow),
      firstSeen: s.first_seen ?? null,
    },
    domains: items(domainsR.result).map(domainRow),
    domainsTotal: num(domainsR.result?.[0]?.total_count),
    links: items(linksR.result).map(linkRow),
    linksTotal: num(linksR.result?.[0]?.total_count),
    history: historyR ? items(historyR.result).map(historyRow).filter((h: any) => h.date).sort((a: any, b: any) => a.date.localeCompare(b.date)) : [],
    pages: pagesR ? items(pagesR.result).map(pageRow) : [],
    newLinks: newR ? items(newR.result).map(linkRow) : [],
    cost: [summary, domainsR, linksR, historyR, pagesR, newR].reduce((n, r) => n + (r?.cost ?? 0), 0),
    cached: summary.cached && domainsR.cached && linksR.cached,
  };
}

const domainRow = (d: any) => ({ domain: str(d.domain, 200), rank: num(d.rank), backlinks: num(d.backlinks), spamScore: num(d.backlinks_spam_score), firstSeen: d.first_seen ?? null, lost: d.is_lost === true });
const linkRow = (l: any) => ({
  from: str(l.url_from, 1000),
  domain: str(l.domain_from, 200),
  to: str(l.url_to, 1000),
  anchor: str(l.anchor, 200),
  dofollow: !!l.dofollow,
  rank: num(l.rank),
  spamScore: num(l.backlink_spam_score),
  firstSeen: l.first_seen ?? null,
  lastSeen: l.last_seen ?? null,
  lost: l.is_lost === true,
});
const pageRow = (p: any) => ({ url: str(p.page ?? p.url, 1000), rank: num(p.rank), backlinks: num(p.backlinks), referringDomains: num(p.referring_domains), brokenBacklinks: num(p.broken_backlinks) });
const historyRow = (h: any) => ({
  date: h.date ? String(h.date).slice(0, 10) : "",
  backlinks: num(h.backlinks),
  referringDomains: num(h.referring_domains),
  newBacklinks: num(h.new_backlinks),
  lostBacklinks: num(h.lost_backlinks),
  newDomains: num(h.new_referring_domains),
  lostDomains: num(h.lost_referring_domains),
});
// DataForSEO's filter list: [a, "and", b, "and", c].
const allOf = (filters: unknown[][]) => (filters.length ? filters.flatMap((f, i) => (i ? ["and", f] : [f])) : undefined);

// One page of a backlinks list, filtered: every link, new or lost links, referring domains, or the
// site's pages by links.
export const BACKLINK_LISTS = ["backlinks", "new", "lost", "domains", "pages"] as const;
export async function backlinksList(ctx: Ctx, input: Record<string, unknown>) {
  const w = ctx.identity.workspace;
  const project = input.project ? getProject(ctx.store, w, input.project) : undefined;
  const target = cleanDomain(input.target ?? input.domain ?? project?.domain);
  if (!target) throw fail("Give a domain, like example.com.", 400);
  const which = (BACKLINK_LISTS as readonly string[]).includes(str(input.list)) ? str(input.list) : "backlinks";
  const limit = Math.max(10, Math.min(200, Number(input.limit) || 50));
  const offset = Math.max(0, Math.min(10_000, Number(input.offset) || 0));
  const maxSpam = num(Number(input.max_spam ?? input.maxSpam));
  const base = { target, include_subdomains: true, rank_scale: "one_hundred", limit, offset };
  let r: Awaited<ReturnType<typeof ctx_dfs>>;
  let rows: any[];
  if (which === "domains") {
    const f: unknown[][] = [];
    if (maxSpam != null && Number(input.max_spam) >= 0) f.push(["backlinks_spam_score", "<=", maxSpam]);
    r = await ctx_dfs(ctx, "/v3/backlinks/referring_domains/live", { ...base, order_by: ["rank,desc"], exclude_internal_backlinks: true, filters: allOf(f) });
    rows = items(r.result).map(domainRow);
  } else if (which === "pages") {
    r = await ctx_dfs(ctx, "/v3/backlinks/domain_pages_summary/live", { ...base, order_by: ["referring_domains,desc"] });
    rows = items(r.result).map(pageRow);
  } else {
    const f: unknown[][] = [];
    if (input.dofollow === true || input.dofollow === "true") f.push(["dofollow", "=", true]);
    if (maxSpam != null && Number(input.max_spam) >= 0) f.push(["backlink_spam_score", "<=", maxSpam]);
    if (which === "new") f.push(["is_new", "=", true]);
    r = await ctx_dfs(ctx, "/v3/backlinks/backlinks/live", {
      ...base,
      mode: which === "backlinks" && input.mode !== "as_is" ? "one_per_domain" : "as_is",
      backlinks_status_type: which === "lost" ? "lost" : "live",
      order_by: [which === "new" ? "first_seen,desc" : which === "lost" ? "last_seen,desc" : "rank,desc"],
      filters: allOf(f),
    });
    rows = items(r.result).map(linkRow);
  }
  return { target, list: which, offset, total: num(r.result?.[0]?.total_count), rows, cost: r.cost, cached: r.cached };
}

// ── Page speed (Lighthouse) ──────────────────────────────────────────────────
// The scores sit under "categories" wherever this answer puts them; read them where they are.
function findCategories(v: any, depth = 0): any {
  if (!v || typeof v !== "object" || depth > 6) return null;
  if (v.categories && typeof v.categories === "object" && !Array.isArray(v.categories)) return v.categories;
  for (const x of Array.isArray(v) ? v : Object.values(v)) {
    const c = findCategories(x, depth + 1);
    if (c) return c;
  }
  return null;
}
function findAudits(v: any, depth = 0): any {
  if (!v || typeof v !== "object" || depth > 6) return null;
  if (v.audits && typeof v.audits === "object" && !Array.isArray(v.audits)) return v.audits;
  for (const x of Array.isArray(v) ? v : Object.values(v)) {
    const c = findAudits(x, depth + 1);
    if (c) return c;
  }
  return null;
}
export async function pageSpeed(ctx: Ctx, input: Record<string, unknown>) {
  const w = ctx.identity.workspace;
  const project = input.project ? getProject(ctx.store, w, input.project) : undefined;
  let url = str(input.url, 1000) || (project ? `https://${project.domain}/` : "");
  if (!url) throw fail("Give a page address.", 400);
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  const mobile = input.mobile !== false;
  const r = await ctx_dfs(ctx, "/v3/on_page/lighthouse/live/json", { url, for_mobile: mobile, categories: ["performance", "accessibility", "best_practices", "seo"] }, DAY);
  const cats = findCategories(r.result) ?? {};
  const audits = findAudits(r.result) ?? {};
  const score = (k: string) => {
    const c = cats[k] ?? cats[k.replace("_", "-")];
    return num(c?.score) == null ? null : Math.round(c.score * 100);
  };
  const metric = (k: string) => num(audits[k]?.numericValue);
  return {
    url,
    mobile,
    scores: { performance: score("performance"), accessibility: score("accessibility"), bestPractices: score("best_practices"), seo: score("seo") },
    metrics: { lcpMs: metric("largest-contentful-paint"), cls: metric("cumulative-layout-shift"), tbtMs: metric("total-blocking-time"), fcpMs: metric("first-contentful-paint"), speedIndexMs: metric("speed-index") },
    cost: r.cost,
    cached: r.cached,
  };
}

// ── Saved keywords and rank tracking ─────────────────────────────────────────
export function keywords(store: Store, w: string, projectId: unknown, input: { tracked?: unknown; search?: unknown; tag?: unknown } = {}) {
  const p = getProject(store, w, projectId);
  const where = ["project_id=?"];
  const args: any[] = [p.id];
  if (input.tracked === true || input.tracked === "true" || input.tracked === "1") where.push("tracked=1");
  if (str(input.search)) {
    where.push("keyword LIKE ?");
    args.push(`%${str(input.search, 100)}%`);
  }
  if (str(input.tag)) {
    where.push("(',' || tags || ',') LIKE ?");
    args.push(`%,${str(input.tag, 40)},%`);
  }
  const rows = (store.db.prepare(`SELECT * FROM seo_keywords WHERE ${where.join(" AND ")} ORDER BY tracked DESC, coalesce(volume,0) DESC, keyword LIMIT ${MAX_KEYWORDS}`).all(...args) as any[]).map(
    (r) => ({ ...r, tracked: !!r.tracked, trend: parse(r.trend, []), tags: r.tags ? String(r.tags).split(",") : [], change: r.position != null && r.previous != null ? r.previous - r.position : null, m_change: r.m_position != null && r.m_previous != null ? r.m_previous - r.m_position : null }),
  );
  return { project: p.id, keywords: rows, tags: [...new Set(rows.flatMap((r) => r.tags))].sort() };
}

// Saves keywords (with metrics when the caller has them, e.g. from research). Existing ones keep
// their history; given metrics refresh theirs; track=true adds them to rank tracking.
export function saveKeywords(store: Store, i: Identity, projectId: unknown, input: { keywords?: unknown; rows?: unknown; track?: unknown; tags?: unknown }) {
  const w = i.workspace;
  const p = getProject(store, w, projectId);
  const given: Partial<KeywordRow>[] = Array.isArray(input.rows)
    ? (input.rows as any[]).map((r) => (typeof r === "string" ? { keyword: r } : r))
    : list(input.keywords, MAX_KEYWORDS, 120).map((k) => ({ keyword: k }));
  const rows = given.map((r) => ({ ...r, keyword: str(r?.keyword, 120).toLowerCase() })).filter((r) => r.keyword);
  if (!rows.length) throw fail("No keywords given.", 400);
  const have = (store.db.prepare("SELECT count(*) n FROM seo_keywords WHERE project_id=?").get(p.id) as any).n as number;
  const track = input.track === true;
  const tags = list(input.tags, 5, 40).map((t) => t.replace(/,/g, " ")).join(",");
  const t = now();
  const upsert = store.db.prepare(`INSERT INTO seo_keywords(workspace,project_id,keyword,tags,volume,kd,cpc,intent,trend,metrics_at,tracked,added_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(project_id,keyword) DO UPDATE SET volume=coalesce(excluded.volume,volume), kd=coalesce(excluded.kd,kd), cpc=coalesce(excluded.cpc,cpc),
    intent=coalesce(excluded.intent,intent), trend=coalesce(excluded.trend,trend), metrics_at=coalesce(excluded.metrics_at,metrics_at),
    tracked=max(tracked, excluded.tracked), tags=CASE WHEN excluded.tags<>'' THEN excluded.tags ELSE tags END`);
  const exists = store.db.prepare("SELECT 1 FROM seo_keywords WHERE project_id=? AND keyword=?");
  let added = 0,
    updated = 0,
    skipped = 0;
  store.db.exec("BEGIN");
  try {
    for (const r of rows) {
      const known = !!exists.get(p.id, r.keyword);
      if (!known && have + added >= MAX_KEYWORDS) {
        skipped++;
        continue;
      }
      const hasMetrics = r.volume !== undefined || r.kd !== undefined;
      upsert.run(w, p.id, r.keyword, tags, num(r.volume), num(r.kd), num(r.cpc), r.intent ? str(r.intent, 40) : null, Array.isArray(r.trend) ? json(r.trend.slice(-12)) : null, hasMetrics ? t : null, track ? 1 : 0, i.user, t);
      if (known) updated++;
      else added++;
    }
    store.db.exec("COMMIT");
  } catch (e) {
    store.db.exec("ROLLBACK");
    throw e;
  }
  const capped = track ? capTracked(store, p.id) : undefined;
  const note = [skipped ? `A project holds ${MAX_KEYWORDS} keywords; ${skipped} weren't added.` : "", capped ?? ""].filter(Boolean).join(" ");
  return { added, updated, skipped, ...(note ? { note } : {}) };
}
// Returns a note when some keywords couldn't be tracked.
function capTracked(store: Store, projectId: number): string | undefined {
  const n = (store.db.prepare("SELECT count(*) n FROM seo_keywords WHERE project_id=? AND tracked=1").get(projectId) as any).n as number;
  if (n <= MAX_TRACKED) return;
  // Keep the first MAX_TRACKED tracked (oldest first); the rest stay saved but untracked.
  store.db.prepare(`UPDATE seo_keywords SET tracked=0 WHERE project_id=? AND tracked=1 AND id NOT IN (SELECT id FROM seo_keywords WHERE project_id=? AND tracked=1 ORDER BY id LIMIT ${MAX_TRACKED})`).run(projectId, projectId);
  return `Rank tracking covers up to ${MAX_TRACKED} keywords a project; the rest stay saved without tracking.`;
}
const idsOrKeywords = (store: Store, projectId: number, input: { ids?: unknown; keywords?: unknown }) => {
  const ids = (Array.isArray(input.ids) ? input.ids : []).map(Number).filter(Boolean).slice(0, MAX_KEYWORDS);
  const kws = list(input.keywords, MAX_KEYWORDS, 120).map((k) => k.toLowerCase());
  const out = new Set<number>(ids.filter((id) => store.db.prepare("SELECT 1 FROM seo_keywords WHERE id=? AND project_id=?").get(id, projectId)));
  for (const k of kws) {
    const r = store.db.prepare("SELECT id FROM seo_keywords WHERE project_id=? AND keyword=?").get(projectId, k) as any;
    if (r) out.add(r.id);
  }
  return [...out];
};
export function trackKeywords(store: Store, w: string, projectId: unknown, input: { ids?: unknown; keywords?: unknown; on?: unknown }) {
  const p = getProject(store, w, projectId);
  const ids = idsOrKeywords(store, p.id, input);
  if (!ids.length) throw fail("None of those keywords are saved in this project. Save them first.", 404);
  const on = input.on !== false;
  const upd = store.db.prepare("UPDATE seo_keywords SET tracked=? WHERE id=?");
  for (const id of ids) upd.run(on ? 1 : 0, id);
  if (!on) store.db.prepare(`DELETE FROM seo_rank_tasks WHERE keyword_id IN (${ids.map(() => "?").join(",")})`).run(...ids);
  const note = on ? capTracked(store, p.id) : undefined;
  return { changed: ids.length, tracked: on, ...(note ? { note } : {}) };
}
export function removeKeywords(store: Store, w: string, projectId: unknown, input: { ids?: unknown; keywords?: unknown }) {
  const p = getProject(store, w, projectId);
  const ids = idsOrKeywords(store, p.id, input);
  if (!ids.length) return { removed: 0 };
  const q = ids.map(() => "?").join(",");
  store.db.prepare(`DELETE FROM seo_keywords WHERE id IN (${q})`).run(...ids);
  store.db.prepare(`DELETE FROM seo_ranks WHERE keyword_id IN (${q})`).run(...ids);
  store.db.prepare(`DELETE FROM seo_rank_tasks WHERE keyword_id IN (${q})`).run(...ids);
  return { removed: ids.length };
}
// A pasted list, saved with its metrics (one Labs call per 700 keywords).
export async function importKeywords(ctx: Ctx, projectId: unknown, input: { keywords?: unknown; tags?: unknown; track?: unknown }) {
  const p = getProject(ctx.store, ctx.identity.workspace, projectId);
  const all = list(input.keywords, MAX_KEYWORDS, 120).map((k) => k.toLowerCase());
  if (!all.length) throw fail("Paste one or more keywords, one per line.", 400);
  let cost = 0;
  const rows: Partial<KeywordRow>[] = [];
  for (let k = 0; k < all.length; k += 700) {
    const chunk = all.slice(k, k + 700);
    const r = await keywordMetrics(ctx, { project: p.id, keywords: chunk });
    cost += r.cost;
    const found = new Map(r.rows.map((x: KeywordRow) => [x.keyword.toLowerCase(), x]));
    // Keywords without data are saved too, without metrics.
    for (const kw of chunk) rows.push(found.get(kw) ?? { keyword: kw });
  }
  return { ...saveKeywords(ctx.store, ctx.identity, p.id, { rows, tags: input.tags, track: input.track }), cost };
}
const tagList = (v: unknown) => list(v, 10, 40).map((t) => t.replace(/,/g, " ").trim()).filter(Boolean);
// Adds and removes tags on saved keywords.
export function tagKeywords(store: Store, w: string, projectId: unknown, input: { ids?: unknown; keywords?: unknown; add?: unknown; remove?: unknown }) {
  const p = getProject(store, w, projectId);
  const ids = idsOrKeywords(store, p.id, input);
  if (!ids.length) throw fail("None of those keywords are saved in this project.", 404);
  const add = tagList(input.add);
  const remove = new Set(tagList(input.remove));
  if (!add.length && !remove.size) throw fail("Give tags to add or remove.", 400);
  const get = store.db.prepare("SELECT tags FROM seo_keywords WHERE id=?");
  const set = store.db.prepare("UPDATE seo_keywords SET tags=? WHERE id=?");
  for (const id of ids) {
    const have = String((get.get(id) as any)?.tags || "").split(",").filter(Boolean);
    const next = [...new Set([...have.filter((t) => !remove.has(t)), ...add])].slice(0, 10);
    set.run(next.join(","), id);
  }
  return { changed: ids.length };
}
// Renames a tag on every keyword that has it; an empty new name deletes it.
export function renameTag(store: Store, w: string, projectId: unknown, input: { from?: unknown; to?: unknown }) {
  const p = getProject(store, w, projectId);
  const from = str(input.from, 40);
  const to = str(input.to, 40).replace(/,/g, " ").trim();
  if (!from) throw fail("Give the tag to rename.", 400);
  const rows = store.db.prepare("SELECT id, tags FROM seo_keywords WHERE project_id=? AND (',' || tags || ',') LIKE ?").all(p.id, `%,${from},%`) as any[];
  const set = store.db.prepare("UPDATE seo_keywords SET tags=? WHERE id=?");
  for (const r of rows) {
    const next = [...new Set(String(r.tags).split(",").filter(Boolean).map((t) => (t === from ? to : t)).filter(Boolean))];
    set.run(next.join(","), r.id);
  }
  return { changed: rows.length };
}

// What moved: each tracked keyword now against its position about `days` ago, the biggest movers,
// and how the positions spread now and then.
export function rankChanges(store: Store, w: string, projectId: unknown, input: { days?: unknown } = {}) {
  const p = getProject(store, w, projectId);
  const days = [1, 7, 30, 90].includes(Number(input.days)) ? Number(input.days) : 7;
  const cutoff = now() - days * DAY + 3_600_000; // an hour's grace, so yesterday's check counts for 1 day
  const device = devicesOf(p)[0];
  const deviceSql = p.rank_device === "both" ? "AND device=?" : "";
  const thenOf = store.db.prepare(`SELECT position FROM seo_ranks WHERE keyword_id=? AND checked_at<=? ${deviceSql} ORDER BY checked_at DESC LIMIT 1`);
  const kws = store.db.prepare("SELECT id, keyword, position, url, volume, checked_at FROM seo_keywords WHERE project_id=? AND tracked=1 AND checked_at IS NOT NULL").all(p.id) as any[];
  const rows = kws.map((k) => {
    const t = (p.rank_device === "both" ? thenOf.get(k.id, cutoff, device) : thenOf.get(k.id, cutoff)) as any;
    const before = t === undefined ? undefined : (t.position as number | null);
    const change = before === undefined ? null : before != null && k.position != null ? before - k.position : null;
    return { id: k.id, keyword: k.keyword, volume: k.volume, url: k.url, now: k.position as number | null, then: before ?? null, compared: before !== undefined, change };
  });
  const compared = rows.filter((r) => r.compared);
  const bucket = (pos: number | null) => (pos == null ? "none" : pos <= 3 ? "1-3" : pos <= 10 ? "4-10" : pos <= 20 ? "11-20" : pos <= 50 ? "21-50" : "51-100");
  const spread = (pick: (r: (typeof rows)[number]) => number | null, from: typeof rows) => {
    const out: Record<string, number> = { "1-3": 0, "4-10": 0, "11-20": 0, "21-50": 0, "51-100": 0, none: 0 };
    for (const r of from) out[bucket(pick(r))]++;
    return out;
  };
  return {
    project: p.id,
    days,
    compared: compared.length,
    improved: compared.filter((r) => (r.change ?? 0) > 0 || (r.then == null && r.now != null)).length,
    declined: compared.filter((r) => (r.change ?? 0) < 0 || (r.then != null && r.now == null)).length,
    gained: compared.filter((r) => r.then == null && r.now != null).map((r) => ({ id: r.id, keyword: r.keyword, now: r.now })),
    lost: compared.filter((r) => r.then != null && r.now == null).map((r) => ({ id: r.id, keyword: r.keyword, then: r.then })),
    up: compared.filter((r) => (r.change ?? 0) > 0).sort((a, b) => b.change! - a.change!).slice(0, 10),
    down: compared.filter((r) => (r.change ?? 0) < 0).sort((a, b) => a.change! - b.change!).slice(0, 10),
    // Where each keyword is now, best first: what there is to say before there is anything to compare.
    positions: [...rows].sort((a, b) => (a.now ?? 999) - (b.now ?? 999)).slice(0, 30).map((r) => ({ keyword: r.keyword, now: r.now })),
    distribution: { now: spread((r) => r.now, rows), then: spread((r) => r.then, compared) },
  };
}

// Fresh volume / difficulty / CPC for every saved keyword of a project, in one Labs call per 700.
export async function refreshMetrics(ctx: Ctx, projectId: unknown) {
  const w = ctx.identity.workspace;
  const p = getProject(ctx.store, w, projectId);
  const all = (ctx.store.db.prepare("SELECT keyword FROM seo_keywords WHERE project_id=?").all(p.id) as any[]).map((r) => r.keyword as string);
  if (!all.length) throw fail("No saved keywords yet.", 400);
  let cost = 0,
    updated = 0;
  for (let k = 0; k < all.length; k += 700) {
    const r = await keywordMetrics(ctx, { project: p.id, keywords: all.slice(k, k + 700) });
    cost += r.cost;
    updated += saveKeywords(ctx.store, ctx.identity, p.id, { rows: r.rows }).updated;
  }
  return { updated, cost };
}

export function rankHistory(store: Store, w: string, projectId: unknown, keywordId?: unknown, days = 90) {
  const p = getProject(store, w, projectId);
  const since = now() - Math.min(365, Math.max(7, days)) * DAY;
  if (keywordId) {
    const k = store.db.prepare("SELECT id, keyword, position, url FROM seo_keywords WHERE id=? AND project_id=?").get(Number(keywordId) || 0, p.id) as any;
    if (!k) throw fail("No such keyword.", 404);
    const points = (store.db.prepare("SELECT position, url, features, device, checked_at FROM seo_ranks WHERE keyword_id=? AND checked_at>=? ORDER BY checked_at").all(k.id, since) as any[]).map((r) => ({
      ...r,
      features: parse(r.features, []),
    }));
    return { project: p.id, keyword: k, points };
  }
  // Visibility over time: for each day, how many tracked keywords sat in the top 3 / 10 / results,
  // counting each keyword's last check that day.
  const days_ = store.db
    .prepare(
      `SELECT day, count(*) checked, sum(CASE WHEN position BETWEEN 1 AND 3 THEN 1 ELSE 0 END) top3,
      sum(CASE WHEN position BETWEEN 1 AND 10 THEN 1 ELSE 0 END) top10, sum(CASE WHEN position IS NOT NULL THEN 1 ELSE 0 END) ranked, avg(position) avg
      FROM (SELECT keyword_id, date(checked_at/1000,'unixepoch') day, position, max(checked_at) FROM seo_ranks WHERE project_id=? AND checked_at>=? ${p.rank_device === "both" ? "AND device='desktop'" : ""} GROUP BY keyword_id, day)
      GROUP BY day ORDER BY day`,
    )
    .all(p.id, since) as any[];
  const pending = (store.db.prepare("SELECT count(*) n FROM seo_rank_tasks WHERE project_id=?").get(p.id) as any).n;
  return { project: p.id, days: days_.map((d) => ({ ...d, avg: d.avg == null ? null : Math.round(d.avg * 10) / 10 })), pending };
}

// What a rank check of every tracked keyword is likely to cost: through Instant its price per
// check, on the workspace's own DataForSEO account the standard-queue list price.
export function rankEstimate(store: Store, p: Project) {
  const n = (store.db.prepare("SELECT count(*) n FROM seo_keywords WHERE project_id=? AND tracked=1").get(p.id) as any).n as number;
  const each = source(store, p.workspace).via === "instant" ? (instantPrice(store, "/v3/serp/google/organic/live/advanced") ?? PRICE.serpLivePage) : Math.ceil(p.rank_depth / 10) * PRICE.serpQueuedPage;
  return { keywords: n, usd: round4(n * each * devicesOf(p).length) };
}

// ── AI visibility prompts ────────────────────────────────────────────────────
export function prompts(store: Store, w: string, projectId: unknown) {
  const p = getProject(store, w, projectId);
  return { project: p.id, prompts: store.db.prepare("SELECT id, prompt, created_at FROM seo_prompts WHERE project_id=? ORDER BY id").all(p.id) };
}
export function addPrompts(store: Store, w: string, projectId: unknown, input: { prompts?: unknown }) {
  const p = getProject(store, w, projectId);
  const given = list(input.prompts, MAX_PROMPTS, 400);
  if (!given.length) throw fail("Give one or more prompts, the questions people ask AI assistants.", 400);
  const have = (store.db.prepare("SELECT count(*) n FROM seo_prompts WHERE project_id=?").get(p.id) as any).n as number;
  const ins = store.db.prepare("INSERT OR IGNORE INTO seo_prompts(workspace,project_id,prompt,created_at) VALUES(?,?,?,?)");
  let added = 0;
  for (const q of given) {
    if (have + added >= MAX_PROMPTS) break;
    added += Number(ins.run(w, p.id, q, now()).changes);
  }
  return { added, ...(have + added >= MAX_PROMPTS ? { note: `A project holds ${MAX_PROMPTS} prompts.` } : {}) };
}
export function removePrompts(store: Store, w: string, projectId: unknown, input: { ids?: unknown }) {
  const p = getProject(store, w, projectId);
  const ids = (Array.isArray(input.ids) ? input.ids : [input.ids]).map(Number).filter(Boolean);
  if (!ids.length) return { removed: 0 };
  const r = store.db.prepare(`DELETE FROM seo_prompts WHERE project_id=? AND id IN (${ids.map(() => "?").join(",")})`).run(p.id, ...ids);
  return { removed: Number(r.changes) };
}
export function aiEstimate(store: Store, p: Project, engines: Engine[] = p.ai_engines) {
  const n = (store.db.prepare("SELECT count(*) n FROM seo_prompts WHERE project_id=?").get(p.id) as any).n as number;
  const instant = source(store, p.workspace).via === "instant";
  const each = (e: Engine) => (instant ? instantPrice(store, PATHS[e]) : undefined) ?? PRICE.aiAnswer[e] ?? 0.004;
  return { prompts: n, engines: engines.length, usd: round4(n * engines.reduce((s, e) => s + each(e), 0)) };
}

// One Lighthouse test (audits test their top pages with it).
export function lighthouseEach(store: Store, w: string) {
  return (source(store, w).via === "instant" ? instantPrice(store, "/v3/on_page/lighthouse/live/json") : undefined) ?? 0.00425;
}

export const meta = () => ({
  locations: LOCATIONS,
  languages: LANGUAGES,
  engines: ENGINES.map((id) => ({ id, name: ENGINE_NAMES[id] })),
  limits: { projects: MAX_PROJECTS, keywords: MAX_KEYWORDS, tracked: MAX_TRACKED, prompts: MAX_PROMPTS },
});
