import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import { creditOf, give, grantIncluded, take } from "../server/credit";
import { aiSummary, generate, grantCredits } from "../server/ai";
import { report, workspaceUsage } from "../server/ledger";
import type { ServiceAdapters } from "../server/adapters";
import { inject } from "./inject";
import { DAY, dodoEvent, FakeDodo } from "./fake-dodo";

let app: Express, store: Store, dodo: FakeDodo, cookie: string, w: string, identity: any;
const MODEL = "google/gemini-2.5-flash-lite"; // $0.10 in and $0.40 out per 1M tokens
let tokens = { prompt_tokens: 1_000_000, completion_tokens: 0 };
const api = (url: string, body?: unknown) => inject(app, { url: `/api${url}`, method: body ? "POST" : "GET", headers: { Cookie: cookie }, body });
const pots = () => {
  const c = creditOf(store, w);
  return [c.included, c.purchased];
};
beforeEach(async () => {
  dodo = new FakeDodo();
  dodo.use();
  process.env.AI_GATEWAY_API_KEY = "vck_test_key_123456";
  vi.stubGlobal("fetch", vi.fn(async (url: any, init: any) => (String(url).includes("dodopayments") ? dodo.fetch(url, init) : String(url).endsWith("/credits") ? Response.json({ balance: "100" }) : Response.json({ choices: [{ message: { content: "ok" } }], usage: tokens }))));
  store = new Store(":memory:");
  app = createApp(store, { test: vi.fn(), call: vi.fn() } as ServiceAdapters).app;
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "Alice", email: "alice@example.invalid", password: "Correct-horse-ship-2026" } });
  cookie = String(r.headers["set-cookie"]).split(";")[0];
  identity = (await api("/state")).data.identity;
  w = identity.workspace;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.AI_GATEWAY_API_KEY;
  FakeDodo.clear();
});
async function subscribe(at = Date.now()) {
  const c = (await api("/billing/subscribe", { plan: "core" })).data;
  const sub = dodo.pay("cks_1", at);
  await api(`/billing/checkouts/${c.checkout}/check`, {});
  return sub;
}

it("adds $15 with each paid month, once, replaces what was left at renewal, and leaves purchased credit alone", async () => {
  grantCredits(store, w, 5_000_000, "test");
  const start = Date.now();
  const sub = await subscribe(start);
  expect(pots()).toEqual([15_000_000, 5_000_000]);
  give(store, take(store, w, 4_000_000), 4_000_000);
  expect(pots()).toEqual([11_000_000, 5_000_000]);
  // The same payment heard of again adds nothing.
  for (let i = 0; i < 3; i++) await dodoEvent(app, "subscription.renewed", { subscription_id: sub });
  expect(pots()).toEqual([11_000_000, 5_000_000]);
  // Renewal: $15 again, not $26.
  dodo.charge(sub, start + 30 * DAY);
  await dodoEvent(app, "subscription.renewed", { subscription_id: sub });
  await dodoEvent(app, "payment.succeeded", { subscription_id: sub });
  expect(pots()).toEqual([15_000_000, 5_000_000]);
});

it("ends included credit with the month when the renewal isn't paid", async () => {
  grantIncluded(store, w, 15_000_000, "pay_1", Date.now() + 1000);
  grantCredits(store, w, 2_000_000, "test");
  expect(aiSummary(store, w).balance).toBe(17_000_000);
  vi.useFakeTimers({ now: Date.now() + 2000 });
  expect(aiSummary(store, w)).toMatchObject({ balance: 2_000_000, included: 0, includedUntil: null });
});

it("pays one call from both kinds, included first, and says so in the usage log", async () => {
  grantIncluded(store, w, 40_000, "pay_1", Date.now() + DAY);
  grantCredits(store, w, 1_000_000, "test");
  tokens = { prompt_tokens: 1_000_000, completion_tokens: 0 }; // $0.10
  const r = await generate(store, identity, { model: MODEL, prompt: "hi", maxTokens: 100 }, "console");
  expect(r.costMicro).toBe(100_000);
  expect(pots()).toEqual([0, 940_000]);
  expect((await api("/ai")).data.usage[0]).toMatchObject({ micro: 100_000, includedMicro: 40_000 });
  expect(report(store, { by: "kind" })[0].charged_micro).toBe(100_000);
});

it("gives back what a call didn't use to the pot it came from", async () => {
  grantIncluded(store, w, 1_000, "pay_1", Date.now() + DAY);
  grantCredits(store, w, 10_000, "test");
  const a = take(store, w, 3_000); // 1,000 included and 2,000 purchased
  const b = take(store, w, 500); // purchased only
  expect(pots()).toEqual([0, 7_500]);
  expect(give(store, a, 600)).toBe(600);
  expect(pots()).toEqual([400, 9_500]);
  // b finds included credit free again, and uses it first.
  expect(give(store, b, 500)).toBe(400);
  expect(pots()).toEqual([0, 9_900]);
  expect(give(store, take(store, w, 900), 0)).toBe(0);
  expect(pots()).toEqual([0, 9_900]);
});

it("never carries a held month's credit into the next one", () => {
  grantIncluded(store, w, 1_000, "pay_1", Date.now() + DAY);
  const h = take(store, w, 1_000);
  grantIncluded(store, w, 5_000, "pay_2", Date.now() + 30 * DAY);
  expect(give(store, h, 300)).toBe(300); // paid by the old month, whose other 700 are gone
  expect(pots()).toEqual([5_000, 0]);
  expect(workspaceUsage(store, w)).toEqual([]);
});
