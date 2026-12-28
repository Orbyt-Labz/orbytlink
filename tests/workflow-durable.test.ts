import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) }));
import { DBOS } from "@dbos-inc/dbos-sdk";
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import type { ServiceAdapters } from "../server/adapters";
import { startDurable, stopDurable } from "../server/durable";
import { bindWorkflowEngine, expireWaits, runStatus, waitFor } from "../server/workflows";
import { inject } from "./inject";

// Runs the engine on real DBOS. Needs a Postgres: DBOS_TEST_DATABASE_URL, e.g.
// postgresql://postgres:dbos@127.0.0.1:55432/postgres (a fresh database is made per run).
const base = process.env.DBOS_TEST_DATABASE_URL;
const durable = base ? it : it.skip;

let app: Express, store: Store, services: ServiceAdapters, cookie: string;
let inFlight = 0,
  maxInFlight = 0,
  delayMs = 0;
const toolCalls: string[] = [];
const api = (url: string, body?: unknown, method = body ? "POST" : "GET") => inject(app, { url, method, headers: { Cookie: cookie }, body });

beforeAll(async () => {
  if (!base) return;
  const url = new URL(base);
  url.pathname = `/orbytlink_wf_test_${Date.now()}`;
  process.env.WORKFLOW_CONCURRENCY_PER_WORKSPACE = "2";
  await startDurable(url.toString());
}, 60_000);
afterAll(async () => {
  if (base) await stopDurable();
  delete process.env.WORKFLOW_CONCURRENCY_PER_WORKSPACE;
});
beforeEach(async () => {
  process.env.OUTBOUND_HOSTS = "*";
  toolCalls.length = 0;
  inFlight = maxInFlight = delayMs = 0;
  waitFor.console = 100_000;
  store = new Store(":memory:");
  services = {
    test: vi.fn(),
    call: vi.fn(async (_c, tool, args) => {
      toolCalls.push(tool);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, delayMs));
      inFlight--;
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
const identityOf = async () => (await api("/api/state")).data.identity;

durable("runs as a DBOS workflow with each call checkpointed, one step per loop item", async () => {
  expect((await api("/api/state")).data.workflowEngine.durable).toBe(true);
  const wf = await save({ name: "Loop", steps: [{ id: "list", tool: "crm__list", args: {} }, { id: "each", tool: "crm__send", forEach: "{{steps.list.json.items}}", args: { n: "{{item}}" } }] });
  const out = (await api(`/api/workflows/${wf.id}/run`, { inputs: {} })).data;
  expect(out.status).toBe("succeeded");
  expect(toolCalls).toEqual(["list", "send", "send", "send"]);
  const steps = await DBOS.listWorkflowSteps(out.runId);
  expect(steps!.map((s) => s.name)).toEqual(["list", "each#0", "each#1", "each#2"]);
  const record = (await api("/api/state")).data.workflowRuns[0];
  expect(record).toMatchObject({ id: out.runId, status: "succeeded", durable: true });
  // Starting the same run id again returns the recorded result: no call happens twice.
  const again = await DBOS.retrieveWorkflow(out.runId).getResult();
  expect((again as any).status).toBe("succeeded");
  expect(toolCalls).toHaveLength(4);
});

durable("pauses durably for a decision and goes on when it is answered", async () => {
  const wf = await save({ name: "Approve", judgment: "agent", steps: [{ id: "list", tool: "crm__list", args: {} }, { id: "ok", tool: "judge", args: { prompt: "Send to {{steps.list.text}}?", returns: "yes or no" } }, { id: "send", tool: "crm__send", when: { value: "{{steps.ok.text}}", op: "equals", to: "yes" }, args: {} }] });
  const paused = (await api(`/api/workflows/${wf.id}/run`, { inputs: {} })).data;
  expect(paused.status).toBe("waiting");
  expect(paused.question).toContain("Send to");
  expect((await api("/api/state")).data.workflowRuns[0].status).toBe("waiting");
  const done = (await api(`/api/workflows/runs/${paused.runId}/resume`, { answer: "yes" })).data;
  expect(done.status).toBe("succeeded");
  expect(toolCalls).toEqual(["list", "send"]);
});

durable("hands back a run id when a run outlasts the wait, and the run finishes by itself", async () => {
  delayMs = 400;
  waitFor.console = 50;
  const wf = await save({ name: "Slow", steps: [{ id: "a", tool: "crm__list", args: {} }] });
  const first = (await api(`/api/workflows/${wf.id}/run`, { inputs: {} })).data;
  expect(first.status).toBe("running");
  await DBOS.retrieveWorkflow(first.runId).getResult();
  const status = await runStatus(store, await identityOf(), first.runId);
  expect(status.status).toBe("succeeded");
  expect(status.output).toContain('"tool":"list"');
});

durable("cancels a waiting run", async () => {
  const wf = await save({ name: "Wait", judgment: "agent", steps: [{ id: "ok", tool: "judge", args: { prompt: "Go?" } }, { id: "send", tool: "crm__send", args: {} }] });
  const paused = (await api(`/api/workflows/${wf.id}/run`, { inputs: {} })).data;
  expect((await api(`/api/workflows/runs/${paused.runId}/cancel`, {})).data.ok).toBe(true);
  expect((await api("/api/state")).data.workflowRuns[0].status).toBe("cancelled");
  expect((await api(`/api/workflows/runs/${paused.runId}/resume`, { answer: "yes" })).status).toBe(404);
  expect(toolCalls).toEqual([]);
});

durable("lets other runs go while paused ones wait for an answer", async () => {
  const ask = await save({ name: "Ask", judgment: "agent", steps: [{ id: "ok", tool: "judge", args: { prompt: "Go?" } }, { id: "sure", tool: "judge", args: { prompt: "Sure?" } }, { id: "send", tool: "crm__send", args: {} }] });
  const plain = await save({ name: "Plain", steps: [{ id: "a", tool: "crm__list", args: {} }] });
  // More paused runs than the workspace's two places in the queue.
  const paused: any[] = [];
  for (let i = 0; i < 3; i++) paused.push((await api(`/api/workflows/${ask.id}/run`, { inputs: {} })).data);
  expect(paused.map((p) => p.status)).toEqual(["waiting", "waiting", "waiting"]);
  expect((await api(`/api/workflows/${plain.id}/run`, { inputs: {} })).data.status).toBe("succeeded");
  // Each answer goes on from where the run was, through a second question to the end.
  const id = paused[0].runId;
  const second = (await api(`/api/workflows/runs/${id}/resume`, { answer: "yes" })).data;
  expect(second).toMatchObject({ status: "waiting", question: "Sure?", runId: id });
  const done = (await api(`/api/workflows/runs/${id}/resume`, { answer: "yes" })).data;
  expect(done).toMatchObject({ status: "succeeded", runId: id });
  expect(done.steps.map((s: any) => s.id)).toEqual(["ok", "sure", "send"]);
  expect(toolCalls).toEqual(["list", "send"]);
  expect((await runStatus(store, await identityOf(), id)).output).toContain('"tool":"send"');
  // One nobody answers in a day fails, and says why.
  expireWaits(store, Date.now() + 25 * 3600_000);
  const late = (await api("/api/state")).data.workflowRuns.find((r: any) => r.id === paused[1].runId);
  expect(late.status).toBe("failed");
  expect(late.error).toContain("No decision came");
}, 30_000);

durable("keeps one workspace to its share of the queue", async () => {
  delayMs = 300;
  const wf = await save({ name: "Busy", steps: [{ id: "a", tool: "crm__list", args: {} }] });
  const outs = await Promise.all(Array.from({ length: 6 }, () => api(`/api/workflows/${wf.id}/run`, { inputs: {} })));
  expect(outs.every((o) => o.data.status === "succeeded")).toBe(true);
  expect(toolCalls).toHaveLength(6);
  // WORKFLOW_CONCURRENCY_PER_WORKSPACE=2: never more than two of its runs at once, and none refused.
  expect(maxInFlight).toBe(2);
}, 30_000);
