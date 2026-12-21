import express, { type Express, type Request, type Response, type RequestHandler } from "express";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import type { ServiceAdapters } from "../adapters.js";
import { isOperator } from "../admin.js";
import { startAppConnect } from "../oauth.js";
import {
  appFiles,
  AppError,
  byPublicTag,
  canEdit,
  dataWorkspace,
  deleteApp,
  deployApp,
  describe,
  getApp,
  isAdmin,
  logs,
  mustEdit,
  mustManage,
  mustUse,
  runAs,
  secretNames,
  setBackground,
  setSecret,
  setVisibility,
  versionMeta,
  versions,
  visibleApps,
  type Mode,
} from "./service.js";
import { accountsOf, checkRunner, codeFor, describeVersion, invoke, publicUrl, readSession, resetTestData, rpc, runnerReady, sessionFor } from "./runner.js";
import { cancelJob, listJobs } from "./jobs.js";

// An app's pages are served at /a/<session>/…, on this origin but sandboxed: the browser gives
// them an opaque origin, so they can't read OrbytLink's cookies, pages or API, and the gateway
// drops any cookie they try to set. The session in the path says who is using the app; links the
// app makes relative to its own pages keep it. Pages may load scripts and styles from public CDNs
// and talk only to their own app. An embed session (the app's view inside Claude) may be framed by
// other sites; any other only by OrbytLink. Public pages (/p/<tag>/) are sandboxed the same way
// and can't be framed at all.
const csp = (frameAncestors: string) =>
  [
    "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads",
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com https://esm.sh",
    "style-src 'self' 'unsafe-inline' https:",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https:",
    "media-src 'self' data: blob: https:",
    "connect-src 'self'",
    "frame-src 'none'",
    "form-action 'self'",
    "base-uri 'self'",
    `frame-ancestors ${frameAncestors}`,
  ].join("; ");
const APP_CSP = csp("'self'");
const EMBED_CSP = csp("'self' https:");
const PUBLIC_CSP = csp("'none'");

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const messagePage = (title: string, body: string, close = false) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>body{font:15px/1.5 system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 20px;color:#191919}h1{font-size:20px;margin:0 0 8px}p{color:#555}</style></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p>${close ? "<script>setTimeout(function(){window.close()},1500)</script>" : ""}</body></html>`;

const pathOf = (req: Request) => {
  const rest = (req.params as any).rest;
  return `/${Array.isArray(rest) ? rest.join("/") : String(rest ?? "")}${req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : ""}`;
};
const headersOf = (req: Request) => {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
  return headers;
};
const cors = (req: Request, res: Response) => {
  // The sandboxed page has an opaque origin, so its own fetches and module scripts are
  // cross-origin. The session in the path is the credential (no cookies), so any origin may read.
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method !== "OPTIONS") return false;
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE");
  res.setHeader("Access-Control-Allow-Headers", String(req.headers["access-control-request-headers"] ?? "content-type").slice(0, 500));
  res.setHeader("Access-Control-Max-Age", "600");
  res.status(204).end();
  return true;
};
const send = (res: Response, out: { status: number; headers: Record<string, string>; body: Buffer }, base: string) => {
  for (const [k, v] of Object.entries(out.headers)) res.setHeader(k, k === "location" && v.startsWith("/") && !v.startsWith("//") ? base + v.slice(1) : v);
  res.status(out.status).send(out.body);
};

export function configurePublicCodeAppRoutes(app: Express, store: Store, services: ServiceAdapters, limit: RequestHandler, publicLimit: RequestHandler) {
  const raw = express.raw({ type: () => true, limit: "2mb" });
  const serve: RequestHandler = async (req, res, next) => {
    try {
      const token = String(req.params.session);
      const s = readSession(store, token);
      res.setHeader("Content-Security-Policy", s?.embed ? EMBED_CSP : APP_CSP);
      // The gateway sends DENY everywhere; app pages may be framed by OrbytLink, embeds by any site.
      if (s?.embed) res.removeHeader("X-Frame-Options");
      else res.setHeader("X-Frame-Options", "SAMEORIGIN");
      if (cors(req, res)) return;
      if (!s) return void res.status(404).type("text").send("This app link has expired or isn't yours. Open the app again from OrbytLink.");
      const base = `/a/${token}/`;
      const path = pathOf(req);
      // Connect an account from inside the app: Google's sign-in, then back to a page that closes.
      const connect = /^\/__ol\/connect\/([a-z-]{2,40})(?:\?|$)/.exec(path);
      if (connect) {
        res.removeHeader("Content-Security-Policy");
        res.removeHeader("Access-Control-Allow-Origin");
        if (!isAdmin(s.identity)) return void res.status(403).type("html").send(messagePage("Ask a workspace admin", "Only a workspace admin can connect an account for this workspace."));
        try {
          const url = startAppConnect(store, s.identity, connect[1], { send: req.query.send === "1" });
          return void res.redirect(302, url);
        } catch (error) {
          return void res.status(400).type("html").send(messagePage("Can't connect", (error as Error).message));
        }
      }
      const out = await invoke(store, { app: s.app, workspace: dataWorkspace(s.identity, s.app), user: s.identity.user, identity: s.identity, mode: s.mode, base }, { method: req.method, path, headers: headersOf(req), body: Buffer.isBuffer(req.body) ? req.body : undefined });
      send(res, out, base);
    } catch (error) {
      next(error);
    }
  };
  // /a/<session> without the slash: send it to the slash, so the app's relative links resolve.
  app.all("/a/:session", limit, raw, (req, res, next) =>
    req.path.endsWith("/") ? serve(req, res, next) : res.redirect(302, `/a/${encodeURIComponent(String(req.params.session))}/`),
  );
  app.all("/a/:session/*rest", limit, raw, serve);

  // Public: anyone, no sign-in. The app's public handler, on the live version and that
  // workspace's data, running as the person background running is on for (if anyone).
  const servePublic: RequestHandler = async (req, res, next) => {
    try {
      res.setHeader("Content-Security-Policy", PUBLIC_CSP);
      res.setHeader("X-Frame-Options", "DENY");
      if (cors(req, res)) return;
      const tag = String(req.params.tag);
      const found = byPublicTag(store, tag);
      const a = found && getApp(store, found.app_id);
      if (!found || !a || a.live_version == null || !versionMeta(store, a.id, a.live_version)?.public) return void res.status(404).type("text").send("Not found");
      if (a.visibility !== "platform" && found.workspace !== a.workspace) return void res.status(404).type("text").send("Not found");
      const base = `/p/${tag}/`;
      const out = await invoke(store, { app: a, workspace: found.workspace, user: runAs(store, a.id, found.workspace) || "", mode: "live", kind: "public", base }, { method: req.method, path: pathOf(req), headers: headersOf(req), body: Buffer.isBuffer(req.body) ? req.body : undefined });
      send(res, out, base);
    } catch (error) {
      next(error);
    }
  };
  app.all("/p/:tag", publicLimit, raw, (req, res, next) => (req.path.endsWith("/") ? servePublic(req, res, next) : res.redirect(302, `/p/${encodeURIComponent(String(req.params.tag))}/`)));
  app.all("/p/:tag/*rest", publicLimit, raw, servePublic);

  // Only the runner calls these, with the shared secret and a pass the gateway signed.
  const runnerOnly: RequestHandler = (req, res, next) => (checkRunner(req.headers["x-ol-runner"]) ? next() : void res.status(404).json({ error: "Not found" }));
  app.get("/internal/apps/code", runnerOnly, (req, res, next) => {
    try {
      res.json(codeFor(store, req.headers["x-ol-cap"]));
    } catch (e) {
      next(e);
    }
  });
  app.post("/internal/apps/rpc", runnerOnly, express.json({ limit: "2mb" }), async (req, res, next) => {
    try {
      res.json({ result: await rpc(store, services, req.headers["x-ol-cap"], req.body?.method, req.body?.args) });
    } catch (e) {
      next(e);
    }
  });
}

export function configureCodeAppRoutes(app: Express, store: Store, permit: (p: string) => RequestHandler) {
  const me = (res: Response) => res.locals.identity as Identity;
  const route =
    (fn: (req: Request, res: Response) => unknown): RequestHandler =>
    async (req, res, next) => {
      try {
        res.json(await fn(req, res));
      } catch (e) {
        next(e);
      }
    };
  const id = (req: Request) => String(req.params.id);
  const mode = (v: unknown): Mode | undefined => (v === "draft" || v === "live" ? v : undefined);
  app.get(
    "/api/code-apps",
    permit("read"),
    route((_req, res) => ({ runner: runnerReady(), operator: isOperator(store, me(res)), apps: visibleApps(store, me(res)).map((a) => describe(store, me(res), a)) })),
  );
  app.get(
    "/api/code-apps/:id",
    permit("read"),
    route((req, res) => {
      const a = mustUse(store, me(res), id(req));
      return { ...describe(store, me(res), a), versions: canEdit(store, me(res), a) ? versions(store, me(res), a.id) : [] };
    }),
  );
  app.post(
    "/api/code-apps/:id/session",
    permit("read"),
    route((req, res) => {
      const a = mustUse(store, me(res), id(req));
      const m = mode(req.body?.mode) ?? (a.live_version == null ? "draft" : "live");
      return { url: `/a/${sessionFor(store, me(res), a, { mode: m })}/`, mode: m };
    }),
  );
  app.get(
    "/api/code-apps/:id/files",
    permit("read"),
    route((req, res) => {
      const a = mustUse(store, me(res), id(req));
      if (!canEdit(store, me(res), a)) throw new AppError("Only the app's builders can read its code", 403);
      const version = Number(req.query.version) || a.version;
      return { version, files: appFiles(store, a.id, version) ?? {} };
    }),
  );
  // Everything a workspace sees and keeps for an app: what it declares, background running,
  // secrets (names only), its public link, Gmail accounts, and recent jobs.
  app.get(
    "/api/code-apps/:id/settings",
    permit("read"),
    route((req, res) => {
      const i = me(res);
      const a = mustUse(store, i, id(req));
      const w = dataWorkspace(i, a);
      const live = versionMeta(store, a.id, a.live_version);
      const draft = versionMeta(store, a.id, a.version);
      const declared = live ?? draft;
      const builder = canEdit(store, i, a);
      return {
        canManage: isAdmin(i) || (a.visibility !== "platform" && builder),
        declares: declared ?? null,
        background: { runsAs: runAs(store, a.id, w) ?? null, you: i.user },
        secrets: [...new Set([...(declared?.secrets ?? []), ...secretNames(store, a.id, w).map((s) => s.name)])].map((name) => {
          const s = secretNames(store, a.id, w).find((x) => x.name === name);
          return { name, set: !!s, at: s?.at ?? null, by: s?.by ?? null, declared: !!declared?.secrets.includes(name) };
        }),
        publicUrl: declared?.public ? publicUrl(store, a.id, w) : null,
        gmail: accountsOf(store, w, "gmail"),
        jobs: listJobs(store, a.id, w, mode(req.query.mode) === "draft" && builder ? "draft" : "live", 30),
      };
    }),
  );
  app.put(
    "/api/code-apps/:id/background",
    permit("read"),
    route((req, res) => {
      const i = me(res);
      const a = mustManage(store, i, id(req));
      setBackground(store, a.id, dataWorkspace(i, a), req.body?.on ? i.user : null);
      store.audit(dataWorkspace(i, a), i.user, req.body?.on ? "app.background-on" : "app.background-off", a.name);
      return { runsAs: runAs(store, a.id, dataWorkspace(i, a)) ?? null };
    }),
  );
  app.put("/api/code-apps/:id/secrets", permit("read"), route((req, res) => setSecret(store, me(res), id(req), req.body?.name, req.body?.value)));
  app.post(
    "/api/code-apps/:id/jobs/:job/cancel",
    permit("read"),
    route((req, res) => {
      const i = me(res);
      const a = mustManage(store, i, id(req));
      return cancelJob(store, a.id, dataWorkspace(i, a), mode(req.body?.mode) ?? "live", String(req.params.job));
    }),
  );
  app.post(
    "/api/code-apps/:id/deploy",
    permit("read"),
    route(async (req, res) => {
      const b = deployApp(store, me(res), id(req), req.body?.version);
      if (!versionMeta(store, b.id, b.live_version)) await describeVersion(store, b, "live", me(res)).catch(() => undefined);
      return describe(store, me(res), getApp(store, b.id)!);
    }),
  );
  app.post(
    "/api/code-apps/:id/reset-test-data",
    permit("read"),
    route(async (req, res) => {
      const a = mustEdit(store, me(res), id(req));
      await resetTestData(store, a, me(res));
      return { ok: true };
    }),
  );
  app.get("/api/code-apps/:id/logs", permit("read"), route((req, res) => ({ logs: logs(store, me(res), id(req), Number(req.query.limit) || 100) })));
  app.put("/api/code-apps/:id/visibility", permit("read"), route((req, res) => describe(store, me(res), setVisibility(store, me(res), id(req), req.body?.visibility))));
  app.delete("/api/code-apps/:id", permit("read"), route((req, res) => deleteApp(store, me(res), id(req))));
}
