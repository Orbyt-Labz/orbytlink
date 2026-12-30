import { afterEach, beforeEach, expect, it } from "vitest";
import { Store } from "../server/store";
import { createApp } from "../server/app";
import { setGmail } from "../server/outreach/gmail";
import { setTxt } from "../server/outreach/health";
import { callOutreachTool } from "../server/outreach/tools";
import { tick, watch } from "../server/outreach/engine";
import { DAY } from "../server/outreach/service";
import { inject } from "./inject";

// Mailbox and domain health, with Gmail and DNS replaced by stand-ins.
let store: Store, w: string, api: (url: string, body?: unknown, method?: string) => Promise<any>;
let dns: Record<string, string[] | "timeout">, sent: string[], bounces: { id: string; to: string; subject: string }[], lookups: number;
const box = async (id = "gm1") => (await api("/api/outreach")).data.mailboxes.find((m: any) => m.apiId === id);
const connect = (id: string, email: string) => {
  store.put(w, "apis", { id, name: email, channel: { provider: "gmail", account: email } });
  store.secret(w, id, "token");
};
// Emails already sent, `ago` milliseconds before now; the first `bounced` of them bounced.
let made = 0;
function history(mailbox: string, n: number, bounced: number, ago = 3600_000) {
  for (let i = 0; i < n; i++) {
    const at = Date.now() - ago;
    const id = Number(store.db.prepare("INSERT INTO ob_messages(workspace,campaign_id,enrollment_id,step,mailbox,to_email,subject,body,status,token,scheduled_at,sent_at,created_at) VALUES(?,99,?,1,?,?,'s','b','sent',?,?,?,?)").run(w, 1000 + ++made, mailbox, `p${made}@x.example`, `tok${made}`, at, at, at).lastInsertRowid);
    if (i < bounced) store.db.prepare("INSERT INTO ob_events(workspace,message_id,type,at) VALUES(?,?,'bounce',?)").run(w, id, at);
  }
}
async function campaign(mailboxes: string[], leads: number, name = "C") {
  const list = (await api("/api/outreach/lists", { name })).data.id;
  await api("/api/outreach/leads/import", { listId: list, rows: Array.from({ length: leads }, (_, i) => ({ email: `${name}${i}@lead.example`.toLowerCase() })) });
  const id = (await api("/api/outreach/campaigns", { name })).data.id;
  await api(`/api/outreach/campaigns/${id}`, { settings: { mailboxes, review: false, dailyLimit: 500, window: { start: "00:00", end: "23:59", days: [0, 1, 2, 3, 4, 5, 6], tz: "UTC" } }, steps: [{ mode: "template", subject: "Hi", body: "Hello" }] }, "PUT");
  await api(`/api/outreach/campaigns/${id}/enroll`, { lists: [list] });
  expect((await api(`/api/outreach/campaigns/${id}/status`, { status: "active" })).data.status).toBe("active");
}
const passes = async (n: number, from = 0) => {
  for (let i = 0; i < n; i++) await tick(store, Date.now() + (from + i) * 10 * 60_000);
};
beforeEach(async () => {
  store = new Store(":memory:");
  const { app } = createApp(store);
  dns = {};
  sent = [];
  bounces = [];
  lookups = 0;
  setTxt(async (name) => {
    lookups++;
    const r = dns[name];
    if (r === "timeout") throw Object.assign(new Error("timeout"), { code: "ETIMEOUT" });
    if (!r) throw Object.assign(new Error("none"), { code: "ENOTFOUND" });
    return r.map((x) => [x.slice(0, 20), x.slice(20)]); // long records arrive in parts
  });
  setGmail(async (_s, _w, apiId, path) => {
    if (path === "/messages/send") return sent.push(apiId), { ok: true, status: 200, json: { id: `g${sent.length}`, threadId: `t${sent.length}` } };
    const id = /^\/messages\/([^?]+)\?format=metadata/.exec(path)?.[1];
    const b = bounces.find((x) => x.id === id);
    if (id) return { ok: true, status: 200, json: { id, payload: { headers: b ? [{ name: "From", value: "mailer-daemon@googlemail.com" }, { name: "Subject", value: b.subject }, { name: "X-Failed-Recipients", value: b.to }] : [] } } };
    return { ok: true, status: 200, json: { messages: path.includes("mailer-daemon") ? bounces.map((x) => ({ id: x.id, threadId: "none" })) : [] } };
  });
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "Ann", email: "ann@example.invalid", password: "Correct-horse-ship-2026" } });
  const Cookie = String(r.headers["set-cookie"]).split(";")[0];
  api = (url, body, method = body !== undefined ? "POST" : "GET") => inject(app, { url, body, method, headers: { Cookie } });
  w = (await api("/api/state")).data.identity.workspace;
  connect("gm1", "ann@acme.example");
});
afterEach(() => {
  setGmail(null);
  setTxt(null);
});

it("reads a domain's SPF, DKIM and DMARC, and says how to fix what is missing", async () => {
  const domain = async (again = true) => (await (again ? api("/api/outreach/health/check", {}) : api("/api/outreach/health"))).data.domains[0];
  const fresh = () => store.db.exec("DELETE FROM ob_domains");
  let d = await domain();
  expect([d.status, d.checks.map((c: any) => c.ok)]).toEqual(["attention", [false, false, false]]);
  expect(d.checks[0].record).toEqual({ name: "acme.example", value: "v=spf1 include:_spf.google.com ~all" });
  expect(d.notes[0].short).toBe("SPF needs setup");
  // Kept for a day, so opening the page doesn't look them up each time.
  const before = lookups;
  await domain(false);
  expect(lookups).toBe(before);
  fresh();
  dns = { "acme.example": ["other=1", "v=spf1 include:mail.acme.example ~all"], "mail.acme.example": ["v=spf1 include:_spf.google.com ~all"], "google._domainkey.acme.example": ["v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0"], "_dmarc.acme.example": ["v=DMARC1; p=quarantine"] };
  d = await domain();
  expect([d.status, d.checks.map((c: any) => c.ok), d.checks[2].found]).toEqual(["new", [true, true, true], "Policy: quarantine."]);
  fresh();
  dns = { ...dns, "acme.example": ["v=spf1 -all", "v=spf1 include:_spf.google.com ~all"], "google._domainkey.acme.example": ["v=DKIM1; p="], "_dmarc.acme.example": "timeout" };
  d = await domain();
  // A lookup that failed isn't reported as missing.
  expect(d.checks.map((c: any) => c.ok)).toEqual([false, false, null]);
});

it("leaves gmail.com's records to Google", async () => {
  connect("gm1", "ann@gmail.com");
  expect((await api("/api/outreach/health")).data.domains).toEqual([expect.objectContaining({ domain: "gmail.com", managed: true, checks: [], status: "new" })]);
  expect(lookups).toBe(0);
});

it("starts a new mailbox at 5 a day, adds 2 each day it sends, and lets an admin turn that off", async () => {
  expect(await box()).toMatchObject({ todayLimit: 5, dailyLimit: 30, sentToday: 0 });
  await campaign(["gm1"], 12);
  await passes(8);
  expect(sent).toHaveLength(5);
  history("gm1", 1, 0, 2 * DAY);
  history("gm1", 2, 0, 3 * DAY);
  expect((await box()).todayLimit).toBe(9);
  for (let d = 4; d < 30; d++) history("gm1", 1, 0, d * DAY);
  expect((await box()).todayLimit).toBe(30);
  store.db.exec("DELETE FROM ob_messages WHERE campaign_id=99");
  await api("/api/outreach/mailboxes/gm1", { gradual: false }, "PUT");
  expect((await box()).todayLimit).toBe(30);
  await passes(3, 10);
  expect(sent).toHaveLength(8);
});

it("pauses a mailbox whose emails bounce, tells why, and sends again only after it is resumed", async () => {
  await api("/api/outreach/mailboxes/gm1", { gradual: false }, "PUT");
  history("gm1", 18, 1);
  await watch(store, Date.now(), true);
  expect((await box()).pausedAt).toBeNull(); // too few to judge
  history("gm1", 2, 0);
  await watch(store, Date.now(), true);
  expect(await box()).toMatchObject({ pausedAt: expect.any(Number), pauseReason: "1 of the last 20 emails bounced (5%)." });
  expect((await api("/api/outreach/health")).data.mailboxes[0]).toMatchObject({ status: "risk", bounceRate7: 5, notes: expect.arrayContaining([expect.objectContaining({ text: "Paused: 1 of the last 20 emails bounced (5%)." })]) });
  await campaign(["gm1"], 2);
  await passes(3);
  expect(sent).toHaveLength(0);
  // Saving its settings doesn't resume it, and an agent can't.
  await api("/api/outreach/mailboxes/gm1", { bounceLimit: 20 }, "PUT");
  const agent = { user: "ann@example.invalid", email: "ann@example.invalid", workspace: w, permissions: ["call", "configure"], demo: false } as any;
  await callOutreachTool(store, agent, "orbytlink__outreach", { action: "update_mailbox", mailbox: "gm1", resume: true, bounceLimit: 5 });
  expect((await box()).pausedAt).not.toBeNull();
  expect(JSON.parse(((await callOutreachTool(store, agent, "orbytlink__outreach", { action: "health" })) as any).content[0].text).mailboxes[0].status).toBe("risk");
  expect((await api("/api/outreach/mailboxes/gm1/resume", {})).data.pausedAt).toBeNull();
  // The bounces from before don't pause it again.
  await watch(store, Date.now(), true);
  expect((await box()).pausedAt).toBeNull();
  await passes(2, 5);
  expect(sent).toHaveLength(2);
});

it("doesn't count an email that is only delayed as a bounce", async () => {
  await campaign(["gm1"], 1);
  await tick(store);
  const to = "c0@lead.example";
  bounces = [{ id: "d1", to, subject: "Delivery Status Notification (Delay)" }];
  await watch(store, Date.now(), true);
  expect((await api("/api/outreach/inbox?type=bounce")).data.events).toHaveLength(0);
  bounces.push({ id: "b1", to, subject: "Delivery Status Notification (Failure)" });
  await watch(store, Date.now(), true);
  expect((await api("/api/outreach/inbox?type=bounce")).data.events).toHaveLength(1);
});

it("doesn't let a paused mailbox's long queue hold up another mailbox", async () => {
  connect("gm2", "bo@beta.example");
  const now = Date.now();
  await campaign(["gm1"], 1, "slow");
  const c = (store.db.prepare("SELECT id FROM ob_campaigns").get() as any).id;
  for (let i = 0; i < 600; i++) store.db.prepare("INSERT INTO ob_messages(workspace,campaign_id,enrollment_id,step,mailbox,to_email,subject,body,status,token,scheduled_at,created_at) VALUES(?,?,?,1,'gm1','q@x.example','s','b','queued',?,?,?)").run(w, c, 5000 + i, `q${i}`, now - DAY, now);
  store.db.prepare("INSERT INTO ob_mailboxes(workspace,api_id,email,paused_at) VALUES(?,'gm1','ann@acme.example',?)").run(w, now);
  await campaign(["gm2"], 1, "other");
  await passes(1);
  expect(sent).toEqual(["gm2"]);
});

it("shows how each week's emails did", async () => {
  history("gm1", 4, 1);
  expect((await api("/api/outreach/health")).data.weeks[0]).toMatchObject({ sent: 4, bounced: 1, bounceRate: 25 });
});
