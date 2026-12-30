// Outreach (/outreach): cold email sequences from the workspace's Gmail accounts, on a page of its
// own like a doc. Campaigns (steps, settings, leads), the review queue, replies, leads and mailboxes.
// The server side is server/outreach/.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowUpRight, Check, Plus, Trash2, Upload, LoaderCircle, Play, RefreshCw, Users, Mail as MailIcon } from "./icons";
import { Empty, Modal, Toolbar } from "./main";

type Data = Record<string, any>;
type Call = (path: string, body?: unknown, method?: string) => Promise<any>;
const VIEWS = [
  ["campaigns", "Campaigns"],
  ["review", "Review"],
  ["inbox", "Inbox"],
  ["leads", "Leads"],
  ["mailboxes", "Mailboxes"],
] as const;
type View = (typeof VIEWS)[number][0];
const viewOf = () => {
  const h = location.hash.slice(1);
  if (h.startsWith("campaign=")) return { view: "campaigns" as View, campaign: Number(h.slice(9)) || 0 };
  return { view: ((VIEWS.map((v) => v[0]) as string[]).includes(h) ? h : "campaigns") as View, campaign: 0 };
};
const when = (t?: number | null) => (t ? new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "–");
const name = (r: Data) => [r.first_name, r.last_name].filter(Boolean).join(" ");
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const STATUS: Record<string, [string, string]> = {
  draft: ["pending", "Draft"],
  active: ["good", "Sending"],
  paused: ["", "Paused"],
  hold: ["pending", "On hold: needs a plan"],
  done: ["", "Finished"],
  replied: ["good", "Replied"],
  bounced: ["bad", "Bounced"],
  unsubscribed: ["", "Unsubscribed"],
  removed: ["", "Removed"],
  queued: ["", "Scheduled"],
  approved: ["", "Approved"],
  sent: ["good", "Sent"],
  failed: ["bad", "Failed"],
  skipped: ["", "Skipped"],
  sending: ["pending", "Sending"],
};
// A lead's place in a campaign reads differently from the campaign's own status.
const LEAD_STATUS: Record<string, [string, string]> = { active: ["", "In sequence"], done: ["", "All steps sent"] };
const Status = ({ s, lead }: { s: string; lead?: boolean }) => {
  const [cls, label] = (lead && LEAD_STATUS[s]) || STATUS[s] || ["", s];
  return <span className={`status ${cls}`}><i />{label}</span>;
};
const Section = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => (
  <section className="panel">
    <div className="section-heading"><h2>{title}</h2>{action}</div>
    {children}
  </section>
);
const Switch = ({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) => (
  <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch${on ? " on" : ""}`} disabled={disabled} onClick={() => onChange(!on)}><span /></button>
);

export const isOutreachPath = () => /^\/outreach\/?$/.test(location.pathname);

export function OutreachPage({ call, workspaceName, notify }: { call: Call; workspaceName: string; notify: (m: string) => void }) {
  const [route, setRoute] = useState(viewOf);
  const [base, setBase] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [n, setN] = useState(0);
  const refresh = () => setN((x) => x + 1);
  useEffect(() => {
    const fn = () => setRoute(viewOf());
    window.addEventListener("hashchange", fn);
    // Back from connecting a mailbox in another window.
    const focus = () => refresh();
    window.addEventListener("focus", focus);
    return () => {
      window.removeEventListener("hashchange", fn);
      window.removeEventListener("focus", focus);
    };
  }, []);
  useEffect(() => {
    call("/outreach").then(setBase, (e) => setError((e as Error).message));
  }, [n]);
  const ctx = { call, base, refresh, notify, setError };
  return (
    <div className="docpage outreach">
      <header className="docpage-bar">
        <a className="icon-button" href="/" title="Back to OrbytLink" aria-label="Back to OrbytLink">
          <img src="/assets/logo.svg" alt="" width={20} height={20} />
        </a>
        <div className="docpage-title">
          <strong>Outreach</strong>
          <small>{workspaceName}</small>
        </div>
        <nav className="outreach-nav" aria-label="Outreach">
          {VIEWS.map(([v, label]) => (
            <a key={v} href={`#${v}`} className={route.view === v ? "active" : ""} aria-current={route.view === v ? "page" : undefined}>
              {label}
              {v === "review" && base?.review ? <span className="count">{base.review}</span> : null}
            </a>
          ))}
        </nav>
      </header>
      <main className="outreach-main">
        {error && <div className="error" role="alert" onClick={() => setError("")}>{error}</div>}
        {!base ? (
          <div className="loading"><LoaderCircle className="spin" size={18} /> Loading…</div>
        ) : route.view === "campaigns" && route.campaign ? (
          <CampaignView key={route.campaign} id={route.campaign} {...ctx} />
        ) : route.view === "campaigns" ? (
          <CampaignsView {...ctx} />
        ) : route.view === "review" ? (
          <ReviewView {...ctx} />
        ) : route.view === "inbox" ? (
          <InboxView {...ctx} />
        ) : route.view === "leads" ? (
          <LeadsView {...ctx} />
        ) : (
          <MailboxesView {...ctx} />
        )}
      </main>
    </div>
  );
}
type Ctx = { call: Call; base: Data | null; refresh: () => void; notify: (m: string) => void; setError: (m: string) => void };

// ── Campaigns ────────────────────────────────────────────────────────────────
function CampaignsView({ call, base, notify, setError }: Ctx) {
  const [rows, setRows] = useState<Data[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  useEffect(() => {
    call("/outreach/campaigns").then((r) => setRows(r.campaigns), (e) => setError(e.message));
  }, []);
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Campaigns</h1>
          <p>{base!.leads} leads · {base!.sent7} emails sent and {base!.replies7} replies in the last 7 days</p>
        </div>
        <button className="primary" onClick={() => setCreating(true)}><Plus size={16} /> New campaign</button>
      </div>
      {base!.mailboxes.filter((m: Data) => m.pausedAt).map((m: Data) => (
        <div className="info-row" key={m.apiId}><MailIcon size={16} /> {m.email} is paused: {m.pauseReason} <a href="#mailboxes">See Mailboxes</a></div>
      ))}
      {!base!.mailboxes.length && (
        <div className="info-row">
          <MailIcon size={16} /> No Gmail account is connected yet. {base!.admin ? <a href="#mailboxes">Connect one in Mailboxes</a> : "Ask a workspace admin to connect one."}
        </div>
      )}
      <section className="panel">
        {!rows ? (
          <div className="loading"><LoaderCircle className="spin" size={18} /> Loading…</div>
        ) : rows.length ? (
          <div className="table-scroll">
            <table className="docs-table">
              <thead><tr><th>Campaign</th><th>Status</th><th>Leads</th><th>Sent</th><th>Opened</th><th>Replied</th><th>Bounced</th><th>To review</th></tr></thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id} onClick={() => (location.hash = `campaign=${c.id}`)}>
                    <td><a className="docs-title" href={`#campaign=${c.id}`} onClick={(e) => e.stopPropagation()}>{c.name}</a><small>{c.createdBy}</small></td>
                    <td><Status s={c.onHold ? "hold" : c.status} /></td>
                    <td>{c.stats.enrolled}</td>
                    <td>{c.stats.sent}</td>
                    <td>{pct(c.stats.opened, c.stats.contacted)}</td>
                    <td>{pct(c.stats.replied, c.stats.contacted)}<small>{c.stats.replied}</small></td>
                    <td>{c.stats.bounced}</td>
                    <td>{c.stats.review || ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={MailIcon} title="No campaigns yet">Create one, write its emails, add leads and start it.</Empty>
        )}
      </section>
      {creating && (
        <Modal title="New campaign" onClose={() => setCreating(false)}>
          <form
            className="form-body"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const r = await call("/outreach/campaigns", { name: title });
                notify("Campaign created");
                location.hash = `campaign=${r.id}`;
              } catch (err) {
                setError((err as Error).message);
                setCreating(false);
              }
            }}
          >
            <label className="field"><span>Name</span><input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Founders in fintech, December" /></label>
            <div className="form-footer"><button type="button" className="secondary" onClick={() => setCreating(false)}>Cancel</button><button className="primary" disabled={!title.trim()}>Create campaign</button></div>
          </form>
        </Modal>
      )}
    </>
  );
}

const VARIABLES = "{{first_name}}, {{last_name}}, {{company}}, {{title}}, {{email}}, any CSV column like {{city}}; a fallback: {{first_name|there}}";
function CampaignView({ id, call, base, notify, setError, refresh }: Ctx & { id: number }) {
  const [c, setC] = useState<Data | null>(null);
  const [draft, setDraft] = useState<Data | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    call(`/outreach/campaigns/${id}`).then(
      (r) => {
        setC(r);
        setDraft({ name: r.name, settings: r.settings, steps: r.steps.map((s: Data) => ({ delay_days: s.delay_days, mode: s.mode, subject: s.subject, body: s.body })) });
      },
      (e) => setError(e.message),
    );
  }, [id, n]);
  if (!c || !draft) return <div className="loading"><LoaderCircle className="spin" size={18} /> Loading…</div>;
  const dirty = JSON.stringify({ name: c.name, settings: c.settings, steps: c.steps.map((s: Data) => ({ delay_days: s.delay_days, mode: s.mode, subject: s.subject, body: s.body })) }) !== JSON.stringify(draft);
  const set = (k: string, v: unknown) => setDraft({ ...draft, settings: { ...draft.settings, [k]: v } });
  const setStep = (i: number, k: string, v: unknown) => setDraft({ ...draft, steps: draft.steps.map((s: Data, j: number) => (j === i ? { ...s, [k]: v } : s)) });
  const save = async () => {
    setBusy(true);
    try {
      const r = await call(`/outreach/campaigns/${id}`, draft, "PUT");
      setC(r);
      notify("Saved");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const status = async (s: string) => {
    setBusy(true);
    try {
      if (dirty) await call(`/outreach/campaigns/${id}`, draft, "PUT");
      setC(await call(`/outreach/campaigns/${id}/status`, { status: s }));
      notify(s === "active" ? "Campaign started" : "Campaign paused");
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const st = c.stats;
  const w = draft.settings.window;
  return (
    <>
      <div className="page-heading">
        <div>
          <a className="text-button back-link" href="#campaigns">← Campaigns</a>
          <h1>{c.name}</h1>
          <p><Status s={c.onHold ? "hold" : c.status} /> · {st.enrolled} leads · {st.sent} sent · {st.replied} replied · {st.bounced} bounced{st.review ? ` · ${st.review} to review` : ""}{st.failed ? ` · ${st.failed} failed` : ""}</p>
        </div>
        <div className="heading-actions">
          {dirty && <button className="secondary" disabled={busy} onClick={() => void save()}>Save changes</button>}
          {c.status === "active" ? (
            <button className="secondary" disabled={busy} onClick={() => void status("paused")}>Pause</button>
          ) : (
            <button className="primary" disabled={busy} onClick={() => void status("active")}><Play size={16} /> {c.status === "paused" ? "Resume" : "Start campaign"}</button>
          )}
        </div>
      </div>

      <div className="outreach-stats">
        {[
          ["Leads", st.enrolled, `${st.active} still in the sequence`],
          ["Contacted", st.contacted, `${st.sent} emails sent`],
          ["Opened", pct(st.opened, st.contacted), `${st.opened} people`],
          ["Replied", pct(st.replied, st.contacted), `${st.replied} people`],
          ["Bounced", pct(st.bounced, st.contacted), `${st.bounced} addresses`],
        ].map(([label, value, hint]) => (
          <div key={label as string} className="panel outreach-stat"><small>{label}</small><strong>{value}</strong><small>{hint}</small></div>
        ))}
      </div>

      <Section title="Sequence" action={<button className="secondary compact" disabled={draft.steps.length >= 10} onClick={() => setDraft({ ...draft, steps: [...draft.steps, { delay_days: 3, mode: "template", subject: "", body: "" }] })}><Plus size={16} /> Add step</button>}>
        <div className="outreach-steps">
          {draft.steps.map((s: Data, i: number) => {
            const live = c.steps[i];
            return (
              <div className="outreach-step" key={i}>
                <div className="outreach-step-head">
                  <strong>Step {i + 1}</strong>
                  {i > 0 ? (
                    <label className="inline-field">
                      <input type="number" min={0} max={90} step={0.5} value={s.delay_days} onChange={(e) => setStep(i, "delay_days", Number(e.target.value))} aria-label={`Days after step ${i}`} />
                      <span>days after step {i}, if no reply</span>
                    </label>
                  ) : (
                    <span className="muted">Sent first</span>
                  )}
                  <select value={s.mode} onChange={(e) => setStep(i, "mode", e.target.value)} aria-label="How this email is written">
                    <option value="template">Template</option>
                    <option value="ai">Written by AI for each lead</option>
                  </select>
                  {live && <span className="muted">{live.sent} sent · {pct(live.opened, live.sent)} opened · {live.replied} replies</span>}
                  {draft.steps.length > 1 && (
                    <button className="icon-button" title="Remove step" aria-label={`Remove step ${i + 1}`} onClick={() => setDraft({ ...draft, steps: draft.steps.filter((_: Data, j: number) => j !== i) })}><Trash2 size={16} /></button>
                  )}
                </div>
                <input value={s.subject} onChange={(e) => setStep(i, "subject", e.target.value)} placeholder={i === 0 ? "Subject" : "Subject (empty: reply in the same thread)"} aria-label="Subject" />
                <textarea
                  rows={s.mode === "ai" ? 4 : 7}
                  value={s.body}
                  onChange={(e) => setStep(i, "body", e.target.value)}
                  placeholder={s.mode === "ai" ? "What this email should say or achieve, e.g. introduce us and ask for a 15-minute call. The brief below and the lead's details are used too." : "Hi {{first_name|there}}, …"}
                  aria-label="Email text"
                />
              </div>
            );
          })}
          <p className="muted">Variables: {VARIABLES}. The mailbox's signature and an unsubscribe line are added after the text.</p>
        </div>
      </Section>

      <Section title="Settings">
        <div className="outreach-settings">
          <div className="outreach-setting">
            <div><span>Send from</span><small>Leads are spread across these; each lead's emails all come from one, in one thread.</small></div>
            <div className="outreach-checks">
              {base!.mailboxes.length ? (
                base!.mailboxes.map((m: Data) => (
                  <label key={m.apiId} className="check">
                    <input type="checkbox" checked={draft.settings.mailboxes.includes(m.apiId)} disabled={!m.enabled || !m.connected} onChange={(e) => set("mailboxes", e.target.checked ? [...draft.settings.mailboxes, m.apiId] : draft.settings.mailboxes.filter((x: string) => x !== m.apiId))} />
                    {m.email}{!m.connected ? " (reconnect)" : !m.enabled ? " (off)" : ""}
                  </label>
                ))
              ) : (
                <span className="muted">No Gmail account connected yet. <a href="#mailboxes">Connect one</a></span>
              )}
            </div>
          </div>
          <div className="outreach-setting">
            <div><span>Sending window</span><small>Emails go out only in these hours, in this time zone.</small></div>
            <div className="outreach-window">
              <input type="time" value={w.start} onChange={(e) => set("window", { ...w, start: e.target.value })} aria-label="From" />
              <span>to</span>
              <input type="time" value={w.end} onChange={(e) => set("window", { ...w, end: e.target.value })} aria-label="Until" />
              <select value={w.tz} onChange={(e) => set("window", { ...w, tz: e.target.value })} aria-label="Time zone">
                {[...new Set([w.tz, Intl.DateTimeFormat().resolvedOptions().timeZone, "UTC", "Asia/Kolkata", "America/New_York", "America/Los_Angeles", "Europe/London", "Europe/Berlin", "Asia/Singapore", "Australia/Sydney"])].map((z) => <option key={z}>{z}</option>)}
              </select>
              <div className="outreach-days">
                {DAYS.map((d, i) => (
                  <label key={d} className="check"><input type="checkbox" checked={w.days.includes(i)} onChange={(e) => set("window", { ...w, days: e.target.checked ? [...w.days, i].sort() : w.days.filter((x: number) => x !== i) })} />{d}</label>
                ))}
              </div>
            </div>
          </div>
          <div className="outreach-setting">
            <div><span>Daily limit</span><small>Most emails this campaign sends in 24 hours. Each mailbox has its own limit too.</small></div>
            <input type="number" min={1} max={5000} value={draft.settings.dailyLimit} onChange={(e) => set("dailyLimit", Number(e.target.value))} aria-label="Daily limit" />
          </div>
          <div className="outreach-setting">
            <div><span>Review before sending</span><small>Every email waits in Review until someone approves it. Turn off to send automatically.</small></div>
            <Switch on={draft.settings.review} onChange={(v) => set("review", v)} label="Review before sending" />
          </div>
          <div className="outreach-setting">
            <div><span>Track opens</span><small>A tiny image shows when an email is opened. Some mail apps block it, so opens are approximate.</small></div>
            <Switch on={draft.settings.trackOpens} onChange={(v) => set("trackOpens", v)} label="Track opens" />
          </div>
          <div className="outreach-setting">
            <div><span>Unsubscribe link</span><small>A one-click unsubscribe line under each email. Recommended: it protects your mailboxes' reputation.</small></div>
            <Switch on={draft.settings.unsubscribe} onChange={(v) => set("unsubscribe", v)} label="Unsubscribe link" />
          </div>
          <div className="outreach-setting wide">
            <div><span>Brief for AI-written emails</span><small>Who you are, what you offer, who it's for and the goal. Used by steps written by AI; charged to this workspace's AI credit.</small></div>
            <textarea rows={4} value={draft.settings.brief} onChange={(e) => set("brief", e.target.value)} placeholder="We are … We help … The goal is a 15-minute call." aria-label="Brief" />
            {base!.ai.models.length > 0 && (
              <select value={draft.settings.model} onChange={(e) => set("model", e.target.value)} aria-label="AI model">
                <option value="">Default model{base!.ai.default ? ` (${base!.ai.default})` : ""}</option>
                {base!.ai.models.map((m: Data) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            )}
          </div>
        </div>
        {dirty && <div className="outreach-save"><button className="primary" disabled={busy} onClick={() => void save()}>Save changes</button></div>}
      </Section>

      <EnrolledLeads id={id} call={call} setError={setError} n={n} onAdd={() => setAdding(true)} />
      {adding && (
        <AddLeads
          lists={base!.lists}
          onClose={() => setAdding(false)}
          onAdd={async (lists) => {
            try {
              const r = await call(`/outreach/campaigns/${id}/enroll`, { lists });
              notify(`${r.added} leads added${r.skipped ? `, ${r.skipped} skipped (already in, unsubscribed or bounced)` : ""}`);
              setAdding(false);
              setN((x) => x + 1);
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        />
      )}
      <div className="outreach-danger">
        <button
          className="secondary danger"
          onClick={async () => {
            if (!confirm(`Delete "${c.name}"? Unsent emails are dropped; sent ones and replies stay in Inbox.`)) return;
            await call(`/outreach/campaigns/${id}`, undefined, "DELETE");
            notify("Campaign deleted");
            location.hash = "campaigns";
          }}
        >
          Delete campaign
        </button>
      </div>
    </>
  );
}

function EnrolledLeads({ id, call, setError, n, onAdd }: { id: number; call: Call; setError: (m: string) => void; n: number; onAdd: () => void }) {
  const [status, setStatus] = useState("");
  const [rows, setRows] = useState<Data[] | null>(null);
  useEffect(() => {
    call(`/outreach/campaigns/${id}/leads${status ? `?status=${status}` : ""}`).then((r) => setRows(r.enrollments), (e) => setError(e.message));
  }, [id, status, n]);
  return (
    <Section
      title="Leads in this campaign"
      action={
        <div className="heading-actions">
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Show">
            <option value="">All</option>
            {["active", "done", "replied", "bounced", "unsubscribed", "removed"].map((s) => <option key={s} value={s}>{(LEAD_STATUS[s] ?? STATUS[s])[1]}</option>)}
          </select>
          <button className="secondary compact" onClick={onAdd}><Users size={16} /> Add leads</button>
        </div>
      }
    >
      {!rows ? (
        <div className="loading"><LoaderCircle className="spin" size={18} /> Loading…</div>
      ) : rows.length ? (
        <div className="table-scroll">
          <table>
            <thead><tr><th>Lead</th><th>Status</th><th>Next</th><th>Updated</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><strong>{name(r) || r.email}</strong><small>{r.email}{r.company ? ` · ${r.company}` : ""}</small></td>
                  <td><Status s={r.status} lead /></td>
                  <td>{r.status === "active" ? `Step ${r.step}${r.next_at ? `, ${when(r.next_at)}` : ""}` : ""}</td>
                  <td>{when(r.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty icon={Users} title="No leads here yet">Add leads from your lists. Each gets step 1 when the campaign is running, then the follow-ups until they reply.</Empty>
      )}
    </Section>
  );
}

function AddLeads({ lists, onClose, onAdd }: { lists: Data[]; onClose: () => void; onAdd: (lists: number[]) => Promise<void> }) {
  const [chosen, setChosen] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Add leads" subtitle="Everyone on the lists you choose joins the campaign. Unsubscribed, bounced and already-added leads are skipped." onClose={onClose}>
      <div className="form-body">
        {lists.length ? (
          <div className="outreach-checks column">
            {lists.map((l) => (
              <label key={l.id} className="check"><input type="checkbox" checked={chosen.includes(l.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, l.id] : chosen.filter((x) => x !== l.id))} />{l.name} <span className="muted">· {l.leads} leads</span></label>
            ))}
          </div>
        ) : (
          <p>No lists yet. <a href="#leads">Import leads</a> first.</p>
        )}
        <div className="form-footer">
          <button className="secondary" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!chosen.length || busy} onClick={async () => { setBusy(true); await onAdd(chosen); setBusy(false); }}>Add leads</button>
        </div>
      </div>
    </Modal>
  );
}

// ── Review: drafts to approve, then the outbox and what was sent ─────────────
function ReviewView({ call, notify, setError, refresh }: Ctx) {
  const [tab, setTab] = useState("draft");
  const [data, setData] = useState<Data | null>(null);
  const [n, setN] = useState(0);
  const [edits, setEdits] = useState<Record<number, Data>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setData(null);
    call(`/outreach/messages?status=${tab}`).then(setData, (e) => setError(e.message));
  }, [tab, n]);
  const act = async (ids: number[], action: string) => {
    setBusy(true);
    try {
      for (const id of ids) if (edits[id]) await call(`/outreach/messages/${id}`, edits[id], "PUT");
      const r = await call("/outreach/messages/review", { ids, action });
      notify(action === "approve" ? `${r.changed} approved` : `${r.changed} skipped`);
      setEdits({});
      setN((x) => x + 1);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const rows: Data[] = data?.messages ?? [];
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Review</h1>
          <p>Emails written for each lead. Approve them to send in the campaign's window, or edit them first.</p>
        </div>
        <div className="heading-actions">
          <button className="secondary" disabled={busy} title="Write and send what's due now, without waiting for the next pass" onClick={async () => { setBusy(true); try { await call("/outreach/run", {}); setN((x) => x + 1); refresh(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }}><RefreshCw size={16} /> Run now</button>
          {tab === "draft" && rows.length > 0 && <button className="primary" disabled={busy} onClick={() => void act(rows.map((r) => r.id), "approve")}><Check size={16} /> Approve all {rows.length}</button>}
        </div>
      </div>
      <div className="segmented" role="radiogroup" aria-label="Show">
        {[["draft", "To review"], ["queued", "Scheduled"], ["sent", "Sent"], ["failed", "Failed"]].map(([v, l]) => (
          <button key={v} type="button" role="radio" aria-checked={tab === v} className={tab === v ? "active" : ""} onClick={() => setTab(v)}>{l}</button>
        ))}
      </div>
      {!data ? (
        <div className="loading"><LoaderCircle className="spin" size={18} /> Loading…</div>
      ) : !rows.length ? (
        <section className="panel"><Empty icon={MailIcon} title={tab === "draft" ? "Nothing to review" : "Nothing here"}>{tab === "draft" ? "New emails appear here a day before they're due, for campaigns that review before sending." : "Emails show up here as campaigns run."}</Empty></section>
      ) : (
        <div className="outreach-messages">
          {data.total > rows.length && <p className="muted">Showing {rows.length} of {data.total}.</p>}
          {rows.map((m) => {
            const e = edits[m.id] ?? { subject: m.subject, body: m.body };
            const editable = ["draft", "failed"].includes(m.status);
            return (
              <article key={m.id} className="panel outreach-message">
                <header>
                  <div>
                    <strong>{name(m) || m.to_email}</strong>
                    <small>{m.to_email}{m.company ? ` · ${m.company}` : ""} · {m.campaign}, step {m.step} · {m.status === "sent" ? `sent ${when(m.sent_at)}${m.opened_at ? `, opened ${m.opens}×` : ""}` : `due ${when(m.scheduled_at)}`}</small>
                  </div>
                  <Status s={m.status} />
                </header>
                {m.error && <div className="error">{m.error}</div>}
                {editable ? (
                  <>
                    <input value={e.subject} onChange={(ev) => setEdits({ ...edits, [m.id]: { ...e, subject: ev.target.value } })} aria-label="Subject" />
                    <textarea rows={Math.min(14, Math.max(5, e.body.split("\n").length + 1))} value={e.body} onChange={(ev) => setEdits({ ...edits, [m.id]: { ...e, body: ev.target.value } })} aria-label="Email text" />
                    <div className="outreach-message-actions">
                      <button className="text-button" disabled={busy} onClick={() => void act([m.id], "skip")}>Skip this lead</button>
                      <button className="secondary compact" disabled={busy} onClick={() => void act([m.id], "approve")}><Check size={16} /> {m.status === "failed" ? "Retry" : "Approve"}</button>
                    </div>
                  </>
                ) : (
                  <div className="outreach-preview"><b>{m.subject}</b><pre>{m.body}</pre>{["queued", "approved"].includes(m.status) && <button className="text-button" disabled={busy} onClick={() => void act([m.id], "skip")}>Skip this lead</button>}</div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}

// ── Inbox: replies, bounces and unsubscribes ─────────────────────────────────
function InboxView({ call, setError }: Ctx) {
  const [type, setType] = useState("reply");
  const [rows, setRows] = useState<Data[] | null>(null);
  useEffect(() => {
    setRows(null);
    call(`/outreach/inbox?type=${type}`).then((r) => setRows(r.events), (e) => setError(e.message));
  }, [type]);
  const gmailLink = (r: Data) => (r.detail?.threadId ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(r.detail.mailbox || "")}#all/${r.detail.threadId}` : "");
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Inbox</h1>
          <p>Replies, bounces and unsubscribes from every campaign. A reply or a bounce stops that lead's emails. Mailboxes are checked every 5 minutes.</p>
        </div>
      </div>
      <div className="segmented" role="radiogroup" aria-label="Show">
        {[["reply", "Replies"], ["bounce", "Bounces"], ["unsubscribe", "Unsubscribes"], ["all", "All"]].map(([v, l]) => (
          <button key={v} type="button" role="radio" aria-checked={type === v} className={type === v ? "active" : ""} onClick={() => setType(v)}>{l}</button>
        ))}
      </div>
      <section className="panel">
        {!rows ? (
          <div className="loading"><LoaderCircle className="spin" size={18} /> Loading…</div>
        ) : rows.length ? (
          <div className="table-scroll">
            <table>
              <thead><tr><th>From</th><th>Message</th><th>Campaign</th><th>When</th><th /></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{name(r) || r.email}</strong><small>{r.email}{r.company ? ` · ${r.company}` : ""}</small></td>
                    <td className="outreach-snippet">
                      <span className={`tag${r.type === "reply" ? " tag-strong" : ""}`}>{{ reply: "Reply", auto_reply: "Auto-reply", bounce: "Bounce", unsubscribe: "Unsubscribed" }[r.type as string] ?? r.type}</span>{" "}
                      {r.detail?.subject && <b>{r.detail.subject} </b>}
                      <small>{r.detail?.snippet}</small>
                    </td>
                    <td>{r.campaign}<small>Step {r.detail?.step}</small></td>
                    <td>{when(r.at)}</td>
                    <td>{gmailLink(r) && <a className="secondary compact button-link" href={gmailLink(r)} target="_blank" rel="noopener noreferrer"><ArrowUpRight size={16} /> Gmail</a>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={MailIcon} title="Nothing yet">Replies appear here once campaigns are sending.</Empty>
        )}
      </section>
    </>
  );
}

// ── Leads: import, lists, suppression ────────────────────────────────────────
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const sep = (text.split("\n")[0].match(/;/g)?.length ?? 0) > (text.split("\n")[0].match(/,/g)?.length ?? 0) ? ";" : text.split("\n")[0].includes("\t") && !text.split("\n")[0].includes(",") ? "\t" : ",";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}
// A CSV header to a lead field: email, first_name, last_name, company, title, or itself.
export function columnOf(h: string) {
  const k = h.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  if (/^(e_?mail|email_address|work_email|business_email)$/.test(k)) return "email";
  if (/^(first_?name|firstname|given_name|first)$/.test(k)) return "first_name";
  if (/^(last_?name|lastname|surname|family_name|last)$/.test(k)) return "last_name";
  if (/^(company|company_name|organization|organisation|account|account_name)$/.test(k)) return "company";
  if (/^(title|job_title|position|role|designation)$/.test(k)) return "title";
  if (k === "name" || k === "full_name") return "full_name";
  return k;
}

function LeadsView({ call, base, notify, setError, refresh }: Ctx) {
  const [list, setList] = useState(0);
  const [search, setSearch] = useState("");
  const [data, setData] = useState<Data | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [importing, setImporting] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => call(`/outreach/leads?list=${list}&search=${encodeURIComponent(search)}`).then(setData, (e) => setError(e.message)), 200);
    return () => clearTimeout(t);
  }, [list, search, n]);
  const lists: Data[] = base!.lists;
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Leads</h1>
          <p>The people campaigns email, in lists. Import a CSV with an email column; any other column can be used in emails.</p>
        </div>
        <button className="primary" onClick={() => setImporting(true)}><Upload size={16} /> Import CSV</button>
      </div>
      <Toolbar
        search={search}
        setSearch={setSearch}
        placeholder="Search leads…"
        count={data ? `${data.total} ${data.total === 1 ? "lead" : "leads"}` : ""}
        control={
          <select value={list} onChange={(e) => setList(Number(e.target.value))} aria-label="List">
            <option value={0}>All leads</option>
            {lists.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.leads})</option>)}
          </select>
        }
      />
      <section className="panel">
        {selected.length > 0 && (
          <div className="section-heading">
            <span>{selected.length} selected</span>
            <button className="secondary compact danger" onClick={async () => {
              if (!confirm(`Delete ${selected.length} leads? They leave every campaign.`)) return;
              await call("/outreach/leads/delete", { ids: selected });
              setSelected([]);
              setN((x) => x + 1);
              refresh();
            }}><Trash2 size={16} /> Delete</button>
          </div>
        )}
        {!data ? (
          <div className="loading"><LoaderCircle className="spin" size={18} /> Loading…</div>
        ) : data.leads.length ? (
          <div className="table-scroll">
            <table>
              <thead><tr><th className="check-cell"><input type="checkbox" aria-label="Select all" checked={selected.length === data.leads.length} onChange={(e) => setSelected(e.target.checked ? data.leads.map((l: Data) => l.id) : [])} /></th><th>Lead</th><th>Company</th><th>Title</th><th>Status</th></tr></thead>
              <tbody>
                {data.leads.map((l: Data) => (
                  <tr key={l.id}>
                    <td className="check-cell"><input type="checkbox" aria-label={`Select ${l.email}`} checked={selected.includes(l.id)} onChange={(e) => setSelected(e.target.checked ? [...selected, l.id] : selected.filter((x) => x !== l.id))} /></td>
                    <td><strong>{name(l) || l.email}</strong><small>{l.email}</small></td>
                    <td>{l.company}</td>
                    <td>{l.title}</td>
                    <td>{l.status === "active" ? <span className="status"><i />Active</span> : <Status s={l.status} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data.total > data.leads.length && <p className="muted outreach-more">Showing the newest {data.leads.length}. Search to find others.</p>}
          </div>
        ) : (
          <Empty icon={Users} title="No leads">{search || list ? "None match." : "Import a CSV to add leads."}</Empty>
        )}
      </section>
      <Section title="Lists">
        {lists.length ? (
          <table>
            <tbody>
              {lists.map((l) => (
                <tr key={l.id}>
                  <td><strong>{l.name}</strong><small>{l.leads} leads · {when(l.created_at)}</small></td>
                  <td className="row-actions"><button className="text-button" onClick={async () => { if (!confirm(`Delete the list "${l.name}"? Its leads stay.`)) return; await call(`/outreach/lists/${l.id}`, undefined, "DELETE"); refresh(); }}>Delete list</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted outreach-pad">Lists are made when you import.</p>
        )}
      </Section>
      <Suppression call={call} setError={setError} admin={!!base!.admin} />
      {importing && <ImportLeads call={call} lists={lists} onClose={() => setImporting(false)} onDone={(m) => { notify(m); setImporting(false); setN((x) => x + 1); refresh(); }} setError={setError} />}
    </>
  );
}

function ImportLeads({ call, lists, onClose, onDone, setError }: { call: Call; lists: Data[]; onClose: () => void; onDone: (m: string) => void; setError: (m: string) => void }) {
  const [rows, setRows] = useState<string[][] | null>(null);
  const [file, setFile] = useState("");
  const [target, setTarget] = useState<string>("new");
  const [listName, setListName] = useState("");
  const [progress, setProgress] = useState<string>("");
  const header = rows?.[0] ?? [];
  const cols = header.map(columnOf);
  const emailCol = cols.indexOf("email");
  const records = useMemo(() => {
    if (!rows) return [];
    return rows.slice(1).map((r) => {
      const o: Record<string, string> = {};
      cols.forEach((c, i) => {
        const v = (r[i] ?? "").trim();
        if (c === "full_name") {
          const [first, ...rest] = v.split(/\s+/);
          o.first_name ||= first || "";
          o.last_name ||= rest.join(" ");
        } else if (c) o[c] = v;
      });
      return o;
    });
  }, [rows]);
  const run = async () => {
    try {
      let listId = target === "new" ? 0 : Number(target);
      if (!listId) listId = (await call("/outreach/lists", { name: listName || file.replace(/\.[^.]+$/, "") || "Imported" })).id;
      let added = 0, updated = 0, skipped = 0;
      for (let i = 0; i < records.length; i += 300) {
        setProgress(`Importing ${Math.min(i + 300, records.length)} of ${records.length}…`);
        const r = await call("/outreach/leads/import", { rows: records.slice(i, i + 300), listId });
        added += r.added;
        updated += r.updated;
        skipped += r.skipped;
      }
      onDone(`${added} new leads, ${updated} updated${skipped ? `, ${skipped} skipped (no valid email)` : ""}`);
    } catch (e) {
      setError((e as Error).message);
      setProgress("");
    }
  };
  return (
    <Modal title="Import leads" subtitle="A CSV with a header row and an email column. First name, last name, company and title are recognised; other columns become variables." wide onClose={onClose}>
      <div className="form-body">
        <label className="field">
          <span>CSV file</span>
          <input type="file" accept=".csv,text/csv,.tsv,text/plain" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; setFile(f.name); setRows(parseCsv(await f.text())); }} />
        </label>
        {rows && (
          emailCol < 0 ? (
            <div className="error">No email column found. The header row needs a column named email.</div>
          ) : (
            <>
              <p className="muted">{records.length} rows. Columns: {cols.map((c, i) => <code key={i}>{c === "full_name" ? "first_name + last_name" : c}</code>).reduce((a: ReactNode[], b, i) => (i ? [...a, ", ", b] : [b]), [])}</p>
              <div className="table-scroll outreach-preview-table">
                <table>
                  <thead><tr>{header.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
                  <tbody>{rows.slice(1, 4).map((r, i) => <tr key={i}>{header.map((_, j) => <td key={j}>{r[j]}</td>)}</tr>)}</tbody>
                </table>
              </div>
              <label className="field">
                <span>Add to list</span>
                <select value={target} onChange={(e) => setTarget(e.target.value)}>
                  <option value="new">A new list</option>
                  {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </label>
              {target === "new" && <label className="field"><span>New list name</span><input value={listName} onChange={(e) => setListName(e.target.value)} placeholder={file.replace(/\.[^.]+$/, "")} /></label>}
            </>
          )
        )}
        <div className="form-footer">
          {progress && <span className="muted">{progress}</span>}
          <button className="secondary" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={!rows || emailCol < 0 || !records.length || !!progress} onClick={() => void run()}>Import {records.length || ""} leads</button>
        </div>
      </div>
    </Modal>
  );
}

function Suppression({ call, setError, admin }: { call: Call; setError: (m: string) => void; admin: boolean }) {
  const [rows, setRows] = useState<Data[] | null>(null);
  const [value, setValue] = useState("");
  const [n, setN] = useState(0);
  useEffect(() => {
    call("/outreach/suppression").then((r) => setRows(r.entries), (e) => setError(e.message));
  }, [n]);
  return (
    <Section title="Do not contact">
      <form className="outreach-inline-form" onSubmit={async (e) => { e.preventDefault(); try { await call("/outreach/suppression", { value }); setValue(""); setN((x) => x + 1); } catch (err) { setError((err as Error).message); } }}>
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="name@example.com or @example.com for a whole domain" aria-label="Email or domain" />
        <button className="secondary" disabled={!value.trim()}>Add</button>
      </form>
      {rows && rows.length > 0 && (
        <table>
          <tbody>
            {rows.map((r) => (
              <tr key={r.value}>
                <td><strong>{r.value}</strong><small>{{ unsubscribed: "Unsubscribed", bounced: "Bounced", added: "Added by hand" }[r.reason as string] ?? r.reason} · {when(r.created_at)}</small></td>
                <td className="row-actions">{admin && <button className="text-button" onClick={async () => { await call("/outreach/suppression/remove", { value: r.value }); setN((x) => x + 1); }}>Remove</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  );
}

// ── Mailboxes ────────────────────────────────────────────────────────────────
// How each mailbox and domain is doing (server/outreach/health.ts): the status and, for a mailbox, a
// few words why. The full reason is in the tooltip; how to fix a domain is behind its Fix button.
const HEALTH: Record<string, [string, string]> = { good: ["good", "Good"], attention: ["pending", "Needs attention"], risk: ["bad", "At risk"], new: ["", "New"] };
const Health = ({ h, why }: { h?: Data; why?: boolean }) => {
  if (!h) return <span className="muted">Checking…</span>;
  const [cls, label] = HEALTH[h.status] ?? ["", h.status];
  return (
    <>
      <span className={`status ${cls}`} title={h.notes.map((n: Data) => n.text).join(" ")}><i />{label}</span>
      {why && h.notes[0] && <small>{h.notes[0].short}</small>}
    </>
  );
};
const rate = (r: number, n: number, of: number) => (of ? <>{r}%<small>{n} of {of}</small></> : "–");
function DomainsPanel({ domains, onCheck, checking }: { domains: Data[]; onCheck: () => void; checking: boolean }) {
  const [fixing, setFixing] = useState<Data | null>(null);
  const check = (d: Data, id: string) => {
    const c = d.managed ? { ok: true } : d.checks.find((x: Data) => x.id === id);
    if (c?.ok === false) return <button className="secondary compact" aria-label={`Fix ${id.toUpperCase()} for ${d.domain}`} onClick={() => setFixing({ ...c, domain: d.domain })}>Fix</button>;
    return <span className={`status ${c?.ok ? "good" : ""}`} title={c?.found}><i />{c?.ok ? "OK" : "Unknown"}</span>;
  };
  return (
    <Section title="Domains" action={<button className="secondary compact" disabled={checking} onClick={onCheck}>{checking ? "Checking…" : "Check again"}</button>}>
      <div className="table-scroll">
        <table>
          <thead><tr><th>Domain</th><th>Health</th><th>SPF</th><th>DKIM</th><th>DMARC</th></tr></thead>
          <tbody>
            {domains.map((d) => (
              <tr key={d.domain}>
                <td><strong>{d.domain}</strong></td>
                <td><Health h={d} why={!d.checks.some((c: Data) => c.ok === false)} /></td>
                <td>{check(d, "spf")}</td>
                <td>{check(d, "dkim")}</td>
                <td>{check(d, "dmarc")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {fixing && (
        <Modal title={`${fixing.id.toUpperCase()} for ${fixing.domain}`} subtitle={fixing.found} onClose={() => setFixing(null)}>
          <div className="form-body">
            <p>{fixing.fix}</p>
            {fixing.record && <label className="field"><span>Name</span><input readOnly value={fixing.record.name} onFocus={(e) => e.target.select()} /></label>}
            {fixing.record && <label className="field"><span>Value</span><input readOnly value={fixing.record.value} onFocus={(e) => e.target.select()} /></label>}
            <div className="form-footer"><button className="primary" onClick={() => setFixing(null)}>Done</button></div>
          </div>
        </Modal>
      )}
    </Section>
  );
}
function MailboxesView({ call, base, notify, setError, refresh }: Ctx) {
  const [editing, setEditing] = useState<Data | null>(null);
  const admin = !!base!.admin;
  const [health, setHealth] = useState<Data | null>(null);
  const [checking, setChecking] = useState(false);
  const loadHealth = async (again = false) => {
    setChecking(again);
    try {
      setHealth(await (again ? call("/outreach/health/check", {}) : call("/outreach/health")));
    } catch (e) {
      setError((e as Error).message);
    }
    setChecking(false);
  };
  // With the mailboxes: they are read again when one is connected, changed or resumed.
  useEffect(() => void loadHealth(), [base]);
  const resume = async (m: Data) => {
    try {
      await call(`/outreach/mailboxes/${encodeURIComponent(m.apiId)}/resume`, {});
      notify(`${m.email} is sending again`);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const connect = async () => {
    try {
      const r = await call("/outreach/mailboxes/connect", {});
      window.open(r.url, "_blank", "popup,width=520,height=680");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const save = async (m: Data, patch: Data) => {
    try {
      await call(`/outreach/mailboxes/${encodeURIComponent(m.apiId)}`, patch, "PUT");
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Mailboxes</h1>
          <p>The Gmail accounts campaigns send from. New ones start at 5 emails a day and build up; too many bounces pause them.</p>
        </div>
        {admin && <button className="primary" onClick={() => void connect()}><Plus size={16} /> Connect Gmail</button>}
      </div>
      <section className="panel">
        {base!.mailboxes.length ? (
          <div className="table-scroll">
            <table className="mailbox-table">
              <thead><tr><th>Mailbox</th><th>Health</th><th>Sent today</th><th>Bounced<small>7 days</small></th><th>Replied<small>30 days</small></th><th>Unsubscribed<small>30 days</small></th><th>Sending</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {base!.mailboxes.map((m: Data) => {
                  const h = health?.mailboxes.find((x: Data) => x.apiId === m.apiId);
                  return (
                  <tr key={m.apiId}>
                    <td><strong>{m.email}</strong><small>{m.fromName || "No sender name"}{m.signature ? " · has a signature" : ""}</small></td>
                    <td><Health h={h} why /></td>
                    <td>{m.sentToday} of {m.todayLimit}{m.todayLimit < m.dailyLimit && <small>rising to {m.dailyLimit}</small>}</td>
                    <td>{h ? rate(h.bounceRate7, h.bounced7, h.sent7) : "–"}</td>
                    <td>{h ? rate(h.replyRate30, h.replied30, h.people30) : "–"}</td>
                    <td>{h ? rate(h.unsubscribeRate30, h.unsubscribed30, h.people30) : "–"}</td>
                    <td><Switch on={m.enabled} disabled={!admin} label={`Send from ${m.email}`} onChange={(v) => void save(m, { enabled: v })} /></td>
                    <td className="row-actions">{admin && m.pausedAt && <button className="secondary compact" onClick={() => void resume(m)}>Resume</button>}{admin && <button className="secondary compact" onClick={() => setEditing(m)}>Settings</button>}</td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={MailIcon} title="No Gmail accounts connected">{admin ? "Connect one or more Gmail accounts to send from. Each is one sign-in with Google." : "Ask a workspace admin to connect the Gmail accounts to send from."}</Empty>
        )}
      </section>
      {!!health?.domains.length && <DomainsPanel domains={health.domains} checking={checking} onCheck={() => void loadHealth(true)} />}
      {!!health?.weeks.length && (
        <Section title="By week">
          <div className="table-scroll">
            <table>
              <thead><tr><th>Week of</th><th>Sent</th><th>Bounced</th><th>Replied</th><th>Unsubscribed</th></tr></thead>
              <tbody>{health.weeks.map((r: Data) => <tr key={r.week}><td><strong>{r.week}</strong></td><td>{r.sent}</td><td>{rate(r.bounceRate, r.bounced, r.sent)}</td><td>{rate(r.replyRate, r.replied, r.people)}</td><td>{rate(r.unsubscribeRate, r.unsubscribed, r.people)}</td></tr>)}</tbody>
            </table>
          </div>
        </Section>
      )}
      {editing && (
        <MailboxSettings
          m={editing}
          onClose={() => setEditing(null)}
          onSave={async (patch) => {
            await save(editing, patch);
            notify("Mailbox saved");
            setEditing(null);
          }}
        />
      )}
    </>
  );
}
function MailboxSettings({ m, onClose, onSave }: { m: Data; onClose: () => void; onSave: (p: Data) => Promise<void> }) {
  const [v, setV] = useState({ dailyLimit: m.dailyLimit, gapMinutes: Math.round(m.gapSeconds / 60), fromName: m.fromName, signature: m.signature, gradual: m.gradual as boolean, bounceLimit: m.bounceLimit });
  return (
    <Modal title={m.email} subtitle="How much this mailbox sends, and how its emails are signed." onClose={onClose}>
      <form className="form-body" onSubmit={(e) => { e.preventDefault(); void onSave({ dailyLimit: v.dailyLimit, gapSeconds: v.gapMinutes * 60, gradual: v.gradual, bounceLimit: v.bounceLimit, fromName: v.fromName, signature: v.signature }); }}>
        <label className="field"><span>Emails a day</span><input type="number" min={1} max={2000} value={v.dailyLimit} onChange={(e) => setV({ ...v, dailyLimit: Number(e.target.value) })} /><small>Across all campaigns. Gmail allows about 500 a day for personal accounts and 2,000 for Workspace; cold email should stay far below.</small></label>
        <label className="field"><span>Minutes between emails</span><input type="number" min={1} max={60} value={v.gapMinutes} onChange={(e) => setV({ ...v, gapMinutes: Number(e.target.value) })} /><small>Each wait varies a little, so sending looks natural.</small></label>
        <label className="field"><span>Start slowly</span><Switch on={v.gradual} label="Start slowly" onChange={(gradual) => setV({ ...v, gradual })} /><small>Begin at 5 emails a day and add 2 each day it sends, up to the limit above. Turn it off only if this account already sends this much.</small></label>
        <label className="field"><span>Pause when this many emails bounce (%)</span><input type="number" min={1} max={20} step={0.5} value={v.bounceLimit} onChange={(e) => setV({ ...v, bounceLimit: Number(e.target.value) })} /><small>Over the last 7 days, once it has sent 20 emails.</small></label>
        <label className="field"><span>Sender name</span><input value={v.fromName} onChange={(e) => setV({ ...v, fromName: e.target.value })} placeholder="e.g. Prabal from Acme" /></label>
        <label className="field"><span>Signature</span><textarea rows={4} value={v.signature} onChange={(e) => setV({ ...v, signature: e.target.value })} placeholder={"Prabal\nAcme · acme.com"} /></label>
        <div className="form-footer"><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary">Save</button></div>
      </form>
    </Modal>
  );
}
