// Outreach routes: the page's calls (/api/outreach/*, signed in, this workspace), and the two public
// links every email carries: unsubscribe (/o/u/<token>) and the open pixel (/o/o/<token>.gif).
import express, { type Express, type Request, type RequestHandler, type Response } from "express";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import { startAppConnect } from "../oauth.js";
import { personIn } from "../codeapps/runner.js";
import { aiConfigured } from "../ai.js";
import { defaultModel } from "../ai-media.js";
import { textModels } from "../catalog.js";
import {
  approve,
  campaignView,
  campaigns,
  createCampaign,
  createList,
  deleteCampaign,
  deleteLeads,
  deleteList,
  editMessage,
  enroll,
  enrollments,
  importLeads,
  inbox,
  listLeads,
  lists,
  mailboxes,
  messages,
  overview,
  saveCampaign,
  resumeMailbox, saveMailbox,
  setStatus,
  suppress,
  suppressions,
  unsuppress,
} from "./service.js";
import { health } from "./health.js";
import { openByToken, tick, unsubscribeByToken } from "./engine.js";

const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>body{font:15px/1.5 system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 20px;color:#191919}h1{font-size:20px;margin:0 0 8px}p{color:#555}button{font:inherit;padding:10px 16px;border-radius:8px;border:1px solid #191919;background:#191919;color:#fff;cursor:pointer}</style></head><body>${body}</body></html>`;
const PUBLIC_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

// Before the JSON parser and the origin check: mail apps POST the one-click unsubscribe.
export function configurePublicOutreachRoutes(app: Express, store: Store, limit: RequestHandler) {
  const tok = (req: Request) => String(req.params.token || "").replace(/\.gif$/, "").slice(0, 64);
  app.get("/o/o/:token", limit, (req, res) => {
    try {
      openByToken(store, tok(req));
    } catch {
      // The image is served whatever happens.
    }
    res.set({ "Content-Type": "image/gif", "Cache-Control": "no-store, max-age=0", "Content-Security-Policy": PUBLIC_CSP }).send(GIF);
  });
  app.get("/o/u/:token", limit, (req, res) => {
    const known = !!store.db.prepare("SELECT 1 FROM ob_messages WHERE token=?").get(tok(req));
    res.set("Content-Security-Policy", PUBLIC_CSP).type("html");
    if (!known) return void res.status(404).send(page("Link not found", "<h1>Link not found</h1><p>This unsubscribe link isn't valid. Reply to the email and ask to be removed instead.</p>"));
    res.send(page("Unsubscribe", `<h1>Unsubscribe</h1><p>You won't get any more of these emails.</p><form method="post"><button type="submit">Unsubscribe</button></form>`));
  });
  app.post("/o/u/:token", limit, express.urlencoded({ extended: false, limit: "4kb" }), (req, res) => {
    const ok = unsubscribeByToken(store, tok(req));
    res.set("Content-Security-Policy", PUBLIC_CSP).type("html");
    if (!ok) return void res.status(404).send(page("Link not found", "<h1>Link not found</h1><p>This unsubscribe link isn't valid.</p>"));
    res.send(page("Unsubscribed", "<h1>You're unsubscribed</h1><p>You won't get any more of these emails.</p>"));
  });
}

export function configureOutreachRoutes(app: Express, store: Store, permit: (p: string) => RequestHandler) {
  const me = (res: Response) => res.locals.identity as Identity;
  const w = (res: Response) => me(res).workspace;
  const route =
    (fn: (req: Request, res: Response) => unknown): RequestHandler =>
    async (req, res, next) => {
      try {
        res.json(await fn(req, res));
      } catch (e) {
        next(e);
      }
    };
  const id = (req: Request) => Number(req.params.id);
  const isAdmin = (i: Identity) => i.permissions.includes("configure");

  app.get(
    "/api/outreach",
    permit("read"),
    route((_req, res) => {
      const models = aiConfigured(store) ? textModels(store).map((m: any) => ({ id: m.id, name: m.name })) : [];
      return { ...overview(store, w(res)), admin: isAdmin(me(res)), mailboxes: mailboxes(store, w(res)), lists: lists(store, w(res)), ai: { models, default: defaultModel(store, "text") ?? null } };
    }),
  );
  // Mailboxes: everyone sees them; admins connect them and set their limits.
  app.put("/api/outreach/mailboxes/:api", permit("configure"), route((req, res) => saveMailbox(store, me(res), String(req.params.api), req.body ?? {})));
  app.post("/api/outreach/mailboxes/:api/resume", permit("configure"), route((req, res) => resumeMailbox(store, me(res), String(req.params.api))));
  app.get("/api/outreach/health", permit("read"), route((_req, res) => health(store, w(res))));
  // Look the domains' records up again, after they were changed.
  app.post("/api/outreach/health/check", permit("read"), route((_req, res) => health(store, w(res), true)));
  app.post(
    "/api/outreach/mailboxes/connect",
    permit("configure"),
    route((_req, res) => {
      const who = personIn(store, me(res).user, w(res));
      if (!who) throw Object.assign(new Error("Sign in again to connect a mailbox."), { status: 403 });
      return { url: startAppConnect(store, who, "gmail", { send: true }) };
    }),
  );

  // Leads, lists and the suppression list.
  app.get("/api/outreach/leads", permit("read"), route((req, res) => listLeads(store, w(res), req.query)));
  app.post("/api/outreach/leads/import", permit("call"), express.json({ limit: "8mb" }), route((req, res) => importLeads(store, me(res), req.body ?? {})));
  app.post("/api/outreach/leads/delete", permit("call"), route((req, res) => deleteLeads(store, me(res), req.body?.ids)));
  app.post("/api/outreach/lists", permit("call"), route((req, res) => createList(store, me(res), String(req.body?.name ?? "").trim())));
  app.delete("/api/outreach/lists/:id", permit("call"), route((req, res) => deleteList(store, w(res), id(req))));
  app.get("/api/outreach/suppression", permit("read"), route((_req, res) => ({ entries: suppressions(store, w(res)) })));
  app.post("/api/outreach/suppression", permit("call"), route((req, res) => suppress(store, w(res), String(req.body?.value ?? ""), "added")));
  app.post("/api/outreach/suppression/remove", permit("configure"), route((req, res) => unsuppress(store, w(res), String(req.body?.value ?? ""))));

  // Campaigns.
  app.get("/api/outreach/campaigns", permit("read"), route((_req, res) => ({ campaigns: campaigns(store, w(res)) })));
  app.post("/api/outreach/campaigns", permit("call"), route((req, res) => createCampaign(store, me(res), String(req.body?.name ?? ""))));
  app.get("/api/outreach/campaigns/:id", permit("read"), route((req, res) => campaignView(store, w(res), id(req))));
  app.put("/api/outreach/campaigns/:id", permit("call"), route((req, res) => saveCampaign(store, me(res), id(req), req.body ?? {})));
  app.post("/api/outreach/campaigns/:id/status", permit("call"), route((req, res) => setStatus(store, me(res), id(req), String(req.body?.status ?? ""))));
  app.post("/api/outreach/campaigns/:id/enroll", permit("call"), route((req, res) => enroll(store, me(res), id(req), req.body ?? {})));
  app.get("/api/outreach/campaigns/:id/leads", permit("read"), route((req, res) => enrollments(store, w(res), id(req), req.query)));
  app.delete("/api/outreach/campaigns/:id", permit("call"), route((req, res) => deleteCampaign(store, me(res), id(req))));

  // Emails: the review queue, the outbox and what was sent; replies and bounces.
  app.get("/api/outreach/messages", permit("read"), route((req, res) => messages(store, w(res), req.query)));
  app.put("/api/outreach/messages/:id", permit("call"), route((req, res) => editMessage(store, w(res), id(req), req.body ?? {})));
  app.post("/api/outreach/messages/review", permit("call"), route((req, res) => approve(store, me(res), req.body?.ids, String(req.body?.action ?? ""))));
  app.get("/api/outreach/inbox", permit("read"), route((req, res) => inbox(store, w(res), req.query)));
  // "Run now": prepare and send what's due without waiting for the next pass.
  app.post(
    "/api/outreach/run",
    permit("call"),
    route(async () => {
      await tick(store);
      return { ok: true };
    }),
  );
}
