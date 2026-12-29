// Approvals: CRM changes agents and workflows suggested (server/crm.ts). A person approves each one;
// only then is it written. Emails waiting for approval are in Outreach, linked from here.
import { useEffect, useState } from "react";
import { ClipboardCheck, LoaderCircle } from "./icons";

type Data = Record<string, any>;
const show = (v: unknown) => (v === null || v === undefined || v === "" ? "empty" : String(v));

export function ApprovalsPage({ call, canDecide, onChanged }: { call: (path: string, body?: unknown, method?: string) => Promise<any>; canDecide: boolean; onChanged: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [emails, setEmails] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const load = () => call("/crm/changes").then(setData, (e) => setError((e as Error).message));
  useEffect(() => {
    void load();
    call("/outreach").then((r) => setEmails(r.review || 0), () => undefined);
  }, []);
  if (!data) return error ? <div className="error" role="alert">{error}</div> : <p className="muted"><LoaderCircle size={15} className="spin" /> Loading…</p>;
  const decide = async (id: string, decision: "approve" | "decline") => {
    setBusy(id);
    setError("");
    try {
      const r = await call(`/crm/changes/${id}`, { decision });
      if (r.status === "failed") setError(`${r.crm} didn't take the change to ${r.record}: ${r.error}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      await load();
      setBusy("");
      onChanged();
    }
  };
  return (
    <>
      {emails > 0 && <div className="plan-notice"><span>{emails} {emails === 1 ? "email is" : "emails are"} waiting for your approval in Outreach.</span><a className="secondary compact" href="/outreach#review">Review emails</a></div>}
      {error && <div className="error" role="alert">{error}</div>}
      <section className="panel">
        <div className="section-heading"><h2>CRM changes</h2><span className="count">{data.pending.length}</span></div>
        {data.pending.length ? (
          <div className="table-scroll">
            <table>
              <thead><tr><th>Record</th><th>Change</th><th>Why</th><th>Suggested by</th><th><span className="sr-only">Decide</span></th></tr></thead>
              <tbody>
                {data.pending.map((c: Data) => (
                  <tr key={c.id}>
                    <td><strong>{c.record}</strong><small className="cell-meta">{c.crm} · {c.recordId ? c.object : `new, in ${c.object}`}</small></td>
                    <td>{Object.entries(c.changes).map(([k, v]) => <div key={k}>{k}: {c.recordId && <><span className="muted">{show(c.before[k])}</span> → </>}{show(v)}</div>)}{c.error && <small className="cell-meta">Failed: {c.error}</small>}</td>
                    <td className="muted">{c.reason}</td>
                    <td className="muted">{c.createdBy}</td>
                    <td>
                      <div className="row-actions">
                        <button className="secondary compact" disabled={!canDecide || !!busy} onClick={() => void decide(c.id, "approve")}>{busy === c.id ? "Saving…" : c.status === "failed" ? "Try again" : "Approve"}</button>
                        <button className="text-button" disabled={!canDecide || !!busy} onClick={() => void decide(c.id, "decline")}>Decline</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state"><ClipboardCheck size={22} /><h3>Nothing to approve</h3><p>{data.connected.length ? `Changes suggested for ${data.connected.join(" and ")} wait here.` : "Connect HubSpot or Salesforce from the Catalog, and changes your agents suggest wait here."}</p></div>
        )}
      </section>
      {data.decided.length > 0 && (
        <section className="panel">
          <div className="section-heading"><h2>Decided</h2></div>
          <div className="table-scroll">
            <table>
              <thead><tr><th>Record</th><th>Change</th><th>Result</th><th>Decided by</th></tr></thead>
              <tbody>{data.decided.map((c: Data) => <tr key={c.id}><td>{c.record}<small className="cell-meta">{c.crm}</small></td><td className="muted">{Object.entries(c.changes).map(([k, v]) => `${k}: ${show(v)}`).join(", ")}</td><td>{c.status === "applied" ? "Written" : "Declined"}</td><td className="muted">{c.decidedBy}</td></tr>)}</tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
