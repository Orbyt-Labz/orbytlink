// Who uses OrbytLink and how much, for the admin portal: one row per person, day and way in (the
// console, or an agent through /mcp), with sessions and actions. Only counts and times are kept, never
// what was asked, opened or written.
//
//   session   use with no gap of 30 minutes or more
//   action    in the console, a change; for an agent, a tool call
import type { Store } from "./store.js";
import type { Identity } from "./schema.js";

const GAP = 30 * 60_000;
const MINUTE = 60_000;
export type Via = "app" | "agent";
type Seen = { at: number; written: number };
const state = new WeakMap<Store, { ids: Map<string, string>; seen: Map<string, Seen> }>();
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

export function initActivity(store: Store) {
  if (state.has(store)) return;
  state.set(store, { ids: new Map(), seen: new Map() });
  store.db.exec(`CREATE TABLE IF NOT EXISTS user_activity(account_id TEXT NOT NULL, day TEXT NOT NULL, via TEXT NOT NULL, sessions INTEGER NOT NULL DEFAULT 0, actions INTEGER NOT NULL DEFAULT 0, last_at INTEGER NOT NULL, PRIMARY KEY(account_id, day, via)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS user_activity_day ON user_activity(day);`);
  const begun = store.db.prepare("SELECT last_at FROM user_activity WHERE account_id='' LIMIT 1").get();
  if (!begun) store.transaction(() => backfill(store));
}

const add = (store: Store, id: string, via: Via, at: number, sessions: number, actions: number) =>
  store.db
    .prepare("INSERT INTO user_activity(account_id,day,via,sessions,actions,last_at) VALUES(?,?,?,?,?,?) ON CONFLICT(account_id,day,via) DO UPDATE SET sessions=sessions+excluded.sessions, actions=actions+excluded.actions, last_at=max(last_at,excluded.last_at)")
    .run(id, dayOf(at), via, sessions, actions, at);

// Days before counting began, from each workspace's activity log. It has no page views, and keeps the
// newest 2,000 entries, so these days are a low estimate. Docs are left out: the log doesn't say
// whether a person or their agent edited them.
const AGENT = new Set(["tool.called", "tool.failed", "api.request", "instant.call", "ai.generate", "browser.run", "skill.used"]);
function backfill(store: Store) {
  const now = Date.now();
  const rows = store.db
    .prepare("SELECT a.id, json_extract(r.data,'$.action') AS action, json_extract(r.data,'$.createdAt') AS at FROM records r JOIN accounts a ON a.email=json_extract(r.data,'$.user') WHERE r.kind='audit' ORDER BY at")
    .all() as { id: string; action: string; at: string }[];
  const last = new Map<string, number>();
  for (const r of rows) {
    const at = Date.parse(r.at);
    if (!Number.isFinite(at) || r.action.startsWith("doc.")) continue;
    const via: Via = AGENT.has(r.action) ? "agent" : "app";
    const key = `${r.id} ${via}`;
    add(store, r.id, via, at, at - (last.get(key) ?? 0) >= GAP ? 1 : 0, 1);
    last.set(key, at);
  }
  store.db.prepare("INSERT INTO user_activity(account_id,day,via,last_at) VALUES('',?,'app',?)").run(dayOf(now), now);
}

export function recordActivity(store: Store, identity: Pick<Identity, "email" | "user">, via: Via, actions = 0, now = Date.now()) {
  const s = state.get(store);
  const email = identity.email || identity.user;
  if (!s || !email) return;
  try {
    let id = s.ids.get(email);
    if (!id) {
      id = (store.db.prepare("SELECT id FROM accounts WHERE email=?").get(email) as { id: string } | undefined)?.id;
      if (!id) return;
      s.ids.set(email, id);
    }
    const key = `${id} ${via}`;
    let seen = s.seen.get(key);
    if (!seen) {
      // After a restart, carry on the session that was going.
      const at = (store.db.prepare("SELECT max(last_at) AS at FROM user_activity WHERE account_id=? AND via=?").get(id, via) as { at: number | null }).at ?? 0;
      s.seen.set(key, (seen = { at, written: at }));
    }
    const fresh = now - seen.at >= GAP;
    const newDay = dayOf(now) !== dayOf(seen.written);
    seen.at = now;
    // Presence alone is written at most once a minute.
    if (!fresh && !actions && !newDay && now - seen.written < MINUTE) return;
    seen.written = now;
    add(store, id, via, now, fresh ? 1 : 0, actions);
  } catch (error) {
    // Counting never gets in the way of the request it counts.
    console.warn(`[${new Date().toISOString()}] activity not recorded: ${String((error as Error).message).slice(0, 200)}`);
  }
}

export function userActivity(store: Store, days: number, now = Date.now()) {
  initActivity(store);
  const DAY = 86_400_000;
  const from = dayOf(now - (days - 1) * DAY); // today counts as one of the days
  const fromAt = Date.parse(from);
  const one = (sql: string, ...args: (string | number)[]) => store.db.prepare(sql).get(...args) as Record<string, number>;
  const all = (sql: string, ...args: (string | number)[]) => store.db.prepare(sql).all(...args) as Record<string, any>[];
  const active = (n: number) => one("SELECT count(DISTINCT account_id) AS n FROM user_activity WHERE account_id<>'' AND day>=?", dayOf(now - (n - 1) * DAY)).n;
  const sums = "COALESCE(SUM(CASE WHEN via='app' THEN sessions END),0) AS appSessions, COALESCE(SUM(CASE WHEN via='agent' THEN sessions END),0) AS agentSessions, COALESCE(SUM(CASE WHEN via='agent' THEN actions END),0) AS toolCalls";
  const users = all(
    `SELECT a.id, a.name, a.email, a.created_at AS joined, a.disabled,
      COALESCE(json_extract(a.signup_source,'$.source'), json_extract(a.signup_source,'$.ref'), CASE WHEN a.signup_source IS NULL THEN 'Not recorded' ELSE 'Direct' END) AS source,
      (SELECT max(last_at) FROM user_activity u WHERE u.account_id=a.id) AS lastSeen,
      (SELECT count(*) FROM access_tokens t WHERE t.account_id=a.id AND t.expires>? AND t.last_used IS NOT NULL) AS agents,
      count(DISTINCT u.day) AS activeDays, ${sums}
     FROM accounts a LEFT JOIN user_activity u ON u.account_id=a.id AND u.day>=? GROUP BY a.id ORDER BY lastSeen DESC, a.created_at DESC LIMIT 500`,
    now,
    from,
  );
  return {
    days,
    since: one("SELECT last_at AS at FROM user_activity WHERE account_id=''").at,
    totals: {
      users: one("SELECT count(*) AS n FROM accounts").n,
      joined: one("SELECT count(*) AS n FROM accounts WHERE created_at>=?", fromAt).n,
      now: one("SELECT count(DISTINCT account_id) AS n FROM user_activity WHERE account_id<>'' AND last_at>=?", now - 5 * MINUTE).n,
      day: active(1),
      week: active(7),
      month: active(30),
      ...one(`SELECT ${sums} FROM user_activity WHERE account_id<>'' AND day>=?`, from),
    },
    byDay: all(`SELECT day, count(DISTINCT account_id) AS users, ${sums} FROM user_activity WHERE account_id<>'' AND day>=? GROUP BY day ORDER BY day DESC`, from),
    // Of the people who joined each week (from Monday), how many used it again 1 and 7 days later or more.
    returned: all(
      `SELECT strftime('%Y-%m-%d', a.created_at/1000, 'unixepoch', '-6 days', 'weekday 1') AS week, count(*) AS joined,
        SUM(EXISTS(SELECT 1 FROM user_activity u WHERE u.account_id=a.id AND u.day>=date(a.created_at/1000,'unixepoch','+1 day'))) AS day1,
        SUM(EXISTS(SELECT 1 FROM user_activity u WHERE u.account_id=a.id AND u.day>=date(a.created_at/1000,'unixepoch','+7 days'))) AS day7
       FROM accounts a GROUP BY week ORDER BY week DESC LIMIT 12`,
    ),
    // From the call log, which keeps each workspace's newest 1,000 calls.
    apps: all(
      `SELECT json_extract(data,'$.connection') AS app, count(*) AS calls, count(DISTINCT json_extract(data,'$.user')) AS users, SUM(json_extract(data,'$.status')='error') AS failed
       FROM records WHERE kind='calls' AND json_extract(data,'$.createdAt')>=? GROUP BY app ORDER BY calls DESC LIMIT 15`,
      new Date(fromAt).toISOString(),
    ),
    users: users.map((u) => ({ ...u, disabled: !!u.disabled })),
  };
}
