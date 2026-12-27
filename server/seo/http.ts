// SEO's routes for the /seo page: the overview, and every action by name (tools.ts), signed in, in
// this workspace. The action list decides what needs more than read access.
import type { Express, RequestHandler, Response } from "express";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import type { ServiceAdapters } from "../adapters.js";
import { overview, seoAction } from "./tools.js";

export function configureSeoRoutes(app: Express, store: Store, services: ServiceAdapters, permit: (p: string) => RequestHandler) {
  const me = (res: Response) => res.locals.identity as Identity;
  app.get("/api/seo", permit("read"), (_req, res, next) => {
    try {
      const i = me(res);
      res.json({ ...overview(store, i.workspace), canEdit: i.permissions.includes("call"), admin: i.permissions.includes("configure") });
    } catch (e) {
      next(e);
    }
  });
  app.post("/api/seo/do/:action", permit("read"), async (req, res, next) => {
    try {
      res.json(await seoAction({ store, services, identity: me(res) }, String(req.params.action), req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });
}
