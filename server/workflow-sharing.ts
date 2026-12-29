import { requirePlan } from "./limits.js";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Row, Store } from "./store.js";
import type { Identity } from "./schema.js";
import { origin } from "./mcp-oauth.js";
import { mailConfigured, sendMail, workflowShareMail } from "./mail.js";
import { enabledApis, gatewayTools, API_REQUEST_TOOL } from "./gateway.js";
import { AI_TOOL } from "./ai.js";
import { BROWSER_TOOL } from "./browser.js";
import { INSTANT_CALL } from "./instant.js";
import { JUDGE, scheduleSchema, syncSchedule, unschedule, workflowToolName, type Binding } from "./workflows.js";

// ── Sharing workflows ────────────────────────────────────────────────────────
// A shared workflow works like software someone else uses: they add it to one of their workspaces
// and run it there, with their own connected apps, credit and inputs. They never see its steps and
// can't change it; the owner's edits reach them at once. Who can get it:
//   - named people (by email), from any workspace: the only way out of a personal workspace;
//   - anyone signed in who has the link (org workspaces; admins turn it on);
//   - anyone, from the gallery, once an OrbytLink operator has approved the listing (org admins ask).
// Every run checks the share still holds, so turning it off stops everyone who added it that way.

const fail = (message: string, status = 400) => Object.assign(new Error(message), { status, safe: true });
// Admins of an organization; in a personal workspace, its owner. Never an agent's token.
const isAdmin = (i: Identity) => i.authMethod !== "token" && (i.org ? i.role === "admin" : true);
const MAX_PEOPLE = 50;
const MAX_SHARE_MAIL_PER_DAY = 20;
export const workflowLink = (token: string) => `${origin()}/w/${token}`;

function ensureTables(store: Store) {
  store.db.exec("CREATE TABLE IF NOT EXISTS workflow_share_mail(workspace TEXT NOT NULL, sent_at INTEGER NOT NULL)");
}

const nameOf = (store: Store, email: string) => ((store.db.prepare("SELECT name FROM accounts WHERE email=?").get(email) as { name?: string } | undefined)?.name || email);
const workspaceName = (store: Store, w: string) => {
  const org = store.db.prepare("SELECT name FROM orgs WHERE id=?").get(w) as { name?: string } | undefined;
  if (org?.name) return org.name;
  const owner = store.db.prepare("SELECT name FROM accounts WHERE workspace=?").get(w) as { name?: string } | undefined;
  return owner?.name ? `${owner.name}’s workspace` : "A workspace";
};
const isOrgWorkspace = (store: Store, w: string) => !!store.db.prepare("SELECT 1 FROM orgs WHERE id=?").get(w);

export const sharingSchema = z.object({
  sharedWith: z.array(z.string().trim().toLowerCase().email()).max(MAX_PEOPLE).optional(),
  link: z.enum(["on", "off", "rotate"]).optional(),
  listing: z.enum(["request", "withdraw"]).optional(),
  notify: z.boolean().default(true),
});

// What the owner's share panel shows.
export function sharingOf(store: Store, identity: Identity, wf: Row) {
  return {
    sharedWith: (wf.sharedWith || []) as string[],
    link: wf.link?.on ? { on: true, url: workflowLink(wf.link.token) } : { on: false },
    listing: (wf.listing || null) as null | "requested" | "listed" | "declined",
    listingNote: wf.listingNote || "",
    // A personal workspace shares with named people only; links and the gallery are org admins'.
    canLink: isOrgWorkspace(store, identity.workspace) && isAdmin(identity),
    org: isOrgWorkspace(store, identity.workspace),
    addedBy: (store.db.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='workflow_installs' AND json_extract(data,'$.source.workspace')=? AND json_extract(data,'$.source.id')=?").get(identity.workspace, wf.id) as { n: number }).n,
  };
}

// Change who can use a workflow. The owner (or an admin) shares with people; links and gallery
// listings take an org admin.
export async function setSharing(store: Store, identity: Identity, wf: Row, input: unknown, manageable: (wf: Row, i: Identity) => boolean) {
  ensureTables(store);
  const w = identity.workspace;
  if (identity.authMethod === "token") throw fail("Sharing is changed in OrbytLink, not by an agent.", 403);
  if (!manageable(wf, identity)) throw fail("Only an admin or the workflow's owner can share it.", 403);
  const data = sharingSchema.parse(input);
  const org = isOrgWorkspace(store, w);
  const next: Row = { ...wf };
  const added: string[] = [];
  if (data.sharedWith) {
    const people = [...new Set(data.sharedWith.filter((e) => e !== identity.user))];
    const before = new Set<string>(wf.sharedWith || []);
    for (const p of people) if (!before.has(p)) added.push(p);
    next.sharedWith = people;
  }
  if (data.link) {
    if (!org) throw fail("In a personal workspace a workflow can be shared with named people only.", 403);
    if (!isAdmin(identity)) throw fail("Only an admin can share a workflow by link.", 403);
    next.link = data.link === "off" ? { ...(wf.link || {}), on: false } : { on: true, token: data.link === "rotate" || !wf.link?.token ? randomBytes(12).toString("base64url") : wf.link.token };
  }
  if (data.listing) {
    if (!org) throw fail("Only workflows of an organization can be listed in the gallery.", 403);
    if (!isAdmin(identity)) throw fail("Only an admin can ask to list a workflow in the gallery.", 403);
    next.listing = data.listing === "request" ? (wf.listing === "listed" ? "listed" : "requested") : null;
    next.listingNote = "";
    if (data.listing === "request") next.listingRequestedBy = identity.user;
  }
  if ((next.sharedWith?.length || next.link?.on || next.listing) && !wf.enabled) throw fail("Enable the workflow before sharing it.", 409);
  const uses = (wf.steps || []).filter((s: Row) => String(s.tool).startsWith("fn__")).map((s: Row) => s.id);
  if (uses.length && (next.sharedWith?.length || next.link?.on || next.listing)) throw fail(`Steps that run functions (${uses.join(", ")}) can't be shared yet.`, 409);
  const row = store.put(w, "workflows", next);
  store.audit(w, identity.user, "workflow.sharing-changed", wf.name);
  if (data.notify && added.length) void notifyShared(store, identity, row, added);
  return sharingOf(store, identity, row);
}
async function notifyShared(store: Store, identity: Identity, wf: Row, to: string[]) {
  if (!mailConfigured()) return;
  const sent = (store.db.prepare("SELECT COUNT(*) AS n FROM workflow_share_mail WHERE workspace=? AND sent_at>?").get(identity.workspace, Date.now() - 86_400_000) as { n: number }).n;
  for (const person of to.slice(0, Math.max(0, MAX_SHARE_MAIL_PER_DAY - sent))) {
    try {
      await sendMail(workflowShareMail({ to: person, sharer: identity.displayName || identity.user, name: wf.name, description: wf.description || "", link: `${origin()}/#workflows` }));
      store.db.prepare("INSERT INTO workflow_share_mail(workspace,sent_at) VALUES(?,?)").run(identity.workspace, Date.now());
    } catch {
      // Sharing holds even when the email can't be sent.
    }
  }
}

// ── What a shared workflow needs ──────────────────────────────────────────────
type Need = { kind: "app" | "api" | "credit" | "browser"; label: string; ok: boolean; detail?: string };
const staticArg = (v: unknown) => (typeof v === "string" && !v.includes("{{") ? v.trim() : "");
export function needsOf(store: Store, w: string, wf: Row): Need[] {
  const needs = new Map<string, Need>();
  const tools = gatewayTools(store, w);
  const bindings: Record<string, Binding> = wf.bindings || {};
  const apis = new Set(enabledApis(store, w).map((a) => a.slug));
  for (const s of (wf.steps || []) as Row[]) {
    const b = bindings[s.tool];
    if (b) {
      const has = tools.some((t) => t.tool.name === b.tool && hostOf(t.connection.endpoint) === b.host);
      const prev = needs.get(`app:${b.host}`);
      needs.set(`app:${b.host}`, { kind: "app", label: b.app, detail: b.host, ok: (prev ? prev.ok : true) && has });
    } else if (s.tool === API_REQUEST_TOOL) {
      const slug = staticArg(s.args?.api);
      if (slug) needs.set(`api:${slug}`, { kind: "api", label: slug, ok: apis.has(slug), detail: "Stored API" });
    } else if (s.tool === AI_TOOL || (s.tool === JUDGE && (s.mode || wf.judgment) === "ai")) needs.set("credit:ai", { kind: "credit", label: "AI models", ok: true, detail: "Uses your workspace's credit" });
    else if (s.tool === INSTANT_CALL) needs.set("credit:instant", { kind: "credit", label: "Instant tools", ok: true, detail: "Uses your workspace's credit" });
    else if (s.tool === BROWSER_TOOL) needs.set("browser", { kind: "browser", label: "Browser", ok: true, detail: "Runs in your browser or on the server" });
  }
  return [...needs.values()];
}
const hostOf = (endpoint: unknown) => {
  try {
    return new URL(String(endpoint)).host.toLowerCase();
  } catch {
    return "";
  }
};

// What someone who may use a workflow sees: never its steps or notes.
function cardOf(store: Store, viewer: Identity, home: string, wf: Row, via: "email" | "link" | "gallery") {
  const installed = store.list(viewer.workspace, "workflow_installs").find((r) => r.source?.workspace === home && r.source?.id === wf.id);
  return {
    id: wf.id,
    workspace: home,
    name: wf.name,
    description: wf.description || "",
    inputs: wf.inputs || [],
    ui: wf.ui || null,
    steps: (wf.steps || []).length,
    decides: (wf.steps || []).some((s: Row) => s.tool === JUDGE && (s.mode || wf.judgment) !== "ai"),
    owner: nameOf(store, wf.createdBy),
    from: workspaceName(store, home),
    via,
    needs: needsOf(store, viewer.workspace, wf),
    installed: installed?.id || null,
  };
}
const rowsWhere = (store: Store, where: string, ...params: string[]) =>
  (store.db.prepare(`SELECT workspace, data FROM records WHERE kind='workflows' AND ${where} LIMIT 200`).all(...params) as { workspace: string; data: string }[]).map((r) => ({ workspace: r.workspace, wf: JSON.parse(r.data) as Row }));

// Workflows named people shared with this person, from any workspace.
export function sharedWithMe(store: Store, identity: Identity) {
  return rowsWhere(store, "EXISTS(SELECT 1 FROM json_each(records.data,'$.sharedWith') WHERE value=?) AND json_extract(data,'$.enabled')=1", identity.user).map((r) => cardOf(store, identity, r.workspace, r.wf, "email"));
}
// The gallery: workflows an operator approved for everyone.
export function gallery(store: Store, identity: Identity) {
  return rowsWhere(store, "json_extract(data,'$.listing')='listed' AND json_extract(data,'$.enabled')=1").map((r) => cardOf(store, identity, r.workspace, r.wf, "gallery"));
}
function byLink(store: Store, token: string) {
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(token)) return undefined;
  return rowsWhere(store, "json_extract(data,'$.link.token')=? AND json_extract(data,'$.link.on')=1 AND json_extract(data,'$.enabled')=1", token)[0];
}
export function linkCard(store: Store, identity: Identity, token: string) {
  const r = byLink(store, token);
  if (!r) throw fail("This link doesn't work any more. Ask whoever shared it for a new one.", 404);
  return cardOf(store, identity, r.workspace, r.wf, "link");
}

// ── Installs: a shared workflow added to a workspace ─────────────────────────
// Whether the person who added it may still use it.
function stillShared(wf: Row | undefined, install: Row) {
  if (!wf || !wf.enabled) return "The owner disabled or deleted this workflow.";
  if (install.via === "email" && !(wf.sharedWith || []).includes(install.createdBy)) return "The owner stopped sharing this workflow with you.";
  if (install.via === "link" && !(wf.link?.on && wf.link.token === install.token)) return "The owner turned off the link this workflow was added from.";
  if (install.via === "gallery" && wf.listing !== "listed") return "This workflow is no longer in the gallery.";
  return "";
}
export function openInstall(store: Store, identity: Identity, install: Row) {
  const wf = store.list(install.source.workspace, "workflows").find((r) => r.id === install.source.id);
  const why = stillShared(wf, install);
  if (why) return { error: why };
  // Named-people shares are personal: only the person it was shared with runs it.
  if (install.via === "email" && identity.user !== install.createdBy) return { error: "This workflow was shared with someone else." };
  return { workflow: wf!, home: { workspace: install.source.workspace, owner: wf!.createdBy, bindings: wf!.bindings || {} } };
}

const MAX_INSTALLS = 200;
export const addSchema = z.union([
  z.object({ token: z.string().max(40) }),
  z.object({ workspace: z.string().max(80), id: z.string().max(80), via: z.enum(["email", "gallery"]) }),
]);
export function addInstall(store: Store, identity: Identity, input: unknown) {
  const w = identity.workspace;
  if (identity.authMethod === "token") throw fail("Shared workflows are added in OrbytLink, not by an agent.", 403);
  if (!identity.permissions.includes("call")) throw fail("You can't run workflows in this workspace.", 403);
  const data = addSchema.parse(input);
  let home: string, wf: Row | undefined, via: "email" | "link" | "gallery", token: string | undefined;
  if ("token" in data) {
    const r = byLink(store, data.token);
    if (!r) throw fail("This link doesn't work any more. Ask whoever shared it for a new one.", 404);
    ({ workspace: home, wf } = r);
    via = "link";
    token = data.token;
  } else {
    home = data.workspace;
    wf = store.list(home, "workflows").find((r) => r.id === data.id);
    via = data.via;
    const probe = { id: "", via, createdBy: identity.user };
    if (!wf || stillShared(wf, probe)) throw fail("That workflow isn't shared with you.", 404);
  }
  const existing = store.list(w, "workflow_installs").find((r) => r.source?.workspace === home && r.source?.id === wf!.id);
  if (existing) return existing;
  if (store.list(w, "workflow_installs").length >= MAX_INSTALLS) throw fail(`A workspace can add up to ${MAX_INSTALLS} shared workflows.`, 409);
  const row = store.put(w, "workflow_installs", {
    source: { workspace: home, id: wf!.id },
    name: wf!.name,
    via,
    ...(token ? { token } : {}),
    createdBy: identity.user,
    // Added for the person who added it; an admin can open a link or gallery workflow to everyone.
    visibility: "private",
    enabled: true,
    defaults: {},
    schedule: null,
    scheduledBy: null,
    createdAt: new Date().toISOString(),
  });
  store.audit(w, identity.user, "workflow.added", wf!.name);
  return row;
}
const ident = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
// Built on first use: workflows.ts and this module import each other.
const installUpdateSchema = () =>
  z.object({
    enabled: z.boolean().optional(),
    visibility: z.enum(["private", "workspace"]).optional(),
    defaults: z.record(ident, z.string().max(4000)).optional(),
    schedule: scheduleSchema.nullable().optional(),
  });
export function updateInstall(store: Store, identity: Identity, install: Row, input: unknown) {
  const w = identity.workspace;
  const admin = identity.permissions.includes("configure") && identity.authMethod !== "token";
  if (install.createdBy !== identity.user && !admin) throw fail("Only the person who added it, or an admin, can change it.", 403);
  const data = installUpdateSchema().parse(input) as { enabled?: boolean; visibility?: "private" | "workspace"; defaults?: Record<string, string>; schedule?: Row | null };
  if (data.visibility === "workspace") {
    if (!admin) throw fail("Only an admin can open a workflow to the whole workspace.", 403);
    if (install.via === "email") throw fail("A workflow shared with you by name stays yours. Ask the owner to share it by link to open it to your workspace.", 409);
  }
  const opened = openInstall(store, identity, install);
  if ("error" in opened && opened.error) throw fail(opened.error, 409);
  const wf = (opened as { workflow: Row }).workflow;
  if (data.schedule) {
    if (JSON.stringify(data.schedule) !== JSON.stringify(install.schedule)) requirePlan(store, w, "workflows.schedules");
    if (wf.steps.some((s: Row) => s.tool === JUDGE && (s.mode || wf.judgment) !== "ai")) throw fail("This workflow asks a person to decide, so it can't run on a schedule.", 409);
    for (const i of wf.inputs || []) if (i.required && !String(data.schedule.inputs?.[i.name] ?? data.defaults?.[i.name] ?? install.defaults?.[i.name] ?? "").trim()) throw fail(`A scheduled run needs a value for "${i.name}".`);
  }
  const known = new Set((wf.inputs || []).map((i: Row) => i.name));
  const defaults = data.defaults ? Object.fromEntries(Object.entries(data.defaults).filter(([k]) => known.has(k))) : install.defaults;
  const schedule = data.schedule === undefined ? install.schedule : data.schedule;
  const row = store.put(w, "workflow_installs", {
    ...install,
    ...(data.enabled === undefined ? {} : { enabled: data.enabled }),
    ...(data.visibility ? { visibility: data.visibility } : {}),
    defaults,
    schedule: schedule ?? null,
    scheduleAlertedAt: undefined,
    scheduledBy: schedule ? (JSON.stringify(schedule) === JSON.stringify(install.schedule) ? install.scheduledBy || identity.user : identity.user) : null,
    name: wf.name,
  });
  syncSchedule(store, w, row);
  store.audit(w, identity.user, "workflow.added-changed", wf.name);
  return row;
}
export function removeInstall(store: Store, identity: Identity, install: Row) {
  const admin = identity.permissions.includes("configure") && identity.authMethod !== "token";
  if (install.createdBy !== identity.user && !admin) throw fail("Only the person who added it, or an admin, can remove it.", 403);
  store.remove(identity.workspace, "workflow_installs", install.id);
  unschedule(store, install.id);
  store.audit(identity.workspace, identity.user, "workflow.removed", install.name);
  return { ok: true };
}
const visibleInstall = (r: Row, i: Identity) => r.visibility === "workspace" || r.createdBy === i.user;
// The installs this person sees, with what each needs and whether it still works.
export function installsFor(store: Store, identity: Identity) {
  return store
    .list(identity.workspace, "workflow_installs")
    .filter((r) => visibleInstall(r, identity) || identity.permissions.includes("configure"))
    .map((r) => {
      const wf = store.list(r.source.workspace, "workflows").find((x) => x.id === r.source.id);
      const why = stillShared(wf, r);
      return {
        ...r,
        card: wf && !why ? cardOf(store, identity, r.source.workspace, wf, r.via) : null,
        problem: why || null,
        mine: r.createdBy === identity.user,
      };
    });
}
// Installs whose tool this person's agents get: enabled, visible to them and still shared.
export function installTools(store: Store, identity: Identity) {
  const out: { install: Row; workflow: Row }[] = [];
  for (const r of store.list(identity.workspace, "workflow_installs")) {
    if (!r.enabled || !visibleInstall(r, identity)) continue;
    const opened = openInstall(store, identity, r);
    if ("workflow" in opened && opened.workflow) out.push({ install: r, workflow: opened.workflow });
  }
  return out;
}
export const installToolName = (wf: Row) => workflowToolName(wf);

// ── Gallery listings, decided by OrbytLink operators ─────────────────────────
export function listingRequests(store: Store) {
  return rowsWhere(store, "json_extract(data,'$.listing') IN ('requested','listed')").map(({ workspace, wf }) => ({
    workspace,
    id: wf.id,
    name: wf.name,
    description: wf.description || "",
    steps: (wf.steps || []).map((s: Row) => ({ id: s.id, tool: s.tool })),
    status: wf.listing,
    from: workspaceName(store, workspace),
    requestedBy: wf.listingRequestedBy || wf.createdBy,
  }));
}
export function decideListing(store: Store, operator: string, workspace: string, id: string, approve: boolean, note = "") {
  const wf = store.list(workspace, "workflows").find((r) => r.id === id);
  if (!wf || !["requested", "listed"].includes(wf.listing)) throw fail("No listing request for that workflow.", 404);
  store.put(workspace, "workflows", { ...wf, listing: approve ? "listed" : "declined", listingNote: note.slice(0, 300), listingDecidedBy: operator });
  store.audit(workspace, operator, approve ? "workflow.listing-approved" : "workflow.listing-declined", wf.name);
  return { ok: true };
}
