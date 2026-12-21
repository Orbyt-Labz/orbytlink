// ── The OrbytLink apps runner (workerd) ───────────────────────────────────────
// Only the gateway talks to this worker. For each request it is told which app, version and
// database (a workspace's live data, or a draft's test data) it is for, and what kind of request
// it is: a person's (fetch), a public one, a background job, a look at what the code declares
// (describe), or emptying test data (reset). It loads that app version's code into its own
// isolate (cached by version), with no network of its own, and hands the app one binding, OL.
// Everything OL does comes back here first:
//   sql / batch   the app's own SQLite database: a Durable Object per (app, workspace[, draft]),
//                 so no app ever sees another's data, and tests never touch live data
//   anything else forwarded to the gateway with a short-lived pass the gateway signed for this
//                 request; the gateway adds credentials, checks hosts and charges credit
// The app code never sees the pass, the workspace's id or any key: it holds only a random handle
// that is good for the life of its request.
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

const MAX_SQL_ROWS = 10_000;
const HANDLE_GRACE_MS = 60_000; // waitUntil work may finish after the response
const requests = new Map(); // handle -> { app, db, cap, expires }

const WRAPPER = `import * as mod from "./app.js";
const app = mod.default;
const call = (host, handle, method, args) => host.call(handle, method, args);
const text = (parts) => parts.map((p) => (typeof p === "string" ? p : p instanceof Error ? String(p.stack || p) : JSON.stringify(p))).join(" ");
function client(host, handle, props) {
  const c = (method, args) => call(host, handle, method, args);
  return {
    user: props.user,
    base: props.base,
    publicUrl: props.publicUrl,
    mode: props.mode,
    sql: (query, ...params) => c("sql", { query, params }),
    first: async (query, ...params) => (await c("sql", { query, params })).rows[0] ?? null,
    batch: (statements) => c("batch", { statements }),
    tool: (name, args = {}) => c("tool", { name, args }),
    http: async (url, init = {}) => {
      const r = await c("http", { url: String(url), method: init.method, headers: init.headers, body: init.body });
      return new Response(r.body, { status: r.status, headers: r.headers });
    },
    secret: (name) => c("secret", { name }),
    accounts: (kind = "gmail") => c("accounts", { kind }),
    jobs: {
      start: (name, input = null, options = {}) => c("job.start", { name, input, key: options.key, delay: options.delay }),
      get: (job) => c("job.get", { job }),
      cancel: (job) => c("job.cancel", { job }),
    },
    log: (...parts) => c("log", { level: "info", message: text(parts) }),
    error: (...parts) => c("log", { level: "error", message: text(parts) }),
  };
}
const SLEEP = Symbol("sleep");
const toMs = (d) => {
  if (typeof d === "number" && d >= 0) return d;
  const m = /^(\\d+(?:\\.\\d+)?)\\s*(ms|s|m|h|d)$/.exec(String(d).trim());
  if (!m) throw new Error('A sleep is milliseconds or like "30s", "5m", "2h", "3d"');
  return Number(m[1]) * { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 }[m[2]];
};
// A job's steps: done ones return what they returned the first time.
function stepper(c, done) {
  const seen = new Set();
  const named = (name) => {
    name = String(name);
    if (!name) throw new Error("Give each step a name");
    if (seen.has(name)) throw new Error('Two steps in this job are named "' + name + '": give each step its own name (add a number, like "email-" + i)');
    seen.add(name);
    return name;
  };
  return {
    async run(name, fn) {
      name = named(name);
      if (Object.hasOwn(done, name)) return done[name];
      const value = await fn();
      const saved = value === undefined ? null : JSON.parse(JSON.stringify(value));
      await c("step", { name, value: saved });
      done[name] = saved;
      return saved;
    },
    async sleep(name, duration) {
      name = named(name);
      if (Object.hasOwn(done, name)) return;
      await c("step", { name, value: null, wake: Date.now() + toMs(duration) });
      throw SLEEP;
    },
    async sleepUntil(name, when) {
      name = named(name);
      if (Object.hasOwn(done, name)) return;
      const wake = new Date(when).getTime();
      if (!Number.isFinite(wake)) throw new Error("sleepUntil takes a date or a time in milliseconds");
      await c("step", { name, value: null, wake });
      throw SLEEP;
    },
  };
}
export default {
  async fetch(request, env, ctx) {
    const props = ctx.props;
    const OL = client(env.HOST, props.handle, props);
    const c = (method, args) => call(env.HOST, props.handle, method, args);
    if (props.kind === "describe")
      return Response.json({
        fetch: typeof app?.fetch === "function",
        public: typeof app?.public === "function",
        jobs: mod.jobs && typeof mod.jobs === "object" ? Object.keys(mod.jobs).filter((k) => typeof mod.jobs[k] === "function") : [],
        schedules: Array.isArray(mod.schedules) ? mod.schedules : [],
        secrets: Array.isArray(mod.secrets) ? mod.secrets : [],
      });
    if (props.kind === "job") {
      const { job, input, steps } = await request.json();
      const fn = mod.jobs?.[job];
      if (typeof fn !== "function") return Response.json({ outcome: "error", final: true, error: "This app has no job named " + job + ": export const jobs = { " + job + ": async (input, step, env) => {...} }" });
      try {
        const result = await fn(input, stepper(c, steps || {}), { OL });
        return Response.json({ outcome: "done", result: result === undefined ? null : result });
      } catch (error) {
        if (error === SLEEP) return Response.json({ outcome: "sleep" });
        return Response.json({ outcome: "error", error: String(error?.stack || error) });
      }
    }
    const handler = props.kind === "public" ? app?.public : app?.fetch;
    if (typeof handler !== "function")
      return props.kind === "public"
        ? new Response("Not found", { status: 404 })
        : new Response("This app has no fetch handler: app.js must export default { async fetch(request, env) {...} }", { status: 500 });
    try {
      return await handler.call(app, request, { OL }, ctx);
    } catch (error) {
      await OL.error("Unhandled error:", String(error?.stack || error)).catch(() => {});
      return new Response("The app failed while handling this request. Its log has the details.", { status: 500 });
    }
  },
};`;

// The app's data: one SQLite database per (app, workspace), and one per (app, workspace) for a
// draft's tests. workerd stores it on disk and refuses ATTACH, PRAGMAs that could reach other
// files, and extensions.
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
  // Only ever called for a draft's test database.
  async reset() {
    await this.ctx.storage.deleteAll();
    return { ok: true };
  }
}

// What an app calls: OL.* in the app's isolate arrives here as host.call(handle, method, args).
export class Host extends WorkerEntrypoint {
  async call(handle, method, args = {}) {
    const r = requests.get(handle);
    if (!r || r.expires < Date.now() || r.app !== this.ctx.props.app) throw new Error("This request has finished; OrbytLink calls work only while a request is being handled");
    if (method === "sql" || method === "batch") {
      const db = this.env.DATA.get(this.env.DATA.idFromName(`${r.app}:${r.db}`));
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
function modulesOf({ files, bundle }) {
  const modules = { "__orbytlink.js": { js: WRAPPER } };
  // An app with npm packages comes as one bundled module.
  if (bundle) {
    modules["app.js"] = { js: bundle };
    return modules;
  }
  for (const [path, content] of Object.entries(files)) {
    const ext = path.split(".").pop().toLowerCase();
    const kind = TYPES[ext] ?? "text";
    modules[path] = kind === "json" ? { json: JSON.parse(content) } : { [kind]: content };
  }
  return modules;
}

const KINDS = ["fetch", "public", "job", "describe", "reset"];
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/__health") return new Response("ok");
    if (!env.RUNNER_SECRET || request.headers.get("x-ol-runner") !== env.RUNNER_SECRET) return new Response("Not found", { status: 404 });
    const h = (n) => request.headers.get(`x-ol-${n}`) || "";
    const app = h("app"),
      version = h("version"),
      db = h("db"),
      cap = h("cap"),
      kind = h("kind") || "fetch",
      mode = h("mode") === "draft" ? "draft" : "live";
    if (!/^[\w-]{1,64}$/.test(app) || !/^\d{1,9}$/.test(version) || !db || !cap || !KINDS.includes(kind)) return new Response("Bad request", { status: 400 });
    if (kind === "reset") {
      if (!db.endsWith(":draft")) return new Response("Only test data can be emptied", { status: 400 });
      await env.DATA.get(env.DATA.idFromName(`${app}:${db}`)).reset();
      return Response.json({ ok: true });
    }
    const worker = env.LOADER.get(`${app}@${version}`, async () => {
      const r = await env.GATEWAY.fetch("http://gateway/internal/apps/code", { headers: { "x-ol-runner": env.RUNNER_SECRET, "x-ol-cap": cap } });
      if (!r.ok) throw new Error(`Could not load the app's code (${r.status})`);
      return {
        compatibilityDate: "2026-01-01",
        mainModule: "__orbytlink.js",
        modules: modulesOf(await r.json()),
        env: { HOST: ctx.exports.Host({ props: { app } }) },
        globalOutbound: null,
      };
    });
    const now = Date.now();
    for (const [k, r] of requests) if (r.expires < now) requests.delete(k);
    const handle = crypto.randomUUID();
    const entry = { app, db, cap, expires: now + 5 * 60_000 };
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
      const props = { handle, user, base: h("base") || "/", publicUrl: h("public"), mode, kind };
      return await worker.getEntrypoint(undefined, { props }).fetch(forwarded);
    } catch (error) {
      const message = String(error?.message || error);
      // describe and job answer in JSON, so the gateway can read why the code didn't load.
      if (kind === "describe" || kind === "job") return Response.json({ outcome: "error", error: `The app's code didn't load: ${message}` }, { status: kind === "describe" ? 502 : 200 });
      return new Response(`The app could not run: ${message}`, { status: 502 });
    } finally {
      // Work the app left running (ctx.waitUntil) gets a minute more; then the handle is swept.
      entry.expires = Math.min(entry.expires, Date.now() + HANDLE_GRACE_MS);
    }
  },
};
