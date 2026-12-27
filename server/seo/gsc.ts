// Search Console in SEO: the project's real Google search performance, from the workspace's Google
// Search Console connection (Connections → Google Search Console, the same one agents use). Free:
// Google doesn't charge for it. What it adds to SEO:
//  - clicks, impressions, CTR and position against the period before;
//  - "striking distance": queries already on page 1–2 (positions 5–20) with real impressions, the
//    cheapest wins;
//  - what moved: queries that gained or lost the most clicks;
//  - top queries and pages, branded vs non-branded;
// It calls Google only through that connection (apiCall, as agents do), never on its own.
// and any query can be saved and tracked in rank tracking from there.
import type { Store, Row } from "../store.js";
import { apiCall } from "../apis.js";
import { cleanDomain, fail, type Ctx } from "./dfs.js";
import { getProject } from "./service.js";
import { brandNames } from "./engine.js";

const PROVIDER = "google-search-console";
export const GSC_CONNECT = "/#social=google-search-console";

export function gscSites(store: Store, w: string) {
  return store
    .list(w, "apis")
    .filter((r) => r.channel?.provider === PROVIDER)
    .map((r) => ({ id: r.id as string, site: String(r.channel.accountId), ok: !r.channel.error && r.enabled !== false }));
}
// The property for a project: the one chosen, else the one matching its domain (a Domain property
// first, then the https, www and http prefixes).
function siteFor(store: Store, w: string, domain: string, chosen: string | null) {
  const sites = gscSites(store, w).filter((s) => s.ok);
  if (chosen) return sites.find((s) => s.site === chosen);
  const d = cleanDomain(domain);
  const want = [`sc-domain:${d}`, `https://${d}/`, `https://www.${d}/`, `http://${d}/`, `http://www.${d}/`];
  for (const w_ of want) {
    const hit = sites.find((s) => s.site === w_);
    if (hit) return hit;
  }
  return sites.find((s) => cleanDomain(s.site.replace(/^sc-domain:/, "")) === d);
}

type Query = { startDate: string; endDate: string; dimensions?: string[]; rowLimit?: number; dimensionFilterGroups?: unknown[]; type?: string };
type GscRow = { keys?: string[]; clicks: number; impressions: number; ctr: number; position: number };
async function run(store: Store, w: string, api: Row, site: string, body: Query): Promise<GscRow[]> {
  // Through the connection, the same way agents call it (orbytlink__api_request): the gateway adds
  // and renews the Google sign-in; SEO never holds the token.
  const r = await apiCall(store, w, api, { method: "POST", path: `/sites/${encodeURIComponent(site)}/searchAnalytics/query`, body });
  const json: any = typeof r.body === "string" ? (() => { try { return JSON.parse(r.body as string); } catch { return {}; } })() : r.body;
  if (r.status === 401) throw fail(`${api.name} needs to be reconnected: Connections → Google Search Console.`, 412);
  if (r.status === 403) throw fail(`This Google account can't read ${site} in Search Console.`, 403);
  if (!r.ok) throw fail(`Search Console answered HTTP ${r.status}: ${String(json?.error?.message ?? "").slice(0, 200)}`, 502);
  return Array.isArray(json?.rows) ? json.rows : [];
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const r1 = (v: number) => Math.round(v * 10) / 10;
const pct = (v: number) => Math.round(v * 1000) / 10;
const cache = new Map<string, { at: number; value: unknown }>();

export async function searchPerformance(ctx: Ctx, projectId: unknown, input: Record<string, unknown> = {}) {
  const { store, identity } = ctx;
  const w = identity.workspace;
  const p = getProject(store, w, projectId);
  const sites = gscSites(store, w);
  const site = siteFor(store, w, p.domain, p.gsc_site);
  if (!site)
    return {
      connected: false,
      sites: sites.map((s) => s.site),
      chosen: p.gsc_site,
      connect: GSC_CONNECT,
      hint: sites.length
        ? `None of the connected Search Console properties is ${p.domain}. Pick one, or connect the Google account that owns it.`
        : "Connect Google Search Console to see the searches that bring people to the site: Connections → Google Search Console.",
    };
  const api = store.get(w, "apis", site.id);
  const days = [7, 28, 90].includes(Number(input.days)) ? Number(input.days) : 28;
  const device = ["desktop", "mobile", "tablet"].includes(String(input.device)) ? String(input.device).toUpperCase() : "";
  const country = /^[a-z]{3}$/i.test(String(input.country ?? "")) ? String(input.country).toLowerCase() : "";
  const key = `${w}|${site.site}|${days}|${device}|${country}`;
  const hit = cache.get(key);
  if (hit && hit.at > Date.now() - 3_600_000 && input.fresh !== true) return hit.value;

  // Search Console's data lags 2-3 days: the period ends three days ago.
  const end = Date.now() - 3 * 86_400_000;
  const cur = { startDate: day(end - (days - 1) * 86_400_000), endDate: day(end) };
  const prev = { startDate: day(end - (2 * days - 1) * 86_400_000), endDate: day(end - days * 86_400_000) };
  const filters = [...(device ? [{ dimension: "device", expression: device }] : []), ...(country ? [{ dimension: "country", expression: country }] : [])];
  const groups = filters.length ? [{ filters }] : undefined;
  const q = (period: typeof cur, dimensions: string[], rowLimit = 1000) => run(store, w, api, site.site, { ...period, dimensions, rowLimit, dimensionFilterGroups: groups });
  const [totNow, totThen, byDate, queries, queriesThen, pages] = await Promise.all([q(cur, []), q(prev, []), q(cur, ["date"]), q(cur, ["query"], 2000), q(prev, ["query"], 2000), q(cur, ["page"], 200)]);

  const total = (rows: GscRow[]) => {
    const t = rows[0];
    return t ? { clicks: t.clicks, impressions: t.impressions, ctr: pct(t.ctr), position: r1(t.position) } : { clicks: 0, impressions: 0, ctr: 0, position: null };
  };
  const saved = new Map((store.db.prepare("SELECT keyword, tracked FROM seo_keywords WHERE project_id=?").all(p.id) as any[]).map((r) => [String(r.keyword), !!r.tracked]));
  // A query names the brand when it has the name as whole words ("bean there coffee"), or run
  // together for a name of several words ("beanthere"): "coffee beans" doesn't name "bean".
  const names = brandNames(p.domain, p.brands).map((n) => n.toLowerCase());
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const words = names.map((n) => new RegExp(`(^|[^\\p{L}\\p{N}])${esc(n)}($|[^\\p{L}\\p{N}])`, "iu"));
  const joined = names.filter((n) => /[\s.-]/.test(n)).map((n) => n.replace(/[\s.-]+/g, ""));
  const branded = (query: string) => words.some((r) => r.test(query)) || joined.some((j) => j.length >= 6 && query.replace(/\s+/g, "").includes(j));
  const row = (r: GscRow) => {
    const query = String(r.keys?.[0] ?? "");
    return { query, clicks: r.clicks, impressions: r.impressions, ctr: pct(r.ctr), position: r1(r.position), branded: branded(query), saved: saved.has(query), tracked: saved.get(query) ?? false };
  };
  const now = queries.map(row);
  const before = new Map(queriesThen.map((r) => [String(r.keys?.[0] ?? ""), r]));
  const moved = now
    .map((r) => {
      const b = before.get(r.query);
      return { ...r, clicksBefore: b?.clicks ?? 0, positionBefore: b ? r1(b.position) : null, change: r.clicks - (b?.clicks ?? 0) };
    })
    .filter((r) => r.change !== 0);
  // Gone entirely: clicks before, none now.
  const nowSet = new Set(now.map((r) => r.query));
  const vanished = queriesThen
    .filter((r) => !nowSet.has(String(r.keys?.[0])) && r.clicks > 0)
    .map((r) => ({ ...row(r), clicks: 0, impressions: 0, clicksBefore: r.clicks, positionBefore: r1(r.position), change: -r.clicks }));
  const brandedClicks = now.filter((r) => r.branded).reduce((s, r) => s + r.clicks, 0);
  const value = {
    connected: true,
    site: site.site,
    sites: sites.map((s) => s.site),
    chosen: p.gsc_site,
    days,
    period: cur,
    previous: prev,
    totals: { now: total(totNow), then: total(totThen) },
    daily: byDate.map((r) => ({ date: String(r.keys?.[0]), clicks: r.clicks, impressions: r.impressions, position: r1(r.position) })),
    // Page 1–2 already, with people seeing it: a little work moves these onto page 1 or up it.
    striking: now
      .filter((r) => r.position >= 4.5 && r.position <= 20.5 && r.impressions >= 10 && !r.branded)
      .sort((a, b) => b.impressions - a.impressions)
      .slice(0, 100),
    gainers: moved.filter((r) => r.change > 0).sort((a, b) => b.change - a.change).slice(0, 25),
    losers: [...moved.filter((r) => r.change < 0), ...vanished].sort((a, b) => a.change - b.change).slice(0, 25),
    queries: now.slice(0, 500),
    pages: pages.map((r) => ({ page: String(r.keys?.[0] ?? ""), clicks: r.clicks, impressions: r.impressions, ctr: pct(r.ctr), position: r1(r.position) })),
    branded: { clicks: brandedClicks, share: now.length ? Math.round((brandedClicks / Math.max(1, now.reduce((s, r) => s + r.clicks, 0))) * 100) : 0 },
  };
  cache.set(key, { at: Date.now(), value });
  return value;
}
