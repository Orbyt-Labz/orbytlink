// ── The OrbytLink apps runner (workerd) ───────────────────────────────────────
// Only the gateway talks to this worker. For each request it is told which app, version, workspace
// and person it is for; it loads that app version's code into its own isolate (cached by version),
// with no network of its own, and hands the app one binding, OL. Everything OL does comes back
// here first:
//   sql / batch   the app's own SQLite database for this workspace: a Durable Object per
//                 (app, workspace), so no app ever sees another's data
//   tool / http / log   forwarded to the gateway with a short-lived pass the gateway signed for
//                 this request; the gateway adds credentials, checks hosts and charges credit
// The app code never sees the pass, the workspace's id or any key: it holds only a random handle
// that is good for the life of its request.
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

const MAX_SQL_ROWS = 10_000;
const HANDLE_GRACE_MS = 60_000; // waitUntil work may finish after the response
const requests = new Map(); // handle -> { app, workspace, cap, expires }

const WRAPPER = `import app from "./app.js";
const call = (host, handle, method, args) => host.call(handle, method, args);
function client(host, handle, user, base) {
  return {
    user,
    base,
    sql: (query, ...params) => call(host, handle, "sql", { query, params }),
    first: async (query, ...params) => (await call(host, handle, "sql", { query, params })).rows[0] ?? null,
    batch: (statements) => call(host, handle, "batch", { statements }),
    tool: (name, args = {}) => call(host, handle, "tool", { name, args }),
    http: async (url, init = {}) => {
      const r = await call(host, handle, "http", { url: String(url), method: init.method, headers: init.headers, body: init.body });
      return new Response(r.body, { status: r.status, headers: r.headers });
    },
    log: (...parts) => call(host, handle, "log", { level: "info", message: parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ") }),
    error: (...parts) => call(host, handle, "log", { level: "error", message: parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ") }),
  };
}
export default {
  async fetch(request, env, ctx) {
    const { handle, user, base } = ctx.props;
    const OL = client(env.HOST, handle, user, base);
    if (typeof app?.fetch !== "function") return new Response("This app has no fetch handler: app.js must export default { async fetch(request, env) {...} }", { status: 500 });
    try {
      return await app.fetch(request, { OL }, ctx);
    } catch (error) {
      await OL.error("Unhandled error:", String(error?.stack || error)).catch(() => {});
      return new Response("The app failed while handling this request. Its log has the details.", { status: 500 });
    }
  },
};`;

// The app's data: one SQLite database per (app, workspace). workerd stores it on disk and refuses
// ATTACH, PRAGMAs that could reach other files, and extensions.
export class AppData extends DurableObject {
  sql(query, params = []) {
    const cursor = this.ctx.storage.sql.exec(query, ...params);
    const rows = [];
    for (const row of cursor) {
      rows.push(row);
      if (rows.length > MAX_SQL_ROWS) throw new Error(`A query may return at most ${MAX_SQL_ROWS} rows; add LIMIT`);
    }
    return { rows, changes: cursor.rowsWritten, size: this.ctx.storage.sql.databaseSize };
  }
  batch(statements) {
    return this.ctx.storage.transactionSync(() => statements.map((s) => this.sql(s.query, s.params || [])));
  }
}

// What an app calls: OL.* in the app's isolate arrives here as host.call(handle, method, args).
export class Host extends WorkerEntrypoint {
  async call(handle, method, args = {}) {
    const r = requests.get(handle);
    if (!r || r.expires < Date.now() || r.app !== this.ctx.props.app) throw new Error("This request has finished; OrbytLink calls work only while a request is being handled");
    if (method === "sql" || method === "batch") {
      const db = this.env.DATA.get(this.env.DATA.idFromName(`${r.app}:${r.workspace}`));
      try {
        if (method === "sql") return await db.sql(String(args.query ?? ""), Array.isArray(args.params) ? args.params : []);
        if (!Array.isArray(args.statements) || args.statements.length > 500) throw new Error("batch takes a list of at most 500 {query, params}");
        return await db.batch(args.statements.map((s) => ({ query: String(s?.query ?? ""), params: Array.isArray(s?.params) ? s.params : [] })));
      } catch (error) {
        throw new Error(String(error?.message || error).replace(/^Error: /, ""));
      }
    }
    const res = await this.env.GATEWAY.fetch("http://gateway/internal/apps/rpc", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ol-runner": this.env.RUNNER_SECRET, "x-ol-cap": r.cap },
      body: JSON.stringify({ method, args }),
    });
    const body = await res.json().catch(() => ({ error: `OrbytLink answered ${res.status}` }));
    if (!res.ok) throw new Error(body.error || `OrbytLink answered ${res.status}`);
    return body.result;
  }
}

const TYPES = { js: "js", mjs: "js", json: "json" };
function modulesOf(files) {
  const modules = { "__orbytlink.js": { js: WRAPPER } };
  for (const [path, content] of Object.entries(files)) {
    const ext = path.split(".").pop().toLowerCase();
    const kind = TYPES[ext] ?? "text";
    modules[path] = kind === "json" ? { json: JSON.parse(content) } : { [kind]: content };
  }
  return modules;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/__health") return new Response("ok");
    if (!env.RUNNER_SECRET || request.headers.get("x-ol-runner") !== env.RUNNER_SECRET) return new Response("Not found", { status: 404 });
    const h = (n) => request.headers.get(`x-ol-${n}`) || "";
    const app = h("app"), version = h("version"), workspace = h("workspace"), cap = h("cap");
    if (!/^[\w-]{1,64}$/.test(app) || !/^\d{1,9}$/.test(version) || !workspace || !cap) return new Response("Bad request", { status: 400 });
    const worker = env.LOADER.get(`${app}@${version}`, async () => {
      const r = await env.GATEWAY.fetch("http://gateway/internal/apps/code", { headers: { "x-ol-runner": env.RUNNER_SECRET, "x-ol-cap": cap } });
      if (!r.ok) throw new Error(`Could not load the app's code (${r.status})`);
      const { files } = await r.json();
      return {
        compatibilityDate: "2026-01-01",
        mainModule: "__orbytlink.js",
        modules: modulesOf(files),
        env: { HOST: ctx.exports.Host({ props: { app } }) },
        globalOutbound: null,
      };
    });
    const now = Date.now();
    for (const [k, r] of requests) if (r.expires < now) requests.delete(k);
    const handle = crypto.randomUUID();
    const entry = { app, workspace, cap, expires: now + 5 * 60_000 };
    requests.set(handle, entry);
    let user = null;
    try {
      user = JSON.parse(h("user") || "null");
    } catch {
      user = null; // not JSON: the app sees no user
    }
    const headers = new Headers(request.headers);
    for (const k of [...headers.keys()]) if (k.startsWith("x-ol-")) headers.delete(k);
    const forwarded = new Request(request.url, { method: request.method, headers, body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body, redirect: "manual" });
    try {
      return await worker.getEntrypoint(undefined, { props: { handle, user, base: h("base") || "/" } }).fetch(forwarded);
    } catch (error) {
      return new Response(`The app could not run: ${String(error?.message || error)}`, { status: 502 });
    } finally {
      // Work the app left running (ctx.waitUntil) gets a minute more; then the handle is swept.
      entry.expires = Math.min(entry.expires, Date.now() + HANDLE_GRACE_MS);
    }
  },
};
