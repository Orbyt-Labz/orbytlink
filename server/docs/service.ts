import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import { origin } from "../mcp-oauth.js";
import { docShareMail, mailConfigured, sendMail } from "../mail.js";
import { plain, render } from "./render.js";

// ── Docs ─────────────────────────────────────────────────────────────────────
// A doc is Markdown that lives in OrbytLink, made in a workspace by a person. Every change is a
// new version (who, when, a note), so any edit can be seen and undone. Access is per person:
//   owner    the person who made it: everything, including deleting and workspace access
//   edit     can change it and share it
//   view     can read it
// People get access by email (they sign in to OrbytLink with that address), or as members of the
// doc's workspace when its owner opens it to the workspace. Agents act as their person.

export type DocRole = "owner" | "edit" | "view";
type DocRow = {
  id: string;
  workspace: string;
  title: string;
  owner_email: string;
  workspace_access: "none" | "view" | "edit";
  version: number;
  created_at: number;
  updated_at: number;
  updated_by: string;
};
const MAX_CONTENT = 400_000,
  MAX_SHARES = 100,
  MAX_EMAILS_PER_DAY = 20;
const rank: Record<DocRole, number> = { view: 1, edit: 2, owner: 3 };
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status, safe: true });

export function initDocTables(store: Store) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS docs(id TEXT PRIMARY KEY, workspace TEXT NOT NULL, title TEXT NOT NULL,
  owner_email TEXT NOT NULL, workspace_access TEXT NOT NULL DEFAULT 'none' CHECK(workspace_access IN ('none','view','edit')),
  version INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, deleted_at INTEGER);
CREATE INDEX IF NOT EXISTS docs_workspace ON docs(workspace);
CREATE INDEX IF NOT EXISTS docs_owner ON docs(owner_email);
CREATE TABLE IF NOT EXISTS doc_versions(doc_id TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL,
  author TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(doc_id, version));
CREATE TABLE IF NOT EXISTS doc_shares(doc_id TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('view','edit')),
  shared_by TEXT NOT NULL, created_at INTEGER NOT NULL, emailed_at INTEGER, PRIMARY KEY(doc_id, email));
CREATE INDEX IF NOT EXISTS doc_shares_email ON doc_shares(email);`);
}

const who = (i: Identity) => {
  if (!i.email) throw fail("Sign in with an email account to use docs.", 403);
  return i.email.toLowerCase();
};
export const docLink = (id: string) => `${origin()}/d/${id}`;
// An agent may pass the id, or the link it was given.
export const docId = (ref: unknown) => {
  const s = typeof ref === "string" ? ref.trim() : "";
  const m = /(?:\/d\/)?([A-Za-z0-9_-]{8,40})\/?$/.exec(s);
  if (!m) throw fail("doc must be a doc's id or link (from orbytlink__doc_list).");
  return m[1];
};
const row = (store: Store, id: string) =>
  store.db.prepare("SELECT * FROM docs WHERE id=? AND deleted_at IS NULL").get(id) as DocRow | undefined;
const content = (store: Store, id: string, version: number) =>
  store.db.prepare("SELECT * FROM doc_versions WHERE doc_id=? AND version=?").get(id, version) as
    | { title: string; content: string; author: string; note: string | null; created_at: number; version: number }
    | undefined;
const memberOf = (store: Store, email: string, workspace: string) =>
  !!store.db.prepare("SELECT 1 FROM memberships m JOIN accounts a ON a.id=m.account_id WHERE a.email=? AND m.workspace=? AND a.disabled=0").get(email, workspace);
const workspaceName = (store: Store, workspace: string) => {
  const org = store.db.prepare("SELECT name FROM orgs WHERE id=?").get(workspace) as { name: string } | undefined;
  if (org) return org.name;
  const a = store.db.prepare("SELECT name FROM accounts WHERE workspace=?").get(workspace) as { name: string } | undefined;
  return a ? `${a.name}’s workspace` : "a workspace";
};

export function roleOf(store: Store, doc: DocRow, email: string): DocRole | undefined {
  if (doc.owner_email === email) return "owner";
  const share = store.db.prepare("SELECT role FROM doc_shares WHERE doc_id=? AND email=?").get(doc.id, email) as { role: "view" | "edit" } | undefined;
  const ws = doc.workspace_access !== "none" && memberOf(store, email, doc.workspace) ? doc.workspace_access : undefined;
  const best = [share?.role, ws].filter(Boolean).sort((a, b) => rank[b!] - rank[a!])[0];
  return best as DocRole | undefined;
}
// The doc and the person's role, or a 404 that doesn't say whether the doc exists.
function open(store: Store, identity: Identity, ref: unknown, need: DocRole = "view") {
  const email = who(identity);
  const doc = row(store, docId(ref));
  const role = doc && roleOf(store, doc, email);
  if (!doc || !role) throw fail("No doc with that id is shared with you.", 404);
  if (rank[role] < rank[need]) throw fail(need === "owner" ? "Only the doc's owner can do that." : "You can view this doc but not change it.", 403);
  return { doc, role, email };
}

function summary(store: Store, doc: DocRow, role: DocRole) {
  return {
    id: doc.id,
    title: doc.title,
    link: docLink(doc.id),
    version: doc.version,
    role,
    owner: doc.owner_email,
    // Not "workspace": the gateway sets that on views opened in another workspace (gateway.ts).
    workspaceId: doc.workspace,
    workspaceName: workspaceName(store, doc.workspace),
    workspaceAccess: doc.workspace_access,
    updatedAt: doc.updated_at,
    updatedBy: doc.updated_by,
  };
}
export function readDoc(store: Store, identity: Identity, ref: unknown, version?: number) {
  const { doc, role } = open(store, identity, ref);
  const v = content(store, doc.id, version ?? doc.version);
  if (!v) throw fail(`Version ${version} doesn't exist. This doc is at version ${doc.version}.`, 404);
  const { html, headings } = render(v.content);
  const canShare = rank[role] >= rank.edit;
  return {
    ...summary(store, doc, role),
    ...(version && version !== doc.version ? { viewingVersion: v.version, title: v.title } : {}),
    content: v.content,
    html,
    headings,
    ...(canShare
      ? {
          shares: (store.db.prepare("SELECT email,role,created_at FROM doc_shares WHERE doc_id=? ORDER BY created_at").all(doc.id) as { email: string; role: string; created_at: number }[]).map(
            (s) => ({ email: s.email, role: s.role, sharedAt: s.created_at }),
          ),
        }
      : {}),
  };
}

const titleSchema = z.string().trim().min(1, "title is required").max(200);
const contentSchema = z.string().max(MAX_CONTENT, `A doc can be up to ${MAX_CONTENT.toLocaleString("en")} characters.`);
const noteSchema = z.string().trim().max(300).optional();
// A doc without a title takes its first heading.
const titleFrom = (markdown: string) => /^#{1,2}\s+(.+)$/m.exec(markdown)?.[1].trim().slice(0, 200);
const newId = () => randomBytes(12).toString("base64url");

export function createDoc(store: Store, identity: Identity, input: { title?: unknown; content?: unknown; workspaceAccess?: unknown }) {
  const email = who(identity);
  const body = contentSchema.parse(input.content ?? "");
  const title = titleSchema.parse(input.title ?? titleFrom(body) ?? "Untitled");
  const access = z.enum(["none", "view", "edit"]).default("none").parse(input.workspaceAccess ?? undefined);
  const id = newId(),
    now = Date.now();
  store.transaction(() => {
    store.db
      .prepare("INSERT INTO docs(id,workspace,title,owner_email,workspace_access,version,created_at,updated_at,updated_by) VALUES(?,?,?,?,?,1,?,?,?)")
      .run(id, identity.workspace, title, email, access, now, now, email);
    store.db.prepare("INSERT INTO doc_versions(doc_id,version,title,content,author,note,created_at) VALUES(?,1,?,?,?,?,?)").run(id, title, body, email, "Created", now);
  });
  store.audit(identity.workspace, email, "doc.created", title);
  return readDoc(store, identity, id);
}

const editSchema = z.object({
  baseVersion: z.number().int().positive().optional(),
  title: titleSchema.optional(),
  content: contentSchema.optional(),
  append: z.string().max(MAX_CONTENT).optional(),
  edits: z
    .array(z.object({ find: z.string().min(1), replace: z.string() }))
    .max(50)
    .optional(),
  note: noteSchema,
});
// Change a doc: replace the whole text (needs baseVersion, so nobody's edit is lost), apply exact
// find/replace edits (each `find` must occur exactly once), append, or rename. One new version.
export function updateDoc(store: Store, identity: Identity, ref: unknown, input: unknown) {
  const { doc, email } = open(store, identity, ref, "edit");
  const e = editSchema.parse(input);
  if (e.content === undefined && !e.edits?.length && e.append === undefined && e.title === undefined) throw fail("Give content, edits, append or title.");
  if (e.baseVersion !== undefined && e.baseVersion !== doc.version)
    throw fail(`The doc changed since version ${e.baseVersion}: it is now at version ${doc.version}. Read it again and redo the change on the new text.`, 409);
  if (e.content !== undefined && e.baseVersion === undefined) throw fail("Replacing the whole text needs baseVersion (the version you read), so no one's changes are lost.");
  let text = content(store, doc.id, doc.version)!.content;
  if (e.content !== undefined) text = e.content;
  for (const [n, { find, replace }] of (e.edits || []).entries()) {
    const at = text.indexOf(find);
    if (at < 0) throw fail(`Edit ${n + 1}: the text to find isn't in the doc. Read it again and copy the text exactly.`);
    if (text.indexOf(find, at + 1) >= 0) throw fail(`Edit ${n + 1}: the text to find occurs more than once. Include more of the surrounding text.`);
    text = text.slice(0, at) + replace + text.slice(at + find.length);
  }
  if (e.append !== undefined) text = `${text.replace(/\s+$/, "")}\n\n${e.append}`;
  contentSchema.parse(text);
  const title = e.title ?? doc.title;
  const prev = content(store, doc.id, doc.version)!;
  if (text === prev.content && title === doc.title) return { ...readDoc(store, identity, doc.id), unchanged: true };
  const version = doc.version + 1,
    now = Date.now();
  store.transaction(() => {
    store.db.prepare("INSERT INTO doc_versions(doc_id,version,title,content,author,note,created_at) VALUES(?,?,?,?,?,?,?)").run(doc.id, version, title, text, email, e.note ?? null, now);
    // Guarded on the version read above: two edits at the same moment can't both land.
    const r = store.db.prepare("UPDATE docs SET version=?,title=?,updated_at=?,updated_by=? WHERE id=? AND version=?").run(version, title, now, email, doc.id, doc.version);
    if (!r.changes) throw fail("Someone else changed the doc at the same moment. Read it again and retry.", 409);
  });
  store.audit(doc.workspace, email, "doc.edited", title);
  return readDoc(store, identity, doc.id);
}

export function docHistory(store: Store, identity: Identity, ref: unknown) {
  const { doc } = open(store, identity, ref);
  const versions = store.db
    .prepare("SELECT version,title,author,note,created_at,length(content) AS size FROM doc_versions WHERE doc_id=? ORDER BY version DESC LIMIT 200")
    .all(doc.id) as { version: number; title: string; author: string; note: string | null; created_at: number; size: number }[];
  return { id: doc.id, title: doc.title, version: doc.version, versions: versions.map((v) => ({ version: v.version, title: v.title, by: v.author, note: v.note, at: v.created_at, characters: v.size })) };
}
// Undo to an earlier version: its text becomes a new version, so nothing is lost.
export function revertDoc(store: Store, identity: Identity, ref: unknown, version: unknown) {
  const { doc } = open(store, identity, ref, "edit");
  const n = z.number().int().positive().parse(version);
  const old = content(store, doc.id, n);
  if (!old) throw fail(`Version ${n} doesn't exist.`, 404);
  return updateDoc(store, identity, doc.id, { baseVersion: doc.version, content: old.content, title: old.title, note: `Restored version ${n}` });
}

const shareSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  role: z.enum(["view", "edit", "remove"]).default("view"),
  notify: z.boolean().default(true),
});
// Share with a person by email (or change or remove their access). Owners and editors can share;
// the owner's own access can't be changed. The person gets an email with the link when email is
// set up, at most 20 a day per sharer.
export async function shareDoc(store: Store, identity: Identity, ref: unknown, input: unknown) {
  const { doc, email } = open(store, identity, ref, "edit");
  const s = shareSchema.parse(input);
  if (s.email === doc.owner_email) throw fail("That's the doc's owner; their access can't change.");
  if (s.role === "remove") {
    store.db.prepare("DELETE FROM doc_shares WHERE doc_id=? AND email=?").run(doc.id, s.email);
    store.audit(doc.workspace, email, "doc.unshared", `${doc.title} · ${s.email}`);
    return { id: doc.id, link: docLink(doc.id), removed: s.email };
  }
  const count = (store.db.prepare("SELECT COUNT(*) AS n FROM doc_shares WHERE doc_id=?").get(doc.id) as { n: number }).n;
  const existing = store.db.prepare("SELECT role FROM doc_shares WHERE doc_id=? AND email=?").get(doc.id, s.email);
  if (!existing && count >= MAX_SHARES) throw fail(`A doc can be shared with up to ${MAX_SHARES} people.`);
  store.db
    .prepare("INSERT INTO doc_shares(doc_id,email,role,shared_by,created_at) VALUES(?,?,?,?,?) ON CONFLICT(doc_id,email) DO UPDATE SET role=excluded.role")
    .run(doc.id, s.email, s.role, email, Date.now());
  store.audit(doc.workspace, email, "doc.shared", `${doc.title} · ${s.email} (${s.role})`);
  let emailed = false,
    emailNote: string | undefined;
  if (s.notify && !existing) {
    const sent = (store.db.prepare("SELECT COUNT(*) AS n FROM doc_shares WHERE shared_by=? AND emailed_at>?").get(email, Date.now() - 86_400_000) as { n: number }).n;
    if (!mailConfigured()) emailNote = "Email isn't set up on this server, so send them the link yourself.";
    else if (sent >= MAX_EMAILS_PER_DAY) emailNote = `You've sent ${MAX_EMAILS_PER_DAY} share emails today; send them the link yourself.`;
    else {
      try {
        const sharer = (store.db.prepare("SELECT name FROM accounts WHERE email=?").get(email) as { name: string } | undefined)?.name || email;
        await sendMail(docShareMail({ to: s.email, sharer, title: doc.title, role: s.role, link: docLink(doc.id) }));
        store.db.prepare("UPDATE doc_shares SET emailed_at=? WHERE doc_id=? AND email=?").run(Date.now(), doc.id, s.email);
        emailed = true;
      } catch {
        emailNote = "The email couldn't be sent; send them the link yourself.";
      }
    }
  }
  return { id: doc.id, link: docLink(doc.id), sharedWith: s.email, role: s.role, emailed, ...(emailNote ? { note: emailNote } : {}) };
}
export function setWorkspaceAccess(store: Store, identity: Identity, ref: unknown, access: unknown) {
  const { doc, email } = open(store, identity, ref, "owner");
  const a = z.enum(["none", "view", "edit"]).parse(access);
  store.db.prepare("UPDATE docs SET workspace_access=? WHERE id=?").run(a, doc.id);
  store.audit(doc.workspace, email, "doc.access", `${doc.title} · workspace ${a}`);
  return { id: doc.id, workspace: workspaceName(store, doc.workspace), workspaceAccess: a };
}
export function deleteDoc(store: Store, identity: Identity, ref: unknown) {
  const { doc, email } = open(store, identity, ref, "owner");
  store.db.prepare("UPDATE docs SET deleted_at=? WHERE id=?").run(Date.now(), doc.id);
  store.audit(doc.workspace, email, "doc.deleted", doc.title);
  return { id: doc.id, deleted: true };
}

// Docs the person can open: their own, those shared with them, and their workspaces' open docs.
// With `workspace`, only that workspace's. `query` matches the title and text.
export function listDocs(store: Store, identity: Identity, opts: { query?: unknown; workspace?: string; limit?: number } = {}) {
  const email = who(identity);
  const q = typeof opts.query === "string" ? opts.query.trim().slice(0, 200) : "";
  const rows = store.db
    .prepare(
      `SELECT d.* FROM docs d WHERE d.deleted_at IS NULL AND (?2 IS NULL OR d.workspace=?2) AND (
         d.owner_email=?1
         OR EXISTS (SELECT 1 FROM doc_shares s WHERE s.doc_id=d.id AND s.email=?1)
         OR (d.workspace_access!='none' AND EXISTS (SELECT 1 FROM memberships m JOIN accounts a ON a.id=m.account_id WHERE a.email=?1 AND m.workspace=d.workspace)))
       AND (?3='' OR d.title LIKE '%'||?3||'%' OR EXISTS (SELECT 1 FROM doc_versions v WHERE v.doc_id=d.id AND v.version=d.version AND v.content LIKE '%'||?3||'%'))
       ORDER BY d.updated_at DESC LIMIT ?4`,
    )
    .all(email, opts.workspace ?? null, q, Math.min(200, opts.limit ?? 50)) as DocRow[];
  return rows.map((d) => {
    // The preview skips a heading that only repeats the title.
    const text = content(store, d.id, d.version)!.content.replace(/^\s*#{1,2}\s+(.+)\n/, (line, h: string) => (h.trim() === d.title ? "" : line));
    return { ...summary(store, d, roleOf(store, d, email)!), preview: plain(text).slice(0, 160) };
  });
}
