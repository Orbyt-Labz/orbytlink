import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const dns = vi.hoisted(() => ({ map: {} as Record<string, string> }));
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async (host: string) => [{ address: dns.map[host] ?? "93.184.216.34", family: 4 }]) }));
import { Store } from "../server/store";
import { createApp } from "../server/app";
import type { ServiceAdapters } from "../server/adapters";
import { collectRanks, processAi, processLiveRanks, brandNames, mentions, answerOf, rankIn } from "../server/seo/engine";
import { syncCatalog, resetBreakers } from "../server/instant";
import { setSources, sources } from "../server/instant/sources";
import type { Route, Upstream } from "../server/instant/upstream";
import { aiSummary, grantCredits } from "../server/ai";
import { checkHtml, robotsGroups, runAudit } from "../server/seo/crawl";
import { callSeoTool, seoTools } from "../server/seo/tools";
import { inject } from "./inject";

// ── SEO on a stand-in DataForSEO connection ──────────────────────────────────
// The fake answers like DataForSEO's v3 MCP server: one api_request tool, the API's JSON as text.
type Call = { path: string; method: string; data: any; secret?: string; limit?: number };
let store: Store, app: ReturnType<typeof createApp>["app"], calls: Call[], replies: Record<string, (data: any, path: string) => any>;
const env = (result: any[], cost = 0.01, extra: Record<string, unknown> = {}) => ({
  status_code: 20000,
  status_message: "Ok.",
  cost,
  tasks: [{ id: "task-1", status_code: 20000, status_message: "Ok.", cost, result, ...extra }],
});
const kw = (keyword: string, volume: number, kd = 30) => ({
  keyword,
  keyword_info: { search_volume: volume, cpc: 1.5, competition_level: "MEDIUM", monthly_searches: [{ year: 2026, month: 11, search_volume: volume + 1 }, { year: 2026, month: 10, search_volume: volume }] },
  keyword_properties: { keyword_difficulty: kd },
  search_intent_info: { main_intent: "commercial" },
});
const services: ServiceAdapters = {
  async test() {
    return { protocol: "mcp", tools: [] } as any;
  },
  async call(_c, tool, args: any, secret, opts) {
    expect(tool).toBe("api_request");
    calls.push({ path: args.path, method: args.method, data: args.data, secret, limit: opts?.resultLimit });
    const route = Object.keys(replies).find((p) => args.path.startsWith(p));
    if (!route) return { content: [{ type: "text", text: JSON.stringify({ status_code: 40400, status_message: "Not Found." }) }], isError: true };
    const body = replies[route](args.data, args.path);
    return { content: [{ type: "text", text: "Warning: something DataForSEO wants to say" }, { type: "text", text: JSON.stringify(body) }] };
  },
};
const as = (cookie: string) => (url: string, body?: unknown, method = body !== undefined ? "POST" : "GET") => inject(app, { url, body, method, headers: { Cookie: cookie } });
async function signUp(name: string, email: string) {
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name, email, password: "Correct-horse-ship-2026" } });
  return as(String(r.headers["set-cookie"]).split(";")[0]);
}
function connectDataForSeo(w: string, tools = [{ name: "api_request", inputSchema: { type: "object" } }]) {
  store.put(w, "connections", {
    id: "dfs1",
    name: "DataForSEO",
    kind: "mcp",
    protocol: "mcp",
    endpoint: "https://mcp.dataforseo.com/v3/mcp",
    auth: "oauth",
    enabled: true,
    status: "Connected",
    tools,
    oauthState: { connected: true },
  });
  store.secret(w, "dfs1:oauth-access", "dfs-token");
}
async function setup() {
  const ann = await signUp("Ann", "ann@example.invalid");
  const w = (await ann("/api/state")).data.identity.workspace as string;
  const seo = (action: string, body: Record<string, unknown> = {}) => ann(`/api/seo/do/${action}`, body);
  return { ann, w, seo };
}

beforeEach(() => {
  process.env.OUTBOUND_HOSTS = "*";
  dns.map = {};
  store = new Store(":memory:");
  app = createApp(store, services).app;
  calls = [];
  replies = {
    "/v3/dataforseo_labs/google/keyword_ideas/live": () => env([{ items: [kw("coffee beans", 5000, 45), kw("espresso beans", 2400, 38), kw("coffee beans", 5000)] }], 0.0123),
    "/v3/dataforseo_labs/google/keyword_overview/live": (d) => env([{ items: d[0].keywords.slice(0, 1).map((k: string) => kw(k, 999, 12)) }], 0.011),
    "/v3/serp/google/organic/task_post": (d) => ({
      status_code: 20000,
      cost: 0.0006 * d.length,
      tasks: d.map((t: any, i: number) => ({ id: `rank-${t.tag}-${i}`, status_code: 20100, status_message: "Task Created.", cost: 0.0006, data: { ...t }, result: null })),
    }),
    "/v3/serp/google/organic/tasks_ready": () => env(calls.filter((c) => c.path.endsWith("task_post")).flatMap((c) => c.data.map((t: any, i: number) => ({ id: `rank-${t.tag}-${i}` }))), 0),
    "/v3/serp/google/organic/task_get/advanced/": () =>
      env([{ item_types: ["organic", "people_also_ask"], items: [{ type: "organic", rank_group: 1, domain: "rival.example", url: "https://rival.example/" }, { type: "people_also_ask" }, { type: "organic", rank_group: 4, domain: "www.bean.example", url: "https://www.bean.example/beans" }] }], 0),
    "/v3/serp/google/organic/live/advanced": (d) =>
      d[0].load_async_ai_overview
        ? env([{ items: [{ type: "ai_overview", markdown: "Rival Roasters and Acme are popular. See [guide](https://rival.example/guide).", references: [{ url: "https://news.example/a", title: "News" }] }] }], 0.004)
        : env([{ se_results_count: 1000, item_types: ["organic"], items: [{ type: "organic", rank_group: 1, domain: "bean.example", url: "https://bean.example/", title: "Bean There" }] }], 0.002),
    "/v3/ai_optimization/chat_gpt/llm_scraper/live/advanced": () => env([{ markdown: "For beans try **Bean There** (beanthere.example is unrelated) or Rival Roasters.", sources: [{ url: "https://bean.example/guide", title: "Guide" }] }], 0.004),
    "/v3/dataforseo_labs/google/domain_rank_overview/live": () => env([{ items: [{ metrics: { organic: { count: 1200, etv: 3456.7, estimated_paid_traffic_cost: 999.4, pos_1: 10, pos_2_3: 20, pos_4_10: 70, pos_11_20: 100, is_new: 5, is_lost: 2 } } }] }]),
    "/v3/dataforseo_labs/google/ranked_keywords/live": () => env([{ total_count: 1200, items: [{ keyword_data: kw("bean there coffee", 800), ranked_serp_element: { serp_item: { rank_group: 2, url: "https://bean.example/", etv: 120.55 } } }] }]),
    "/v3/dataforseo_labs/google/competitors_domain/live": () => env([{ items: [{ domain: "bean.example", intersections: 999 }, { domain: "rival.example", intersections: 340, avg_position: 7.34, full_domain_metrics: { organic: { count: 5000, etv: 12000.4 } } }] }]),
    "/v3/dataforseo_labs/google/relevant_pages/live": () => env([{ items: [{ page_address: "https://bean.example/beans", metrics: { organic: { count: 300, etv: 900.2 } } }] }]),
    "/v3/dataforseo_labs/google/domain_intersection/live": () => env([{ items: [{ keyword_data: kw("cold brew beans", 1300), first_domain_serp_element: { rank_group: 3, url: "https://rival.example/cold-brew" }, second_domain_serp_element: null }] }]),
    "/v3/backlinks/summary/live": () => env([{ rank: 41, backlinks: 5400, referring_domains: 320, referring_main_domains: 300, broken_backlinks: 12, backlinks_spam_score: 3, referring_links_attributes: { nofollow: 800 } }], 0.02),
    "/v3/backlinks/referring_domains/live": () => env([{ items: [{ domain: "blog.example", rank: 55, backlinks: 12, backlinks_spam_score: 1 }] }], 0.02),
    "/v3/backlinks/backlinks/live": () => env([{ items: [{ url_from: "https://blog.example/post", domain_from: "blog.example", url_to: "https://bean.example/", anchor: "great beans", dofollow: true, rank: 30 }] }], 0.02),
  };
});
const originalSources = sources();
afterEach(() => {
  vi.unstubAllGlobals();
  setSources(originalSources);
});

describe("connection", () => {
  it("with no Instant on the server, asks for a DataForSEO connection, and spots one on DataForSEO's old server", async () => {
    const { w, ann, seo } = await setup();
    const base = (await ann("/api/seo")).data;
    expect(base.dataforseo).toMatchObject({ ready: false, via: "none" });
    expect(base.dataforseo.hint).toMatch(/Catalog → DataForSEO/);
    const p = (await seo("create_project", { domain: "https://www.Bean.example/shop" })).data.project;
    expect(p).toMatchObject({ domain: "bean.example", name: "bean.example", location_code: 2840, language_code: "en" });
    const r = await seo("keyword_research", { project: p.id, seeds: ["coffee beans"] });
    expect(r.status).toBe(412);
    expect(r.data.error).toMatch(/own DataForSEO account/);
    connectDataForSeo(w, [{ name: "serp_organic_live_advanced", inputSchema: { type: "object" } }]);
    expect((await ann("/api/seo")).data.dataforseo.hint).toMatch(/old MCP server/);
    expect(calls).toEqual([]);
  });

  // Instant: DataForSEO's endpoints in OrbytLink's catalog, paid from the workspace's credit.
  const dfsRoute = (path: string, costUsd: number): Route => ({
    upstream: "a",
    ref: path,
    key: `dataforseo:POST ${path}`,
    provider: "DataForSEO",
    name: path,
    summary: "",
    job: "",
    group: { slug: "web", label: "Open web & SEO data", category: "SEO/AEO", summary: "" },
    method: "POST",
    path,
    best: false,
    costUsd,
    costType: "per_call",
    unit: "call",
    per: 1,
    input: null,
    example: null,
    reliability: null,
    docs: "",
  });
  function instant() {
    const sent: { path: string; body: any }[] = [];
    const routes = [dfsRoute("/dataforseo_labs/google/keyword_ideas/live", 0.0101), dfsRoute("/serp/google/organic/live/advanced", 0.002)];
    const a: Upstream = {
      id: "a",
      configured: () => true,
      catalog: async () => routes,
      call: async (r, input) => {
        const path = r.path ?? "";
        sent.push({ path, body: input.body });
        return { status: 200, text: "", json: replies[`/v3${path}`](input.body, path), costMicro: Math.round((r.costUsd ?? 0) * 1e6) };
      },
    };
    setSources([a]);
    return sent;
  }

  it("uses Instant by default, paid from the workspace's credit, and the workspace's own connection once it has one", async () => {
    resetBreakers();
    const sent = instant();
    await syncCatalog(store);
    const { w, ann, seo } = await setup();
    expect((await ann("/api/seo")).data.dataforseo).toEqual({ ready: true, via: "instant" });
    const p = (await seo("create_project", { domain: "bean.example" })).data.project;
    // No credit: refused before anything is asked.
    const broke = await seo("keyword_research", { project: p.id, seeds: ["coffee beans"] });
    expect(broke.status).toBe(402);
    expect(sent).toEqual([]);
    // Jobs that run in the background are refused up front too, with no job left behind.
    await seo("save_keywords", { project: p.id, keywords: ["coffee beans"], track: true });
    await seo("add_prompts", { project: p.id, prompts: ["best coffee beans"] });
    const grid = (await seo("create_grid", { project: p.id, keyword: "coffee shop", business: "Bean There", lat: 30.27, lng: -97.74, size: 3 })).data.grid;
    for (const [action, body] of [["check_rankings", {}], ["run_ai_visibility", {}], ["scan_grid", { grid: grid.id }], ["start_audit", { lighthouse: 5 }]] as const) {
      const r = await seo(action, { project: p.id, ...body });
      expect([action, r.status]).toEqual([action, 402]);
      expect(r.data.error).toMatch(/Not enough credit/);
    }
    expect(store.db.prepare("SELECT (SELECT count(*) FROM seo_local_scans) + (SELECT count(*) FROM seo_ai_runs) + (SELECT count(*) FROM seo_audits) + (SELECT count(*) FROM seo_rank_tasks) n").get()).toEqual({ n: 0 });
    await seo("delete_grid", { grid: grid.id });
    await seo("remove_prompts", { project: p.id, ids: (await seo("prompts", { project: p.id })).data.prompts.map((x: any) => x.id) });
    await seo("remove_keywords", { project: p.id, keywords: ["coffee beans"] });
    grantCredits(store, w, 1_000_000, "test");
    const r = (await seo("keyword_research", { project: p.id, seeds: ["coffee beans"] })).data;
    expect(r.rows.map((x: any) => x.keyword)).toEqual(["coffee beans", "espresso beans"]);
    expect(r.cost).toBe(0.0101); // the Instant price: at cost
    expect(sent[0]).toMatchObject({ path: "/dataforseo_labs/google/keyword_ideas/live", body: [{ keywords: ["coffee beans"], location_code: 2840 }] });
    expect(aiSummary(store, w).balance).toBe(1_000_000 - Math.round(r.cost * 1e6));
    expect((await seo("spend")).data.month).toBe(r.cost);
    // An endpoint Instant doesn't serve asks for the workspace's own account.
    expect((await seo("backlinks", { project: p.id, target: "bean.example" })).data.error).toMatch(/own DataForSEO account/);

    // Rank checks: no queue on Instant, so each keyword is asked live in the background.
    await seo("save_keywords", { project: p.id, keywords: ["coffee beans", "bean there"], track: true });
    const before = (await seo("get_project", { project: p.id })).data.rankCheck;
    expect(before.usd).toBe(0.004);
    const c = (await seo("check_rankings", { project: p.id })).data;
    expect(c.posted).toBe(2);
    await processLiveRanks(store, services);
    const kws = (await seo("keywords", { project: p.id })).data.keywords;
    expect(kws.map((k: any) => k.position)).toEqual([1, 1]);
    expect(sent.filter((x) => x.path.includes("organic")).map((x) => x.body[0].depth)).toEqual([30, 30]);
    expect(calls).toEqual([]);

    // The workspace connects its own DataForSEO account: SEO moves to it.
    connectDataForSeo(w);
    expect((await ann("/api/seo")).data.dataforseo).toMatchObject({ ready: true, via: "own", name: "DataForSEO" });
    await seo("keyword_research", { project: p.id, seeds: ["green beans"] });
    expect(calls.map((x) => x.path)).toEqual(["/v3/dataforseo_labs/google/keyword_ideas/live"]);
  });
});

describe("research", () => {
  it("runs keyword research on the workspace's connection, records the cost and reuses the answer", async () => {
    const { w, seo } = await setup();
    connectDataForSeo(w);
    const p = (await seo("create_project", { name: "Bean", domain: "bean.example", location: 2826, competitors: ["rival.example", "bean.example"] })).data.project;
    expect(p.competitors).toEqual(["rival.example"]);
    const r = (await seo("keyword_research", { project: p.id, seeds: ["Coffee Beans"] })).data;
    expect(r.cached).toBe(false);
    expect(r.cost).toBe(0.0123);
    expect(r.market.label).toBe("United Kingdom · English");
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toEqual({ keyword: "coffee beans", volume: 5000, kd: 45, cpc: 1.5, competition: "MEDIUM", intent: "commercial", trend: [5000, 5001] });
    // The connection's own token, the full answer, the project's market.
    expect(calls[0]).toMatchObject({ path: "/v3/dataforseo_labs/google/keyword_ideas/live", method: "POST", secret: "dfs-token" });
    expect(calls[0].limit).toBeGreaterThan(1_000_000);
    expect(calls[0].data[0]).toMatchObject({ keywords: ["coffee beans"], location_code: 2826, language_code: "en" });
    // Asking again is free; spend counts the first call once.
    const again = (await seo("keyword_research", { project: p.id, seeds: ["coffee beans"] })).data;
    expect(again).toMatchObject({ cached: true, cost: 0 });
    expect(calls).toHaveLength(1);
    expect((await seo("spend")).data).toMatchObject({ month: 0.0123, recent: [{ path: "/v3/dataforseo_labs/google/keyword_ideas/live", cost: 0.0123 }] });
    // The call shows in the workspace's activity like any agent's.
    expect(store.list(w, "calls").some((c) => c.connection === "DataForSEO" && c.tool === "api_request")).toBe(true);
  });

  it("explains DataForSEO's refusals in plain words", async () => {
    const { w, seo } = await setup();
    connectDataForSeo(w);
    replies["/v3/dataforseo_labs/google/keyword_ideas/live"] = () => ({ status_code: 40200, status_message: "Payment Required.", cost: 0, tasks: [] });
    const r = await seo("keyword_research", { seeds: ["coffee"] });
    expect(r.status).toBe(402);
    expect(r.data.error).toMatch(/out of balance/);
    replies["/v3/backlinks/summary/live"] = () => env([], 0, { status_code: 40204, status_message: "Access denied. Visit Plans and Subscriptions to activate your subscription and get access to this API" });
    const b = await seo("backlinks", { target: "bean.example" });
    expect(b.data.error).toMatch(/turned on in your DataForSEO plan/);
  });

  it("reads Google results, a domain, the keyword gap and backlinks", async () => {
    const { w, seo } = await setup();
    connectDataForSeo(w);
    const p = (await seo("create_project", { domain: "bean.example" })).data.project;
    const s = (await seo("serp", { project: p.id, keyword: "coffee beans" })).data;
    expect(s).toMatchObject({ position: 1, total: 1000, features: ["organic"], rows: [{ rank: 1, domain: "bean.example", title: "Bean There" }] });
    const d = (await seo("domain_overview", { project: p.id })).data;
    expect(d.metrics).toMatchObject({ keywords: 1200, traffic: 3457, trafficValue: 999, top3: 30, top10: 100, top20: 200 });
    expect(d.keywords[0]).toMatchObject({ keyword: "bean there coffee", position: 2, traffic: 120.6 });
    expect(d.competitors).toEqual([{ domain: "rival.example", common: 340, avgPosition: 7.3, keywords: 5000, traffic: 12000 }]);
    expect(d.pages).toEqual([{ url: "https://bean.example/beans", keywords: 300, traffic: 900 }]);
    const g = (await seo("keyword_gap", { project: p.id, competitor: "rival.example" })).data;
    expect(g.rows[0]).toMatchObject({ keyword: "cold brew beans", theirPosition: 3 });
    expect(calls.find((c) => c.path.includes("domain_intersection"))!.data[0]).toMatchObject({ target1: "rival.example", target2: "bean.example", intersections: false });
    const b = (await seo("backlinks", { project: p.id })).data;
    expect(b.summary).toMatchObject({ rank: 41, backlinks: 5400, referringDomains: 320, nofollow: 800 });
    expect(b.links[0]).toMatchObject({ domain: "blog.example", anchor: "great beans", dofollow: true });
    // Summary, referring domains, links and the newest links (history and top pages have no reply here and are left out).
    expect(b.cost).toBeCloseTo(0.08);
  });
});

describe("saved keywords and lists", () => {
  it("imports a pasted list with metrics, and edits, renames and deletes tags", async () => {
    const { w, seo } = await setup();
    connectDataForSeo(w);
    const p = (await seo("create_project", { domain: "bean.example" })).data.project;
    const r = (await seo("import_keywords", { project: p.id, keywords: "Cold Brew\nnothing found here", tags: ["imported"] })).data;
    expect(r).toMatchObject({ added: 2, cost: 0.011 });
    let k = (await seo("keywords", { project: p.id })).data;
    expect(k.keywords.map((x: any) => [x.keyword, x.volume, x.tags])).toEqual([["cold brew", 999, ["imported"]], ["nothing found here", null, ["imported"]]]);
    await seo("tag_keywords", { project: p.id, keywords: ["cold brew"], add: ["brew", "top"], remove: ["imported"] });
    await seo("rename_tag", { project: p.id, from: "top", to: "priority" });
    await seo("rename_tag", { project: p.id, from: "imported", to: "" });
    k = (await seo("keywords", { project: p.id })).data;
    expect(k.keywords.map((x: any) => x.tags)).toEqual([["brew", "priority"], []]);
    expect(k.tags).toEqual(["brew", "priority"]);
  });

  it("pages through backlinks and a domain's keywords with filters", async () => {
    const { w, seo } = await setup();
    connectDataForSeo(w);
    replies["/v3/backlinks/history/live"] = () => env([{ items: [{ date: "2026-11-01 00:00:00 +00:00", backlinks: 5000, referring_domains: 300, new_backlinks: 40, lost_backlinks: 10, new_referring_domains: 5, lost_referring_domains: 1 }, { date: "2026-10-01 00:00:00 +00:00", backlinks: 4900 }] }], 0.02);
    replies["/v3/backlinks/domain_pages_summary/live"] = () => env([{ total_count: 1, items: [{ page: "https://bean.example/beans", backlinks: 40, referring_domains: 12, rank: 20 }] }], 0.001);
    const b = (await seo("backlinks", { target: "bean.example" })).data;
    expect(b.history.map((h: any) => [h.date, h.backlinks])).toEqual([["2026-10-01", 4900], ["2026-11-01", 5000]]);
    expect(b.pages).toEqual([{ url: "https://bean.example/beans", rank: 20, backlinks: 40, referringDomains: 12, brokenBacklinks: null }]);
    expect(calls.filter((c) => c.path === "/v3/backlinks/backlinks/live").map((c) => c.data[0].mode)).toEqual(["one_per_domain", "as_is"]);
    calls.length = 0;
    await seo("backlinks_list", { target: "bean.example", list: "lost", offset: 50, dofollow: true, max_spam: 30 });
    expect(calls[0].data[0]).toMatchObject({ backlinks_status_type: "lost", offset: 50, mode: "as_is", order_by: ["last_seen,desc"], filters: [["dofollow", "=", true], "and", ["backlink_spam_score", "<=", 30]] });
    const rk = (await seo("ranked_keywords", { domain: "bean.example", offset: 100, include: "bean", min_volume: 50, max_position: 10, sort: "volume" })).data;
    expect(rk).toMatchObject({ offset: 100, total: 1200 });
    expect(calls[1].data[0]).toMatchObject({
      offset: 100,
      order_by: ["keyword_data.keyword_info.search_volume,desc"],
      filters: [["keyword_data.keyword", "like", "%bean%"], "and", ["keyword_data.keyword_info.search_volume", ">=", 50], "and", ["ranked_serp_element.serp_item.rank_group", "<=", 10]],
    });
  });
});

describe("rank tracking", () => {
  it("saves keywords from research, queues rank checks and collects them", async () => {
    const { w, seo } = await setup();
    connectDataForSeo(w);
    const p = (await seo("create_project", { domain: "bean.example" })).data.project;
    const research = (await seo("keyword_research", { project: p.id, seeds: ["coffee beans"] })).data;
    expect((await seo("save_keywords", { project: p.id, rows: research.rows, track: true, tags: ["beans"] })).data).toMatchObject({ added: 2 });
    expect((await seo("save_keywords", { project: p.id, keywords: ["decaf beans"] })).data).toMatchObject({ added: 1 });
    let list = (await seo("keywords", { project: p.id })).data;
    expect(list.keywords.map((k: any) => [k.keyword, k.tracked, k.volume])).toEqual([
      ["coffee beans", true, 5000],
      ["espresso beans", true, 2400],
      ["decaf beans", false, null],
    ]);
    expect(list.tags).toEqual(["beans"]);
    const info = (await seo("get_project", { project: p.id })).data;
    expect(info.rankCheck).toEqual({ keywords: 2, usd: 0.0036 });

    const posted = (await seo("check_rankings", { project: p.id })).data;
    expect(posted).toMatchObject({ posted: 2, failed: 0 });
    const post = calls.find((c) => c.path.endsWith("task_post"))!;
    expect(post.data).toHaveLength(2);
    expect(post.data[0]).toMatchObject({ keyword: "coffee beans", location_code: 2840, device: "desktop", depth: 30 });
    // Checks already queued aren't posted twice.
    expect((await seo("check_rankings", { project: p.id })).data).toMatchObject({ posted: 0, waiting: 2 });

    // A minute later the engine collects them.
    store.db.prepare("UPDATE seo_rank_tasks SET posted_at=posted_at-60000").run();
    await collectRanks(store, services);
    list = (await seo("keywords", { project: p.id, tracked: true })).data;
    expect(list.keywords.map((k: any) => [k.keyword, k.position, k.url, k.best, k.change])).toEqual([
      ["coffee beans", 4, "https://www.bean.example/beans", 4, null],
      ["espresso beans", 4, "https://www.bean.example/beans", 4, null],
    ]);
    expect(store.db.prepare("SELECT count(*) n FROM seo_rank_tasks").get()).toEqual({ n: 0 });
    // The next check moves up a place: the change and the history show it.
    replies["/v3/serp/google/organic/task_get/advanced/"] = () => env([{ item_types: ["organic"], items: [{ type: "organic", rank_group: 3, domain: "bean.example", url: "https://bean.example/" }] }], 0);
    await seo("check_rankings", { project: p.id });
    store.db.prepare("UPDATE seo_rank_tasks SET posted_at=posted_at-60000").run();
    await collectRanks(store, services);
    list = (await seo("keywords", { project: p.id, tracked: true })).data;
    expect(list.keywords[0]).toMatchObject({ position: 3, previous: 4, change: 1, best: 3 });
    const kwHistory = (await seo("rank_history", { project: p.id, keyword_id: list.keywords[0].id })).data;
    expect(kwHistory.points.map((x: any) => x.position)).toEqual([4, 3]);
    const overall = (await seo("rank_history", { project: p.id })).data;
    expect(overall.days.at(-1)).toMatchObject({ checked: 2, top3: 2, top10: 2, ranked: 2, avg: 3 });
    expect(overall.pending).toBe(0);

    // Untracking and removing.
    expect((await seo("track_keywords", { project: p.id, keywords: ["espresso beans"], on: false })).data).toEqual({ changed: 1, tracked: false });
    expect((await seo("remove_keywords", { project: p.id, keywords: ["decaf beans"] })).data).toEqual({ removed: 1 });
    expect((await seo("keywords", { project: p.id })).data.keywords).toHaveLength(2);
  });

  it("checks desktop and mobile together, and shows what moved", async () => {
    const { w, seo } = await setup();
    connectDataForSeo(w);
    const p = (await seo("create_project", { domain: "bean.example" })).data.project;
    await seo("save_keywords", { project: p.id, keywords: ["coffee beans", "green beans"], track: true });
    await seo("update_project", { project: p.id, rank_device: "both" });
    expect((await seo("get_project", { project: p.id })).data.rankCheck).toEqual({ keywords: 2, usd: 0.0072 });
    expect((await seo("check_rankings", { project: p.id })).data).toMatchObject({ posted: 4 });
    const post = calls.find((c) => c.path.endsWith("task_post"))!;
    expect(post.data.map((t: any) => t.device)).toEqual(["desktop", "mobile", "desktop", "mobile"]);
    // Mobile ranks a place lower.
    replies["/v3/serp/google/organic/task_get/advanced/"] = (_d, path) =>
      env([{ items: [{ type: "organic", rank_group: path.includes("mobile") ? 5 : 4, domain: "bean.example", url: "https://bean.example/" }] }], 0);
    replies["/v3/serp/google/organic/tasks_ready"] = () => env(calls.filter((c) => c.path.endsWith("task_post")).flatMap((c) => c.data.map((t: any, i: number) => ({ id: `rank-${t.tag}-${i}` }))), 0);
    store.db.prepare("UPDATE seo_rank_tasks SET posted_at=posted_at-60000").run();
    await collectRanks(store, services);
    let kws = (await seo("keywords", { project: p.id })).data.keywords;
    expect(kws.map((k: any) => [k.position, k.m_position])).toEqual([[4, 5], [4, 5]]);
    // A week on, desktop climbs to 2 for one keyword and drops out for the other.
    store.db.prepare("UPDATE seo_ranks SET checked_at=checked_at-8*86400000").run();
    const id = (k: string) => kws.find((x: any) => x.keyword === k).id;
    store.db.prepare("UPDATE seo_keywords SET position=2 WHERE id=?").run(id("coffee beans"));
    store.db.prepare("UPDATE seo_keywords SET position=NULL WHERE id=?").run(id("green beans"));
    const ch = (await seo("rank_changes", { project: p.id, days: 7 })).data;
    expect(ch).toMatchObject({ days: 7, compared: 2, improved: 1, declined: 1 });
    expect(ch.up.map((r: any) => [r.keyword, r.then, r.now, r.change])).toEqual([["coffee beans", 4, 2, 2]]);
    expect(ch.lost).toEqual([{ id: id("green beans"), keyword: "green beans", then: 4 }]);
    expect(ch.distribution.now).toMatchObject({ "1-3": 1, none: 1 });
    expect(ch.distribution.then).toMatchObject({ "4-10": 2 });
    kws = (await seo("keywords", { project: p.id })).data.keywords;
  });

  it("finds the site in a result page, subdomains included, not look-alikes", () => {
    const page = [{ item_types: ["featured_snippet", "organic"], items: [{ type: "organic", rank_group: 1, domain: "notbean.example" }, { type: "featured_snippet", rank_group: 2, domain: "shop.bean.example", url: "https://shop.bean.example/x" }] }];
    expect(rankIn(page, "bean.example")).toMatchObject({ position: 2, url: "https://shop.bean.example/x", features: ["featured_snippet", "organic"] });
    expect(rankIn([{ items: [] }], "bean.example").position).toBeNull();
  });
});

describe("AI visibility", () => {
  it("asks each engine, then counts mentions and citations for the site and its competitors", async () => {
    const { w, seo } = await setup();
    connectDataForSeo(w);
    const p = (await seo("create_project", { domain: "bean.example", brands: ["Bean There"], competitors: ["rival-roasters.example"] })).data.project;
    expect((await seo("run_ai_visibility", { project: p.id })).data.error).toMatch(/Add prompts first/);
    expect((await seo("add_prompts", { project: p.id, prompts: ["best coffee beans for espresso", "best coffee beans for espresso"] })).data).toEqual({ added: 1 });
    expect((await seo("get_project", { project: p.id })).data.aiRun).toEqual({ prompts: 1, engines: 2, usd: 0.008 });
    const run = (await seo("run_ai_visibility", { project: p.id })).data;
    expect(run).toMatchObject({ answers: 2 });
    await processAi(store, services);
    const v = (await seo("ai_visibility", { project: p.id })).data;
    expect(v.run).toMatchObject({ status: "done", pending: 0, total: 2 });
    expect(v.engines).toEqual([
      { engine: "chatgpt", name: "ChatGPT", answers: 1, mentioned: 1, cited: 1, failed: 0, citedUnknown: 0 },
      { engine: "google_ai_overview", name: "Google AI Overview", answers: 1, mentioned: 0, cited: 0, failed: 0, citedUnknown: 0 },
    ]);
    expect(v.competitors).toEqual([
      { domain: "bean.example", own: true, mentioned: 1, cited: 1, share: 50 },
      { domain: "rival-roasters.example", own: false, mentioned: 2, cited: 0, share: 100 },
    ]);
    expect(v.prompts[0].engines.chatgpt).toMatchObject({ mentioned: true, cited: true });
    expect(v.runs[0]).toMatchObject({ mentionRate: 50, citationRate: 50 });
    // AI Overview asked through Google search with the overview loaded.
    expect(calls.find((c) => c.path === "/v3/serp/google/organic/live/advanced")!.data[0]).toMatchObject({ keyword: "best coffee beans for espresso", load_async_ai_overview: true });
    const answer = (await seo("ai_answer", { answer: v.prompts[0].engines.chatgpt.id })).data;
    expect(answer.sources).toEqual([{ url: "https://bean.example/guide", title: "Guide", domain: "bean.example" }]);
  });

  it("asks Claude and Perplexity through their APIs, and shows gaps and a prompt's history", async () => {
    const { w, seo } = await setup();
    connectDataForSeo(w);
    replies["/v3/ai_optimization/claude/llm_responses/models"] = () => env([{ model_name: "claude-sonnet-5", web_search_supported: true }, { model_name: "claude-sonnet-5-5", web_search_supported: true }, { model_name: "claude-opus-6", web_search_supported: true }], 0);
    replies["/v3/ai_optimization/perplexity/llm_responses/models"] = () => env([], 0);
    replies["/v3/ai_optimization/claude/llm_responses/live"] = () =>
      env([{ items: [{ type: "message", sections: [{ type: "text", text: "Rival Roasters is the pick.", annotations: [{ url: "https://rival-roasters.example/x", title: "Rival" }] }] }] }], 0.02);
    replies["/v3/ai_optimization/perplexity/llm_responses/live"] = () =>
      env([{ items: [{ type: "message", sections: [{ type: "text", text: "Try Bean There.", annotations: [{ url: "https://bean.example/", title: "Bean" }] }] }] }], 0.006);
    const p = (await seo("create_project", { domain: "bean.example", brands: ["Bean There"], competitors: ["rival-roasters.example"] })).data.project;
    await seo("update_project", { project: p.id, ai_engines: ["claude", "perplexity"] });
    const q = (await seo("add_prompts", { project: p.id, prompts: ["best espresso beans"] }), (await seo("prompts", { project: p.id })).data.prompts[0]);
    for (let n = 0; n < 2; n++) {
      await seo("run_ai_visibility", { project: p.id });
      await processAi(store, services);
    }
    const claude = calls.find((c) => c.path.endsWith("claude/llm_responses/live"))!;
    expect(claude.data[0]).toMatchObject({ user_prompt: "best espresso beans", model_name: "claude-sonnet-5-5", web_search: true, force_web_search: true });
    expect(calls.find((c) => c.path.endsWith("perplexity/llm_responses/live"))!.data[0]).toMatchObject({ model_name: "sonar-reasoning-pro" });
    expect(calls.find((c) => c.path.endsWith("perplexity/llm_responses/live"))!.data[0].force_web_search).toBeUndefined();
    const v = (await seo("ai_visibility", { project: p.id })).data;
    expect(v.engines.map((e: any) => [e.engine, e.mentioned, e.cited])).toEqual([["claude", 0, 0], ["perplexity", 1, 1]]);
    expect(v.gaps).toEqual([{ id: q.id, prompt: "best espresso beans", engines: [{ engine: "claude", answer: expect.any(Number), competitors: ["rival-roasters.example"] }] }]);
    expect(v.runs).toHaveLength(2);
    expect(v.runs[0].byEngine).toEqual({ claude: { mentionRate: 0, citationRate: 0 }, perplexity: { mentionRate: 100, citationRate: 100 } });
    const h = (await seo("prompt_history", { project: p.id, prompt: q.id })).data;
    expect(h.runs).toHaveLength(2);
    expect(h.runs[0].engines.perplexity).toMatchObject({ mentioned: true, cited: true });
    expect(h).toMatchObject({ mentionRate: 50, citationRate: 50 });
    const answer = (await seo("ai_answer", { answer: v.gaps[0].engines[0].answer })).data;
    expect(answer).toMatchObject({ answer: "Rival Roasters is the pick.", sources: [{ url: "https://rival-roasters.example/x", title: "Rival", domain: "rival-roasters.example" }] });
  });

  it("suggests prompts from the project's keywords, leaving out ones already tracked", async () => {
    const { w, seo } = await setup();
    connectDataForSeo(w);
    const p = (await seo("create_project", { domain: "bean.example" })).data.project;
    expect((await seo("suggest_prompts", { project: p.id })).data.error).toMatch(/save keywords/);
    await seo("save_keywords", { project: p.id, keywords: ["espresso beans"] });
    await seo("add_prompts", { project: p.id, prompts: ["best espresso beans"] });
    const r = (await seo("suggest_prompts", { project: p.id })).data;
    expect(r.via).toBe("keywords");
    expect(r.prompts.length).toBeGreaterThan(0);
    expect(r.prompts).not.toContain("best espresso beans");
    expect(r.prompts.every((x: string) => x.includes("espresso beans"))).toBe(true);
  });

  it("matches brand names as whole words, outside links and addresses", () => {
    const names = brandNames("shop.acme-tools.co.uk", ["Acme Tools"]);
    expect(names).toEqual(["acme-tools.co.uk", "Acme Tools", "acme-tools", "acme tools"]);
    expect(mentions("We like ACME tools a lot.", names)).toBe(true);
    expect(mentions("Try acmetoolshed instead", names)).toBe(false);
    expect(mentions("See https://acme-tools.co.uk/page for details", ["acme"])).toBe(false);
    expect(brandNames("ab.com")).toEqual(["ab.com"]);
    const overview = answerOf("google_ai_mode", [{ items: [{ type: "ai_overview", markdown: "x [a](https://a.example/1)", references: [{ url: "https://b.example/2", title: "B" }], items: [{ references: [{ url: "https://c.example" }] }] }] }]);
    expect(overview.sources.map((s) => s.domain)).toEqual(["b.example", "c.example", "a.example"]);
  });
});

describe("site audit", () => {
  const html = (title: string, body: string, head = "") =>
    `<!doctype html><html lang="en"><head><title>${title}</title><meta name="viewport" content="width=device-width"><meta name="description" content="Fresh coffee beans roasted every week in Austin.">${head}</head><body><h1>${title}</h1><p>${"word ".repeat(250)}</p>${body}</body></html>`;
  it("crawls the site and reports page and site issues", async () => {
    const sites: Record<string, { status?: number; body?: string; type?: string; location?: string }> = {
      "https://bean.example/": { status: 301, location: "https://www.bean.example/" },
      "https://www.bean.example/": { body: html("Bean There Coffee Roasters", `<a href="/beans">Beans</a><a href="/gone">Old</a><a href="/thin">Thin</a><a href="https://other.example/">x</a><img src="a.png">`) },
      "https://www.bean.example/robots.txt": { body: "User-agent: *\nDisallow: /private\n\nUser-agent: GPTBot\nDisallow: /\n\nSitemap: https://www.bean.example/sitemap.xml\n", type: "text/plain" },
      "https://www.bean.example/sitemap.xml": { body: "<urlset><url><loc>https://www.bean.example/beans</loc></url><url><loc>https://www.bean.example/private/x</loc></url></urlset>", type: "application/xml" },
      "https://www.bean.example/beans": { body: html("Bean There Coffee Roasters", "", '<meta name="robots" content="noindex">') },
      "https://www.bean.example/thin": { body: "<html><head><title>Thin</title></head><body><h1>a</h1><h1>b</h1>short</body></html>" },
      "https://www.bean.example/gone": { status: 404, body: "nope" },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: any) => {
        const url = String(input instanceof URL ? input.href : input);
        const r = sites[url];
        if (!r) return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
        return new Response(r.body ?? "", { status: r.status ?? 200, headers: { "content-type": r.type ?? "text/html", ...(r.location ? { location: r.location } : {}) } });
      }),
    );
    const { w, seo } = await setup();
    const p = (await seo("create_project", { domain: "bean.example" })).data.project;
    const id = Number(store.db.prepare("INSERT INTO seo_audits(workspace,project_id,status,max_pages,started_by,started_at,updated_at) VALUES(?,?,?,?,?,?,?)").run(w, p.id, "running", 50, "ann@example.invalid", Date.now(), Date.now()).lastInsertRowid);
    await runAudit(store, id, "bean.example", 50);
    const a = (await seo("audit", { project: p.id })).data;
    expect(a.audit).toMatchObject({ status: "done", pages: 4 });
    const s = a.audit.summary;
    expect(s.origin).toBe("https://www.bean.example");
    expect(s.site).toEqual(["ai_blocked"]);
    expect(s.blockedBots).toEqual(["GPTBot"]);
    expect(s.sitemapUrls).toBe(2);
    const byUrl = Object.fromEntries(a.pages.map((x: any) => [x.url, x.issues]));
    // A noindex page sharing its title isn't a duplicate in search; the www redirect isn't a fault.
    expect(byUrl["https://www.bean.example/"]).toEqual(["img_alt", "broken_links"]);
    expect(byUrl["https://www.bean.example/beans"]).toEqual(["noindex"]);
    expect(byUrl["https://www.bean.example/thin"]).toEqual(expect.arrayContaining(["title_short", "no_description", "multiple_h1", "thin", "no_lang", "no_viewport"]));
    expect(byUrl["https://www.bean.example/gone"]).toEqual(["broken"]);
    // robots.txt keeps the crawler out of /private.
    expect(byUrl["https://www.bean.example/private/x"]).toBeUndefined();
    expect(a.audit.score).toBeGreaterThan(0);
    expect(a.audit.score).toBeLessThan(100);
    expect((await seo("audit", { project: p.id, issue: "broken" })).data.pages.map((x: any) => x.url)).toEqual(["https://www.bean.example/gone"]);
  });

  it("reads robots.txt groups per crawler and pulls a page's signals", () => {
    const r = robotsGroups("User-agent: *\nAllow: /\n\nUser-agent: ClaudeBot\nUser-agent: GPTBot\nDisallow: /\nSitemap: https://x.example/s.xml");
    expect(r.sitemaps).toEqual(["https://x.example/s.xml"]);
    expect(r.rulesFor("gptbot")).toEqual([{ allow: false, path: "/" }]);
    expect(r.rulesFor("PerplexityBot")).toEqual([{ allow: true, path: "/" }]);
    const c = checkHtml('<html><head><title> A  page </title><link rel="canonical" href="/canon"></head><body><a href="/x#top">x</a><a rel="nofollow" href="/y">y</a></body></html>', "https://x.example/page");
    expect(c).toMatchObject({ title: "A page", canonical: "https://x.example/canon", links: ["https://x.example/x"], lang: false, h1: 0 });
  });
});

describe("audits with Lighthouse, scope and schedules", () => {
  const page = (title: string, body = "") =>
    `<!doctype html><html lang="en"><head><title>${title} at Bean There Coffee</title><meta name="viewport" content="width=device-width"><meta name="description" content="Fresh coffee beans roasted every week in Austin, shipped free."></head><body><h1>${title}</h1><p>${"word ".repeat(250)}</p>${body}</body></html>`;
  it("reads only the scoped folder, skips paths, flags orphans and runs Lighthouse on the top pages", async () => {
    const sites: Record<string, string> = {
      "https://bean.example/": page("Home", '<a href="/blog/a">A</a><a href="/blog/skip/x">X</a><a href="/shop">Shop</a>'),
      "https://bean.example/robots.txt": "User-agent: *\nAllow: /\nSitemap: https://bean.example/sitemap.xml\n",
      "https://bean.example/sitemap.xml": "<urlset><url><loc>https://bean.example/blog/a</loc></url><url><loc>https://bean.example/blog/orphan</loc></url><url><loc>https://bean.example/shop</loc></url></urlset>",
      "https://bean.example/blog": page("Blog", '<a href="/blog/a">A</a>'),
      "https://bean.example/blog/a": page("Post A"),
      "https://bean.example/blog/orphan": page("Lonely post"),
      "https://bean.example/blog/skip/x": page("Skipped"),
      "https://bean.example/shop": page("Shop"),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: any) => {
        const url = String(input instanceof URL ? input.href : input);
        const body = sites[url];
        const type = url.endsWith(".txt") ? "text/plain" : url.endsWith(".xml") ? "application/xml" : "text/html";
        return body == null ? new Response("nope", { status: 404, headers: { "content-type": "text/html" } }) : new Response(body, { status: 200, headers: { "content-type": type } });
      }),
    );
    let tests = 0;
    replies["/v3/on_page/lighthouse/live/json"] = (d) => {
      tests++;
      const slow = String(d[0].url).includes("/blog/a");
      return env([{ categories: { performance: { score: slow ? 0.3 : 0.95 }, seo: { score: 0.9 }, accessibility: { score: 0.8 }, "best-practices": { score: 1 } }, audits: { "largest-contentful-paint": { numericValue: slow ? 4200 : 1200 } } }], 0.004);
    };
    const { w, seo } = await setup();
    connectDataForSeo(w);
    const p = (await seo("create_project", { domain: "bean.example" })).data.project;
    expect((await seo("get_project", { project: p.id })).data.lighthouseEach).toBeGreaterThan(0);
    await seo("start_audit", { project: p.id, max_pages: 50, lighthouse: 2, scope: "/blog", exclude: "/blog/skip" });
    let a: any;
    for (let i = 0; i < 100; i++) {
      a = (await seo("audit", { project: p.id })).data;
      if (a.audit.status !== "running") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(a.audit.status).toBe("done");
    const urls = a.pages.map((x: any) => x.url).sort();
    // The home page always, the folder, nothing under /blog/skip, nothing outside /blog.
    expect(urls).toEqual(["https://bean.example/", "https://bean.example/blog", "https://bean.example/blog/a", "https://bean.example/blog/orphan"]);
    const byUrl = Object.fromEntries(a.pages.map((x: any) => [x.url, x]));
    expect(byUrl["https://bean.example/blog/orphan"].issues).toContain("orphan");
    expect(byUrl["https://bean.example/blog/a"].issues).not.toContain("orphan");
    // Lighthouse on the two shallowest pages: the home page and /blog.
    expect(tests).toBe(2);
    expect(a.audit.summary.lighthouse).toMatchObject({ asked: 2, tested: 2, performance: 95 });
    expect(byUrl["https://bean.example/"].lh.scores.performance).toBe(95);
    expect(a.audit.summary.scope).toBe("/blog");
    expect(a.audit.exclude).toEqual(["/blog/skip"]);

    // Scheduled audits: set, and run by the background tick when due.
    const up = (await seo("update_project", { project: p.id, audit_schedule: "weekly", audit_pages: 20, audit_lighthouse: 0 })).data.project;
    expect(up).toMatchObject({ audit_schedule: "weekly", audit_pages: 20, audit_lighthouse: 0 });
    expect((await seo("update_project", { project: p.id, audit_schedule: "daily" })).status).toBe(400);
    store.db.prepare("UPDATE seo_projects SET audit_next_at=? WHERE id=?").run(Date.now() - 1, p.id);
    const { seoTick } = await import("../server/seo/engine");
    await seoTick(store, services);
    const runs = store.db.prepare("SELECT max_pages, lighthouse FROM seo_audits WHERE project_id=? ORDER BY id").all(p.id) as any[];
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatchObject({ max_pages: 20, lighthouse: 0 });
    expect((store.db.prepare("SELECT audit_next_at FROM seo_projects WHERE id=?").get(p.id) as any).audit_next_at).toBeGreaterThan(Date.now() + 6 * 86_400_000);
  });
});

describe("project context", () => {
  it("keeps sections, key pages and a log that agents and prompt suggestions read", async () => {
    const { seo } = await setup();
    const p = (await seo("create_project", { domain: "bean.example" })).data.project;
    let c = (await seo("set_context", { project: p.id, sections: { business_overview: "Small-batch roaster in Austin.", current_goal: "Win local coffee searches." }, key_pages: [{ url: "https://bean.example/shop", role: "money", topic: "beans" }], note: "Blog posts get no clicks yet." })).data;
    expect(c.sections).toMatchObject({ business_overview: "Small-batch roaster in Austin.", current_goal: "Win local coffee searches.", audience: "" });
    expect(c.key_pages).toEqual([{ url: "https://bean.example/shop", role: "money", topic: "beans" }]);
    expect(c.log[0]).toMatchObject({ by: "Ann", text: "Blog posts get no clicks yet." });
    // An omitted role keeps what was set; "" clears a section; pages can be removed.
    c = (await seo("set_context", { project: p.id, sections: { current_goal: "" }, key_pages: [{ url: "https://bean.example/shop", topic: "coffee beans" }, { url: "https://bean.example/guides" }] })).data;
    expect(c.sections.current_goal).toBe("");
    expect(c.key_pages).toEqual([{ url: "https://bean.example/shop", role: "money", topic: "coffee beans" }, { url: "https://bean.example/guides", role: "other", topic: "" }]);
    c = (await seo("set_context", { project: p.id, remove_pages: ["https://bean.example/guides"] })).data;
    expect(c.key_pages).toHaveLength(1);
    expect((await seo("set_context", { project: p.id, sections: { mood: "x" } })).status).toBe(400);
    expect((await seo("project_context", { project: p.id })).data.sections.business_overview).toBe("Small-batch roaster in Austin.");
  });
});

describe("Search Console", () => {
  it("finds the project's property, compares periods, finds striking-distance queries and tracks one", async () => {
    const { w, seo } = await setup();
    const p = (await seo("create_project", { domain: "bean.example", brands: ["Bean There"] })).data.project;
    expect((await seo("search_console", { project: p.id })).data).toMatchObject({ connected: false, connect: "/#social=google-search-console" });
    const api = store.put(w, "apis", { name: "Google Search Console · sc-domain:bean.example", baseUrl: "https://www.googleapis.com/webmasters/v3", auth: "bearer", hasKey: true, access: "write", bodyFormat: "json", headers: {}, enabled: true, channel: { provider: "google-search-console", accountId: "sc-domain:bean.example", expiresAt: Date.now() + 3_600_000 } });
    store.secret(w, api.id, "gsc-token");
    const bodies: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: any, init: any) => {
        const url = String(input);
        expect(url).toBe("https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Abean.example/searchAnalytics/query");
        expect(init.headers.Authorization).toBe("Bearer gsc-token");
        const b = JSON.parse(init.body);
        bodies.push(b);
        const current = b.endDate > new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10);
        const dims = (b.dimensions ?? []).join();
        const rows =
          dims === ""
            ? [current ? { clicks: 120, impressions: 4000, ctr: 0.03, position: 9.4 } : { clicks: 100, impressions: 3000, ctr: 0.033, position: 11 }]
            : dims === "date"
              ? [{ keys: ["2026-12-01"], clicks: 5, impressions: 100, ctr: 0.05, position: 9 }]
              : dims === "page"
                ? [{ keys: ["https://bean.example/shop"], clicks: 80, impressions: 2000, ctr: 0.04, position: 6 }]
                : current
                  ? [
                      { keys: ["coffee beans austin"], clicks: 40, impressions: 900, ctr: 0.044, position: 7.2 },
                      { keys: ["bean there coffee"], clicks: 50, impressions: 200, ctr: 0.25, position: 1 },
                      { keys: ["espresso beans"], clicks: 2, impressions: 600, ctr: 0.003, position: 14.6 },
                    ]
                  : [
                      { keys: ["coffee beans austin"], clicks: 20, impressions: 700, ctr: 0.03, position: 9 },
                      { keys: ["decaf beans"], clicks: 9, impressions: 300, ctr: 0.03, position: 8 },
                    ];
        return new Response(JSON.stringify({ rows }), { status: 200, headers: { "content-type": "application/json" } });
      }),
    );
    const d = (await seo("search_console", { project: p.id, days: 28 })).data;
    expect(d).toMatchObject({ connected: true, site: "sc-domain:bean.example", days: 28 });
    expect(d.totals.now).toMatchObject({ clicks: 120, ctr: 3, position: 9.4 });
    expect(d.totals.then.clicks).toBe(100);
    // Page 1–2 with impressions, the brand's own name left out.
    expect(d.striking.map((r: any) => r.query)).toEqual(["coffee beans austin", "espresso beans"]);
    expect(d.gainers[0]).toMatchObject({ query: "bean there coffee", change: 50 });
    expect(d.losers.map((r: any) => r.query)).toEqual(["decaf beans"]);
    expect(d.branded.share).toBe(54);
    expect(bodies.every((b) => b.endDate <= new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10))).toBe(true);
    await seo("save_keywords", { project: p.id, keywords: ["espresso beans"], track: true });
    const again = (await seo("search_console", { project: p.id, days: 28, fresh: true })).data;
    expect(again.striking.find((r: any) => r.query === "espresso beans")).toMatchObject({ saved: true, tracked: true });
    // A revoked sign-in says to reconnect.
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    const r = await seo("search_console", { project: p.id, days: 7 });
    expect(r.status).toBe(412);
    expect(r.data.error).toMatch(/reconnected/);
  });
});

describe("local SEO", () => {
  it("finds the business, scans a grid around it and shows who wins the area", async () => {
    const { w, seo } = await setup();
    connectDataForSeo(w);
    const p = (await seo("create_project", { domain: "bean.example" })).data.project;
    const listing = (title: string, cid: string, rank: number, extra = {}) => ({ type: "maps_search", rank_group: rank, title, cid, place_id: `p${cid}`, address: "1 Main St", rating: { value: 4.6, votes_count: 120 }, category: "Coffee shop", latitude: 30.27, longitude: -97.74, ...extra });
    const coords: string[] = [];
    replies["/v3/serp/google/maps/live/advanced"] = (d) => {
      if (!d[0].location_coordinate) return env([{ items: [listing("Bean There Coffee", "111", 1), listing("Rival Roasters", "222", 2)] }], 0.002);
      coords.push(d[0].location_coordinate);
      const [lat] = d[0].location_coordinate.split(",").map(Number);
      // North of the shop it slips to 5th; far south it's missing.
      const mine = lat > 30.275 ? 5 : lat < 30.265 ? null : 1;
      const items = [{ type: "maps_paid_item", title: "Ad Coffee", cid: "999" }, listing("Rival Roasters", "222", mine === 1 ? 2 : 1), ...(mine ? [listing("Bean There Coffee", "111", mine)] : [])];
      return env([{ items }], 0.002);
    };
    const found = (await seo("find_business", { project: p.id, business: "Bean There Coffee Austin" })).data;
    expect(found.businesses[0]).toMatchObject({ title: "Bean There Coffee", cid: "111", lat: 30.27, lng: -97.74 });
    const b = found.businesses[0];
    expect((await seo("create_grid", { project: p.id, keyword: "coffee shop", business: b.title })).status).toBe(400);
    const g = (await seo("create_grid", { project: p.id, keyword: "coffee shop", business: b.title, cid: b.cid, lat: b.lat, lng: b.lng, size: 3, spacing_km: 1 })).data.grid;
    expect(g.points).toHaveLength(9);
    expect(g.estimate).toBeGreaterThan(0);
    await seo("scan_grid", { grid: g.id });
    let d: any;
    for (let i = 0; i < 100; i++) {
      d = (await seo("local_grid", { grid: g.id })).data;
      if (d.scan.status !== "running") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(coords).toHaveLength(9);
    expect(coords[0]).toMatch(/^30\.27\d+,-97\.7\d+,\d+z$/);
    expect(d.scan).toMatchObject({ status: "done", total: 9, found: 6, top3: 3 });
    // The row nearest north ranks 5, the middle 1, the south row is missing (21).
    expect(d.scan.avg_rank).toBe(Math.round(((5 * 3 + 1 * 3 + 21 * 3) / 9) * 10) / 10);
    expect(d.scan.points.find((x: any) => x.row === 1 && x.col === 1)).toMatchObject({ rank: 1, top: ["Rival Roasters", "Bean There Coffee"] });
    expect(d.scan.competitors[0]).toMatchObject({ title: "Rival Roasters", points: 9 });
    // The paid listing is never counted.
    expect(d.scan.competitors.some((c: any) => c.title === "Ad Coffee")).toBe(false);
    const list = (await seo("local_grids", { project: p.id })).data.grids;
    expect(list[0]).toMatchObject({ id: g.id, keyword: "coffee shop" });
    expect(list[0].latest).toMatchObject({ found: 6 });
    // Weekly scans run from the background tick.
    await seo("update_grid", { grid: g.id, schedule: "weekly" });
    store.db.prepare("UPDATE seo_local_grids SET next_at=? WHERE id=?").run(Date.now() - 1, g.id);
    const { seoTick } = await import("../server/seo/engine");
    await seoTick(store, services);
    expect((store.db.prepare("SELECT count(*) n FROM seo_local_scans WHERE grid_id=?").get(g.id) as any).n).toBe(2);
    expect((await seo("delete_grid", { grid: g.id })).data).toEqual({ deleted: g.id });
    expect((await seo("local_grid", { grid: g.id })).status).toBe(404);
  });
});

describe("agent tool", () => {
  it("offers one SEO tool and runs the same actions", async () => {
    const { w, ann } = await setup();
    connectDataForSeo(w);
    const identity = { ...(await ann("/api/state")).data.identity, permissions: ["read", "call"] };
    expect(seoTools(identity).map((t) => t.name)).toEqual(["orbytlink__seo"]);
    expect(seoTools({ ...identity, permissions: ["read"] })).toEqual([]);
    const made: any = await callSeoTool(store, services, identity, "orbytlink__seo", { action: "create_project", domain: "bean.example" });
    const project = JSON.parse(made.content[0].text).project;
    const out: any = await callSeoTool(store, services, identity, "orbytlink__seo", { action: "keyword_research", project: project.id, seeds: ["coffee beans"] });
    expect(JSON.parse(out.content[0].text).rows).toHaveLength(2);
    // Agents get 50 rows unless they ask for more.
    expect(calls[0].data[0].limit).toBe(50);
    const bad: any = await callSeoTool(store, services, identity, "orbytlink__seo", { action: "nope" });
    expect(bad.isError).toBe(true);
    expect(await callSeoTool(store, services, identity, "something_else", {})).toBeUndefined();
  });
});
