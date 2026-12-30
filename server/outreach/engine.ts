// The outreach loop, every 30 seconds in the gateway:
//  1. prepare: write the next email for every lead that is due (a template filled in, or written by
//     AI), into the review queue or straight into the outbox;
//  2. send: at most one email per mailbox per pass, inside the campaign's sending window, its daily
//     limit and the mailbox's own limit and spacing; follow-ups go in the same Gmail thread;
//  3. watch: every 5 minutes each mailbox that sent is checked for replies and bounces; a reply or
//     a bounce takes the lead out of the campaign, and too many bounces pause the mailbox (health.ts).
import type { Store } from "../store.js";
import { generate } from "../ai.js";
import { defaultModel } from "../ai-media.js";
import { origin } from "../mcp-oauth.js";
import { personIn } from "../codeapps/runner.js";
import { pauseIfBouncing } from "./health.js";
import { headerOf, metadata, recent, sendMail } from "./gmail.js";
import { DAY, addEvent, cleanEmail, followPlans, mailboxRow, mailboxes, stepsOf, stopEnrollment, suppress, suppressed, token, type Campaign, type Settings, type Window, DEFAULT_SETTINGS } from "./service.js";

const SYNC_MS = 5 * 60_000;
const PREPARE_LIMIT = 60;
const AI_LIMIT = 8;

// ── Text ─────────────────────────────────────────────────────────────────────
export function fill(tpl: string, lead: Record<string, any>) {
  const values: Record<string, string> = { ...(lead.fields || {}), first_name: lead.first_name, last_name: lead.last_name, company: lead.company, title: lead.title, email: lead.email };
  return String(tpl || "").replace(/\{\{\s*([a-zA-Z0-9_]+)\s*(?:\|([^}]*))?\}\}/g, (_, k: string, fallback?: string) => {
    const v = String(values[k.toLowerCase()] ?? "").trim();
    return v || (fallback ?? "").trim();
  });
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const linkify = (s: string) => esc(s).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, (u) => `<a href="${u}">${u}</a>`);
const paragraphs = (t: string) => t.trim().split(/\n{2,}/).map((p) => `<p style="margin:0 0 12px">${linkify(p).replace(/\n/g, "<br>")}</p>`).join("");

export function render(body: string, opts: { signature?: string; unsubscribeUrl?: string; pixelUrl?: string }) {
  const sig = (opts.signature || "").trim();
  const text = [body.trim(), sig, opts.unsubscribeUrl ? `--\nIf you'd rather not hear from me, unsubscribe here: ${opts.unsubscribeUrl}` : ""].filter(Boolean).join("\n\n");
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#222">${paragraphs(body)}${sig ? paragraphs(sig) : ""}${
    opts.unsubscribeUrl ? `<p style="margin:16px 0 0;font-size:12px;color:#888">If you'd rather not hear from me, <a href="${esc(opts.unsubscribeUrl)}" style="color:#888">unsubscribe</a>.</p>` : ""
  }${opts.pixelUrl ? `<img src="${esc(opts.pixelUrl)}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">` : ""}</div>`;
  return { text, html };
}

// Is `t` inside the window, in the window's time zone?
export function inWindow(w: Window, t = Date.now()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: w.tz, hour12: false, weekday: "short", hour: "2-digit", minute: "2-digit" }).formatToParts(t).map((p) => [p.type, p.value]));
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday);
  const hm = `${String(Number(parts.hour) % 24).padStart(2, "0")}:${parts.minute}`;
  return w.days.includes(day) && hm >= w.start && hm < w.end;
}

// ── 1. Prepare ───────────────────────────────────────────────────────────────
const campaignOf = (r: any): Campaign => ({ ...r, settings: { ...DEFAULT_SETTINGS, ...JSON.parse(r.settings || "{}") } as Settings });

async function aiEmail(store: Store, c: Campaign, step: { position: number; body: string; subject: string }, lead: any, prior: { subject: string; body: string }[]) {
  const who = personIn(store, c.created_by, c.workspace);
  if (!who) throw new Error("The person who created this campaign is no longer in the workspace.");
  const model = c.settings.model || defaultModel(store, "text");
  if (!model) throw new Error("No AI model is available on this server.");
  const system = `You write cold outreach emails that read like a thoughtful person wrote them. Plain text, 50 to 110 words, no hype, no emojis, no placeholders or brackets, never invent facts about the recipient (use only what is given), one clear and easy call to action. No signature and no unsubscribe line: they are added. Answer with JSON only: {"subject": string, "body": string}.${
    step.position > 1 ? " This is a follow-up in the same thread: subject may be empty; add one new angle, don't just bump." : ""
  }`;
  const fields = Object.entries(lead.fields || {}).map(([k, v]) => `${k}: ${v}`).join("; ");
  const prompt = `About us and the goal:\n${c.settings.brief || "(no brief given)"}\n\nThis step's instructions:\n${fill(step.body, lead) || "(none)"}${
    step.subject ? `\nSuggested subject: ${fill(step.subject, lead)}` : ""
  }\n\nRecipient: ${[lead.first_name, lead.last_name].filter(Boolean).join(" ") || "(name unknown)"}${lead.title ? `, ${lead.title}` : ""}${lead.company ? ` at ${lead.company}` : ""}. Email: ${lead.email}.${fields ? ` Other details: ${fields}.` : ""}\n\nEmails already sent to them:\n${
    prior.map((p, n) => `${n + 1}. Subject: ${p.subject}\n${p.body}`).join("\n\n") || "(none)"
  }`;
  const out = await generate(store, who, { model, system, prompt, json: true, maxTokens: 700, temperature: 0.7 }, "console");
  let parsed: any;
  try {
    parsed = JSON.parse(out.text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new Error("The AI model didn't answer with an email.");
  }
  const body = String(parsed?.body || "").trim();
  if (!body) throw new Error("The AI model wrote an empty email.");
  return { subject: String(parsed?.subject || "").trim().slice(0, 300), body: body.slice(0, 20_000) };
}

export async function prepare(store: Store, now = Date.now()) {
  followPlans(store, now);
  // Leads whose next email is due (a day early when emails are reviewed first), without one waiting.
  const due = store.db
    .prepare(
      `SELECT e.*, c.settings, c.created_by, c.workspace cw, c.name cname FROM ob_enrollments e JOIN ob_campaigns c ON c.id=e.campaign_id
       WHERE e.status='active' AND c.status='active' AND c.paused_at IS NULL AND c.deleted_at IS NULL AND e.next_at IS NOT NULL
       AND e.next_at <= ? + CASE WHEN json_extract(c.settings,'$.review')=0 THEN 0 ELSE ${DAY} END
       AND NOT EXISTS (SELECT 1 FROM ob_messages m WHERE m.enrollment_id=e.id AND m.step=e.step AND m.status<>'skipped')
       ORDER BY e.next_at LIMIT ${PREPARE_LIMIT}`,
    )
    .all(now) as any[];
  let ai = 0;
  for (const e of due) {
    const c = campaignOf({ id: e.campaign_id, workspace: e.cw, name: e.cname, status: "active", settings: e.settings, created_by: e.created_by });
    const steps = stepsOf(store, c.id);
    const step = steps.find((s) => s.position === e.step);
    if (!step) {
      store.db.prepare("UPDATE ob_enrollments SET status='done', next_at=NULL, updated_at=? WHERE id=?").run(now, e.id);
      continue;
    }
    if (step.mode === "ai" && ai >= AI_LIMIT) continue;
    const lead = store.db.prepare("SELECT * FROM ob_leads WHERE id=?").get(e.lead_id) as any;
    if (!lead || lead.status !== "active" || suppressed(store, e.workspace, lead.email)) {
      stopEnrollment(store, e.id, lead?.status === "bounced" ? "bounced" : "unsubscribed");
      continue;
    }
    lead.fields = JSON.parse(lead.fields || "{}");
    // The mailbox stays the same for the whole sequence (one thread); the first is the least used.
    let mailbox = e.mailbox as string | null;
    if (!mailbox) {
      const usable = new Set(mailboxes(store, e.workspace).filter((m) => m.enabled && m.connected && !m.pausedAt).map((m) => m.apiId));
      const choices = c.settings.mailboxes.filter((m) => usable.has(m));
      if (!choices.length) continue;
      const load = (m: string) => Number((store.db.prepare("SELECT count(*) n FROM ob_enrollments WHERE mailbox=? AND status='active'").get(m) as any).n);
      mailbox = choices.sort((a, b) => load(a) - load(b))[0];
      store.db.prepare("UPDATE ob_enrollments SET mailbox=? WHERE id=?").run(mailbox, e.id);
    }
    const status = c.settings.review ? "draft" : "queued";
    const scheduled = Math.max(now, Number(e.next_at));
    const insert = (subject: string, body: string, st: string, error: string | null = null) =>
      store.db
        .prepare("INSERT INTO ob_messages(workspace,campaign_id,enrollment_id,step,mailbox,to_email,subject,body,status,error,token,scheduled_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(e.workspace, c.id, e.id, step.position, mailbox, lead.email, subject, body, st, error, token(), scheduled, now);
    try {
      let subject: string, body: string;
      if (step.mode === "ai") {
        ai++;
        const prior = store.db.prepare("SELECT subject, body FROM ob_messages WHERE enrollment_id=? AND status='sent' ORDER BY step").all(e.id) as any[];
        ({ subject, body } = await aiEmail(store, c, step, lead, prior));
      } else {
        subject = fill(step.subject, lead);
        body = fill(step.body, lead);
      }
      // Follow-ups without their own subject reply in the thread.
      if (!subject) subject = e.first_subject ? (/^re:/i.test(e.first_subject) ? e.first_subject : `Re: ${e.first_subject}`) : "";
      if (!subject) throw new Error("This step has no subject.");
      insert(subject, body, status);
    } catch (error) {
      insert("", "", "failed", (error as Error).message.slice(0, 300));
    }
  }
}

// ── 2. Send ──────────────────────────────────────────────────────────────────
export async function sendDue(store: Store, now = Date.now()) {
  followPlans(store, now);
  // Emails left mid-send by a restart may have gone out: never resend them blindly.
  store.db
    .prepare("UPDATE ob_messages SET status='failed', error='Interrupted while sending: check the mailbox''s Sent folder before you retry it.' WHERE status='sending' AND scheduled_at < ?")
    .run(now - 10 * 60_000);
  // The oldest one of each campaign and mailbox: a mailbox that is paused or at its limit, with a long
  // queue, doesn't keep the others waiting.
  const due = store.db
    .prepare(
      `SELECT m.*, min(m.scheduled_at), c.settings, c.name cname FROM ob_messages m JOIN ob_campaigns c ON c.id=m.campaign_id
       WHERE m.status IN ('queued','approved') AND m.scheduled_at <= ? AND c.status='active' AND c.paused_at IS NULL AND c.deleted_at IS NULL GROUP BY m.workspace, m.mailbox, m.campaign_id ORDER BY m.scheduled_at`,
    )
    .all(now) as any[];
  const used = new Set<string>();
  const boxes = new Map<string, ReturnType<typeof mailboxes>>();
  const campaignSent = new Map<number, number>();
  const sends: Promise<void>[] = [];
  for (const m of due) {
    if (!m.mailbox || used.has(m.mailbox)) continue;
    const settings = { ...DEFAULT_SETTINGS, ...JSON.parse(m.settings || "{}") } as Settings;
    if (!inWindow(settings.window, now)) continue;
    if (!boxes.has(m.workspace)) boxes.set(m.workspace, mailboxes(store, m.workspace));
    const box = boxes.get(m.workspace)!.find((b) => b.apiId === m.mailbox);
    if (!box || !box.enabled || !box.connected || box.pausedAt || box.sentToday >= box.todayLimit) continue;
    const row = mailboxRow(store, m.workspace, box.apiId, box.email);
    if (row.next_at > now) continue;
    const today =
      campaignSent.get(m.campaign_id) ??
      Number((store.db.prepare("SELECT count(*) n FROM ob_messages WHERE campaign_id=? AND status='sent' AND sent_at>?").get(m.campaign_id, now - DAY) as any).n);
    if (today >= settings.dailyLimit) continue;
    campaignSent.set(m.campaign_id, today + 1);
    used.add(m.mailbox);
    // Spaced out, with some randomness, so a mailbox never sends in a burst.
    const gap = box.gapSeconds * 1000 * (0.8 + Math.random() * 0.6);
    store.db.prepare("UPDATE ob_mailboxes SET next_at=? WHERE workspace=? AND api_id=?").run(now + gap, m.workspace, box.apiId);
    store.db.prepare("UPDATE ob_messages SET status='sending' WHERE id=?").run(m.id);
    sends.push(sendOne(store, m, settings, box));
  }
  await Promise.all(sends);
}

async function sendOne(store: Store, m: any, settings: Settings, box: { apiId: string; email: string; fromName: string; signature: string }) {
  const e = store.db.prepare("SELECT * FROM ob_enrollments WHERE id=?").get(m.enrollment_id) as any;
  const lead = store.db.prepare("SELECT * FROM ob_leads WHERE id=?").get(e?.lead_id) as any;
  if (!e || e.status !== "active" || !lead || lead.status !== "active" || suppressed(store, m.workspace, cleanEmail(m.to_email))) {
    store.db.prepare("UPDATE ob_messages SET status='skipped' WHERE id=?").run(m.id);
    return;
  }
  if (!m.body.trim() || !m.subject.trim()) {
    store.db.prepare("UPDATE ob_messages SET status='failed', error='The email has no subject or text.' WHERE id=?").run(m.id);
    return;
  }
  const base = origin();
  const unsubscribeUrl = settings.unsubscribe ? `${base}/o/u/${m.token}` : undefined;
  const { text, html } = render(m.body, { signature: box.signature, unsubscribeUrl, pixelUrl: settings.trackOpens ? `${base}/o/o/${m.token}.gif` : undefined });
  try {
    const sent = await sendMail(store, m.workspace, box.apiId, {
      from: box.email,
      fromName: box.fromName,
      to: m.to_email,
      subject: m.subject,
      text,
      html,
      threadId: e.thread_id,
      inReplyTo: e.last_message_id,
      unsubscribeUrl,
    });
    const at = Date.now();
    store.db.prepare("UPDATE ob_messages SET status='sent', sent_at=?, gmail_id=?, thread_id=?, error=NULL WHERE id=?").run(at, sent.id, sent.threadId, m.id);
    const next = stepsOf(store, m.campaign_id).find((s) => s.position === m.step + 1);
    store.db
      .prepare("UPDATE ob_enrollments SET thread_id=?, last_message_id=COALESCE(?, last_message_id), first_subject=COALESCE(first_subject, ?), step=?, status=?, next_at=?, updated_at=? WHERE id=?")
      .run(sent.threadId || e.thread_id, sent.messageId, m.subject, m.step + 1, next ? "active" : "done", next ? at + next.delay_days * DAY : null, at, e.id);
    addEvent(store, { workspace: m.workspace, campaign_id: m.campaign_id, enrollment_id: e.id, message_id: m.id, type: "sent", detail: { step: m.step }, at });
  } catch (error) {
    const msg = (error as Error).message.slice(0, 300);
    const status = Number((error as any).status);
    if ([401, 403].includes(status) || /connected again|reconnected/i.test(msg)) {
      // The mailbox's sign-in is the problem, not this email: keep it queued and flag the mailbox.
      store.db.prepare("UPDATE ob_messages SET status=? WHERE id=?").run(m.status === "approved" ? "approved" : "queued", m.id);
      store.db.prepare("UPDATE ob_mailboxes SET error=? WHERE workspace=? AND api_id=?").run(msg, m.workspace, box.apiId);
    } else {
      store.db.prepare("UPDATE ob_messages SET status='failed', error=? WHERE id=?").run(msg, m.id);
    }
  }
}

// ── 3. Watch for replies and bounces ─────────────────────────────────────────
const BOUNCE_FROM = /mailer-daemon|postmaster|mail delivery (subsystem|system)/i;
// Still being tried by the mail server: not a bounce yet.
const DELAYED = /\(delay\)|delayed/i;
const AUTO_SUBJECT = /out of (the )?office|automatic reply|auto(matic)?[- ]?reply|autoreply|on vacation|away from (the )?office/i;
const seen = (store: Store, w: string, gmailId: string) =>
  !!store.db.prepare("SELECT 1 FROM ob_events WHERE workspace=? AND type IN ('reply','auto_reply','bounce') AND json_extract(detail,'$.gmailId')=?").get(w, gmailId);

export async function watch(store: Store, now = Date.now(), force = false) {
  const boxes = store.db
    .prepare("SELECT DISTINCT workspace, mailbox FROM ob_messages WHERE status='sent' AND sent_at > ? AND mailbox IS NOT NULL")
    .all(now - 45 * DAY) as { workspace: string; mailbox: string }[];
  for (const { workspace: w, mailbox } of boxes) {
    const box = mailboxes(store, w).find((b) => b.apiId === mailbox);
    if (!box || !box.connected) continue;
    const row = mailboxRow(store, w, box.apiId, box.email);
    if (!force && now - row.synced_at < SYNC_MS) continue;
    const after = Math.max(row.synced_at || 0, now - 3 * DAY) - 15 * 60_000;
    try {
      // Anything in a thread we started.
      for (const m of await recent(store, w, mailbox, after)) {
        const ours = store.db
          .prepare("SELECT * FROM ob_messages WHERE workspace=? AND mailbox=? AND thread_id=? AND status='sent' ORDER BY step DESC LIMIT 1")
          .get(w, mailbox, m.threadId) as any;
        if (!ours || ours.gmail_id === m.id || seen(store, w, m.id)) continue;
        const meta = await metadata(store, w, mailbox, m.id);
        const from = headerOf(meta, "From");
        if (from.toLowerCase().includes(box.email)) continue;
        const subject = headerOf(meta, "Subject");
        if (BOUNCE_FROM.test(from) && DELAYED.test(subject)) continue;
        const type = BOUNCE_FROM.test(from) ? "bounce" : headerOf(meta, "Auto-Submitted").toLowerCase().startsWith("auto-") || AUTO_SUBJECT.test(subject) ? "auto_reply" : "reply";
        record(store, w, ours, type, { gmailId: m.id, threadId: m.threadId, from, subject, snippet: String(meta?.snippet || "").slice(0, 400), step: ours.step, mailbox: box.email });
      }
      // Bounces that came back outside the thread name the address that failed.
      for (const m of await recent(store, w, mailbox, after, "from:(mailer-daemon OR postmaster)")) {
        if (seen(store, w, m.id)) continue;
        const meta = await metadata(store, w, mailbox, m.id);
        const failed = cleanEmail(headerOf(meta, "X-Failed-Recipients").split(",")[0]);
        if (!failed || DELAYED.test(headerOf(meta, "Subject"))) continue;
        const ours = store.db
          .prepare("SELECT * FROM ob_messages WHERE workspace=? AND mailbox=? AND to_email=? AND status='sent' ORDER BY sent_at DESC LIMIT 1")
          .get(w, mailbox, failed) as any;
        if (ours) record(store, w, ours, "bounce", { gmailId: m.id, threadId: m.threadId, from: headerOf(meta, "From"), subject: headerOf(meta, "Subject"), snippet: String(meta?.snippet || "").slice(0, 400), step: ours.step, mailbox: box.email });
      }
      store.db.prepare("UPDATE ob_mailboxes SET synced_at=?, error=NULL WHERE workspace=? AND api_id=?").run(now, w, mailbox);
      pauseIfBouncing(store, w, mailbox, now);
    } catch (error) {
      store.db.prepare("UPDATE ob_mailboxes SET synced_at=?, error=? WHERE workspace=? AND api_id=?").run(now, `Checking for replies failed: ${(error as Error).message.slice(0, 200)}`, w, mailbox);
    }
  }
}

function record(store: Store, w: string, msg: any, type: string, detail: Record<string, unknown>) {
  addEvent(store, { workspace: w, campaign_id: msg.campaign_id, enrollment_id: msg.enrollment_id, message_id: msg.id, type, detail });
  const e = store.db.prepare("SELECT * FROM ob_enrollments WHERE id=?").get(msg.enrollment_id) as any;
  if (!e) return;
  if (type === "reply") {
    stopEnrollment(store, e.id, "replied");
    // They answered: nobody else in this workspace emails them from another campaign either.
    for (const o of store.db.prepare("SELECT id FROM ob_enrollments WHERE workspace=? AND lead_id=? AND id<>? AND status='active'").all(w, e.lead_id, e.id) as any[]) stopEnrollment(store, o.id, "removed");
  }
  if (type === "bounce") {
    stopEnrollment(store, e.id, "bounced");
    store.db.prepare("UPDATE ob_leads SET status='bounced', updated_at=? WHERE id=?").run(Date.now(), e.lead_id);
    suppress(store, w, msg.to_email, "bounced");
  }
}

// From the unsubscribe link (or the mail app's one-click unsubscribe).
export function unsubscribeByToken(store: Store, tok: string) {
  const m = store.db.prepare("SELECT * FROM ob_messages WHERE token=?").get(tok) as any;
  if (!m) return false;
  const e = store.db.prepare("SELECT * FROM ob_enrollments WHERE id=?").get(m.enrollment_id) as any;
  if (!suppressed(store, m.workspace, cleanEmail(m.to_email))) {
    addEvent(store, { workspace: m.workspace, campaign_id: m.campaign_id, enrollment_id: m.enrollment_id, message_id: m.id, type: "unsubscribe", detail: { step: m.step } });
    suppress(store, m.workspace, m.to_email, "unsubscribed");
    if (e) store.db.prepare("UPDATE ob_leads SET status='unsubscribed', updated_at=? WHERE id=? AND status='active'").run(Date.now(), e.lead_id);
  }
  return true;
}
export function openByToken(store: Store, tok: string) {
  const m = store.db.prepare("SELECT id, sent_at, opened_at FROM ob_messages WHERE token=? AND status='sent'").get(tok) as any;
  // Mail servers that fetch images as the email arrives aren't the person opening it.
  if (!m || Date.now() - m.sent_at < 20_000) return;
  store.db.prepare("UPDATE ob_messages SET opens=opens+1, opened_at=COALESCE(opened_at, ?) WHERE id=?").run(Date.now(), m.id);
}

// ── The loop ─────────────────────────────────────────────────────────────────
let running = false;
export async function tick(store: Store, now = Date.now()) {
  if (running) return;
  running = true;
  try {
    await prepare(store, now);
    await sendDue(store, now);
    await watch(store, now);
  } catch (error) {
    console.warn(`[outreach] ${(error as Error).message}`);
  } finally {
    running = false;
  }
}
export function startOutreachEngine(store: Store) {
  const timer = setInterval(() => void tick(store), 30_000);
  timer.unref();
  setTimeout(() => void tick(store), 5_000).unref();
  return timer;
}
