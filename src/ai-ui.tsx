// AI models in the console: a model's details with a charged "try it", and the workspace's
// AI credit (balance, monthly limit, recent usage). Calls go through OrbytLink's own gateway key;
// the browser only ever talks to /api/ai.
import { useEffect, useState } from "react";
import { LoaderCircle, Play } from "./icons";

type Data = Record<string, any>;
type Call = (path: string, body?: unknown, method?: string) => Promise<any>;
export type ModelRow = { id: string; name: string; provider: string; category: string; context: number | null; input: [string, string] | null; output: [string, string] | null; from?: boolean; callable?: boolean; decision?: boolean; task?: string };
export const dollars = (micro: number, digits = 2) => `$${(micro / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 6) })}`;
const price = (r: [string, string] | null, from?: boolean) => (r ? `${from ? "From " : ""}$${Number(r[0]).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })} / ${r[1]}` : "—");
// Only text models priced per token can be called for now; the server checks the same rule.
export const callable = (m: ModelRow) => m.callable ?? (m.category === "Text & reasoning" && m.input?.[1] === "1M tokens" && m.output?.[1] === "1M tokens");

export function ModelDetail({ model: m, ai, call, onSpent }: { model: ModelRow; ai: Data; call: Call; onSpent: () => void }) {
  const [prompt, setPrompt] = useState("");
  const [maxTokens, setMaxTokens] = useState(512);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const ready = ai.configured && ai.enabled && callable(m);
  const why = m.task
    ? `${m.decision ? "A decision model: it picks among options instead of writing text." : `A ${m.category.toLowerCase()} model.`} Agents call it through MCP with orbytlink__ai_generate (task "${m.task}", model "${m.id}"), billed to this workspace's AI credit.`
    : m.decision
    ? "A decision model: it picks among options instead of writing text. The browser uses these."
    : !callable(m)
    ? "This model is on the price list only: OrbytLink can't call it yet."
    : !ai.configured
      ? "AI models are not switched on for this OrbytLink server yet."
      : !ai.enabled
        ? "An admin has turned AI models off for this workspace (Settings → AI credit)."
        : "";
  return (
    <div className="form-body model-detail">
      <dl className="model-facts">
        <div><dt>Model ID</dt><dd><code>{m.id}</code></dd></div>
        <div><dt>Type</dt><dd>{m.category}</dd></div>
        <div><dt>Context</dt><dd>{m.context ? `${m.context.toLocaleString("en-US")} tokens` : "—"}</dd></div>
        <div><dt>Input</dt><dd>{price(m.input, m.from)}</dd></div>
        <div><dt>Output</dt><dd>{price(m.output, m.from)}</dd></div>
        <div><dt>Your AI credit</dt><dd>{dollars(ai.balance)}</dd></div>
      </dl>
      {why ? (
        <div className="info-row"><p>{why}</p></div>
      ) : (
        <>
          <div className="wf-section">
            <div className="wf-section-head"><h3>Use it</h3><small>Charged to this workspace’s AI credit at the price above.</small></div>
            <p className="muted model-use">
              Agents call <code>orbytlink__ai_generate</code> with <code>{`{ "model": "${m.id}", "prompt": "…" }`}</code>. In a workflow, add a step with the tool <em>Ask an AI model</em> and set <code>model</code> to <code>{m.id}</code>.
            </p>
          </div>
          <form
            className="wf-section"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError("");
              setResult(null);
              try {
                setResult(await call("/ai/try", { model: m.id, prompt, maxTokens }));
                onSpent();
              } catch (err) {
                setError((err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <div className="wf-section-head"><h3>Try it</h3><small>A real call: it uses credit.</small></div>
            <label className="field">
              <span>Prompt</span>
              <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} required maxLength={20_000} placeholder="Ask anything" />
            </label>
            <label className="field">
              <span>Longest reply</span>
              <select value={maxTokens} onChange={(e) => setMaxTokens(Number(e.target.value))}>
                {[256, 512, 1024, 4096].map((n) => <option key={n} value={n}>{n.toLocaleString("en-US")} tokens</option>)}
              </select>
              <small>You pay only for what is used.</small>
            </label>
            {error && <div className="error">{error}</div>}
            {result && (
              <div className="model-reply">
                <pre className="code-block wf-text">{result.text || "(empty reply)"}</pre>
                <small className="muted">{result.inputTokens.toLocaleString("en-US")} input and {result.outputTokens.toLocaleString("en-US")} output tokens · charged {dollars(result.costMicro, 6)}</small>
              </div>
            )}
            <div className="form-footer">
              <button className="primary" disabled={busy || !ready || !prompt.trim()}>{busy ? <LoaderCircle size={15} className="spin" /> : <Play size={13} />} Run</button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}


// Buying credit. The person pays on the provider's own page (Cashfree for rupees, Dodo Payments for
// dollars when it is set up; no card details here); coming back, we ask
// the server to check the order until the credit lands, so the balance is never stale.
const money = (n: number, currency: string) => new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(n);
const statusText: Record<string, string> = { created: "Waiting for payment", paid: "Paid", failed: "Failed", expired: "Expired", mismatch: "Needs review" };
declare global {
  interface Window {
    Cashfree?: (o: { mode: string }) => { checkout: (o: { paymentSessionId: string; redirectTarget: string }) => Promise<unknown> };
  }
}
const loadCashfree = () =>
  new Promise<void>((resolve, reject) => {
    if (window.Cashfree) return resolve();
    const el = document.createElement("script");
    el.src = "https://sdk.cashfree.com/js/v3/cashfree.js";
    el.onload = () => resolve();
    el.onerror = () => reject(new Error("Cashfree's payment page could not be loaded. Check your connection and try again."));
    document.head.appendChild(el);
  });
function BuyCredit({ call, canConfigure, onPaid }: { call: Call; canConfigure: boolean; onPaid: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [currency, setCurrency] = useState<"USD" | "INR">(typeof navigator !== "undefined" && /-IN$/i.test(navigator.language) ? "INR" : "USD");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // Rupee payments go through Cashfree, which needs a mobile number. Remembered in this browser only.
  const [phone, setPhone] = useState(() => {
    try {
      return localStorage.getItem("orbytlink:pay-phone") || "";
    } catch {
      return "";
    }
  });
  const load = () =>
    call("/payments").then((d: Data) => {
      setData(d);
      // On the first load, start on the currency the server suggests by country; always keep to one on offer.
      const offered: ("USD" | "INR")[] = d.currencies || [];
      const first = !data;
      setCurrency((c) => (first && offered.includes(d.suggested) ? d.suggested : offered.includes(c) ? c : offered[0] || c));
    }, (e) => setError(e.message));
  useEffect(() => {
    void load();
    // Back from the payment page: ?pay_order=<id> (older Cashfree orders used ?cf_order=). Check it now
    // and every few seconds until it settles.
    const params = new URLSearchParams(window.location.search);
    const order = params.get("pay_order") || params.get("cf_order");
    if (!order) return;
    params.delete("pay_order");
    params.delete("cf_order");
    history.replaceState(null, "", `${window.location.pathname}${params.toString() ? `?${params}` : ""}${window.location.hash}`);
    let live = true;
    setNotice("Checking your payment…");
    (async () => {
      for (let i = 0; i < 20 && live; i++) {
        try {
          const r = await call(`/payments/orders/${encodeURIComponent(order)}/check`, {});
          if (r.payment.status === "paid") {
            setNotice(`Payment received. $${r.payment.creditUsd} of credit was added.`);
            await load();
            onPaid();
            return;
          }
          if (r.payment.status !== "created") {
            setNotice(`This payment is ${statusText[r.payment.status]?.toLowerCase() || r.payment.status}. No credit was added.`);
            await load();
            return;
          }
        } catch (e) {
          setNotice((e as Error).message);
          return;
        }
        await new Promise((r) => setTimeout(r, 3000));
      }
      if (live) setNotice("Still waiting for the bank to confirm. Credit is added as soon as it does; this page will show it when you reload.");
    })();
    return () => {
      live = false;
    };
  }, []);
  if (!data) return null;
  const start = async (bundle: number) => {
    setBusy(String(bundle));
    setError("");
    try {
      const cashfree = data.providers?.[currency] === "cashfree";
      if (cashfree && !/^(\+?91|0)?[6-9]\d{9}$/.test(phone.replace(/[\s()-]/g, ""))) throw new Error("Enter your 10-digit mobile number to pay in rupees.");
      const order = await call("/payments/orders", { bundle, currency, ...(cashfree ? { phone } : {}) });
      if (cashfree)
        try {
          localStorage.setItem("orbytlink:pay-phone", phone.trim());
        } catch {
          // Storage can be unavailable; the number is then asked for again next time.
        }
      if (order.provider === "dodo") {
        window.location.assign(order.checkoutUrl);
        return;
      }
      await loadCashfree();
      await window.Cashfree!({ mode: order.mode }).checkout({ paymentSessionId: order.paymentSessionId, redirectTarget: "_self" });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  return (
    <section className="setting-section">
      <h3>Add credit</h3>
      {!data.enabled ? (
        <p className="muted ai-note">Online payments are not switched on for this OrbytLink server yet.</p>
      ) : (
        <>
          <div className="buy-head">
            <p className="muted ai-note">
              {data.providers?.[currency] === "dodo"
                ? "Pay by card on Dodo Payments' secure page. Tax added where it applies."
                : "Pay with a card, UPI or net banking on Cashfree's secure page."}{" "}
              Credit is added as soon as the payment clears.
              {(data.providers?.[currency] === "dodo" ? data.testMode?.dodo : data.testMode?.cashfree) ? " Test mode: no real money moves." : ""}
            </p>
            {/* The server offers one currency per country (rupees in India, dollars elsewhere); a switch only where it offers more. */}
            {(data.currencies || []).length > 1 && (
              <div className="segmented" role="radiogroup" aria-label="Currency">
                {([["INR", "₹ INR"], ["USD", "$ USD"]] as const).filter(([c]) => data.currencies.includes(c)).map(([c, label]) => (
                  <button type="button" role="radio" aria-checked={currency === c} className={currency === c ? "active" : ""} key={c} onClick={() => setCurrency(c)}>{label}</button>
                ))}
              </div>
            )}
          </div>
          {data.providers?.[currency] === "cashfree" && (
            <label className="field pay-phone">
              <span>Mobile number</span>
              <input type="tel" inputMode="tel" autoComplete="tel" maxLength={16} placeholder="98765 43210" value={phone} onChange={(e) => setPhone(e.target.value)} disabled={!canConfigure || !!busy} />
              <small>Cashfree sends UPI payment requests and your receipt to this number.</small>
            </label>
          )}
          <div className="bundle-grid">
            {data.bundles.map((b: Data) => {
              const q = b[currency];
              return (
                <button type="button" className="bundle" key={b.credit} disabled={!canConfigure || !!busy} onClick={() => void start(b.credit)} aria-label={`Add $${b.credit} of credit for ${money(q.total, currency)}`}>
                  <strong>${b.credit} credit</strong>
                  <span>{busy === String(b.credit) ? "Opening…" : money(q.total, currency)}</span>
                  <small>
                    {money(currency === "USD" ? q.credit : q.total - q.tax - q.fee, currency)} credit + {money(q.fee, currency)} processing{q.tax ? ` + ${money(q.tax, currency)} GST` : ""}{q.taxAtCheckout ? " + tax at checkout" : ""}
                  </small>
                </button>
              );
            })}
          </div>
          {!canConfigure && <p className="muted ai-note">Only workspace admins can add credit.</p>}
        </>
      )}
      {notice && <p className="ai-note" role="status">{notice}</p>}
      {error && <div className="error">{error}</div>}
      {data.history.length > 0 && (
        <div className="table-scroll">
          <table className="models-table">
            <thead><tr><th>Credit</th><th>Paid</th><th>Status</th><th>When</th></tr></thead>
            <tbody>
              {data.history.map((p: Data) => (
                <tr key={p.orderId}>
                  <td>${p.creditUsd}</td>
                  <td>{money(Number(p.amount), p.currency)}</td>
                  <td className="muted">{statusText[p.status] || p.status}</td>
                  <td className="muted">{new Date(p.paidAt || p.createdAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function AiCredit({ call, canBuy = true, canConfigure, onSaved }: { call: Call; canBuy?: boolean; canConfigure: boolean; onSaved: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [limit, setLimit] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = () =>
    call("/ai").then((d) => {
      setData(d);
      setEnabled(d.enabled);
      setLimit(d.monthlyLimit === null ? "" : String(d.monthlyLimit / 1_000_000));
    }, (e) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);
  if (!data) return error ? <div className="error">{error}</div> : <p className="muted"><LoaderCircle size={15} className="spin" /> Loading…</p>;
  return (
    <>
      <section className="setting-section">
        <h3>AI credit</h3>
        <div className="wf-stats ai-stats">
          <div className="wf-stat"><small>Balance</small><strong>{dollars(data.balance)}</strong></div>
          {data.includedUntil && (
            <>
              <div className="wf-stat"><small>Included, until {new Date(data.includedUntil).toLocaleDateString()}</small><strong>{dollars(data.included)}</strong></div>
              <div className="wf-stat"><small>Purchased, doesn’t expire</small><strong>{dollars(data.purchased)}</strong></div>
            </>
          )}
          <div className="wf-stat"><small>Spent this month</small><strong>{dollars(data.monthSpent)}</strong></div>
          <div className="wf-stat"><small>Monthly limit</small><strong>{data.monthlyLimit === null ? "None" : dollars(data.monthlyLimit)}</strong></div>
        </div>
        <p className="muted ai-note">
          {data.configured ? `Pays for AI models and paid tools.${data.includedUntil ? " Included credit is spent first and renews with your plan; what’s left of it doesn’t carry over." : ""}` : "AI models are not switched on for this OrbytLink server yet."}
        </p>
      </section>
      {canBuy && <BuyCredit call={call} canConfigure={canConfigure} onPaid={() => { void load(); onSaved(); }} />}
      {canConfigure && (
        <form
          className="setting-section"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            try {
              await call("/ai/settings", { enabled, monthlyLimitUsd: limit.trim() === "" ? null : Number(limit) }, "PUT");
              await load();
              onSaved();
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <h3>Limits</h3>
          <label className="check-row">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            <span>Allow AI models in this workspace<small>When off, agents and workflows cannot call models and nothing is charged.</small></span>
          </label>
          <label className="field">
            <span>Monthly limit (USD)</span>
            <input type="number" min="0" step="0.01" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="No limit" />
            <small>Calls that could take this month’s spend past the limit are refused.</small>
          </label>
          {error && <div className="error">{error}</div>}
          <div><button className="primary" disabled={busy}>Save limits</button></div>
        </form>
      )}
      <section className="setting-section">
        <h3>Recent usage</h3>
        {data.usage.length ? (
          <div className="table-scroll">
            <table className="models-table">
              <thead><tr><th>Model</th><th>Tokens</th><th>Cost</th><th>By</th><th>When</th></tr></thead>
              <tbody>
                {data.usage.map((u: Data) => (
                  <tr key={u.id}>
                    <td>{u.kind === "service" ? u.name : <code>{u.model}</code>}</td>
                    <td className="muted">{u.inputTokens.toLocaleString("en-US")} in · {u.outputTokens.toLocaleString("en-US")} out</td>
                    <td>{dollars(u.micro, 6)}{u.includedMicro > 0 && <small className="muted usage-from">{u.includedMicro >= u.micro ? "included credit" : `${dollars(u.includedMicro, 6)} included, ${dollars(u.micro - u.includedMicro, 6)} purchased`}</small>}</td>
                    <td className="muted">{({ agent: "Agent", workflow: "Workflow", console: "Console" } as Data)[u.via]} · {u.user}</td>
                    <td className="muted">{new Date(u.createdAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">No AI calls yet.</p>
        )}
      </section>
    </>
  );
}
