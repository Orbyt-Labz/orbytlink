import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import { billingTick, currentPlan } from "../server/billing";
import type { ServiceAdapters } from "../server/adapters";
import { inject } from "./inject";
import { DAY, dodoEvent, FakeDodo } from "./fake-dodo";

let app: Express, store: Store, dodo: FakeDodo, cookie: string, w: string;
const register = async (name: string) => {
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name, email: `${name.toLowerCase()}@example.invalid`, password: "Correct-horse-ship-2026" } });
  return String(r.headers["set-cookie"]).split(";")[0];
};
const api = (url: string, body?: unknown, as = cookie) => inject(app, { url: `/api${url}`, method: body ? "POST" : "GET", headers: { Cookie: as }, body });
const periods = () => (store.db.prepare("SELECT count(*) n FROM billing_periods").get() as any).n;
const plan = (at = Date.now()) => currentPlan(store, w, at)?.id;
async function subscribed(at = Date.now()) {
  const c = (await api("/billing/subscribe", { plan: "core" })).data;
  const sub = dodo.pay([...dodo.sessions.keys()].at(-1)!, at);
  await api(`/billing/checkouts/${c.checkout}/check`, {});
  return sub;
}
beforeEach(async () => {
  dodo = new FakeDodo();
  dodo.use();
  vi.stubGlobal("fetch", vi.fn(dodo.fetch));
  store = new Store(":memory:");
  app = createApp(store, { test: vi.fn(), call: vi.fn() } as ServiceAdapters).app;
  cookie = await register("Alice");
  w = (await api("/state")).data.identity.workspace;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  FakeDodo.clear();
});

it("subscribes through Dodo's page, and turns the plan on only once Dodo says it was paid", async () => {
  const r = await api("/billing/subscribe", { plan: "core" });
  expect(r.data.url).toMatch(/^https:\/\/test\.checkout/);
  expect(dodo.calls[0]).toMatchObject({ path: "/checkouts", body: { product_cart: [{ product_id: "pdt_core", quantity: 1 }], billing_currency: "USD" } });
  expect((await api(`/billing/checkouts/${r.data.checkout}/check`, {})).data).toMatchObject({ status: "open", plan: null });
  // A second click gets the same page, not a second subscription.
  expect((await api("/billing/subscribe", { plan: "core" })).data.checkout).toBe(r.data.checkout);
  dodo.pay("cks_1");
  expect((await api(`/billing/checkouts/${r.data.checkout}/check`, {})).data).toMatchObject({ status: "paid", plan: "core", subscription: { status: "active", active: true, cancelAtEnd: false } });
  expect((await api("/billing/subscribe", { plan: "core" })).data.error).toMatch(/already on Core/);
  expect((await api("/state")).data.billing).toMatchObject({ enabled: true, payg: true, plan: "core" });
});

it("counts each paid month once, however often the webhooks arrive, and refuses forged ones", async () => {
  const c = (await api("/billing/subscribe", { plan: "core" })).data;
  const start = Date.now();
  const sub = dodo.pay("cks_1", start);
  const [paid] = [...dodo.payments.keys()];
  // The page was closed; the webhook alone turns the plan on. It names our order only on the payment.
  expect((await dodoEvent(app, "payment.succeeded", { payment_id: paid, subscription_id: sub, metadata: { order_id: c.checkout } }, `whsec_${Buffer.from("some-other-secret-0123456789abcd").toString("base64")}`)).status).toBe(401);
  expect(plan()).toBeUndefined();
  await dodoEvent(app, "payment.succeeded", { payment_id: paid, subscription_id: sub, metadata: { order_id: c.checkout } });
  for (let i = 0; i < 3; i++) await dodoEvent(app, "subscription.renewed", { subscription_id: sub });
  expect(periods()).toBe(1);
  // A renewal, delivered twice.
  dodo.charge(sub, start + 30 * DAY);
  await Promise.all([dodoEvent(app, "subscription.renewed", { subscription_id: sub }), dodoEvent(app, "payment.succeeded", { subscription_id: sub })]);
  expect(periods()).toBe(2);
  expect(plan(start + 59 * DAY)).toBe("core");
  expect(plan(start + 64 * DAY)).toBeUndefined();
  // Someone else's subscription changes nothing.
  expect((await dodoEvent(app, "subscription.active", { subscription_id: "sub_unknown" })).status).toBe(200);
});

it("keeps the plan on for a few days when a renewal fails, and recovers when it is paid", async () => {
  const start = Date.now() - 30 * DAY;
  const sub = await subscribed(start);
  Object.assign(dodo.subs.get(sub), { status: "on_hold" });
  dodo.charge(sub, Date.now(), { status: "failed" });
  // A new card saved with a $0 check isn't a paid month.
  dodo.charge(sub, Date.now(), { total_amount: 0, is_update_payment_method: true });
  await dodoEvent(app, "subscription.on_hold", { subscription_id: sub });
  expect((await api("/billing")).data).toMatchObject({ plan: "core", subscription: { status: "on_hold", paymentFailed: true } });
  expect(periods()).toBe(1);
  expect(plan(start + 34 * DAY)).toBeUndefined();
  expect((await api("/billing/card", {})).data.url).toMatch(/^https:\/\/test\.checkout/);
  dodo.charge(sub);
  await dodoEvent(app, "subscription.active", { subscription_id: sub });
  expect((await api("/billing")).data.subscription).toMatchObject({ status: "active", paymentFailed: false });
  expect(plan(Date.now() + 29 * DAY)).toBe("core");
});

it("cancels at the end of the paid month, can be kept, and can be bought again later", async () => {
  const sub = await subscribed();
  const v = (await api("/billing/cancel", {})).data;
  expect(v.subscription).toMatchObject({ cancelAtEnd: true, active: true });
  expect(dodo.calls.find((c) => c.method === "PATCH")!.body).toMatchObject({ cancel_at_next_billing_date: true });
  expect(plan(Date.now() + 29 * DAY)).toBe("core");
  expect(plan(Date.now() + 30 * DAY + 1000)).toBeUndefined(); // no extra days: nothing is being retried
  expect((await api("/billing/keep", {})).data.subscription.cancelAtEnd).toBe(false);
  Object.assign(dodo.subs.get(sub), { status: "cancelled" });
  await dodoEvent(app, "subscription.cancelled", { subscription_id: sub });
  expect(plan()).toBe("core");
  const again = await subscribed();
  expect(store.db.prepare("SELECT subscription_id FROM billing_subscriptions WHERE workspace=?").get(w)).toEqual({ subscription_id: again });
});

it("catches up on its own when webhooks are lost", async () => {
  const start = Date.now() - 30 * DAY;
  await api("/billing/subscribe", { plan: "core" });
  const sub = dodo.pay("cks_1", start);
  await billingTick(store);
  expect(plan()).toBe("core");
  dodo.charge(sub);
  await billingTick(store, Date.now() + 11 * 60_000);
  expect(plan(Date.now() + 29 * DAY)).toBe("core");
});

it("doesn't switch on a subscription at the wrong price", async () => {
  const c = (await api("/billing/subscribe", { plan: "core" })).data;
  const sub = dodo.pay("cks_1");
  dodo.subs.get(sub).recurring_pre_tax_amount = 100;
  expect((await api(`/billing/checkouts/${c.checkout}/check`, {})).status).toBe(409);
  expect(plan()).toBeUndefined();
});

it("lets only admins in a browser manage the plan, and keeps invoices to their workspace", async () => {
  await subscribed();
  const id = (await api("/billing")).data.invoices[0].id;
  expect((await api(`/billing/invoices/${id}`)).status).toBe(200);
  const mallory = await register("Mallory");
  expect((await api(`/billing/invoices/${id}`, undefined, mallory)).status).toBe(404);
  const token = (await api("/tokens", { name: "agent", permissions: ["read", "call", "configure"] })).data.token;
  const r = await inject(app, { url: "/api/billing/cancel", method: "POST", headers: { Authorization: `Bearer ${token}` }, body: {} });
  expect([401, 403]).toContain(r.status);
  store.db.prepare("UPDATE memberships SET role='member' WHERE workspace=?").run(w);
  expect((await api("/billing/cancel", {})).status).toBe(403);
});

it("does nothing while billing is off", async () => {
  delete process.env.BILLING_ENABLED;
  expect((await api("/state")).data.billing).toMatchObject({ enabled: false });
  expect((await api("/billing/subscribe", { plan: "core" })).status).toBe(404);
  expect(dodo.calls).toEqual([]);
});
