// Is it safe to keep sending? For each mailbox and domain: bounces, replies and unsubscribes, the
// domain's email records (SPF, DKIM, DMARC), and a status with the reason and what to do about it.
// A mailbox whose emails bounce too much stops sending until an admin resumes it (pauseIfBouncing).
import { promises as dnsPromises } from "node:dns";
import type { Store } from "../store.js";
import { DAY, mailboxes } from "./service.js";

export const MIN_SENT = 20; // fewer than this says too little to judge bounces by
const UNSUBSCRIBE_HIGH = 2; // percent of people contacted
type Txt = (name: string) => Promise<string[][]>;
const resolver = new dnsPromises.Resolver({ timeout: 2500, tries: 2 });
const realTxt: Txt = (name) => resolver.resolveTxt(name);
let txt = realTxt;
export const setTxt = (fn: Txt | null) => (txt = fn ?? realTxt); // tests

// ── The domain's records ─────────────────────────────────────────────────────
export type Check = { id: "spf" | "dkim" | "dmarc"; ok: boolean | null; found: string; fix?: string; record?: { name: string; value: string } }; // ok null: couldn't look
const PERSONAL = new Set(["gmail.com", "googlemail.com"]);
// The TXT records at a name: none is an answer, a lookup that failed is not.
async function records(name: string) {
  try {
    return (await txt(name)).map((r) => r.join(""));
  } catch (error) {
    if (["ENOTFOUND", "ENODATA"].includes(String((error as any).code))) return [];
    throw error;
  }
}
const isSpf = (r: string) => /^v=spf1(\s|$)/i.test(r);
async function allowsGoogle(spf: string, budget: { left: number }): Promise<boolean> {
  const parts = [...spf.matchAll(/(?:^|\s)[+]?(?:include:|redirect=)([^\s]+)/gi)].map((m) => m[1].toLowerCase());
  if (parts.some((p) => p === "_spf.google.com" || p === "aspmx.googlemail.com")) return true;
  for (const p of parts) {
    if (budget.left-- <= 0) return false; // mail servers stop after 10 lookups too
    const next = (await records(p)).find(isSpf);
    if (next && (await allowsGoogle(next, budget))) return true;
  }
  return false;
}
const unknown = (id: Check["id"]): Check => ({ id, ok: null, found: "Couldn't look this up just now." });
export async function checkDomain(domain: string): Promise<Check[]> {
  const spf = async (): Promise<Check> => {
    const all = (await records(domain)).filter(isSpf);
    if (!all.length) return { id: "spf", ok: false, found: "No SPF record.", fix: "Add this TXT record. If other services send for you, include them in the same record.", record: { name: domain, value: "v=spf1 include:_spf.google.com ~all" } };
    if (all.length > 1) return { id: "spf", ok: false, found: `${all.length} SPF records. Only one is allowed.`, fix: "Merge them into one." };
    if (!(await allowsGoogle(all[0], { left: 10 }))) return { id: "spf", ok: false, found: "The SPF record doesn't include Google.", fix: "Add this to your SPF record, before its last part.", record: { name: domain, value: "include:_spf.google.com" } };
    return { id: "spf", ok: true, found: "Google may send for this domain." };
  };
  const dkim = async (): Promise<Check> => {
    const key = (await records(`google._domainkey.${domain}`)).find((r) => /(^|;)\s*p=/i.test(r));
    if (key && /(^|;)\s*p=\s*[A-Za-z0-9+/]/i.test(key)) return { id: "dkim", ok: true, found: "Google's signing key is published." };
    return { id: "dkim", ok: false, found: "No key under Google's usual name (google._domainkey).", fix: "In Google Admin, go to Apps → Google Workspace → Gmail → Authenticate email. Generate a key, add it to your DNS, then start authentication. Already done under another name? You can ignore this." };
  };
  const dmarc = async (): Promise<Check> => {
    // A subdomain without its own record follows its parent's.
    const labels = domain.split(".");
    for (let i = 0; i <= Math.max(0, labels.length - 2); i++) {
      const r = (await records(`_dmarc.${labels.slice(i).join(".")}`)).find((x) => /^v=DMARC1/i.test(x));
      if (r) return { id: "dmarc", ok: true, found: `Policy: ${/(?:^|;)\s*p=\s*(\w+)/i.exec(r)?.[1]?.toLowerCase() ?? "none"}.` };
    }
    return { id: "dmarc", ok: false, found: "No DMARC record.", fix: "Add this TXT record.", record: { name: `_dmarc.${domain}`, value: "v=DMARC1; p=none" } };
  };
  return Promise.all([spf().catch(() => unknown("spf")), dkim().catch(() => unknown("dkim")), dmarc().catch(() => unknown("dmarc"))]);
}
// Looked up once a day per domain; a failed lookup is tried again after 10 minutes.
async function domainChecks(store: Store, domain: string, force: boolean) {
  if (PERSONAL.has(domain)) return { checks: [] as Check[], checkedAt: null };
  const row = store.db.prepare("SELECT checks, checked_at FROM ob_domains WHERE domain=?").get(domain) as { checks: string; checked_at: number } | undefined;
  const had = row ? (JSON.parse(row.checks) as Check[]) : [];
  const keep = force ? 15_000 : had.some((c) => c.ok === null) ? 10 * 60_000 : DAY;
  if (row && Date.now() - row.checked_at < keep) return { checks: had, checkedAt: row.checked_at };
  const checks = await checkDomain(domain);
  const at = Date.now();
  store.db.prepare("INSERT INTO ob_domains(domain,checks,checked_at) VALUES(?,?,?) ON CONFLICT(domain) DO UPDATE SET checks=excluded.checks, checked_at=excluded.checked_at").run(domain, JSON.stringify(checks), at);
  return { checks, checkedAt: at };
}

// ── What happened to the emails ──────────────────────────────────────────────
const has = (type: string) => `EXISTS(SELECT 1 FROM ob_events v WHERE v.message_id=m.id AND v.type='${type}')`;
const SUMS = `count(*) AS sent, count(DISTINCT m.enrollment_id) AS people, COALESCE(SUM(${has("bounce")}),0) AS bounced,
  count(DISTINCT CASE WHEN ${has("reply")} THEN m.enrollment_id END) AS replied, count(DISTINCT CASE WHEN ${has("unsubscribe")} THEN m.enrollment_id END) AS unsubscribed`;
type Counts = { sent: number; people: number; bounced: number; replied: number; unsubscribed: number };
const counts = (store: Store, w: string, boxes: string[], from: number) =>
  store.db
    .prepare(`SELECT ${SUMS} FROM ob_messages m WHERE m.workspace=? AND m.status='sent' AND m.sent_at>? AND m.mailbox IN (SELECT value FROM json_each(?))`)
    .get(w, from, JSON.stringify(boxes)) as Counts;
const percent = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);

// Emails sent in the last 7 days, or since an admin resumed the mailbox: old bounces don't pause it again.
const windowFrom = (box: { resumedAt: number }, now: number) => Math.max(now - 7 * DAY, box.resumedAt);
export function pauseIfBouncing(store: Store, w: string, apiId: string, now = Date.now()) {
  const box = mailboxes(store, w).find((b) => b.apiId === apiId);
  if (!box || box.pausedAt) return false;
  const c = counts(store, w, [apiId], windowFrom(box, now));
  if (c.sent < MIN_SENT || (c.bounced / c.sent) * 100 < box.bounceLimit) return false;
  const reason = `${c.bounced} of the last ${c.sent} emails bounced (${percent(c.bounced, c.sent)}%).`;
  store.db.prepare("UPDATE ob_mailboxes SET paused_at=?, pause_reason=? WHERE workspace=? AND api_id=?").run(now, reason, w, apiId);
  store.audit(w, "OrbytLink", "outreach.mailbox-paused", `${box.email} · ${reason}`);
  return true;
}

// ── The report ───────────────────────────────────────────────────────────────
type Level = "good" | "attention" | "risk" | "new";
type Note = { short: string; text: string; fix?: string }; // short: a few words for the table
export async function health(store: Store, w: string, force = false, now = Date.now()) {
  const boxes = mailboxes(store, w);
  const domainOf = (email: string) => email.split("@")[1] || "";
  const names = [...new Set(boxes.map((b) => domainOf(b.email)).filter((d) => /^[a-z0-9.-]+\.[a-z0-9-]+$/.test(d)))];
  const dns = new Map(await Promise.all(names.slice(0, 50).map(async (d) => [d, await domainChecks(store, d, force)] as const)));
  const bounceNote = (c: Counts, limit: number): [Level, Note] | undefined => {
    if (c.sent < MIN_SENT) return;
    const rate = (c.bounced / c.sent) * 100;
    const text = `${percent(c.bounced, c.sent)}% of emails bounced in 7 days.`;
    const short = `${percent(c.bounced, c.sent)}% bounced`;
    const fix = "Check the addresses on your list before you send more, and remove old or guessed ones.";
    if (rate >= limit) return ["risk", { short, text, fix }];
    if (rate >= limit / 2) return ["attention", { short, text, fix }];
  };
  const unsubscribeNote = (c: Counts): [Level, Note] | undefined =>
    c.people >= MIN_SENT && (c.unsubscribed / c.people) * 100 >= UNSUBSCRIBE_HIGH
      ? ["attention", { short: `${percent(c.unsubscribed, c.people)}% unsubscribed`, text: `${percent(c.unsubscribed, c.people)}% of people unsubscribed in 30 days.`, fix: "Narrow the list to people the email is relevant to, or change the message." }]
      : undefined;
  const status = (notes: [Level, Note][], sent: number): Level => (notes.some(([l]) => l === "risk") ? "risk" : notes.length ? "attention" : sent < MIN_SENT ? "new" : "good");
  const report = (c7: Counts, c30: Counts, notes: ([Level, Note] | undefined)[]) => {
    const all = notes.filter((x) => !!x);
    return { status: status(all, c30.sent), notes: all.map(([, n]) => n), sent7: c7.sent, bounceRate7: percent(c7.bounced, c7.sent), bounced7: c7.bounced, sent30: c30.sent, people30: c30.people, bounced30: c30.bounced, replyRate30: percent(c30.replied, c30.people), replied30: c30.replied, unsubscribeRate30: percent(c30.unsubscribed, c30.people), unsubscribed30: c30.unsubscribed };
  };
  const mine = boxes.map((b) => {
    const c7 = counts(store, w, [b.apiId], windowFrom(b, now));
    const c30 = counts(store, w, [b.apiId], now - 30 * DAY);
    const missing = (dns.get(domainOf(b.email))?.checks ?? []).filter((c) => c.ok === false).map((c) => c.id.toUpperCase());
    return {
      apiId: b.apiId,
      email: b.email,
      ...report(c7, c30, [
        b.pausedAt ? ["risk", { short: "Paused: too many bounces", text: `Paused: ${b.pauseReason}`, fix: "Check the addresses on your list, then resume. It pauses again if new emails keep bouncing." }] : bounceNote(c7, b.bounceLimit),
        !b.connected ? ["attention", { short: "Reconnect Gmail", text: "The Gmail sign-in no longer works.", fix: "Connect this Gmail account again." }] : b.error ? ["attention", { short: /connected again|reconnect/i.test(b.error) ? "Reconnect Gmail" : "Gmail error", text: b.error }] : undefined,
        unsubscribeNote(c30),
        missing.length ? ["attention", { short: "Domain needs setup", text: `${domainOf(b.email)} needs ${missing.join(" and ")}.`, fix: "See Domains below." }] : undefined,
      ]),
    };
  });
  const domains = names.map((d) => {
    const at = boxes.filter((b) => domainOf(b.email) === d);
    const ids = at.map((b) => b.apiId);
    const { checks, checkedAt } = dns.get(d) ?? { checks: [], checkedAt: null };
    const c7 = counts(store, w, ids, now - 7 * DAY), c30 = counts(store, w, ids, now - 30 * DAY);
    return {
      domain: d,
      managed: PERSONAL.has(d), // Google runs these records itself
      mailboxes: at.length,
      checks,
      checkedAt,
      ...report(c7, c30, [bounceNote(c7, Math.min(...at.map((b) => b.bounceLimit))), unsubscribeNote(c30), ...checks.filter((c) => c.ok === false).map((c): [Level, Note] => ["attention", { short: `${c.id.toUpperCase()} needs setup`, text: `${c.id.toUpperCase()}: ${c.found}`, fix: c.fix }])]),
    };
  });
  // By the week the emails went out (from Monday), newest first.
  const weeks = store.db
    .prepare(`SELECT strftime('%Y-%m-%d', m.sent_at/1000, 'unixepoch', '-6 days', 'weekday 1') AS week, ${SUMS} FROM ob_messages m WHERE m.workspace=? AND m.status='sent' AND m.sent_at>? GROUP BY week ORDER BY week DESC LIMIT 12`)
    .all(w, now - 84 * DAY) as ({ week: string } & Counts)[];
  return { mailboxes: mine, domains, weeks: weeks.map((r) => ({ ...r, bounceRate: percent(r.bounced, r.sent), replyRate: percent(r.replied, r.people), unsubscribeRate: percent(r.unsubscribed, r.people) })) };
}
