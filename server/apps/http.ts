import type { Express, NextFunction, Request, Response, RequestHandler } from "express";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import { appsReady, checkHookToken, readLinkToken } from "./runtime.js";
import { connectionsOfKind } from "./connectors.js";
import {
  addRows,
  appDetail,
  appRows,
  appViews,
  archiveApp,
  catalog,
  createAppFrom,
  describeApp,
  followLink,
  linkDone,
  linkTarget,
  linkText,
  listApps,
  pauseApp,
  runCommand,
  runManual,
  runWebhook,
  saveAppManifest,
  startApp,
  updateAppSettings,
} from "./service.js";
import { installApp, shareApp, sharedWithMe } from "./sharing.js";

type Permit = (permission: string) => (req: Request, res: Response, next: NextFunction) => void;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 20px;color:#111}button{font:inherit;padding:8px 16px;border-radius:8px;border:1px solid #111;background:#111;color:#fff;cursor:pointer}</style></head><body>${body}</body></html>`;

export function configureAppRoutes(app: Express, store: Store, permit: Permit) {
  const identity = (res: Response) => res.locals.identity as Identity;
  const id = (req: Request) => String(req.params.id);
  app.get("/api/apps", permit("read"), (_req, res) => {
    const i = identity(res);
    res.json({
      available: appsReady(),
      templates: catalog(store, i.workspace),
      connections: { gmail: connectionsOfKind(store, i.workspace, "gmail").map((c) => ({ id: c.id, name: c.name, connected: !!c.oauthState?.connected })) },
      apps: listApps(store, i.workspace).map((a) => describeApp(store, a)),
    });
  });
  app.post("/api/apps", permit("configure"), (req, res) => res.json(createAppFrom(store, identity(res), req.body ?? {})));
  app.post("/api/app-manifests", permit("configure"), (req, res) => res.json(saveAppManifest(store, identity(res), req.body)));
  // Sharing an app's file with other workspaces (sharing.ts).
  app.get("/api/app-manifests/shared", permit("read"), (_req, res) => res.json(sharedWithMe(store, identity(res))));
  app.post("/api/app-manifests/install", permit("configure"), async (req, res) => res.json(await installApp(store, identity(res), req.body ?? {})));
  app.post("/api/app-manifests/:key/share", permit("configure"), (req, res) => res.json(shareApp(store, identity(res), { ...(req.body ?? {}), key: String(req.params.key) })));
  app.get("/api/apps/:id", permit("read"), (req, res) => res.json(appDetail(store, identity(res), id(req))));
  app.get("/api/apps/:id/views", permit("read"), (req, res) => res.json(appViews(store, identity(res), id(req))));
  app.put("/api/apps/:id", permit("configure"), (req, res) => res.json(updateAppSettings(store, identity(res), id(req), req.body ?? {})));
  app.delete("/api/apps/:id", permit("configure"), async (req, res) => res.json(await archiveApp(store, identity(res), id(req))));
  app.post("/api/apps/:id/start", permit("configure"), async (req, res) => res.json(await startApp(store, identity(res), id(req))));
  app.post("/api/apps/:id/pause", permit("configure"), (req, res) => res.json(pauseApp(store, identity(res), id(req))));
  app.post("/api/apps/:id/run/:workflow", permit("configure"), async (req, res) => res.json(await runManual(store, identity(res), id(req), String(req.params.workflow), req.body?.input)));
  app.get("/api/apps/:id/rows/:table", permit("read"), (req, res) =>
    res.json(appRows(store, identity(res), id(req), String(req.params.table), { limit: Number(req.query.limit) || undefined })),
  );
  app.post("/api/apps/:id/rows/:table", permit("configure"), async (req, res) => res.json(await addRows(store, identity(res), id(req), String(req.params.table), req.body?.rows)));
  app.post("/api/apps/:id/rows/:table/:row/:command", permit("configure"), async (req, res) =>
    res.json(await runCommand(store, identity(res), id(req), String(req.params.row), String(req.params.command))),
  );
}

// Public: a signed link per row (unsubscribe) and webhooks. Opening a link shows a button, because
// mail scanners open links on their own; the POST (also RFC 8058 one-click) does it.
export function configurePublicAppRoutes(app: Express, store: Store, limit: RequestHandler) {
  const target = (req: Request) => {
    const t = readLinkToken(String(req.params.token));
    return t ? linkTarget(store, t) : undefined;
  };
  const missing = (res: Response) => res.status(404).type("html").send(page("Link not found", "<p>This link isn't valid any more.</p>"));
  app.get("/l/:token", limit, (req, res) => {
    const x = target(req);
    if (!x) return void missing(res);
    const title = linkText(x, x.link.title);
    res.type("html");
    if (linkDone(x)) return void res.send(page(title, `<p>${esc(linkText(x, x.link.done))}</p>`));
    res.send(page(title, `<p>${esc(linkText(x, x.link.confirm))}</p><form method="post"><button type="submit">${esc(linkText(x, x.link.button))}</button></form>`));
  });
  app.post("/l/:token", limit, async (req, res, next) => {
    try {
      const x = target(req);
      if (!x) return void missing(res);
      await followLink(x);
      res.type("html").send(page(linkText(x, x.link.title), `<p>${esc(linkText(x, x.link.done))}</p>`));
    } catch (error) {
      next(error);
    }
  });
  app.post("/hooks/:app/:workflow/:token", limit, async (req, res, next) => {
    try {
      if (!checkHookToken(String(req.params.app), String(req.params.workflow), String(req.params.token))) return void res.status(404).json({ error: "No such hook" });
      res.json(await runWebhook(store, String(req.params.app), String(req.params.workflow), req.body));
    } catch (error) {
      next(error);
    }
  });
}
