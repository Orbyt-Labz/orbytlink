// Everything about what is sold and to whom, in one place. Change prices, credit, features or the
// switches here (or in .env); billing.ts and the features only read it.
//
//   BILLING_ENABLED                  off by default: nothing is sold and nothing is limited
//   PAYG_ENABLED                     on by default: a workspace can use OrbytLink with no plan and pay for
//                                    data from prepaid credit. Off: every workspace needs a plan, and
//                                    pay-as-you-go wording is hidden
//   EXISTING_WORKSPACE_BILLING_DATE  workspaces made before billing first went on keep their access until
//                                    this date (YYYY-MM-DD, UTC). Empty: they are never locked
//   BILLING_GRACE_DAYS               days a plan stays on after a failed renewal, while it is retried (3)
export type Feature = "outreach.campaigns" | "seo.schedules" | "workflows.schedules";
export const FEATURES: Record<Feature, string> = {
  "outreach.campaigns": "Outreach campaigns",
  "seo.schedules": "Scheduled SEO and AI visibility checks",
  "workflows.schedules": "Scheduled workflows",
};
export type Plan = {
  id: string;
  name: string;
  active: boolean; // only active plans are shown or sold
  priceUsd: number; // a month, per workspace
  includedCreditUsd: number; // added each paid month
  features: Feature[];
  productEnv: string; // the .env variable holding its Dodo subscription product id
};
export const PLANS: Plan[] = [
  { id: "core", name: "Core", active: true, priceUsd: 110, includedCreditUsd: 15, features: ["outreach.campaigns", "seo.schedules", "workflows.schedules"], productEnv: "DODO_CORE_PRODUCT_ID" },
];

const flag = (name: string, fallback: boolean) => {
  const v = process.env[name]?.trim().toLowerCase();
  return v ? ["1", "true", "on", "yes"].includes(v) : fallback;
};
export const billingEnabled = () => flag("BILLING_ENABLED", false);
export const paygEnabled = () => flag("PAYG_ENABLED", true);
// The date existing workspaces lose their free access, in ms; null = never. A date that can't be
// read counts as empty, so a typo never locks anyone out.
export function existingWorkspaceDate(): number | null {
  const v = process.env.EXISTING_WORKSPACE_BILLING_DATE?.trim();
  const t = v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T00:00:00Z`) : NaN;
  if (v && !Number.isFinite(t)) console.warn("EXISTING_WORKSPACE_BILLING_DATE is not a YYYY-MM-DD date; ignoring it.");
  return Number.isFinite(t) ? t : null;
}
export const graceMs = () => {
  const v = process.env.BILLING_GRACE_DAYS?.trim();
  const n = v ? Number(v) : NaN;
  return (Number.isFinite(n) && n >= 0 && n <= 30 ? n : 3) * 86_400_000;
};
export const activePlans = () => PLANS.filter((p) => p.active);
export const planById = (id: string) => PLANS.find((p) => p.id === id);
export const productOf = (p: Plan) => process.env[p.productEnv]?.trim() || "";
