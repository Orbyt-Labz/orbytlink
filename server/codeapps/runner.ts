import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import type { ServiceAdapters } from "../adapters.js";
import { identityFor } from "../orgs.js";
import { callGatewayTool, enabledApis } from "../gateway.js";
import { guardedFetch } from "../functions.js";
import { origin } from "../mcp-oauth.js";
import {
  addLog,
  appCode,
  AppError,
  canEdit,
  canUse,
  checkMeta,
  dataWorkspace,
  getApp,
  publicTag,
  readSecret,
  setVersionMeta,
  versionFor,
  type CodeApp,
  type Meta,
  type Mode,
} from "./service.js";
import { cancelJob, getJob, recordStep, startJob } from "./jobs.js";

// ── Talking to the apps runner ───────────────────────────────────────────────
// The gateway sends each request for an app to the runner (APPS_RUNNER_URL) with a pass it signed:
// which app and version, whose workspace's data (live, or the draft's test data), and who it runs
// as. The runner keeps the pass out of the app's reach and shows it back on every call the app
// makes to /internal/apps/*, where it is checked again. A pass lasts five minutes; a person's own
// link to an app (/a/<session>/) lasts twelve hours and is checked against their current
// membership each time it is used.

const runnerUrl = () => process.env.APPS_RUNNER_URL?.replace(/\/$/, "");
const runnerSecret = () => process.env.APPS_RUNNER_SECRET || "";
export const runnerReady = () => !!runnerUrl() && runnerSecret().length >= 16;

const CAP_MS = 5 * 60_000;
const SESSION_MS = 12 * 3600_000;
export const REQUEST_MS = 30_000;
export const JOB_MS = 120_000;
const MAX_BODY = 2_000_000;

// What a request runs: a person's request, a public one, a background job, a look at what the
// code declares, or emptying the draft's test data. m is live or draft; j the job being run.
export type Kind = "fetch" | "public" | "job" | "describe" | "reset";
type Cap = { a: string; v: number; w: string; u: string; m: Mode; k: Kind; j?: string; e: number };
type Session = { a: string; w: string; u: string; m: Mode; f?: 1; e: number };

const mac = (store: Store, kind: string, payload: string) => createHmac("sha256", store.key).update(`codeapp:${kind}:${payload}`).digest("base64url");
function seal(store: Store, kind: string, data: object) {
  const payload = Buffer.from(JSON.stringify({ ...data, n: randomBytes(6).toString("base64url") })).toString("base64url");
  return `${payload}.${mac(store, kind, payload)}`;
}
function open<T extends { e: number }>(store: Store, kind: string, token: string): T | undefined {
  const m = /^([A-Za-z0-9_-]{10,2000})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!m) return;
  const want = Buffer.from(mac(store, kind, m[1])),
    got = Buffer.from(m[2]);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return;
  try {
    const data = JSON.parse(Buffer.from(m[1], "base64url").toString()) as T;
    return data.e > Date.now() ? data : undefined;
  } catch {
    return;
  }
}

// The person a pass or session stands for, as they are now: undefined once they left the workspace.
export function personIn(store: Store, email: string, workspace: string): Identity | undefined {
  if (!email) return;
  const account = store.db.prepare("SELECT * FROM accounts WHERE email=? AND disabled=0").get(email) as any;
  const who = account ? identityFor(store, account, workspace) : undefined;
  return who && { ...who, accountId: account.id };
}

// A person's link to an app. Only builders get the draft. An embed link (f) may be framed by
// another site, for the app's view inside Claude; any other is framed only by OrbytLink.
export function sessionFor(store: Store, i: Identity, a: CodeApp, opts: { mode?: Mode; embed?: boolean } = {}) {
  if (!canUse(store, i, a)) throw new AppError("No such app, or you can't open it", 404);
  const mode = opts.mode ?? (a.live_version == null ? "draft" : "live");
  if (mode === "draft" && !canEdit(store, i, a)) throw new AppError("Only the app's builders can open its draft", 403);
  return seal(store, "session", { a: a.id, w: i.workspace, u: i.user, m: mode, ...(opts.embed ? { f: 1 } : {}), e: Date.now() + SESSION_MS } satisfies Session);
}
export function readSession(store: Store, token: string) {
  const s = open<Session>(store, "session", token);
  if (!s) return;
  const app = getApp(store, s.a);
  const who = personIn(store, s.u, s.w);
  if (!app || !who || !canUse(store, who, app)) return;
  const mode: Mode = s.m === "draft" && canEdit(store, who, app) ? "draft" : "live";
  if (mode === "live" && app.live_version == null) return;
  return { app, identity: who, mode, embed: s.f === 1 };
}

export type AppRequest = { method: string; path: string; headers: Record<string, string>; body?: Buffer };
export type AppResponse = { status: number; headers: Record<string, string>; body: Buffer };
export type Run = { app: CodeApp; workspace: string; user: string; identity?: Identity; mode: Mode; kind?: Kind; job?: string; base?: string };

export const publicUrl = (store: Store, app: string, workspace: string) => `${origin()}/p/${publicTag(store, app, workspace)}/`;
const ascii = (s: string) => s.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

// Run one request through an app.
export async function invoke(store: Store, run: Run, req: AppRequest): Promise<AppResponse> {
  if (!runnerReady()) throw new AppError("Apps can't run yet: the apps runner isn't set up on this server (APPS_RUNNER_URL)", 503);
  const { app, workspace, mode } = run;
  const kind = run.kind ?? "fetch";
  const version = versionFor(app, mode);
  if (version == null) throw new AppError("This app hasn't been deployed yet", 409);
  const cap = seal(store, "cap", { a: app.id, v: version, w: workspace, u: run.user, m: mode, k: kind, ...(run.job ? { j: run.job } : {}), e: Date.now() + CAP_MS } satisfies Cap);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (/^(accept|accept-language|content-type|if-none-match|range|user-agent)$/i.test(k)) headers[k] = v;
  const i = run.identity;
  const user = kind === "public" || !i ? null : { email: i.user, name: i.displayName ?? null, workspace: i.workspaceName ?? null, admin: i.permissions.includes("configure") };
  Object.assign(headers, {
    "x-ol-runner": runnerSecret(),
    "x-ol-app": app.id,
    "x-ol-version": String(version),
    "x-ol-db": `${workspace}${mode === "draft" ? ":draft" : ""}`,
    "x-ol-kind": kind,
    "x-ol-mode": mode,
    "x-ol-cap": cap,
    "x-ol-user": ascii(JSON.stringify(user)),
    "x-ol-base": run.base ?? "/",
    "x-ol-public": publicUrl(store, app.id, workspace),
  });
  const path = req.path.startsWith("/") ? req.path : `/${req.path}`;
  const limit = kind === "job" ? JOB_MS : REQUEST_MS;
  let r: Response;
  try {
    r = await fetch(`${runnerUrl()}${path}`, {
      method: req.method,
      headers,
      body: ["GET", "HEAD"].includes(req.method) ? undefined : req.body?.length ? new Uint8Array(req.body) : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(limit),
    });
  } catch (error) {
    const timeout = (error as Error)?.name === "TimeoutError";
    addLog(store, app.id, workspace, run.user, "error", timeout ? `${kind === "job" ? `Job ${run.job}` : `A request to ${path}`} took longer than ${limit / 1000} s` : `The apps runner could not be reached: ${(error as Error).message}`);
    throw new AppError(timeout ? `The app took longer than ${limit / 1000} s to answer` : "The apps runner is not answering; try again in a moment", 504);
  }
  const body = Buffer.from(await r.arrayBuffer());
  if (body.length > 10 * MAX_BODY) throw new AppError("The app's answer is too large", 502);
  const out: Record<string, string> = {};
  r.headers.forEach((v, k) => {
    if (/^(content-type|content-disposition|cache-control|etag|last-modified|location)$/i.test(k)) out[k] = v;
  });
  return { status: r.status, headers: out, body };
}

// What a version's code declares: read by the runner, checked, and kept with the version.
export async function describeVersion(store: Store, app: CodeApp, mode: Mode, identity: Identity): Promise<{ meta: Meta; problems: string[] }> {
  const r = await invoke(store, { app, workspace: dataWorkspace(identity, app), user: identity.user, identity, mode, kind: "describe" }, { method: "GET", path: "/", headers: {} });
  let raw: any;
  try {
    raw = JSON.parse(r.body.toString());
  } catch {
    raw = undefined;
  }
  if (r.status !== 200 || !raw || raw.error) throw new AppError(`The app's code didn't load: ${raw?.error || r.body.toString().slice(0, 500)}`);
  const checked = checkMeta(raw);
  setVersionMeta(store, app.id, versionFor(app, mode)!, checked.meta);
  return checked;
}

// Empty the draft's test database.
export async function resetTestData(store: Store, app: CodeApp, identity: Identity) {
  const r = await invoke(store, { app, workspace: dataWorkspace(identity, app), user: identity.user, identity, mode: "draft", kind: "reset" }, { method: "POST", path: "/", headers: {} });
  if (r.status !== 200) throw new AppError(`The test data couldn't be emptied: ${r.body.toString().slice(0, 300)}`, 502);
}

// ── What the runner asks of the gateway on an app's behalf ───────────────────
const NOT_FOR_APPS = /^orbytlink__(app_|write_skill|add_skill|save_workflow|connect_app|list_workspaces)/;

export function checkRunner(header: unknown) {
  const want = Buffer.from(runnerSecret());
  const got = Buffer.from(String(header ?? ""));
  return runnerReady() && want.length === got.length && timingSafeEqual(want, got);
}
export function readCap(store: Store, token: unknown) {
  const c = open<Cap>(store, "cap", String(token ?? ""));
  if (!c) return;
  const app = getApp(store, c.a);
  return app ? { cap: c, app } : undefined;
}

export function codeFor(store: Store, token: unknown) {
  const x = readCap(store, token);
  const code = x && appCode(store, x.app.id, x.cap.v);
  if (!code) throw new AppError("Not found", 404);
  return code;
}

// The accounts of one kind connected in a workspace that an app can use with orbytlink__api_request.
export function accountsOf(store: Store, workspace: string, kind: string) {
  return enabledApis(store, workspace)
    .filter((x) => x.api.channel?.provider === kind)
    .map((x) => ({
      api: x.slug,
      account: String(x.api.channel.account ?? ""),
      name: String(x.api.name ?? ""),
      canSend: x.api.access === "write",
      connected: !!x.api.hasKey && !x.api.channel.error,
    }));
}

export async function rpc(store: Store, services: ServiceAdapters, token: unknown, method: unknown, args: any): Promise<unknown> {
  const x = readCap(store, token);
  if (!x) throw new AppError("This request has expired", 401);
  const { cap, app } = x;
  const who = () => {
    if (!cap.u) throw new AppError("Nobody runs this app in the background in this workspace, so it can't call tools or start jobs here. Turn on background running in OrbytLink → Apps → the app → Settings.", 403);
    const i = personIn(store, cap.u, cap.w);
    if (!i) throw new AppError("The person this app runs as is no longer in that workspace", 403);
    return i;
  };
  const test = cap.m === "draft" ? "(test) " : "";
  switch (method) {
    case "log":
      addLog(store, app.id, cap.w, cap.u, String(args?.level), test + String(args?.message ?? ""));
      return { ok: true };
    case "tool": {
      const name = String(args?.name ?? "");
      if (!name || NOT_FOR_APPS.test(name)) throw new AppError(`Apps can't call ${name || "that tool"}`, 403);
      const i = who();
      if (!i.permissions.includes("call")) throw new AppError("This person can't call tools", 403);
      const result: any = await callGatewayTool(store, services, i, name, args?.args && typeof args.args === "object" ? args.args : {});
      const text = (result?.content || [])
        .filter((c: any) => c?.type === "text")
        .map((c: any) => c.text)
        .join("\n");
      let data: unknown = result?.structuredContent;
      if (data === undefined)
        try {
          data = JSON.parse(text);
        } catch {
          data = undefined;
        }
      return { ok: !result?.isError, text, data: data ?? null };
    }
    case "http":
      who();
      try {
        return await guardedFetch(args);
      } catch (error) {
        throw new AppError((error as Error).message.replace(/^fetch: /, "http: "));
      }
    case "secret":
      return readSecret(store, app.id, cap.w, String(args?.name ?? "")) ?? null;
    case "accounts":
      return accountsOf(store, cap.w, String(args?.kind ?? "gmail"));
    case "job.start":
      who();
      return startJob(store, { app: app.id, workspace: cap.w, mode: cap.m, user: cap.u, name: args?.name, input: args?.input, key: args?.key, delay: args?.delay });
    case "job.get":
      return getJob(store, app.id, cap.w, cap.m, String(args?.job ?? ""));
    case "job.cancel":
      return cancelJob(store, app.id, cap.w, cap.m, String(args?.job ?? ""));
    case "step":
      if (cap.k !== "job" || !cap.j) throw new AppError("Steps are only for jobs");
      return recordStep(store, app.id, cap.w, cap.j, args);
  }
  throw new AppError(`Unknown method ${String(method).slice(0, 40)}`);
}
