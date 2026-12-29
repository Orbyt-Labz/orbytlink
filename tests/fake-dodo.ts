import { Webhook } from "standardwebhooks";
import type { Express } from "express";
import { inject } from "./inject";
// Dodo Payments' test API, as far as plans use it: checkouts, subscriptions, payments and invoices,
// shaped like https://docs.dodopayments.com/api-reference.
export const DODO_SECRET = `whsec_${Buffer.from("dodo-webhook-secret-for-tests-32b").toString("base64")}`;
export const DAY = 86_400_000;
export class FakeDodo {
  sessions = new Map<string, any>();
  subs = new Map<string, any>();
  payments = new Map<string, any>();
  calls: { method: string; path: string; body: any }[] = [];
  n = 0;
  use() {
    Object.assign(process.env, { BILLING_ENABLED: "true", DODO_PAYMENTS_API_KEY: "dodo_test_key", DODO_CORE_PRODUCT_ID: "pdt_core", DODO_PAYMENTS_WEBHOOK_KEY: DODO_SECRET });
  }
  static clear() {
    for (const k of ["BILLING_ENABLED", "PAYG_ENABLED", "EXISTING_WORKSPACE_BILLING_DATE", "BILLING_GRACE_DAYS", "DODO_PAYMENTS_API_KEY", "DODO_CORE_PRODUCT_ID", "DODO_PAYMENTS_WEBHOOK_KEY"]) delete process.env[k];
  }
  fetch = async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    if (url.hostname !== "test.dodopayments.com") throw new Error(`unexpected request to ${url}`);
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    this.calls.push({ method, path: url.pathname, body });
    const [, kind, id, more] = url.pathname.split("/");
    const missing = () => Response.json({ message: "not found" }, { status: 404 });
    if (kind === "checkouts" && method === "POST") {
      const sid = `cks_${++this.n}`;
      this.sessions.set(sid, { id: sid, body, payment_status: null, payment_id: null });
      return Response.json({ session_id: sid, checkout_url: `https://test.checkout.dodopayments.com/session/${sid}` });
    }
    if (kind === "checkouts") return this.sessions.has(id) ? Response.json({ ...this.sessions.get(id), body: undefined }) : missing();
    if (kind === "subscriptions") {
      const s = this.subs.get(id);
      if (!s) return missing();
      if (more === "update-payment-method") return Response.json({ payment_link: "https://test.checkout.dodopayments.com/card", payment_id: null, client_secret: null, expires_on: null });
      if (method === "PATCH") {
        Object.assign(s, body);
        if (body.status === "cancelled") s.cancelled_at = new Date().toISOString();
      }
      return Response.json(s);
    }
    if (kind === "payments" && !id) return Response.json({ items: [...this.payments.values()].filter((p) => p.subscription_id === url.searchParams.get("subscription_id")).reverse() });
    if (kind === "payments") return this.payments.has(id) ? Response.json(this.payments.get(id)) : missing();
    if (kind === "invoices") return new Response("%PDF-1.7 test", { headers: { "content-type": "application/pdf" } });
    return missing();
  };
  // The person pays on the checkout page.
  pay(session: string, at = Date.now()) {
    const s = this.sessions.get(session);
    const sub = `sub_${++this.n}00`;
    this.subs.set(sub, { subscription_id: sub, product_id: s.body.product_cart[0].product_id, currency: "USD", recurring_pre_tax_amount: 11000, status: "active", cancel_at_next_billing_date: false, next_billing_date: "", customer: { customer_id: "cus_1" }, metadata: {} });
    s.payment_id = this.charge(sub, at);
    s.payment_status = "succeeded";
    return sub;
  }
  // A month is charged: the first one, a renewal, or the dues after a failure.
  charge(sub: string, at = Date.now(), patch: Record<string, unknown> = {}) {
    const id = `pay_${++this.n}00`;
    const end = new Date(at + 30 * DAY).toISOString();
    this.payments.set(id, { payment_id: id, status: "succeeded", currency: "USD", total_amount: 11990, subscription_id: sub, subscription_ids: [sub], created_at: new Date(at).toISOString(), service_periods: [{ subscription_id: sub, starts_at: new Date(at).toISOString(), ends_at: end }], metadata: {}, ...patch });
    if ((patch.status ?? "succeeded") === "succeeded" && !patch.is_update_payment_method) Object.assign(this.subs.get(sub), { status: "active", next_billing_date: end });
    return id;
  }
}
export function dodoEvent(app: Express, type: string, data: Record<string, unknown>, secret = DODO_SECRET) {
  const raw = JSON.stringify({ business_id: "bus_1", type, timestamp: new Date().toISOString(), data });
  const id = `msg_${Math.random().toString(36).slice(2)}`;
  const now = new Date();
  return inject(app, { url: "/api/payments/dodo/webhook", method: "POST", headers: { "webhook-id": id, "webhook-timestamp": String(Math.floor(now.getTime() / 1000)), "webhook-signature": new Webhook(secret).sign(id, now, raw), "Content-Type": "application/json" }, body: raw });
}
