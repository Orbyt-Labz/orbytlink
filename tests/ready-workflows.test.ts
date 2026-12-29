import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Express } from "express";

// The data tools' upstream is replaced; prices, credit and everything after it are real.
const data = vi.hoisted(() => ({ calls: [] as { id: string; body: any }[], answer: (_id: string, _body: any): any => ({}), prices: { "parallel.people.search": 0.005, "best.people.email.find": 0.01, "serp": 0.002, "gap": 0.02 } as Record<string, number> }));
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) }));
vi.mock("../server/instant", async (original) => {
  const real = await original<typeof import("../server/instant")>();
  return {
    ...real,
    instantConfigured: () => true,
    instantTool: (_s: any, id: string) => ({ id, price: { usd: data.prices[id] } }),
    instantEndpoint: (_s: any, _p: string, _m: string, path: string) => (path.includes("serp/google/organic") ? { id: "serp", micro: 2000 } : path.includes("domain_intersection") ? { id: "gap", micro: 20000 } : undefined),
    callInstant: async (_s: any, _i: any, input: any) => {
      data.calls.push(input);
      const result = data.answer(input.id, input.body);
      if (result instanceof Error) throw result;
      return { id: input.id, status: 200, costUsd: data.prices[input.id], result };
    },
  };
});
import { createApp } from "../server/app";
import { Store } from "../server/store";
import { grantCredits } from "../server/ai";
import { setGmail } from "../server/outreach/gmail";
import { callOutreachTool } from "../server/outreach/tools";
import { tick } from "../server/outreach/engine";
import { bindTemplate, readyWorkflows } from "../src/workflow-templates";
import { playbooks } from "../server/playbooks";
import type { ServiceAdapters } from "../server/adapters";
import { inject } from "./inject";
import { mcpClient } from "./mcp-client";

let app: Express, store: Store, cookie: string, w: string, sent: number, prompts: string[], hubspot: { method: string; path: string; body: any }[];
let ai: (prompt: string) => string;
const api = (url: string, body?: unknown, method = body ? "POST" : "GET") => inject(app, { url: `/api${url}`, method, headers: { Cookie: cookie }, body });
const contacts: Record<string, any> = {};
beforeEach(async () => {
  process.env.AI_GATEWAY_API_KEY = "vck_test_key_123456";
  process.env.OUTBOUND_HOSTS = "api.hubapi.com";
  data.calls.length = 0;
  prompts = [];
  hubspot = [];
  sent = 0;
  for (const k of Object.keys(contacts)) delete contacts[k];
  contacts["bo@acme.example"] = { id: "501", properties: { email: "bo@acme.example", firstname: "Bo", hs_lead_status: "NEW" } };
  vi.stubGlobal("fetch", vi.fn(async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    if (url.hostname === "api.hubapi.com") {
      const method = init.method || "GET";
      const body = init.body ? JSON.parse(init.body) : undefined;
      hubspot.push({ method, path: url.pathname, body });
      const key = decodeURIComponent(url.pathname.split("/").pop()!);
      const hit = contacts[key] ?? Object.values(contacts).find((c: any) => c.id === key);
      if (method === "GET") return hit ? Response.json(hit) : Response.json({ message: "not found" }, { status: 404 });
      if (method === "PATCH") return Response.json({ ...Object.assign(hit, { properties: { ...hit.properties, ...body.properties } }) });
      contacts[body.properties.email] = { id: "777", properties: body.properties };
      return Response.json({ id: "777" }, { status: 201 });
    }
    if (url.pathname.endsWith("/credits")) return Response.json({ balance: "100" });
    const prompt = JSON.parse(init.body).messages.at(-1).content;
    prompts.push(prompt);
    return Response.json({ choices: [{ message: { content: ai(prompt) } }], usage: { prompt_tokens: 100, completion_tokens: 100 } });
  }));
  setGmail(async (_s, _w, _a, path) => {
    if (path === "/messages/send") sent++;
    return { ok: true, status: 200, json: path.startsWith("/messages?") ? { messages: [] } : { id: `g${sent}`, threadId: `t${sent}`, payload: { headers: [] } } };
  });
  store = new Store(":memory:");
  app = createApp(store, { test: vi.fn(), call: vi.fn() } as ServiceAdapters).app;
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "Alice", email: "alice@example.invalid", password: "Correct-horse-ship-2026" } });
  cookie = String(r.headers["set-cookie"]).split(";")[0];
  w = (await api("/state")).data.identity.workspace;
  grantCredits(store, w, 5_000_000, "test");
});
afterEach(() => {
  setGmail(null);
  vi.unstubAllGlobals();
  delete process.env.AI_GATEWAY_API_KEY;
  delete process.env.OUTBOUND_HOSTS;
});

async function make(id: string) {
  const tools = (await api("/state")).data.workflowStepTools.map((t: any) => ({ name: t.name, def: { inputSchema: { properties: Object.fromEntries(t.args.map((a: string) => [a, {}])) } } }));
  const draft: any = bindTemplate(readyWorkflows.find((t) => t.id === id)!, tools);
  expect(draft.steps.every((s: any) => s.tool && !s.hint), id).toBe(true);
  const r = await api("/workflows", { ...draft, steps: draft.steps.map(({ hint: _h, ...s }: any) => s), enabled: true, visibility: "private", source: "template" });
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return r.data.id as string;
}
const run = async (id: string, inputs: Record<string, string> = {}) => (await api(`/workflows/${id}/run`, { inputs })).data;
const mailbox = () => {
  store.put(w, "apis", { id: "gm1", name: "a@gmail.example", channel: { provider: "gmail", account: "a@gmail.example" } });
  store.secret(w, "gm1", "token");
};
const connectHubSpot = () => api("/apis", { name: "HubSpot", baseUrl: "https://api.hubapi.com", auth: "bearer", key: "pat-test", access: "read", enabled: true });
const people = [
  { name: "Bo Diaz", url: "https://www.linkedin.com/in/bo", description: "Head of Ops at Acme" },
  { name: "Cy Low", url: "https://www.linkedin.com/in/cy", description: "COO at Beta" },
  { name: "Di Ray", url: "https://www.linkedin.com/in/di", description: "COO at Gamma" },
  { name: "Ed Fox", url: "https://www.linkedin.com/in/ed", description: "COO at Delta" },
  { name: "A company", url: "https://www.linkedin.com/company/x", description: "" },
];
const findPeople = (id: string, body: any) =>
  id === "parallel.people.search" ? { entities: people } : body.linkedin_url.endsWith("/di") ? new Error("not found") : { output: { email: { bo: "Bo@Acme.example", cy: "cy@beta.example", ed: "stop@delta.example" }[body.linkedin_url.split("/").pop() as "bo"] } };

it("builds a lead list with work emails, shows the price first, and leaves out do-not-contact", async () => {
  data.answer = findPeople;
  await api("/outreach/suppression", { value: "@delta.example" });
  const id = await make("lead-list");
  const inputs = { customer: "Operations leaders at logistics firms in Spain", list: "Ops Spain", people: "10" };
  expect((await api(`/workflows/${id}/estimate`, { inputs })).data).toMatchObject({ usd: 0.105, text: "Likely cost: up to $0.11 of credit." });
  const r = await run(id, inputs);
  expect(r).toMatchObject({ status: "succeeded" });
  expect(r.data.map((l: any) => [l.name, l.email])).toEqual([["Bo Diaz", "bo@acme.example"], ["Cy Low", "cy@beta.example"]]);
  expect(data.calls[0].body).toEqual({ entity_type: "people", objective: inputs.customer, match_limit: 10 });
  const leads = (await api("/outreach/leads")).data.leads;
  expect(leads.map((l: any) => l.email).sort()).toEqual(["bo@acme.example", "cy@beta.example"]);
});

it("writes a campaign for a list, prepares every email, and sends none until a person approves", async () => {
  mailbox();
  await api("/outreach/leads/import", { list: "Ops Spain", rows: [{ email: "bo@acme.example", first_name: "Bo" }, { email: "cy@beta.example" }] });
  ai = () => JSON.stringify({ steps: [{ subject: 'A "quick" question', body: "Hi {{first_name|there}},\n\nWorth a look?", delay_days: 0 }, { subject: "", body: "Hi {{first_name|there}}, one more thing.", delay_days: 3 }, { subject: "", body: "Last note.", delay_days: 5 }] });
  const id = await make("campaign-from-list");
  const r = await run(id, { list: "ops spain", offer: 'We make "routing" software\nfor fleets', campaign: "January" });
  expect(r, JSON.stringify(r)).toMatchObject({ status: "succeeded" });
  const [c] = (await api("/outreach/campaigns")).data.campaigns;
  await api(`/outreach/campaigns/${c.id}`, { settings: { window: { start: "00:00", end: "23:59", days: [0, 1, 2, 3, 4, 5, 6], tz: "UTC" } } }, "PUT");
  await tick(store);
  await tick(store, Date.now() + 3_600_000);
  const waiting = store.db.prepare("SELECT id, subject, status FROM ob_messages").all() as any[];
  expect(waiting.map((m) => [m.subject, m.status])).toEqual([['A "quick" question', "draft"], ['A "quick" question', "draft"]]);
  expect(sent).toBe(0);
  // An agent can't approve them, nor turn review off.
  const token = (await api("/tokens", { name: "agent", permissions: ["read", "call"] })).data.token;
  const agent = await mcpClient(app, token);
  const ask = async (args: any) => (await agent.callTool({ name: "orbytlink__outreach", arguments: args })) as any;
  expect(await ask({ action: "review_emails", ids: waiting.map((m) => m.id), decision: "approve" })).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/A person approves/) }] });
  expect((await ask({ action: "update_campaign", campaign: c.id, settings: { review: false } })).isError).toBe(true);
  await ask({ action: "update_campaign", campaign: c.id, settings: { personApproves: false } });
  expect((await ask({ action: "review_emails", ids: waiting.map((m) => m.id), decision: "approve" })).isError).toBe(true);
  await agent.close();
  // Nor can the tool when a signed-in person's own code calls it.
  const me = (await api("/state")).data.identity;
  expect((await callOutreachTool(store, { ...me, authMethod: "email" }, "orbytlink__outreach", { action: "review_emails", ids: waiting.map((m) => m.id), decision: "approve" }) as any).isError).toBe(true);
  // A person can.
  expect((await api("/outreach/messages/review", { ids: [waiting[0].id], action: "approve" })).data).toEqual({ changed: 1 });
  await tick(store, Date.now() + 3_600_000);
  expect(sent).toBe(1);
});

it("sorts replies and suggests CRM updates that only a person's approval writes", async () => {
  await connectHubSpot();
  const reply = (email: string, snippet: string) => {
    const lead = Number(store.db.prepare("INSERT INTO ob_leads(workspace,email,created_at,updated_at) VALUES(?,?,1,1)").run(w, email).lastInsertRowid);
    const e = Number(store.db.prepare("INSERT INTO ob_enrollments(workspace,campaign_id,lead_id,created_at,updated_at) VALUES(?,1,?,1,1)").run(w, lead).lastInsertRowid);
    store.db.prepare("INSERT INTO ob_events(workspace,campaign_id,enrollment_id,type,detail,at) VALUES(?,1,?,'reply',?,?)").run(w, e, JSON.stringify({ snippet }), Date.now());
  };
  reply("bo@acme.example", "Yes, send times");
  reply("new@gamma.example", "Not this year");
  ai = () => JSON.stringify({ people: [{ email: "bo@acme.example", name: "Bo", outcome: "interested", summary: "Wants times", next_step: "Send times" }], updates: [{ email: "not an address", outcome: "interested", reason: "" }, { email: "bo@acme.example", outcome: "interested", reason: "Asked for times" }, { email: "new@gamma.example", outcome: "not_now", reason: "Said not this year" }] });
  const id = await make("sort-replies");
  const r = await run(id);
  expect(r, JSON.stringify(r)).toMatchObject({ status: "succeeded", data: [{ outcome: "interested" }] });
  expect(prompts[0]).toContain("Yes, send times");
  expect(hubspot.every((c) => c.method === "GET")).toBe(true);
  await run(id); // a second run doesn't suggest the same thing twice
  const { pending } = (await api("/crm/changes")).data;
  expect(pending).toHaveLength(2);
  const bo = pending.find((c: any) => c.recordId === "501"), fresh = pending.find((c: any) => !c.recordId);
  expect(bo).toMatchObject({ record: "Bo", changes: { hs_lead_status: "CONNECTED" }, before: { hs_lead_status: "NEW" }, reason: "Asked for times" });
  expect(fresh.changes).toEqual({ email: "new@gamma.example", hs_lead_status: "BAD_TIMING" });
  // An agent's token can't approve; a person can, once.
  const token = (await api("/tokens", { name: "agent", permissions: ["read", "call"] })).data.token;
  expect((await inject(app, { url: `/api/crm/changes/${bo.id}`, method: "POST", headers: { Authorization: `Bearer ${token}` }, body: { decision: "approve" } })).status).toBe(403);
  const both = await Promise.all([api(`/crm/changes/${bo.id}`, { decision: "approve" }), api(`/crm/changes/${bo.id}`, { decision: "approve" })]);
  expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
  expect(hubspot.filter((c) => c.method === "PATCH")).toEqual([{ method: "PATCH", path: "/crm/v3/objects/contacts/501", body: { properties: { hs_lead_status: "CONNECTED" } } }]);
  await api(`/crm/changes/${fresh.id}`, { decision: "decline" });
  expect(hubspot.some((c) => c.method === "POST")).toBe(false);
  const after = (await api("/crm/changes")).data;
  expect(after.pending).toEqual([]);
  expect(after.decided.map((c: any) => c.status).sort()).toEqual(["applied", "declined"]);
});

it("reports the week's rankings and AI mentions, and says when there's nothing yet", async () => {
  await api("/seo/do/create_project", { domain: "acme.example" });
  ai = () => "# This week\nNo checks yet.";
  const id = await make("weekly-visibility");
  expect((await api(`/workflows/${id}/estimate`, { inputs: { site: "acme.example" } })).data.usd).toBeGreaterThan(0);
  expect(await run(id, { site: "https://www.acme.example" })).toMatchObject({ status: "succeeded", output: "# This week\nNo checks yet." });
  expect(prompts[0]).toContain('"compared": 0');
  expect(data.calls).toEqual([]);
  expect((await run(id, { site: "other.example" })).error).toMatch(/No SEO project for "other.example"/);
});

it("finds a search a competitor ranks for, and drafts a brief from what ranks", async () => {
  await api("/seo/do/create_project", { domain: "acme.example" });
  const kw = { keyword: "fleet routing software", keyword_info: { search_volume: 900 }, keyword_properties: { keyword_difficulty: 20 } };
  data.answer = (id) => ({ status_code: 20000, cost: 0, tasks: [{ status_code: 20000, result: [{ items: id === "gap" ? [{ keyword_data: kw, first_domain_serp_element: { rank_group: 4, url: "https://rival.example/x" } }] : [{ type: "organic", rank_group: 1, title: "Top pick", url: "https://best.example/", domain: "best.example" }] }] }] });
  ai = (p) => (p.startsWith("Draft a content brief") ? "# Brief" : JSON.stringify({ keyword: "fleet routing software", why: "Buying intent", others: ["route planner"] }));
  const id = await make("competitor-gap");
  const inputs = { site: "acme.example", competitor: "rival.example" };
  expect((await api(`/workflows/${id}/estimate`, { inputs })).data.lines.map((l: any) => l.step)).toEqual(["gap", "pick", "results", "brief"]);
  expect(await run(id, inputs)).toMatchObject({ status: "succeeded", output: "# Brief" });
  expect(prompts[1]).toContain("best.example");
  // Nothing worth a page: it stops there instead of making something up.
  ai = () => JSON.stringify({ keyword: "", why: "", others: [] });
  prompts.length = 0;
  const none = await run(id, inputs);
  expect(none.status).toBe("succeeded");
  expect(none.steps.map((s: any) => s.status)).toEqual(["ok", "ok", "skipped", "skipped"]);
  expect(prompts).toHaveLength(1);
});

it("has a skill for each, in the workspace's skills", async () => {
  expect(playbooks).toHaveLength(readyWorkflows.length);
  const ids = (await api("/state")).data.skills.map((s: any) => s.id);
  for (const p of playbooks) expect(ids).toContain(p.id);
});
