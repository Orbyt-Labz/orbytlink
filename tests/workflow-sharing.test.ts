import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) }));
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import type { ServiceAdapters } from "../server/adapters";
import { grantOperator } from "../server/admin";
import { runDueWorkflows, scheduleClock } from "../server/workflows";
import { inject } from "./inject";

let app: Express, store: Store, services: ServiceAdapters;
const calls: { host: string; tool: string; args: unknown }[] = [];
const api = (url: string, c: string, body?: unknown, method = body ? "POST" : "GET") => inject(app, { url, method, headers: { Cookie: c }, body });
async function register(name: string) {
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name, email: `${name.toLowerCase()}@example.invalid`, password: "Correct-horse-ship-2026" } });
  return String(r.headers["set-cookie"]).split(";")[0];
}
async function addApp(c: string, name: string, endpoint: string, tools: string[]) {
  vi.mocked(services.test).mockResolvedValueOnce({ protocol: "mcp", tools: tools.map((t) => ({ name: t, description: t, inputSchema: { type: "object", properties: { query: { type: "string" } } } })) });
  const row = (await api("/api/connections", c, { name, kind: "mcp", endpoint })).data;
  return (await api(`/api/connections/${row.id}/test`, c, {})).data;
}
async function agent(c: string) {
  const token = (await api("/api/tokens", c, { name: "Agent", expiresInDays: 7 })).data.token as string;
  const client = new Client({ name: "agent-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://gateway.example/mcp"), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: async (_input, init) => {
        const r = await inject(app, { url: "/mcp", method: init?.method || "POST", headers: Object.fromEntries(new Headers(init?.headers)), body: init?.body ? JSON.parse(String(init.body)) : undefined });
        return new Response(r.text, { status: r.status, headers: Object.fromEntries(Object.entries(r.headers).filter(([k]) => !["transfer-encoding", "content-length"].includes(k)).map(([k, v]) => [k, String(v)])) });
      },
    }),
  );
  return client;
}
// A workflow made in Acme's org workspace, on Acme's CRM connection (named "Acme CRM" there).
async function acmeWorkflow(alice: string, extra: Record<string, unknown> = {}) {
  await addApp(alice, "Acme CRM", "https://mcp.crm.example/mcp", ["search_leads"]);
  return (
    await api("/api/workflows", alice, {
      name: "Find leads",
      description: "Finds leads for a query",
      enabled: true,
      inputs: [{ name: "query", required: true }],
      steps: [{ id: "find", tool: "acme_crm__search_leads", args: { query: "{{input.query}}" } }],
      ...extra,
    })
  ).data;
}

beforeEach(() => {
  process.env.OUTBOUND_HOSTS = "*";
  calls.length = 0;
  store = new Store(":memory:");
  services = {
    test: vi.fn(),
    call: vi.fn(async (connection, tool, args) => {
      calls.push({ host: new URL(connection.endpoint).host, tool, args });
      return { content: [{ type: "text", text: JSON.stringify({ leads: [`lead for ${(args as any).query}`], via: connection.name }) }] };
    }),
  };
  app = createApp(store, services).app;
});
afterEach(() => {
  delete process.env.OUTBOUND_HOSTS;
});

it("shares by link like software: others add it and run it on their own connection, never seeing its steps", async () => {
  const alice = await register("Alice");
  await api("/api/orgs", alice, { name: "Acme Corp" });
  const wf = await acmeWorkflow(alice);
  expect(wf.bindings["acme_crm__search_leads"]).toEqual({ app: "Acme CRM", host: "mcp.crm.example", tool: "search_leads" });

  const shared = (await api(`/api/workflows/${wf.id}/sharing`, alice, { link: "on" }, "PUT")).data;
  expect(shared.link.on).toBe(true);
  const token = shared.link.url.split("/w/")[1];

  // Bob, in his own personal workspace, has the same CRM under another name.
  const bob = await register("Bob");
  const card = (await api(`/api/workflow-links/${token}`, bob)).data;
  expect(card).toMatchObject({ name: "Find leads", from: "Acme Corp", owner: "Alice", installed: null });
  expect(card.steps).toBe(1);
  expect(JSON.stringify(card)).not.toContain("search_leads");
  expect(card.needs).toEqual([expect.objectContaining({ kind: "app", label: "Acme CRM", ok: false })]);

  const install = (await api("/api/workflow-installs", bob, { token })).data;
  // Until Bob connects the app, a run says what is missing.
  const missing = (await api(`/api/workflow-installs/${install.id}/run`, bob, { inputs: { query: "x" } })).data;
  expect(missing.status).toBe("failed");
  expect(missing.error).toContain("needs Acme CRM (mcp.crm.example)");

  await addApp(bob, "My CRM", "https://mcp.crm.example/mcp", ["search_leads"]);
  const state = (await api("/api/state", bob)).data;
  expect(state.workflowInstalls[0].card.needs[0].ok).toBe(true);
  const ran = (await api(`/api/workflow-installs/${install.id}/run`, bob, { inputs: { query: "fintech" } })).data;
  expect(ran.status).toBe("succeeded");
  expect(ran.output).toContain("lead for fintech");
  // It ran on Bob's connection, not Alice's.
  expect(calls.at(-1)).toMatchObject({ host: "mcp.crm.example", tool: "search_leads" });
  expect(ran.output).toContain('"via":"My CRM"');
  expect(ran.steps.every((s: any) => s.tool === "")).toBe(true);
  // The run is Bob's, recorded in his workspace without the tool names.
  const runs = (await api("/api/state", bob)).data.workflowRuns;
  expect(runs[0]).toMatchObject({ workflow: "Find leads", status: "succeeded", install: install.id });
  expect(JSON.stringify(runs[0].steps)).not.toContain("search_leads");

  // His agents get it as a tool, with his defaults filled in.
  await api(`/api/workflow-installs/${install.id}`, bob, { defaults: { query: "saas" } }, "PUT");
  const client = await agent(bob);
  const listed = (await client.listTools()).tools.find((t) => t.name === "workflow__find_leads")!;
  expect(listed.description).toContain("Shared workflow");
  expect(listed.inputSchema.required).toEqual([]);
  const viaAgent: any = await client.callTool({ name: "workflow__find_leads", arguments: {} });
  expect(viaAgent.content[0].text).toContain("lead for saas");

  // The owner's edits reach Bob at once; turning the link off stops him.
  await api(`/api/workflows/${wf.id}`, alice, { ...wf, description: "Finds hot leads", bindings: undefined, stats: undefined }, "PUT");
  expect((await api("/api/state", bob)).data.workflowInstalls[0].card.description).toBe("Finds hot leads");
  await api(`/api/workflows/${wf.id}/sharing`, alice, { link: "off" }, "PUT");
  const stopped = await api(`/api/workflow-installs/${install.id}/run`, bob, { inputs: { query: "x" } });
  expect(stopped.status).toBe(409);
  expect(stopped.data.error).toContain("turned off the link");
  expect((await client.listTools()).tools.some((t) => t.name === "workflow__find_leads")).toBe(false);
  expect((await api(`/api/workflow-links/${token}`, bob)).status).toBe(404);
});

it("lets a personal workspace share with named people only, and keeps those shares personal", async () => {
  const carol = await register("Carol");
  await addApp(carol, "CRM", "https://mcp.crm.example/mcp", ["search_leads"]);
  const wf = (await api("/api/workflows", carol, { name: "Lookup", enabled: true, steps: [{ id: "a", tool: "crm__search_leads", args: { query: "q" } }] })).data;
  expect((await api(`/api/workflows/${wf.id}/sharing`, carol, { link: "on" }, "PUT")).status).toBe(403);
  expect((await api(`/api/workflows/${wf.id}/sharing`, carol, { listing: "request" }, "PUT")).status).toBe(403);
  const people = (await api(`/api/workflows/${wf.id}/sharing`, carol, { sharedWith: ["dave@example.invalid"] }, "PUT")).data;
  expect(people.sharedWith).toEqual(["dave@example.invalid"]);
  expect(people.canLink).toBe(false);

  const dave = await register("Dave");
  const eve = await register("Eve");
  expect((await api("/api/workflows-shared", eve)).data.sharedWithMe).toEqual([]);
  const mine = (await api("/api/workflows-shared", dave)).data.sharedWithMe;
  expect(mine).toEqual([expect.objectContaining({ name: "Lookup", via: "email", owner: "Carol" })]);
  // Someone it wasn't shared with can't add it by guessing its id.
  expect((await api("/api/workflow-installs", eve, { workspace: mine[0].workspace, id: wf.id, via: "email" })).status).toBe(404);
  const install = (await api("/api/workflow-installs", dave, { workspace: mine[0].workspace, id: wf.id, via: "email" })).data;
  // A share by name can't be opened to a whole workspace.
  expect((await api(`/api/workflow-installs/${install.id}`, dave, { visibility: "workspace" }, "PUT")).status).toBe(409);
  // Unsharing stops it.
  await api(`/api/workflows/${wf.id}/sharing`, carol, { sharedWith: [] }, "PUT");
  expect((await api("/api/state", dave)).data.workflowInstalls[0].problem).toContain("stopped sharing");
});

it("lists a workflow in the gallery only after an operator approves it", async () => {
  const alice = await register("Alice");
  await api("/api/orgs", alice, { name: "Acme Corp" });
  const wf = await acmeWorkflow(alice);
  const bob = await register("Bob");
  // A draft can't be shared.
  await api(`/api/workflows/${wf.id}`, alice, { ...wf, enabled: false, bindings: undefined }, "PUT");
  expect((await api(`/api/workflows/${wf.id}/sharing`, alice, { listing: "request" }, "PUT")).status).toBe(409);
  await api(`/api/workflows/${wf.id}`, alice, { ...wf, enabled: true, bindings: undefined }, "PUT");
  expect((await api(`/api/workflows/${wf.id}/sharing`, alice, { listing: "request" }, "PUT")).data.listing).toBe("requested");
  expect((await api("/api/workflows-shared", bob)).data.gallery).toEqual([]);

  const ops = await register("Olga");
  expect((await api("/api/admin/workflow-listings", ops)).status).toBe(404);
  grantOperator(store, "olga@example.invalid");
  const requests = (await api("/api/admin/workflow-listings", ops)).data.listings;
  // The operator reviews the steps before approving.
  expect(requests[0]).toMatchObject({ name: "Find leads", status: "requested", from: "Acme Corp", steps: [{ id: "find", tool: "acme_crm__search_leads" }] });
  await api(`/api/admin/workflow-listings/${requests[0].workspace}/${wf.id}`, ops, { approve: true });
  const listed = (await api("/api/workflows-shared", bob)).data.gallery;
  expect(listed).toEqual([expect.objectContaining({ name: "Find leads", via: "gallery" })]);
  const install = (await api("/api/workflow-installs", bob, { workspace: listed[0].workspace, id: wf.id, via: "gallery" })).data;
  expect(install.via).toBe("gallery");
  // Adding twice keeps one.
  expect((await api("/api/workflow-installs", bob, { workspace: listed[0].workspace, id: wf.id, via: "gallery" })).data.id).toBe(install.id);
});

it("runs an added workflow on its own schedule, as the person who set it", async () => {
  const alice = await register("Alice");
  await api("/api/orgs", alice, { name: "Acme Corp" });
  const wf = await acmeWorkflow(alice);
  const token = (await api(`/api/workflows/${wf.id}/sharing`, alice, { link: "on" }, "PUT")).data.link.url.split("/w/")[1];
  const bob = await register("Bob");
  await addApp(bob, "CRM", "https://mcp.crm.example/mcp", ["search_leads"]);
  const install = (await api("/api/workflow-installs", bob, { token })).data;
  const bad = await api(`/api/workflow-installs/${install.id}`, bob, { schedule: { every: "day", at: "09:00", timezone: "UTC", inputs: {} } }, "PUT");
  expect(bad.status).toBe(400);
  expect(bad.data.error).toContain('needs a value for "query"');
  const ok = await api(`/api/workflow-installs/${install.id}`, bob, { defaults: { query: "daily" }, schedule: { every: "day", at: "09:00", timezone: "UTC", inputs: {} } }, "PUT");
  expect(ok.status).toBe(200);
  const at = Date.parse("2027-01-04T09:00:00Z");
  scheduleClock.now = () => at - 60_000;
  await runDueWorkflows(store, services, new Date(at));
  scheduleClock.now = () => Date.now();
  expect(calls.at(-1)).toMatchObject({ tool: "search_leads", args: { query: "daily" } });
  const runs = (await api("/api/state", bob)).data.workflowRuns;
  expect(runs[0]).toMatchObject({ trigger: "schedule", status: "succeeded", user: "bob@example.invalid" });
});

it("can call OrbytLink's own tools as steps, but not the ones that manage OrbytLink", async () => {
  const alice = await register("Alice");
  const state = (await api("/api/state", alice)).data;
  const own = state.workflowStepTools.filter((t: any) => t.app === "OrbytLink").map((t: any) => t.name);
  expect(own).toEqual(expect.arrayContaining(["orbytlink__doc_create", "orbytlink__seo"]));
  expect(own).not.toContain("orbytlink__create_workflow");
  const wf = (await api("/api/workflows", alice, { name: "Write a doc", enabled: true, inputs: [{ name: "title" }], steps: [{ id: "doc", tool: "orbytlink__doc_create", args: { title: "{{input.title}}", content: "# Notes\n\nHello" } }] })).data;
  const ran = (await api(`/api/workflows/${wf.id}/run`, alice, { inputs: { title: "Weekly notes" } })).data;
  expect(ran.status).toBe("succeeded");
  expect((await api("/api/docs", alice)).data.docs.map((d: any) => d.title)).toContain("Weekly notes");
  const meta = (await api("/api/workflows", alice, { name: "Meta", enabled: true, steps: [{ id: "x", tool: "orbytlink__create_workflow", args: {} }] })).data;
  const refused = (await api(`/api/workflows/${meta.id}/run`, alice, {})).data;
  expect(refused.status).toBe("failed");
  expect(refused.error).toContain("can't be a workflow step");
});
