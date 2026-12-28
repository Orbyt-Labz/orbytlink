import { useEffect, useState } from "react";
import { api, Empty } from "./main";
import { describeSchedule } from "./workflow-ui";
import { Check, Copy, Globe, LoaderCircle, Play, Plus, RefreshCw, SquarePen, Trash2, Users, Workflow, X } from "./icons";

// Sharing workflows (server/workflow-sharing.ts): a shared workflow is used like software. People
// add it to a workspace and run it with their own apps, credit and inputs; they never see its steps.
type Data = Record<string, any>;
const viaLabel: Record<string, string> = { email: "Shared with you", link: "From a link", gallery: "From the gallery" };

// What a shared workflow needs from the workspace that runs it.
export function Needs({ needs }: { needs: Data[] }) {
  if (!needs?.length) return <small className="muted">Needs no apps</small>;
  return (
    <span className="wf-needs">
      {needs.map((n) => (
        <span key={`${n.kind}:${n.label}`} className={`wf-need ${n.ok ? "ok" : "missing"}`} title={n.detail || ""}>
          {n.ok ? <Check size={12} /> : <X size={12} />}
          {n.label}
        </span>
      ))}
    </span>
  );
}

// The owner's share panel: named people, a link (org admins), the gallery (org admins, approved by an operator).
export function ShareWorkflow({ workflow, notify, onChanged, onClose }: { workflow: Data; notify: (m: string) => void; onChanged: () => void; onClose: () => void }) {
  const [s, setS] = useState<Data | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    api(`/workflows/${workflow.id}/sharing`).then(setS, (e) => setError((e as Error).message));
  }, [workflow.id]);
  const change = async (body: Data, done?: string) => {
    setBusy(true);
    setError("");
    try {
      setS(await api(`/workflows/${workflow.id}/sharing`, body, "PUT"));
      if (done) notify(done);
      onChanged();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  if (!s) return <div className="form-body">{error ? <div className="error">{error}</div> : <p className="muted">Loading…</p>}</div>;
  const people: string[] = s.sharedWith;
  const add = async () => {
    const list = email.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (!list.length) return;
    if (await change({ sharedWith: [...new Set([...people, ...list])] }, list.length === 1 ? `Shared with ${list[0]}` : `Shared with ${list.length} people`)) setEmail("");
  };
  return (
    <div className="form-body wf-share">
      {!workflow.enabled && <div className="info-row"><Workflow size={17} /><p>Enable this workflow before sharing it.</p></div>}
      <div className="info-row"><Users size={17} /><p>People who get it run it in their own workspace, with their own connected apps and credit. They can't see its steps or change it, and your edits reach them straight away.</p></div>
      <div className="wf-section">
        <div className="wf-section-head"><h3>People</h3><small>{s.org ? "Anyone with an OrbytLink account, in or outside this workspace." : "From a personal workspace, workflows are shared with named people only."}</small></div>
        <form className="share-add" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <input aria-label="Email addresses" type="text" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com, another@company.com" disabled={busy || !workflow.enabled} />
          <button className="secondary" disabled={busy || !email.trim() || !workflow.enabled}><Plus size={14} /> Share</button>
        </form>
        {people.length > 0 && (
          <div className="share-list">
            {people.map((p) => (
              <div className="share-row" key={p}>
                <span>{p}</span>
                <button className="icon-button" aria-label={`Stop sharing with ${p}`} disabled={busy} onClick={() => void change({ sharedWith: people.filter((x) => x !== p) }, `Stopped sharing with ${p}`)}><Trash2 size={14} /></button>
              </div>
            ))}
          </div>
        )}
      </div>
      {s.org && (
        <div className="wf-section">
          <div className="wf-section-head"><h3>Anyone with the link</h3><small>{s.canLink ? "Anyone signed in to OrbytLink can add it from the link." : "Only an admin can share by link."}</small></div>
          {s.link.on ? (
            <div className="share-link">
              <Globe size={16} />
              <input aria-label="Share link" readOnly value={s.link.url} onFocus={(e) => e.target.select()} />
              <button className="secondary compact" onClick={() => { void navigator.clipboard?.writeText(s.link.url); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Copy"}</button>
              {s.canLink && <button className="text-button" disabled={busy} title="Make a new link; the old one stops working" onClick={() => confirm("Make a new link? Everyone who added this workflow from the old link loses it.") && void change({ link: "rotate" }, "New link made")}><RefreshCw size={13} /> New link</button>}
              {s.canLink && <button className="text-button" disabled={busy} onClick={() => confirm("Turn the link off? Everyone who added this workflow from it loses it.") && void change({ link: "off" }, "Link turned off")}>Turn off</button>}
            </div>
          ) : (
            s.canLink && <div><button className="secondary" disabled={busy || !workflow.enabled} onClick={() => void change({ link: "on" }, "Link sharing on")}><Globe size={14} /> Turn on link sharing</button></div>
          )}
        </div>
      )}
      {s.org && s.canLink && (
        <div className="wf-section">
          <div className="wf-section-head"><h3>Gallery</h3><small>List it for everyone on OrbytLink. An OrbytLink reviewer checks its steps first.</small></div>
          <div className="share-gallery">
            <span className="muted">{s.listing === "listed" ? "Listed in the gallery." : s.listing === "requested" ? "Waiting for review." : s.listing === "declined" ? `Not approved${s.listingNote ? `: ${s.listingNote}` : "."}` : "Not listed."}</span>
            {s.listing === "listed" || s.listing === "requested" ? (
              <button className="text-button" disabled={busy} onClick={() => void change({ listing: "withdraw" }, s.listing === "listed" ? "Removed from the gallery" : "Request withdrawn")}>{s.listing === "listed" ? "Remove from gallery" : "Withdraw request"}</button>
            ) : (
              <button className="secondary compact" disabled={busy || !workflow.enabled} onClick={() => void change({ listing: "request" }, "Sent for review")}>Ask to list it</button>
            )}
          </div>
        </div>
      )}
      {error && <div className="error">{error}</div>}
      <div className="form-footer">
        <small className="muted">{s.addedBy ? `Added in ${s.addedBy} ${s.addedBy === 1 ? "workspace" : "workspaces"}` : "Not added anywhere yet"}</small>
        <button className="primary" onClick={onClose}>Done</button>
      </div>
    </div>
  );
}

// Shared workflows added to this workspace.
export function AddedWorkflows({ installs, busy, onRun, onSettings, onRemove }: { installs: Data[]; busy: boolean; onRun: (i: Data) => void; onSettings: (i: Data) => void; onRemove: (i: Data) => void }) {
  if (!installs.length) return null;
  return (
    <section className="panel">
      <div className="section-heading"><h2>Added from others</h2><span className="count">{installs.length}</span></div>
      <div className="table-scroll">
        <table className="wf-table">
          <thead><tr><th>Workflow</th><th>Needs</th><th>Last run</th><th>Actions</th></tr></thead>
          <tbody>
            {installs.map((i) => (
              <tr key={i.id}>
                <td>
                  <div className="wf-name">
                    <strong>{i.name}</strong>
                    <span className="tag">{viaLabel[i.via]}</span>
                    {i.visibility === "workspace" && <span className="tag">Everyone here</span>}
                    {!i.enabled && <span className="tag">Off</span>}
                  </div>
                  <small>{i.problem || [i.card ? `By ${i.card.owner} · ${i.card.from}` : "", describeSchedule(i.schedule)].filter(Boolean).join(" · ")}</small>
                </td>
                <td>{i.card ? <Needs needs={i.card.needs} /> : <small className="muted">Unavailable</small>}</td>
                <td>{i.lastRunAt ? <small>{i.lastStatus} · {new Date(i.lastRunAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</small> : <small>Never</small>}</td>
                <td>
                  <div className="row-actions">
                    <button className="secondary compact" disabled={busy || !i.card || !i.enabled} onClick={() => onRun(i)}><Play size={12} /> Run</button>
                    {i.card && <button className="text-button" onClick={() => onSettings(i)}><SquarePen size={13} /> Settings</button>}
                    <button className="icon-button" aria-label={`Remove ${i.name}`} onClick={() => onRemove(i)}><Trash2 size={15} /></button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function SharedCard({ card, busy, onAdd }: { card: Data; busy: boolean; onAdd: () => void }) {
  return (
    <div className="wf-shared-card">
      <div className="wf-shared-top">
        <strong>{card.name}</strong>
        <small className="muted">By {card.owner} · {card.from}</small>
      </div>
      {card.description && <p>{card.description}</p>}
      <Needs needs={card.needs} />
      <div className="wf-shared-foot">
        <small className="muted">{card.steps} {card.steps === 1 ? "step" : "steps"}{card.decides ? " · asks you to decide" : ""}</small>
        {card.installed ? <span className="tag">Added</span> : <button className="secondary compact" disabled={busy} onClick={onAdd}>{busy ? <LoaderCircle size={13} className="spin" /> : <Plus size={13} />} Add</button>}
      </div>
    </div>
  );
}

// Workflows people shared with this person, and the gallery.
export function SharedWithYou({ version, onAdded, notify }: { version: number; onAdded: () => void; notify: (m: string) => void }) {
  const [data, setData] = useState<Data>({ sharedWithMe: [], gallery: [] });
  const [busy, setBusy] = useState("");
  useEffect(() => {
    api("/workflows-shared").then(setData, () => undefined);
  }, [version]);
  const add = async (card: Data) => {
    setBusy(card.id);
    try {
      await api("/workflow-installs", { workspace: card.workspace, id: card.id, via: card.via });
      notify(`Added ${card.name}. Run it from “Added from others”.`);
      setData(await api("/workflows-shared"));
      onAdded();
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const fresh = data.sharedWithMe.filter((c: Data) => !c.installed);
  return (
    <>
      {fresh.length > 0 && (
        <section className="panel">
          <div className="section-heading"><h2>Shared with you</h2><span className="count">{fresh.length}</span></div>
          <div className="wf-shared-grid">{fresh.map((c: Data) => <SharedCard key={`${c.workspace}:${c.id}`} card={c} busy={busy === c.id} onAdd={() => void add(c)} />)}</div>
        </section>
      )}
      {data.gallery.length > 0 && (
        <section className="panel">
          <div className="section-heading"><h2>Gallery</h2><span className="count">{data.gallery.length}</span></div>
          <div className="wf-shared-grid">{data.gallery.map((c: Data) => <SharedCard key={`${c.workspace}:${c.id}`} card={c} busy={busy === c.id} onAdd={() => void add(c)} />)}</div>
        </section>
      )}
    </>
  );
}

// Opened from /w/<token>: what the workflow is, then add it to the current workspace.
export function AddFromLink({ token, workspaceName, onAdded }: { token: string; workspaceName: string; onAdded: (install: Data) => void }) {
  const [card, setCard] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api(`/workflow-links/${encodeURIComponent(token)}`).then(setCard, (e) => setError((e as Error).message));
  }, [token]);
  if (error && !card) return <div className="form-body"><Empty icon={Workflow} title="Link not working">{error}</Empty></div>;
  if (!card) return <div className="form-body"><p className="muted">Loading…</p></div>;
  return (
    <div className="form-body">
      <div className="wf-shared-top">
        <strong>{card.name}</strong>
        <small className="muted">By {card.owner} · {card.from}</small>
      </div>
      {card.description && <p>{card.description}</p>}
      <div className="wf-arg"><span>Needs</span><Needs needs={card.needs} /></div>
      <div className="info-row"><Users size={17} /><p>It runs in <strong>{workspaceName}</strong> with this workspace's connected apps and credit. You can't see or change its steps; the owner keeps it up to date.</p></div>
      {error && <div className="error">{error}</div>}
      <div className="form-footer">
        {card.installed ? (
          <button className="primary" onClick={() => onAdded({ id: card.installed })}>Open it</button>
        ) : (
          <button
            className="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                onAdded(await api("/workflow-installs", { token }));
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Adding…" : `Add to ${workspaceName}`}
          </button>
        )}
      </div>
    </div>
  );
}

const zone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};
const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
// Settings of an added workflow: saved values for its inputs, its own schedule, who here can use it.
export function InstallSettings({ install, canConfigure, onSaved }: { install: Data; canConfigure: boolean; onSaved: () => void }) {
  const card = install.card;
  const [defaults, setDefaults] = useState<Record<string, string>>({ ...(install.defaults || {}) });
  const [schedule, setSchedule] = useState<Data | null>(install.schedule || null);
  const [visibility, setVisibility] = useState(install.visibility || "private");
  const [enabled, setEnabled] = useState(install.enabled !== false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const patchSchedule = (p: Data | null) => setSchedule(p && { every: "day", at: "09:00", timezone: zone(), inputs: {}, ...schedule, ...p });
  return (
    <form
      className="form-body"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          await api(`/workflow-installs/${install.id}`, { defaults, schedule, enabled, ...(visibility !== install.visibility ? { visibility } : {}) }, "PUT");
          onSaved();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {card.description && <p className="muted">{card.description}</p>}
      <div className="wf-section">
        <div className="wf-section-head"><h3>Saved values</h3><small>Filled in for every run, by you or your agents. Leave blank to be asked.</small></div>
        {card.inputs.length ? card.inputs.map((input: Data) => (
          <label className="wf-arg" key={input.name}>
            <span><code>{input.name}</code>{input.required !== false && <em>required</em>}</span>
            <input value={defaults[input.name] || ""} onChange={(e) => setDefaults({ ...defaults, [input.name]: e.target.value })} placeholder={input.description || "Value"} />
          </label>
        )) : <small className="muted">This workflow takes no inputs.</small>}
      </div>
      <div className="wf-section">
        <div className="wf-section-head"><h3>Schedule and access</h3></div>
        <div className="wf-arg">
          <span>Run on a schedule</span>
          <div className="wf-when">
            <select aria-label="Schedule" value={schedule?.every || ""} disabled={card.decides} onChange={(e) => patchSchedule(e.target.value ? { every: e.target.value, ...(e.target.value === "week" ? { day: schedule?.day ?? 1 } : {}) } : null)}>
              <option value="">Off</option>
              <option value="hour">Every hour</option>
              <option value="day">Every day</option>
              <option value="weekday">Weekdays</option>
              <option value="week">Every week</option>
            </select>
            {schedule?.every === "week" && (
              <select aria-label="Day" value={schedule.day ?? 1} onChange={(e) => patchSchedule({ day: Number(e.target.value) })}>
                {days.map((d, i) => <option key={d} value={i}>{d}</option>)}
              </select>
            )}
            {schedule && <input aria-label="Time" type="time" value={schedule.at} onChange={(e) => patchSchedule({ at: e.target.value || "09:00" })} />}
          </div>
        </div>
        {card.decides && <small className="muted wf-note">It asks a person to decide, so it can't run on a schedule.</small>}
        {schedule && <small className="muted wf-note">Runs in {schedule.timezone}, as you, with the saved values above.</small>}
        {canConfigure && install.via !== "email" && (
          <div className="wf-arg">
            <span>Who can use it</span>
            <select aria-label="Who can use it" value={visibility} onChange={(e) => setVisibility(e.target.value)}>
              <option value="private">Only me (my agents and me)</option>
              <option value="workspace">Everyone in this workspace</option>
            </select>
          </div>
        )}
        <label className="check-row">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <span>On<small>When off, agents don't get it and schedules don't run.</small></span>
        </label>
      </div>
      {error && <div className="error">{error}</div>}
      <div className="form-footer"><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button></div>
    </form>
  );
}
