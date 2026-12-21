import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import type { ServiceAdapters } from "../adapters.js";
import { identityFor } from "../orgs.js";
import { callGatewayTool } from "../gateway.js";
import { guardedFetch } from "../functions.js";
import { addLog, appFiles, AppError, canUse, dataWorkspace, getApp, type CodeApp } from "./service.js";

// ── Talking to the apps runner ───────────────────────────────────────────────
// The gateway sends each request for an app to the runner (APPS_RUNNER_URL) with a pass it signed:
// which app and version, whose workspace's data, and who is using it. The runner keeps the pass out
// of the app's reach and shows it back on every call the app makes to /internal/apps/*, where it is
// checked again. A pass lasts five minutes; a person's own link to an app (/a/<session>/) lasts
// twelve hours and is checked against their current membership each time it is used.

const runnerUrl = () => process.env.APPS_RUNNER_URL?.replace(/\/$/, "");
const runnerSecret = () => process.env.APPS_RUNNER_SECRET || "";
export const runnerReady = () => !!runnerUrl() && runnerSecret().length >= 16;

const CAP_MS = 5 * 60_000;
const SESSION_MS = 12 * 3600_000;
const REQUEST_MS = 30_000;
const MAX_BODY = 2_000_000;

type Cap = { a: string; v: number; w: string; u: string; e: number };
type Session = { a: string; w: string; u: string; e: number };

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
function personIn(store: Store, email: string, workspace: string): Identity | undefined {
  const account = store.db.prepare("SELECT * FROM accounts WHERE email=? AND disabled=0").get(email) as any;
  return account ? identityFor(store, account, workspace) : undefined;
}

export function sessionFor(store: Store, i: Identity, a: CodeApp) {
  if (!canUse(store, i, a)) throw new AppError("No such app, or you can't open it", 404);
  return seal(store, "session", { a: a.id, w: i.workspace, u: i.user, e: Date.now() + SESSION_MS } satisfies Session);
}
export function readSession(store: Store, token: string) {
  const s = open<Session>(store, "session", token);
  if (!s) return;
  const app = getApp(store, s.a);
  const who = personIn(store, s.u, s.w);
  if (!app || !who || !canUse(store, who, app)) return;
  return { app, identity: who };
}

export type AppRequest = { method: string; path: string; headers: Record<string, string>; body?: Buffer };
export type AppResponse = { status: number; headers: Record<string, string>; body: Buffer };

// Run one request through an app, as `identity`. base is where the app is mounted, for its links.
export async function invoke(store: Store, identity: Identity, app: CodeApp, req: AppRequest, base = "/"): Promise<AppResponse> {
  if (!runnerReady()) throw new AppError("Apps can't run yet: the apps runner isn't set up on this server (APPS_RUNNER_URL)", 503);
  const workspace = dataWorkspace(identity, app);
  const cap = seal(store, "cap", { a: app.id, v: app.version, w: workspace, u: identity.user, e: Date.now() + CAP_MS } satisfies Cap);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (/^(accept|accept-language|content-type|if-none-match|range)$/i.test(k)) headers[k] = v;
  const user = { email: identity.user, name: identity.displayName ?? null, workspace: identity.workspaceName ?? null, admin: identity.permissions.includes("configure") };
  Object.assign(headers, {
    "x-ol-runner": runnerSecret(),
    "x-ol-app": app.id,
    "x-ol-version": String(app.version),
    "x-ol-workspace": workspace,
    "x-ol-cap": cap,
    "x-ol-user": JSON.stringify(user).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`),
    "x-ol-base": base,
  });
  const path = req.path.startsWith("/") ? req.path : `/${req.path}`;
  let r: Response;
  try {
    r = await fetch(`${runnerUrl()}${path}`, {
      method: req.method,
      headers,
      body: ["GET", "HEAD"].includes(req.method) ? undefined : req.body?.length ? new Uint8Array(req.body) : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_MS),
    });
  } catch (error) {
    const timeout = (error as Error)?.name === "TimeoutError";
    addLog(store, app.id, workspace, identity.user, "error", timeout ? `A request to ${path} took longer than ${REQUEST_MS / 1000} s` : `The apps runner could not be reached: ${(error as Error).message}`);
    throw new AppError(timeout ? `The app took longer than ${REQUEST_MS / 1000} s to answer` : "The apps runner is not answering; try again in a moment", 504);
  }
  const body = Buffer.from(await r.arrayBuffer());
  if (body.length > 10 * MAX_BODY) throw new AppError("The app's answer is too large", 502);
  const out: Record<string, string> = {};
  r.headers.forEach((v, k) => {
    if (/^(content-type|content-disposition|cache-control|etag|last-modified|location)$/i.test(k)) out[k] = v;
  });
  return { status: r.status, headers: out, body };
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
  const files = x && appFiles(store, x.app.id, x.cap.v);
  if (!files) throw new AppError("Not found", 404);
  return { files };
}

export async function rpc(store: Store, services: ServiceAdapters, token: unknown, method: unknown, args: any): Promise<unknown> {
  const x = readCap(store, token);
  if (!x) throw new AppError("This request has expired", 401);
  const { cap, app } = x;
  const who = () => {
    const i = personIn(store, cap.u, cap.w);
    if (!i) throw new AppError("The person using this app is no longer in that workspace", 403);
    return i;
  };
  if (method === "log") {
    addLog(store, app.id, cap.w, cap.u, String(args?.level), String(args?.message ?? ""));
    return { ok: true };
  }
  if (method === "tool") {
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
  if (method === "http") {
    who();
    try {
      return await guardedFetch(args);
    } catch (error) {
      throw new AppError((error as Error).message.replace(/^fetch: /, "http: "));
    }
  }
  throw new AppError(`Unknown method ${String(method).slice(0, 40)}`);
}
