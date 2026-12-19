// The app framework beyond the email sequencer: the keyword tracker template (schedules, a gateway
// tool as an action, history, alerts) and an app an agent writes itself with
// orbytlink__save_app_manifest (webhooks, waits, signals, commands, manual runs with inputs).
// Needs DBOS_TEST_DATABASE_URL (see tests/apps-sequencer.test.ts); skipped without it.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) }));
import { DBOS } from "@dbos-inc/dbos-sdk";
import pg from "pg";
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import type { ServiceAdapters } from "../server/adapters";
import { gatewayTools } from "../server/gateway";
import { startDurable, stopDurable } from "../server/durable";
import { configureApps, runSchedules } from "../server/apps/runtime";
import { inject } from "./inject";
import { mcpClient } from "./mcp-client";

const SERVER = process.env.DBOS_TEST_DATABASE_URL;
let app: Express, store: Store, cookie: string, services: ServiceAdapters, workspace: string;
let ranks: Record<string, { url: string; position: number }[]>;
const api = (url: string, body?: unknown, method = body ? "POST" : "GET") => inject(app, { url, method, headers: { Cookie: cookie }, body });
async function until<T>(read: () => T | Promise<T>, ok: (v: T) => boolean, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`Timed out; last value: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
async function connectApp(name: string, tools: string[]) {
  vi.mocked(services.test).mockResolvedValueOnce({ protocol: "mcp", tools: tools.map((t) => ({ name: t, description: t, inputSchema: { type: "object" } })) });
  const row = (await api("/api/connections", { name, kind: "mcp", endpoint: `https://${name.toLowerCase()}.example/mcp` })).data;
  expect((await api(`/api/connections/${row.id}/test`, {})).status).toBe(200);
  workspace = (store.db.prepare("SELECT workspace FROM records WHERE kind='connections' AND id=?").get(row.id) as { workspace: string }).workspace;
  return (tool: string) => gatewayTools(store, workspace).find((t) => t.connection.id === row.id && t.tool.name === tool)!.name;
}

describe.skipIf(!SERVER)("apps beyond the sequencer", () => {
  const dbName = `orbytlink_apps_generic_${process.pid}_${Date.now()}`;
  const systemUrl = SERVER ? Object.assign(new URL(SERVER), { pathname: `/${dbName}` }).toString() : "";
  beforeAll(async () => {
    process.env.DBOS_LOG_LEVEL = "error";
    expect(await startDurable(systemUrl)).toBe(true);
  }, 60_000);
  afterAll(async () => {
    await stopDurable();
    const c = new pg.Client({ connectionString: SERVER });
    await c.connect();
    await c.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await c.end();
  }, 60_000);
  beforeEach(async () => {
    process.env.OUTBOUND_HOSTS = "*";
    ranks = {};
    store = new Store(":memory:");
    services = {
      test: vi.fn(),
      call: vi.fn(async (_c, tool, args) => {
        if (tool === "search") {
          if (args.query === "broken") return { content: [{ type: "text", text: "search engine down" }], isError: true };
          return { content: [{ type: "text", text: JSON.stringify({ results: ranks[String(args.query)] ?? [{ url: "https://other.example/x", position: 1 }] }) }] };
        }
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, tool, args }) }] };
      }),
    };
    ({ app } = createApp(store, services));
    configureApps({ store, services, dayMs: 1000, holdMs: 200, retrySeconds: 0.01 });
    const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "Owner", email: `owner${Date.now()}@example.invalid`, password: "Correct-horse-ship-2026" } });
    cookie = String(r.headers["set-cookie"]).split(";")[0];
  });
  afterEach(async () => {
    for (const w of await DBOS.listWorkflows({ status: ["PENDING", "ENQUEUED"] })) await DBOS.cancelWorkflow(w.workflowID);
  });

  it("tracks keyword ranks daily with a connected search tool, keeps history and raises alerts", async () => {
    const toolName = await connectApp("Serp", ["search"]);
    const search = toolName("search");
    const make = (settings: Record<string, unknown>) => api("/api/apps", { app: "keyword-tracker", name: "Site ranks", settings });
    expect((await make({ tool: search, domain: "not a domain" })).data.error).toContain("domain: Give the site as a domain");
    const created = await make({ tool: search, domain: "example.com", alertBelow: 3 });
    expect(created.status, JSON.stringify(created.data)).toBe(200);
    const id = created.data.id;
    expect((await api(`/api/apps/${id}/start`, {})).data.error).toBe("Add keywords before starting the tracker");
    const added = await api(`/api/apps/${id}/rows/keywords`, { rows: [{ keyword: "crm" }, { keyword: "mcp gateway" }, { keyword: "nothing" }, { keyword: "CRM" }] });
    expect(added.data).toMatchObject({ added: 3, skipped: [{ keyword: "CRM", reason: "already tracked" }] });
    ranks = { crm: [{ url: "https://www.example.com/crm", position: 2 }], "mcp gateway": [{ url: "https://a.example/", position: 1 }, { url: "https://example.com/mcp", position: 7 }] };
    expect((await api(`/api/apps/${id}/start`, {})).data.status).toBe("active");

    // A scheduled workflow starts once per slot, however often the scheduler looks.
    const now = Date.now();
    const [slot] = await runSchedules(now);
    expect(await runSchedules(now + 1000)).toEqual([slot]);
    expect(slot).toMatch(new RegExp(`^app-${id}-check-s\\d+$`));
    expect(await DBOS.retrieveWorkflow(slot).getResult()).toEqual({ checked: 3, alerts: 0, failed: 0 });
    expect(services.call).toHaveBeenCalledWith(expect.objectContaining({ name: "Serp" }), "search", { query: "crm" }, undefined);
    let rows = (await api(`/api/apps/${id}/rows/keywords`)).data;
    expect(Object.fromEntries(rows.map((r: any) => [r.keyword, [r.position, r.best, r.status]]))).toEqual({ crm: [2, 2, "top"], "mcp gateway": [7, 7, "low"], nothing: [null, null, "not ranking"] });

    // It slips: an alert, the best position kept. Run by hand this time.
    ranks.crm = [{ url: "https://example.com/crm", position: 9 }];
    const run = await api(`/api/apps/${id}/run/check`, {});
    expect(run.data).toEqual({ status: "finished", result: { checked: 3, alerts: 1, failed: 0 } });
    rows = (await api(`/api/apps/${id}/rows/keywords`)).data;
    expect(rows.find((r: any) => r.keyword === "crm")).toMatchObject({ position: 9, best: 2, status: "low" });
    const d = (await api(`/api/apps/${id}`)).data;
    expect(d.alerts).toBe(1);
    expect(d.events.find((e: any) => e.kind === "alert").detail).toBe("crm fell from #2 to #9");
    expect(d.tables.history).toHaveLength(6);
    expect(d.counts).toEqual({ keywords: { low: 2, "not ranking": 1 }, history: 6 });

    // A tool that keeps failing is skipped for that keyword, not the whole run.
    await api(`/api/apps/${id}/rows/keywords`, { rows: [{ keyword: "broken" }] });
    const again = await api(`/api/apps/${id}/run/check`, {});
    expect(again.data.result).toEqual({ checked: 4, alerts: 0, failed: 1 });
    expect((await api(`/api/apps/${id}`)).data.events[0]).toMatchObject({ kind: "error" });
    expect((await api(`/api/apps/${id}`)).data.events[0].detail).toContain("broken:");

    const views = (await api(`/api/apps/${id}/views`)).data.views;
    expect(views[1].rows.find((r: any) => r.cells[0] === "crm").cells.slice(0, 4)).toEqual(["crm", "#9", "#2", "low"]);
  }, 30_000);

  it("runs an app an agent wrote: webhook intake, a durable wait, a tool call, a command that signals, a manual report", async () => {
    const toolName = await connectApp("CRM", ["create_task"]);
    const createTask = toolName("create_task");
    const token = (await api("/api/tokens", { name: "Agent", expiresInDays: 7 })).data.token as string;
    const client = await mcpClient(app, token);
    const text = (r: any) => r.content[0].text as string;
    const manifest = {
      key: "lead-nudger",
      name: "Lead nudger",
      description: "Leads from a form; a CRM task if nobody handled one within the wait.",
      settings: { waitDays: { type: "number", default: 1, min: 0 }, owner: { type: "string", required: true } },
      tables: {
        leads: {
          unique: "email",
          status: "status",
          fields: { email: { type: "email", required: true }, note: { type: "string" }, status: { type: "string", input: false, default: "new" }, task: { type: "json", input: false } },
        },
      },
      workflows: {
        intake: { trigger: { webhook: true }, steps: [{ if: "input.email == null", then: [{ fail: "No email in the form" }] }, { insert: { table: "leads", values: { email: "lower(input.email)", note: "input.note ?? ''", status: "'new'" } }, as: "lead" }, { finish: "lead" }] },
        nudge: {
          trigger: { insert: "leads", when: "row.status == 'new'" },
          signals: ["handled"],
          on_signal: [{ update: { set: { status: "'handled'" } } }, { log: { kind: "handled", detail: "{{ row.email }}" } }, { finish: "'handled'" }],
          steps: [
            { wait: { for: "days(settings.waitDays)" } },
            { action: "tool", args: { name: `'${createTask}'`, arguments: "{title: 'Call ' + row.email, assignee: settings.owner, note: row.note}" }, as: "task" },
            { update: { set: { status: "'nudged'", task: "task" } } },
            { log: { kind: "nudged", detail: "Task for {{ row.email }}" } },
            { finish: "'nudged'" },
          ],
        },
        report: { trigger: { manual: true, inputs: { label: { type: "string", required: true } } }, steps: [{ finish: "{label: input.label, total: count('leads'), nudged: count('leads', {status: 'nudged'}), handled: count('leads', {status: 'handled'})}" }] },
      },
      commands: { handled: { table: "leads", label: "Handled", steps: [{ if: "row.status != 'new'", then: [{ finish: "row.status" }] }, { signal: { workflow: "nudge", signal: "'handled'" } }, { finish: "'ok'" }] } },
      views: [{ type: "stats", table: "leads", by: "status" }, { type: "table", table: "leads", columns: [{ field: "email", label: "Email" }, { field: "status", label: "Status" }], commands: ["handled"] }, { type: "log" }],
    };
    // Mistakes come back with where they are.
    const bad = await client.callTool({ name: "orbytlink__save_app_manifest", arguments: { manifest: { ...manifest, workflows: { ...manifest.workflows, report: { trigger: { manual: true }, steps: [{ finish: "count('lead')+" }] } } } } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain("workflows.report.steps[0].finish");
    expect(JSON.parse(text(await client.callTool({ name: "orbytlink__save_app_manifest", arguments: { manifest } })))).toEqual({ key: "lead-nudger", name: "Lead nudger", version: 1 });
    // Saving the same manifest again changes nothing; a built-in key can't be taken.
    expect(JSON.parse(text(await client.callTool({ name: "orbytlink__save_app_manifest", arguments: { manifest } }))).version).toBe(1);
    expect(text(await client.callTool({ name: "orbytlink__save_app_manifest", arguments: { manifest: { ...manifest, key: "email-sequencer" } } }))).toContain("built-in");
    const listed = JSON.parse(text(await client.callTool({ name: "orbytlink__apps", arguments: { templates: true } })));
    expect(listed.templates.map((t: any) => t.key)).toEqual(["email-sequencer", "keyword-tracker", "lead-nudger"]);

    const made = JSON.parse(text(await client.callTool({ name: "orbytlink__create_app", arguments: { template: "lead-nudger", name: "Website leads", settings: { waitDays: 0.6, owner: "sam" } } })));
    expect(made).toMatchObject({ status: "draft", app: { key: "lead-nudger", version: 1 } });
    expect(JSON.parse(text(await client.callTool({ name: "orbytlink__app_control", arguments: { app: made.id, action: "start" } }))).status).toBe("active");

    const hook = (await api(`/api/apps/${made.id}`)).data.hooks[0];
    expect(hook.workflow).toBe("intake");
    expect((await inject(app, { url: hook.path.replace(/[^/]+$/, "x".repeat(32)), method: "POST", body: { email: "a@b.co" } })).status).toBe(404);
    for (const email of ["Ada@Example.com", "linus@example.com"]) expect((await inject(app, { url: hook.path, method: "POST", body: { email, note: "from the site" } })).data).toMatchObject({ ok: true });
    const leads = () => api(`/api/apps/${made.id}/rows/leads`).then((r) => r.data as any[]);
    const both = await until(leads, (l) => l.length === 2);
    const linus = both.find((l) => l.email === "linus@example.com");
    expect(JSON.parse(text(await client.callTool({ name: "orbytlink__app_command", arguments: { app: made.id, row: linus.id, command: "handled" } })))).toEqual({ result: "ok" });
    await until(leads, (l) => l.find((x) => x.email === "ada@example.com")?.status === "nudged" && l.find((x) => x.email === "linus@example.com")?.status === "handled");
    const ada = (await leads()).find((l) => l.email === "ada@example.com");
    expect(ada.task).toMatchObject({ ok: true, tool: "create_task", args: { title: "Call ada@example.com", assignee: "sam", note: "from the site" } });
    expect(vi.mocked(services.call).mock.calls.filter((c) => c[1] === "create_task")).toHaveLength(1);

    const report = JSON.parse(text(await client.callTool({ name: "orbytlink__app_control", arguments: { app: made.id, action: "run", workflow: "report", input: { label: "Week 49" } } })));
    expect(report).toEqual({ status: "finished", result: { label: "Week 49", total: 2, nudged: 1, handled: 1 } });
    expect((await client.callTool({ name: "orbytlink__app_control", arguments: { app: made.id, action: "run", workflow: "report", input: {} } })).isError).toBe(true);
    // A webhook with no email fails that run and says why in the log.
    await inject(app, { url: hook.path, method: "POST", body: { note: "no email" } });
    await until(() => api(`/api/apps/${made.id}`).then((r) => r.data.events), (e: any[]) => e.some((x) => x.kind === "error" && x.detail === "No email in the form"));

    // A new version of the manifest is for new apps; this one keeps the version it runs.
    const v2 = { ...manifest, name: "Lead nudger 2" };
    expect(JSON.parse(text(await client.callTool({ name: "orbytlink__save_app_manifest", arguments: { manifest: v2 } }))).version).toBe(2);
    expect((await api(`/api/apps/${made.id}`)).data.app).toEqual({ key: "lead-nudger", name: "Lead nudger", version: 1 });
    await client.close();
  }, 30_000);

  it("calls the workspace's own functions from a workflow", async () => {
    const saved = await api("/api/functions", { name: "grade", description: "Grades a score", code: "function run({ score }) { if (score < 0) throw new Error('negative score'); return { grade: score >= 80 ? 'A' : 'B' }; }" });
    expect(saved.status, JSON.stringify(saved.data)).toBe(200);
    const manifest = {
      key: "grader",
      name: "Grader",
      tables: { scores: { fields: { score: { type: "number", required: true }, grade: { type: "string", input: false }, error: { type: "string", input: false } } } },
      workflows: {
        grade: {
          trigger: { insert: "scores" },
          steps: [
            { action: "function", args: { name: "'grade'", input: "{score: row.score}" }, as: "g", catch: true },
            { if: "g.error != null", then: [{ update: { set: { error: "g.error" } } }], else: [{ update: { set: { grade: "g.grade" } } }] },
          ],
        },
      },
      views: [{ type: "log" }],
    };
    expect((await api("/api/app-manifests", manifest)).data).toMatchObject({ key: "grader", version: 1 });
    const made = (await api("/api/apps", { app: "grader", name: "Grades", settings: {} })).data;
    await api(`/api/apps/${made.id}/rows/scores`, { rows: [{ score: 91 }, { score: 40 }, { score: -1 }] });
    expect((await api(`/api/apps/${made.id}/start`, {})).data.status).toBe("active");
    const rows = await until(
      () => api(`/api/apps/${made.id}/rows/scores`).then((r) => r.data as any[]),
      (l) => l.every((x) => x.grade || x.error),
    );
    expect(Object.fromEntries(rows.map((r) => [r.score, r.grade ?? r.error]))).toEqual({ "91": "A", "40": "B", "-1": "negative score" });
  }, 30_000);
});

it("is skipped without DBOS_TEST_DATABASE_URL", () => expect(true).toBe(true));
