import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { getQuickJS, type QuickJSContext, type QuickJSHandle, type QuickJSRuntime, type QuickJSWASMModule } from "quickjs-emscripten";
import type { Store } from "./store.js";
import type { Identity } from "./schema.js";
import { boundedText, hostAllowed, isPublicAddress } from "./adapters.js";
import { apiCall } from "./apis.js";
import { API_CALL } from "./catalog.js";
import { checkService, chargeService } from "./service-charges.js";
import { enabledApis } from "./gateway.js";

// ── Functions: small pieces of code a workspace writes and OrbytLink runs ────
// Like a Cloudflare Worker, but here: a function is JavaScript saved in the workspace (versioned,
// like app manifests) that defines `async function run(input)`. Each call runs it in a fresh
// QuickJS engine compiled to WebAssembly, sealed off from the server: no file system, no process,
// no Node APIs, no network of its own. What it can reach is what this file hands it:
//   fetch(url, {method, headers, body})   HTTPS to public hosts allowed by OUTBOUND_HOSTS
//   api(name, {method, path, query, body}) a stored API of the workspace; the gateway adds its key
//   console.log(...)                       lines returned with the result
// Limits per call: 64 MB memory, 2 s of JavaScript in all (no single stretch over 0.5 s, since it
// runs on the server's main thread), 30 s overall, 20 fetch/api calls, 1 MB in and out.
//
// Agents call a function as the tool fn__<name>; an app's workflow calls it with the `function`
// action; people test it in the API. Each call is charged like an API call.

const NAME = /^[a-z][a-z0-9_]{1,39}$/;
const MAX_CODE = 50_000,
  MAX_IO = 1_000_000,
  MEMORY = 64 * 1024 * 1024,
  CPU_MS = 2000,
  SLICE_MS = 500,
  WALL_MS = 30_000,
  MAX_CALLS = 20;

export class FunctionError extends Error {
  status = 400;
  safe = true;
  constructor(
    message: string,
    public logs: string[] = [],
  ) {
    super(message);
  }
}
const fail = (status: number, message: string) => Object.assign(new Error(message), { status, safe: true });

export type FunctionRecord = { workspace: string; name: string; version: number; description: string; code: string; input_schema: Record<string, unknown> | null; created_by: string; created_at: number };

export function initFunctionTables(store: Store) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS app_functions(workspace TEXT NOT NULL, name TEXT NOT NULL, version INTEGER NOT NULL, description TEXT NOT NULL,
  code TEXT NOT NULL, input_schema TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, removed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(workspace, name, version));`);
}
const parse = (r: any): FunctionRecord => ({ ...r, input_schema: r.input_schema ? JSON.parse(r.input_schema) : null });
export function getFunction(store: Store, workspace: string, name: string): FunctionRecord | undefined {
  const r = store.db.prepare("SELECT * FROM app_functions WHERE workspace=? AND name=? ORDER BY version DESC LIMIT 1").get(workspace, name) as any;
  return r && !r.removed ? parse(r) : undefined;
}
export function listFunctions(store: Store, workspace: string): FunctionRecord[] {
  const rows = store.db
    .prepare("SELECT f.* FROM app_functions f WHERE workspace=? AND version=(SELECT MAX(version) FROM app_functions g WHERE g.workspace=f.workspace AND g.name=f.name) AND removed=0 ORDER BY name")
    .all(workspace) as any[];
  return rows.map(parse);
}
export const describeFunction = (f: FunctionRecord, withCode = false) => ({
  name: f.name,
  tool: `fn__${f.name}`,
  version: f.version,
  description: f.description,
  inputSchema: f.input_schema,
  updatedAt: new Date(f.created_at).toISOString(),
  ...(withCode ? { code: f.code } : {}),
});

// ── The engine ───────────────────────────────────────────────────────────────
let engine: Promise<QuickJSWASMModule> | undefined;
const quickjs = () => (engine ??= getQuickJS());

// Compiles the code and checks that it defines run(), without running it.
async function checkCode(code: string) {
  const rt = (await quickjs()).newRuntime();
  rt.setMemoryLimit(MEMORY);
  const started = Date.now();
  rt.setInterruptHandler(() => Date.now() - started > SLICE_MS);
  const ctx = rt.newContext();
  try {
    // Wrapped in a function so top-level statements are compiled but not run.
    const r = ctx.evalCode(`(function(){\n${code}\n;return typeof run;})`, "function.js", { compileOnly: true });
    if (r.error) {
      const e = ctx.dump(r.error);
      r.error.dispose();
      throw new FunctionError(`The code doesn't compile: ${e?.message ?? e}`);
    }
    r.value.dispose();
    if (!/\b(async\s+)?function\s+run\s*\(|\b(const|let|var)\s+run\s*=/.test(code)) throw new FunctionError("The code must define run(input), e.g. async function run(input) { … }");
  } finally {
    ctx.dispose();
    rt.dispose();
  }
}

export async function saveFunction(store: Store, i: Identity, raw: { name?: unknown; description?: unknown; code?: unknown; inputSchema?: unknown }) {
  const name = String(raw.name ?? "");
  if (!NAME.test(name)) throw fail(400, "name: 2 to 40 lowercase letters, digits and _, starting with a letter");
  const description = String(raw.description ?? "").trim();
  if (description.length < 3 || description.length > 500) throw fail(400, "description: say what it does, in 3 to 500 characters (agents read it)");
  const code = String(raw.code ?? "");
  if (!code.trim() || code.length > MAX_CODE) throw fail(400, `code: 1 to ${MAX_CODE} characters`);
  const schema = raw.inputSchema === undefined || raw.inputSchema === null ? null : raw.inputSchema;
  if (schema !== null && (typeof schema !== "object" || Array.isArray(schema) || (schema as any).type !== "object" || JSON.stringify(schema).length > 10_000))
    throw fail(400, "inputSchema: a JSON Schema object with type: object");
  await checkCode(code);
  const last = getFunction(store, i.workspace, name);
  if (last && last.code === code && last.description === description && JSON.stringify(last.input_schema) === JSON.stringify(schema)) return describeFunction(last);
  const prev = store.db.prepare("SELECT MAX(version) AS v FROM app_functions WHERE workspace=? AND name=?").get(i.workspace, name) as { v: number | null };
  const version = (prev.v ?? 0) + 1;
  store.db.prepare("INSERT INTO app_functions(workspace,name,version,description,code,input_schema,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)").run(i.workspace, name, version, description, code, schema ? JSON.stringify(schema) : null, i.user, Date.now());
  store.audit(i.workspace, i.user, "function.saved", `${name} v${version}`);
  return describeFunction(getFunction(store, i.workspace, name)!);
}
export function removeFunction(store: Store, i: Identity, name: string) {
  const f = getFunction(store, i.workspace, name);
  if (!f) throw fail(404, "No such function");
  // Kept as a removed version, so the history stays.
  store.db.prepare("INSERT INTO app_functions(workspace,name,version,description,code,input_schema,created_by,created_at,removed) VALUES(?,?,?,?,?,?,?,?,1)").run(i.workspace, name, f.version + 1, f.description, f.code, null, i.user, Date.now());
  store.audit(i.workspace, i.user, "function.removed", name);
  return { ok: true };
}

// ── What a function can reach ────────────────────────────────────────────────
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
async function guardedFetch(req: any) {
  let u: URL;
  try {
    u = new URL(String(req?.url ?? ""));
  } catch {
    throw new Error("fetch: not a valid URL");
  }
  if (u.protocol !== "https:" || u.username || u.password) throw new Error("fetch: use an https:// URL without credentials");
  if (!hostAllowed(u.hostname)) throw new Error(`fetch: ${u.hostname} is not allowed (OUTBOUND_HOSTS)`);
  const literal = u.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(literal) ? [{ address: literal }] : await lookup(u.hostname, { all: true });
  if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) throw new Error("fetch: private and reserved destinations are blocked");
  const method = String(req?.method ?? "GET").toUpperCase();
  if (!METHODS.includes(method)) throw new Error(`fetch: method ${method} isn't allowed`);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req?.headers && typeof req.headers === "object" ? req.headers : {}).slice(0, 50))
    if (/^[A-Za-z0-9-]{1,100}$/.test(k) && typeof v === "string" && v.length < 8000 && !/[\r\n]/.test(v)) headers[k] = v;
  const body = req?.body === undefined || req?.body === null ? undefined : typeof req.body === "string" ? req.body : JSON.stringify(req.body);
  if (body && body.length > MAX_IO) throw new Error("fetch: body too large");
  const r = await fetch(u, { method, headers, body: ["GET", "HEAD"].includes(method) ? undefined : body, redirect: "error", signal: AbortSignal.timeout(15_000) });
  const text = await boundedText(r, MAX_IO);
  const out: Record<string, string> = {};
  r.headers.forEach((v, k) => {
    if (k !== "set-cookie") out[k] = v;
  });
  return { status: r.status, ok: r.ok, headers: out, body: text };
}

// ── Running ──────────────────────────────────────────────────────────────────
const SHIM = `
globalThis.console = { log: (...a) => __log(a.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" ")) };
console.error = console.warn = console.info = console.log;
globalThis.fetch = async (url, init) => {
  init = init || {};
  const r = JSON.parse(await __fetch(JSON.stringify({ url: String(url), method: init.method, headers: init.headers, body: init.body })));
  return { status: r.status, ok: r.ok, headers: { get: (k) => r.headers[String(k).toLowerCase()] ?? null }, text: async () => r.body, json: async () => JSON.parse(r.body) };
};
globalThis.api = async (name, req) => JSON.parse(await __api(JSON.stringify(Object.assign({}, req || {}, { name }))));
`;

export type FunctionResult = { result: unknown; logs: string[]; ms: number };

// Runs a function's code once. Exported for tests and the "run" endpoint; callers normally use runFunction.
export async function runCode(store: Store, identity: Identity, code: string, input: unknown): Promise<FunctionResult> {
  const inputText = JSON.stringify(input ?? null);
  if (inputText.length > MAX_IO) throw new FunctionError("The input is over 1 MB");
  const started = Date.now();
  const logs: string[] = [];
  let calls = 0,
    cpu = 0,
    slice = 0,
    dead = false;
  const rt: QuickJSRuntime = (await quickjs()).newRuntime();
  rt.setMemoryLimit(MEMORY);
  rt.setMaxStackSize(1024 * 1024);
  rt.setInterruptHandler(() => slice > 0 && (Date.now() - slice > SLICE_MS || cpu + Date.now() - slice > CPU_MS));
  const ctx: QuickJSContext = rt.newContext();
  // JavaScript runs only inside js(): it is timed, and its pending promise jobs run with it.
  const js = <T>(fn: () => T): T => {
    slice = Date.now();
    try {
      const out = fn();
      const jobs = rt.executePendingJobs();
      if (jobs.error) {
        const e = ctx.dump(jobs.error);
        jobs.error.dispose();
        throw new FunctionError(errorText(e), logs);
      }
      return out;
    } finally {
      cpu += Date.now() - slice;
      slice = 0;
    }
  };
  const errorText = (e: any) =>
    e?.message === "interrupted"
      ? `The function ran out of time (${CPU_MS / 1000} s of computing)`
      : // Running out of memory throws an empty error (nothing can be allocated to describe it).
        e === null || e === undefined || e === "" || /out of memory/i.test(String(e?.message ?? e))
        ? "The function ran out of memory (64 MB)"
        : String(e?.message ?? e).slice(0, 500);
  // A host function that answers with a promise inside the engine.
  const asyncHost = (name: string, work: (arg: string) => Promise<unknown>) => {
    const f = ctx.newFunction(name, (argH: QuickJSHandle) => {
      const arg = ctx.getString(argH);
      const deferred = ctx.newPromise();
      const settle = (ok: boolean, value: string) => {
        if (dead) return;
        const h = ok ? ctx.newString(value) : ctx.newError(value);
        if (ok) deferred.resolve(h);
        else deferred.reject(h);
        h.dispose();
        try {
          js(() => undefined);
        } catch (error) {
          abort(error as Error);
        }
      };
      if (++calls > MAX_CALLS) settle(false, `At most ${MAX_CALLS} fetch and api calls per run`);
      else
        work(arg).then(
          (v) => settle(true, JSON.stringify(v)),
          (e) => settle(false, String((e as Error)?.message ?? e).slice(0, 500)),
        );
      return deferred.handle;
    });
    ctx.setProp(ctx.global, name, f);
    f.dispose();
  };
  let abort: (e: Error) => void = () => {};
  try {
    const log = ctx.newFunction("__log", (h: QuickJSHandle) => {
      if (logs.length < 200) logs.push(ctx.getString(h).slice(0, 2000));
    });
    ctx.setProp(ctx.global, "__log", log);
    log.dispose();
    asyncHost("__fetch", (arg) => guardedFetch(JSON.parse(arg)));
    asyncHost("__api", async (arg) => {
      const req = JSON.parse(arg);
      const found = enabledApis(store, identity.workspace).find((a) => a.slug === req.name);
      if (!found) throw new Error(`api: no stored API "${req.name}". Stored APIs: ${enabledApis(store, identity.workspace).map((a) => a.slug).join(", ") || "none"}`);
      const { name: _n, ...rest } = req;
      void _n;
      const r = await apiCall(store, identity.workspace, found.api, rest);
      return { status: r.status, ok: r.ok, body: r.body };
    });
    const inputH = ctx.newString(inputText);
    ctx.setProp(ctx.global, "__input", inputH);
    inputH.dispose();
    const evaluated = js(() => ctx.evalCode(`${SHIM}\n${code}\n;globalThis.__out = Promise.resolve().then(() => run(JSON.parse(__input))).then((v) => JSON.stringify(v === undefined ? null : v));`, "function.js"));
    if (evaluated.error) {
      const e = ctx.dump(evaluated.error);
      evaluated.error.dispose();
      throw new FunctionError(errorText(e), logs);
    }
    evaluated.value.dispose();
    const out = ctx.getProp(ctx.global, "__out");
    const settled = ctx.resolvePromise(out);
    out.dispose();
    const aborted = new Promise<never>((_, reject) => (abort = reject));
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new FunctionError(`The function took longer than ${WALL_MS / 1000} s`, logs)), WALL_MS).unref());
    js(() => undefined);
    const r = await Promise.race([settled, aborted, timeout]);
    if (r.error) {
      const e = ctx.dump(r.error);
      r.error.dispose();
      throw new FunctionError(errorText(e), logs);
    }
    const text = ctx.getString(r.value);
    r.value.dispose();
    if (text.length > MAX_IO) throw new FunctionError("The result is over 1 MB", logs);
    return { result: JSON.parse(text), logs, ms: Date.now() - started };
  } catch (error) {
    if (error instanceof FunctionError) throw Object.assign(error, { logs });
    throw new FunctionError(String((error as Error)?.message ?? error).slice(0, 500), logs);
  } finally {
    dead = true;
    // Pending host calls may still answer; they see `dead` and leave the engine alone.
    try {
      ctx.dispose();
      rt.dispose();
    } catch {
      // A runtime with objects still alive (an abandoned promise) can't free cleanly; drop it.
    }
  }
}

// Runs a saved function, charged to the workspace like an API call.
export async function runFunction(store: Store, identity: Identity, name: string, input: unknown, via: string): Promise<FunctionResult> {
  const f = getFunction(store, identity.workspace, name);
  if (!f) throw fail(404, `No function "${name}" in this workspace`);
  const price = checkService(store, identity.workspace, API_CALL);
  const out = await runCode(store, identity, f.code, input);
  chargeService(store, identity, API_CALL, price, via, `function ${name}`);
  return out;
}

// ── As agent tools ───────────────────────────────────────────────────────────
export const SAVE_FUNCTION = "orbytlink__save_function";
export const LIST_FUNCTIONS = "orbytlink__functions";
const canConfigure = (i: Identity) => i.permissions.includes("configure") || !!i.ownerCanConfigure;
const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError: true } : {}) });

export function functionTools(store: Store, identity: Identity) {
  const fns = listFunctions(store, identity.workspace);
  const tools: Record<string, unknown>[] = fns.map((f) => ({
    name: `fn__${f.name}`,
    title: f.name,
    description: `${f.description} (A function of this workspace, run by OrbytLink.)`.slice(0, 1000),
    inputSchema: f.input_schema ?? { type: "object" },
    annotations: { openWorldHint: true },
  }));
  if (canConfigure(identity))
    tools.push(
      {
        name: LIST_FUNCTIONS,
        title: "Functions",
        description: "List this workspace's functions (code OrbytLink runs, each also a fn__<name> tool), or give name for one function's code.",
        inputSchema: { type: "object", properties: { name: { type: "string" } } },
        annotations: { readOnlyHint: true },
      },
      {
        name: SAVE_FUNCTION,
        title: "Write a function",
        description:
          "Save a function: JavaScript OrbytLink runs in a sandbox whenever it is called, as the tool fn__<name> or from an app's workflow (action \"function\"). The code defines async function run(input) and returns JSON. It can use fetch(url, {method, headers, body}) for public HTTPS hosts, api(name, {method, path, query, body}) for the workspace's stored APIs (the key is added for it), and console.log. No Node APIs, no npm packages, no secrets in the code. Limits: 2 s of computing, 30 s overall, 20 fetch/api calls, 64 MB. Saving the same name again makes a new version. Test it by calling fn__<name>. Only when the user asks for it.",
        inputSchema: {
          type: "object",
          properties: {
            name: { type: "string", description: "lowercase_with_underscores" },
            description: { type: "string", description: "What it does and what input it takes; agents read this" },
            code: { type: "string" },
            inputSchema: { type: "object", description: "Optional JSON Schema (type: object) for its input" },
          },
          required: ["name", "description", "code"],
        },
      },
    );
  return tools;
}

export async function callFunctionTool(store: Store, identity: Identity, name: string, args: Record<string, unknown>) {
  try {
    if (name.startsWith("fn__")) {
      const out = await runFunction(store, identity, name.slice(4), args, "agent");
      return { ...text(JSON.stringify(out.result, null, 1) + (out.logs.length ? `\n\nLogs:\n${out.logs.join("\n")}` : "")), structuredContent: { result: out.result } };
    }
    if (name !== SAVE_FUNCTION && name !== LIST_FUNCTIONS) return undefined;
    if (!canConfigure(identity)) return text("Only an admin's agent can write or read functions.", true);
    if (name === LIST_FUNCTIONS) {
      if (typeof args.name === "string" && args.name) {
        const f = getFunction(store, identity.workspace, args.name);
        return f ? text(JSON.stringify(describeFunction(f, true), null, 1)) : text(`No function "${args.name}"`, true);
      }
      return text(JSON.stringify(listFunctions(store, identity.workspace).map((f) => describeFunction(f)), null, 1));
    }
    return text(JSON.stringify(await saveFunction(store, identity, args), null, 1));
  } catch (error) {
    const logs = error instanceof FunctionError && error.logs.length ? `\n\nLogs:\n${error.logs.join("\n")}` : "";
    return text(`${(error as Error).message}${logs}`, true);
  }
}

// ── HTTP ─────────────────────────────────────────────────────────────────────
type Permit = (permission: string) => (req: import("express").Request, res: import("express").Response, next: import("express").NextFunction) => void;
export function configureFunctionRoutes(app: import("express").Express, store: Store, permit: Permit) {
  initFunctionTables(store);
  const identity = (res: import("express").Response) => res.locals.identity as Identity;
  app.get("/api/functions", permit("read"), (_req, res) => res.json(listFunctions(store, identity(res).workspace).map((f) => describeFunction(f))));
  app.post("/api/functions", permit("configure"), async (req, res) => res.json(await saveFunction(store, identity(res), req.body ?? {})));
  app.get("/api/functions/:name", permit("read"), (req, res) => {
    const f = getFunction(store, identity(res).workspace, String(req.params.name));
    if (!f) throw fail(404, "No such function");
    res.json(describeFunction(f, true));
  });
  app.delete("/api/functions/:name", permit("configure"), (req, res) => res.json(removeFunction(store, identity(res), String(req.params.name))));
  // A test run: the result or the error, with the logs either way.
  app.post("/api/functions/:name/run", permit("configure"), async (req, res) => {
    try {
      res.json(await runFunction(store, identity(res), String(req.params.name), req.body?.input ?? {}, "console"));
    } catch (error) {
      if (!(error instanceof FunctionError)) throw error;
      res.status(400).json({ error: error.message, logs: error.logs });
    }
  });
}
