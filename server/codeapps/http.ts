import express, { type Express, type Request, type Response, type RequestHandler } from "express";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import type { ServiceAdapters } from "../adapters.js";
import { isOperator } from "../admin.js";
import { appFiles, canEdit, deleteApp, describe, logs, mustUse, revertApp, setVisibility, versions, visibleApps } from "./service.js";
import { checkRunner, codeFor, invoke, readSession, rpc, runnerReady, sessionFor } from "./runner.js";

// An app's pages are served at /a/<session>/…, on this origin but sandboxed: the browser gives
// them an opaque origin, so they can't read OrbytLink's cookies, pages or API, and the gateway
// drops any cookie they try to set. The session in the path says who is using the app; links the
// app makes relative to its own pages keep it. Pages may load scripts and styles from public CDNs
// and talk only to their own app.
const APP_CSP = [
  "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads",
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
  "frame-ancestors 'self'",
].join("; ");

export function configurePublicCodeAppRoutes(app: Express, store: Store, services: ServiceAdapters, limit: RequestHandler) {
  const raw = express.raw({ type: () => true, limit: "2mb" });
  const serve: RequestHandler = async (req, res, next) => {
    try {
      const token = String(req.params.session);
      const s = readSession(store, token);
      res.setHeader("Content-Security-Policy", APP_CSP);
      res.setHeader("X-Frame-Options", "SAMEORIGIN");
      // The sandboxed page has an opaque origin, so its own fetches and module scripts are
      // cross-origin. The session in the path is the credential (no cookies), so any origin may read.
      res.setHeader("Access-Control-Allow-Origin", "*");
      if (req.method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE");
        res.setHeader("Access-Control-Allow-Headers", String(req.headers["access-control-request-headers"] ?? "content-type").slice(0, 500));
        res.setHeader("Access-Control-Max-Age", "600");
        return void res.status(204).end();
      }
      if (!s) return void res.status(404).type("text").send("This app link has expired or isn't yours. Open the app again from OrbytLink.");
      const base = `/a/${token}/`;
      const rest = (req.params as any).rest;
      const path = `/${Array.isArray(rest) ? rest.join("/") : String(rest ?? "")}${req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : ""}`;
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
      const out = await invoke(store, s.identity, s.app, { method: req.method, path, headers, body: Buffer.isBuffer(req.body) ? req.body : undefined }, base);
      for (const [k, v] of Object.entries(out.headers)) res.setHeader(k, k === "location" && v.startsWith("/") && !v.startsWith("//") ? base + v.slice(1) : v);
      res.status(out.status).send(out.body);
    } catch (error) {
      next(error);
    }
  };
  // /a/<session> without the slash: send it to the slash, so the app's relative links resolve.
  app.all("/a/:session", limit, raw, (req, res, next) =>
    req.path.endsWith("/") ? serve(req, res, next) : res.redirect(302, `/a/${encodeURIComponent(String(req.params.session))}/`),
  );
  app.all("/a/:session/*rest", limit, raw, serve);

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
      return { url: `/a/${sessionFor(store, me(res), a)}/` };
    }),
  );
  app.get(
    "/api/code-apps/:id/files",
    permit("read"),
    route((req, res) => {
      const a = mustUse(store, me(res), id(req));
      if (!canEdit(store, me(res), a)) throw Object.assign(new Error("Only the app's builders can read its code"), { status: 403 });
      const version = Number(req.query.version) || a.version;
      return { version, files: appFiles(store, a.id, version) ?? {} };
    }),
  );
  app.get("/api/code-apps/:id/logs", permit("read"), route((req, res) => ({ logs: logs(store, me(res), id(req), Number(req.query.limit) || 100) })));
  app.put("/api/code-apps/:id/visibility", permit("read"), route((req, res) => describe(store, me(res), setVisibility(store, me(res), id(req), req.body?.visibility))));
  app.post("/api/code-apps/:id/revert", permit("read"), route((req, res) => describe(store, me(res), revertApp(store, me(res), id(req), req.body?.version))));
  app.delete("/api/code-apps/:id", permit("read"), route((req, res) => deleteApp(store, me(res), id(req))));
}
