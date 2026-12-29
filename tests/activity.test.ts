import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import { initActivity, recordActivity, userActivity } from "../server/activity";
import type { ServiceAdapters } from "../server/adapters";
import { inject } from "./inject";
import { mcpClient } from "./mcp-client";

const services = { test: vi.fn(), call: vi.fn() } as unknown as ServiceAdapters;
let app: Express, store: Store, cookie: string;
const get = (url: string, headers: Record<string, string> = {}) => inject(app, { url: `/api${url}`, method: "GET", headers: { Cookie: cookie, ...headers } });
const rows = () => store.db.prepare("SELECT via, sessions, actions FROM user_activity WHERE account_id<>'' ORDER BY via, day").all().map((r) => ({ ...r }));
beforeEach(async () => {
  store = new Store(":memory:");
  app = createApp(store, services).app;
  cookie = String((await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "alice", email: "alice@example.invalid", password: "Correct-horse-ship-2026" } })).headers["set-cookie"]).split(";")[0];
});
afterEach(() => vi.restoreAllMocks());

it("counts use of the console, not an open tab", async () => {
  await get("/state");
  expect(rows()).toEqual([]);
  await get("/state", { "X-In-Use": "1" });
  await get("/state", { "X-In-Use": "1" });
  expect(rows()).toEqual([{ via: "app", sessions: 1, actions: 0 }]);
});

it("counts an agent's sessions and its tool calls", async () => {
  const made = await inject(app, { url: "/api/tokens", method: "POST", headers: { Cookie: cookie }, body: { name: "agent", permissions: ["read", "call"] } });
  const agent = await mcpClient(app, made.data.token);
  const { tools } = await agent.listTools();
  await agent.callTool({ name: tools[0].name, arguments: {} }).catch(() => undefined);
  expect(rows()).toEqual([{ via: "agent", sessions: 1, actions: 1 }, { via: "app", sessions: 1, actions: 1 }]);
  expect(userActivity(store, 30)).toMatchObject({ totals: { users: 1, day: 1, agentSessions: 1, appSessions: 1, toolCalls: 1 }, users: [{ email: "alice@example.invalid", agents: 1, activeDays: 1 }] });
});

it("starts a new session after 30 minutes, and carries one on over a restart and midnight", () => {
  const who = { user: "alice@example.invalid", email: "alice@example.invalid" };
  const at = Date.parse("2026-12-01T23:50:00Z"), min = 60_000;
  recordActivity(store, who, "app", 0, at);
  recordActivity(store, who, "app", 0, at + 20 * min);
  expect(rows()).toEqual([{ via: "app", sessions: 1, actions: 0 }, { via: "app", sessions: 0, actions: 0 }]);
  recordActivity(store, who, "app", 0, at + 51 * min);
  expect(rows().map((r) => r.sessions)).toEqual([1, 1]);
  const again = Object.assign(Object.create(Object.getPrototypeOf(store)), store) as Store;
  initActivity(again);
  recordActivity(again, who, "app", 1, at + 60 * min);
  expect(rows().map((r) => r.sessions)).toEqual([1, 1]);
  expect(userActivity(store, 7, at + 60 * min)).toMatchObject({ totals: { week: 1, appSessions: 2 } });
});

it("fills in earlier days from the activity log, once", () => {
  const log = (action: string, createdAt: string) => store.put("w", "audit", { user: "alice@example.invalid", action, target: "", createdAt });
  store.db.exec("DELETE FROM user_activity");
  log("tool.called", "2026-12-01T10:00:00.000Z");
  log("tool.called", "2026-12-01T10:10:00.000Z");
  log("instant.call", "2026-12-01T12:00:00.000Z");
  log("connection.added", "2026-12-01T12:00:00.000Z");
  log("doc.edited", "2026-12-01T15:00:00.000Z");
  const again = Object.assign(Object.create(Object.getPrototypeOf(store)), store) as Store;
  initActivity(again);
  const day = () => store.db.prepare("SELECT via, sessions, actions FROM user_activity WHERE account_id<>'' AND day='2026-12-01' ORDER BY via").all().map((r) => ({ ...r }));
  const once = [{ via: "agent", sessions: 2, actions: 3 }, { via: "app", sessions: 1, actions: 1 }];
  expect(day()).toEqual(once);
  initActivity(Object.assign(Object.create(Object.getPrototypeOf(store)), store) as Store);
  expect(day()).toEqual(once);
});

it("shows the page only to operators", async () => {
  expect((await get("/admin/users")).status).toBe(404);
});
