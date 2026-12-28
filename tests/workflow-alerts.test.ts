import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) }));
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import type { ServiceAdapters } from "../server/adapters";
import { runDueWorkflows, scheduleClock } from "../server/workflows";
import { inject } from "./inject";

let app: Express, store: Store, services: ServiceAdapters, cookie: string, broken: boolean, mailUp: boolean;
let mails: { to: string[]; subject: string; text: string; html: string }[];
const api = (url: string, body?: unknown, method = body ? "POST" : "GET") => inject(app, { url, method, headers: { Cookie: cookie }, body });

beforeEach(async () => {
  process.env.OUTBOUND_HOSTS = "*";
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("MAIL_FROM", "OrbytLink <hi@example.invalid>");
  mails = [];
  broken = mailUp = true;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    if (!mailUp) return Response.json({ message: "down" }, { status: 500 });
    mails.push(JSON.parse(String(init.body)));
    return Response.json({ id: "1" });
  }));
  store = new Store(":memory:");
  services = {
    test: vi.fn(async () => ({ protocol: "mcp", tools: [{ name: "notify", description: "notify", inputSchema: { type: "object" } }] })) as any,
    call: vi.fn(async () => ({ content: [{ type: "text", text: broken ? "no such <channel>" : "{}" }], isError: broken })),
  };
  app = createApp(store, services).app;
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "Alice", email: "alice@example.invalid", password: "Correct-horse-ship-2026" } });
  cookie = String(r.headers["set-cookie"]).split(";")[0];
  const row = (await api("/api/connections", { name: "CRM", kind: "mcp", endpoint: "https://crm.example/mcp" })).data;
  await api(`/api/connections/${row.id}/test`, {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  delete process.env.OUTBOUND_HOSTS;
  scheduleClock.now = () => Date.now();
});

it("emails the person who set a schedule once per bad spell, and again after a success or a change", async () => {
  let hour = Date.parse("2027-01-04T00:00:00Z");
  scheduleClock.now = () => hour + 60_000;
  const tick = async () => {
    hour += 3600_000;
    expect(await runDueWorkflows(store, services, new Date(hour))).toBe(1);
    await new Promise((r) => setTimeout(r, 20));
  };
  const wf = (await api("/api/workflows", { name: "Hourly", enabled: true, schedule: { every: "hour", at: "00:00" }, steps: [{ id: "a", tool: "crm__notify" }] })).data;

  // Watched runs don't email: the person sees the failure.
  await api(`/api/workflows/${wf.id}/run`, { inputs: {} });
  expect(mails).toHaveLength(0);

  // An email that couldn't be sent is tried again at the next failure.
  mailUp = false;
  await tick();
  mailUp = true;
  await tick();
  await tick();
  expect(mails).toHaveLength(1);
  expect(mails[0].to).toEqual(["alice@example.invalid"]);
  expect(mails[0].subject).toContain("Hourly");
  expect(mails[0].text).toContain("no such <channel>");
  expect(mails[0].html).toContain("no such &lt;channel&gt;");

  broken = false;
  await tick();
  broken = true;
  await tick();
  expect(mails).toHaveLength(2);

  const now = (await api("/api/state")).data.workflows[0];
  await api(`/api/workflows/${wf.id}`, { name: now.name, enabled: true, schedule: now.schedule, steps: now.steps, description: "changed" }, "PUT");
  await tick();
  expect(mails).toHaveLength(3);
});
