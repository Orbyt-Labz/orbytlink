import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import { mayUse } from "../server/limits";
import { grantIncluded } from "../server/credit";
import { initBilling } from "../server/billing";
import { runDueWorkflows } from "../server/workflows";
import { seoTick } from "../server/seo/engine";
import { followPlans } from "../server/outreach/service";
import { prepare } from "../server/outreach/engine";
import { tick as appsTick } from "../server/codeapps/jobs";
import type { ServiceAdapters } from "../server/adapters";
import { inject } from "./inject";
import { mcpClient } from "./mcp-client";
import { FakeDodo } from "./fake-dodo";

const DAY = 86_400_000;
let app: Express, store: Store, cookie: string, w: string;
const services = { test: vi.fn(), call: vi.fn(async () => ({ content: [{ type: "text", text: "ok" }] })) } as unknown as ServiceAdapters;
const api = (url: string, body?: unknown, method = body ? "POST" : "GET") => inject(app, { url: `/api${url}`, method, headers: { Cookie: cookie }, body });
const NEEDS = /need.*the Core plan \(\$110 a month\).*#plan/;
// A plan as billing.ts would have recorded it.
function core(until = Date.now() + 20 * DAY, status = "active") {
  initBilling(store);
  store.db.prepare("INSERT OR REPLACE INTO billing_subscriptions VALUES(?,'core','sub_1','cus_1',?,11000,?,1,?,?)").run(w, status, until, Date.now(), Date.now());
}
const lapse = () => store.db.prepare("UPDATE billing_subscriptions SET period_end=?").run(Date.now() - 1000);
beforeEach(async () => {
  process.env.BILLING_ENABLED = "true";
  store = new Store(":memory:");
  app = createApp(store, services).app;
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "Alice", email: "alice@example.invalid", password: "Correct-horse-ship-2026" } });
  cookie = String(r.headers["set-cookie"]).split(";")[0];
  w = (await api("/state")).data.identity.workspace;
});
afterEach(() => FakeDodo.clear());

async function campaign() {
  store.put(w, "apis", { id: "gm1", name: "a@gmail.example", channel: { provider: "gmail", account: "a@gmail.example" } });
  store.secret(w, "gm1", "token");
  const list = (await api("/outreach/lists", { name: "L" })).data.id;
  await api("/outreach/leads/import", { listId: list, rows: [{ email: "bo@acme.example", first_name: "Bo" }, { email: "cy@beta.example" }] });
  const id = (await api("/outreach/campaigns", { name: "December" })).data.id;
  await api(`/outreach/campaigns/${id}`, { settings: { mailboxes: ["gm1"], review: false }, steps: [{ mode: "template", subject: "Hi", body: "Hello" }] }, "PUT");
  await api(`/outreach/campaigns/${id}/enroll`, { lists: [list] });
  return id;
}
const workflow = { name: "Daily", description: "d", enabled: true, visibility: "private", inputs: [], steps: [{ id: "a", tool: "orbytlink__find_tools", args: { query: "x" } }], schedule: { every: "day", at: "09:00", inputs: {} } };

it("asks for Core on the app's screens, and works with it", async () => {
  const id = await campaign();
  const p = (await api("/seo/do/create_project", { domain: "acme.example" })).data.project.id;
  const start = () => api(`/outreach/campaigns/${id}/status`, { status: "active" });
  const schedule = (s: object) => api("/seo/do/update_project", { project: p, ...s });
  for (const r of [await start(), await schedule({ rank_schedule: "weekly" }), await schedule({ ai_schedule: "weekly" }), await schedule({ audit_schedule: "weekly" }), await api("/workflows", workflow)]) {
    expect(r.status).toBe(402);
    expect(r.data).toMatchObject({ needsPlan: true, error: expect.stringMatching(NEEDS) });
  }
  // Everything else stays open: a workflow without a schedule, a project, a paused campaign.
  expect((await api("/workflows", { ...workflow, name: "By hand", schedule: null })).status).toBeLessThan(300);
  expect((await api(`/outreach/campaigns/${id}/status`, { status: "paused" })).status).toBe(200);
  core();
  for (const r of [await start(), await schedule({ rank_schedule: "weekly" }), await api("/workflows", workflow)]) expect(r.status).toBeLessThan(300);
});

it("gives agents the same answer in plain words", async () => {
  const id = await campaign();
  const p = (await api("/seo/do/create_project", { domain: "acme.example" })).data.project.id;
  const token = (await api("/tokens", { name: "agent", permissions: ["read", "call"] })).data.token;
  const client = await mcpClient(app, token);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r: any = await client.callTool({ name, arguments: args });
    return { error: !!r.isError, text: r.content[0].text as string };
  };
  const start = () => call("orbytlink__outreach", { action: "start_campaign", campaign: id });
  const schedule = () => call("orbytlink__seo", { action: "update_project", project: p, rank_schedule: "weekly" });
  expect(await start()).toMatchObject({ error: true, text: expect.stringMatching(NEEDS) });
  expect(await schedule()).toMatchObject({ error: true, text: expect.stringMatching(NEEDS) });
  core();
  expect((await start()).error).toBe(false);
  expect((await schedule()).error).toBe(false);
  await client.close();
});

it("holds scheduled work when the plan ends, keeps it, and carries on when it is back", async () => {
  core();
  const id = await campaign();
  await api(`/outreach/campaigns/${id}/status`, { status: "active" });
  const p = (await api("/seo/do/create_project", { domain: "acme.example" })).data.project.id;
  await api("/seo/do/update_project", { project: p, rank_schedule: "weekly" });
  store.db.prepare("UPDATE seo_projects SET rank_next_at=1").run();
  const wf = (await api("/workflows", workflow)).data;
  const due = () => store.db.prepare("UPDATE workflow_schedule SET next_due=? WHERE workflow_id=?").run(Date.now() - 1000, wf.id);
  const next = () => (store.db.prepare("SELECT next_due n FROM workflow_schedule WHERE workflow_id=?").get(wf.id) as any)?.n;
  const rankNext = () => (store.db.prepare("SELECT rank_next_at n FROM seo_projects").get() as any).n;
  lapse();
  due();
  expect(await runDueWorkflows(store, services)).toBe(0);
  expect(next()).toBeGreaterThan(Date.now());
  await seoTick(store, services);
  expect(rankNext()).toBe(1);
  await prepare(store);
  expect(store.db.prepare("SELECT count(*) n FROM ob_messages").get()).toEqual({ n: 0 });
  expect((await api("/state")).data.billing).toMatchObject({ plan: null, usable: true, paused: ["Outreach campaigns", "Scheduled SEO and AI visibility checks", "Scheduled workflows"] });
  // An edit that leaves the schedule alone still saves.
  expect((await api(`/workflows/${wf.id}`, { ...workflow, name: "Renamed" }, "PUT")).status).toBe(200);
  core();
  due();
  expect(await runDueWorkflows(store, services)).toBe(1);
  await seoTick(store, services);
  expect(rankNext()).toBeGreaterThan(Date.now());
  await prepare(store);
  expect(store.db.prepare("SELECT count(*) n FROM ob_messages").get()).toEqual({ n: 2 });
  expect((await api("/state")).data.billing.paused).toEqual([]);
});

it("moves waiting emails later by the length of the pause, so none go out in a burst", async () => {
  core();
  const id = await campaign();
  await api(`/outreach/campaigns/${id}/status`, { status: "active" });
  const t = Date.now();
  // One follow-up due a day from now, one in ten days; the plan is gone for thirty.
  store.db.prepare("UPDATE ob_enrollments SET next_at=?+id*0+?, created_at=?").run(t, DAY, t - 60 * DAY);
  store.db.prepare("UPDATE ob_enrollments SET next_at=? WHERE id=(SELECT max(id) FROM ob_enrollments)").run(t + 10 * DAY);
  lapse();
  followPlans(store, t);
  expect((await api(`/outreach/campaigns/${id}`)).data).toMatchObject({ status: "active", onHold: true });
  core(t + 60 * DAY);
  followPlans(store, t + 30 * DAY);
  const nexts = (store.db.prepare("SELECT next_at n FROM ob_enrollments ORDER BY id").all() as any[]).map((r) => Math.round((r.n - t) / DAY));
  expect(nexts).toEqual([31, 40]);
  // The same for a campaign paused by hand; someone added meanwhile is due straight away.
  await api(`/outreach/campaigns/${id}/status`, { status: "paused" });
  store.db.prepare("UPDATE ob_campaigns SET paused_at=?").run(Date.now() - 5 * DAY);
  store.db.prepare("UPDATE ob_enrollments SET next_at=?, created_at=? WHERE id=1").run(Date.now(), Date.now());
  await api(`/outreach/campaigns/${id}/status`, { status: "active" });
  const [a, b] = (store.db.prepare("SELECT next_at n FROM ob_enrollments ORDER BY id").all() as any[]).map((r) => Math.round((r.n - t) / DAY));
  expect([a, b]).toEqual([0, 45]);
});

it("leaves workspaces from before billing alone until the date set for them", () => {
  store.db.prepare("UPDATE accounts SET created_at=created_at-?").run(DAY);
  expect(mayUse(store, w, "outreach.campaigns")).toBe(true);
  process.env.EXISTING_WORKSPACE_BILLING_DATE = "2020-01-01";
  expect(mayUse(store, w, "outreach.campaigns")).toBe(false);
  process.env.EXISTING_WORKSPACE_BILLING_DATE = "2099-01-01";
  expect(mayUse(store, w, "outreach.campaigns")).toBe(true);
  process.env.EXISTING_WORKSPACE_BILLING_DATE = "soon";
  expect(mayUse(store, w, "outreach.campaigns")).toBe(true);
});

it("needs a plan for everything with pay as you go off, but never locks people out of their data or paying", async () => {
  process.env.PAYG_ENABLED = "false";
  const token = (await inject(app, { url: "/api/tokens", method: "POST", headers: { Cookie: cookie }, body: { name: "agent", permissions: ["read", "call"] } })).data;
  expect(token.needsPlan).toBe(true);
  expect((await api("/state")).data.billing).toMatchObject({ payg: false, usable: false });
  expect((await api("/billing")).status).toBe(200);
  expect((await api("/outreach/campaigns")).status).toBe(200);
  core();
  const real = (await api("/tokens", { name: "agent", permissions: ["read", "call"] })).data.token;
  lapse();
  const client = await mcpClient(app, real);
  const r: any = await client.callTool({ name: "orbytlink__seo", arguments: { action: "projects" } });
  expect(r).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/This workspace needs the Core plan/) }] });
  await client.close();
  expect(appsTick(store)).toEqual([]);
});

it("changes nothing with billing off", () => {
  delete process.env.BILLING_ENABLED;
  process.env.PAYG_ENABLED = "false";
  expect(mayUse(store, w)).toBe(true);
  expect(mayUse(store, w, "workflows.schedules")).toBe(true);
  grantIncluded(store, w, 1, "x", Date.now() + DAY);
});
