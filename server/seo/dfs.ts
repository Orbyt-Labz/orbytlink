// DataForSEO for SEO, from one of two places:
//  - by default, OrbytLink's Instant catalog: no setup, each call paid from the workspace's
//    OrbytLink credit at the Instant price (callInstant charges, logs and records it);
//  - the workspace's own DataForSEO connection (Catalog → DataForSEO), when it has one: then its
//    DataForSEO account pays, and calls run through the gateway like an agent's (activity log, a
//    disabled tool stays disabled). Its v3 MCP server's one api_request tool reaches any endpoint.
// Calls run as the person using SEO, or for scheduled checks as the person who set them up.
// Results are kept for a while (seo_cache), so asking the same question twice doesn't pay twice,
// and what each call cost the workspace is recorded (seo_spend) to show what SEO has spent.
import { createHash } from "node:crypto";
import type { Store, Row } from "../store.js";
import type { Identity } from "../schema.js";
import type { ServiceAdapters } from "../adapters.js";
import { callGatewayTool, gatewayTools } from "../gateway.js";
import { callInstant, instantConfigured, instantEndpoint } from "../instant.js";
import { aiSummary, creditLink } from "../ai.js";
import { askForAddresses, realAddresses } from "./addresses.js";

export const fail = (message: string, status = 409) => Object.assign(new Error(message), { status, safe: true });
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
// Whole results come back to this code, never to an agent; DataForSEO pages stay well under this.
const RESULT_LIMIT = 6_000_000;

export type Ctx = { store: Store; services: ServiceAdapters; identity: Identity };
export type Task = { id?: string; status_code?: number; status_message?: string; cost?: number; result?: any[] | null; data?: Record<string, unknown>; path?: string[] };
export type Answer = { tasks: Task[]; result: any[]; cost: number; cached: boolean };

export function initDfsTables(store: Store) {
  store.db.exec(`
CREATE TABLE IF NOT EXISTS seo_cache(workspace TEXT NOT NULL, key TEXT NOT NULL, path TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(workspace, key));
CREATE INDEX IF NOT EXISTS seo_cache_age ON seo_cache(created_at);
CREATE TABLE IF NOT EXISTS seo_spend(id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, path TEXT NOT NULL, cost REAL NOT NULL, user TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS seo_spend_ws ON seo_spend(workspace, at);`);
}

// ── The connection ───────────────────────────────────────────────────────────
const hostOf = (endpoint: unknown) => {
  try {
    return new URL(String(endpoint)).hostname.toLowerCase();
  } catch {
    return "";
  }
};
export const isDataForSeo = (c: Row) => /(^|\.)dataforseo\.com$/.test(hostOf(c.endpoint));

export type Own = { state: "ready"; tool: string; name: string } | { state: "missing" | "old" | "off"; name?: string };
// The workspace's own DataForSEO connection: ready when it is connected, enabled and offers
// api_request (the v3 server). The older server (one tool per endpoint, at /mcp) needs reconnecting.
export function ownConnection(store: Store, w: string): Own {
  const entry = gatewayTools(store, w).find((t) => isDataForSeo(t.connection) && t.tool.name === "api_request");
  if (entry) return { state: "ready", tool: entry.name, name: entry.connection.name };
  const any = store.list(w, "connections").find(isDataForSeo);
  if (!any) return { state: "missing" };
  if (any.enabled && any.status === "Connected" && (any.tools || []).length && !(any.tools || []).some((t: any) => t.name === "api_request")) return { state: "old", name: any.name };
  return { state: "off", name: any.name };
}

// Where SEO's data comes from: the workspace's own DataForSEO account when it has connected one,
// otherwise OrbytLink's Instant catalog on the workspace's credit.
export type Source = { via: "own"; tool: string; name: string } | { via: "instant" } | { via: "none"; hint: string };
export function source(store: Store, w: string): Source {
  const own = ownConnection(store, w);
  if (own.state === "ready") return { via: "own", tool: own.tool, name: own.name };
  if (instantConfigured()) return { via: "instant" };
  return { via: "none", hint: own.state === "missing" ? "SEO data isn't switched on for this OrbytLink server. Connect your own DataForSEO account instead: OrbytLink → Catalog → DataForSEO." : OWN_HINT[own.state] };
}
const OWN_HINT = {
  old: "This DataForSEO connection uses DataForSEO's old MCP server. Remove it and connect DataForSEO again from the Catalog.",
  off: "The DataForSEO connection is turned off or needs signing in again. Open OrbytLink → Connections to fix it.",
};
// For the page: where data comes from, said plainly.
export function sourceInfo(store: Store, w: string) {
  const s = source(store, w);
  const own = ownConnection(store, w);
  return {
    ready: s.via !== "none",
    via: s.via,
    ...(s.via === "own" ? { name: s.name } : {}),
    ...(s.via === "none" ? { hint: s.hint } : {}),
    // A connection of its own that isn't usable, while Instant serves meanwhile.
    ...(s.via === "instant" && own.state !== "missing" ? { ownProblem: OWN_HINT[own.state as "old" | "off"] } : {}),
  };
}
const v3less = (path: string) => path.replace(/^\/v3(?=\/)/, "");
// What one call costs the workspace through Instant (USD), or undefined if Instant doesn't serve it.
export function instantPrice(store: Store, path: string, method = "POST") {
  const e = instantEndpoint(store, "dataforseo", method, v3less(path));
  return e ? e.micro / 1_000_000 : undefined;
}

// Background jobs (rank checks, AI runs, grid scans, Lighthouse) are paid call by call after they
// start; on OrbytLink credit they're refused up front if the balance can't cover the estimate, so
// the person (or agent) hears it now rather than finding a failed job later.
export function needCredit(store: Store, w: string, usd: number, what: string) {
  if (source(store, w).via !== "instant" || usd <= 0) return;
  const s = aiSummary(store, w);
  if (!s.enabled) throw fail("An admin has turned paid tools off for this workspace.", 403);
  if (s.balance < Math.round(usd * 1_000_000))
    throw fail(`Not enough credit: ${what} costs about $${usd.toFixed(4)} and the balance is $${(s.balance / 1_000_000).toFixed(2)}. An admin can add credit at ${creditLink()}.`, 402);
}

// ── Errors DataForSEO answers with ───────────────────────────────────────────
// https://docs.dataforseo.com/v3/appendix/errors/
function explain(code: number | undefined, message: string | undefined, via: Source["via"] = "own") {
  const m = String(message || "DataForSEO refused the request").slice(0, 300);
  // Through Instant the account is OrbytLink's, not the workspace's: nothing for them to fix.
  if (via === "instant" && code && [40100, 40101, 40200, 40210, 40204].includes(code)) return "This SEO data is briefly unavailable. Try again later.";
  if (code === 40100 || code === 40101) return "DataForSEO rejected the sign-in. Connect DataForSEO again from the Catalog.";
  if (code === 40200 || code === 40210) return "The DataForSEO account is out of balance. Add funds at app.dataforseo.com, then try again.";
  if (code === 40204) return `DataForSEO: ${m} (this API needs to be turned on in your DataForSEO plan).`;
  if (code === 40202 || code === 40209) return "DataForSEO is busy for this account (too many requests at once). Try again in a minute.";
  return `DataForSEO: ${m}`;
}
const NO_RESULTS = 40102; // "No Search Results": a valid, empty answer.
const QUEUED = new Set([40601, 40602]); // task handed / in queue: not ready yet.

// The JSON body in a tool result: api_request puts warnings first, then the response.
function bodyOf(result: any): any {
  const texts: string[] = (Array.isArray(result?.content) ? result.content : []).filter((c: any) => c?.type === "text").map((c: any) => String(c.text));
  for (let i = texts.length - 1; i >= 0; i--) {
    try {
      const v = JSON.parse(texts[i]);
      if (v && typeof v === "object") return v;
    } catch {
      // Not JSON: a warning or an error sentence.
    }
  }
  const said = texts.join(" ").replace(/^Error:\s*/, "").trim();
  if (/Authorization (required|expired|denied)/i.test(said)) throw fail("DataForSEO needs signing in again: OrbytLink → Connections → DataForSEO.", 412);
  throw fail(said ? `DataForSEO: ${said.slice(0, 300)}` : "DataForSEO didn't answer. Try again.", 502);
}

const keyOf = (method: string, path: string, body: unknown) => createHash("sha256").update(`${method} ${path} ${JSON.stringify(body ?? null)}`).digest("hex").slice(0, 40);

export type RequestOpts = {
  method?: "GET" | "POST";
  // How long an answer may be reused; 0 asks DataForSEO every time.
  cacheFor?: number;
  // task_get: a task still in DataForSEO's queue is an answer here, not an error.
  queued?: boolean;
};

// One DataForSEO call. Throws a sentence fit to show the person when DataForSEO refuses.
export async function dfs(ctx: Ctx, path: string, body?: unknown[], opts: RequestOpts = {}): Promise<Answer> {
  const { store, services, identity } = ctx;
  const w = identity.workspace;
  body = askForAddresses(path, body);
  const method = opts.method ?? (body ? "POST" : "GET");
  const key = keyOf(method, path, body);
  if (opts.cacheFor) {
    const hit = store.db.prepare("SELECT data, created_at FROM seo_cache WHERE workspace=? AND key=?").get(w, key) as { data: string; created_at: number } | undefined;
    if (hit && hit.created_at > Date.now() - opts.cacheFor) {
      const tasks = realAddresses(JSON.parse(hit.data) as Task[]);
      return { tasks, result: tasks[0]?.result ?? [], cost: 0, cached: true };
    }
  }
  const src = source(store, w);
  let env: any, cost: number;
  if (src.via === "own") {
    const raw = await callGatewayTool(store, services, identity, src.tool, { method, path, ...(body ? { data: body } : {}), noAiMode: true }, { resultLimit: RESULT_LIMIT });
    env = bodyOf(raw);
    cost = Number(env.cost) || 0;
  } else if (src.via === "instant") {
    const e = instantEndpoint(store, "dataforseo", method, v3less(path));
    if (!e) throw fail("This part of SEO needs your own DataForSEO account: connect it from OrbytLink → Catalog → DataForSEO.", 412);
    const r = await callInstant(store, identity, { id: e.id, ...(body ? { body } : {}) }, "agent");
    env = r.result && typeof r.result === "object" ? r.result : {};
    cost = r.costUsd;
  } else throw fail(src.hint, 412);
  if (cost > 0) store.db.prepare("INSERT INTO seo_spend(workspace,path,cost,user,at) VALUES(?,?,?,?,?)").run(w, path.slice(0, 200), cost, identity.user, Date.now());
  if (env.status_code !== 20000) throw fail(explain(env.status_code, env.status_message, src.via), env.status_code === 40200 || env.status_code === 40210 ? 402 : 502);
  const tasks: Task[] = realAddresses(Array.isArray(env.tasks) ? env.tasks : []);
  const first = tasks[0];
  // Batches (task_post) report each task on its own; the caller reads them.
  if (tasks.length === 1 && first) {
    const code = first.status_code;
    if (code === NO_RESULTS) first.result = [];
    else if (opts.queued && code && QUEUED.has(code)) first.result = null;
    else if (code !== 20000 && code !== 20100) throw fail(explain(code, first.status_message, src.via), code === 40200 || code === 40210 ? 402 : 502);
  }
  if (opts.cacheFor && tasks.length && tasks.every((t) => t.status_code === 20000 || t.status_code === NO_RESULTS)) {
    store.db.prepare("INSERT OR REPLACE INTO seo_cache(workspace,key,path,data,created_at) VALUES(?,?,?,?,?)").run(w, key, path.slice(0, 200), JSON.stringify(tasks), Date.now());
  }
  return { tasks, result: first?.result ?? [], cost, cached: false };
}

// ── Spend ────────────────────────────────────────────────────────────────────
export function spend(store: Store, w: string) {
  const start = new Date();
  const month = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1);
  const sum = (since: number) => Number((store.db.prepare("SELECT coalesce(sum(cost),0) s FROM seo_spend WHERE workspace=? AND at>=?").get(w, since) as any).s) || 0;
  const round = (n: number) => Math.round(n * 10000) / 10000;
  return { today: round(sum(Date.now() - DAY)), month: round(sum(month)), last30: round(sum(Date.now() - 30 * DAY)) };
}
export function spendLog(store: Store, w: string, limit = 50) {
  return store.db.prepare("SELECT path, cost, user, at FROM seo_spend WHERE workspace=? ORDER BY at DESC LIMIT ?").all(w, limit);
}

// Old cached answers are dropped once a day's worth of passes has gone by; spend is kept a year.
export function pruneDfs(store: Store) {
  store.db.prepare("DELETE FROM seo_cache WHERE created_at < ?").run(Date.now() - 31 * DAY);
  store.db.prepare("DELETE FROM seo_spend WHERE at < ?").run(Date.now() - 366 * DAY);
}

// ── Reading results ──────────────────────────────────────────────────────────
export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const items = (result: any[]): any[] => (Array.isArray(result?.[0]?.items) ? result[0].items : []);
// The registrable part of a host, for matching a project's domain in results: "www.shop.example.com" → "shop.example.com".
export function cleanDomain(value: unknown) {
  let s = String(value ?? "").trim().toLowerCase();
  if (!s) return "";
  try {
    s = new URL(/^[a-z]+:\/\//.test(s) ? s : `https://${s}`).hostname;
  } catch {
    return "";
  }
  return s.replace(/^www\./, "").replace(/\.$/, "");
}
// A result's domain belongs to the target when it is the target or a subdomain of it.
export const sameSite = (domain: unknown, target: string) => {
  const d = cleanDomain(domain);
  return !!d && !!target && (d === target || d.endsWith(`.${target}`));
};
