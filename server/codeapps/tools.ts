import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import type { ServiceAdapters } from "../adapters.js";
import { origin } from "../mcp-oauth.js";
import {
  appFiles,
  AppError,
  canEdit,
  dataWorkspace,
  deployApp,
  describe,
  getApp,
  logs,
  mustEdit,
  mustUse,
  runAs,
  saveApp,
  secretNames,
  setVisibility,
  versionMeta,
  visibleApps,
  type CodeApp,
  type Mode,
} from "./service.js";
import { accountsOf, describeVersion, invoke, publicUrl, resetTestData, runnerReady, sessionFor } from "./runner.js";
import { claimAndRun, listJobs, startJob } from "./jobs.js";
import { CODE_APP_UI } from "./ui.js";

// ── Apps as agent tools ──────────────────────────────────────────────────────
// Claude builds an app by writing its files (a draft), tries it on test data, reads its log and
// fixes it, deploys it, then shares it.
export const WRITE = "orbytlink__app_write";
export const LIST = "orbytlink__app_list";
export const READ = "orbytlink__app_read";
export const TRY = "orbytlink__app_try";
export const DEPLOY = "orbytlink__app_deploy";
export const STATUS = "orbytlink__app_status";
export const LOGS = "orbytlink__app_logs";
export const SHARE = "orbytlink__app_share";
export const OPEN = "orbytlink__app_open";
export const CODE_APP_TOOLS = [WRITE, LIST, READ, TRY, DEPLOY, STATUS, LOGS, SHARE, OPEN];

export const APP_GUIDE = `An OrbytLink app is code that OrbytLink hosts. app.js is a Cloudflare Workers-style module: export default { async fetch(request, env) { ... return new Response(...) } }. It has Web APIs (Request, Response, URL, Headers, crypto, TextEncoder, structuredClone, atob/btoa) but no Node APIs and no network of its own. Other files: .js/.mjs modules imported relatively (import x from "./lib.js"); .html .css .txt .md .svg .csv .xml imported as text (import page from "./index.html"); .json imported as data. npm packages: import them by name (import { format } from "date-fns@3.6.0"); they are bundled from esm.sh when you save. Pick packages that run in browsers.

env.OL is the app's only way out:
- await env.OL.sql(query, ...params) → {rows, changes, size}: SQLite, the app's own database for the workspace using it. Create tables with CREATE TABLE IF NOT EXISTS on each request (cheap). env.OL.first(query, ...params) → first row or null. env.OL.batch([{query, params}]) → one transaction (≤ 500 statements).
- await env.OL.tool(name, args) → {ok, text, data}: any OrbytLink tool the person has (connected apps, stored APIs with orbytlink__api_request, AI with orbytlink__ai_generate, the scraper...), run as that person and paid by their workspace. Find names with orbytlink__find_tools.
- await env.OL.http(url, {method, headers, body}) → Response: https to public hosts only.
- await env.OL.secret("NAME") → a secret's value or null. Declare the secrets the app needs with export const secrets = ["STRIPE_KEY"]; a workspace admin sets them in OrbytLink → Apps → the app → Settings. Never ask the user to paste secrets in chat or into code.
- await env.OL.accounts("gmail") → [{api, account, name, canSend, connected}]: the Gmail addresses connected in the workspace. Send with env.OL.tool("orbytlink__api_request", {api, method: "POST", path: "/messages/send", body: {raw, threadId?}}) where raw is the RFC 822 message in base64url (use \\r\\n line ends, set From to the account, Subject, Content-Type: text/html; charset=UTF-8, and In-Reply-To/References to thread a follow-up). Read replies with GET /threads/{threadId}?format=metadata. canSend false means an admin must allow sending for that account in OrbytLink → Catalog → APIs. To connect another address from inside the app, link to the relative URL "__ol/connect/gmail?send=1" with target="_blank": it opens Google's sign-in (workspace admins only), then show the list again (refetch when the window regains focus).
- Background jobs: export const jobs = { async name(input, step, env) {...} }. Start one with await env.OL.jobs.start("name", input, {key, delay}) → {id, status}; key makes it unique while it is active (e.g. "contact-42"); delay like "10m". env.OL.jobs.get(idOrKey), env.OL.jobs.cancel(idOrKey). Inside a job, do anything with side effects in a step: const r = await step.run("send-1", async () => {...}) runs once and its (JSON) result is saved; when the job runs again its code runs from the top and finished steps return their saved result. await step.sleep("wait-1", "3d") or step.sleepUntil("wait", date) pauses the job durably. Give every step a unique, stable name. Code outside steps runs again on every run, so keep it to reads and decisions. A failed run is retried up to 5 times with backoff. Each run gets at most 2 minutes: do bulk work in batches (a scheduled job that sends the next 50 due emails) rather than one huge run.
- Schedules: export const schedules = [{job: "tick", every: "5m"}, {job: "digest", at: "09:00", days: "weekdays", tz: "Asia/Kolkata"}]. Each due slot starts that job once (input {schedule, slot}). They run when the app is deployed, as the person background running is on for.
- Public pages and webhooks: add async public(request, env) next to fetch in export default. It answers at env.OL.publicUrl (an absolute URL, like https://app.orbytlink.com/p/abc/) for anyone, without signing in: unsubscribe links, forms, webhooks. env.OL.user is null there, and it runs as the person background running is on for. Validate everything; put a random token in links you email (e.g. publicUrl + "unsubscribe?t=" + token).
- env.OL.log(...) / env.OL.error(...) → the app's log (orbytlink__app_logs). env.OL.user → {email, name, workspace, admin} (null in public requests). env.OL.base → the path the app is served at. env.OL.mode → "live" or "draft" (test).

Pages are shown in a sandboxed frame at the app's own path, so: use relative URLs only (fetch("api/items"), <a href="settings">, <form action="add">), never ones starting with "/"; scripts and styles inline or from cdn.jsdelivr.net, unpkg.com, cdnjs.cloudflare.com or esm.sh; no cookies, localStorage or sessionStorage (keep state, even preferences, with env.OL.sql). A full single-page app is fine (React, Preact or Vue from esm.sh, hash routes like #/contacts/42). Look: system-ui font at 14px, neutral grays, 1px borders with 8px corners, compact tables, one accent color, unless the user wants a design of their own.

Drafts: every save is a draft. People keep using the deployed version until you deploy. orbytlink__app_try runs the draft on test data (a separate database), but its tool calls are real: an email sent in a test is really sent, so check env.OL.mode === "draft" to send to the builder instead, or skip. Deploy with orbytlink__app_deploy.
Limits: a request answers within 30 s; a query returns at most 10,000 rows; files are at most 2 MB in all. Code that never ends stalls every app until the runner restarts, so bound every loop.`;

const text = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });
const appArg = { type: "string", description: "The app's id (app_...) from orbytlink__app_list" };
const link = (a: CodeApp) => `${origin()}/apps/${a.id}`;
const uiMeta = { ui: { resourceUri: CODE_APP_UI }, "ui/resourceUri": CODE_APP_UI };

export function codeAppTools(identity: Identity) {
  if (!identity.permissions.includes("call") || !runnerReady()) return [];
  return [
    {
      name: WRITE,
      title: "Build an app",
      description: `Create an app, or change one, by writing its files. Use this whenever the user wants an app, tool, tracker, dashboard, form, CRM, sequencer, portal or any piece of software they and their team can open: build it here rather than as an artifact, so it is hosted, keeps its data, runs jobs in the background and can use their connected accounts. Without app it creates a new app; with app it saves a new version where only the files you give change (content "" removes a file). Every save is a draft: it is tried once with GET / on test data, and the answer tells you what it returned, any errors, and what the code declares (jobs, schedules, secrets). Then test it with ${TRY}, fix it, deploy it with ${DEPLOY}, and give the user the link (${OPEN}).\n\n${APP_GUIDE}`,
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
      description: "The apps this person can open: their own, their workspace's, and the ones published to everyone on OrbytLink. Says which they can change and which version is live.",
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
      description:
        "Test an app as this person: send it one request, call its public handler, or run one of its jobs now. It uses the draft and its test data unless live is true. The test data is separate from what people use, but tool calls (emails, posts) are real. reset empties the test data first. For a job, the answer shows its outcome, steps and log; a job that sleeps can be continued at once with job_id.",
      inputSchema: {
        type: "object",
        properties: {
          app: appArg,
          method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
          path: { type: "string", description: "e.g. / or api/items?status=open" },
          body: { description: "JSON body, or a string" },
          public: { type: "boolean", description: "Call the public handler (as a visitor who isn't signed in)" },
          job: { type: "string", description: "Run this job now with input, instead of a request" },
          input: { description: "The job's input" },
          job_id: { type: "string", description: "Continue this job now, skipping its wait" },
          reset: { type: "boolean", description: "Empty the test data first" },
          live: { type: "boolean", description: "Use the deployed version and real data (careful)" },
        },
        required: ["app"],
      },
    },
    {
      name: DEPLOY,
      title: "Deploy an app",
      description: "Make a version live: people opening the app, its schedules and its public links use it from now on. The newest version unless you name one (name an older one to roll back). Ask the user before deploying a change to an app other people use.",
      inputSchema: { type: "object", properties: { app: appArg, version: { type: "number" } }, required: ["app"] },
    },
    {
      name: STATUS,
      title: "An app's status",
      description: "Live and draft versions, what the code declares (jobs, schedules, secrets, a public handler), who it runs as in the background, its public link, its recent jobs and failures, and the Gmail accounts it can use.",
      inputSchema: { type: "object", properties: { app: appArg, draft: { type: "boolean", description: "The draft's test jobs instead of live ones" } }, required: ["app"] },
      annotations: { readOnlyHint: true },
    },
    {
      name: LOGS,
      title: "Read an app's log",
      description: "The newest lines of an app's log: what it logged with env.OL.log, failed jobs, and its errors. Test runs are marked (test).",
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
      description: "Show an app to the user: it opens in the chat where the client supports it, with a link to open it in the browser.",
      inputSchema: { type: "object", properties: { app: appArg }, required: ["app"] },
      annotations: { readOnlyHint: true },
      _meta: uiMeta,
    },
  ];
}

async function tryRequest(store: Store, identity: Identity, a: CodeApp, mode: Mode, req: { method: string; path: string; body?: unknown; public?: boolean }) {
  const since = Date.now() - 1;
  const payload = req.body === undefined ? undefined : Buffer.from(typeof req.body === "string" ? req.body : JSON.stringify(req.body));
  const workspace = dataWorkspace(identity, a);
  const out = await invoke(
    store,
    { app: a, workspace, user: req.public ? runAs(store, a.id, workspace) || "" : identity.user, identity: req.public ? undefined : identity, mode, kind: req.public ? "public" : "fetch", base: req.public ? new URL(publicUrl(store, a.id, workspace)).pathname : "/" },
    { method: req.method, path: req.path, headers: payload && typeof req.body !== "string" ? { "content-type": "application/json" } : {}, body: payload },
  );
  const type = out.headers["content-type"] || "";
  const shown = /^(text\/|application\/(json|javascript|xml))/.test(type) || !type ? out.body.toString("utf8") : `(${out.body.length} bytes of ${type})`;
  return { status: out.status, type, body: shown.length > 20_000 ? `${shown.slice(0, 20_000)}\n… (${shown.length} characters in all)` : shown, log: recentLog(store, identity, a, since) };
}
const recentLog = (store: Store, identity: Identity, a: CodeApp, since: number) =>
  logs(store, identity, a.id, 50)
    .filter((l) => l.at >= since)
    .reverse()
    .map((l) => `${l.level}: ${l.message}`);

function declared(store: Store, a: CodeApp, version: number | null) {
  const m = versionMeta(store, a.id, version);
  if (!m) return "";
  const parts = [
    m.jobs.length ? `jobs: ${m.jobs.join(", ")}` : "",
    m.schedules.length ? `schedules: ${m.schedules.map((s) => `${s.job} ${s.every ? `every ${s.every}` : `at ${s.at} ${s.tz} (${Array.isArray(s.days) ? s.days.join(",") : s.days})`}`).join("; ")}` : "",
    m.secrets.length ? `secrets: ${m.secrets.join(", ")}` : "",
    m.public ? "a public handler" : "",
  ].filter(Boolean);
  return parts.length ? `It declares ${parts.join("; ")}.` : "";
}

function status(store: Store, identity: Identity, a: CodeApp, draft: boolean) {
  const w = dataWorkspace(identity, a);
  const live = versionMeta(store, a.id, a.live_version);
  const set = secretNames(store, a.id, w).map((s) => s.name);
  const missing = (live?.secrets ?? versionMeta(store, a.id, a.version)?.secrets ?? []).filter((s) => !set.includes(s));
  const jobs = listJobs(store, a.id, w, draft ? "draft" : "live", 20);
  const bg = runAs(store, a.id, w);
  return {
    app: a.id,
    name: a.name,
    visibility: a.visibility,
    liveVersion: a.live_version,
    draftVersion: a.version,
    undeployedChanges: a.live_version !== a.version,
    declares: live ?? versionMeta(store, a.id, a.version) ?? null,
    backgroundRunsAs: bg ?? null,
    publicUrl: (live?.public ?? versionMeta(store, a.id, a.version)?.public) ? publicUrl(store, a.id, w) : null,
    secretsSet: set,
    secretsMissing: missing,
    gmail: accountsOf(store, w, "gmail"),
    jobs,
  };
}

export async function callCodeAppTool(store: Store, services: ServiceAdapters, identity: Identity, name: string, args: Record<string, any>) {
  if (!CODE_APP_TOOLS.includes(name)) return undefined;
  void services;
  try {
    if (name === LIST) return text(JSON.stringify({ apps: visibleApps(store, identity).map((a) => describe(store, identity, a)) }));
    if (name === WRITE) {
      const a = await saveApp(store, identity, args);
      const lines = [`Saved "${a.name}" (${a.id}) as version ${a.version}, a draft. ${a.live_version == null ? "Nobody but its builders can open it until it is deployed." : `People still use version ${a.live_version} until you deploy.`}`];
      try {
        const { problems } = await describeVersion(store, a, "draft", identity);
        const d = declared(store, a, a.version);
        if (d) lines.push(d);
        if (problems.length) lines.push(`Fix: ${problems.join("; ")}`);
        const r = await tryRequest(store, identity, a, "draft", { method: "GET", path: "/" });
        lines.push(`GET / answered ${r.status}${r.type ? ` (${r.type})` : ""}.${r.status >= 400 ? `\n${r.body.slice(0, 2000)}` : ""}${r.log.length ? `\nLog:\n${r.log.join("\n")}` : ""}`);
      } catch (error) {
        lines.push(`Trying it failed: ${(error as Error).message}`);
      }
      lines.push(`Next: test with ${TRY}, then ${DEPLOY}.`);
      return text(lines.join("\n"));
    }
    const a = mustUse(store, identity, args.app);
    if (name === OPEN) {
      const mode: Mode = a.live_version == null ? "draft" : "live";
      const url = `${origin()}/a/${sessionFor(store, identity, a, { mode, embed: true })}/`;
      return {
        ...text(`"${a.name}" is open above${mode === "draft" ? " (its draft: it isn't deployed yet)" : ""}. In the browser: ${link(a)}`),
        structuredContent: { name: a.name, url, link: link(a), mode },
        _meta: uiMeta,
      };
    }
    if (name === LOGS) {
      const l = logs(store, identity, a.id, Math.min(Number(args.limit) || 50, 500));
      return text(l.length ? l.map((x) => `${new Date(x.at).toISOString()} ${x.level}: ${x.message}`).join("\n") : "The log is empty.");
    }
    if (!canEdit(store, identity, a)) throw new AppError("Only the app's builders can do that", 403);
    if (name === STATUS) return text(JSON.stringify(status(store, identity, a, !!args.draft), null, 1));
    if (name === TRY) {
      const mode: Mode = args.live ? "live" : "draft";
      if (args.reset) {
        if (mode === "live") throw new AppError("reset only empties test data");
        await resetTestData(store, a, identity);
      }
      if (args.job || args.job_id) {
        const since = Date.now() - 1;
        const w = dataWorkspace(identity, a);
        let id = String(args.job_id || "");
        if (id) {
          const moved = store.db.prepare("UPDATE code_app_jobs SET run_at=? WHERE id=? AND app_id=? AND workspace=? AND status IN ('queued','waiting')").run(Date.now(), id, a.id, w);
          if (!moved.changes) throw new AppError(`Job ${id} isn't waiting`);
        } else id = startJob(store, { app: a.id, workspace: w, mode, user: identity.user, name: args.job, input: args.input ?? null }).id;
        const r = await claimAndRun(store, id);
        const j = store.db.prepare("SELECT status, steps, run_at, result, error FROM code_app_jobs WHERE id=?").get(id) as any;
        const log = recentLog(store, identity, a, since);
        const steps = Object.keys(JSON.parse(j.steps));
        return text(
          [
            `Job ${id}: ${j.status}${j.status === "waiting" ? ` until ${new Date(Number(j.run_at)).toISOString()} (continue now with job_id)` : ""}.`,
            steps.length ? `Steps done: ${steps.join(", ")}` : "No steps done.",
            j.result ? `Result: ${j.result}` : "",
            j.error ? `Error: ${j.error}` : "",
            log.length ? `Log:\n${log.join("\n")}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
          r?.outcome === "failed" || r?.outcome === "retry",
        );
      }
      const r = await tryRequest(store, identity, a, mode, { method: String(args.method || "GET").toUpperCase(), path: String(args.path || "/"), body: args.body, public: !!args.public });
      return text(`${r.status} ${r.type}\n\n${r.body}${r.log.length ? `\n\nLog:\n${r.log.join("\n")}` : ""}`, r.status >= 500);
    }
    if (name === READ) {
      const version = Number(args.version) || a.version;
      const files = appFiles(store, a.id, version);
      if (!files) throw new AppError(`No version ${version}`);
      const picked = args.path ? { [String(args.path)]: files[String(args.path)] ?? "(no such file)" } : files;
      return text(JSON.stringify({ app: a.id, version, files: picked }));
    }
    if (name === DEPLOY) {
      const b = deployApp(store, identity, a.id, args.version);
      if (!versionMeta(store, b.id, b.live_version)) await describeVersion(store, b, "live", identity);
      const s = status(store, identity, getApp(store, b.id)!, false);
      const lines = [`Version ${b.live_version} of "${b.name}" is live.`, declared(store, b, b.live_version)];
      if (s.declares?.schedules.length) lines.push(s.backgroundRunsAs ? `Schedules run as ${s.backgroundRunsAs}.` : "Schedules won't run until someone turns on background running in OrbytLink → Apps → the app → Settings.");
      if (s.publicUrl) lines.push(`Public link: ${s.publicUrl}`);
      if (s.secretsMissing.length) lines.push(`Secrets not set yet: ${s.secretsMissing.join(", ")}. Ask a workspace admin to add them in OrbytLink → Apps → "${b.name}" → Settings.`);
      lines.push(`Open it: ${link(b)}`);
      return text(lines.filter(Boolean).join("\n"));
    }
    if (name === SHARE) {
      mustEdit(store, identity, a.id);
      const b = setVisibility(store, identity, a.id, args.visibility, true);
      return text(`"${b.name}" is now ${b.visibility === "workspace" ? "open to everyone in this workspace" : "private to its maker"}.`);
    }
  } catch (error) {
    return text((error as Error).message, true);
  }
  return undefined;
}
