import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import type { ServiceAdapters } from "../adapters.js";
import { canEdit, describe, logs, mustUse, saveApp, setVisibility, visibleApps, appFiles, AppError, type CodeApp } from "./service.js";
import { invoke, runnerReady } from "./runner.js";

// ── Apps as agent tools ──────────────────────────────────────────────────────
// Claude builds an app by writing its files, tries it, reads its log and fixes it, then shares it.
export const WRITE = "orbytlink__app_write";
export const LIST = "orbytlink__app_list";
export const READ = "orbytlink__app_read";
export const TRY = "orbytlink__app_try";
export const LOGS = "orbytlink__app_logs";
export const SHARE = "orbytlink__app_share";
export const OPEN = "orbytlink__app_open";
export const CODE_APP_TOOLS = [WRITE, LIST, READ, TRY, LOGS, SHARE, OPEN];

export const APP_GUIDE = `An OrbytLink app is code that OrbytLink hosts. app.js is a Cloudflare Workers-style module: export default { async fetch(request, env) { ... return new Response(...) } }. It has Web APIs (Request, Response, URL, Headers, crypto, TextEncoder, structuredClone) but no Node APIs, no npm packages and no network of its own. Other files: .js/.mjs modules imported relatively (import x from "./lib.js"); .html .css .txt .md .svg .csv .xml imported as text (import page from "./index.html"); .json imported as data.
env.OL is the app's only way out:
- await env.OL.sql(query, ...params) → {rows, changes, size}: SQLite, the app's own database for the workspace using it. Create tables with CREATE TABLE IF NOT EXISTS on each request (it is cheap).
- await env.OL.first(query, ...params) → the first row or null
- await env.OL.batch([{query, params}]) → all in one transaction
- await env.OL.tool(name, args) → {ok, text, data}: any OrbytLink tool the person using the app has (their connected apps, stored APIs, AI, scraper...), run as that person and paid by their workspace. Find names with orbytlink__find_tools.
- await env.OL.http(url, {method, headers, body}) → Response: https to public hosts only
- env.OL.log(...) and env.OL.error(...) → the app's log (orbytlink__app_logs)
- env.OL.user → {email, name, workspace, admin}: who is using it now; env.OL.base → the path the app is served at
Pages are shown in a sandboxed frame at the app's own path, so: use relative URLs only (fetch("api/items"), <a href="settings">, <form action="add">), never ones starting with "/"; scripts and styles inline or from cdn.jsdelivr.net, unpkg.com, cdnjs.cloudflare.com or esm.sh; no cookies, localStorage or sessionStorage (keep state with env.OL.sql). Look: system-ui font at 14px, neutral grays, 1px borders with 8px corners, compact tables, one accent color.
Limits: a request must answer within 30 s; a query returns at most 10,000 rows; the files are at most 2 MB in all. Code that never ends stalls every app until the runner restarts, so bound every loop. Apps answer requests; they can't run on a schedule yet.`;

const text = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });
const appArg = { type: "string", description: "The app's id (app_...) from orbytlink__app_list" };
const origin = () => process.env.APP_ORIGIN || "http://127.0.0.1:3100";
const openLink = (a: CodeApp) => `${origin()}/#app=${a.id}`;

export function codeAppTools(identity: Identity) {
  if (!identity.permissions.includes("call") || !runnerReady()) return [];
  return [
    {
      name: WRITE,
      title: "Build an app",
      description: `Create an app, or change one, by writing its files. Use this whenever the user wants an app, tool, tracker, dashboard, form, CRM, portal or any small piece of software they and their team can open: build it here rather than as an artifact, so it is hosted, keeps its data and can use their connected accounts. Without app it creates a new private app; with app it saves a new version where only the files you give change (content "" removes a file). Afterwards it is tried once with GET /, and the answer tells you what it returned and any errors. Then check it with ${TRY}, fix it, and give the user the link.\n\n${APP_GUIDE}`,
      inputSchema: {
        type: "object",
        properties: {
          app: appArg,
          name: { type: "string", description: "The app's name (needed to create one)" },
          description: { type: "string", description: "One line on what it does" },
          files: { type: "array", items: { type: "object", properties: { path: { type: "string", description: "e.g. app.js, index.html, lib/db.js" }, content: { type: "string" } }, required: ["path", "content"] } },
          note: { type: "string", description: "What changed, for the app's history" },
        },
        required: ["files"],
      },
    },
    {
      name: LIST,
      title: "List apps",
      description: "The apps this person can open: their own, their workspace's, and the ones published to everyone on OrbytLink. Says which they can change.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
    },
    {
      name: READ,
      title: "Read an app's code",
      description: "Read an app's files (the newest version unless you name one), to change it. Only for apps this person can change.",
      inputSchema: { type: "object", properties: { app: appArg, version: { type: "number" }, path: { type: "string", description: "Only this file" } }, required: ["app"] },
      annotations: { readOnlyHint: true },
    },
    {
      name: TRY,
      title: "Try an app",
      description: "Send one request to an app as this person and see its answer: to test pages and API routes while building. Writes are real: they change the app's data.",
      inputSchema: {
        type: "object",
        properties: { app: appArg, method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] }, path: { type: "string", description: "e.g. / or api/items?status=open" }, body: { description: "JSON body, or a string" } },
        required: ["app"],
      },
    },
    {
      name: LOGS,
      title: "Read an app's log",
      description: "The newest lines of an app's log: what it logged with env.OL.log, and its errors.",
      inputSchema: { type: "object", properties: { app: appArg, limit: { type: "number", description: "At most 500; default 50" } }, required: ["app"] },
      annotations: { readOnlyHint: true },
    },
    {
      name: SHARE,
      title: "Share an app",
      description: "Make an app private (only its maker) or open it to everyone in the workspace (admins only). Publishing to everyone on OrbytLink is done by an operator in OrbytLink → Apps.",
      inputSchema: { type: "object", properties: { app: appArg, visibility: { type: "string", enum: ["private", "workspace"] } }, required: ["app", "visibility"] },
    },
    {
      name: OPEN,
      title: "Open an app",
      description: "The link that opens an app in OrbytLink, to give the user.",
      inputSchema: { type: "object", properties: { app: appArg }, required: ["app"] },
      annotations: { readOnlyHint: true },
    },
  ];
}

async function tryOnce(store: Store, identity: Identity, a: CodeApp, method: string, path: string, body?: unknown) {
  const since = Date.now() - 1;
  const payload = body === undefined ? undefined : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  const out = await invoke(store, identity, a, { method, path, headers: payload && typeof body !== "string" ? { "content-type": "application/json" } : {}, body: payload });
  const type = out.headers["content-type"] || "";
  const shown = /^(text\/|application\/(json|javascript|xml))/.test(type) || !type ? out.body.toString("utf8") : `(${out.body.length} bytes of ${type})`;
  const lines = logs(store, identity, a.id, 20).filter((l) => l.at >= since);
  return { status: out.status, type, body: shown.length > 20_000 ? `${shown.slice(0, 20_000)}\n… (${shown.length} characters in all)` : shown, log: lines.reverse().map((l) => `${l.level}: ${l.message}`) };
}

export async function callCodeAppTool(store: Store, services: ServiceAdapters, identity: Identity, name: string, args: Record<string, any>) {
  if (!CODE_APP_TOOLS.includes(name)) return undefined;
  void services;
  try {
    if (name === LIST) return text(JSON.stringify({ apps: visibleApps(store, identity).map((a) => describe(store, identity, a)) }));
    if (name === WRITE) {
      const a = saveApp(store, identity, args);
      let check = "";
      try {
        const r = await tryOnce(store, identity, a, "GET", "/");
        check = `GET / answered ${r.status}${r.type ? ` (${r.type})` : ""}.${r.status >= 400 ? `\n${r.body.slice(0, 2000)}` : ""}${r.log.length ? `\nLog:\n${r.log.join("\n")}` : ""}`;
      } catch (error) {
        check = `Trying GET / failed: ${(error as Error).message}`;
      }
      return text(`Saved "${a.name}" (${a.id}) as version ${a.version}, ${a.visibility === "private" ? "private to this user" : `shared: ${a.visibility}`}. ${check}\nOpen it: ${openLink(a)}`);
    }
    const a = mustUse(store, identity, args.app);
    if (name === OPEN) return text(`Open "${a.name}": ${openLink(a)}`);
    if (name === LOGS) {
      const l = logs(store, identity, a.id, Math.min(Number(args.limit) || 50, 500));
      return text(l.length ? l.map((x) => `${new Date(x.at).toISOString()} ${x.level}: ${x.message}`).join("\n") : "The log is empty.");
    }
    if (name === TRY) {
      const r = await tryOnce(store, identity, a, String(args.method || "GET").toUpperCase(), String(args.path || "/"), args.body);
      return text(`${r.status} ${r.type}\n\n${r.body}${r.log.length ? `\n\nLog:\n${r.log.join("\n")}` : ""}`, r.status >= 500);
    }
    if (!canEdit(store, identity, a)) throw new AppError("Only the app's builders can do that", 403);
    if (name === READ) {
      const version = Number(args.version) || a.version;
      const files = appFiles(store, a.id, version);
      if (!files) throw new AppError(`No version ${version}`);
      const picked = args.path ? { [String(args.path)]: files[String(args.path)] ?? "(no such file)" } : files;
      return text(JSON.stringify({ app: a.id, version, files: picked }));
    }
    if (name === SHARE) {
      const b = setVisibility(store, identity, a.id, args.visibility, true);
      return text(`"${b.name}" is now ${b.visibility === "workspace" ? "open to everyone in this workspace" : "private to its maker"}.`);
    }
  } catch (error) {
    return text((error as Error).message, true);
  }
  return undefined;
}
