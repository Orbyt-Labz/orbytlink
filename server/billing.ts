import { recordStep } from "./steps.js";
import { randomBytes } from "node:crypto";
import type { Express, Request, RequestHandler, Response } from "express";
import type { Store } from "./store.js";
import type { Identity } from "./schema.js";
import { dodo, dodoConfiguredForPlans, dodoMode, dodoPdf } from "./payments.js";
import { grantIncluded } from "./credit.js";
import { activePlans, billingEnabled, graceMs, paygEnabled, planById, productOf, type Plan } from "./plans.js";

// A workspace's monthly plan, paid in US dollars through Dodo Payments subscriptions.
//
// Dodo is the source of truth. A webhook, the return page and the hourly check all end in the same
// place, syncSubscription(), which asks Dodo for the subscription and its payments and brings our
// tables in line. Each successful payment is one paid month, keyed by Dodo's payment id, so the same
// event seen twice (or out of order) can never add a month or its credit again.
//
//   billing_checkouts      a checkout someone opened, until it is paid or expires
//   billing_subscriptions  the workspace's current subscription (one row per workspace)
//   billing_periods        one row per paid month
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CHECKOUT_LIFE = DAY;
const fail = (message: string, status = 409) => Object.assign(new Error(message), { safe: true, status });
const origin = () => (process.env.APP_ORIGIN || "http://127.0.0.1:3100").replace(/\/+$/, "");
export const billingLink = () => `${origin()}/#plan`;

const ready = new WeakSet<Store>();
export function initBilling(store: Store) {
  if (ready.has(store)) return;
  store.db.exec(`
CREATE TABLE IF NOT EXISTS billing_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS billing_checkouts(id TEXT PRIMARY KEY, workspace TEXT NOT NULL, user TEXT NOT NULL, plan TEXT NOT NULL, session_id TEXT, url TEXT, status TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS billing_checkouts_ws ON billing_checkouts(workspace, status);
CREATE TABLE IF NOT EXISTS billing_subscriptions(workspace TEXT PRIMARY KEY, plan TEXT NOT NULL, subscription_id TEXT UNIQUE NOT NULL, customer_id TEXT, status TEXT NOT NULL, price_cents INTEGER NOT NULL, period_end INTEGER NOT NULL, cancel_at_end INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, checked_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS billing_periods(payment_id TEXT PRIMARY KEY, workspace TEXT NOT NULL, subscription_id TEXT NOT NULL, plan TEXT NOT NULL, amount_cents INTEGER NOT NULL, currency TEXT NOT NULL, starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS billing_periods_ws ON billing_periods(workspace, ends_at);`);
  ready.add(store);
}

type Sub = { workspace: string; plan: string; subscription_id: string; customer_id: string | null; status: string; price_cents: number; period_end: number; cancel_at_end: number; created_at: number; checked_at: number };
export const subscriptionOf = (store: Store, w: string) => {
  initBilling(store);
  return store.db.prepare("SELECT * FROM billing_subscriptions WHERE workspace=?").get(w) as Sub | undefined;
};
const RETRYING = new Set(["on_hold", "past_due"]);
// Until when the plan's features stay on. A paid month always runs to its end, whatever happens to the
// subscription; a renewal still being taken or retried gets a few days more.
export function planUntil(s: Sub) {
  return s.period_end + (s.status === "active" && !s.cancel_at_end ? graceMs() : RETRYING.has(s.status) ? graceMs() : 0);
}
// The plan a workspace has right now, or undefined.
export function currentPlan(store: Store, w: string, now = Date.now()): Plan | undefined {
  const s = subscriptionOf(store, w);
  return s && planUntil(s) > now ? planById(s.plan) : undefined;
}

// ── Bringing our record in line with Dodo ────────────────────────────────────
const time = (v: unknown) => {
  const t = Date.parse(String(v ?? ""));
  return Number.isFinite(t) ? t : null;
};
const monthAfter = (t: number) => {
  const d = new Date(t);
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + 1);
  if (d.getUTCDate() !== day) d.setUTCDate(0); // 31 January → the last day of February
  return d.getTime();
};
const ID = /^[A-Za-z0-9_-]{4,100}$/;

export async function syncSubscription(store: Store, subscriptionId: string, claim?: { workspace: string; plan: string; user: string }) {
  initBilling(store);
  if (!ID.test(subscriptionId)) return;
  const known = store.db.prepare("SELECT * FROM billing_subscriptions WHERE subscription_id=?").get(subscriptionId) as Sub | undefined;
  const workspace = known?.workspace ?? claim?.workspace;
  if (!workspace) return; // not one of ours
  const plan = planById(known?.plan ?? claim!.plan)!;
  const sub = await dodo("GET", `/subscriptions/${encodeURIComponent(subscriptionId)}`);
  if (!known) {
    // The first look at a new subscription: it must be for the plan's own product, in dollars, at its price.
    if (sub.product_id !== productOf(plan) || sub.currency !== "USD" || Number(sub.recurring_pre_tax_amount) !== plan.priceUsd * 100) {
      store.audit(workspace, "dodo", "billing.mismatch", `${subscriptionId} · expected $${plan.priceUsd}, got ${sub.currency} ${Number(sub.recurring_pre_tax_amount) / 100}`);
      throw fail("This subscription doesn't match the plan's price. Nothing was switched on; contact support.");
    }
    const other = subscriptionOf(store, workspace);
    if (other && ["active", "on_hold", "past_due"].includes(other.status)) {
      store.audit(workspace, "dodo", "billing.duplicate", `${subscriptionId} while ${other.subscription_id} is ${other.status}`);
      console.error(`[billing] ${workspace} paid for a second subscription (${subscriptionId}); cancel and refund it in Dodo.`);
      return;
    }
  }
  const price = known?.price_cents ?? plan.priceUsd * 100;
  // Newest first; a missed webhook never hides more than a few months.
  const list = await dodo("GET", `/payments?subscription_id=${encodeURIComponent(subscriptionId)}&page_size=20`);
  const fresh: { id: string; amount: number; starts: number; ends: number }[] = [];
  for (const row of Array.isArray(list.items) ? list.items : []) {
    const id = String(row?.payment_id ?? "");
    if (!ID.test(id) || row.status !== "succeeded" || store.db.prepare("SELECT 1 FROM billing_periods WHERE payment_id=?").get(id)) continue;
    const p = await dodo("GET", `/payments/${encodeURIComponent(id)}`);
    const ours = p.subscription_id === subscriptionId || (Array.isArray(p.subscription_ids) && p.subscription_ids.includes(subscriptionId));
    // A saved-card check is $0 and is not a month; a month is at least the plan's price (tax comes on top).
    if (p.status !== "succeeded" || !ours || p.currency !== "USD" || !(Number(p.total_amount) >= price)) continue;
    const service = (Array.isArray(p.service_periods) ? p.service_periods : []).find((x: any) => x?.subscription_id === subscriptionId);
    const paid = time(p.created_at) ?? Date.now();
    const next = time(sub.next_billing_date);
    const starts = time(service?.starts_at) ?? paid;
    fresh.push({ id, amount: Number(p.total_amount), starts, ends: time(service?.ends_at) ?? (next && next > paid + DAY ? next : monthAfter(paid)) });
  }
  const now = Date.now();
  const status = String(sub.status || "pending");
  store.transaction(() => {
    // The payments are the record of what was paid for, so a repeated event changes nothing here.
    for (const f of fresh.sort((a, b) => a.starts - b.starts)) {
      const added = store.db
        .prepare("INSERT OR IGNORE INTO billing_periods(payment_id,workspace,subscription_id,plan,amount_cents,currency,starts_at,ends_at,created_at) VALUES(?,?,?,?,?,'USD',?,?,?)")
        .run(f.id, workspace, subscriptionId, plan.id, f.amount, f.starts, f.ends, now).changes;
      if (!added) continue;
      // The month's credit, once per payment. One that is already over (a payment heard of late) has none.
      if (plan.includedCreditUsd && f.ends > now) grantIncluded(store, workspace, plan.includedCreditUsd * 1_000_000, f.id, f.ends);
      store.audit(workspace, "dodo", "billing.paid", `${plan.name} · until ${new Date(f.ends).toISOString().slice(0, 10)}`);
    }
    const last = store.db.prepare("SELECT starts_at, ends_at FROM billing_periods WHERE subscription_id=? ORDER BY ends_at DESC LIMIT 1").get(subscriptionId) as { starts_at: number; ends_at: number } | undefined;
    if (!last) return; // Nothing paid yet: no plan.
    // Dodo may bring the next charge forward (that is also how renewals are tried in test mode).
    const next = time(sub.next_billing_date);
    const end = next && next > last.starts_at && next < last.ends_at ? next : last.ends_at;
    store.db
      .prepare(
        `INSERT INTO billing_subscriptions(workspace,plan,subscription_id,customer_id,status,price_cents,period_end,cancel_at_end,created_at,checked_at) VALUES(?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(workspace) DO UPDATE SET plan=excluded.plan, subscription_id=excluded.subscription_id, customer_id=excluded.customer_id, status=excluded.status, price_cents=excluded.price_cents, period_end=excluded.period_end, cancel_at_end=excluded.cancel_at_end,
           created_at=CASE WHEN billing_subscriptions.subscription_id=excluded.subscription_id THEN billing_subscriptions.created_at ELSE excluded.created_at END, checked_at=excluded.checked_at`,
      )
      .run(workspace, plan.id, subscriptionId, sub.customer?.customer_id ?? null, status, price, end, sub.cancel_at_next_billing_date || status === "cancelled" ? 1 : 0, now, now);
    // However it was cancelled: here, on Dodo's own page, or by a card that kept failing.
    if (sub.cancel_at_next_billing_date || ["cancelled", "expired", "failed"].includes(status)) recordStep(store, workspace, "cancelled");
    if (!known) store.audit(workspace, claim?.user ?? "dodo", "billing.subscribed", plan.name);
    else if (known.status !== status) store.audit(workspace, "dodo", "billing.status", `${known.status} → ${status}`);
  });
}

// A checkout that was opened: find out whether it was paid, and if so which subscription it made.
export async function settleCheckout(store: Store, id: string, workspace?: string) {
  initBilling(store);
  const c = store.db.prepare("SELECT * FROM billing_checkouts WHERE id=?").get(id) as any;
  if (!c || (workspace && c.workspace !== workspace)) return null;
  if (c.status !== "open" || !c.session_id) return c.status as string;
  const session = await dodo("GET", `/checkouts/${encodeURIComponent(c.session_id)}`);
  const done = (status: string) => {
    store.db.prepare("UPDATE billing_checkouts SET status=? WHERE id=? AND status='open'").run(status, id);
    return status;
  };
  if (session.payment_status === "succeeded" && ID.test(String(session.payment_id ?? ""))) {
    const p = await dodo("GET", `/payments/${encodeURIComponent(session.payment_id)}`);
    const sub = p.subscription_id ?? p.subscription_ids?.[0];
    if (!sub) return "open"; // Paid, and Dodo is still making the subscription: asked again shortly.
    await syncSubscription(store, String(sub), { workspace: c.workspace, plan: c.plan, user: c.user });
    const live = subscriptionOf(store, c.workspace);
    if (live?.subscription_id === sub) return done("paid");
    return live ? done("duplicate") : "open";
  }
  if (c.created_at < Date.now() - CHECKOUT_LIFE) return done("expired");
  return "open";
}

// ── What people do ───────────────────────────────────────────────────────────
const plansReady = () => billingEnabled() && dodoConfiguredForPlans() && activePlans().some((p) => productOf(p));
async function subscribe(store: Store, i: Identity, planId: string) {
  const plan = activePlans().find((p) => p.id === planId);
  if (!plan) throw fail("No such plan.", 400);
  if (!plansReady() || !productOf(plan)) throw fail("Plans can't be bought on this OrbytLink server yet.");
  const s = subscriptionOf(store, i.workspace);
  if (s && ["active", "on_hold", "past_due"].includes(s.status)) throw fail(s.status === "active" ? `This workspace is already on ${planById(s.plan)?.name ?? "a plan"}.` : "The last payment failed. Update the card to continue this plan.");
  // One open checkout per workspace: two admins clicking Subscribe get the same page, not two charges.
  const open = store.db.prepare("SELECT * FROM billing_checkouts WHERE workspace=? AND plan=? AND status='open' AND url IS NOT NULL AND created_at>? ORDER BY created_at DESC LIMIT 1").get(i.workspace, plan.id, Date.now() - HOUR) as any;
  if (open) {
    const now = await settleCheckout(store, open.id);
    if (now === "paid") throw fail(`This workspace is already on ${plan.name}.`);
    if (now === "open") return { checkout: open.id, url: open.url };
  }
  const id = `olb_${randomBytes(12).toString("hex")}`;
  store.db.prepare("INSERT INTO billing_checkouts(id,workspace,user,plan,status,created_at) VALUES(?,?,?,?,'open',?)").run(id, i.workspace, i.user, plan.id, Date.now());
  try {
    const session = await dodo("POST", "/checkouts", {
      product_cart: [{ product_id: productOf(plan), quantity: 1 }],
      ...(i.user.includes("@") ? { customer: { email: i.user.slice(0, 100) } } : {}),
      billing_currency: "USD",
      feature_flags: { allow_currency_selection: false, allow_discount_code: false },
      metadata: { order_id: id, workspace: i.workspace, plan: plan.id },
      return_url: `${origin()}/?plan_order=${id}#plan`,
    });
    if (typeof session.session_id !== "string" || typeof session.checkout_url !== "string" || !/^https:\/\//.test(session.checkout_url)) throw fail("Dodo Payments did not return a checkout page. Nothing was charged.", 502);
    store.db.prepare("UPDATE billing_checkouts SET session_id=?, url=? WHERE id=?").run(session.session_id, session.checkout_url, id);
    store.audit(i.workspace, i.user, "billing.checkout", plan.name);
    return { checkout: id, url: session.checkout_url as string };
  } catch (e) {
    store.db.prepare("UPDATE billing_checkouts SET status='failed' WHERE id=?").run(id);
    throw e;
  }
}
const mine = (store: Store, w: string) => {
  const s = subscriptionOf(store, w);
  if (!s) throw fail("This workspace has no plan.", 404);
  return s;
};
// Cancelling stops the next charge; the month already paid for runs to its end. Undone the same way.
async function setCancel(store: Store, i: Identity, cancel: boolean) {
  const s = mine(store, i.workspace);
  if (["cancelled", "expired", "failed"].includes(s.status)) throw fail("This plan has already ended. Subscribe again to continue.");
  const body = !cancel ? { cancel_at_next_billing_date: false } : RETRYING.has(s.status) ? { status: "cancelled" } : { cancel_at_next_billing_date: true, cancel_reason: "cancelled_by_customer" };
  await dodo("PATCH", `/subscriptions/${encodeURIComponent(s.subscription_id)}`, body);
  store.audit(i.workspace, i.user, cancel ? "billing.cancelled" : "billing.kept", planById(s.plan)?.name ?? s.plan);
  await syncSubscription(store, s.subscription_id);
}
const httpsLink = (v: unknown) => {
  if (typeof v !== "string" || !/^https:\/\//.test(v)) throw fail("Dodo Payments did not return a page. Try again.", 502);
  return v;
};
async function cardLink(store: Store, i: Identity) {
  const s = mine(store, i.workspace);
  const r = await dodo("POST", `/subscriptions/${encodeURIComponent(s.subscription_id)}/update-payment-method`, { type: "new", return_url: `${origin()}/#plan` });
  return { url: httpsLink(r.payment_link) };
}

export function billingView(store: Store, w: string) {
  const s = subscriptionOf(store, w);
  const plan = currentPlan(store, w);
  return {
    enabled: billingEnabled(),
    payg: paygEnabled(),
    canSubscribe: plansReady(),
    testMode: dodoMode() === "test_mode",
    plans: activePlans().map((p) => ({ id: p.id, name: p.name, priceUsd: p.priceUsd, includedCreditUsd: p.includedCreditUsd, features: p.features })),
    plan: plan?.id ?? null,
    subscription: s && { plan: s.plan, name: planById(s.plan)?.name ?? s.plan, status: s.status, periodEnd: s.period_end, accessUntil: planUntil(s), cancelAtEnd: !!s.cancel_at_end, active: !!plan, paymentFailed: RETRYING.has(s.status) },
    invoices: (store.db.prepare("SELECT payment_id id, amount_cents, currency, starts_at, ends_at FROM billing_periods WHERE workspace=? ORDER BY starts_at DESC LIMIT 36").all(w) as any[]).map((r) => ({ ...r })),
  };
}

// The little every page needs, in /api/state.
export const billingState = (store: Store, w: string) => (billingEnabled() ? { enabled: true, payg: paygEnabled(), plan: currentPlan(store, w)?.id ?? null } : { enabled: false });

export function configureBilling(app: Express, store: Store, permit: (p: string) => RequestHandler) {
  initBilling(store);
  const me = (res: Response) => res.locals.identity as Identity;
  const on: RequestHandler = (_req, res, next) => (billingEnabled() ? next() : void res.status(404).json({ error: "Not found" }));
  // The plan belongs to the workspace, so an agent's token can look but never buy or cancel.
  const person: RequestHandler = (_req, res, next) => (me(res).authMethod === "token" ? void res.status(403).json({ error: "Sign in to OrbytLink in a browser to manage the plan." }) : next());
  const admin = [on, permit("configure"), person];
  const view = (res: Response) => res.json(billingView(store, me(res).workspace));
  app.get("/api/billing", permit("read"), (_req, res) => void view(res));
  app.post("/api/billing/subscribe", ...admin, async (req: Request, res: Response) => void res.json(await subscribe(store, me(res), String(req.body?.plan ?? ""))));
  app.post("/api/billing/checkouts/:id/check", on, permit("read"), async (req, res) => {
    const status = await settleCheckout(store, String(req.params.id), me(res).workspace);
    if (!status) throw fail("No such checkout.", 404);
    res.json({ status, ...billingView(store, me(res).workspace) });
  });
  app.post("/api/billing/refresh", ...admin, async (_req: Request, res: Response) => {
    await syncSubscription(store, mine(store, me(res).workspace).subscription_id);
    view(res);
  });
  app.post("/api/billing/cancel", ...admin, async (_req: Request, res: Response) => (await setCancel(store, me(res), true), void view(res)));
  app.post("/api/billing/keep", ...admin, async (_req: Request, res: Response) => (await setCancel(store, me(res), false), void view(res)));
  app.post("/api/billing/card", ...admin, async (_req: Request, res: Response) => void res.json(await cardLink(store, me(res))));
  // The invoice PDF, fetched from Dodo and passed on; only for this workspace's own payments.
  app.get("/api/billing/invoices/:id", ...admin, async (req: Request, res: Response) => {
    const id = String(req.params.id);
    if (!store.db.prepare("SELECT 1 FROM billing_periods WHERE payment_id=? AND workspace=?").get(id, me(res).workspace)) throw fail("No such invoice.", 404);
    res.type("application/pdf").setHeader("Content-Disposition", `attachment; filename="orbytlink-invoice-${id}.pdf"`);
    res.send(await dodoPdf(`/invoices/payments/${encodeURIComponent(id)}`));
  });
}

// What a verified webhook names. The event's own words are not believed; they only say where to look.
export async function billingEvent(store: Store, event: any) {
  const data = event?.data ?? {};
  const order = data.metadata?.order_id;
  if (typeof order === "string" && /^olb_[a-f0-9]{24}$/.test(order)) await settleCheckout(store, order);
  const sub = data.subscription_id ?? data.subscription_ids?.[0];
  if (typeof sub === "string") await syncSubscription(store, sub);
}

// Webhooks can be lost: every open checkout, and every plan at or past the end of its month, is looked
// at again. Plans are also checked once a day.
export async function billingTick(store: Store, now = Date.now()) {
  if (!dodoConfiguredForPlans()) return;
  initBilling(store);
  const attempt = (what: string, p: Promise<unknown>) => p.catch((e) => console.warn(`[billing] ${what}: ${(e as Error).message}`));
  for (const c of store.db.prepare("SELECT id FROM billing_checkouts WHERE status='open' AND session_id IS NOT NULL ORDER BY created_at DESC LIMIT 50").all() as { id: string }[]) await attempt(c.id, settleCheckout(store, c.id));
  const due = store.db
    .prepare("SELECT subscription_id id FROM billing_subscriptions WHERE status NOT IN ('cancelled','expired','failed') AND (checked_at<? OR (period_end<? AND checked_at<?)) ORDER BY checked_at LIMIT 50")
    .all(now - DAY, now + HOUR, now - 10 * 60_000) as { id: string }[];
  for (const s of due) await attempt(s.id, syncSubscription(store, s.id));
}
export function startBilling(store: Store) {
  let busy = false;
  const timer = setInterval(() => {
    if (busy || !billingEnabled()) return;
    busy = true;
    void billingTick(store).finally(() => (busy = false));
  }, 5 * 60_000);
  timer.unref();
  return timer;
}
