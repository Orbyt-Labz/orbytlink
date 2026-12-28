import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) }));
import { DBOS } from "@dbos-inc/dbos-sdk";
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import type { ServiceAdapters } from "../server/adapters";
import { startDurable, stopDurable } from "../server/durable";
import { bindWorkflowEngine, waitFor } from "../server/workflows";
import { inject } from "./inject";

// Runs the engine on real DBOS. Needs a Postgres: DBOS_TEST_DATABASE_URL, e.g.
// postgresql://postgres:dbos@127.0.0.1:55432/postgres (a fresh database is made per run).
const base = process.env.DBOS_TEST_DATABASE_URL;
const durable = base ? it : it.skip;

let dbUrl = "";
let app: Express, store: Store, services: ServiceAdapters, cookie: string;
let delayMs = 0;
const toolCalls: string[] = [];
const api = (url: string, body?: unknown, method = body ? "POST" : "GET") => inject(app, { url, method, headers: { Cookie: cookie }, body });

beforeAll(async () => {
  if (!base) return;
  const url = new URL(base);
  url.pathname = `/orbytlink_wf_deploy_${Date.now()}`;
  dbUrl = url.toString();
  await startDurable(dbUrl);
}, 60_000);
afterAll(async () => {
  if (base) await stopDurable();
});
beforeEach(async () => {
  process.env.OUTBOUND_HOSTS = "*";
  toolCalls.length = 0;
  delayMs = 0;
  waitFor.console = 100_000;
  store = new Store(":memory:");
  services = {
    test: vi.fn(),
    call: vi.fn(async (_c, tool, args) => {
      toolCalls.push(tool);
      await new Promise((r) => setTimeout(r, delayMs));
      return { content: [{ type: "text", text: JSON.stringify({ tool, args, items: [1, 2, 3] }) }] };
    }),
  };
  app = createApp(store, services).app;
  bindWorkflowEngine(store, services);
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "Alice", email: `alice${Date.now()}@example.invalid`, password: "Correct-horse-ship-2026" } });
  cookie = String(r.headers["set-cookie"]).split(";")[0];
  vi.mocked(services.test).mockResolvedValueOnce({ protocol: "mcp", tools: ["list", "send"].map((t) => ({ name: t, description: t, inputSchema: { type: "object" } })) });
  const row = (await api("/api/connections", { name: "CRM", kind: "mcp", endpoint: "https://crm.example/mcp" })).data;
  await api(`/api/connections/${row.id}/test`, {});
});

const save = async (wf: Record<string, unknown>) => (await api("/api/workflows", { enabled: true, ...wf })).data;
const runs = async () => (await api("/api/state")).data.workflowRuns;

durable("a deploy lets the call under way finish, and the run goes on after it without repeating the call", async () => {
  delayMs = 800;
  await save({ name: "Inner", steps: [{ id: "x", tool: "crm__list", args: {} }, { id: "y", tool: "crm__send", args: {} }] });
  const wf = await save({ name: "Deploy", steps: [{ id: "a", tool: "crm__send", args: {} }, { id: "b", tool: "crm__list", args: {} }] });
  const outer = await save({ name: "Outer", steps: [{ id: "sub", tool: "workflow__inner", args: {} }, { id: "end", tool: "crm__list", args: {} }] });
  const first = api(`/api/workflows/${wf.id}/run`, { inputs: {} });
  const second = api(`/api/workflows/${outer.id}/run`, { inputs: {} });
  await vi.waitFor(() => expect(toolCalls).toHaveLength(2), { timeout: 10_000, interval: 10 });
  await stopDurable();
  // The callers are let go with a run id, and nothing new starts.
  const [a, b] = [(await first).data, (await second).data];
  expect([a.status, b.status]).toEqual(["running", "running"]);
  expect((await api(`/api/workflows/${wf.id}/run`, { inputs: {} })).status).toBe(503);
  // Both calls of the nested workflow, and the one call of the other run, were let finish.
  expect([...toolCalls].sort()).toEqual(["list", "send", "send"]);
  expect((await runs()).map((r: any) => r.status)).toEqual(["running", "running"]);

  await startDurable(dbUrl);
  for (const r of [a, b]) expect(((await DBOS.retrieveWorkflow(r.runId).getResult()) as any).status).toBe("succeeded");
  expect(toolCalls.filter((t) => t === "send")).toHaveLength(2);
  expect(toolCalls).toHaveLength(5);
  const stats = (await api("/api/state")).data.workflows.find((w: any) => w.id === wf.id).stats;
  expect(stats).toMatchObject({ runs: 1, succeeded: 1, failed: 0 });
}, 40_000);
