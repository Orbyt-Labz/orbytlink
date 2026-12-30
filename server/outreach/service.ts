// Outreach: cold email sequences sent from the workspace's connected Gmail accounts. Everyone in a
// workspace uses its leads and campaigns; admins choose which mailboxes send and how much.
// The data: leads (with lists and a suppression list), campaigns (steps, settings), enrollments
// (a lead going through a campaign) and messages (each email, drafted, sent, opened, answered).
// The sending loop is engine.ts; Gmail itself is gmail.ts; the routes are http.ts.
import { mayUse, requirePlan } from "../limits.js";
import { randomBytes } from "node:crypto";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";

export const DAY = 86_400_000;
export const MAX_LEADS = 100_000;
export const MAX_STEPS = 10;
export const fail = (message: string, status = 409) => Object.assign(new Error(message), { status, safe: true });
const now = () => Date.now();
export const token = () => randomBytes(16).toString("base64url");

export function initOutreachTables(store: Store) {
  store.db.exec(`
CREATE TABLE IF NOT EXISTS ob_mailboxes(workspace TEXT NOT NULL, api_id TEXT NOT NULL, email TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
  daily_limit INTEGER NOT NULL DEFAULT 30, gap_seconds INTEGER NOT NULL DEFAULT 180, from_name TEXT NOT NULL DEFAULT '', signature TEXT NOT NULL DEFAULT '',
  next_at INTEGER NOT NULL DEFAULT 0, synced_at INTEGER NOT NULL DEFAULT 0, error TEXT, PRIMARY KEY(workspace, api_id));
CREATE TABLE IF NOT EXISTS ob_leads(id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, email TEXT NOT NULL, first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', fields TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(workspace, email));
CREATE TABLE IF NOT EXISTS ob_lists(id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, name TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS ob_list_leads(list_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, PRIMARY KEY(list_id, lead_id));
CREATE INDEX IF NOT EXISTS ob_list_leads_lead ON ob_list_leads(lead_id);
CREATE TABLE IF NOT EXISTS ob_suppression(workspace TEXT NOT NULL, value TEXT NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(workspace, value));
CREATE TABLE IF NOT EXISTS ob_campaigns(id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft',
  settings TEXT NOT NULL DEFAULT '{}', created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER);
CREATE TABLE IF NOT EXISTS ob_steps(id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id INTEGER NOT NULL, position INTEGER NOT NULL, delay_days REAL NOT NULL DEFAULT 0,
  mode TEXT NOT NULL DEFAULT 'template', subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS ob_enrollments(id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, campaign_id INTEGER NOT NULL, lead_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', step INTEGER NOT NULL DEFAULT 1, mailbox TEXT, thread_id TEXT, last_message_id TEXT, first_subject TEXT,
  next_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(campaign_id, lead_id));
CREATE INDEX IF NOT EXISTS ob_enrollments_due ON ob_enrollments(status, next_at);
CREATE TABLE IF NOT EXISTS ob_messages(id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, campaign_id INTEGER NOT NULL, enrollment_id INTEGER NOT NULL,
  step INTEGER NOT NULL, mailbox TEXT, to_email TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, error TEXT,
  token TEXT NOT NULL UNIQUE, gmail_id TEXT, thread_id TEXT, scheduled_at INTEGER NOT NULL, sent_at INTEGER, opened_at INTEGER, opens INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ob_messages_status ON ob_messages(workspace, status, scheduled_at);
CREATE INDEX IF NOT EXISTS ob_messages_enrollment ON ob_messages(enrollment_id);
CREATE INDEX IF NOT EXISTS ob_messages_thread ON ob_messages(thread_id);
CREATE TABLE IF NOT EXISTS ob_events(id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, campaign_id INTEGER, enrollment_id INTEGER, message_id INTEGER,
  type TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ob_events_ws ON ob_events(workspace, type, at);
CREATE INDEX IF NOT EXISTS ob_events_campaign ON ob_events(campaign_id, type);`);
  // When a campaign stopped sending: paused by a person, or (still 'active') because its plan ended.
  if (!(store.db.prepare("PRAGMA table_info(ob_campaigns)").all() as { name: string }[]).some((c) => c.name === "paused_at")) store.db.exec("ALTER TABLE ob_campaigns ADD COLUMN paused_at INTEGER");
  // Mailbox health (health.ts): paused for bounces, when it was resumed, its bounce limit, and the gradual start.
  const has = new Set((store.db.prepare("PRAGMA table_info(ob_mailboxes)").all() as { name: string }[]).map((c) => c.name));
  for (const [name, type] of [["paused_at", "INTEGER"], ["pause_reason", "TEXT"], ["resumed_at", "INTEGER NOT NULL DEFAULT 0"], ["bounce_limit", "REAL NOT NULL DEFAULT 5"], ["gradual", "INTEGER NOT NULL DEFAULT 1"]])
    if (!has.has(name)) store.db.exec(`ALTER TABLE ob_mailboxes ADD COLUMN ${name} ${type}`);
  store.db.exec(`CREATE TABLE IF NOT EXISTS ob_domains(domain TEXT PRIMARY KEY, checks TEXT NOT NULL, checked_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ob_events_message ON ob_events(message_id, type);
CREATE INDEX IF NOT EXISTS ob_messages_mailbox ON ob_messages(workspace, mailbox, status, sent_at);`);
}

// ── Leads ────────────────────────────────────────────────────────────────────
export type Lead = { id: number; email: string; first_name: string; last_name: string; company: string; title: string; fields: Record<string, string>; status: string };
const EMAIL = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;
export const cleanEmail = (v: unknown) => String(v ?? "").trim().toLowerCase();
const leadOf = (r: any): Lead => ({ ...r, fields: JSON.parse(r.fields || "{}") });
const str = (v: unknown, max = 500) => String(v ?? "").trim().slice(0, max);

export function suppressed(store: Store, w: string, email: string) {
  const domain = email.split("@")[1] || "";
  return !!store.db.prepare("SELECT 1 FROM ob_suppression WHERE workspace=? AND value IN (?, ?)").get(w, email, `@${domain}`);
}

// Rows from a CSV (already parsed in the browser): email plus known columns; the rest are fields.
export function importLeads(store: Store, i: Identity, input: { rows?: unknown; list?: unknown; listId?: unknown }) {
  const w = i.workspace;
  const rows = Array.isArray(input.rows) ? input.rows.slice(0, 5000) : [];
  if (!rows.length) throw fail("No rows to import.", 400);
  let listId = Number(input.listId) || 0;
  if (!listId && str(input.list)) listId = createList(store, i, str(input.list, 120)).id;
  if (listId && !store.db.prepare("SELECT 1 FROM ob_lists WHERE id=? AND workspace=?").get(listId, w)) throw fail("No such list.", 404);
  const count = (store.db.prepare("SELECT count(*) n FROM ob_leads WHERE workspace=?").get(w) as any).n as number;
  let added = 0, updated = 0, skipped = 0;
  const upsert = store.db.prepare(`INSERT INTO ob_leads(workspace,email,first_name,last_name,company,title,fields,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(workspace,email) DO UPDATE SET first_name=CASE WHEN excluded.first_name<>'' THEN excluded.first_name ELSE first_name END,
    last_name=CASE WHEN excluded.last_name<>'' THEN excluded.last_name ELSE last_name END, company=CASE WHEN excluded.company<>'' THEN excluded.company ELSE company END,
    title=CASE WHEN excluded.title<>'' THEN excluded.title ELSE title END, fields=json_patch(fields, excluded.fields), updated_at=excluded.updated_at`);
  const known = ["email", "first_name", "last_name", "company", "title"];
  store.db.exec("BEGIN");
  try {
    for (const raw of rows) {
      if (!raw || typeof raw !== "object") { skipped++; continue; }
      const r = raw as Record<string, unknown>;
      const email = cleanEmail(r.email);
      if (!EMAIL.test(email) || email.length > 254) { skipped++; continue; }
      const exists = store.db.prepare("SELECT id FROM ob_leads WHERE workspace=? AND email=?").get(w, email) as any;
      if (!exists && count + added >= MAX_LEADS) { skipped++; continue; }
      const fields: Record<string, string> = {};
      for (const [k, v] of Object.entries(r)) if (!known.includes(k) && Object.keys(fields).length < 30) {
        const key = k.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 40);
        if (key) fields[key] = str(v, 2000);
      }
      upsert.run(w, email, str(r.first_name, 100), str(r.last_name, 100), str(r.company, 200), str(r.title, 200), JSON.stringify(fields), now(), now());
      const id = exists?.id ?? (store.db.prepare("SELECT id FROM ob_leads WHERE workspace=? AND email=?").get(w, email) as any).id;
      if (listId) store.db.prepare("INSERT OR IGNORE INTO ob_list_leads(list_id, lead_id) VALUES(?,?)").run(listId, id);
      if (exists) updated++;
      else added++;
    }
    store.db.exec("COMMIT");
  } catch (e) {
    store.db.exec("ROLLBACK");
    throw e;
  }
  store.audit(w, i.user, "outreach.leads-imported", `${added} new, ${updated} updated`);
  return { added, updated, skipped, listId: listId || null };
}

export function listLeads(store: Store, w: string, q: { list?: unknown; search?: unknown; offset?: unknown }) {
  const where = ["l.workspace=?"], args: unknown[] = [w];
  const list = Number(q.list) || 0;
  if (list) { where.push("l.id IN (SELECT lead_id FROM ob_list_leads WHERE list_id=?)"); args.push(list); }
  const s = str(q.search, 100).toLowerCase();
  if (s) { where.push("(l.email LIKE ? OR lower(l.first_name||' '||l.last_name) LIKE ? OR lower(l.company) LIKE ?)"); args.push(`%${s}%`, `%${s}%`, `%${s}%`); }
  const total = (store.db.prepare(`SELECT count(*) n FROM ob_leads l WHERE ${where.join(" AND ")}`).get(...(args as any[])) as any).n;
  const rows = store.db.prepare(`SELECT l.* FROM ob_leads l WHERE ${where.join(" AND ")} ORDER BY l.id DESC LIMIT 100 OFFSET ?`).all(...(args as any[]), Math.max(0, Number(q.offset) || 0));
  return { total, leads: rows.map(leadOf) };
}
export function deleteLeads(store: Store, i: Identity, ids: unknown) {
  const list = (Array.isArray(ids) ? ids : []).map(Number).filter(Boolean).slice(0, 5000);
  const w = i.workspace;
  store.db.exec("BEGIN");
  for (const id of list) {
    store.db.prepare("DELETE FROM ob_list_leads WHERE lead_id=? AND lead_id IN (SELECT id FROM ob_leads WHERE workspace=?)").run(id, w);
    store.db.prepare("UPDATE ob_enrollments SET status='removed', updated_at=? WHERE lead_id=? AND workspace=? AND status='active'").run(now(), id, w);
    store.db.prepare("UPDATE ob_messages SET status='skipped' WHERE workspace=? AND status IN ('draft','queued','approved') AND enrollment_id IN (SELECT id FROM ob_enrollments WHERE lead_id=?)").run(w, id);
    store.db.prepare("DELETE FROM ob_leads WHERE id=? AND workspace=?").run(id, w);
  }
  store.db.exec("COMMIT");
  return { deleted: list.length };
}

export function createList(store: Store, i: Identity, name: string) {
  if (!name) throw fail("Give the list a name.", 400);
  const r = store.db.prepare("INSERT INTO ob_lists(workspace,name,created_by,created_at) VALUES(?,?,?,?)").run(i.workspace, name.slice(0, 120), i.user, now());
  return { id: Number(r.lastInsertRowid), name };
}
export const lists = (store: Store, w: string) =>
  store.db.prepare("SELECT l.id, l.name, l.created_at, (SELECT count(*) FROM ob_list_leads x WHERE x.list_id=l.id) leads FROM ob_lists l WHERE l.workspace=? ORDER BY l.id DESC").all(w);
export function deleteList(store: Store, w: string, id: number) {
  if (!store.db.prepare("SELECT 1 FROM ob_lists WHERE id=? AND workspace=?").get(id, w)) throw fail("No such list.", 404);
  store.db.prepare("DELETE FROM ob_list_leads WHERE list_id=?").run(id);
  store.db.prepare("DELETE FROM ob_lists WHERE id=?").run(id);
  return { ok: true };
}

// An email or a whole domain (@example.com) nobody here will email again.
export function suppress(store: Store, w: string, value: string, reason: string) {
  const v = cleanEmail(value);
  if (!(EMAIL.test(v) || /^@[^\s@]+\.[^\s@]+$/.test(v))) throw fail("Give an email address or a domain like @example.com.", 400);
  store.db.prepare("INSERT OR IGNORE INTO ob_suppression(workspace,value,reason,created_at) VALUES(?,?,?,?)").run(w, v, reason.slice(0, 40), now());
  // Anyone matching stops now.
  const match = v.startsWith("@") ? "l.email LIKE ?" : "l.email = ?";
  const arg = v.startsWith("@") ? `%${v}` : v;
  const ids = store.db.prepare(`SELECT e.id FROM ob_enrollments e JOIN ob_leads l ON l.id=e.lead_id WHERE e.workspace=? AND e.status='active' AND ${match}`).all(w, arg) as { id: number }[];
  for (const { id } of ids) stopEnrollment(store, id, "unsubscribed");
  return { ok: true };
}
export const suppressions = (store: Store, w: string) => store.db.prepare("SELECT value, reason, created_at FROM ob_suppression WHERE workspace=? ORDER BY created_at DESC LIMIT 1000").all(w);
export const unsuppress = (store: Store, w: string, value: string) => (store.db.prepare("DELETE FROM ob_suppression WHERE workspace=? AND value=?").run(w, cleanEmail(value)), { ok: true });

// ── Campaigns ────────────────────────────────────────────────────────────────
export type Window = { start: string; end: string; days: number[]; tz: string };
export type Settings = {
  mailboxes: string[];
  dailyLimit: number;
  window: Window;
  review: boolean;
  // Its emails are approved by a person in OrbytLink, never by an agent.
  personApproves?: boolean;
  trackOpens: boolean;
  unsubscribe: boolean;
  brief: string;
  model: string;
};
export const DEFAULT_SETTINGS: Settings = {
  mailboxes: [],
  dailyLimit: 50,
  window: { start: "09:00", end: "17:00", days: [1, 2, 3, 4, 5], tz: "UTC" },
  review: true,
  trackOpens: true,
  unsubscribe: true,
  brief: "",
  model: "",
};
export type Step = { id: number; position: number; delay_days: number; mode: "template" | "ai"; subject: string; body: string };
export type Campaign = { id: number; workspace: string; name: string; status: string; settings: Settings; created_by: string; created_at: number; updated_at: number; paused_at?: number | null };
const campaignOf = (r: any): Campaign => ({ ...r, settings: { ...DEFAULT_SETTINGS, ...JSON.parse(r.settings || "{}") } });

export function getCampaign(store: Store, w: string, id: unknown) {
  const r = store.db.prepare("SELECT * FROM ob_campaigns WHERE id=? AND workspace=? AND deleted_at IS NULL").get(Number(id), w);
  if (!r) throw fail("No such campaign.", 404);
  return campaignOf(r);
}
export const stepsOf = (store: Store, campaignId: number) => store.db.prepare("SELECT * FROM ob_steps WHERE campaign_id=? ORDER BY position").all(campaignId) as Step[];

export function createCampaign(store: Store, i: Identity, name: string) {
  if (!name.trim()) throw fail("Give the campaign a name.", 400);
  const tz = "UTC";
  const settings = { ...DEFAULT_SETTINGS, window: { ...DEFAULT_SETTINGS.window, tz }, mailboxes: mailboxes(store, i.workspace).filter((m) => m.enabled && m.connected).map((m) => m.apiId) };
  const r = store.db.prepare("INSERT INTO ob_campaigns(workspace,name,settings,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?)").run(i.workspace, name.trim().slice(0, 120), JSON.stringify(settings), i.user, now(), now());
  const id = Number(r.lastInsertRowid);
  const add = store.db.prepare("INSERT INTO ob_steps(campaign_id,position,delay_days,mode,subject,body) VALUES(?,?,?,?,?,?)");
  add.run(id, 1, 0, "template", "Quick question, {{first_name|there}}", "Hi {{first_name|there}},\n\n\n\nBest,");
  add.run(id, 2, 3, "template", "", "Hi {{first_name|there}}, following up on my note below.\n\n");
  store.audit(i.workspace, i.user, "outreach.campaign-created", name);
  return { id };
}

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
export function saveCampaign(store: Store, i: Identity, id: unknown, input: any) {
  const c = getCampaign(store, i.workspace, id);
  const s = { ...c.settings };
  const v = input?.settings ?? {};
  if (Array.isArray(v.mailboxes)) {
    const mine = new Set(mailboxes(store, i.workspace).map((m) => m.apiId));
    s.mailboxes = v.mailboxes.map(String).filter((x: string) => mine.has(x)).slice(0, 50);
  }
  if (v.dailyLimit !== undefined) s.dailyLimit = Math.max(1, Math.min(5000, Math.round(Number(v.dailyLimit) || 0)));
  if (v.window) {
    const w = v.window;
    if (!HM.test(w.start) || !HM.test(w.end) || w.start >= w.end) throw fail("The sending window is a start and end time like 09:00 and 17:00.", 400);
    const days = Array.isArray(w.days) ? [...new Set(w.days.map(Number).filter((d: number) => d >= 0 && d <= 6))] : [];
    if (!days.length) throw fail("Pick at least one day to send on.", 400);
    try {
      new Intl.DateTimeFormat("en", { timeZone: String(w.tz) });
    } catch {
      throw fail("That time zone isn't known.", 400);
    }
    s.window = { start: w.start, end: w.end, days: days as number[], tz: String(w.tz) };
  }
  for (const k of ["review", "trackOpens", "unsubscribe"] as const) if (typeof v[k] === "boolean") s[k] = v[k];
  if (typeof v.personApproves === "boolean" && (v.personApproves || i.authMethod !== "token")) s.personApproves = v.personApproves;
  if (s.personApproves && !s.review) {
    if (i.authMethod === "token") throw fail("A person approves this campaign's emails, so review stays on.", 403);
    s.personApproves = false;
  }
  if (typeof v.brief === "string") s.brief = v.brief.slice(0, 5000);
  if (typeof v.model === "string") s.model = v.model.slice(0, 120);
  const name = typeof input?.name === "string" && input.name.trim() ? input.name.trim().slice(0, 120) : c.name;
  store.db.prepare("UPDATE ob_campaigns SET name=?, settings=?, updated_at=? WHERE id=?").run(name, JSON.stringify(s), now(), c.id);
  if (Array.isArray(input?.steps)) {
    const steps = input.steps.slice(0, MAX_STEPS);
    if (!steps.length) throw fail("A campaign needs at least one step.", 400);
    store.db.exec("BEGIN");
    store.db.prepare("DELETE FROM ob_steps WHERE campaign_id=?").run(c.id);
    steps.forEach((st: any, n: number) => {
      const mode = st.mode === "ai" ? "ai" : "template";
      const body = str(st.body, 20_000);
      if (mode === "template" && !body) {
        store.db.exec("ROLLBACK");
        throw fail(`Step ${n + 1} has no text.`, 400);
      }
      store.db
        .prepare("INSERT INTO ob_steps(campaign_id,position,delay_days,mode,subject,body) VALUES(?,?,?,?,?,?)")
        .run(c.id, n + 1, n === 0 ? 0 : Math.max(0, Math.min(90, Number(st.delay_days) || 0)), mode, str(st.subject, 300), body);
    });
    store.db.exec("COMMIT");
    if (steps.some((st: any) => st.mode === "ai") && !s.brief.trim()) {
      // Not an error: AI steps work from the lead alone, but they are better with a brief.
    }
  }
  return campaignView(store, i.workspace, c.id);
}

// A campaign carries on where it stopped: everything waiting moves later by as long as it was paused, so
// a follow-up due two days after the pause goes out two days after the restart, not all at once.
export function resume(store: Store, campaignId: number, at = now()) {
  const paused = (store.db.prepare("SELECT paused_at p FROM ob_campaigns WHERE id=?").get(campaignId) as { p: number | null } | undefined)?.p;
  if (!paused) return;
  store.transaction(() => {
    // Someone added during the pause waited only since then.
    store.db.prepare("UPDATE ob_enrollments SET next_at=next_at+(?-MAX(?,created_at)) WHERE campaign_id=? AND status='active' AND next_at IS NOT NULL").run(at, paused, campaignId);
    store.db.prepare("UPDATE ob_messages SET scheduled_at=scheduled_at+(?-MAX(?,created_at)) WHERE campaign_id=? AND status IN ('draft','queued','approved')").run(at, paused, campaignId);
    store.db.prepare("UPDATE ob_campaigns SET paused_at=NULL WHERE id=?").run(campaignId);
  });
}
// Holds running campaigns whose workspace no longer has the plan, and lets them go on when it does.
export function followPlans(store: Store, at = now()) {
  for (const c of store.db.prepare("SELECT id, workspace, paused_at FROM ob_campaigns WHERE status='active' AND deleted_at IS NULL").all() as { id: number; workspace: string; paused_at: number | null }[]) {
    const ok = mayUse(store, c.workspace, "outreach.campaigns", at);
    if (!ok && !c.paused_at) store.db.prepare("UPDATE ob_campaigns SET paused_at=? WHERE id=?").run(at, c.id);
    else if (ok && c.paused_at) resume(store, c.id, at);
  }
}

export function setStatus(store: Store, i: Identity, id: unknown, status: string) {
  const c = getCampaign(store, i.workspace, id);
  if (!["active", "paused"].includes(status)) throw fail("status is active or paused.", 400);
  if (status === "active") {
    requirePlan(store, i.workspace, "outreach.campaigns");
    if (!c.settings.mailboxes.length) throw fail("Choose at least one mailbox to send from.", 400);
    if (!stepsOf(store, c.id).length) throw fail("Add a step first.", 400);
    if (stepsOf(store, c.id).some((s) => s.mode === "ai") && !c.settings.model) {
      // The default model is used.
    }
  }
  if (status === "active") resume(store, c.id);
  else store.db.prepare("UPDATE ob_campaigns SET paused_at=COALESCE(paused_at,?) WHERE id=?").run(now(), c.id);
  store.db.prepare("UPDATE ob_campaigns SET status=?, updated_at=? WHERE id=?").run(status, now(), c.id);
  store.audit(i.workspace, i.user, status === "active" ? "outreach.campaign-started" : "outreach.campaign-paused", c.name);
  return campaignView(store, i.workspace, c.id);
}
export function deleteCampaign(store: Store, i: Identity, id: unknown) {
  const c = getCampaign(store, i.workspace, id);
  store.db.prepare("UPDATE ob_campaigns SET deleted_at=?, status='deleted' WHERE id=?").run(now(), c.id);
  store.db.prepare("UPDATE ob_messages SET status='skipped' WHERE campaign_id=? AND status IN ('draft','queued','approved')").run(c.id);
  store.db.prepare("UPDATE ob_enrollments SET status='removed' WHERE campaign_id=? AND status='active'").run(c.id);
  store.audit(i.workspace, i.user, "outreach.campaign-deleted", c.name);
  return { ok: true };
}

// Leads from lists (or by id) join the campaign; suppressed, bounced, unsubscribed and already
// enrolled leads are skipped. The first email is due straight away (within the window).
export function enroll(store: Store, i: Identity, id: unknown, input: { lists?: unknown; leads?: unknown; list?: unknown }) {
  const c = getCampaign(store, i.workspace, id);
  const w = i.workspace;
  const ids = new Set<number>();
  // One list by name, as a workflow gives it.
  if (str(input.list)) {
    const l = store.db.prepare("SELECT id FROM ob_lists WHERE workspace=? AND (lower(name)=lower(?) OR CAST(id AS TEXT)=?) ORDER BY id DESC").get(w, str(input.list, 120), str(input.list)) as { id: number } | undefined;
    if (!l) throw fail(`No lead list called "${str(input.list, 120)}".`, 404);
    input = { ...input, lists: [...(Array.isArray(input.lists) ? input.lists : []), l.id] };
  }
  for (const l of (Array.isArray(input.lists) ? input.lists : []).map(Number))
    for (const r of store.db.prepare("SELECT x.lead_id FROM ob_list_leads x JOIN ob_lists l ON l.id=x.list_id WHERE x.list_id=? AND l.workspace=?").all(l, w) as any[]) ids.add(r.lead_id);
  for (const l of (Array.isArray(input.leads) ? input.leads : []).map(Number)) ids.add(l);
  let added = 0, skipped = 0;
  const ins = store.db.prepare("INSERT OR IGNORE INTO ob_enrollments(workspace,campaign_id,lead_id,status,step,next_at,created_at,updated_at) VALUES(?,?,?,'active',1,?,?,?)");
  store.db.exec("BEGIN");
  for (const leadId of ids) {
    const lead = store.db.prepare("SELECT * FROM ob_leads WHERE id=? AND workspace=?").get(leadId, w) as any;
    if (!lead || lead.status !== "active" || suppressed(store, w, lead.email)) { skipped++; continue; }
    const r = ins.run(w, c.id, leadId, now(), now(), now());
    if (r.changes) added++;
    else skipped++;
  }
  store.db.exec("COMMIT");
  store.db.prepare("UPDATE ob_campaigns SET updated_at=? WHERE id=?").run(now(), c.id);
  return { added, skipped };
}

// A lead leaves a campaign: replied, bounced, unsubscribed, removed. Unsent emails are dropped.
export function stopEnrollment(store: Store, enrollmentId: number, status: string) {
  store.db.prepare("UPDATE ob_enrollments SET status=?, next_at=NULL, updated_at=? WHERE id=? AND status IN ('active','done')").run(status, now(), enrollmentId);
  store.db.prepare("UPDATE ob_messages SET status='skipped' WHERE enrollment_id=? AND status IN ('draft','queued','approved')").run(enrollmentId);
}

// Started, but not sending because the workspace has no plan that includes campaigns.
const onHold = (c: Campaign) => c.status === "active" && !!c.paused_at;
export function campaigns(store: Store, w: string) {
  const rows = store.db.prepare("SELECT * FROM ob_campaigns WHERE workspace=? AND deleted_at IS NULL ORDER BY updated_at DESC").all(w).map(campaignOf);
  return rows.map((c) => ({ id: c.id, name: c.name, status: c.status, onHold: onHold(c), updatedAt: c.updated_at, createdBy: c.created_by, stats: stats(store, c.id) }));
}
export function stats(store: Store, campaignId: number) {
  const n = (sql: string, ...a: unknown[]) => Number((store.db.prepare(sql).get(campaignId, ...(a as any[])) as any).n) || 0;
  const enrolled = n("SELECT count(*) n FROM ob_enrollments WHERE campaign_id=? AND status<>'removed'");
  const sent = n("SELECT count(*) n FROM ob_messages WHERE campaign_id=? AND status='sent'");
  const contacted = n("SELECT count(DISTINCT enrollment_id) n FROM ob_messages WHERE campaign_id=? AND status='sent'");
  const opened = n("SELECT count(DISTINCT enrollment_id) n FROM ob_messages WHERE campaign_id=? AND opened_at IS NOT NULL");
  const replied = n("SELECT count(*) n FROM ob_enrollments WHERE campaign_id=? AND status='replied'");
  const bounced = n("SELECT count(*) n FROM ob_enrollments WHERE campaign_id=? AND status='bounced'");
  const unsubscribed = n("SELECT count(*) n FROM ob_enrollments WHERE campaign_id=? AND status='unsubscribed'");
  const review = n("SELECT count(*) n FROM ob_messages WHERE campaign_id=? AND status='draft'");
  const queued = n("SELECT count(*) n FROM ob_messages WHERE campaign_id=? AND status IN ('queued','approved')");
  const failed = n("SELECT count(*) n FROM ob_messages WHERE campaign_id=? AND status='failed'");
  const active = n("SELECT count(*) n FROM ob_enrollments WHERE campaign_id=? AND status='active'");
  return { enrolled, active, sent, contacted, opened, replied, bounced, unsubscribed, review, queued, failed };
}
export function campaignView(store: Store, w: string, id: number) {
  const c = getCampaign(store, w, id);
  const steps = stepsOf(store, c.id).map((s) => ({
    ...s,
    sent: Number((store.db.prepare("SELECT count(*) n FROM ob_messages WHERE campaign_id=? AND step=? AND status='sent'").get(c.id, s.position) as any).n),
    opened: Number((store.db.prepare("SELECT count(*) n FROM ob_messages WHERE campaign_id=? AND step=? AND opened_at IS NOT NULL").get(c.id, s.position) as any).n),
    replied: Number((store.db.prepare("SELECT count(*) n FROM ob_events WHERE campaign_id=? AND type='reply' AND json_extract(detail,'$.step')=?").get(c.id, s.position) as any).n),
  }));
  return { id: c.id, name: c.name, status: c.status, onHold: onHold(c), settings: c.settings, createdBy: c.created_by, updatedAt: c.updated_at, steps, stats: stats(store, c.id) };
}

export function enrollments(store: Store, w: string, campaignId: number, q: { status?: unknown; offset?: unknown }) {
  getCampaign(store, w, campaignId);
  const status = str(q.status, 20);
  const rows = store.db
    .prepare(`SELECT e.id, e.status, e.step, e.next_at, e.mailbox, e.updated_at, l.email, l.first_name, l.last_name, l.company FROM ob_enrollments e JOIN ob_leads l ON l.id=e.lead_id
      WHERE e.campaign_id=? ${status ? "AND e.status=?" : "AND e.status<>'removed'"} ORDER BY e.updated_at DESC LIMIT 100 OFFSET ?`)
    .all(...([campaignId, ...(status ? [status] : []), Math.max(0, Number(q.offset) || 0)] as any[]));
  return { enrollments: rows };
}

// ── Messages: the review queue and the outbox ───────────────────────────────
export function messages(store: Store, w: string, q: { campaign?: unknown; status?: unknown; offset?: unknown }) {
  const where = ["m.workspace=?"], args: unknown[] = [w];
  if (Number(q.campaign)) { where.push("m.campaign_id=?"); args.push(Number(q.campaign)); }
  const status = str(q.status, 20);
  if (status === "queued") where.push("m.status IN ('queued','approved')");
  else if (status) { where.push("m.status=?"); args.push(status); }
  const order = status === "sent" ? "m.sent_at DESC" : "m.scheduled_at ASC";
  const rows = store.db
    .prepare(`SELECT m.id, m.campaign_id, c.name campaign, m.step, m.mailbox, m.to_email, m.subject, m.body, m.status, m.error, m.scheduled_at, m.sent_at, m.opened_at, m.opens,
      l.first_name, l.last_name, l.company FROM ob_messages m JOIN ob_campaigns c ON c.id=m.campaign_id JOIN ob_enrollments e ON e.id=m.enrollment_id JOIN ob_leads l ON l.id=e.lead_id
      WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT 100 OFFSET ?`)
    .all(...(args as any[]), Math.max(0, Number(q.offset) || 0));
  const total = Number((store.db.prepare(`SELECT count(*) n FROM ob_messages m WHERE ${where.join(" AND ")}`).get(...(args as any[])) as any).n);
  return { total, messages: rows };
}
export function editMessage(store: Store, w: string, id: unknown, input: { subject?: unknown; body?: unknown }) {
  const m = store.db.prepare("SELECT * FROM ob_messages WHERE id=? AND workspace=?").get(Number(id), w) as any;
  if (!m) throw fail("No such email.", 404);
  if (!["draft", "queued", "approved", "failed"].includes(m.status)) throw fail("This email was already sent.", 409);
  const body = str(input.body ?? m.body, 20_000);
  if (!body) throw fail("The email has no text.", 400);
  store.db.prepare("UPDATE ob_messages SET subject=?, body=? WHERE id=?").run(str(input.subject ?? m.subject, 300), body, m.id);
  return { ok: true };
}
// Some campaigns (those the ready-made workflows make) take approvals only from a person signed in to
// OrbytLink, never from an agent, whatever it was told.
const personOnly = (store: Store, campaignId: number) => {
  const r = store.db.prepare("SELECT settings FROM ob_campaigns WHERE id=?").get(campaignId) as { settings: string } | undefined;
  return !!r && !!JSON.parse(r.settings || "{}").personApproves;
};
export function approve(store: Store, i: Identity, ids: unknown, action: string) {
  const w = i.workspace;
  const list = (Array.isArray(ids) ? ids : []).map(Number).filter(Boolean).slice(0, 1000);
  let n = 0;
  for (const id of list) {
    const m = store.db.prepare("SELECT * FROM ob_messages WHERE id=? AND workspace=?").get(id, w) as any;
    if (!m) continue;
    if (action === "approve" && i.authMethod === "token" && personOnly(store, m.campaign_id)) throw fail("A person approves this campaign's emails, in OrbytLink → Outreach → Review.", 403);
    if (action === "approve" && ["draft", "failed"].includes(m.status)) n += Number(store.db.prepare("UPDATE ob_messages SET status='approved', error=NULL WHERE id=?").run(id).changes);
    if (action === "skip" && ["draft", "queued", "approved", "failed"].includes(m.status)) {
      // Skipping one email takes the lead out of the campaign (the follow-ups would make no sense).
      stopEnrollment(store, m.enrollment_id, "removed");
      n++;
    }
  }
  return { changed: n };
}

// ── Mailboxes: the workspace's connected Gmail accounts ──────────────────────
// A mailbox starts with 5 emails a day and gains 2 for each day it has sent, up to its own limit.
export const START_LIMIT = 5, STEP_LIMIT = 2;
export function mailboxes(store: Store, w: string) {
  const apis = store.list(w, "apis").filter((r) => r.channel?.provider === "gmail");
  const saved = new Map((store.db.prepare("SELECT * FROM ob_mailboxes WHERE workspace=?").all(w) as any[]).map((r) => [r.api_id, r]));
  return apis.map((a) => {
    const s = saved.get(a.id);
    const email = String(a.channel.account || a.name || "").toLowerCase();
    const sentToday = Number((store.db.prepare("SELECT count(*) n FROM ob_messages WHERE workspace=? AND mailbox=? AND status='sent' AND sent_at>?").get(w, a.id, now() - DAY) as any).n);
    const dailyLimit = s?.daily_limit ?? 30;
    const gradual = s ? !!s.gradual : true;
    const daysSent = Number((store.db.prepare("SELECT count(DISTINCT sent_at/86400000) n FROM ob_messages WHERE workspace=? AND mailbox=? AND status='sent' AND sent_at/86400000 < ?").get(w, a.id, Math.floor(now() / DAY)) as any).n);
    return {
      apiId: a.id as string,
      email,
      connected: !a.channel.error,
      enabled: s ? !!s.enabled : true,
      dailyLimit,
      gradual,
      todayLimit: gradual ? Math.min(dailyLimit, START_LIMIT + STEP_LIMIT * daysSent) : dailyLimit,
      bounceLimit: (s?.bounce_limit ?? 5) as number,
      pausedAt: (s?.paused_at ?? null) as number | null,
      pauseReason: (s?.pause_reason ?? "") as string,
      resumedAt: (s?.resumed_at ?? 0) as number,
      gapSeconds: s?.gap_seconds ?? 180,
      fromName: s?.from_name ?? "",
      signature: s?.signature ?? "",
      sentToday,
      error: s?.error ?? (a.channel.error ? String(a.channel.error) : null),
    };
  });
}
export function saveMailbox(store: Store, i: Identity, apiId: string, input: any) {
  const m = mailboxes(store, i.workspace).find((x) => x.apiId === apiId);
  if (!m) throw fail("No such mailbox.", 404);
  const next = {
    enabled: typeof input.enabled === "boolean" ? input.enabled : m.enabled,
    dailyLimit: input.dailyLimit !== undefined ? Math.max(1, Math.min(2000, Math.round(Number(input.dailyLimit) || 0))) : m.dailyLimit,
    gapSeconds: input.gapSeconds !== undefined ? Math.max(30, Math.min(3600, Math.round(Number(input.gapSeconds) || 0))) : m.gapSeconds,
    gradual: typeof input.gradual === "boolean" ? input.gradual : m.gradual,
    bounceLimit: input.bounceLimit !== undefined ? Math.max(1, Math.min(20, Number(input.bounceLimit) || 5)) : m.bounceLimit,
    fromName: typeof input.fromName === "string" ? input.fromName.trim().slice(0, 100) : m.fromName,
    signature: typeof input.signature === "string" ? input.signature.slice(0, 2000) : m.signature,
  };
  store.db
    .prepare(`INSERT INTO ob_mailboxes(workspace,api_id,email,enabled,daily_limit,gap_seconds,from_name,signature,gradual,bounce_limit) VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(workspace,api_id) DO UPDATE SET email=excluded.email, enabled=excluded.enabled, daily_limit=excluded.daily_limit, gap_seconds=excluded.gap_seconds,
      from_name=excluded.from_name, signature=excluded.signature, gradual=excluded.gradual, bounce_limit=excluded.bounce_limit, error=NULL`)
    .run(i.workspace, apiId, m.email, next.enabled ? 1 : 0, next.dailyLimit, next.gapSeconds, next.fromName, next.signature, next.gradual ? 1 : 0, next.bounceLimit);
  store.audit(i.workspace, i.user, "outreach.mailbox-changed", m.email);
  return mailboxes(store, i.workspace).find((x) => x.apiId === apiId);
}
// Send again after a pause for bounces. Only emails sent from now on count towards the next one.
export function resumeMailbox(store: Store, i: Identity, apiId: string) {
  const m = mailboxes(store, i.workspace).find((x) => x.apiId === apiId);
  if (!m) throw fail("No such mailbox.", 404);
  if (m.pausedAt) {
    store.db.prepare("UPDATE ob_mailboxes SET paused_at=NULL, pause_reason=NULL, resumed_at=? WHERE workspace=? AND api_id=?").run(now(), i.workspace, apiId);
    store.audit(i.workspace, i.user, "outreach.mailbox-resumed", m.email);
  }
  return mailboxes(store, i.workspace).find((x) => x.apiId === apiId);
}
// Engine bookkeeping per mailbox (created on first use).
export function mailboxRow(store: Store, w: string, apiId: string, email: string) {
  store.db.prepare("INSERT OR IGNORE INTO ob_mailboxes(workspace,api_id,email) VALUES(?,?,?)").run(w, apiId, email);
  return store.db.prepare("SELECT * FROM ob_mailboxes WHERE workspace=? AND api_id=?").get(w, apiId) as any;
}

// ── Replies and activity ─────────────────────────────────────────────────────
export function addEvent(store: Store, e: { workspace: string; campaign_id?: number | null; enrollment_id?: number | null; message_id?: number | null; type: string; detail?: unknown; at?: number }) {
  store.db
    .prepare("INSERT INTO ob_events(workspace,campaign_id,enrollment_id,message_id,type,detail,at) VALUES(?,?,?,?,?,?,?)")
    .run(e.workspace, e.campaign_id ?? null, e.enrollment_id ?? null, e.message_id ?? null, e.type, JSON.stringify(e.detail ?? {}), e.at ?? now());
}
export function inbox(store: Store, w: string, q: { type?: unknown; offset?: unknown }) {
  const types = q.type === "all" ? ["reply", "auto_reply", "bounce", "unsubscribe"] : q.type === "bounce" ? ["bounce"] : q.type === "unsubscribe" ? ["unsubscribe"] : ["reply", "auto_reply"];
  const rows = store.db
    .prepare(`SELECT ev.id, ev.type, ev.detail, ev.at, ev.campaign_id, c.name campaign, l.email, l.first_name, l.last_name, l.company, e.mailbox
      FROM ob_events ev LEFT JOIN ob_campaigns c ON c.id=ev.campaign_id LEFT JOIN ob_enrollments e ON e.id=ev.enrollment_id LEFT JOIN ob_leads l ON l.id=e.lead_id
      WHERE ev.workspace=? AND ev.type IN (${types.map(() => "?").join(",")}) ORDER BY ev.at DESC LIMIT 100 OFFSET ?`)
    .all(w, ...types, Math.max(0, Number(q.offset) || 0)) as any[];
  return { events: rows.map((r) => ({ ...r, detail: JSON.parse(r.detail || "{}") })) };
}
export function overview(store: Store, w: string) {
  const n = (sql: string, ...a: unknown[]) => Number((store.db.prepare(sql).get(w, ...(a as any[])) as any).n) || 0;
  const since = now() - 7 * DAY;
  return {
    leads: n("SELECT count(*) n FROM ob_leads WHERE workspace=?"),
    active: n("SELECT count(*) n FROM ob_campaigns WHERE workspace=? AND status='active' AND deleted_at IS NULL"),
    review: n("SELECT count(*) n FROM ob_messages m JOIN ob_campaigns c ON c.id=m.campaign_id WHERE m.workspace=? AND m.status='draft' AND c.deleted_at IS NULL"),
    sent7: n("SELECT count(*) n FROM ob_messages WHERE workspace=? AND status='sent' AND sent_at>?", since),
    replies7: n("SELECT count(*) n FROM ob_events WHERE workspace=? AND type='reply' AND at>?", since),
  };
}
