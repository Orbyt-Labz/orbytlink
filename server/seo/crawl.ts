// Site audits: OrbytLink reads the project's site itself (no DataForSEO cost), like a search engine
// would: robots.txt, the sitemap, then pages found from the home page and the sitemap, a few at a
// time, following robots.txt and reading public addresses only (the scraper's rules). Each page is
// checked for what search engines and AI assistants care about, and the site as a whole for
// robots.txt, the sitemap, HTTPS and whether AI crawlers are let in.
import { parse, type HTMLElement } from "node-html-parser";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import { UA, publicUrl, readCapped, robotsAllow } from "../scraper.js";
import type { ServiceAdapters } from "../adapters.js";
import { personIn } from "../codeapps/runner.js";
import { fail, needCredit } from "./dfs.js";
import { getProject, lighthouseEach, pageSpeed } from "./service.js";

export const MAX_AUDIT_PAGES = 500;
const PARALLEL = 4,
  PAGE_TIMEOUT = 12_000,
  DEADLINE = 15 * 60_000,
  REDIRECTS = 5,
  HTML_BYTES = 3_000_000;

type Severity = "error" | "warning" | "notice";
export const ISSUES: Record<string, { severity: Severity; title: string; fix: string }> = {
  server_error: { severity: "error", title: "Server error (5xx)", fix: "The page fails to load. Check the server logs and fix the error." },
  broken: { severity: "error", title: "Page not found (4xx)", fix: "Restore the page, redirect it (301) to the closest page, or remove links to it." },
  broken_links: { severity: "error", title: "Links to broken pages", fix: "Update or remove the links that lead to pages returning errors." },
  no_title: { severity: "error", title: "Missing title", fix: "Add a unique <title> of 30–60 characters that says what the page is about." },
  noindex: { severity: "warning", title: "Blocked from search (noindex)", fix: "Remove the noindex robots tag if this page should appear in search." },
  duplicate_title: { severity: "warning", title: "Duplicate title", fix: "Give every page its own title so search engines can tell them apart." },
  no_description: { severity: "warning", title: "Missing meta description", fix: "Add a meta description of 70–160 characters; it's often the snippet people see." },
  no_h1: { severity: "warning", title: "Missing H1", fix: "Add one H1 heading that states the page's topic." },
  slow: { severity: "warning", title: "Slow response (over 1.5 s)", fix: "Speed up the server response: caching, a CDN, lighter pages." },
  redirect_chain: { severity: "warning", title: "Redirect chain", fix: "Point links and redirects straight at the final address." },
  no_viewport: { severity: "warning", title: "Not mobile-friendly (no viewport)", fix: 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.' },
  title_long: { severity: "notice", title: "Title too long (over 60 characters)", fix: "Shorten the title so it isn't cut off in results." },
  title_short: { severity: "notice", title: "Title too short (under 15 characters)", fix: "Make the title more descriptive." },
  description_long: { severity: "notice", title: "Meta description too long (over 160)", fix: "Shorten the description so it isn't cut off." },
  duplicate_description: { severity: "notice", title: "Duplicate meta description", fix: "Write a description specific to each page." },
  multiple_h1: { severity: "notice", title: "More than one H1", fix: "Keep a single H1; use H2/H3 for sections." },
  thin: { severity: "notice", title: "Thin content (under 200 words)", fix: "Add useful content, or merge thin pages into stronger ones." },
  img_alt: { severity: "notice", title: "Images without alt text", fix: "Describe each meaningful image in its alt attribute." },
  canonical_other: { severity: "notice", title: "Canonical points elsewhere", fix: "Check the canonical tag points at the page you want indexed." },
  redirect: { severity: "notice", title: "Redirects", fix: "Link straight to the final address instead of one that redirects." },
  no_lang: { severity: "notice", title: "No page language", fix: 'Add a lang attribute, e.g. <html lang="en">.' },
  orphan: { severity: "notice", title: "Orphan page (in the sitemap, linked from nowhere)", fix: "Link to the page from related pages, or drop it from the sitemap if it shouldn't exist." },
  poor_performance: { severity: "warning", title: "Poor Lighthouse performance (under 50)", fix: "Cut heavy scripts and images, cache, and serve from a CDN; the page's Lighthouse result lists what costs the most." },
  slow_lcp: { severity: "warning", title: "Slow main content (LCP over 2.5 s)", fix: "Make the largest element (often the hero image) load first: smaller image, preload it, faster server." },
};
export const SITE_ISSUES: Record<string, { severity: Severity; title: string; fix: string }> = {
  no_https: { severity: "error", title: "Site isn't served over HTTPS", fix: "Serve the site over HTTPS and redirect http:// to it." },
  robots_blocks_all: { severity: "error", title: "robots.txt blocks all crawlers", fix: "Remove the Disallow: / rule for all user agents." },
  no_robots: { severity: "notice", title: "No robots.txt", fix: "Add a robots.txt that lists your sitemap." },
  no_sitemap: { severity: "warning", title: "No sitemap found", fix: "Publish /sitemap.xml and list it in robots.txt." },
  ai_blocked: { severity: "warning", title: "AI crawlers blocked", fix: "Allow the AI crawlers you want to cite you (GPTBot, ClaudeBot, PerplexityBot, Google-Extended) in robots.txt." },
};
const AI_BOTS = ["GPTBot", "OAI-SearchBot", "ClaudeBot", "PerplexityBot", "Google-Extended", "CCBot"];
const WEIGHT: Record<Severity, number> = { error: 3, warning: 1, notice: 0.2 };

// ── robots.txt groups, for any user agent ────────────────────────────────────
type Rule = { allow: boolean; path: string };
export function robotsGroups(text: string) {
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  const sitemaps: string[] = [];
  let current: { agents: string[]; rules: Rule[] } | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const [key, value] = [m[1].toLowerCase(), m[2].trim()];
    if (key === "sitemap" && value) sitemaps.push(value);
    else if (key === "user-agent") {
      if (!current || current.rules.length) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(value.toLowerCase());
    } else if ((key === "allow" || key === "disallow") && current) current.rules.push({ allow: key === "allow", path: value });
  }
  const rulesFor = (agent: string) => {
    const own = groups.filter((g) => g.agents.includes(agent.toLowerCase()));
    return (own.length ? own : groups.filter((g) => g.agents.includes("*"))).flatMap((g) => g.rules);
  };
  return { groups, sitemaps, rulesFor };
}

// ── Fetching ─────────────────────────────────────────────────────────────────
type Fetched = { url: string; finalUrl: string; status: number; hops: number; ms: number; type: string; html: string };
async function fetchPage(value: string, deadline: number, bytes = HTML_BYTES): Promise<Fetched> {
  let u = await publicUrl(value);
  const started = Date.now();
  for (let hop = 0; ; hop++) {
    const left = deadline - Date.now();
    if (left < 500) throw fail("Ran out of time.");
    const r = await fetch(u, {
      redirect: "manual",
      headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5", "Accept-Language": "en-US,en;q=0.8" },
      signal: AbortSignal.timeout(Math.min(PAGE_TIMEOUT, left)),
    });
    const location = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && location) {
      await r.body?.cancel().catch(() => undefined);
      if (hop >= REDIRECTS) return { url: value, finalUrl: u.href, status: 310, hops: hop, ms: Date.now() - started, type: "", html: "" };
      u = await publicUrl(new URL(location, u).href);
      continue;
    }
    const type = (r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const textual = !type || /html|xml|text\/plain/.test(type);
    const html = textual ? await readCapped(r, bytes) : (await r.body?.cancel().catch(() => undefined), "");
    return { url: value, finalUrl: u.href, status: r.status, hops: hop, ms: Date.now() - started, type, html };
  }
}

// ── One page's checks ────────────────────────────────────────────────────────
const normal = (href: string, base: string) => {
  try {
    const u = new URL(href, base);
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = "";
    return u.href;
  } catch {
    return null;
  }
};
const SKIP_EXT = /\.(jpe?g|png|gif|webp|svg|ico|pdf|zip|gz|mp4|mp3|webm|mov|avi|woff2?|ttf|eot|css|js|json|xml|txt|docx?|xlsx?|pptx?)$/i;
export type PageCheck = {
  title: string;
  description: string;
  h1: number;
  words: number;
  canonical: string;
  noindex: boolean;
  lang: boolean;
  viewport: boolean;
  imagesNoAlt: number;
  links: string[];
};
export function checkHtml(html: string, url: string): PageCheck {
  const root: HTMLElement = parse(html, { blockTextElements: { script: false, style: false, noscript: false, pre: true } });
  const meta = (name: string) => root.querySelector(`meta[name="${name}"]`)?.getAttribute("content")?.trim() ?? root.querySelector(`meta[name="${name.toUpperCase()}"]`)?.getAttribute("content")?.trim() ?? "";
  const robots = `${meta("robots")} ${meta("googlebot")}`.toLowerCase();
  const body = root.querySelector("body") ?? root;
  const text = body.text.replace(/\s+/g, " ").trim();
  const links = new Set<string>();
  for (const a of root.querySelectorAll("a[href]")) {
    const rel = (a.getAttribute("rel") || "").toLowerCase();
    if (rel.includes("nofollow")) continue;
    const n = normal(a.getAttribute("href") || "", url);
    if (n) links.add(n);
  }
  return {
    title: (root.querySelector("title")?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 300),
    description: meta("description").replace(/\s+/g, " ").slice(0, 500),
    h1: root.querySelectorAll("h1").length,
    words: text ? text.split(" ").length : 0,
    canonical: normal(root.querySelector('link[rel="canonical"]')?.getAttribute("href") || "", url) ?? "",
    noindex: /\bnoindex\b/.test(robots),
    lang: !!root.querySelector("html")?.getAttribute("lang"),
    viewport: !!root.querySelector('meta[name="viewport"]'),
    imagesNoAlt: root.querySelectorAll("img").filter((img) => img.getAttribute("alt") == null).length,
    links: [...links].slice(0, 500),
  };
}

// ── Running an audit ─────────────────────────────────────────────────────────
const running = new Set<number>();
export const MAX_LIGHTHOUSE = 20;
export type AuditOptions = { lighthouse?: number; scope?: string; exclude?: string[]; services?: ServiceAdapters; user?: string; workspace?: string };
const pathList = (v: unknown, max: number) =>
  (Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\n,]/) : [])
    .map((x) => String(x).trim())
    .filter(Boolean)
    .map((x) => (x.startsWith("/") ? x : `/${x}`).slice(0, 200))
    .slice(0, max);
// max_pages: how far to crawl; lighthouse: how many of the top pages get a Lighthouse test (paid,
// on the workspace's SEO data source); scope: only addresses under this path; exclude: paths to skip.
export function startAudit(store: Store, i: Identity, projectId: unknown, input: Record<string, unknown> = {}, services?: ServiceAdapters) {
  const w = i.workspace;
  const p = getProject(store, w, projectId);
  const busy = store.db.prepare("SELECT id FROM seo_audits WHERE project_id=? AND status='running'").get(p.id) as any;
  if (busy) return getAudit(store, w, { audit: busy.id });
  const max = Math.max(10, Math.min(MAX_AUDIT_PAGES, Number(input.max_pages ?? input.maxPages) || 100));
  const lighthouse = services ? Math.max(0, Math.min(MAX_LIGHTHOUSE, Number(input.lighthouse) || 0)) : 0;
  if (lighthouse) needCredit(store, w, lighthouse * lighthouseEach(store, w), `Lighthouse on ${lighthouse} pages (run the audit without Lighthouse for free)`);
  const scope = pathList(input.scope, 1)[0] ?? "";
  const exclude = pathList(input.exclude, 20);
  const t = Date.now();
  const id = Number(
    store.db
      .prepare("INSERT INTO seo_audits(workspace,project_id,status,max_pages,started_by,started_at,updated_at,lighthouse,scope,exclude) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run(w, p.id, "running", max, i.user, t, t, lighthouse, scope, JSON.stringify(exclude)).lastInsertRowid,
  );
  void runAudit(store, id, p.domain, max, { lighthouse, scope, exclude, services, user: i.user, workspace: w });
  return getAudit(store, w, { audit: id });
}

export async function runAudit(store: Store, id: number, domain: string, max: number, opts: AuditOptions = {}) {
  if (running.has(id)) return;
  running.add(id);
  const deadline = Date.now() + DEADLINE;
  const touch = (pages: number) => store.db.prepare("UPDATE seo_audits SET pages=?, updated_at=? WHERE id=?").run(pages, Date.now(), id);
  try {
    // Where the site really lives: https first, then http.
    let home: Fetched | undefined;
    let https = true;
    try {
      home = await fetchPage(`https://${domain}/`, deadline);
    } catch {
      https = false;
      home = await fetchPage(`http://${domain}/`, deadline).catch(() => undefined);
    }
    if (!home) throw fail(`Couldn't reach ${domain}. Check the domain is right and the site is up.`);
    const origin = new URL(home.finalUrl).origin;
    const hosts = new Set([new URL(home.finalUrl).hostname, domain, `www.${domain}`]);
    const internal = (u: string) => {
      try {
        return hosts.has(new URL(u).hostname);
      } catch {
        return false;
      }
    };
    // robots.txt and the sitemap.
    const robotsRes = await fetchPage(`${origin}/robots.txt`, deadline, 500_000).catch(() => undefined);
    const robotsText = robotsRes && robotsRes.status === 200 && !/html/.test(robotsRes.type) ? robotsRes.html : "";
    const robots = robotsGroups(robotsText);
    const ours = robots.rulesFor("orbytlink");
    const homeUrl = normal(home.finalUrl, origin);
    const allowed = (u: string) => {
      const x = new URL(u);
      // The home page is always read: it's where the links come from.
      if (u !== homeUrl && opts.scope && !x.pathname.startsWith(opts.scope)) return false;
      if (opts.exclude?.some((e) => x.pathname.startsWith(e))) return false;
      return robotsAllow(ours, x.pathname + x.search);
    };
    const aiBots: Record<string, boolean> = Object.fromEntries(AI_BOTS.map((b) => [b, robotsAllow(robots.rulesFor(b), "/")]));
    const sitemapUrls = new Set<string>();
    const sitemapsTried: string[] = [];
    const queueMaps = [...robots.sitemaps.slice(0, 3), ...(robots.sitemaps.length ? [] : [`${origin}/sitemap.xml`])];
    for (let k = 0; k < queueMaps.length && k < 8 && sitemapUrls.size < max * 2; k++) {
      const at = queueMaps[k];
      sitemapsTried.push(at);
      const sm = await fetchPage(at, deadline, 5_000_000).catch(() => undefined);
      if (!sm || sm.status !== 200) continue;
      const locs = [...sm.html.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, "&"));
      if (/<sitemapindex/i.test(sm.html)) queueMaps.push(...locs.slice(0, 5));
      else for (const l of locs) if (internal(l)) sitemapUrls.add(normal(l, origin) ?? l);
    }
    const sitemapFound = sitemapUrls.size > 0;

    // Breadth-first from the home page, then what the sitemap lists.
    const seen = new Map<string, number>(); // url → depth
    const queue: string[] = [];
    const add = (u: string, depth: number) => {
      if (seen.has(u) || seen.size >= max || SKIP_EXT.test(new URL(u).pathname)) return;
      seen.set(u, depth);
      queue.push(u);
    };
    add(normal(home.finalUrl, origin)!, 0);
    if (opts.scope) add(normal(`${origin}${opts.scope}`, origin) ?? `${origin}${opts.scope}`, 1);
    for (const u of sitemapUrls) add(u, 1);
    type Page = { url: string; status: number; depth: number; ms: number; hops: number; check?: PageCheck; finalUrl: string };
    const pages: Page[] = [];
    const statusOf = new Map<string, number>();
    const insert = store.db.prepare("INSERT OR REPLACE INTO seo_audit_pages(audit_id,url,status,depth,title,description,h1,words,ms,canonical,noindex,issues,lh) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)");
    const work = async () => {
      while (queue.length && Date.now() < deadline) {
        const url = queue.shift()!;
        const depth = seen.get(url) ?? 0;
        if (!allowed(url)) continue;
        let f: Fetched;
        try {
          f = url === normal(home!.finalUrl, origin) && pages.length === 0 && !statusOf.size ? home! : await fetchPage(url, deadline);
        } catch {
          statusOf.set(url, 0);
          pages.push({ url, status: 0, depth, ms: 0, hops: 0, finalUrl: url });
          continue;
        }
        statusOf.set(url, f.status);
        // The bare domain sending visitors to www (or https) is how the site is set up, not a page fault.
        const page: Page = { url, status: f.status, depth, ms: f.ms, hops: f === home ? 0 : f.hops, finalUrl: f.finalUrl };
        if (f.status < 400 && /html/.test(f.type || "text/html") && f.html) {
          page.check = checkHtml(f.html, f.finalUrl);
          for (const l of page.check.links) if (internal(l)) add(l, depth + 1);
        }
        pages.push(page);
        if (pages.length % 10 === 0) touch(pages.length);
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, work));
    if (!pages.length) throw fail("No pages could be read: robots.txt may block crawlers, or the site refused the requests.");

    // Site-wide comparisons, then each page's issues.
    const count = (key: (p: Page) => string) => {
      const m = new Map<string, number>();
      for (const p of pages) {
        const k = key(p);
        if (k) m.set(k, (m.get(k) || 0) + 1);
      }
      return m;
    };
    // Pages some other page links to; a sitemap page nobody links to is an orphan.
    const linked = new Set<string>();
    for (const p of pages) for (const l of p.check?.links ?? []) if (l !== p.url) linked.add(l);
    // Lighthouse on the top pages (shallowest first): paid, as the person who started the audit.
    const lh = new Map<string, any>();
    let lhCost = 0;
    const who = opts.lighthouse && opts.services && opts.user && opts.workspace ? personIn(store, opts.user, opts.workspace) : undefined;
    if (who && opts.services) {
      store.db.prepare("UPDATE seo_audits SET summary=?, updated_at=? WHERE id=?").run(JSON.stringify({ phase: "lighthouse" }), Date.now(), id);
      const picks = pages
        .filter((p) => p.status === 200 && p.check && !p.check.noindex)
        .sort((a, b) => a.depth - b.depth || a.url.length - b.url.length)
        .slice(0, opts.lighthouse);
      const ctx = { store, services: opts.services, identity: who };
      let k = 0;
      let stop = "";
      await Promise.all(
        Array.from({ length: 2 }, async () => {
          while (k < picks.length && !stop) {
            const page = picks[k++];
            try {
              const r = await pageSpeed(ctx, { url: page.finalUrl, mobile: true });
              lh.set(page.url, { scores: r.scores, metrics: r.metrics });
              lhCost += r.cost;
            } catch (error) {
              // Out of credit or no data source: the rest would fail the same way.
              if ([402, 403, 412].includes((error as any)?.status)) stop = (error as Error).message;
            }
            store.db.prepare("UPDATE seo_audits SET updated_at=? WHERE id=?").run(Date.now(), id);
          }
        }),
      );
      if (stop) lh.set("__stopped", stop);
    }
    const titles = count((p) => (p.check && !p.check.noindex ? p.check.title.toLowerCase() : ""));
    const descs = count((p) => (p.check && !p.check.noindex ? p.check.description.toLowerCase() : ""));
    const tally: Record<string, number> = {};
    let weighted = 0;
    store.db.exec("BEGIN");
    try {
      for (const p of pages) {
        const issues: string[] = [];
        const c = p.check;
        if (p.status >= 500 || p.status === 0) issues.push("server_error");
        else if (p.status >= 400) issues.push("broken");
        if (p.hops > 1 || p.status === 310) issues.push("redirect_chain");
        else if (p.hops === 1) issues.push("redirect");
        if (p.ms > 1500) issues.push("slow");
        if (c) {
          if (!c.title) issues.push("no_title");
          else {
            if (c.title.length > 60) issues.push("title_long");
            if (c.title.length < 15) issues.push("title_short");
            if ((titles.get(c.title.toLowerCase()) || 0) > 1 && !c.noindex) issues.push("duplicate_title");
          }
          if (!c.description) issues.push("no_description");
          else {
            if (c.description.length > 160) issues.push("description_long");
            if ((descs.get(c.description.toLowerCase()) || 0) > 1 && !c.noindex) issues.push("duplicate_description");
          }
          if (c.h1 === 0) issues.push("no_h1");
          if (c.h1 > 1) issues.push("multiple_h1");
          if (c.words < 200) issues.push("thin");
          if (c.imagesNoAlt > 0) issues.push("img_alt");
          if (c.noindex) issues.push("noindex");
          if (c.canonical && c.canonical !== p.finalUrl && c.canonical !== p.url) issues.push("canonical_other");
          if (!c.lang) issues.push("no_lang");
          if (!c.viewport) issues.push("no_viewport");
          if (c.links.some((l) => (statusOf.get(l) ?? 0) >= 400)) issues.push("broken_links");
          if (p.depth > 0 && sitemapUrls.has(p.url) && !linked.has(p.url) && !linked.has(p.finalUrl)) issues.push("orphan");
        }
        const test = lh.get(p.url);
        if (test) {
          if (test.scores.performance != null && test.scores.performance < 50) issues.push("poor_performance");
          if (test.metrics.lcpMs != null && test.metrics.lcpMs > 2500) issues.push("slow_lcp");
        }
        for (const k of issues) {
          tally[k] = (tally[k] || 0) + 1;
          weighted += WEIGHT[ISSUES[k].severity];
        }
        insert.run(id, p.url.slice(0, 2000), p.status, p.depth, c?.title ?? null, c?.description ?? null, c?.h1 ?? null, c?.words ?? null, p.ms, c?.canonical || null, c?.noindex ? 1 : 0, JSON.stringify(issues), test ? JSON.stringify(test) : null);
      }
      store.db.exec("COMMIT");
    } catch (e) {
      store.db.exec("ROLLBACK");
      throw e;
    }
    const site: string[] = [];
    if (!https || !home.finalUrl.startsWith("https:")) site.push("no_https");
    if (!robotsText) site.push("no_robots");
    if (robotsText && !robotsAllow(robots.rulesFor("*"), "/")) site.push("robots_blocks_all");
    if (!sitemapFound) site.push("no_sitemap");
    const blockedBots = AI_BOTS.filter((b) => !aiBots[b]);
    if (blockedBots.length) site.push("ai_blocked");
    for (const k of site) weighted += WEIGHT[SITE_ISSUES[k].severity] * 5;
    // 100 with nothing wrong; every issue costs in proportion to how many pages were read.
    const score = Math.max(0, Math.min(100, Math.round(100 - (weighted / Math.max(pages.length, 10)) * 12)));
    const bySeverity = { error: 0, warning: 0, notice: 0 } as Record<Severity, number>;
    for (const [k, n] of Object.entries(tally)) bySeverity[ISSUES[k].severity] += n;
    for (const k of site) bySeverity[SITE_ISSUES[k].severity] += 1;
    const summary = {
      origin,
      https: home.finalUrl.startsWith("https:"),
      issues: tally,
      bySeverity,
      site,
      aiBots,
      blockedBots,
      robots: !!robotsText,
      sitemaps: sitemapsTried,
      sitemapUrls: sitemapUrls.size,
      avgMs: Math.round(pages.reduce((s, p) => s + p.ms, 0) / pages.length),
      unreached: Math.max(0, seen.size - pages.length),
      scope: opts.scope || null,
      exclude: opts.exclude ?? [],
      lighthouse: lighthouseSummary(lh, opts.lighthouse ?? 0, lhCost),
    };
    store.db.prepare("UPDATE seo_audits SET status='done', pages=?, score=?, summary=?, updated_at=?, finished_at=? WHERE id=?").run(pages.length, score, JSON.stringify(summary), Date.now(), Date.now(), id);
  } catch (error) {
    const message = (error as any)?.safe ? (error as Error).message : `The audit stopped: ${String((error as Error)?.message ?? error).slice(0, 200)}`;
    store.db.prepare("UPDATE seo_audits SET status='failed', error=?, updated_at=?, finished_at=? WHERE id=?").run(message, Date.now(), Date.now(), id);
  } finally {
    running.delete(id);
  }
}

function lighthouseSummary(lh: Map<string, any>, asked: number, cost: number) {
  if (!asked) return null;
  const stopped = lh.get("__stopped") as string | undefined;
  const tests = [...lh.entries()].filter(([k]) => k !== "__stopped").map(([, v]) => v);
  const avg = (pick: (t: any) => number | null) => {
    const v = tests.map(pick).filter((x): x is number => x != null);
    return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
  };
  return {
    asked,
    tested: tests.length,
    cost: Math.round(cost * 10000) / 10000,
    performance: avg((t) => t.scores.performance),
    accessibility: avg((t) => t.scores.accessibility),
    bestPractices: avg((t) => t.scores.bestPractices),
    seo: avg((t) => t.scores.seo),
    lcpMs: avg((t) => t.metrics.lcpMs),
    ...(stopped ? { stopped } : {}),
  };
}

// An audit interrupted by a restart can't be resumed mid-crawl: it's marked failed, to run again.
export function failStaleAudits(store: Store) {
  const stale = store.db.prepare("SELECT id FROM seo_audits WHERE status='running' AND updated_at < ?").all(Date.now() - 5 * 60_000) as any[];
  for (const a of stale) if (!running.has(a.id)) store.db.prepare("UPDATE seo_audits SET status='failed', error='The audit was interrupted (the server restarted). Run it again.', finished_at=? WHERE id=?").run(Date.now(), a.id);
}

export function getAudit(store: Store, w: string, input: { project?: unknown; audit?: unknown; issue?: unknown }) {
  const a = (
    input.audit
      ? store.db.prepare("SELECT * FROM seo_audits WHERE id=? AND workspace=?").get(Number(input.audit) || 0, w)
      : store.db.prepare("SELECT * FROM seo_audits WHERE project_id=? AND workspace=? ORDER BY id DESC LIMIT 1").get(Number(input.project) || 0, w)
  ) as any;
  if (!a) return { audit: null, pages: [] };
  const issue = String(input.issue ?? "");
  const rows = (store.db.prepare("SELECT url, status, depth, title, description, h1, words, ms, canonical, noindex, issues, lh FROM seo_audit_pages WHERE audit_id=? ORDER BY depth, url LIMIT 1000").all(a.id) as any[])
    .map((r) => ({ ...r, noindex: !!r.noindex, issues: JSON.parse(r.issues || "[]") as string[], lh: r.lh ? JSON.parse(r.lh) : null }))
    .filter((r) => !issue || r.issues.includes(issue));
  const history = store.db.prepare("SELECT id, status, score, pages, started_at FROM seo_audits WHERE project_id=? ORDER BY id DESC LIMIT 10").all(a.project_id);
  return { audit: { ...a, summary: JSON.parse(a.summary || "{}"), exclude: JSON.parse(a.exclude || "[]") }, pages: rows, history };
}
