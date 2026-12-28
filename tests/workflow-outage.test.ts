import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) }));
import { DBOS } from "@dbos-inc/dbos-sdk";
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import type { ServiceAdapters } from "../server/adapters";
import { startDurable, stopDurable } from "../server/durable";
import { connect, createServer, type Server, type Socket } from "node:net";
import { bindWorkflowEngine, reconcileRuns, runDueWorkflows, waitFor } from "../server/workflows";
import { inject } from "./inject";

// Runs the engine on real DBOS. Needs a Postgres: DBOS_TEST_DATABASE_URL, e.g.
// postgresql://postgres:dbos@127.0.0.1:55432/postgres (a fresh database is made per run).
const base = process.env.DBOS_TEST_DATABASE_URL;
const durable = base ? it : it.skip;

let upstream = { host: "", port: 0 },
  port = 0,
  proxy: Server | undefined,
  dbUrl = "";
const sockets = new Set<Socket>();
const proxyUp = (at = 0) =>
  new Promise<number>((resolve) => {
    proxy = createServer((from) => {
      const to = connect(upstream);
      for (const s of [from, to]) {
        sockets.add(s);
        s.on("error", () => undefined).on("close", () => (sockets.delete(s), from.destroy(), to.destroy()));
      }
      from.pipe(to).pipe(from);
    }).listen(at, "127.0.0.1", () => resolve((proxy!.address() as { port: number }).port));
  });
const proxyDown = () =>
  new Promise<void>((resolve) => {
    proxy!.close(() => resolve());
    for (const s of sockets) s.destroy();
  });
let app: Express, store: Store, services: ServiceAdapters, cookie: string;
let delayMs = 0;
const toolCalls: string[] = [];
const api = (url: string, body?: unknown, method = body ? "POST" : "GET") => inject(app, { url, method, headers: { Cookie: cookie }, body });

beforeAll(async () => {
  if (!base) return;
  const url = new URL(base);
  url.pathname = `/orbytlink_wf_outage_${Date.now()}`;
  // Postgres is reached through a proxy, so the test can cut it off and bring it back.
  upstream = { host: url.hostname, port: Number(url.port || 5432) };
  port = await proxyUp();
  url.hostname = "127.0.0.1";
  url.port = String(port);
  dbUrl = url.toString();
  await startDurable(dbUrl);
}, 60_000);
afterAll(async () => {
  if (base) await stopDurable();
  proxy?.close();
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

durable("a run started while Postgres is away starts when it is back, and a cancelled one doesn't", async () => {
  waitFor.start = 500;
  const wf = await save({ name: "Outage", steps: [{ id: "a", tool: "crm__list", args: {} }] });
  await proxyDown();
  const out = (await api(`/api/workflows/${wf.id}/run`, { inputs: {} })).data;
  expect(out.status).toBe("running");
  expect(out.note).toContain("isn't answering");
  const dropped = (await api(`/api/workflows/${wf.id}/run`, { inputs: {} })).data;
  void api(`/api/workflows/runs/${dropped.runId}/cancel`, {});
  await vi.waitFor(async () => expect((await runs()).find((r: any) => r.id === dropped.runId).status).toBe("cancelled"));
  await proxyUp(port);
  await vi.waitFor(async () => expect((await runs()).find((r: any) => r.id === out.runId).status).toBe("succeeded"), { timeout: 30_000, interval: 200 });
  await new Promise((r) => setTimeout(r, 1500));
  expect(toolCalls).toEqual(["list"]);
}, 60_000);

durable("a run that could not be queued says so, a schedule tries again, and a lost run is cleared up", async () => {
  const wf = await save({ name: "Refused", schedule: { every: "day", at: "09:00" }, steps: [{ id: "a", tool: "crm__list", args: {} }] });
  const spy = vi.spyOn(DBOS, "startWorkflow").mockImplementation((() => async () => Promise.reject(new Error("refused"))) as any);
  const r = await api(`/api/workflows/${wf.id}/run`, { inputs: {} });
  expect(r.status).toBe(503);
  expect((await runs())[0]).toMatchObject({ status: "failed", error: expect.stringContaining("could not be started") });

  const due = () => (store.db.prepare("SELECT next_due FROM workflow_schedule WHERE workflow_id=?").get(wf.id) as { next_due: number }).next_due;
  const at = due();
  await runDueWorkflows(store, services, new Date(at));
  expect(due()).toBe(at);
  spy.mockRestore();
  await runDueWorkflows(store, services, new Date(at + 20_000));
  expect(due()).toBeGreaterThan(at);
  const done: any = await DBOS.retrieveWorkflow(`sched-${wf.id}-${at}`).getResult();
  expect(done.status).toBe("succeeded");
  expect(toolCalls).toEqual(["list"]);

  // On record as queued, but the server died before DBOS had it.
  const w = (await api("/api/state")).data.identity.workspace;
  store.put(w, "workflow_runs", { id: "lost", workflowId: wf.id, workflow: "Refused", status: "queued", steps: [], trigger: "console", user: "x", createdAt: new Date(Date.now() - 600_000).toISOString(), durable: true });
  await reconcileRuns(store);
  expect((await runs()).find((x: any) => x.id === "lost")).toMatchObject({ status: "failed", error: expect.stringContaining("never started") });
}, 40_000);
