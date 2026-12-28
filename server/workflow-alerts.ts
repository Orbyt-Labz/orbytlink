import { mailConfigured, scheduleFailedMail, sendMail } from "./mail.js";
import { identityFor } from "./orgs.js";
import { origin } from "./mcp-oauth.js";
import type { Store } from "./store.js";

// A scheduled run has nobody watching, so a failure is emailed to the person who set the schedule
// (or, once they have left the workspace, to the workflow's owner). One email per bad spell: the
// next goes out only after a scheduled run has worked, or the workflow has been changed.
export async function scheduleFailed(store: Store, w: string, workflowId: string, error: string) {
  const kind = store.list(w, "workflows").some((r) => r.id === workflowId) ? "workflows" : "workflow_installs";
  const wf = store.list(w, kind).find((r) => r.id === workflowId);
  if (!wf?.schedule || wf.scheduleAlertedAt || !mailConfigured()) return;
  const to = [wf.scheduledBy, wf.createdBy].find((email) => {
    const account = email && (store.db.prepare("SELECT id,email,name,workspace,active_workspace FROM accounts WHERE email=? AND disabled=0").get(email) as any);
    return account && identityFor(store, account, w);
  });
  if (!to) return;
  // Marked before sending, so two failures close together send one email.
  store.put(w, kind, { ...wf, scheduleAlertedAt: new Date().toISOString() });
  try {
    await sendMail(scheduleFailedMail({ to, name: wf.name, error: error.slice(0, 300), link: `${origin()}/#workflows` }));
    store.audit(w, to, "workflow.failure-emailed", wf.name);
  } catch (e) {
    console.error(`[${new Date().toISOString()}] failure email for workflow "${wf.name}" not sent: ${(e as Error).message}`);
    const now = store.list(w, kind).find((r) => r.id === workflowId);
    if (now) store.put(w, kind, { ...now, scheduleAlertedAt: undefined });
  }
}
