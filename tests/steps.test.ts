import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import { initSteps, stepCounts } from "../server/steps";
import type { ServiceAdapters } from "../server/adapters";
import { inject } from "./inject";
import { mcpClient } from "./mcp-client";
import { FakeDodo } from "./fake-dodo";

let app: Express, store: Store, cookie: string, w: string, dodo: FakeDodo;
const services = { test: vi.fn(async () => ({ protocol: "mcp", tools: [{ name: "search", inputSchema: { type: "object" } }] })), call: vi.fn(async () => ({ content: [{ type: "text", text: "found" }] })) } as unknown as ServiceAdapters;
const api = (url: string, body?: unknown, method = body ? "POST" : "GET", as = cookie) => inject(app, { url: `/api${url}`, method, headers: { Cookie: as }, body });
const register = async (name: string, source?: unknown) => String((await inject(app, { url: "/api/auth/register", method: "POST", body: { name, email: `${name}@example.invalid`, password: "Correct-horse-ship-2026", source } })).headers["set-cookie"]).split(";")[0];
const rows = (ws = w) => store.db.prepare("SELECT step, source FROM key_steps WHERE workspace=?").all(ws) as { step: string; source: string | null }[];
const steps = (ws = w) => rows(ws).map((r) => r.step).sort();
beforeEach(async () => {
  dodo = new FakeDodo();
  dodo.use();
  vi.stubGlobal("fetch", vi.fn(dodo.fetch));
  store = new Store(":memory:");
  app = createApp(store, services).app;
  cookie = await register("alice", { lp: "/pricing", source: "newsletter", medium: "email" });
  w = (await api("/state")).data.identity.workspace;
});
afterEach(() => {
  vi.unstubAllGlobals();
  FakeDodo.clear();
});

it("shows a test signup in every step, with its source, once each", async () => {
  expect(steps()).toEqual(["signed_up"]);
  // Making a token isn't connecting; an agent using it is.
  const token = (await api("/tokens", { name: "agent", permissions: ["read", "call"] })).data.token;
  expect(steps()).toEqual(["signed_up"]);
  const agent = await mcpClient(app, token);
  await agent.listTools();
  expect(steps()).toEqual(["connected", "signed_up"]);
  // An app, and a call that works.
  const c = (await api("/connections", { name: "Notes", kind: "mcp", endpoint: "https://notes.example/mcp" })).data;
  await api(`/connections/${c.id}/test`, {});
  const tool = (await api("/state")).data.gatewayTools[0].name;
  vi.mocked(services.call).mockRejectedValueOnce(new Error("secret prompt text"));
  await agent.callTool({ name: tool, arguments: {} });
  expect(steps()).toEqual(["connected", "signed_up"]);
  await agent.callTool({ name: tool, arguments: { q: "a private question" } });
  await agent.callTool({ name: tool, arguments: {} });
  await agent.close();
  expect(steps()).toEqual(["connected", "first_result", "signed_up"]);
  // A plan, bought in test mode, cancelled, kept, and cancelled again.
  const order = (await api("/billing/subscribe", { plan: "core" })).data;
  expect(steps()).not.toContain("subscribed");
  dodo.pay([...dodo.sessions.keys()].at(-1)!, Date.now());
  await api(`/billing/checkouts/${order.checkout}/check`, {});
  expect(steps()).toContain("subscribed");
  await api("/billing/cancel", {});
  expect(steps()).toContain("cancelled");
  await api("/billing/keep", {});
  expect(steps()).not.toContain("cancelled");
  await api("/billing/cancel", {});
  expect(steps()).toEqual(["cancelled", "connected", "first_result", "signed_up", "subscribed"]);
  for (const r of rows()) expect(JSON.parse(r.source!)).toEqual({ lp: "/pricing", source: "newsletter", medium: "email" });
  const all = { signed_up: 1, connected: 1, first_result: 1, subscribed: 1, cancelled: 1 };
  const counts = stepCounts(store, 0);
  expect(counts.bySource).toEqual([{ key: "newsletter", ...all }]);
  expect(counts.byWeek).toEqual([{ key: expect.stringMatching(/^\d{4}-\d\d-\d\d$/), ...all }]);
  expect(new Date(counts.byWeek[0].key).getUTCDay()).toBe(1);
  // Nothing but the step, its time and the source.
  expect(JSON.stringify(store.db.prepare("SELECT * FROM key_steps").all())).not.toMatch(/alice|question|secret|Notes/i);
});

it("counts a cancellation made on Dodo's own page", async () => {
  const order = (await api("/billing/subscribe", { plan: "core" })).data;
  const sub = dodo.pay([...dodo.sessions.keys()].at(-1)!, Date.now());
  await api(`/billing/checkouts/${order.checkout}/check`, {});
  (dodo.subs.get(sub) as any).cancel_at_next_billing_date = true;
  await (await import("../server/billing")).syncSubscription(store, sub);
  expect(steps()).toContain("cancelled");
});

it("gives an organization its founder's source, and doesn't count an older workspace's habits as first steps", async () => {
  await api("/orgs", { name: "Acme" });
  const org = (store.db.prepare("SELECT id FROM orgs").get() as any)?.id;
  expect(org).toBeTruthy();
  store.audit(org, "x", "tool.called", "Notes · search");
  expect(rows(org)).toEqual([{ step: "first_result", source: expect.stringContaining("newsletter") }]);
  const bob = await register("bob");
  const bw = (await api("/state", undefined, "GET", bob)).data.identity.workspace;
  store.db.prepare("UPDATE accounts SET created_at=1 WHERE workspace=?").run(bw);
  store.audit(bw, "x", "tool.called", "Notes · search");
  store.audit(bw, "x", "billing.paid", "Core");
  expect(steps(bw)).toEqual(["signed_up", "subscribed"]);
  expect(stepCounts(store, 0).bySource.map((r) => r.key).sort()).toEqual(["Not recorded", "newsletter"]);
});

it("is for operators only", async () => {
  initSteps(store);
  expect((await api("/admin/overview")).status).toBe(404);
});
