import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "../server/store";
import { createApp } from "../server/app";
import { setGmail } from "../server/outreach/gmail";
import { fill, inWindow, render, tick, watch } from "../server/outreach/engine";
import { DAY } from "../server/outreach/service";
import { inject } from "./inject";

// ── Outreach: campaigns sent from Gmail, with Gmail replaced by a stand-in ──
let store: Store, app: ReturnType<typeof createApp>["app"];
const as = (cookie: string) => (url: string, body?: unknown, method = body !== undefined ? "POST" : "GET") => inject(app, { url, body, method, headers: { Cookie: cookie } });
async function signUp(name: string, email: string) {
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name, email, password: "Correct-horse-ship-2026" } });
  return as(String(r.headers["set-cookie"]).split(";")[0]);
}

type Sent = { apiId: string; raw: string; threadId?: string };
let sent: Sent[], inbox: { id: string; threadId: string; from: string; subject: string; bounceFor?: string; auto?: boolean }[];
const decode = (raw: string) => {
  const text = Buffer.from(raw, "base64url").toString("utf8");
  // Bodies are base64 parts; decode them for the assertions.
  return text.replace(/\r\n\r\n([A-Za-z0-9+/=\r\n]+)\r\n--ol_/g, (_m, b: string) => `\r\n\r\n${Buffer.from(b.replace(/\r\n/g, ""), "base64").toString("utf8")}\r\n--ol_`);
};
beforeEach(() => {
  store = new Store(":memory:");
  app = createApp(store).app;
  sent = [];
  inbox = [];
  setGmail(async (_store, _w, apiId, path, init = {}) => {
    if (path === "/messages/send") {
      const body = init.body as { raw: string; threadId?: string };
      sent.push({ apiId, raw: decode(body.raw), threadId: body.threadId });
      return { ok: true, status: 200, json: { id: `g${sent.length}`, threadId: body.threadId || `t${sent.length}` } };
    }
    const meta = /^\/messages\/([^?]+)\?format=metadata/.exec(path);
    if (meta) {
      const id = meta[1];
      if (id.startsWith("g")) return { ok: true, status: 200, json: { id, payload: { headers: [{ name: "Message-ID", value: `<${id}@mail.gmail.com>` }] } } };
      const m = inbox.find((x) => x.id === id)!;
      const headers = [{ name: "From", value: m.from }, { name: "Subject", value: m.subject }];
      if (m.bounceFor) headers.push({ name: "X-Failed-Recipients", value: m.bounceFor });
      if (m.auto) headers.push({ name: "Auto-Submitted", value: "auto-replied" });
      return { ok: true, status: 200, json: { id, threadId: m.threadId, snippet: "Thanks, interested!", payload: { headers } } };
    }
    if (path.startsWith("/messages?")) {
      const q = decodeURIComponent(/q=([^&]*)/.exec(path)![1]);
      const list = q.includes("mailer-daemon") ? inbox.filter((m) => m.bounceFor) : inbox;
      return { ok: true, status: 200, json: { messages: list.map((m) => ({ id: m.id, threadId: m.threadId })) } };
    }
    return { ok: false, status: 404, json: {} };
  });
});
afterEach(() => setGmail(null));

async function setup(review = false) {
  const ann = await signUp("Ann", "ann@example.invalid");
  const w = (await ann("/api/state")).data.identity.workspace;
  // A Gmail account connected the usual way (Catalog → Gmail) is an API row with a channel.
  store.put(w, "apis", { id: "gm1", name: "ann@gmail.example", channel: { provider: "gmail", account: "ann@gmail.example" } });
  store.secret(w, "gm1", "token");
  const list = (await ann("/api/outreach/lists", { name: "Founders" })).data.id;
  const imported = await ann("/api/outreach/leads/import", {
    listId: list,
    rows: [
      { email: "Bo@Acme.example", first_name: "Bo", company: "Acme", city: "Pune" },
      { email: "cy@beta.example", first_name: "", company: "Beta" },
      { email: "not-an-email" },
    ],
  });
  expect(imported.data).toMatchObject({ added: 2, updated: 0, skipped: 1 });
  const id = (await ann("/api/outreach/campaigns", { name: "December" })).data.id;
  const saved = await ann(
    `/api/outreach/campaigns/${id}`,
    {
      settings: { mailboxes: ["gm1"], review, window: { start: "00:00", end: "23:59", days: [0, 1, 2, 3, 4, 5, 6], tz: "UTC" } },
      steps: [
        { mode: "template", subject: "Hello {{first_name|there}}", body: "Hi {{first_name|there}} in {{city|your city}}, see https://acme.example/x." },
        { mode: "template", subject: "", body: "Following up, {{first_name|there}}.", delay_days: 3 },
      ],
    },
    "PUT",
  );
  expect(saved.status).toBe(200);
  expect((await ann(`/api/outreach/campaigns/${id}/enroll`, { lists: [list] })).data).toEqual({ added: 2, skipped: 0 });
  return { ann, w, id, list };
}

describe("outreach", () => {
  it("fills templates, renders email, and keeps to the sending window", () => {
    expect(fill("Hi {{first_name|there}}, {{ city }}!", { first_name: "", fields: { city: "Pune" } })).toBe("Hi there, Pune!");
    const r = render("Hello\n\nSee https://a.example/x.", { signature: "Ann", unsubscribeUrl: "https://o.example/o/u/t", pixelUrl: "https://o.example/o/o/t.gif" });
    expect(r.text).toBe("Hello\n\nSee https://a.example/x.\n\nAnn\n\n--\nIf you'd rather not hear from me, unsubscribe here: https://o.example/o/u/t");
    expect(r.html).toContain('<a href="https://a.example/x">https://a.example/x</a>');
    expect(r.html).toContain('<img src="https://o.example/o/o/t.gif"');
    const monday9 = Date.UTC(2026, 11, 21, 3, 30); // 09:00 in Kolkata, a Monday
    expect(inWindow({ start: "09:00", end: "17:00", days: [1, 2, 3, 4, 5], tz: "Asia/Kolkata" }, monday9)).toBe(true);
    expect(inWindow({ start: "09:01", end: "17:00", days: [1], tz: "Asia/Kolkata" }, monday9)).toBe(false);
    expect(inWindow({ start: "09:00", end: "17:00", days: [0, 6], tz: "Asia/Kolkata" }, monday9)).toBe(false);
  });

  it("sends step 1, spaced per mailbox, then the follow-up in the same thread", async () => {
    const { ann, id } = await setup();
    // Not started: nothing happens.
    await tick(store);
    expect(sent).toEqual([]);
    expect((await ann(`/api/outreach/campaigns/${id}/status`, { status: "active" })).data.status).toBe("active");
    const t0 = Date.now();
    await tick(store, t0);
    // One email per mailbox per pass, then the mailbox waits its spacing.
    expect(sent).toHaveLength(1);
    await tick(store, t0 + 1000);
    expect(sent).toHaveLength(1);
    await tick(store, t0 + 10 * 60_000);
    expect(sent).toHaveLength(2);
    const bo = sent.find((s) => s.raw.includes("To: bo@acme.example"))!.raw;
    expect(bo).toContain("Subject: Hello Bo");
    expect(bo).toContain("Hi Bo in Pune, see https://acme.example/x.");
    expect(bo).toMatch(/List-Unsubscribe: <http:\/\/127\.0\.0\.1:3100\/o\/u\/[\w-]+>/);
    expect(bo).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
    expect(bo).toMatch(/\/o\/o\/[\w-]+\.gif/);
    expect(sent.find((s) => s.raw.includes("To: cy@beta.example"))!.raw).toContain("Subject: Hello there");
    // Three days later: the follow-up, a reply in the thread.
    await tick(store, t0 + 3 * DAY + 60 * 60_000);
    await tick(store, t0 + 3 * DAY + 2 * 60 * 60_000);
    expect(sent).toHaveLength(4);
    const follow = sent.find((s) => s.raw.includes("Following up, Bo."))!;
    expect(follow.raw).toContain("Subject: Re: Hello Bo");
    const boThread = (store.db.prepare("SELECT thread_id FROM ob_messages WHERE to_email='bo@acme.example' AND step=1").get() as any).thread_id;
    expect(boThread).toMatch(/^t\d$/);
    expect(follow.threadId).toBe(boThread);
    expect(follow.raw).toMatch(/In-Reply-To: <g\d@mail\.gmail\.com>/);
    const c = (await ann(`/api/outreach/campaigns/${id}`)).data;
    expect(c.stats).toMatchObject({ enrolled: 2, sent: 4, contacted: 2, active: 0 });
    expect(c.steps.map((s: any) => s.sent)).toEqual([2, 2]);
  });

  it("holds emails for review until approved, and lets them be edited", async () => {
    const { ann, id } = await setup(true);
    await ann(`/api/outreach/campaigns/${id}/status`, { status: "active" });
    await tick(store);
    expect(sent).toEqual([]);
    const drafts = (await ann("/api/outreach/messages?status=draft")).data.messages;
    expect(drafts.map((m: any) => m.to_email).sort()).toEqual(["bo@acme.example", "cy@beta.example"]);
    const bo = drafts.find((m: any) => m.to_email === "bo@acme.example");
    await ann(`/api/outreach/messages/${bo.id}`, { subject: "Edited", body: "Hand-written." }, "PUT");
    const cy = drafts.find((m: any) => m.to_email === "cy@beta.example");
    expect((await ann("/api/outreach/messages/review", { ids: [bo.id], action: "approve" })).data.changed).toBe(1);
    expect((await ann("/api/outreach/messages/review", { ids: [cy.id], action: "skip" })).data.changed).toBe(1);
    await tick(store);
    expect(sent).toHaveLength(1);
    expect(sent[0].raw).toContain("Subject: Edited");
    expect(sent[0].raw).toContain("Hand-written.");
    expect((await ann(`/api/outreach/campaigns/${id}`)).data.stats).toMatchObject({ sent: 1, active: 1, review: 0 });
  });

  it("stops a lead on a reply, ignores auto-replies, and suppresses bounces", async () => {
    const { ann, id } = await setup();
    await ann(`/api/outreach/campaigns/${id}/status`, { status: "active" });
    const t0 = Date.now();
    await tick(store, t0);
    await tick(store, t0 + 10 * 60_000);
    const thread = (to: string) => (store.db.prepare("SELECT thread_id FROM ob_messages WHERE to_email=?").get(to) as any).thread_id;
    inbox.push({ id: "r0", threadId: thread("bo@acme.example"), from: "Bo <bo@acme.example>", subject: "Automatic reply: Hello Bo", auto: true });
    inbox.push({ id: "r1", threadId: thread("bo@acme.example"), from: "Bo <bo@acme.example>", subject: "Re: Hello Bo" });
    inbox.push({ id: "b1", threadId: "other", from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", subject: "Delivery Status Notification", bounceFor: "cy@beta.example" });
    await watch(store, Date.now(), true);
    await watch(store, Date.now(), true);
    const replies = (await ann("/api/outreach/inbox?type=all")).data.events;
    expect(replies.map((e: any) => [e.type, e.email]).sort()).toEqual([["auto_reply", "bo@acme.example"], ["bounce", "cy@beta.example"], ["reply", "bo@acme.example"]]);
    const leads = (await ann(`/api/outreach/campaigns/${id}/leads`)).data.enrollments;
    expect(Object.fromEntries(leads.map((l: any) => [l.email, l.status]))).toEqual({ "bo@acme.example": "replied", "cy@beta.example": "bounced" });
    expect((await ann("/api/outreach/suppression")).data.entries).toEqual([expect.objectContaining({ value: "cy@beta.example", reason: "bounced" })]);
    // No follow-ups for either.
    await tick(store, t0 + 4 * DAY);
    expect(sent).toHaveLength(2);
  });

  it("unsubscribes in one click and counts opens", async () => {
    const { ann, id } = await setup();
    await ann(`/api/outreach/campaigns/${id}/status`, { status: "active" });
    await tick(store);
    const m = store.db.prepare("SELECT * FROM ob_messages WHERE status='sent'").get() as any;
    // An open right as the email arrives is the mail server, not the person.
    await inject(app, { url: `/o/o/${m.token}.gif` });
    store.db.prepare("UPDATE ob_messages SET sent_at=sent_at-60000 WHERE id=?").run(m.id);
    const pixel = await inject(app, { url: `/o/o/${m.token}.gif` });
    expect([pixel.status, pixel.headers["content-type"]]).toEqual([200, "image/gif"]);
    expect((store.db.prepare("SELECT opens, opened_at FROM ob_messages WHERE id=?").get(m.id) as any).opens).toBe(1);
    expect((await inject(app, { url: `/o/u/${m.token}` })).status).toBe(200);
    expect((await inject(app, { url: "/o/u/nope" })).status).toBe(404);
    // A mail app's one-click unsubscribe: a form POST from no origin.
    const un = await inject(app, { url: `/o/u/${m.token}`, method: "POST", body: "List-Unsubscribe=One-Click", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    expect([un.status, String(un.data)]).toEqual([200, expect.stringContaining("You're unsubscribed")]);
    const leads = (await ann(`/api/outreach/campaigns/${id}/leads`)).data.enrollments;
    expect(leads.find((l: any) => l.email === m.to_email).status).toBe("unsubscribed");
    expect((await ann("/api/outreach/inbox?type=unsubscribe")).data.events).toHaveLength(1);
    expect((await ann(`/api/outreach/campaigns/${id}`)).data.stats.opened).toBe(1);
  });

  it("lets members run campaigns but only admins manage mailboxes", async () => {
    const { ann } = await setup();
    const org = (await ann("/api/orgs", { name: "Acme" })).data.id;
    await ann("/api/workspaces/switch", { workspace: org });
    const invite = await ann("/api/org/invites", { role: "member" });
    const ben = await signUp("Ben", "ben@example.invalid");
    await ben("/api/invites/accept", { token: invite.data.token });
    await ben("/api/workspaces/switch", { workspace: org });
    const base = (await ben("/api/outreach")).data;
    expect(base).toMatchObject({ admin: false, leads: 0, mailboxes: [] });
    expect((await ben("/api/outreach/campaigns", { name: "Ben's" })).status).toBe(200);
    expect((await ben("/api/outreach/mailboxes/connect", {})).status).toBe(403);
    // Workspaces don't see each other's leads.
    expect((await ann("/api/outreach/leads")).data.total).toBe(0);
  });
});

// ── The same, driven by an agent through the one MCP tool ──
import { callOutreachTool, outreachTools } from "../server/outreach/tools";
describe("outreach MCP tool", () => {
  it("runs a campaign end to end through actions, with admin-only actions guarded", async () => {
    const ann = await signUp("Ann", "ann@example.invalid");
    const w = (await ann("/api/state")).data.identity.workspace;
    store.put(w, "apis", { id: "gm1", name: "ann@gmail.example", channel: { provider: "gmail", account: "ann@gmail.example" } });
    store.secret(w, "gm1", "token");
    const agent = { user: "ann@example.invalid", email: "ann@example.invalid", workspace: w, permissions: ["call"], demo: false } as any;
    expect(outreachTools(agent)).toHaveLength(1);
    const call = async (args: Record<string, unknown>, who = agent) => {
      const r: any = await callOutreachTool(store, who, "orbytlink__outreach", args);
      return { error: !!r.isError, data: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
    };
    expect(await callOutreachTool(store, agent, "orbytlink__doc_read", {})).toBeUndefined();
    expect((await call({ action: "nope" })).error).toBe(true);

    const imported = await call({ action: "import_leads", list: "Founders", rows: [{ email: "bo@acme.example", first_name: "Bo" }, { email: "bad" }] });
    expect(imported.data).toMatchObject({ added: 1, skipped: 1 });
    const created = await call({
      action: "create_campaign",
      name: "Agent run",
      settings: { mailboxes: ["gm1"], review: true, window: { start: "00:00", end: "23:59", days: [0, 1, 2, 3, 4, 5, 6], tz: "Asia/Kolkata" } },
      steps: [{ subject: "Hi {{first_name|there}}", body: "Hello {{first_name|there}}." }, { subject: "", body: "Following up.", delay_days: 2 }],
    });
    const id = created.data.id;
    expect(created.data.link).toContain(`/outreach#campaign=${id}`);
    expect(created.data.steps).toHaveLength(2);
    expect((await call({ action: "add_leads", campaign: id, lists: [imported.data.listId] })).data).toMatchObject({ added: 1 });
    expect((await call({ action: "start_campaign", campaign: id })).data.status).toBe("active");

    await call({ action: "send_now" });
    const drafts = (await call({ action: "list_emails", campaign: id, status: "draft" })).data.messages;
    expect(drafts).toHaveLength(1);
    expect(drafts[0].subject).toBe("Hi Bo");
    await call({ action: "edit_email", id: drafts[0].id, body: "Hello Bo, edited by the agent." });
    expect((await call({ action: "review_emails", ids: [drafts[0].id], decision: "approve" })).data.changed).toBe(1);
    await call({ action: "send_now" });
    expect(sent).toHaveLength(1);
    expect(sent[0].raw).toContain("edited by the agent");
    expect((await call({ action: "overview" })).data).toMatchObject({ active: 1, sent7: 1 });

    // Mailbox settings, un-suppressing and connecting are for admins only.
    expect((await call({ action: "update_mailbox", mailbox: "gm1", dailyLimit: 5 })).error).toBe(true);
    const owner = { ...agent, ownerCanConfigure: true };
    expect((await call({ action: "update_mailbox", mailbox: "gm1", dailyLimit: 5 }, owner)).data.dailyLimit).toBe(5);
    expect((await call({ action: "pause_campaign", campaign: id })).data.status).toBe("paused");
    expect((await call({ action: "get_campaign", campaign: 999 })).error).toBe(true);
  });
});
