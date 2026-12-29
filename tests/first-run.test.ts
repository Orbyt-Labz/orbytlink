import { beforeEach, expect, it, vi } from "vitest";
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import type { ServiceAdapters } from "../server/adapters";
import { inject } from "./inject";

let app: Express, store: Store, cookie: string, w: string;
const api = (url: string, body?: unknown, method = body ? "POST" : "GET") => inject(app, { url: `/api${url}`, method, headers: { Cookie: cookie }, body });
const now = async () => (await api("/state")).data.firstRun;
beforeEach(async () => {
  store = new Store(":memory:");
  app = createApp(store, { test: vi.fn(), call: vi.fn() } as ServiceAdapters).app;
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "Alice", email: "alice@example.invalid", password: "Correct-horse-ship-2026", source: { lp: "/pricing", ref: "news.example", source: "x", medium: "social", campaign: "launch" } } });
  cookie = String(r.headers["set-cookie"]).split(";")[0];
  w = (await api("/state")).data.identity.workspace;
});

it("asks a new workspace, remembers the choice, and can be skipped and come back to", async () => {
  expect(await now()).toMatchObject({ open: true, show: true, choice: null });
  expect((await api("/first-run", { choice: "campaign" })).data).toMatchObject({ open: false, show: true, choice: "campaign", mailbox: false, lists: [] });
  expect((await api("/first-run", { dismissed: true })).data).toMatchObject({ show: false, choice: "campaign" });
  expect((await api("/first-run", { dismissed: false })).data).toMatchObject({ show: true, choice: "campaign" });
  expect((await api("/first-run", { choice: null })).data.choice).toBeNull();
  expect((await api("/first-run", { choice: "other" })).status).toBe(400);
  // Where the signup came from is still kept.
  expect(JSON.parse((store.db.prepare("SELECT signup_source s FROM accounts").get() as any).s)).toEqual({ lp: "/pricing", ref: "news.example", source: "x", medium: "social", campaign: "launch" });
});

it("ticks a campaign's steps from what is there, however it got there", async () => {
  await api("/first-run", { choice: "campaign" });
  await api("/outreach/leads/import", { list: "Friends", rows: [{ email: "bo@acme.example" }] });
  store.put(w, "apis", { id: "gm1", name: "a@gmail.example", channel: { provider: "gmail", account: "a@gmail.example" } });
  store.secret(w, "gm1", "token");
  expect(await now()).toMatchObject({ mailbox: true, lists: [{ name: "Friends", leads: 1 }], results: { campaign: false, customers: false }, show: true });
  store.db.prepare("INSERT INTO ob_leads(workspace,email,fields,created_at,updated_at) VALUES(?,'cy@beta.example','{\"linkedin\":\"x\"}',1,1)").run(w);
  expect((await now()).results.customers).toBe(true);
});

it("follows a site from saved, to checking, to its first result", async () => {
  await api("/first-run", { choice: "seo" });
  const id = (await api("/seo/do/create_project", { domain: "acme.example" })).data.project.id;
  expect((await now()).site).toMatchObject({ domain: "acme.example", keywords: 0 });
  await api("/seo/do/save_keywords", { project: id, keywords: ["fleet routing", "route planner"], track: true });
  store.db.prepare("INSERT INTO seo_rank_tasks(task_id,workspace,project_id,keyword_id,user,posted_at,device) SELECT 't'||id,workspace,project_id,id,'x',1,'desktop' FROM seo_keywords LIMIT 1").run();
  store.db.prepare("UPDATE seo_keywords SET checked_at=1, position=4 WHERE keyword='route planner'").run();
  expect(await now()).toMatchObject({ site: { keywords: 2, checked: 1, checking: true }, results: { seo: false } });
  store.db.prepare("DELETE FROM seo_rank_tasks").run();
  expect(await now()).toMatchObject({ results: { seo: true }, show: false });
  expect((await api("/seo/do/rank_changes", { project: id })).data.positions).toEqual([{ keyword: "route planner", now: 4 }]);
});

it("doesn't ask a workspace that is already in use", async () => {
  await api("/outreach/leads/import", { list: "Friends", rows: [{ email: "bo@acme.example" }] });
  expect(await now()).toMatchObject({ open: false, show: false });
});
