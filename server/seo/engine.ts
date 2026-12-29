// SEO's background work, every minute:
//  - rank checks: on the workspace's own DataForSEO account, posted to the standard queue (about a
//    third of the live price) and collected once ready (tasks_ready and task_get cost nothing);
//    through Instant, which has no queue, each keyword is asked live, a few at a time;
//  - AI visibility runs: each prompt asked of each engine (live), a few at a time, so a run survives
//    a restart (its answers wait as rows until done);
//  - schedules: daily or weekly rank checks and weekly AI runs, as the person who set them up;
//  - housekeeping: stale audits, old cache.
import { recordStep } from "../steps.js";
import { mayUse } from "../limits.js";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import type { ServiceAdapters } from "../adapters.js";
import { personIn } from "../codeapps/runner.js";
import { DAY } from "./base.js";
import { cleanDomain, dfs, fail, items, needCredit, num, pruneDfs, sameSite, source, type Ctx } from "./dfs.js";
import { ENGINES, ENGINE_NAMES, PATHS, aiEstimate, contextBrief, devicesOf, marketLabel, getProject, rankEstimate, type Engine, type Project } from "./service.js";
import { failStaleAudits, startAudit } from "./crawl.js";
import { localTick } from "./local.js";
import { generate } from "../ai.js";
import { defaultModel } from "../ai-media.js";

const TICK = 60_000;
const BATCH = 100; // tasks per task_post
const GIVE_UP = DAY; // a queued check not ready after a day is dropped
const AI_PARALLEL = 3;
const LIVE_PARALLEL = 5;
const LIVE = "live:"; // seo_rank_tasks rows waiting for a live check (Instant) start with this

// ── Rank checks ──────────────────────────────────────────────────────────────
export async function checkRankings(ctx: Ctx, projectId: unknown) {
  const { store, identity } = ctx;
  const p = getProject(store, identity.workspace, projectId);
  const due = store.db
    .prepare("SELECT id, keyword FROM seo_keywords WHERE project_id=? AND tracked=1 AND id NOT IN (SELECT keyword_id FROM seo_rank_tasks WHERE project_id=?) ORDER BY id")
    .all(p.id, p.id) as { id: number; keyword: string }[];
  if (!due.length) {
    const waiting = (store.db.prepare("SELECT count(*) n FROM seo_rank_tasks WHERE project_id=?").get(p.id) as any).n;
    if (waiting) return { posted: 0, waiting, note: "Every tracked keyword already has a check in progress." };
    throw fail("Track some keywords first: save keywords to the project and turn on tracking.", 400);
  }
  const src = source(store, identity.workspace);
  if (src.via === "none") throw fail(src.hint, 412);
  const est = rankEstimate(store, p);
  needCredit(store, identity.workspace, (est.usd * due.length) / Math.max(1, est.keywords), "this rank check");
  const ins = store.db.prepare("INSERT OR IGNORE INTO seo_rank_tasks(task_id,workspace,project_id,keyword_id,user,posted_at,device) VALUES(?,?,?,?,?,?,?)");
  const devices = devicesOf(p);
  if (src.via === "instant") {
    const t = Date.now();
    for (const kw of due) for (const d of devices) ins.run(`${LIVE}${kw.id}:${d}:${t}`, identity.workspace, p.id, kw.id, identity.user, t, d);
    kickRanks(store, ctx.services);
    return { posted: due.length * devices.length, failed: 0, cost: 0, ready: "Checking now; results show up as they come in.", estimate: rankEstimate(store, p).usd };
  }
  let posted = 0,
    failed = 0,
    cost = 0;
  const jobs = due.flatMap((kw) => devices.map((device) => ({ ...kw, device })));
  for (let k = 0; k < jobs.length; k += BATCH) {
    const chunk = jobs.slice(k, k + BATCH);
    const r = await dfs(
      ctx,
      "/v3/serp/google/organic/task_post",
      chunk.map((kw) => ({
        keyword: kw.keyword,
        location_code: p.location_code,
        language_code: p.language_code,
        device: kw.device,
        os: kw.device === "desktop" ? "windows" : "android",
        depth: p.rank_depth,
        tag: `${kw.id}:${kw.device}`,
      })),
    );
    cost += r.cost;
    r.tasks.forEach((t, n) => {
      const [tagId, tagDevice] = String(t.data?.tag ?? "").split(":");
      const kwId = Number(tagId) || chunk[n]?.id;
      if (t.id && t.status_code === 20100 && kwId) {
        ins.run(String(t.id), identity.workspace, p.id, kwId, identity.user, Date.now(), tagDevice === "mobile" || tagDevice === "desktop" ? tagDevice : chunk[n]?.device);
        posted++;
      } else failed++;
    });
  }
  return { posted, failed, cost, ready: "Results arrive within a few minutes; they show up as they come in.", estimate: rankEstimate(store, p).usd };
}

// Where the project's site ranks in one result page.
export function rankIn(result: any[], domain: string) {
  const list = items(result);
  const target = cleanDomain(domain);
  const hit = list.find((it: any) => (it?.type === "organic" || it?.type === "featured_snippet") && sameSite(it.domain ?? it.url, target));
  const features: string[] = Array.isArray(result?.[0]?.item_types) ? result[0].item_types.map(String) : [];
  // Not found, but some results' sites are unknown: that isn't "not ranking".
  const unsure = !hit && list.some((it: any) => it?.type === "organic" && it.unknownAddress);
  return { position: hit ? (num(hit.rank_group) ?? num(hit.rank_absolute)) : null, url: hit ? String(hit.url || "") || null : null, features, unsure };
}

function saveRank(store: Store, task: { keyword_id: number; project_id: number; device?: string }, found: { position: number | null; url: string | null; features: string[]; unsure?: boolean }) {
  const t = Date.now();
  const device = task.device === "mobile" ? "mobile" : "desktop";
  const column = device === "mobile" && (store.db.prepare("SELECT rank_device FROM seo_projects WHERE id=?").get(task.project_id) as any)?.rank_device === "both" ? "m_unsure" : "unsure";
  store.db.prepare(`UPDATE seo_keywords SET ${column}=? WHERE id=?`).run(found.unsure ? 1 : 0, task.keyword_id);
  if (found.unsure) {
    // Keep the last known position (and its date) rather than record a drop that may not have happened.
    store.db.prepare("UPDATE seo_projects SET rank_checked_at=? WHERE id=?").run(t, task.project_id);
    return;
  }
  recordStep(store, String((store.db.prepare("SELECT workspace FROM seo_projects WHERE id=?").get(task.project_id) as any)?.workspace ?? ""), "first_result");
  store.db.prepare("INSERT INTO seo_ranks(keyword_id,project_id,position,url,features,checked_at,device) VALUES(?,?,?,?,?,?,?)").run(task.keyword_id, task.project_id, found.position, found.url, JSON.stringify(found.features), t, device);
  // With both devices, mobile goes in the m_* columns; otherwise the one device is "the" position.
  const both = (store.db.prepare("SELECT rank_device FROM seo_projects WHERE id=?").get(task.project_id) as any)?.rank_device === "both";
  if (both && device === "mobile")
    store.db
      .prepare("UPDATE seo_keywords SET m_previous=m_position, m_position=?, m_url=?, m_best=CASE WHEN ? IS NOT NULL AND (m_best IS NULL OR ? < m_best) THEN ? ELSE m_best END WHERE id=?")
      .run(found.position, found.url, found.position, found.position, found.position, task.keyword_id);
  else
    store.db
      .prepare(
        "UPDATE seo_keywords SET previous=CASE WHEN checked_at IS NULL THEN NULL ELSE position END, position=?, url=?, best=CASE WHEN ? IS NOT NULL AND (best IS NULL OR ? < best) THEN ? ELSE best END, checked_at=? WHERE id=?",
      )
      .run(found.position, found.url, found.position, found.position, found.position, t, task.keyword_id);
  store.db.prepare("UPDATE seo_projects SET rank_checked_at=? WHERE id=?").run(t, task.project_id);
}

const identityFor = (store: Store, user: string | null | undefined, w: string): Identity | undefined => (user ? personIn(store, user, w) : undefined);

export async function collectRanks(store: Store, services: ServiceAdapters) {
  const t = Date.now();
  // Checks nobody can collect any more (a day old, or the project's gone) are dropped.
  store.db.prepare("DELETE FROM seo_rank_tasks WHERE posted_at < ?").run(t - GIVE_UP);
  const groups = store.db.prepare(`SELECT workspace, user, count(*) n FROM seo_rank_tasks WHERE posted_at < ? AND task_id NOT LIKE '${LIVE}%' GROUP BY workspace, user`).all(t - 45_000) as any[];
  for (const g of groups) {
    const identity = identityFor(store, g.user, g.workspace);
    if (!identity) {
      store.db.prepare("DELETE FROM seo_rank_tasks WHERE workspace=? AND user=?").run(g.workspace, g.user);
      continue;
    }
    const ctx: Ctx = { store, services, identity };
    const mine = store.db.prepare(`SELECT * FROM seo_rank_tasks WHERE workspace=? AND user=? AND posted_at < ? AND task_id NOT LIKE '${LIVE}%' ORDER BY posted_at LIMIT 300`).all(g.workspace, g.user, t - 45_000) as any[];
    let ready = new Set<string>();
    try {
      const r = await dfs(ctx, "/v3/serp/google/organic/tasks_ready", undefined, { method: "GET" });
      ready = new Set((r.result || []).map((x: any) => String(x?.id ?? "")));
    } catch (error) {
      console.warn(`[seo] tasks_ready failed for ${g.workspace}: ${(error as Error).message}`);
      continue;
    }
    // Ready ones, plus any waiting over 15 minutes (tasks_ready lists 1000 at most).
    const todo = mine.filter((m) => ready.has(m.task_id) || m.posted_at < t - 15 * 60_000).slice(0, 150);
    for (const task of todo) {
      try {
        const project = store.db.prepare("SELECT domain FROM seo_projects WHERE id=? AND deleted_at IS NULL").get(task.project_id) as any;
        if (!project) {
          store.db.prepare("DELETE FROM seo_rank_tasks WHERE task_id=?").run(task.task_id);
          continue;
        }
        const r = await dfs(ctx, `/v3/serp/google/organic/task_get/advanced/${encodeURIComponent(task.task_id)}`, undefined, { method: "GET", queued: true });
        if (r.tasks[0]?.result === null) {
          store.db.prepare("UPDATE seo_rank_tasks SET tries=tries+1 WHERE task_id=?").run(task.task_id);
          continue;
        }
        saveRank(store, task, rankIn(r.result, project.domain));
        store.db.prepare("DELETE FROM seo_rank_tasks WHERE task_id=?").run(task.task_id);
      } catch (error) {
        store.db.prepare("UPDATE seo_rank_tasks SET tries=tries+1 WHERE task_id=?").run(task.task_id);
        if ((store.db.prepare("SELECT tries FROM seo_rank_tasks WHERE task_id=?").get(task.task_id) as any)?.tries >= 5) store.db.prepare("DELETE FROM seo_rank_tasks WHERE task_id=?").run(task.task_id);
        console.warn(`[seo] rank task ${task.task_id}: ${(error as Error).message}`);
      }
    }
  }
}

// Live checks (Instant): each keyword asked now, a few at a time. Rows stay until answered, so a
// restart picks up where it stopped. Running out of credit drops the rest of that workspace's checks.
let ranksBusy = false;
export async function processLiveRanks(store: Store, services: ServiceAdapters) {
  if (ranksBusy) return;
  ranksBusy = true;
  try {
    for (;;) {
      const rows = store.db
        .prepare(
          `SELECT t.task_id, t.workspace, t.user, t.project_id, t.keyword_id, t.device, k.keyword, p.domain, p.location_code, p.language_code, p.rank_device, p.rank_depth
           FROM seo_rank_tasks t JOIN seo_keywords k ON k.id=t.keyword_id JOIN seo_projects p ON p.id=t.project_id AND p.deleted_at IS NULL
           WHERE t.task_id LIKE '${LIVE}%' ORDER BY t.posted_at, t.task_id LIMIT ?`,
        )
        .all(LIVE_PARALLEL * 4) as any[];
      if (!rows.length) {
        // Rows whose keyword or project has gone.
        store.db.prepare(`DELETE FROM seo_rank_tasks WHERE task_id LIKE '${LIVE}%' AND (keyword_id NOT IN (SELECT id FROM seo_keywords) OR project_id NOT IN (SELECT id FROM seo_projects WHERE deleted_at IS NULL))`).run();
        return;
      }
      const stopped = new Set<string>();
      let next = 0;
      const worker = async () => {
        while (next < rows.length) {
          const row = rows[next++];
          if (stopped.has(row.workspace)) continue;
          const drop = () => store.db.prepare("DELETE FROM seo_rank_tasks WHERE task_id=?").run(row.task_id);
          const identity = identityFor(store, row.user, row.workspace);
          if (!identity) {
            drop();
            continue;
          }
          try {
            const r = await dfs({ store, services, identity }, "/v3/serp/google/organic/live/advanced", [
              { keyword: row.keyword, location_code: row.location_code, language_code: row.language_code, device: row.device, os: row.device === "mobile" ? "android" : "windows", depth: row.rank_depth },
            ]);
            saveRank(store, row, rankIn(r.result, row.domain));
            drop();
          } catch (error) {
            const e = error as Error & { status?: number };
            if (e.status === 402 || e.status === 403 || e.status === 412) {
              // Out of credit, paid tools off, or no source: the other checks would fail the same way.
              stopped.add(row.workspace);
              store.db.prepare(`DELETE FROM seo_rank_tasks WHERE workspace=? AND task_id LIKE '${LIVE}%'`).run(row.workspace);
              store.db.prepare("UPDATE seo_projects SET schedule_error=? WHERE workspace=? AND id=?").run(e.message.slice(0, 300), row.workspace, row.project_id);
            } else {
              store.db.prepare("UPDATE seo_rank_tasks SET tries=tries+1 WHERE task_id=?").run(row.task_id);
              if ((store.db.prepare("SELECT tries FROM seo_rank_tasks WHERE task_id=?").get(row.task_id) as any)?.tries >= 3) drop();
            }
            console.warn(`[seo] live rank check ${row.keyword_id}: ${e.message}`);
          }
        }
      };
      await Promise.all(Array.from({ length: LIVE_PARALLEL }, worker));
    }
  } finally {
    ranksBusy = false;
  }
}
export const kickRanks = (store: Store, services: ServiceAdapters) => {
  if (!ranksBusy) void processLiveRanks(store, services).catch(() => undefined);
};

// ── AI visibility ────────────────────────────────────────────────────────────
// The scrapers and AI Mode name a few languages differently from Google search.
const langFor = (engine: Engine, lang: string) => (engine === "google_ai_overview" ? lang : lang === "pt" && engine !== "chatgpt" ? "pt-BR" : lang);
// Claude and Perplexity are asked through their APIs (llm_responses), naming a model. The newest
// web-search model comes from DataForSEO's free model list when the workspace's own account can
// reach it; otherwise the newest names known to work (an unknown name fails as a billed task).
const LLM_SLUG: Partial<Record<Engine, "claude" | "perplexity">> = { claude: "claude", perplexity: "perplexity" };
const FALLBACK_MODEL: Record<"claude" | "perplexity", string> = { claude: "claude-sonnet-5-5", perplexity: "sonar-reasoning-pro" };
const MODEL_RULE: Record<"claude" | "perplexity", RegExp> = { claude: /^claude-sonnet-(\d+(?:-\d{1,2})*)$/, perplexity: /^sonar-reasoning-pro$/ };
const models = new Map<string, { name: string; at: number }>();
function compareVersions(a: number[], b: number[]) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  return 0;
}
export function newestModel(slug: "claude" | "perplexity", list: { model_name?: string; web_search_supported?: boolean }[]) {
  let best: { name: string; v: number[] } | null = null;
  for (const m of list) {
    const name = String(m?.model_name ?? "");
    const hit = m?.web_search_supported !== false && MODEL_RULE[slug].exec(name);
    if (!hit) continue;
    const v = (hit[1] ?? "0").split(/[.-]/).map(Number);
    if (!best || compareVersions(v, best.v) > 0) best = { name, v };
  }
  return best?.name;
}
async function modelFor(ctx: Ctx, slug: "claude" | "perplexity") {
  const key = `${ctx.identity.workspace}:${slug}`;
  const hit = models.get(key);
  if (hit && hit.at > Date.now() - DAY) return hit.name;
  let name = FALLBACK_MODEL[slug];
  try {
    const r = await dfs(ctx, `/v3/ai_optimization/${slug}/llm_responses/models`, undefined, { method: "GET", cacheFor: DAY });
    name = newestModel(slug, r.result ?? []) ?? name;
  } catch {
    // Not reachable here (Instant doesn't list models): the known name.
  }
  models.set(key, { name, at: Date.now() });
  return name;
}
async function bodyFor(ctx: Ctx, engine: Engine, p: Project, prompt: string) {
  const slug = LLM_SLUG[engine];
  if (slug) return { user_prompt: prompt.slice(0, 500), model_name: await modelFor(ctx, slug), web_search: true, ...(slug === "claude" ? { force_web_search: true } : {}), max_output_tokens: 1024 };
  const base = { keyword: prompt.replace(/%/g, "%25").replace(/\+/g, "%2B"), location_code: p.location_code, language_code: langFor(engine, p.language_code) };
  return engine === "google_ai_overview" ? { ...base, depth: 10, load_async_ai_overview: true } : base;
}
type Source = { url: string; title: string; domain: string; unknownAddress?: boolean };
// Whether an answer cites a site: null when it cites pages whose site is unknown and none known to be it.
export const citedIn = (sources: Source[], domain: string) => (sources.some((s) => sameSite(s.domain, domain)) ? true : sources.some((s) => s.unknownAddress) ? null : false);
export function answerOf(engine: Engine, result: any[]): { text: string; sources: Source[] } {
  const r0 = result?.[0] ?? {};
  let text = "";
  let raw: any[] = [];
  if (LLM_SLUG[engine]) {
    // llm_responses: items → sections, each with text and the pages it cites (annotations).
    const sections = (Array.isArray(r0.items) ? r0.items : []).flatMap((it: any) => (Array.isArray(it?.sections) ? it.sections : it?.text ? [it] : []));
    text = sections.map((x: any) => String(x?.text ?? "")).filter(Boolean).join("\n\n");
    raw = sections.flatMap((x: any) => (Array.isArray(x?.annotations) ? x.annotations : []));
  } else if (engine === "google_ai_overview" || engine === "google_ai_mode") {
    const overview = (Array.isArray(r0.items) ? r0.items : []).find((it: any) => it?.type === "ai_overview");
    text = String(overview?.markdown ?? overview?.text ?? "");
    raw = [...(overview?.references ?? []), ...(Array.isArray(overview?.items) ? overview.items.flatMap((x: any) => x?.references ?? []) : [])];
  } else {
    text = String(r0.markdown ?? r0.text ?? "");
    raw = Array.isArray(r0.sources) ? r0.sources : [];
  }
  // Pages the answer links to in its text are cited too.
  for (const m of text.matchAll(/\((https?:\/\/[^\s)]+)\)/g)) raw.push({ url: m[1] });
  const seen = new Set<string>();
  const sources: Source[] = [];
  for (const s of raw) {
    const url = String(s?.url ?? "").trim();
    const title = String(s?.title ?? "").slice(0, 200);
    // Without the page's address (addresses.ts) a source is known by its site and title.
    const site = /^https?:\/\//.test(url) ? cleanDomain(url) : s?.unknownAddress || s?.domain ? cleanDomain(s.domain) : null;
    const key = url || `${site} ${title}`;
    if (site === null || seen.has(key)) continue;
    seen.add(key);
    sources.push({ url: url.slice(0, 1000), title, domain: site, ...(site ? {} : { unknownAddress: true }) });
    if (sources.length >= 40) break;
  }
  return { text: text.slice(0, 20_000), sources };
}
// A brand is mentioned when one of its names appears as a whole word, outside links and addresses.
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function mentions(text: string, names: string[]) {
  const plain = text.replace(/\]\([^)]*\)/g, "]").replace(/https?:\/\/\S+/g, " ").replace(/\S+@\S+\.\S+/g, " ");
  return names.some((n) => n.length >= 3 && new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(n)}($|[^\\p{L}\\p{N}])`, "iu").test(plain));
}
// "shop.acme-tools.co.uk" → its domain, "acme-tools" and "acme tools", plus the project's own brand
// names. A name under four letters is too likely to match by chance and is left out.
export function brandNames(domain: string, extra: string[] = []) {
  const parts = cleanDomain(domain).split(".");
  const twoPart = parts.length > 2 && /^(co|com|org|net|ac|gov|edu)$/.test(parts[parts.length - 2]);
  const site = parts.slice(twoPart ? -3 : -2).join(".");
  const root = parts[parts.length - (twoPart ? 3 : 2)];
  const names = new Set([site, ...extra.map((e) => e.trim()).filter(Boolean)]);
  if (root && root.length >= 4) {
    names.add(root);
    names.add(root.replace(/-/g, " "));
  }
  return [...names];
}

export function startAiRun(store: Store, identity: Identity, projectId: unknown, input: { engines?: unknown } = {}) {
  const w = identity.workspace;
  const p = getProject(store, w, projectId);
  const busy = store.db.prepare("SELECT id FROM seo_ai_runs WHERE project_id=? AND status='running'").get(p.id) as any;
  if (busy) return { run: busy.id, note: "A run is already in progress." };
  const given = Array.isArray(input.engines) ? input.engines.map(String) : p.ai_engines;
  const engines = given.filter((e): e is Engine => (ENGINES as readonly string[]).includes(e));
  if (!engines.length) throw fail(`Pick engines from: ${ENGINES.join(", ")}.`, 400);
  const prompts = store.db.prepare("SELECT id, prompt FROM seo_prompts WHERE project_id=? ORDER BY id").all(p.id) as any[];
  if (!prompts.length) throw fail("Add prompts first: the questions your customers ask AI assistants.", 400);
  needCredit(store, w, aiEstimate(store, p, engines).usd, "this AI visibility run");
  const t = Date.now();
  const run = Number(store.db.prepare("INSERT INTO seo_ai_runs(workspace,project_id,status,engines,user,started_at) VALUES(?,?,?,?,?,?)").run(w, p.id, "running", JSON.stringify(engines), identity.user, t).lastInsertRowid);
  const ins = store.db.prepare("INSERT INTO seo_ai_answers(run_id,prompt_id,prompt,engine) VALUES(?,?,?,?)");
  store.db.exec("BEGIN");
  for (const q of prompts) for (const e of engines) ins.run(run, q.id, q.prompt, e);
  store.db.exec("COMMIT");
  return { run, answers: prompts.length * engines.length, note: "Answers come in over the next few minutes." };
}

let aiBusy = 0;
export async function processAi(store: Store, services: ServiceAdapters, max = 30) {
  const pending = store.db
    .prepare("SELECT a.*, r.workspace, r.project_id, r.user FROM seo_ai_answers a JOIN seo_ai_runs r ON r.id=a.run_id WHERE r.status='running' AND a.status='pending' ORDER BY a.id LIMIT ?")
    .all(Math.max(0, max)) as any[];
  const one = async (a: any) => {
    store.db.prepare("UPDATE seo_ai_answers SET status='asking', tries=tries+1 WHERE id=?").run(a.id);
    try {
      const identity = identityFor(store, a.user, a.workspace);
      if (!identity) throw fail("The person who started this run is no longer in the workspace.");
      const p = getProject(store, a.workspace, a.project_id);
      const engine = a.engine as Engine;
      const ctx = { store, services, identity };
      const r = await dfs(ctx, PATHS[engine], [await bodyFor(ctx, engine, p, a.prompt)]);
      const { text, sources } = answerOf(engine, r.result);
      const names = brandNames(p.domain, p.brands);
      const mentioned = mentions(text, names);
      const cited = citedIn(sources, p.domain);
      const others = p.competitors
        .map((d) => ({ domain: d, mentioned: mentions(text, brandNames(d)), cited: sources.some((s) => sameSite(s.domain, d)) }))
        .filter((o) => o.mentioned || o.cited);
      store.db
        .prepare("UPDATE seo_ai_answers SET status=?, mentioned=?, cited=?, others=?, answer=?, sources=?, error=NULL, done_at=? WHERE id=?")
        .run(text ? "done" : "empty", mentioned ? 1 : 0, cited === null ? null : cited ? 1 : 0, JSON.stringify(others), text, JSON.stringify(sources), Date.now(), a.id);
      store.db.prepare("UPDATE seo_ai_runs SET cost=cost+? WHERE id=?").run(r.cost, a.run_id);
    } catch (error) {
      const message = (error as any)?.safe ? (error as Error).message : "The answer couldn't be fetched.";
      const retry = a.tries < 2 && !(error as any)?.status?.toString().startsWith("4");
      store.db.prepare("UPDATE seo_ai_answers SET status=?, error=?, done_at=? WHERE id=?").run(retry ? "pending" : "failed", message.slice(0, 300), retry ? null : Date.now(), a.id);
    }
  };
  // A few at a time: live answers take up to two minutes each.
  const queue = [...pending];
  await Promise.all(
    Array.from({ length: Math.min(AI_PARALLEL, queue.length) }, async () => {
      aiBusy++;
      try {
        while (queue.length) await one(queue.shift()!);
      } finally {
        aiBusy--;
      }
    }),
  );
  // Runs with nothing left to ask are done.
  for (const run of store.db.prepare("SELECT id FROM seo_ai_runs WHERE status='running'").all() as any[]) {
    const left = (store.db.prepare("SELECT count(*) n FROM seo_ai_answers WHERE run_id=? AND status IN ('pending','asking')").get(run.id) as any).n;
    if (!left) store.db.prepare("UPDATE seo_ai_runs SET status='done', finished_at=? WHERE id=?").run(Date.now(), run.id);
  }
}

export function aiVisibility(store: Store, w: string, projectId: unknown, runId?: unknown) {
  const p = getProject(store, w, projectId);
  const run = (
    runId
      ? store.db.prepare("SELECT * FROM seo_ai_runs WHERE id=? AND project_id=?").get(Number(runId) || 0, p.id)
      : store.db.prepare("SELECT * FROM seo_ai_runs WHERE project_id=? ORDER BY id DESC LIMIT 1").get(p.id)
  ) as any;
  // The trend: each run's mention and citation rates, overall and per engine.
  const rate = (part: number | null, n: number) => (n ? Math.round(((part || 0) / n) * 100) : null);
  const runs = (store.db.prepare("SELECT id, status, engines, started_at, finished_at, cost FROM seo_ai_runs WHERE project_id=? ORDER BY id DESC LIMIT 26").all(p.id) as any[]).map((r) => {
    const s = store.db.prepare("SELECT count(*) n, sum(mentioned) m, sum(cited) c, count(cited) k FROM seo_ai_answers WHERE run_id=? AND status IN ('done','empty')").get(r.id) as any;
    const per = store.db.prepare("SELECT engine, count(*) n, sum(mentioned) m, sum(cited) c, count(cited) k FROM seo_ai_answers WHERE run_id=? AND status IN ('done','empty') GROUP BY engine").all(r.id) as any[];
    return {
      ...r,
      engines: JSON.parse(r.engines),
      answers: s.n || 0,
      mentionRate: rate(s.m, s.n),
      citationRate: rate(s.c, s.k),
      byEngine: Object.fromEntries(per.map((e) => [e.engine, { mentionRate: rate(e.m, e.n), citationRate: rate(e.c, e.k) }])),
    };
  });
  if (!run) return { project: p.id, run: null, runs, engines: [], prompts: [], competitors: [] };
  const answers = (store.db.prepare("SELECT id, prompt_id, prompt, engine, status, mentioned, cited, others, sources, error, answer FROM seo_ai_answers WHERE run_id=? ORDER BY prompt_id, engine").all(run.id) as any[]).map((a) => ({
    ...a,
    mentioned: a.mentioned == null ? null : !!a.mentioned,
    cited: a.cited == null ? null : !!a.cited,
    others: JSON.parse(a.others || "[]"),
    sources: JSON.parse(a.sources || "[]"),
  }));
  const engines = (JSON.parse(run.engines) as Engine[]).map((e) => {
    const mine = answers.filter((a) => a.engine === e && (a.status === "done" || a.status === "empty"));
    return {
      engine: e,
      name: ENGINE_NAMES[e],
      answers: mine.length,
      mentioned: mine.filter((a) => a.mentioned).length,
      cited: mine.filter((a) => a.cited).length,
      citedUnknown: mine.filter((a) => a.cited === null).length,
      failed: answers.filter((a) => a.engine === e && a.status === "failed").length,
    };
  });
  const byPrompt = new Map<number, any>();
  for (const a of answers) {
    const row = byPrompt.get(a.prompt_id) ?? { id: a.prompt_id, prompt: a.prompt, engines: {} as Record<string, any> };
    row.engines[a.engine] = { id: a.id, status: a.status, mentioned: a.mentioned, cited: a.cited, others: a.others.map((o: any) => o.domain), error: a.error };
    byPrompt.set(a.prompt_id, row);
  }
  const done = answers.filter((a) => a.status === "done" || a.status === "empty");
  const competitors = [p.domain, ...p.competitors].map((d) => {
    const own = d === p.domain;
    const m = done.filter((a) => (own ? a.mentioned : a.others.some((o: any) => o.domain === d && o.mentioned))).length;
    const c = done.filter((a) => (own ? a.cited : a.others.some((o: any) => o.domain === d && o.cited))).length;
    return { domain: d, own, mentioned: m, cited: c, share: done.length ? Math.round((m / done.length) * 100) : 0 };
  });
  // The pages AI engines cite most, across this run.
  const cites = new Map<string, number>();
  for (const a of done) for (const s of a.sources) if (s.domain) cites.set(s.domain, (cites.get(s.domain) || 0) + 1);
  const topSources = [...cites.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([domain, n]) => ({ domain, answers: n, own: sameSite(domain, p.domain) }));
  // Gaps: answers that name or cite a competitor but neither name nor cite the site.
  const gapMap = new Map<number, { id: number; prompt: string; engines: { engine: string; answer: number; competitors: string[] }[] }>();
  for (const a of done) {
    if (a.mentioned || a.cited !== false || !a.others.length) continue;
    const g = gapMap.get(a.prompt_id) ?? { id: a.prompt_id, prompt: String(a.prompt), engines: [] as { engine: string; answer: number; competitors: string[] }[] };
    g.engines.push({ engine: a.engine, answer: a.id, competitors: a.others.map((o: any) => o.domain) });
    gapMap.set(a.prompt_id, g);
  }
  const gaps = [...gapMap.values()].sort((x, y) => y.engines.length - x.engines.length);
  const pending = answers.filter((a) => a.status === "pending" || a.status === "asking").length;
  return { project: p.id, run: { ...run, engines: JSON.parse(run.engines), pending, total: answers.length }, runs, engines, prompts: [...byPrompt.values()], competitors, topSources, gaps };
}
export function aiAnswer(store: Store, w: string, answerId: unknown) {
  const a = store.db.prepare("SELECT a.*, r.workspace FROM seo_ai_answers a JOIN seo_ai_runs r ON r.id=a.run_id WHERE a.id=?").get(Number(answerId) || 0) as any;
  if (!a || a.workspace !== w) throw fail("No such answer.", 404);
  return { id: a.id, prompt: a.prompt, engine: a.engine, status: a.status, mentioned: a.mentioned == null ? null : !!a.mentioned, cited: a.cited == null ? null : !!a.cited, answer: a.answer, sources: JSON.parse(a.sources || "[]"), others: JSON.parse(a.others || "[]"), error: a.error };
}

// One prompt over time: each run's answer per engine, newest first.
export function promptHistory(store: Store, w: string, projectId: unknown, promptId: unknown) {
  const p = getProject(store, w, projectId);
  const q = store.db.prepare("SELECT id, prompt FROM seo_prompts WHERE id=? AND project_id=?").get(Number(promptId) || 0, p.id) as any;
  if (!q) throw fail("No such prompt in this project.", 404);
  const rows = store.db
    .prepare(
      `SELECT a.id, a.engine, a.status, a.mentioned, a.cited, a.others, a.error, r.id run, r.started_at FROM seo_ai_answers a JOIN seo_ai_runs r ON r.id=a.run_id
       WHERE a.prompt_id=? AND r.project_id=? AND r.id IN (SELECT DISTINCT run_id FROM seo_ai_answers WHERE prompt_id=? ORDER BY run_id DESC LIMIT 20) ORDER BY r.id DESC, a.engine`,
    )
    .all(q.id, p.id, q.id) as any[];
  const runs = new Map<number, { run: number; started_at: number; engines: Record<string, unknown> }>();
  for (const a of rows) {
    const r = runs.get(a.run) ?? { run: a.run as number, started_at: a.started_at as number, engines: {} as Record<string, unknown> };
    r.engines[a.engine] = { id: a.id, status: a.status, mentioned: a.mentioned == null ? null : !!a.mentioned, cited: a.cited == null ? null : !!a.cited, others: JSON.parse(a.others || "[]").map((o: any) => o.domain), error: a.error };
    runs.set(a.run, r);
  }
  const all = [...runs.values()];
  const answered = rows.filter((a) => a.status === "done" || a.status === "empty");
  const known = answered.filter((a) => a.cited !== null);
  return {
    prompt: q,
    runs: all,
    mentionRate: answered.length ? Math.round((answered.filter((a) => a.mentioned).length / answered.length) * 100) : null,
    citationRate: known.length ? Math.round((known.filter((a) => a.cited).length / known.length) * 100) : null,
  };
}

// Questions worth tracking: written by an AI model from the project's keywords (paid from the
// workspace's credit), or, with AI models off, built from the keywords. Nothing is saved; the
// caller adds the ones it wants with add_prompts.
export async function suggestPrompts(ctx: Ctx, projectId: unknown, input: { keywords?: unknown; count?: unknown } = {}) {
  const { store, identity } = ctx;
  const p = getProject(store, identity.workspace, projectId);
  const count = Math.max(5, Math.min(30, Number(input.count) || 15));
  const given = (Array.isArray(input.keywords) ? input.keywords : typeof input.keywords === "string" ? input.keywords.split(/[\n,]/) : []).map((k) => String(k).trim().toLowerCase()).filter(Boolean).slice(0, 20);
  const seeds = given.length
    ? given
    : (store.db.prepare("SELECT keyword FROM seo_keywords WHERE project_id=? ORDER BY tracked DESC, coalesce(volume,0) DESC LIMIT 15").all(p.id) as any[]).map((r) => r.keyword as string);
  if (!seeds.length) throw fail("Give some keywords, or save keywords to the project first.", 400);
  const have = new Set((store.db.prepare("SELECT prompt FROM seo_prompts WHERE project_id=?").all(p.id) as any[]).map((r) => String(r.prompt).toLowerCase()));
  const fresh = (list: string[]) => [...new Set(list.map((x) => x.replace(/\s+/g, " ").trim()).filter((x) => x.length >= 8 && x.length <= 300 && !have.has(x.toLowerCase())))].slice(0, count);
  const model = defaultModel(store, "text");
  if (model) {
    try {
      const out = await generate(
        store,
        identity,
        {
          model,
          json: true,
          maxTokens: 1500,
          temperature: 0.6,
          system: "You write the questions real people type into ChatGPT, Gemini, Claude or Perplexity when looking for a product or service. Reply with JSON: {\"prompts\": [strings]}.",
          prompt: `${contextBrief(p) ? `About the business:\n${contextBrief(p)}\n` : ""}Market: ${marketLabel(p)}. The site is ${p.domain}${p.brands.length ? ` (${p.brands.join(", ")})` : ""}; never name it or its competitors (${p.competitors.join(", ") || "none given"}).\nTopics: ${seeds.join("; ")}.\nWrite ${count} varied questions a buyer would ask an AI assistant about these topics: recommendations ("best ..."), comparisons, "how to choose", problems the product solves. One question each, natural wording, in the market's language.`,
        },
        "console",
      );
      const parsed = JSON.parse(out.text.replace(/^```(json)?|```$/g, "").trim());
      const prompts = fresh(Array.isArray(parsed?.prompts) ? parsed.prompts.map(String) : []);
      if (prompts.length) return { prompts, via: "ai", model, cost: out.costMicro / 1_000_000 };
    } catch (error) {
      if ((error as any)?.status === 402) throw error;
      // Otherwise fall back to questions built from the keywords.
    }
  }
  const forms = ["best {k}", "what is the best {k} in {y}", "{k} recommendations", "how to choose {k}", "top rated {k}", "is {k} worth it"];
  const year = new Date().getUTCFullYear();
  const prompts = fresh(seeds.flatMap((k, i) => [forms[i % forms.length], forms[(i + 3) % forms.length]].map((f) => f.replace("{k}", k).replace("{y}", String(year)))));
  return { prompts, via: "keywords", cost: 0 };
}

// ── Schedules ────────────────────────────────────────────────────────────────
async function runSchedules(store: Store, services: ServiceAdapters) {
  const t = Date.now();
  const due = store.db
    .prepare("SELECT * FROM seo_projects WHERE deleted_at IS NULL AND ((rank_schedule<>'off' AND rank_next_at<=?) OR (ai_schedule<>'off' AND ai_next_at<=?) OR (audit_schedule<>'off' AND audit_next_at<=?))")
    .all(t, t, t) as any[];
  for (const row of due) {
    // Left due: each check runs once when the plan is back.
    if (!mayUse(store, row.workspace, "seo.schedules")) continue;
    const identity = identityFor(store, row.schedule_user, row.workspace);
    const setError = (m: string) => store.db.prepare("UPDATE seo_projects SET schedule_error=? WHERE id=?").run(m.slice(0, 300), row.id);
    if (row.rank_schedule !== "off" && row.rank_next_at <= t) {
      store.db.prepare("UPDATE seo_projects SET rank_next_at=? WHERE id=?").run(t + (row.rank_schedule === "daily" ? DAY : 7 * DAY), row.id);
      if (!identity) setError("The person who set the schedule left the workspace. Set it again.");
      else
        await checkRankings({ store, services, identity }, row.id).then(
          () => store.db.prepare("UPDATE seo_projects SET schedule_error=NULL WHERE id=?").run(row.id),
          (e) => setError(`Scheduled rank check: ${(e as Error).message}`),
        );
    }
    if (row.audit_schedule !== "off" && row.audit_next_at <= t) {
      store.db.prepare("UPDATE seo_projects SET audit_next_at=? WHERE id=?").run(t + (row.audit_schedule === "monthly" ? 30 * DAY : 7 * DAY), row.id);
      if (!identity) setError("The person who set the schedule left the workspace. Set it again.");
      else {
        try {
          startAudit(store, identity, row.id, { max_pages: row.audit_pages, lighthouse: row.audit_lighthouse }, services);
        } catch (e) {
          setError(`Scheduled audit: ${(e as Error).message}`);
        }
      }
    }
    if (row.ai_schedule !== "off" && row.ai_next_at <= t) {
      store.db.prepare("UPDATE seo_projects SET ai_next_at=? WHERE id=?").run(t + 7 * DAY, row.id);
      if (!identity) setError("The person who set the schedule left the workspace. Set it again.");
      else {
        try {
          startAiRun(store, identity, row.id);
        } catch (e) {
          setError(`Scheduled AI visibility run: ${(e as Error).message}`);
        }
      }
    }
  }
}

let ticking = false,
  pruned = 0;
export async function seoTick(store: Store, services: ServiceAdapters) {
  if (ticking) return;
  ticking = true;
  try {
    failStaleAudits(store);
    // Answers left mid-question by a restart are asked again.
    if (!aiBusy) store.db.prepare("UPDATE seo_ai_answers SET status='pending' WHERE status='asking'").run();
    await runSchedules(store, services);
    localTick(store, services, personIn);
    await collectRanks(store, services);
    kickRanks(store, services);
    if (!aiBusy) await processAi(store, services);
    if (Date.now() - pruned > DAY) {
      pruned = Date.now();
      pruneDfs(store);
    }
  } catch (error) {
    console.warn(`[seo] tick failed: ${(error as Error).message}`);
  } finally {
    ticking = false;
  }
}
export function startSeoEngine(store: Store, services: ServiceAdapters) {
  const timer = setInterval(() => void seoTick(store, services), TICK);
  timer.unref();
  return timer;
}
// An AI run asked for now starts answering without waiting for the next tick.
export const kickAi = (store: Store, services: ServiceAdapters) => {
  if (!aiBusy) void processAi(store, services).catch(() => undefined);
};
