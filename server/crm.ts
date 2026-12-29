import { randomBytes } from "node:crypto";
import type { Express, RequestHandler, Response } from "express";
import type { Row, Store } from "./store.js";
import type { Identity } from "./schema.js";
import { apiCall } from "./apis.js";

// The workspace's CRM, for agents and workflows: they can look records up, and they can suggest a
// change. A suggestion waits in OrbytLink → Approvals until a person, signed in in a browser, approves
// it; only then is anything written to the CRM, by this file. No tool and no token can approve.
//
// An adapter per CRM says how to find, read, change and add a record. It works on the workspace's
// existing connection (a stored API), whether that was made with a pasted token or a sign-in.
const fail = (message: string, status = 409) => Object.assign(new Error(message), { safe: true, status });
const origin = () => (process.env.APP_ORIGIN || "http://127.0.0.1:3100").replace(/\/+$/, "");
export const approvalsLink = () => `${origin()}/#approvals`;
export const CRM_TOOL = "orbytlink__crm";

export type CrmRecord = { object: string; id: string; name: string; email?: string; fields: Record<string, unknown>; link?: string };
export type Request = (req: { method: "GET" | "POST" | "PATCH"; path: string; query?: Record<string, string>; body?: unknown }) => Promise<{ status: number; ok: boolean; body: any }>;
export type Adapter = {
  id: string;
  name: string;
  owns(api: Row): boolean;
  objects: string[];
  person: string; // the object a new person is added as
  find(call: Request, by: { object: string; email?: string; query?: string }): Promise<CrmRecord[]>;
  get(call: Request, object: string, id: string, fields: string[]): Promise<CrmRecord>;
  update(call: Request, object: string, id: string, fields: Record<string, unknown>): Promise<void>;
  create(call: Request, object: string, fields: Record<string, unknown>): Promise<string>;
  // How the outcome of a conversation is written on a record of this kind; empty when it has no place.
  outcome(object: string, outcome: Outcome): Record<string, unknown>;
  newPerson(p: { email: string; first_name?: string; last_name?: string; company?: string }): Record<string, unknown>;
};
export const OUTCOMES = ["interested", "not_now", "not_interested", "wrong_person"] as const;
export type Outcome = (typeof OUTCOMES)[number];
const hostOf = (v: unknown) => {
  try {
    return new URL(String(v)).hostname.toLowerCase();
  } catch {
    return "";
  }
};
const need = (r: { status: number; ok: boolean; body: any }, name: string) => {
  if (r.ok) return r.body;
  const why = r.body?.message ?? r.body?.[0]?.message ?? r.body?.error_description;
  throw fail(`${name} answered HTTP ${r.status}${why ? `: ${String(why).slice(0, 200)}` : ""}`, 502);
};
const seg = (v: string) => encodeURIComponent(v);

// ── HubSpot ──────────────────────────────────────────────────────────────────
// https://developers.hubspot.com/docs/api-reference/crm-contacts-v3
const HS_FIELDS: Record<string, string[]> = {
  contacts: ["email", "firstname", "lastname", "company", "jobtitle", "phone", "lifecyclestage", "hs_lead_status"],
  companies: ["name", "domain", "industry", "phone", "city", "country"],
  deals: ["dealname", "amount", "dealstage", "pipeline", "closedate"],
};
const hsRecord = (object: string, r: any): CrmRecord => {
  const p = r?.properties ?? {};
  return { object, id: String(r?.id ?? ""), name: object === "contacts" ? [p.firstname, p.lastname].filter(Boolean).join(" ") || p.email || "" : p.name || p.dealname || "", ...(p.email ? { email: p.email } : {}), fields: p };
};
const hubspot: Adapter = {
  id: "hubspot",
  name: "HubSpot",
  owns: (a) => hostOf(a.baseUrl) === "api.hubapi.com",
  objects: ["contacts", "companies", "deals"],
  person: "contacts",
  async find(call, { object, email, query }) {
    if (email && object === "contacts") {
      const r = await call({ method: "GET", path: `/crm/v3/objects/contacts/${seg(email)}`, query: { idProperty: "email", properties: HS_FIELDS.contacts.join(",") } });
      return r.status === 404 ? [] : [hsRecord(object, need(r, "HubSpot"))];
    }
    const r = await call({ method: "POST", path: `/crm/v3/objects/${object}/search`, body: { query: query || email, limit: 10, properties: HS_FIELDS[object] } });
    return (need(r, "HubSpot").results ?? []).map((x: any) => hsRecord(object, x));
  },
  async get(call, object, id, fields) {
    return hsRecord(object, need(await call({ method: "GET", path: `/crm/v3/objects/${object}/${seg(id)}`, query: { properties: [...new Set([...HS_FIELDS[object], ...fields])].join(",") } }), "HubSpot"));
  },
  async update(call, object, id, properties) {
    need(await call({ method: "PATCH", path: `/crm/v3/objects/${object}/${seg(id)}`, body: { properties } }), "HubSpot");
  },
  async create(call, object, properties) {
    return String(need(await call({ method: "POST", path: `/crm/v3/objects/${object}`, body: { properties } }), "HubSpot").id);
  },
  outcome: (object, o) => (object === "contacts" ? { hs_lead_status: { interested: "CONNECTED", not_now: "BAD_TIMING", not_interested: "UNQUALIFIED", wrong_person: "UNQUALIFIED" }[o] } : {}),
  newPerson: (p) => ({ email: p.email, ...(p.first_name ? { firstname: p.first_name } : {}), ...(p.last_name ? { lastname: p.last_name } : {}), ...(p.company ? { company: p.company } : {}) }),
};
// ── Salesforce ───────────────────────────────────────────────────────────────
// https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/
const SF_FIELDS: Record<string, string[]> = {
  Lead: ["Id", "Name", "Email", "Company", "Title", "Status"],
  Contact: ["Id", "Name", "Email", "Title", "Phone", "AccountId"],
  Account: ["Id", "Name", "Website", "Industry", "Phone"],
  Opportunity: ["Id", "Name", "StageName", "Amount", "CloseDate", "AccountId"],
};
const sfRecord = (object: string, r: any): CrmRecord => {
  const { attributes: _a, Id, ...fields } = r ?? {};
  return { object, id: String(Id ?? ""), name: String(fields.Name ?? ""), ...(fields.Email ? { email: fields.Email } : {}), fields };
};
// Text inside a query's quotes. % and _ are wildcards in LIKE.
const soql = (v: string) => v.replace(/[\\'"]/g, "\\$&").replace(/[\r\n\t]/g, " ");
const like = (v: string) => soql(v).replace(/[%_]/g, "\\$&");
const sfId = (id: string) => {
  if (!/^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/.test(id)) throw fail("That isn't a Salesforce record id.", 400);
  return id;
};
const salesforce: Adapter = {
  id: "salesforce",
  name: "Salesforce",
  owns: (a) => a.channel?.provider === "salesforce",
  objects: ["Lead", "Contact", "Account", "Opportunity"],
  person: "Lead",
  async find(call, { object, email, query }) {
    const people = object === "Lead" || object === "Contact";
    if (email && !people) throw fail("Find an account or opportunity by name, with query.", 400);
    const where = email ? `Email = '${soql(email)}'` : `Name LIKE '%${like(query || "")}%'`;
    // A converted lead is history; its contact is the live record.
    const q = `SELECT ${SF_FIELDS[object].join(", ")} FROM ${object} WHERE ${where}${object === "Lead" ? " AND IsConverted = false" : ""} LIMIT 10`;
    return (need(await call({ method: "GET", path: "/query", query: { q } }), "Salesforce").records ?? []).map((r: any) => sfRecord(object, r));
  },
  async get(call, object, id, fields) {
    return sfRecord(object, need(await call({ method: "GET", path: `/sobjects/${object}/${sfId(id)}`, query: { fields: [...new Set([...SF_FIELDS[object], ...fields])].join(",") } }), "Salesforce"));
  },
  async update(call, object, id, fields) {
    need(await call({ method: "PATCH", path: `/sobjects/${object}/${sfId(id)}`, body: fields }), "Salesforce");
  },
  async create(call, object, fields) {
    return String(need(await call({ method: "POST", path: `/sobjects/${object}`, body: fields }), "Salesforce").id);
  },
  // Only a lead has a status every company starts with; contacts have no standard place for this.
  outcome: (object, o) => (object === "Lead" && o !== "not_now" ? { Status: o === "interested" ? "Working - Contacted" : "Closed - Not Converted" } : {}),
  newPerson: (p) => ({ Email: p.email, LastName: p.last_name || p.first_name || p.email.split("@")[0], ...(p.first_name && p.last_name ? { FirstName: p.first_name } : {}), Company: p.company || p.email.split("@")[1] }),
};
export const adapters: Adapter[] = [hubspot, salesforce];

// ── The connection ───────────────────────────────────────────────────────────
type Crm = { api: Row; adapter: Adapter };
export function connectedCrms(store: Store, w: string): Crm[] {
  return store
    .list(w, "apis")
    .filter((a) => a.enabled)
    .flatMap((api) => {
      const adapter = adapters.find((x) => x.owns(api));
      return adapter ? [{ api, adapter }] : [];
    });
}
function crmOf(store: Store, w: string, wanted?: unknown): Crm {
  const all = connectedCrms(store, w);
  const hit = wanted ? all.find((c) => c.adapter.id === String(wanted).toLowerCase() || c.api.id === wanted) : all[0];
  if (!hit) throw fail(`No ${wanted ? "such CRM" : "CRM"} is connected. An admin can connect ${adapters.map((a) => a.name).join(" or ")} from OrbytLink → Catalog.`, 412);
  return hit;
}
// Reads go out as they are. A write is only ever sent by decide(), after a person approved it.
const caller = (store: Store, w: string, api: Row, approved = false): Request => async (req) => {
  // A search is a read, though HubSpot takes it as a POST.
  if (req.method !== "GET" && !approved && !(req.method === "POST" && /\/search$/.test(req.path))) throw fail("A change to the CRM needs a person's approval.", 403);
  return apiCall(store, w, store.get(w, "apis", api.id), { method: req.method, path: req.path, query: req.query ?? {}, body: req.body }, { write: true, anyPath: true });
};
const objectOf = (c: Crm, v: unknown) => {
  // "contact", "Contacts", "companies": the same kind however it is written.
  const one = (x: string) => x.toLowerCase().replace(/ies$/, "y").replace(/s$/, "");
  const hit = c.adapter.objects.find((x) => one(x) === one(String(v || c.adapter.person)));
  if (!hit) throw fail(`object is one of: ${c.adapter.objects.join(", ")}.`, 400);
  return hit;
};

// ── Suggested changes ────────────────────────────────────────────────────────
const ready = new WeakSet<Store>();
export function initCrm(store: Store) {
  if (ready.has(store)) return;
  store.db.exec(`CREATE TABLE IF NOT EXISTS crm_changes(id TEXT PRIMARY KEY, workspace TEXT NOT NULL, api_id TEXT NOT NULL, crm TEXT NOT NULL, object TEXT NOT NULL, record_id TEXT, record_name TEXT NOT NULL,
    changes TEXT NOT NULL, before TEXT NOT NULL, reason TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', decided_by TEXT, decided_at INTEGER, error TEXT);
  CREATE INDEX IF NOT EXISTS crm_changes_ws ON crm_changes(workspace, status, created_at);`);
  ready.add(store);
}
const view = (r: any) => ({ id: r.id, crm: r.crm, object: r.object, recordId: r.record_id, record: r.record_name, changes: JSON.parse(r.changes), before: JSON.parse(r.before), reason: r.reason, createdBy: r.created_by, createdAt: r.created_at, status: r.status, decidedBy: r.decided_by, decidedAt: r.decided_at, error: r.error });
export function crmChanges(store: Store, w: string, status = "pending") {
  initCrm(store);
  const rows = status === "pending" ? store.db.prepare("SELECT * FROM crm_changes WHERE workspace=? AND status IN ('pending','failed') ORDER BY created_at DESC LIMIT 200").all(w) : store.db.prepare("SELECT * FROM crm_changes WHERE workspace=? AND status NOT IN ('pending','failed') ORDER BY decided_at DESC LIMIT 50").all(w);
  return rows.map(view);
}
export const pendingChanges = (store: Store, w: string) => {
  initCrm(store);
  return Number((store.db.prepare("SELECT count(*) n FROM crm_changes WHERE workspace=? AND status IN ('pending','failed')").get(w) as { n: number }).n);
};
const cleanFields = (v: unknown) => {
  const out: Record<string, unknown> = {};
  if (v && typeof v === "object" && !Array.isArray(v))
    for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 30)) if (/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(k) && (x === null || ["string", "number", "boolean"].includes(typeof x))) out[k] = typeof x === "string" ? x.slice(0, 5000) : x;
  return out;
};
const EMAIL = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;

export async function suggestChange(store: Store, i: Identity, a: Record<string, unknown>) {
  initCrm(store);
  const w = i.workspace;
  const c = crmOf(store, w, a.crm);
  const call = caller(store, w, c.api);
  const email = String(a.email ?? "").trim().toLowerCase();
  const wantsObject = a.object ? objectOf(c, a.object) : undefined;
  let record: CrmRecord | undefined;
  if (a.id) record = await c.adapter.get(call, wantsObject ?? c.adapter.person, String(a.id), Object.keys(cleanFields(a.changes)));
  else if (EMAIL.test(email)) {
    // A person can be a contact or a lead: whichever holds this address.
    for (const object of wantsObject ? [wantsObject] : [...new Set([c.adapter.person, ...c.adapter.objects.filter((o) => /^(contacts?|leads?)$/i.test(o))])]) {
      record = (await c.adapter.find(call, { object, email }))[0];
      if (record) break;
    }
  } else throw fail("Say which record: id, or a person's email.", 400);
  const object = record?.object ?? wantsObject ?? c.adapter.person;
  const outcome = OUTCOMES.find((o) => o === a.outcome);
  const given = { ...(outcome ? c.adapter.outcome(object, outcome) : {}), ...cleanFields(a.changes) };
  const known = record?.fields ?? {};
  const changes = record ? Object.fromEntries(Object.entries(given).filter(([k, v]) => String(known[k] ?? "") !== String(v ?? ""))) : { ...c.adapter.newPerson({ email, first_name: String(a.first_name ?? ""), last_name: String(a.last_name ?? ""), company: String(a.company ?? "") }), ...given };
  if (!Object.keys(changes).length) return { status: "nothing_to_change", record: record?.name, note: record && !Object.keys(given).length ? `${c.adapter.name} has no standard field for that on this record. Give changes: {field: value}.` : `${c.adapter.name} already says this.` };
  const same = store.db.prepare("SELECT * FROM crm_changes WHERE workspace=? AND api_id=? AND object=? AND record_name=? AND changes=? AND status='pending'").get(w, c.api.id, object, record?.name || email, JSON.stringify(changes)) as any;
  if (same) return { ...view(same), note: "Already waiting for approval.", approve: approvalsLink() };
  const id = `crm_${randomBytes(9).toString("hex")}`;
  store.db
    .prepare("INSERT INTO crm_changes(id,workspace,api_id,crm,object,record_id,record_name,changes,before,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, w, c.api.id, c.adapter.name, object, record?.id ?? null, record?.name || email, JSON.stringify(changes), JSON.stringify(Object.fromEntries(Object.keys(changes).map((k) => [k, known[k] ?? null]))), String(a.reason ?? "").slice(0, 500), i.user, Date.now());
  store.audit(w, i.user, "crm.suggested", `${c.adapter.name} · ${object}`);
  return { ...view(store.db.prepare("SELECT * FROM crm_changes WHERE id=?").get(id)), approve: approvalsLink(), next: "Nothing is written until a person approves it there." };
}

// Several at once, as a workflow gives them: one that fails is reported and the others go on.
export async function suggestChanges(store: Store, i: Identity, updates: unknown, crm?: unknown) {
  if (!Array.isArray(updates)) throw fail("updates is a list of {email, outcome, reason}.", 400);
  if (updates.length > 100) throw fail("At most 100 updates at a time.", 400);
  const out = { suggested: 0, unchanged: 0, failed: [] as { email: string; error: string }[], approve: approvalsLink() };
  if (!updates.length) return out;
  crmOf(store, i.workspace, crm); // nothing connected is one clear answer, not one per person
  for (const u of updates) {
    try {
      const r = await suggestChange(store, i, { ...(u && typeof u === "object" ? u : {}), ...(crm ? { crm } : {}) });
      if (r.status === "nothing_to_change") out.unchanged++;
      else out.suggested++;
    } catch (error) {
      out.failed.push({ email: String((u as Row)?.email ?? "").slice(0, 200), error: String((error as Error).message).slice(0, 300) });
    }
  }
  if (out.failed.length === updates.length) throw fail(`None of the ${updates.length} updates could be suggested: ${out.failed[0].error}`);
  return out;
}

// The person's decision. Each suggestion is written at most once, however often Approve is pressed.
export async function decide(store: Store, i: Identity, id: string, decision: unknown) {
  initCrm(store);
  if (i.authMethod === "token") throw fail("A person approves changes in OrbytLink → Approvals.", 403);
  if (decision !== "approve" && decision !== "decline") throw fail("decision is approve or decline.", 400);
  const w = i.workspace;
  const row = store.db.prepare("SELECT * FROM crm_changes WHERE id=? AND workspace=?").get(id, w) as any;
  if (!row) throw fail("No such change.", 404);
  const claimed = store.db.prepare("UPDATE crm_changes SET status=?, decided_by=?, decided_at=?, error=NULL WHERE id=? AND status IN ('pending','failed')").run(decision === "approve" ? "applying" : "declined", i.user, Date.now(), id).changes;
  if (!claimed) throw fail("This change was already decided.");
  store.audit(w, i.user, decision === "approve" ? "crm.approved" : "crm.declined", `${row.crm} · ${row.object}`);
  if (decision === "approve") {
    try {
      const api = store.list(w, "apis").find((a) => a.id === row.api_id && a.enabled);
      const adapter = api && adapters.find((x) => x.owns(api));
      if (!api || !adapter) throw fail(`${row.crm} is no longer connected.`);
      const call = caller(store, w, api, true);
      const changes = JSON.parse(row.changes);
      const record = row.record_id ?? null;
      if (record) await adapter.update(call, row.object, record, changes);
      else store.db.prepare("UPDATE crm_changes SET record_id=? WHERE id=?").run(await adapter.create(call, row.object, changes), id);
      store.db.prepare("UPDATE crm_changes SET status='applied' WHERE id=?").run(id);
    } catch (error) {
      store.db.prepare("UPDATE crm_changes SET status='failed', error=? WHERE id=?").run(String((error as Error).message).slice(0, 300), id);
    }
  }
  return view(store.db.prepare("SELECT * FROM crm_changes WHERE id=?").get(id));
}

export function configureCrm(app: Express, store: Store, permit: (p: string) => RequestHandler) {
  initCrm(store);
  // A restart in the middle of a write: it may have gone through, so a person looks before trying again.
  store.db.prepare("UPDATE crm_changes SET status='failed', error='Interrupted while writing. Check the record before you approve it again.' WHERE status='applying'").run();
  const me = (res: Response) => res.locals.identity as Identity;
  app.get("/api/crm/changes", permit("read"), (_req, res) => void res.json({ pending: crmChanges(store, me(res).workspace), decided: crmChanges(store, me(res).workspace, "decided"), connected: connectedCrms(store, me(res).workspace).map((c) => c.adapter.name) }));
  app.post("/api/crm/changes/:id", permit("call"), async (req, res) => void res.json(await decide(store, me(res), String(req.params.id), req.body?.decision)));
}

// ── The agent tool ───────────────────────────────────────────────────────────
export function crmTools(identity: Identity) {
  if (!identity.permissions.includes("call")) return [];
  return [
    {
      name: CRM_TOOL,
      title: "CRM (HubSpot, Salesforce)",
      description: `Look up records in the workspace's connected CRM and suggest changes to them. A suggestion is never written until a person approves it in OrbytLink → Approvals; you can't approve it. Actions:
- status: which CRM is connected, its objects, and how many changes are waiting.
- find {email} or {query, object?}: matching records with their fields.
- get {object, id}.
- suggest {email or object + id, outcome?: ${OUTCOMES.join(" | ")}, changes?: {field: value} (the CRM's own field names, as find returns them), reason, first_name?, last_name?, company?}: a change for approval; an email the CRM doesn't have becomes a suggestion to add that person. For several people, pass updates: [{email, outcome, reason}, …].
- waiting: suggestions not decided yet.
With both CRMs connected, pass crm: "hubspot" or "salesforce".`,
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["status", "find", "get", "suggest", "waiting"] },
          crm: { type: "string" },
          object: { type: "string" },
          id: { type: "string" },
          email: { type: "string" },
          query: { type: "string" },
          outcome: { type: "string", enum: [...OUTCOMES] },
          changes: { type: "object" },
          updates: { type: "array", items: { type: "object" }, description: "suggest: several at once, each {email, outcome, reason}" },
          reason: { type: "string", description: "Why, in a sentence, for the person approving" },
          first_name: { type: "string" },
          last_name: { type: "string" },
          company: { type: "string" },
        },
        required: ["action"],
      },
    },
  ];
}
export async function callCrmTool(store: Store, i: Identity, name: string, a: Record<string, unknown>) {
  if (name !== CRM_TOOL) return;
  const text = (v: unknown, isError = false) => ({ content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v, null, 1) }], ...(isError ? { isError: true } : {}) });
  const w = i.workspace;
  try {
    switch (a.action) {
      case "status":
        return text({ connected: connectedCrms(store, w).map((c) => ({ crm: c.adapter.id, name: c.adapter.name, objects: c.adapter.objects })), waiting: pendingChanges(store, w), approve: approvalsLink() });
      case "find": {
        const c = crmOf(store, w, a.crm);
        const email = String(a.email ?? "").trim().toLowerCase();
        if (!email && !a.query) return text("Give an email or a query.", true);
        return text({ crm: c.adapter.name, records: await c.adapter.find(caller(store, w, c.api), { object: objectOf(c, a.object), email: email || undefined, query: a.query ? String(a.query).slice(0, 200) : undefined }) });
      }
      case "get": {
        const c = crmOf(store, w, a.crm);
        return text(await c.adapter.get(caller(store, w, c.api), objectOf(c, a.object), String(a.id ?? ""), []));
      }
      case "suggest":
        return text(a.updates === undefined ? await suggestChange(store, i, a) : await suggestChanges(store, i, a.updates, a.crm));
      case "waiting":
        return text({ changes: crmChanges(store, w).map((c) => ({ ...c, before: undefined })), approve: approvalsLink() });
      default:
        return text("action is status, find, get, suggest or waiting.", true);
    }
  } catch (error) {
    return text(String((error as Error).message), true);
  }
}
