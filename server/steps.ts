// The key steps of each workspace, once each with the time and where the signup came from: signed up,
// first app or agent connected, first successful result, subscribed, cancelled. They come from the
// workspace's own event log (Store.audit), plus three places that have no event of their own. Only the
// step, the time and the source are kept: never a prompt, an email's text, a lead or any name.
import type { Store } from "./store.js";

export const STEPS = ["signed_up", "connected", "first_result", "subscribed", "cancelled"] as const;
export type Step = (typeof STEPS)[number];

// What an event in the log means. `detail` is only looked at, for whether it worked, and not kept.
const stepOf = (action: string, detail: string): Step | undefined => {
  switch (action) {
    case "account.created":
      return "signed_up";
    case "api.added":
    case "channel.connected":
    case "connection.authorized":
    case "agent.authorized":
      return "connected";
    case "connection.tested":
      return / · Connected$/.test(detail) ? "connected" : undefined;
    case "tool.called":
    case "instant.call":
    case "ai.generate":
    case "workflow.ran":
      return "first_result";
    case "browser.run":
      return detail.startsWith("failed") ? undefined : "first_result";
    case "api.request":
      return / · 2\d\d$/.test(detail) ? "first_result" : undefined;
    case "billing.paid":
      return "subscribed";
    case "billing.cancelled":
      return "cancelled";
  }
};

const done = new WeakMap<Store, Set<string>>();
export function initSteps(store: Store) {
  if (done.has(store)) return;
  done.set(store, new Set());
  store.db.exec(`CREATE TABLE IF NOT EXISTS key_steps(workspace TEXT NOT NULL, step TEXT NOT NULL, at INTEGER NOT NULL, source TEXT, PRIMARY KEY(workspace, step)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS key_steps_at ON key_steps(at);`);
  // When recording began: what an older workspace connected or ran long ago isn't a first step today.
  store.db.prepare("INSERT OR IGNORE INTO key_steps(workspace,step,at) VALUES('','recording',?)").run(Date.now());
  store.onAudit = (w, action, detail) => {
    // Taking back a cancellation takes back the step.
    if (action === "billing.kept") {
      store.db.prepare("DELETE FROM key_steps WHERE workspace=? AND step='cancelled'").run(w);
      done.get(store)!.delete(`${w} cancelled`);
      return;
    }
    const step = stepOf(action, detail);
    if (step) recordStep(store, w, step);
  };
}

export function recordStep(store: Store, w: string, step: Step) {
  const seen = done.get(store);
  const key = `${w} ${step}`;
  if (!seen || !w || seen.has(key)) return;
  try {
    // An organization's steps carry the source of the person who made it.
    const from = store.db
      .prepare("SELECT created_at, signup_source FROM accounts WHERE workspace=? UNION ALL SELECT o.created_at, a.signup_source FROM orgs o LEFT JOIN accounts a ON a.id=o.created_by WHERE o.id=? LIMIT 1")
      .get(w, w) as { created_at: number; signup_source: string | null } | undefined;
    if (!from) return;
    const began = (store.db.prepare("SELECT at FROM key_steps WHERE workspace='' AND step='recording'").get() as { at: number }).at;
    if ((step === "connected" || step === "first_result") && from.created_at < began) return void seen.add(key);
    store.db.prepare("INSERT OR IGNORE INTO key_steps(workspace,step,at,source) VALUES(?,?,?,?)").run(w, step, Date.now(), from.signup_source);
    seen.add(key);
  } catch (error) {
    // Counting never gets in the way of the thing it counts.
    console.warn(`[${new Date().toISOString()}] key step not recorded: ${String((error as Error).message).slice(0, 200)}`);
  }
}

// For the admin portal: how many workspaces reached each step, by the week they did and by source.
export function stepCounts(store: Store, from: number) {
  initSteps(store);
  const sums = STEPS.map((s) => `SUM(step='${s}') AS ${s}`).join(", ");
  const by = (key: string, order: string) =>
    store.db.prepare(`SELECT ${key} AS key, ${sums} FROM key_steps WHERE workspace<>'' AND at>=? GROUP BY 1 ORDER BY ${order} LIMIT 60`).all(from) as ({ key: string } & Record<Step, number>)[];
  return {
    // Weeks start on Monday.
    byWeek: by("strftime('%Y-%m-%d', at/1000, 'unixepoch', '-6 days', 'weekday 1')", "key DESC"),
    bySource: by("COALESCE(json_extract(source,'$.source'), json_extract(source,'$.ref'), CASE WHEN source IS NULL THEN 'Not recorded' ELSE 'Direct' END)", "signed_up DESC, key"),
  };
}
