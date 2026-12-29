// Every SEO action in one place, by name: the /seo page posts to /api/seo/do/<action> and agents
// call the orbytlink__seo tool, both landing here, so they see and change the same projects.
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import type { ServiceAdapters } from "../adapters.js";
import { fail, sourceInfo, spend, spendLog, type Ctx } from "./dfs.js";
import {
  addPrompts,
  aiEstimate,
  BACKLINK_LISTS,
  ENGINES,
  backlinks,
  backlinksList,
  createProject,
  deleteProject,
  domainOverview,
  getProject,
  keywordGap,
  keywordMetrics,
  keywordResearch,
  importKeywords,
  keywords,
  meta,
  pageSpeed,
  projects,
  prompts,
  rankChanges,
  rankEstimate,
  rankHistory,
  rankedKeywords,
  refreshMetrics,
  removeKeywords,
  removePrompts,
  renameTag,
  saveKeywords,
  serp,
  tagKeywords,
  trackKeywords,
  updateProject,
  projectContext,
  setContext,
  CONTEXT_SECTIONS,
  projectRef,
  PAGE_ROLES,
  lighthouseEach,
} from "./service.js";
import { searchPerformance } from "./gsc.js";
import { GRID_SIZES, scanEstimate, createGrid, deleteGrid, findBusiness, localGrid, localGrids, scanGrid, updateGrid } from "./local.js";
import { ISSUES, SITE_ISSUES, getAudit, startAudit } from "./crawl.js";
import { aiAnswer, aiVisibility, checkRankings, kickAi, promptHistory, startAiRun, suggestPrompts } from "./engine.js";

export const SEO_TOOL = "orbytlink__seo";
const origin = () => (process.env.APP_ORIGIN || "http://127.0.0.1:3100").replace(/\/+$/, "");
export const seoLink = (project?: number, view?: string) => `${origin()}/seo${project ? `#${view || "overview"}=${project}` : ""}`;

// Actions that only read; everything else changes projects or spends DataForSEO credit ("call").
export const READ = new Set(["overview", "projects", "get_project", "keywords", "rank_history", "rank_changes", "audit", "prompts", "ai_visibility", "ai_answer", "prompt_history", "spend", "search_console", "project_context", "local_grids", "local_grid"]);
export const ACTIONS = [
  "overview",
  "projects",
  "get_project",
  "create_project",
  "update_project",
  "delete_project",
  "keyword_research",
  "keyword_metrics",
  "serp",
  "domain_overview",
  "keyword_gap",
  "ranked_keywords",
  "backlinks",
  "backlinks_list",
  "page_speed",
  "keywords",
  "save_keywords",
  "import_keywords",
  "tag_keywords",
  "rename_tag",
  "remove_keywords",
  "track_keywords",
  "refresh_metrics",
  "check_rankings",
  "rank_history",
  "rank_changes",
  "start_audit",
  "audit",
  "prompts",
  "add_prompts",
  "remove_prompts",
  "suggest_prompts",
  "run_ai_visibility",
  "ai_visibility",
  "ai_answer",
  "prompt_history",
  "search_console",
  "project_context",
  "set_context",
  "find_business",
  "create_grid",
  "update_grid",
  "delete_grid",
  "local_grids",
  "local_grid",
  "scan_grid",
  "spend",
] as const;

export function overview(store: Store, w: string) {
  return {
    dataforseo: sourceInfo(store, w),
    spend: spend(store, w),
    projects: projects(store, w),
    ...meta(),
    issues: ISSUES,
    siteIssues: SITE_ISSUES,
  };
}

export async function seoAction(ctx: Ctx, action: string, a: Record<string, any>): Promise<unknown> {
  const { store, services, identity } = ctx;
  const w = identity.workspace;
  if (!(ACTIONS as readonly string[]).includes(action)) throw fail(`Unknown action. Use one of: ${ACTIONS.join(", ")}.`, 400);
  if (!READ.has(action) && !identity.permissions.includes("call")) throw fail("You can view SEO in this workspace but not change it or run research.", 403);
  if (a.project !== undefined && a.project !== null) a = { ...a, project: projectRef(store, w, a.project) };
  const p = a.project;
  switch (action) {
    case "overview":
      return { ...overview(store, w), link: seoLink() };
    case "projects":
      return { projects: projects(store, w) };
    case "get_project": {
      const project = getProject(store, w, p);
      return { project, rankCheck: rankEstimate(store, project), aiRun: aiEstimate(store, project), lighthouseEach: lighthouseEach(store, w), localScan: { 3: scanEstimate(store, w, 3), 5: scanEstimate(store, w, 5), 7: scanEstimate(store, w, 7) }, link: seoLink(project.id) };
    }
    case "create_project": {
      const project = createProject(store, identity, a);
      return { project, link: seoLink(project.id), next: "Research keywords (keyword_research), save the ones worth targeting with track: true, then check_rankings." };
    }
    case "update_project":
      return { project: updateProject(store, identity, p, a) };
    case "delete_project":
      return deleteProject(store, w, p);
    case "keyword_research":
      return keywordResearch(ctx, a);
    case "keyword_metrics":
      return keywordMetrics(ctx, a);
    case "serp":
      return serp(ctx, a);
    case "domain_overview":
      return domainOverview(ctx, a);
    case "keyword_gap":
      return keywordGap(ctx, a);
    case "ranked_keywords":
      return rankedKeywords(ctx, a);
    case "backlinks":
      return backlinks(ctx, a);
    case "backlinks_list":
      return backlinksList(ctx, a);
    case "page_speed":
      return pageSpeed(ctx, a);
    case "keywords":
      return keywords(store, w, p, a);
    case "save_keywords":
      return saveKeywords(store, identity, p, a);
    case "import_keywords":
      return importKeywords(ctx, p, a);
    case "tag_keywords":
      return tagKeywords(store, w, p, a);
    case "rename_tag":
      return renameTag(store, w, p, a);
    case "remove_keywords":
      return removeKeywords(store, w, p, a);
    case "track_keywords":
      return trackKeywords(store, w, p, a);
    case "refresh_metrics":
      return refreshMetrics(ctx, p);
    case "check_rankings":
      return checkRankings(ctx, p);
    case "rank_history":
      return rankHistory(store, w, p, a.keyword_id ?? a.keywordId, Number(a.days) || 90);
    case "rank_changes":
      return rankChanges(store, w, p, a);
    case "start_audit":
      return startAudit(store, identity, p, a, services);
    case "audit":
      return getAudit(store, w, { project: p, audit: a.audit, issue: a.issue });
    case "prompts":
      return prompts(store, w, p);
    case "add_prompts":
      return addPrompts(store, w, p, a);
    case "remove_prompts":
      return removePrompts(store, w, p, a);
    case "suggest_prompts":
      return suggestPrompts(ctx, p, a);
    case "run_ai_visibility": {
      const out = startAiRun(store, identity, p, a);
      kickAi(store, services);
      return out;
    }
    case "ai_visibility":
      return aiVisibility(store, w, p, a.run);
    case "ai_answer":
      return aiAnswer(store, w, a.answer ?? a.id);
    case "prompt_history":
      return promptHistory(store, w, p, a.prompt ?? a.prompt_id);
    case "search_console":
      return searchPerformance(ctx, p, a);
    case "project_context":
      return projectContext(store, w, p);
    case "set_context":
      return setContext(store, identity, p, a);
    case "find_business":
      return findBusiness(ctx, p, a);
    case "create_grid":
      return createGrid(store, identity, p, a);
    case "update_grid":
      return updateGrid(store, identity, a.grid, a);
    case "delete_grid":
      return deleteGrid(store, w, a.grid);
    case "local_grids":
      return localGrids(store, w, p);
    case "local_grid":
      return localGrid(store, w, a.grid, a);
    case "scan_grid":
      return scanGrid(ctx, a.grid);
    case "spend":
      return { ...spend(store, w), recent: spendLog(store, w) };
  }
}

// ── The agent tool ───────────────────────────────────────────────────────────
const DESCRIPTION = `SEO research and tracking (OrbytLink SEO, also at <origin>/seo), on DataForSEO data: by default paid from the workspace's OrbytLink credit (no setup), or billed to the workspace's own DataForSEO account if it has connected one. Answers are reused for a while so asking twice doesn't pay twice. Each paid result says what it cost. Pick an action:
- overview: where SEO data comes from (dataforseo.via: instant = OrbytLink credit, own = the workspace's DataForSEO account), this month's spend, projects. Start here.
- Projects (a site in one market): projects; get_project {project}; create_project {name?, domain, location? (Google location code, default 2840 = United States), language? (default "en"), competitors?: [domains], brands?: [brand names], notes?}; update_project {project, ...same fields, rank_schedule?: off|daily|weekly, rank_device?: desktop|mobile, rank_depth?: 10|20|30|50|100, ai_schedule?: off|weekly, ai_engines?: [chatgpt, gemini, google_ai_overview, google_ai_mode]}; delete_project {project}.
- Research (paid; give project to use its market, or location/language): keyword_research {seeds: [keywords], mode?: ideas (default, broad) | suggestions (long-tail containing the seed) | related (Google's related searches), limit?}; keyword_metrics {keywords} (volume, difficulty 0-100, CPC, intent, 12-month trend); serp {keyword, device?, depth?} (Google's results now); domain_overview {domain} (traffic, top keywords, competitors, top pages); ranked_keywords {domain, offset?, limit?, include?, exclude?, min_volume?, max_kd?, max_position?, sort?: traffic|volume|position} (every keyword a domain ranks for, a page at a time); keyword_gap {domain, competitor} (keywords they rank for and the site doesn't); backlinks {target} (summary, 12-month history, referring domains, links, top pages, newest links); backlinks_list {target, list: backlinks|new|lost|domains|pages, offset?, dofollow?, max_spam? (0-100)}; page_speed {url, mobile?}.
- Saved keywords and rank tracking: keywords {project, tracked?, search?, tag?}; save_keywords {project, keywords: [strings] or rows: [rows from research], track?: true, tags?}; import_keywords {project, keywords, tags?, track?} (a pasted list, saved with fresh metrics; paid); tag_keywords {project, ids or keywords, add?: [tags], remove?: [tags]}; rename_tag {project, from, to} (empty to deletes the tag); remove_keywords / track_keywords {project, keywords or ids, on?}; refresh_metrics {project}; check_rankings {project} (runs in the background, on rank_device desktop, mobile or both; results arrive within minutes); rank_history {project, keyword_id?}; rank_changes {project, days: 1|7|30|90} (what moved: biggest gains and drops, keywords gained and lost, position spread now vs then).
- Project context (read it before SEO work on a project, and keep it current): project_context {project} (business overview, audience, offerings, positioning, current goal, writing preferences, key pages, a log of findings); set_context {project, sections?: {business_overview?, audience?, offerings?, positioning?, current_goal?, writing_preferences?} ("" clears one), key_pages?: [{url, role?: money|hub|spoke|other, topic?}], remove_pages?: [urls], note?: one line for the log (record what you found or decided)}.
- Search Console (free; the site's real Google clicks, from the workspace's Google Search Console connection): search_console {project, days?: 7|28|90, device?, country? (3-letter code), fresh?} (totals vs the period before, daily clicks, striking distance = queries on positions 5-20 with impressions, gainers and losers, top queries and pages, branded share). If not connected it says how to connect; update_project {gsc_site} picks the property.
- Site audit (free, OrbytLink reads the site): start_audit {project, max_pages? (default 100, max 500), lighthouse? (0-20: Lighthouse tests on the top pages, paid), scope? (only addresses under this path, e.g. /blog), exclude?: [paths]}; audit {project, issue?} (score, issues by type, each page's issues, Lighthouse averages). Scheduled audits: update_project {audit_schedule: off|weekly|monthly, audit_pages?, audit_lighthouse?}.
- Local SEO (where a business ranks on Google Maps across its area): find_business {project, business} (name, with town if common → listings with cid, place_id, lat, lng; paid, one search); create_grid {project, keyword, business, cid?, place_id?, address?, lat, lng, size?: 3|5|7 (default 5), spacing_km? (default 1)}; scan_grid {grid} (size×size Maps searches, paid; runs in the background); local_grids {project} (each grid with its latest scan: average rank, points found, points in the top 3); local_grid {grid, scan?} (the grid's points with rank and top 3 there, competitors across the grid, history); update_grid {grid, keyword?, size?, spacing_km?, schedule?: off|weekly}; delete_grid {grid}.
- AI visibility (whether ChatGPT, Gemini, Claude, Perplexity and Google's AI answers mention or cite the site): prompts / add_prompts {project, prompts: [questions customers ask]} / remove_prompts {project, ids}; suggest_prompts {project, keywords?, count?} (questions worth tracking, not saved: add the good ones with add_prompts; you may also write prompts yourself); run_ai_visibility {project, engines?} (paid, runs in the background); ai_visibility {project, run?} (the latest run: per engine, per prompt, share of answers, top sources, gaps = answers naming a competitor but not the site, runs = trend over time); prompt_history {project, prompt} (one prompt across runs); ai_answer {answer} (one answer's full text and sources).
- spend: what SEO has spent.
Research broadly, recommend selectively: lead with one to three moves backed by the numbers. Before a costly job (big keyword lists, rank checks on hundreds of keywords, AI runs over many prompts), say what it will roughly cost (get_project shows estimates) and go ahead when the user agrees.`;

const props = {
  action: { type: "string", enum: [...ACTIONS] },
  project: { type: "integer", description: "Project id" },
  name: { type: "string" },
  domain: { type: "string", description: "A domain like example.com" },
  competitor: { type: "string", description: "keyword_gap: the competitor's domain" },
  target: { type: "string", description: "backlinks: domain to look up" },
  url: { type: "string" },
  location: { type: "integer", description: "Google location code, e.g. 2840 United States, 2826 United Kingdom, 2356 India" },
  language: { type: "string", description: 'Language code, e.g. "en"' },
  competitors: { type: "array", items: { type: "string" } },
  brands: { type: "array", items: { type: "string" } },
  notes: { type: "string" },
  seeds: { type: "array", items: { type: "string" } },
  keywords: { type: "array", items: { type: "string" } },
  keyword: { type: "string" },
  rows: { type: "array", items: { type: "object" }, description: "save_keywords: rows as research returned them (keeps their metrics)" },
  ids: { type: "array", items: { type: "integer" } },
  mode: { type: "string", enum: ["ideas", "suggestions", "related"] },
  limit: { type: "integer" },
  device: { type: "string", enum: ["desktop", "mobile", "tablet"], description: "serp: desktop or mobile; search_console: also tablet" },
  depth: { type: "integer" },
  mobile: { type: "boolean" },
  track: { type: "boolean" },
  tracked: { type: "boolean" },
  on: { type: "boolean" },
  tags: { type: "array", items: { type: "string" } },
  keyword_id: { type: "integer" },
  days: { type: "integer" },
  max_pages: { type: "integer" },
  issue: { type: "string", description: "audit: only pages with this issue code" },
  audit: { type: "integer" },
  prompts: { type: "array", items: { type: "string" } },
  engines: { type: "array", items: { type: "string", enum: [...ENGINES] } },
  prompt: { type: "integer", description: "prompt_history: the prompt's id" },
  list: { type: "string", enum: [...BACKLINK_LISTS] },
  offset: { type: "integer" },
  dofollow: { type: "boolean" },
  max_spam: { type: "integer", description: "backlinks_list: highest spam score kept (0-100)" },
  include: { type: "string" },
  exclude: { type: "string", description: "ranked_keywords: words to leave out; start_audit: paths to skip, comma-separated" },
  min_volume: { type: "integer" },
  max_kd: { type: "integer" },
  max_position: { type: "integer" },
  sort: { type: "string", enum: ["traffic", "volume", "position"] },
  add: { type: "array", items: { type: "string" } },
  remove: { type: "array", items: { type: "string" } },
  from: { type: "string" },
  to: { type: "string" },
  count: { type: "integer" },
  run: { type: "integer" },
  answer: { type: "integer" },
  grid: { type: "integer", description: "Local grid id" },
  search: { type: "string", description: "keywords: only saved keywords containing this text" },
  tag: { type: "string", description: "keywords: only saved keywords with this tag" },
  fresh: { type: "boolean", description: "search_console: ask Google again instead of the copy from the last hour" },
  address: { type: "string", description: "create_grid: the business's address, from find_business" },
  business: { type: "string" },
  cid: { type: "string" },
  place_id: { type: "string" },
  lat: { type: "number" },
  lng: { type: "number" },
  size: { type: "integer", enum: GRID_SIZES },
  spacing_km: { type: "number" },
  schedule: { type: "string", enum: ["off", "weekly"] },
  scan: { type: "integer" },
  country: { type: "string" },
  lighthouse: { type: "integer" },
  scope: { type: "string" },
  sections: { type: "object", properties: Object.fromEntries(CONTEXT_SECTIONS.map((k) => [k, { type: "string" }])) },
  key_pages: { type: "array", items: { type: "object", properties: { url: { type: "string" }, role: { type: "string", enum: PAGE_ROLES }, topic: { type: "string" } }, required: ["url"] } },
  remove_pages: { type: "array", items: { type: "string" } },
  note: { type: "string" },
  audit_schedule: { type: "string", enum: ["off", "weekly", "monthly"] },
  audit_pages: { type: "integer" },
  audit_lighthouse: { type: "integer" },
  gsc_site: { type: "string" },
  rank_schedule: { type: "string", enum: ["off", "daily", "weekly"] },
  rank_device: { type: "string", enum: ["desktop", "mobile", "both"] },
  rank_depth: { type: "integer" },
  ai_schedule: { type: "string", enum: ["off", "weekly"] },
  ai_engines: { type: "array", items: { type: "string" } },
};

export function seoTools(identity: Identity) {
  if (!identity.permissions.includes("call")) return [];
  return [{ name: SEO_TOOL, title: "SEO (keywords, rankings, audits, AI visibility, Search Console, local)", description: DESCRIPTION.replace("<origin>", origin()), inputSchema: { type: "object", properties: props, required: ["action"] } }];
}

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError: true } : {}) });

export async function callSeoTool(store: Store, services: ServiceAdapters, identity: Identity, name: string, args: Record<string, any>) {
  if (name !== SEO_TOOL) return;
  if (!seoTools(identity).length) return text("This connection can't use SEO.", true);
  try {
    // Agents get 50 rows unless they ask for more: enough to choose from, light on context.
    const a = { ...args, limit: args.limit ?? (["keyword_research", "domain_overview", "keyword_gap", "ranked_keywords"].includes(String(args.action)) ? 50 : undefined) };
    const out: any = await seoAction({ store, services, identity }, String(args.action ?? ""), a);
    // The page's answer text and every page of an audit are more than an agent needs at once.
    if (args.action === "audit" && Array.isArray(out?.pages)) out.pages = out.pages.filter((r: any) => r.issues.length).slice(0, 100);
    if (args.action === "ai_visibility" && out?.prompts) out.prompts = out.prompts.slice(0, 100);
    if (args.action === "search_console" && out?.queries) out.queries = out.queries.slice(0, 100);
    // A scan lists every point with its rank; the bare coordinates of an unscanned grid aren't needed.
    if ((args.action === "local_grid" || args.action === "scan_grid") && out?.grid) delete out.grid.points;
    return text(JSON.stringify(out, null, 1));
  } catch (error) {
    return text(String((error as Error).message ?? error), true);
  }
}
