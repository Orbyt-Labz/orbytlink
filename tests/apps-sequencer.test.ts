// The email sequencer, which is only a manifest (server/apps/templates/email-sequencer.json), run
// end to end by the generic app runtime on real DBOS durable workflows. Needs Postgres: set
// DBOS_TEST_DATABASE_URL (a server URL; each run makes and drops its own database), e.g.
//   docker run -d -e POSTGRES_PASSWORD=dbos -p 127.0.0.1:55432:5432 postgres:17-alpine
//   DBOS_TEST_DATABASE_URL=postgresql://postgres:dbos@127.0.0.1:55432/postgres npx vitest run tests/apps-sequencer.test.ts
// Without it, this file is skipped. A "day" is one second here, so delays take seconds.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DBOS } from "@dbos-inc/dbos-sdk";
import pg from "pg";
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import { startDurable, stopDurable } from "../server/durable";
import { configureApps, rowWorkflowResult, runAppWorkflow } from "../server/apps/runtime";
import { MailAuthError, MailRejected, type Mailer, type OutgoingMail, type SentMail, type ThreadState } from "../server/apps/gmail";
import { appTools } from "../server/apps/tools";
import { API_CALL, setPrice } from "../server/catalog";
import { addBalance } from "../server/ai";
import { inject } from "./inject";
import { mcpClient } from "./mcp-client";

const SERVER = process.env.DBOS_TEST_DATABASE_URL;
const DAY = 1000;

type Failure = "busy" | "reject" | "auth" | "lost";
// A Gmail stand-in. Like Gmail, it keeps the Message-ID a send asked for (requested), so
// findSent can find it, and answers with a Message-ID of its own, which follow-ups must quote.
export class FakeMail implements Mailer {
  sent: (OutgoingMail & SentMail & { requested: string; at: number })[] = [];
  threads = new Map<string, ThreadState>();
  failures = new Map<string, Failure[]>(); // by recipient, consumed in order
  async send(m: OutgoingMail): Promise<SentMail> {
    const f = this.failures.get(m.to)?.shift();
    if (f === "busy") throw new Error("Gmail is busy (429)");
    if (f === "reject") throw new MailRejected("Gmail rejected the message (400): Invalid To header");
    if (f === "auth") throw new MailAuthError("Gmail refused access (401). Reconnect Gmail.");
    const prior = this.sent.find((s) => s.to === m.to);
    const out = { providerId: `m${this.sent.length + 1}`, threadId: m.threadId ?? prior?.threadId ?? `t-${m.to}`, messageId: `<gmail-${this.sent.length + 1}@mail.gmail.com>` };
    this.sent.push({ ...m, ...out, requested: m.messageId, at: Date.now() });
    // The email went out, then the connection dropped before we heard back.
    if (f === "lost") throw new Error("socket hang up");
    return out;
  }
  async findSent(messageId: string) {
    const s = this.sent.find((x) => x.requested === messageId);
    return s ? { providerId: s.providerId, threadId: s.threadId, messageId: s.messageId } : undefined;
  }
  async thread(threadId: string) {
    return this.threads.get(threadId) ?? { replied: false, bounced: false, autoReplies: 0 };
  }
  to(email: string) {
    return this.sent.filter((s) => s.to === email);
  }
}

let app: Express, store: Store, cookie: string, mail: FakeMail, clock: number | undefined, gmailId: string;
const api = async (url: string, body?: unknown, method = body ? "POST" : "GET", headers: Record<string, string> = { Cookie: cookie }) =>
  inject(app, { url, method, headers, body });
async function until<T>(read: () => T | Promise<T>, ok: (v: T) => boolean, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`Timed out; last value: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const detail = async (id: string) => (await api(`/api/apps/${id}`)).data;
const contact = async (seq: string, email: string) => (await detail(seq)).tables.contacts.find((c: any) => c.email === email);
const statusOf = (seq: string, email: string) => contact(seq, email).then((c) => c?.status);
const waitStatus = (seq: string, email: string, status: string, ms?: number) => until(() => contact(seq, email), (c) => c?.status === status, ms);
const addContacts = (id: string, rows: unknown[]) => api(`/api/apps/${id}/rows/contacts`, { rows });
async function makeSequence(over: Record<string, unknown> = {}, contacts: Record<string, unknown>[] = [{ email: "ada@example.com", name: "Ada Lovelace" }], name = "Intro") {
  const seq = await api("/api/apps", {
    app: "email-sequencer",
    name,
    settings: {
      connection: gmailId,
      steps: [
        { subject: "Hi {{first_name}}", body: "Hello {{first_name}}, about {{company}}.", delayDays: 0 },
        { body: "Following up, {{first_name}}.", delayDays: 1 },
      ],
      finalWaitDays: 0.3,
      ...over,
    },
  });
  expect(seq.status, JSON.stringify(seq.data)).toBe(200);
  if (contacts.length) expect((await addContacts(seq.data.id, contacts)).status).toBe(200);
  return seq.data.id as string;
}
const start = (id: string) => api(`/api/apps/${id}/start`, {});
const checkReplies = async (id: string) => (await runAppWorkflow(id, "check_replies")).result;

describe.skipIf(!SERVER)("the email sequencer manifest on DBOS", () => {
  const dbName = `orbytlink_apps_test_${process.pid}_${Date.now()}`;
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
    store = new Store(":memory:");
    ({ app } = createApp(store));
    mail = new FakeMail();
    clock = undefined;
    configureApps({ store, mailer: () => mail, dayMs: DAY, holdMs: 250, retrySeconds: 0.05, now: () => clock ?? Date.now() });
    const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "Owner", email: `owner${Date.now()}@example.invalid`, password: "Correct-horse-ship-2026" } });
    cookie = String(r.headers["set-cookie"]).split(";")[0];
    const conn = await api("/api/connections", {
      name: "Gmail",
      kind: "mcp",
      endpoint: "https://gmailmcp.googleapis.com/mcp/v1",
      auth: "oauth",
      oauth: { mode: "manual", clientId: "client", authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token", scopes: ["https://www.googleapis.com/auth/gmail.send"] },
    });
    expect(conn.status, JSON.stringify(conn.data)).toBe(200);
    gmailId = conn.data.id;
  });
  // Workflows from one test never run on into the next.
  afterEach(async () => {
    for (const w of await DBOS.listWorkflows({ status: ["PENDING", "ENQUEUED"] })) await DBOS.cancelWorkflow(w.workflowID);
  });

  it("sends every email in order, personalised and threaded, waits between them, then finishes", async () => {
    const id = await makeSequence({}, [
      { email: "ada@example.com", name: "Ada Lovelace", fields: { company: "Analytical Engines" } },
      { email: "linus@example.com", name: "Linus", fields: { company: "Kernel Co" } },
    ]);
    expect((await start(id)).data.status).toBe("active");
    await waitStatus(id, "ada@example.com", "done");
    await waitStatus(id, "linus@example.com", "done");
    const [first, second] = mail.to("ada@example.com");
    expect(mail.to("ada@example.com")).toHaveLength(2);
    expect(first).toMatchObject({ subject: "Hi Ada", text: "Hello Ada, about Analytical Engines.", toName: "Ada Lovelace" });
    expect(first.inReplyTo).toBeUndefined();
    expect(first.unsubscribeUrl).toMatch(/\/l\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{32}$/);
    // The follow-up answers the first email in its thread, with the Message-ID Gmail gave it.
    expect(second).toMatchObject({ subject: "Re: Hi Ada", text: "Following up, Ada.", threadId: first.threadId, inReplyTo: first.messageId });
    expect(second.at - first.at).toBeGreaterThanOrEqual(DAY - 50);
    expect(mail.to("linus@example.com")[0].text).toBe("Hello Linus, about Kernel Co.");
    // The status changes a step before the "done" event is logged: wait for both workflows to end.
    const contacts = (await detail(id)).tables.contacts as any[];
    for (const c of contacts) expect(await rowWorkflowResult(id, "contact", c.id)).toBe("done");
    const d = await detail(id);
    expect(d.emailsSent).toBe(4);
    expect(d.counts.contacts).toEqual({ done: 2 });
    const ada = d.tables.contacts.find((c: any) => c.email === "ada@example.com");
    expect(ada).toMatchObject({ status: "done", step: 2 });
    expect(d.events.map((e: any) => e.kind)).toEqual(expect.arrayContaining(["sent", "done"]));
  });

  it("stops for a contact who replies, as soon as the reply check finds it", async () => {
    const id = await makeSequence({ steps: [{ subject: "Hi", body: "One", delayDays: 0 }, { body: "Two", delayDays: 5 }] });
    await start(id);
    const c = await until(() => contact(id, "ada@example.com"), (x) => x?.step === 1);
    mail.threads.set(mail.to("ada@example.com")[0].threadId, { replied: true, bounced: false, autoReplies: 0 });
    expect(await checkReplies(id)).toEqual({ checked: 1, found: 1 });
    await waitStatus(id, "ada@example.com", "replied", 3000);
    expect(await rowWorkflowResult(id, "contact", c.id)).toBe("replied");
    expect(mail.to("ada@example.com")).toHaveLength(1);
    expect(await checkReplies(id)).toEqual({ checked: 0, found: 0 });
  });

  it("also notices a reply right before the next email when no check has run", async () => {
    const id = await makeSequence({ steps: [{ subject: "Hi", body: "One", delayDays: 0 }, { body: "Two", delayDays: 0.5 }] });
    await start(id);
    await until(() => mail.to("ada@example.com").length, (n) => n === 1);
    mail.threads.set(mail.to("ada@example.com")[0].threadId, { replied: true, bounced: false, autoReplies: 0 });
    await waitStatus(id, "ada@example.com", "replied");
    expect(mail.to("ada@example.com")).toHaveLength(1);
  });

  it("carries on past auto-replies, and stops and suppresses on a bounce", async () => {
    const id = await makeSequence({ steps: [{ subject: "Hi", body: "One", delayDays: 0 }, { body: "Two", delayDays: 0.4 }] }, [{ email: "ooo@example.com" }, { email: "gone@example.com" }]);
    await start(id);
    await until(() => mail.sent.length, (n) => n === 2);
    mail.threads.set(mail.to("ooo@example.com")[0].threadId, { replied: false, bounced: false, autoReplies: 1 });
    mail.threads.set(mail.to("gone@example.com")[0].threadId, { replied: false, bounced: true, autoReplies: 0 });
    await checkReplies(id);
    await waitStatus(id, "gone@example.com", "bounced");
    await waitStatus(id, "ooo@example.com", "done");
    expect(mail.to("ooo@example.com")).toHaveLength(2);
    expect(mail.to("gone@example.com")).toHaveLength(1);
    // A bounced address isn't added to another sequence of the workspace.
    const other = await makeSequence({}, [], "Other");
    expect((await addContacts(other, [{ email: "gone@example.com" }])).data).toEqual({ added: 0, ids: [], skipped: [{ email: "gone@example.com", reason: "bounced" }] });
  });

  it("unsubscribes from the link in the email, with a confirm step and one-click", async () => {
    const id = await makeSequence({ steps: [{ subject: "Hi", body: "One", delayDays: 0 }, { body: "Two", delayDays: 5 }] }, [{ email: "ada@example.com" }, { email: "bob@example.com" }]);
    await start(id);
    await until(() => mail.sent.length, (n) => n === 2);
    const link = new URL(mail.to("ada@example.com")[0].unsubscribeUrl!);
    // Opening the link (as a mail scanner would) changes nothing.
    const page = await inject(app, { url: link.pathname });
    expect(page.status).toBe(200);
    expect(page.text).toContain('<form method="post">');
    expect(page.text).toContain("Stop getting these emails?");
    expect(await statusOf(id, "ada@example.com")).toBe("active");
    expect((await inject(app, { url: link.pathname, method: "POST", body: "" })).text).toContain("You&#39;re unsubscribed");
    await waitStatus(id, "ada@example.com", "unsubscribed");
    expect((await inject(app, { url: link.pathname })).text).not.toContain("<form");
    // One-click from a mail provider: a POST with no Origin and the RFC 8058 body.
    const bob = new URL(mail.to("bob@example.com")[0].unsubscribeUrl!);
    const oneClick = await inject(app, { url: bob.pathname, method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
    expect(oneClick.status).toBe(200);
    await waitStatus(id, "bob@example.com", "unsubscribed");
    // A forged or altered token is refused.
    expect((await inject(app, { url: "/l/not-a-real-token-at-all-xx" })).status).toBe(404);
    expect((await inject(app, { url: link.pathname.slice(0, -1) + (link.pathname.endsWith("A") ? "B" : "A") })).status).toBe(404);
    const other = await makeSequence({}, [], "Other");
    expect((await addContacts(other, [{ email: "ADA@example.com" }])).data.skipped).toEqual([{ email: "ada@example.com", reason: "unsubscribed" }]);
    expect(mail.sent).toHaveLength(2);
  });

  it("holds emails while paused and goes on when resumed", async () => {
    const id = await makeSequence({ steps: [{ subject: "Hi", body: "One", delayDays: 0 }, { body: "Two", delayDays: 0.3 }] });
    await start(id);
    await until(() => mail.sent.length, (n) => n === 1);
    expect((await api(`/api/apps/${id}/pause`, {})).data.status).toBe("paused");
    expect((await api(`/api/apps/${id}/pause`, {})).status).toBe(409);
    await sleep(900);
    expect(mail.sent).toHaveLength(1);
    expect(await statusOf(id, "ada@example.com")).toBe("active");
    expect((await start(id)).data.status).toBe("active");
    await waitStatus(id, "ada@example.com", "done");
    expect(mail.sent.map((m) => m.text)).toEqual(["One", "Two"]);
  });

  it("stops one contact on request; a contact not yet started stops at once", async () => {
    const id = await makeSequence({ steps: [{ subject: "Hi", body: "One", delayDays: 0 }, { body: "Two", delayDays: 5 }] });
    await start(id);
    const c = await until(() => contact(id, "ada@example.com"), (x) => x?.step === 1);
    expect((await api(`/api/apps/${id}/rows/contacts/${c.id}/stop`, {})).data).toEqual({ result: "stopping" });
    await waitStatus(id, "ada@example.com", "stopped");
    expect(await rowWorkflowResult(id, "contact", c.id)).toBe("stopped");
    const draft = await makeSequence({}, [{ email: "zed@example.com" }], "Draft");
    const z = await contact(draft, "zed@example.com");
    expect((await api(`/api/apps/${draft}/rows/contacts/${z.id}/stop`, {})).data).toEqual({ result: "stopped" });
    expect((await api(`/api/apps/${draft}/rows/contacts/${z.id}/stop`, {})).data).toEqual({ result: "stopped" });
    expect((await api(`/api/apps/${draft}/rows/contacts/${z.id}/explode`, {})).status).toBe(404);
    expect(mail.sent).toHaveLength(1);
  });

  it("keeps to the daily cap and sends the rest the next day", async () => {
    clock = Date.UTC(2026, 11, 4, 10);
    const id = await makeSequence({ dailyCap: 2, steps: [{ subject: "Hi", body: "One", delayDays: 0 }], finalWaitDays: 0 }, ["a", "b", "c", "d"].map((n) => ({ email: `${n}@example.com` })));
    await start(id);
    await until(() => mail.sent.length, (n) => n === 2);
    await sleep(700);
    expect(mail.sent).toHaveLength(2);
    clock += 86_400_000;
    await until(() => mail.sent.length, (n) => n === 4);
    for (const n of ["a", "b", "c", "d"]) await waitStatus(id, `${n}@example.com`, "done");
    expect(store.db.prepare("SELECT period, COUNT(*) AS n FROM app_quota WHERE app_id=? GROUP BY period ORDER BY period").all(id)).toEqual([
      { period: "2026-12-04", n: 2 },
      { period: "2026-12-05", n: 2 },
    ]);
  });

  it("never sends twice when the connection drops after an email went out", async () => {
    mail.failures.set("ada@example.com", ["lost"]);
    const id = await makeSequence({ steps: [{ subject: "Hi", body: "One", delayDays: 0 }], finalWaitDays: 0 });
    await start(id);
    await waitStatus(id, "ada@example.com", "done");
    expect(mail.to("ada@example.com")).toHaveLength(1);
    expect((await detail(id)).emailsSent).toBe(1);
  });

  it("retries a busy Gmail, and fails only the contact Gmail rejects", async () => {
    mail.failures.set("ada@example.com", ["busy", "busy"]);
    mail.failures.set("bad@example.com", ["reject"]);
    const id = await makeSequence({ steps: [{ subject: "Hi", body: "One", delayDays: 0 }], finalWaitDays: 0 }, [{ email: "ada@example.com" }, { email: "bad@example.com" }]);
    await start(id);
    await waitStatus(id, "ada@example.com", "done");
    const bad = await waitStatus(id, "bad@example.com", "failed");
    expect(bad.note).toContain("Invalid To header");
    expect(mail.to("ada@example.com")).toHaveLength(1);
    expect(mail.to("bad@example.com")).toHaveLength(0);
  });

  it("holds while Gmail is disconnected, says why, and sends once it works again", async () => {
    mail.failures.set("ada@example.com", ["auth"]);
    const id = await makeSequence({ steps: [{ subject: "Hi", body: "One", delayDays: 0 }], finalWaitDays: 0 });
    await start(id);
    await until(() => detail(id), (d) => /Reconnect Gmail/.test(d.holdReason || ""));
    await waitStatus(id, "ada@example.com", "done");
    expect((await detail(id)).holdReason).toBeNull();
    expect(mail.sent).toHaveLength(1);
  });

  it("charges each email to the workspace's credit and waits when credit runs out", async () => {
    setPrice(store, API_CALL, { input: 0.01 });
    const id = await makeSequence({ steps: [{ subject: "Hi", body: "One", delayDays: 0 }], finalWaitDays: 0 });
    const w = store.db.prepare("SELECT workspace FROM apps WHERE id=?").get(id) as { workspace: string };
    await start(id);
    await until(() => detail(id), (d) => /credit/i.test(d.holdReason || ""));
    expect(mail.sent).toHaveLength(0);
    addBalance(store, w.workspace, 1_000_000);
    await waitStatus(id, "ada@example.com", "done");
    expect(mail.sent).toHaveLength(1);
    expect(store.db.prepare("SELECT item_id, charged_micro, via FROM usage_calls").all()).toEqual([{ item_id: API_CALL, charged_micro: 10_000, via: "workflow" }]);
    expect((await api("/api/ai")).data.balance).toBe(990_000);
  });

  it("survives a restart: a waiting sequence resumes and nothing is sent twice", async () => {
    const id = await makeSequence({ steps: [{ subject: "Hi", body: "One", delayDays: 0 }, { body: "Two", delayDays: 1.5 }] });
    await start(id);
    await until(() => mail.sent.length, (n) => n === 1);
    await stopDurable();
    // While the engine is down, apps can't start.
    const other = await makeSequence({}, [{ email: "x@example.com" }], "Other");
    expect((await start(other)).status).toBe(503);
    await sleep(500);
    await startDurable(systemUrl);
    await waitStatus(id, "ada@example.com", "done", 15_000);
    expect(mail.to("ada@example.com").map((m) => m.text)).toEqual(["One", "Two"]);
  }, 30_000);

  it("starts contacts added to a running sequence straight away", async () => {
    const id = await makeSequence({ steps: [{ subject: "Hi", body: "One", delayDays: 0 }], finalWaitDays: 0 });
    await start(id);
    await waitStatus(id, "ada@example.com", "done");
    const added = await addContacts(id, [{ email: "new@example.com", name: "New" }, { email: "ada@example.com" }]);
    expect(added.data).toMatchObject({ added: 1, skipped: [{ email: "ada@example.com", reason: "already in this sequence" }] });
    await waitStatus(id, "new@example.com", "done");
    expect(mail.sent.map((m) => m.to)).toEqual(["ada@example.com", "new@example.com"]);
  });

  it("stops every contact when the sequence is archived", async () => {
    const id = await makeSequence({ steps: [{ subject: "Hi", body: "One", delayDays: 0 }, { body: "Two", delayDays: 5 }] });
    await start(id);
    const c = await until(() => contact(id, "ada@example.com"), (x) => x?.step === 1);
    expect((await api(`/api/apps/${id}`, undefined, "DELETE")).data).toEqual({ ok: true });
    expect(await rowWorkflowResult(id, "contact", c.id)).toBe("stopped");
    const row = store.db.prepare("SELECT data FROM app_rows WHERE id=?").get(c.id) as { data: string };
    expect(JSON.parse(row.data)).toMatchObject({ status: "stopped", note: "The sequence was archived" });
    expect(mail.sent).toHaveLength(1);
  });

  it("validates input and keeps apps to admins of their own workspace", async () => {
    const bad = await api("/api/apps", { app: "email-sequencer", name: "Xy", settings: { connection: gmailId, steps: [{ body: "no subject" }] } });
    expect(bad.status).toBe(400);
    expect(bad.data.error).toContain("steps.0.subject: The first email needs a subject");
    expect((await api("/api/apps", { app: "email-sequencer", name: "Xy", settings: { connection: gmailId, steps: [] } })).data.error).toContain("steps: at least 1 items");
    expect((await api("/api/apps", { app: "no-such-app", name: "Xy", settings: {} })).data.error).toContain("email-sequencer");
    const other = await api("/api/connections", { name: "Some API", kind: "api", endpoint: "https://api.example.com" });
    expect((await api("/api/apps", { app: "email-sequencer", name: "Xy", settings: { connection: other.data.id, steps: [{ subject: "s", body: "b" }] } })).data.error).toMatch(/Gmail connections/);
    const empty = await makeSequence({}, []);
    expect((await start(empty)).data.error).toBe("Add contacts before starting the sequence");
    expect((await addContacts(empty, [{ email: "not-an-email" }])).status).toBe(400);
    expect((await addContacts(empty, [{ email: "a@example.com", status: "done" }])).status).toBe(200);
    // A field only the workflow sets can't be given.
    expect(JSON.parse((store.db.prepare("SELECT data FROM app_rows WHERE uniq='a@example.com'").get() as { data: string }).data).status).toBe("pending");
    const warn = await addContacts(empty, [{ email: "nofields@example.com" }]);
    expect(warn.data.warning).toContain("company");
    // A gateway token can call tools but not configure: no app API.
    const token = (await api("/api/tokens", { name: "Agent", expiresInDays: 7 })).data.token as string;
    expect((await api("/api/apps", { app: "email-sequencer", name: "Yy", settings: {} }, "POST", { Authorization: `Bearer ${token}` })).status).toBe(403);
    expect((await inject(app, { url: "/api/apps" })).status).toBe(401);
    // Another workspace can't see or start it.
    const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "Other", email: `other${Date.now()}@example.invalid`, password: "Correct-horse-ship-2026" } });
    const otherCookie = String(r.headers["set-cookie"]).split(";")[0];
    expect((await api(`/api/apps/${empty}`, undefined, "GET", { Cookie: otherCookie })).status).toBe(404);
    expect((await api(`/api/apps/${empty}/start`, {}, "POST", { Cookie: otherCookie })).status).toBe(404);
    expect((await api("/api/apps", undefined, "GET", { Cookie: otherCookie })).data.apps).toEqual([]);
    // Archiving removes it from the list.
    expect((await api(`/api/apps/${empty}`, undefined, "DELETE")).data).toEqual({ ok: true });
    expect((await api("/api/apps")).data.apps.map((s: any) => s.id)).not.toContain(empty);
  });

  it("lets an admin's agent make, fill, start and open a sequence over MCP; members' agents don't see it", async () => {
    const token = (await api("/api/tokens", { name: "Agent", expiresInDays: 7 })).data.token as string;
    const client = await mcpClient(app, token);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["orbytlink__apps", "orbytlink__create_app", "orbytlink__save_app_manifest", "orbytlink__app_rows", "orbytlink__app_control", "orbytlink__app_command", "orbytlink__open_app"]));
    const text = (r: any) => r.content[0].text as string;
    expect(JSON.parse(text(await client.callTool({ name: "orbytlink__apps", arguments: {} })))).toEqual({ apps: [] });
    const bad = await client.callTool({ name: "orbytlink__create_app", arguments: { template: "email-sequencer", name: "Agent seq", settings: { connection: gmailId, steps: [{ body: "x" }] } } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain("steps.0.subject");
    const saved = JSON.parse(
      text(await client.callTool({ name: "orbytlink__create_app", arguments: { template: "email-sequencer", name: "Agent seq", settings: { connection: gmailId, steps: [{ subject: "Hello {{first_name}}", body: "Hi {{first_name}}" }], finalWaitDays: 0 } } })),
    );
    expect(saved).toMatchObject({ status: "draft", name: "Agent seq" });
    expect(JSON.parse(text(await client.callTool({ name: "orbytlink__app_rows", arguments: { app: saved.id, table: "contacts", rows: [{ email: "grace@example.com", name: "Grace Hopper" }] } })))).toMatchObject({ added: 1 });
    expect(JSON.parse(text(await client.callTool({ name: "orbytlink__app_control", arguments: { app: saved.id, action: "start" } })))).toMatchObject({ status: "active" });
    await waitStatus(saved.id, "grace@example.com", "done");
    expect(mail.sent[0]).toMatchObject({ to: "grace@example.com", subject: "Hello Grace", text: "Hi Grace" });
    const status = JSON.parse(text(await client.callTool({ name: "orbytlink__apps", arguments: { app: saved.id } })));
    expect(status).toMatchObject({ emailsSent: 1, tables: { contacts: [{ email: "grace@example.com", status: "done" }] } });
    // The app's page: the generic view, with the manifest's views filled in.
    const opened: any = await client.callTool({ name: "orbytlink__open_app", arguments: { app: saved.id } });
    expect(text(opened)).toContain("Agent seq (Email sequencer) is active");
    expect(opened.structuredContent.views.map((v: any) => v.type)).toEqual(["stats", "table", "log"]);
    const table = opened.structuredContent.views[1];
    expect(table).toMatchObject({ table: "contacts", columns: ["Email", "Name", "Status", "Emails sent", "Last sent", "Note"], commands: [{ name: "stop", label: "Stop" }] });
    expect(table.rows[0].cells.slice(0, 4)).toEqual(["grace@example.com", "Grace Hopper", "done", "1"]);
    expect(table.add.map((f: any) => f.name)).toEqual(["email", "name"]);
    const tool = (await client.listTools()).tools.find((t) => t.name === "orbytlink__open_app")!;
    expect((tool as any)._meta.ui.resourceUri).toBe("ui://orbytlink/app");
    const ui: any = await client.readResource({ uri: "ui://orbytlink/app" });
    expect(ui.contents[0].mimeType).toBe("text/html;profile=mcp-app");
    expect(ui.contents[0].text).toContain("orbytlink__app_command");
    expect(appTools(store, { workspace: "w", user: "u", permissions: ["read", "call"], demo: false })).toEqual([]);
    await client.close();
  });
});

it("is skipped without DBOS_TEST_DATABASE_URL, which the durable tests need", () => {
  if (!SERVER) console.warn("tests/apps-sequencer.test.ts: set DBOS_TEST_DATABASE_URL to run the durable app tests");
  expect(true).toBe(true);
});
