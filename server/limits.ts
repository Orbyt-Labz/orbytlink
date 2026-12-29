import type { Store } from "./store.js";
import { billingLink, currentPlan, initBilling } from "./billing.js";
import { activePlans, billingEnabled, existingWorkspaceDate, FEATURES, paygEnabled, type Feature } from "./plans.js";

// What a workspace may do. The one check behind the app's screens, the MCP tools and the background
// jobs: they call the same functions, and those call requirePlan() (to refuse) or mayUse() (to pause).
// The rules and prices are in plans.ts.
//
// `feature` left out asks whether the workspace may use OrbytLink at all, which matters only with
// PAYG_ENABLED off.

// When billing was first switched on here. Workspaces older than that are "existing" ones.
export function billingSince(store: Store): number {
  initBilling(store);
  store.db.prepare("INSERT OR IGNORE INTO billing_meta(key,value) VALUES('billing_since',?)").run(String(Date.now()));
  return Number((store.db.prepare("SELECT value FROM billing_meta WHERE key='billing_since'").get() as { value: string }).value);
}
const createdAt = (store: Store, w: string) =>
  (store.db.prepare("SELECT created_at t FROM orgs WHERE id=? UNION ALL SELECT created_at t FROM accounts WHERE workspace=? LIMIT 1").get(w, w) as { t: number } | undefined)?.t ?? 0;
function keepsOldAccess(store: Store, w: string, now: number) {
  if (createdAt(store, w) >= billingSince(store)) return false;
  const until = existingWorkspaceDate();
  return until === null || now < until;
}

export function mayUse(store: Store, w: string, feature?: Feature, now = Date.now()): boolean {
  if (!billingEnabled()) return true;
  const plan = currentPlan(store, w, now);
  if (plan && (!feature || plan.features.includes(feature))) return true;
  if (!feature && paygEnabled()) return true;
  return keepsOldAccess(store, w, now);
}
export function limitMessage(feature?: Feature) {
  const plan = activePlans().find((p) => !feature || p.features.includes(feature));
  const name = plan ? `the ${plan.name} plan ($${plan.priceUsd} a month)` : "a plan";
  return `${feature ? `${FEATURES[feature]} need` : "This workspace needs"} ${name}. A workspace admin can turn it on at ${billingLink()}. Everything you've made is kept.`;
}
export function requirePlan(store: Store, w: string, feature?: Feature) {
  if (!mayUse(store, w, feature)) throw Object.assign(new Error(limitMessage(feature)), { safe: true, status: 402, needsPlan: true });
}

// What is on hold for want of a plan, for the notice at the top of the app.
export function pausedWork(store: Store, w: string) {
  if (!billingEnabled()) return [];
  const n = (sql: string) => Number((store.db.prepare(sql).get(w) as { n: number }).n);
  const counts: Record<Feature, () => number> = {
    "outreach.campaigns": () => n("SELECT count(*) n FROM ob_campaigns WHERE workspace=? AND status='active' AND deleted_at IS NULL"),
    "seo.schedules": () =>
      n("SELECT count(*) n FROM seo_projects WHERE workspace=? AND deleted_at IS NULL AND (rank_schedule<>'off' OR ai_schedule<>'off' OR audit_schedule<>'off')") +
      n("SELECT count(*) n FROM seo_local_grids WHERE workspace=? AND deleted_at IS NULL AND schedule<>'off'"),
    "workflows.schedules": () => n("SELECT count(*) n FROM workflow_schedule WHERE workspace=?"),
  };
  return (Object.keys(FEATURES) as Feature[]).filter((f) => !mayUse(store, w, f) && counts[f]() > 0).map((f) => FEATURES[f]);
}
