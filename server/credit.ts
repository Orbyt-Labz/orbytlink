import type { Store } from "./store.js";

// A workspace's credit, in micro-dollars, in two pots:
//   included    comes with a paid month of the plan and ends with that month
//   purchased   bought (or given by the operator); doesn't expire
// Every paid feature goes through take() before a call and give() after it, so included credit is
// always spent first and what isn't used goes back to the pot it came from.
export type Hold = { w: string; micro: number; included: number; period: string | null };
type Included = { id: "current"; period: string; granted: number; micro: number; expiresAt: number };

const find = (store: Store, w: string, kind: string, id: string) => store.list(w, kind).find((r) => r.id === id);
const included = (store: Store, w: string, now = Date.now()) => {
  const r = find(store, w, "ai_included", "current") as unknown as Included | undefined;
  return r && r.expiresAt > now ? r : undefined;
};
export function creditOf(store: Store, w: string) {
  const inc = included(store, w);
  const purchased: number = find(store, w, "ai_credits", "balance")?.micro || 0;
  return { purchased, included: inc?.micro ?? 0, includedGranted: inc?.granted ?? 0, includedUntil: inc?.expiresAt ?? null };
}
export const addPurchased = (store: Store, w: string, micro: number) =>
  store.put(w, "ai_credits", { id: "balance", micro: (find(store, w, "ai_credits", "balance")?.micro || 0) + micro });

// A paid month's credit replaces whatever was left of the last one. Called once per payment (billing.ts).
export function grantIncluded(store: Store, w: string, micro: number, period: string, expiresAt: number) {
  store.put(w, "ai_included", { id: "current", period, granted: micro, micro, expiresAt });
  store.put(w, "ai_ledger", { type: "included", micro, by: "plan", note: `Until ${new Date(expiresAt).toISOString().slice(0, 10)}`, createdAt: new Date().toISOString() });
}
function spend(store: Store, w: string, micro: number): number {
  const inc = included(store, w);
  const fromIncluded = Math.min(micro, inc?.micro ?? 0);
  if (fromIncluded > 0) store.put(w, "ai_included", { ...inc!, micro: inc!.micro - fromIncluded });
  if (micro > fromIncluded) addPurchased(store, w, fromIncluded - micro);
  return fromIncluded;
}
// Set aside what a call may cost. The caller has checked there is enough.
export function take(store: Store, w: string, micro: number): Hold {
  const period = included(store, w)?.period ?? null;
  return { w, micro, included: spend(store, w, micro), period };
}
// The call is over and cost `charged`: give back the rest. Returns how much of it included credit paid.
export function give(store: Store, hold: Hold, charged: number): number {
  addPurchased(store, hold.w, hold.micro - hold.included);
  const inc = included(store, hold.w);
  if (!hold.included || inc?.period === hold.period) {
    if (hold.included) store.put(hold.w, "ai_included", { ...inc!, micro: inc!.micro + hold.included });
    return spend(store, hold.w, charged);
  }
  // The month ended while the call ran: what was set aside from it still pays for this call, and the
  // rest of it is gone with the month.
  const old = Math.min(charged, hold.included);
  return old + spend(store, hold.w, charged - old);
}
