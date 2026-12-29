// Settings → Plan: the workspace's monthly plan, its next payment, and invoices. Paying, changing the
// card and invoices all happen on (or come from) Dodo Payments; no card details here.
import { useEffect, useState } from "react";
import { LoaderCircle } from "./icons";

type Data = Record<string, any>;
type Call = (path: string, body?: unknown, method?: string) => Promise<any>;
const FEATURES: Record<string, string> = {
  "outreach.campaigns": "Outreach campaigns",
  "seo.schedules": "Scheduled SEO and AI visibility checks",
  "workflows.schedules": "Scheduled workflows",
};
const day = (t: number) => new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export function PlanSettings({ call, canConfigure, onChanged }: { call: Call; canConfigure: boolean; onChanged: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let live = true;
    const params = new URLSearchParams(window.location.search);
    const order = params.get("plan_order");
    call("/billing").then((d) => live && setData(d), (e) => live && setError(e.message));
    if (order) {
      // Back from checkout: ask until the payment is confirmed.
      params.delete("plan_order");
      history.replaceState(null, "", `${window.location.pathname}${params.toString() ? `?${params}` : ""}${window.location.hash}`);
      setNotice("Checking your payment…");
      void (async () => {
        for (let i = 0; i < 20 && live; i++) {
          try {
            const r = await call(`/billing/checkouts/${encodeURIComponent(order)}/check`, {});
            if (!live) return;
            if (r.status !== "open") {
              setData(r);
              setNotice(r.status === "paid" ? "Payment received. Your plan is on." : "This checkout wasn't completed. You were not subscribed.");
              onChanged();
              return;
            }
          } catch (e) {
            if (live) setNotice((e as Error).message);
            return;
          }
          await new Promise((r) => setTimeout(r, 3000));
        }
        if (live) setNotice("The payment isn't confirmed yet. If you paid, the plan turns on by itself within a few minutes.");
      })();
    }
    return () => {
      live = false;
    };
  }, []);
  if (!data) return error ? <div className="error">{error}</div> : <p className="muted"><LoaderCircle size={15} className="spin" /> Loading…</p>;
  const run = async (name: string, fn: () => Promise<any>) => {
    setBusy(name);
    setError("");
    try {
      const r = await fn();
      if (r?.url) return window.location.assign(r.url);
      setData(r);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const s = data.subscription;
  const ongoing = s && ["active", "on_hold", "past_due"].includes(s.status);
  const state = !s ? null : s.paymentFailed ? ["bad", "Payment failed"] : s.active ? (s.cancelAtEnd ? ["pending", "Cancelled"] : ["good", "Active"]) : ["", "Ended"];
  return (
    <>
      {s && (
        <section className="setting-section">
          <h3>Your plan</h3>
          <div className="wf-stats ai-stats">
            <div className="wf-stat"><small>Plan</small><strong>{s.name}</strong></div>
            <div className="wf-stat"><small>Status</small><strong><span className={`status ${state![0]}`}><i />{state![1]}</span></strong></div>
            <div className="wf-stat"><small>{s.active ? (s.cancelAtEnd ? "Ends" : s.paymentFailed ? "Stays on until" : "Next payment") : "Ended"}</small><strong>{day(s.paymentFailed || !s.active ? s.accessUntil : s.periodEnd)}</strong></div>
          </div>
          <p className="muted ai-note">
            {s.paymentFailed
              ? "The last payment didn't go through. Update the card to pay it and keep the plan. Nothing you made is deleted if it ends."
              : s.active && s.cancelAtEnd
                ? "You won't be charged again. The plan stays on until the end of the month you paid for, and your data is kept after that."
                : s.active
                  ? "Renews every month until you cancel."
                  : "Campaigns and schedules are paused. Your data is kept, and they carry on when you subscribe again."}
          </p>
          {canConfigure && ongoing && (
            <div className="plan-actions">
              <button className={s.paymentFailed ? "primary" : "secondary"} disabled={!!busy} onClick={() => run("card", () => call("/billing/card", {}))}>{busy === "card" ? "Opening…" : "Update card"}</button>
              {s.cancelAtEnd
                ? <button className="secondary" disabled={!!busy} onClick={() => run("keep", () => call("/billing/keep", {}))}>Keep plan</button>
                : <button className="danger" disabled={!!busy} onClick={() => confirm(s.paymentFailed ? "Cancel the plan? The failed payment won't be tried again." : `Cancel the plan? It stays on until ${day(s.periodEnd)}, and you won't be charged again.`) && run("cancel", () => call("/billing/cancel", {}))}>Cancel plan</button>}
            </div>
          )}
        </section>
      )}
      {!ongoing && data.plans.map((p: Data) => (
        <section className="setting-section" key={p.id}>
          <h3>{s ? "Subscribe again" : "Subscribe"}</h3>
          <div className="plan-card">
            <strong>{p.name}</strong>
            <span>${p.priceUsd} a month for the whole workspace</span>
            <ul>
              {p.features.map((f: string) => <li key={f}>{FEATURES[f] || f}</li>)}
              {p.includedCreditUsd > 0 && <li>${p.includedCreditUsd} of credit every month for data and AI models</li>}
            </ul>
            {data.canSubscribe
              ? <button className="primary" disabled={!canConfigure || !!busy} onClick={() => run(p.id, () => call("/billing/subscribe", { plan: p.id }))}>{busy === p.id ? "Opening…" : `Subscribe to ${p.name}`}</button>
              : <small>Plans can't be bought on this OrbytLink server yet.</small>}
            {data.payg && !s && <small>Everything else works without a plan: you pay for data and AI models from credit you add.</small>}
            <small>{canConfigure ? "Paid by card in US dollars on Dodo Payments' secure page. Tax is added where it applies. Cancel any time." : "Only workspace admins can manage the plan."}{data.testMode ? " Test mode: no real money moves." : ""}</small>
          </div>
        </section>
      ))}
      {notice && <p className="ai-note" role="status">{notice}</p>}
      {error && <div className="error">{error}</div>}
      {data.invoices.length > 0 && (
        <section className="setting-section">
          <h3>Invoices</h3>
          <div className="table-scroll">
            <table className="models-table">
              <thead><tr><th>Month from</th><th>Paid</th><th><span className="sr-only">Invoice</span></th></tr></thead>
              <tbody>
                {data.invoices.map((v: Data) => (
                  <tr key={v.id}>
                    <td>{day(v.starts_at)}</td>
                    <td>{usd(v.amount_cents)}</td>
                    <td>{canConfigure && <a className="text-button" href={`/api/billing/invoices/${encodeURIComponent(v.id)}`} download>Download invoice</a>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
