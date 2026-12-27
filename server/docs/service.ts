import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import { origin } from "../mcp-oauth.js";
import { docCommentMail, docShareMail, mailConfigured, sendMail } from "../mail.js";
import { frontMatter, plain, render, TASK_LINE } from "./render.js";
import { findTemplate } from "./templates.js";

// ── Docs ─────────────────────────────────────────────────────────────────────
// A doc is Markdown that lives in OrbytLink, made in a workspace by a person. Every change is a
// new version (who, when, a note), so any edit can be seen and undone. Access is per person:
//   owner    the person who made it: everything, including deleting and who can open it
//   edit     can change it, share it and comment
//   comment  can read it and comment
//   view     can read it
// People get access four ways, and the best one counts:
//   - by email (they sign in to OrbytLink with that address)
//   - as members of the doc's workspace, when its owner opens it to the workspace
//   - by its link, when its owner sets general access to "anyone signed in" or "anyone with the
//     link" (no sign-in; such readers can only view, and never see comments)
// A workspace's admins can turn link sharing and sharing outside the workspace off (doc_policies).
// Comments are anchored to a quote of the text; people who can comment or edit see them.
// Deleting moves a doc to its owner's Trash for 30 days. Agents act as their person.

export type DocRole = "owner" | "edit" | "comment" | "view";
type Access = "none" | "view" | "comment" | "edit";
type LinkAccess = "restricted" | "signed_in" | "public";
type DocRow = {
  id: string;
  workspace: string;
  title: string;
  owner_email: string;
  workspace_access: Access;
  link_access: LinkAccess;
  link_role: "view" | "comment";
  status: string | null;
  deleted_at: number | null;
  version: number;
  created_at: number;
  updated_at: number;
  updated_by: string;
};
const MAX_CONTENT = 400_000,
  MAX_SHARES = 100,
  MAX_EMAILS_PER_DAY = 20;
const rank: Record<DocRole, number> = { view: 1, comment: 2, edit: 3, owner: 4 };
const TRASH_DAYS = 30,
  MAX_COMMENT_MAIL_PER_DOC = 40;
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status, safe: true });

const DOCS_TABLE = `CREATE TABLE IF NOT EXISTS docs(id TEXT PRIMARY KEY, workspace TEXT NOT NULL, title TEXT NOT NULL,
  owner_email TEXT NOT NULL, workspace_access TEXT NOT NULL DEFAULT 'none' CHECK(workspace_access IN ('none','view','comment','edit')),
  link_access TEXT NOT NULL DEFAULT 'restricted' CHECK(link_access IN ('restricted','signed_in','public')),
  link_role TEXT NOT NULL DEFAULT 'view' CHECK(link_role IN ('view','comment')), status TEXT,
  version INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, deleted_at INTEGER)`;
const SHARES_TABLE = `CREATE TABLE IF NOT EXISTS doc_shares(doc_id TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('view','comment','edit')),
  shared_by TEXT NOT NULL, created_at INTEGER NOT NULL, emailed_at INTEGER, PRIMARY KEY(doc_id, email))`;

export function initDocTables(store: Store) {
  const sqlOf = (t: string) => (store.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(t) as { sql: string } | undefined)?.sql ?? "";
  // Databases made before the comment role and link sharing: rebuild the two tables whose CHECK
  // lists the roles (SQLite can't change a CHECK in place), keeping every row.
  const rebuild = (table: string, create: string, columns: string) => {
    const sql = sqlOf(table);
    if (!sql || sql.includes("'comment'")) return;
    store.transaction(() => {
      store.db.exec(create.replace(`IF NOT EXISTS ${table}(`, `${table}_new(`));
      store.db.exec(`INSERT INTO ${table}_new(${columns}) SELECT ${columns} FROM ${table}; DROP TABLE ${table}; ALTER TABLE ${table}_new RENAME TO ${table};`);
    });
  };
  rebuild("docs", DOCS_TABLE, "id,workspace,title,owner_email,workspace_access,version,created_at,updated_at,updated_by,deleted_at");
  rebuild("doc_shares", SHARES_TABLE, "doc_id,email,role,shared_by,created_at,emailed_at");
  store.db.exec(`${DOCS_TABLE};
CREATE INDEX IF NOT EXISTS docs_workspace ON docs(workspace);
CREATE INDEX IF NOT EXISTS docs_owner ON docs(owner_email);
CREATE TABLE IF NOT EXISTS doc_versions(doc_id TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL,
  author TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(doc_id, version));
${SHARES_TABLE};
CREATE INDEX IF NOT EXISTS doc_shares_email ON doc_shares(email);
CREATE TABLE IF NOT EXISTS doc_comments(id TEXT PRIMARY KEY, doc_id TEXT NOT NULL, thread_id TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL,
  quote TEXT, prefix TEXT, suffix TEXT, created_at INTEGER NOT NULL, edited_at INTEGER, resolved_at INTEGER, resolved_by TEXT, deleted_at INTEGER);
CREATE INDEX IF NOT EXISTS doc_comments_doc ON doc_comments(doc_id, created_at);
CREATE TABLE IF NOT EXISTS doc_mail_log(doc_id TEXT NOT NULL, sent_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS doc_policies(workspace TEXT PRIMARY KEY, public_links INTEGER NOT NULL DEFAULT 1, signed_in_links INTEGER NOT NULL DEFAULT 1,
  outside_sharing INTEGER NOT NULL DEFAULT 1, updated_by TEXT, updated_at INTEGER);`);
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
// A reader may be nobody at all: a doc open to anyone with its link.
type Reader = Identity | null | undefined;
const emailOf = (i: Reader) => i?.email?.toLowerCase();
const nameOf = (store: Store, email: string) => (store.db.prepare("SELECT name FROM accounts WHERE email=?").get(email) as { name: string } | undefined)?.name || email.split("@")[0];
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

// ── Workspace policy ─────────────────────────────────────────────────────────
export type DocPolicy = { publicLinks: boolean; signedInLinks: boolean; outsideSharing: boolean };
export function docPolicy(store: Store, workspace: string): DocPolicy {
  const r = store.db.prepare("SELECT * FROM doc_policies WHERE workspace=?").get(workspace) as Record<string, number> | undefined;
  return { publicLinks: r ? !!r.public_links : true, signedInLinks: r ? !!r.signed_in_links : true, outsideSharing: r ? !!r.outside_sharing : true };
}
// Admins of an organization; in a personal workspace, its owner. Never an agent's token.
const isAdmin = (i: Identity) => i.authMethod !== "token" && (i.org ? i.role === "admin" : true);
export function setDocPolicy(store: Store, identity: Identity, input: unknown) {
  if (!isAdmin(identity)) throw fail("Only the workspace's admins can change how docs are shared.", 403);
  const p = { ...docPolicy(store, identity.workspace), ...z.object({ publicLinks: z.boolean(), signedInLinks: z.boolean(), outsideSharing: z.boolean() }).partial().parse(input) };
  store.db
    .prepare(
      `INSERT INTO doc_policies(workspace,public_links,signed_in_links,outside_sharing,updated_by,updated_at) VALUES(?,?,?,?,?,?)
       ON CONFLICT(workspace) DO UPDATE SET public_links=excluded.public_links, signed_in_links=excluded.signed_in_links, outside_sharing=excluded.outside_sharing, updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
    )
    .run(identity.workspace, +p.publicLinks, +p.signedInLinks, +p.outsideSharing, identity.email ?? identity.user, Date.now());
  store.audit(identity.workspace, identity.email ?? identity.user, "docs.policy", `links: public ${p.publicLinks ? "on" : "off"}, signed-in ${p.signedInLinks ? "on" : "off"}; outside sharing ${p.outsideSharing ? "on" : "off"}`);
  return { ...p, canChange: true };
}
export const policyFor = (store: Store, identity: Identity) => ({ ...docPolicy(store, identity.workspace), canChange: isAdmin(identity) });
// General access as it applies now: a link setting the workspace has since turned off counts as
// the next one down.
function linkAccess(store: Store, doc: DocRow): LinkAccess {
  const p = docPolicy(store, doc.workspace);
  if (doc.link_access === "public" && !p.publicLinks) return p.signedInLinks ? "signed_in" : "restricted";
  if (doc.link_access === "signed_in" && !p.signedInLinks) return "restricted";
  return doc.link_access;
}

export function roleOf(store: Store, doc: DocRow, email: string | undefined): DocRole | undefined {
  if (email && doc.owner_email === email) return "owner";
  const share = email ? (store.db.prepare("SELECT role FROM doc_shares WHERE doc_id=? AND email=?").get(doc.id, email) as { role: DocRole } | undefined)?.role : undefined;
  const ws = email && doc.workspace_access !== "none" && memberOf(store, email, doc.workspace) ? (doc.workspace_access as DocRole) : undefined;
  const link = linkAccess(store, doc);
  // Someone who isn't signed in can only read, whatever the link allows.
  const byLink = link === "public" ? (email ? doc.link_role : "view") : link === "signed_in" && email ? doc.link_role : undefined;
  return [share, ws, byLink].filter((r): r is DocRole => !!r).sort((a, b) => rank[b] - rank[a])[0];
}
// The doc and the person's role, or a 404 that doesn't say whether the doc exists.
function open(store: Store, identity: Reader, ref: unknown, need: DocRole = "view") {
  const email = emailOf(identity);
  const doc = row(store, docId(ref));
  const role = doc && roleOf(store, doc, email);
  if (!doc || !role) throw fail(email ? "No doc with that id is shared with you." : "This doc isn't public. Sign in to open it.", email ? 404 : 401);
  if (rank[role] < rank[need]) {
    if (!email) throw fail("Sign in to do that.", 401);
    throw fail(need === "owner" ? "Only the doc's owner can do that." : need === "comment" ? "You can view this doc but not comment on it." : "You can't change this doc.", 403);
  }
  return { doc, role, email: email ?? "" };
}
const openComments = (store: Store, id: string) =>
  (store.db.prepare("SELECT COUNT(DISTINCT thread_id) AS n FROM doc_comments WHERE doc_id=? AND deleted_at IS NULL AND resolved_at IS NULL").get(id) as { n: number }).n;

function summary(store: Store, doc: DocRow, role: DocRole, reader?: string) {
  const comments = rank[role] >= rank.comment;
  return {
    id: doc.id,
    title: doc.title,
    link: docLink(doc.id),
    version: doc.version,
    role,
    // People who aren't signed in see names, never email addresses.
    owner: reader ? doc.owner_email : undefined,
    ownerName: nameOf(store, doc.owner_email),
    // Not "workspace": the gateway sets that on views opened in another workspace (gateway.ts).
    workspaceId: doc.workspace,
    workspaceName: workspaceName(store, doc.workspace),
    workspaceAccess: doc.workspace_access,
    linkAccess: linkAccess(store, doc),
    linkRole: doc.link_role,
    status: doc.status,
    ...(comments ? { openComments: openComments(store, doc.id) } : {}),
    updatedAt: doc.updated_at,
    updatedBy: reader ? doc.updated_by : undefined,
    updatedByName: nameOf(store, doc.updated_by),
  };
}
export function readDoc(store: Store, identity: Reader, ref: unknown, version?: number) {
  const { doc, role, email } = open(store, identity, ref);
  const v = content(store, doc.id, version ?? doc.version);
  if (!v) throw fail(`Version ${version} doesn't exist. This doc is at version ${doc.version}.`, 404);
  const { html, headings, props, tasks } = render(v.content);
  const canShare = rank[role] >= rank.edit;
  return {
    ...summary(store, doc, role, email || undefined),
    ...(version && version !== doc.version ? { viewingVersion: v.version, title: v.title } : {}),
    content: v.content,
    html,
    headings,
    props,
    tasks,
    signedIn: !!email,
    canComment: !!email && rank[role] >= rank.comment,
    ...(canShare
      ? {
          shares: (store.db.prepare("SELECT email,role,created_at FROM doc_shares WHERE doc_id=? ORDER BY created_at").all(doc.id) as { email: string; role: string; created_at: number }[]).map(
            (s) => ({ email: s.email, role: s.role, sharedAt: s.created_at }),
          ),
          policy: docPolicy(store, doc.workspace),
          linkSetting: doc.link_access,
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

const statusOf = (markdown: string) => frontMatter(markdown).props.find((p) => /^status$/i.test(p.key))?.value.slice(0, 40) || null;

export function createDoc(store: Store, identity: Identity, input: { title?: unknown; content?: unknown; workspaceAccess?: unknown; template?: unknown }) {
  const email = who(identity);
  const template = input.template !== undefined && input.template !== null && input.template !== "" ? findTemplate(input.template) : undefined;
  if (input.template && !template) throw fail("No template with that id. Use one of the ids orbytlink__doc_create lists.");
  const body = contentSchema.parse(input.content ?? template?.content ?? "");
  // A template's first heading is a placeholder: the doc takes the template's name instead.
  const title = titleSchema.parse(input.title || (template && template.id !== "blank" ? template.name : titleFrom(body)) || "Untitled");
  const access = z.enum(["none", "view", "comment", "edit"]).default("none").parse(input.workspaceAccess ?? undefined);
  const id = newId(),
    now = Date.now();
  store.transaction(() => {
    store.db
      .prepare("INSERT INTO docs(id,workspace,title,owner_email,workspace_access,status,version,created_at,updated_at,updated_by) VALUES(?,?,?,?,?,?,1,?,?,?)")
      .run(id, identity.workspace, title, email, access, statusOf(body), now, now, email);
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
    const r = store.db.prepare("UPDATE docs SET version=?,title=?,status=?,updated_at=?,updated_by=? WHERE id=? AND version=?").run(version, title, statusOf(text), now, email, doc.id, doc.version);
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
  role: z.enum(["view", "comment", "edit", "remove"]).default("view"),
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
  if (!docPolicy(store, doc.workspace).outsideSharing && !memberOf(store, s.email, doc.workspace))
    throw fail(`${workspaceName(store, doc.workspace)} only allows sharing docs with its members. Ask an admin to allow sharing outside the workspace.`, 403);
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
  const a = z.enum(["none", "view", "comment", "edit"]).parse(access);
  store.db.prepare("UPDATE docs SET workspace_access=? WHERE id=?").run(a, doc.id);
  store.audit(doc.workspace, email, "doc.access", `${doc.title} · workspace ${a}`);
  return { id: doc.id, workspace: workspaceName(store, doc.workspace), workspaceAccess: a };
}
// General access by link: only the people added (restricted), anyone signed in to OrbytLink, or
// anyone with the link without signing in. Link readers can view, or (signed in) comment.
export function setLinkAccess(store: Store, identity: Identity, ref: unknown, input: { linkAccess?: unknown; linkRole?: unknown }) {
  const { doc, email } = open(store, identity, ref, "owner");
  const access = z.enum(["restricted", "signed_in", "public"]).parse(input.linkAccess ?? doc.link_access);
  const linkRole = z.enum(["view", "comment"]).parse(input.linkRole ?? doc.link_role);
  const p = docPolicy(store, doc.workspace);
  if (access === "public" && !p.publicLinks) throw fail(`${workspaceName(store, doc.workspace)} doesn't allow public links. Ask an admin to allow them.`, 403);
  if (access === "signed_in" && !p.signedInLinks) throw fail(`${workspaceName(store, doc.workspace)} doesn't allow sharing with anyone who has the link. Ask an admin to allow it.`, 403);
  store.db.prepare("UPDATE docs SET link_access=?, link_role=? WHERE id=?").run(access, linkRole, doc.id);
  store.audit(doc.workspace, email, "doc.link", `${doc.title} · ${access}${access === "restricted" ? "" : ` (${linkRole})`}`);
  return { id: doc.id, link: docLink(doc.id), linkAccess: access, linkRole };
}
// Deleting moves a doc to its owner's Trash: its link stops working for everyone, and the owner
// can restore it for 30 days, after which it is gone for good.
export function deleteDoc(store: Store, identity: Identity, ref: unknown) {
  const { doc, email } = open(store, identity, ref, "owner");
  store.db.prepare("UPDATE docs SET deleted_at=? WHERE id=?").run(Date.now(), doc.id);
  store.audit(doc.workspace, email, "doc.deleted", doc.title);
  return { id: doc.id, deleted: true, restorableUntil: Date.now() + TRASH_DAYS * 86_400_000 };
}
const trashed = (store: Store, identity: Identity, ref: unknown) => {
  const email = who(identity);
  const doc = store.db.prepare("SELECT * FROM docs WHERE id=? AND deleted_at IS NOT NULL AND owner_email=?").get(docId(ref), email) as DocRow | undefined;
  if (!doc) throw fail("That doc isn't in your Trash.", 404);
  return { doc, email };
};
export function restoreDoc(store: Store, identity: Identity, ref: unknown) {
  const { doc, email } = trashed(store, identity, ref);
  store.db.prepare("UPDATE docs SET deleted_at=NULL WHERE id=?").run(doc.id);
  store.audit(doc.workspace, email, "doc.restored", doc.title);
  return readDoc(store, identity, doc.id);
}
const purge = (store: Store, id: string) =>
  store.transaction(() => {
    for (const t of ["doc_versions", "doc_shares", "doc_comments", "doc_mail_log"]) store.db.prepare(`DELETE FROM ${t} WHERE doc_id=?`).run(id);
    store.db.prepare("DELETE FROM docs WHERE id=?").run(id);
  });
export function purgeDoc(store: Store, identity: Identity, ref: unknown) {
  const { doc, email } = trashed(store, identity, ref);
  purge(store, doc.id);
  store.audit(doc.workspace, email, "doc.purged", doc.title);
  return { id: doc.id, purged: true };
}
// The person's Trash. Docs past 30 days are removed for good as it is read.
export function listTrash(store: Store, identity: Identity) {
  const email = who(identity);
  const cutoff = Date.now() - TRASH_DAYS * 86_400_000;
  for (const { id } of store.db.prepare("SELECT id FROM docs WHERE deleted_at IS NOT NULL AND deleted_at<?").all(cutoff) as { id: string }[]) purge(store, id);
  const rows = store.db.prepare("SELECT * FROM docs WHERE deleted_at IS NOT NULL AND owner_email=? ORDER BY deleted_at DESC LIMIT 200").all(email) as DocRow[];
  return rows.map((d) => ({ id: d.id, title: d.title, workspaceName: workspaceName(store, d.workspace), deletedAt: d.deleted_at!, purgeAt: d.deleted_at! + TRASH_DAYS * 86_400_000 }));
}

// ── Tasks ────────────────────────────────────────────────────────────────────
// Tick or untick the nth task (- [ ] …) in the doc, counted as the renderer counts them.
export function toggleTask(markdown: string, index: number, checked: boolean) {
  const { body } = frontMatter(markdown);
  const head = markdown.slice(0, markdown.length - body.length);
  const lines = body.split("\n");
  let n = 0,
    fence = false,
    found = false;
  for (let i = 0; i < lines.length && !found; i++) {
    const bare = lines[i].replace(/^(\s*>\s?)*/, "");
    if (/^```/.test(bare)) fence = !fence;
    if (fence || /^```/.test(bare)) continue;
    const m = TASK_LINE.exec(lines[i]);
    if (!m) continue;
    if (n++ === index) {
      lines[i] = lines[i].replace(TASK_LINE, `$1[${checked ? "x" : " "}]$3`);
      found = true;
    }
  }
  const out = head + lines.join("\n");
  // Double-check against the renderer, so a tick never lands on the wrong line.
  const want = render(out);
  if (!found || want.tasks !== render(markdown).tasks || !new RegExp(`data-task="${index}" disabled${checked ? " checked" : ">"}`).test(want.html)) throw fail("That task couldn't be found. Reload the doc and try again.", 409);
  return out;
}
export function setTask(store: Store, identity: Identity, ref: unknown, input: unknown) {
  const { doc } = open(store, identity, ref, "edit");
  const t = z.object({ index: z.number().int().min(0), checked: z.boolean(), baseVersion: z.number().int().positive().optional() }).parse(input);
  if (t.baseVersion !== undefined && t.baseVersion !== doc.version) throw fail("The doc changed since you opened it. Reload it and try again.", 409);
  const text = content(store, doc.id, doc.version)!.content;
  return updateDoc(store, identity, doc.id, { baseVersion: doc.version, content: toggleTask(text, t.index, t.checked), note: t.checked ? "Ticked a task" : "Unticked a task" });
}

// ── Comments ─────────────────────────────────────────────────────────────────
type CommentRow = { id: string; doc_id: string; thread_id: string; author: string; body: string; quote: string | null; prefix: string | null; suffix: string | null; created_at: number; edited_at: number | null; resolved_at: number | null; resolved_by: string | null };
const MENTION = /@([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

export function listComments(store: Store, identity: Identity, ref: unknown, opts: { resolved?: boolean } = {}) {
  const { doc, email, role } = open(store, identity, ref, "comment");
  const rows = store.db.prepare("SELECT * FROM doc_comments WHERE doc_id=? AND deleted_at IS NULL ORDER BY created_at").all(doc.id) as CommentRow[];
  const threads = new Map<string, { id: string; quote: string | null; prefix: string | null; suffix: string | null; resolved: boolean; resolvedBy?: string; resolvedAt?: number; createdAt: number; comments: Record<string, unknown>[] }>();
  for (const c of rows) {
    if (c.id === c.thread_id)
      threads.set(c.id, { id: c.id, quote: c.quote, prefix: c.prefix, suffix: c.suffix, resolved: !!c.resolved_at, ...(c.resolved_at ? { resolvedBy: nameOf(store, c.resolved_by!), resolvedAt: c.resolved_at } : {}), createdAt: c.created_at, comments: [] });
    threads.get(c.thread_id)?.comments.push({
      id: c.id,
      author: c.author,
      authorName: nameOf(store, c.author),
      body: c.body,
      createdAt: c.created_at,
      ...(c.edited_at ? { editedAt: c.edited_at } : {}),
      mine: c.author === email,
      canDelete: c.author === email || role === "owner",
    });
  }
  const all = [...threads.values()];
  const open_ = all.filter((t) => !t.resolved);
  return { id: doc.id, version: doc.version, open: open_.length, resolved: all.length - open_.length, threads: opts.resolved ? all : open_ };
}

const commentSchema = z.object({
  body: z.string().trim().min(1, "Write a comment.").max(5000),
  thread: z.string().max(40).optional(),
  quote: z.string().trim().max(500).optional(),
  prefix: z.string().max(80).optional(),
  suffix: z.string().max(80).optional(),
});
// A new thread (on a quote of the text, or on the doc as a whole) or a reply to one. People named
// as @email who can't open the doc yet are given comment access when the commenter can share it.
export async function addComment(store: Store, identity: Identity, ref: unknown, input: unknown) {
  const { doc, email, role } = open(store, identity, ref, "comment");
  const c = commentSchema.parse(input);
  let thread: CommentRow | undefined;
  if (c.thread) {
    thread = store.db.prepare("SELECT * FROM doc_comments WHERE id=? AND doc_id=? AND id=thread_id AND deleted_at IS NULL").get(c.thread, doc.id) as CommentRow | undefined;
    if (!thread) throw fail("That comment thread doesn't exist.", 404);
  }
  if (!thread && (store.db.prepare("SELECT COUNT(*) AS n FROM doc_comments WHERE doc_id=?").get(doc.id) as { n: number }).n >= 2000) throw fail("This doc has too many comments. Resolve or delete some first.");
  const id = newId().slice(0, 12),
    now = Date.now();
  store.db
    .prepare("INSERT INTO doc_comments(id,doc_id,thread_id,author,body,quote,prefix,suffix,created_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(id, doc.id, thread?.id ?? id, email, c.body, thread ? null : c.quote || null, thread ? null : c.prefix ?? null, thread ? null : c.suffix ?? null, now);
  // A reply reopens a resolved thread.
  if (thread?.resolved_at) store.db.prepare("UPDATE doc_comments SET resolved_at=NULL, resolved_by=NULL WHERE id=?").run(thread.id);
  store.audit(doc.workspace, email, thread ? "doc.comment.replied" : "doc.commented", doc.title);

  // Mentions: people who can open it are told; others get comment access if the commenter can share.
  const mentioned = [...new Set([...c.body.matchAll(MENTION)].map((m) => m[1].toLowerCase()))].filter((m) => m !== email).slice(0, 10);
  const noAccess: string[] = [];
  for (const m of mentioned) {
    if (roleOf(store, doc, m) && rank[roleOf(store, doc, m)!] >= rank.comment) continue;
    if (rank[role] >= rank.edit) {
      try {
        await shareDoc(store, identity, doc.id, { email: m, role: "comment", notify: false });
        continue;
      } catch {
        // Not allowed to share with them (workspace policy): say so below.
      }
    }
    noAccess.push(m);
  }
  const notify = new Set<string>([doc.owner_email, ...(thread ? (store.db.prepare("SELECT DISTINCT author FROM doc_comments WHERE thread_id=? AND deleted_at IS NULL").all(thread.id) as { author: string }[]).map((r) => r.author) : []), ...mentioned.filter((m) => !noAccess.includes(m))]);
  notify.delete(email);
  void notifyComment(store, doc, email, [...notify], new Set(mentioned), c.body, thread?.quote ?? c.quote ?? undefined);
  return { ...listComments(store, identity, doc.id, { resolved: true }), added: id, ...(noAccess.length ? { note: `${noAccess.join(", ")} can't open this doc, so they weren't told. Share it with them first.` } : {}) };
}
async function notifyComment(store: Store, doc: DocRow, author: string, to: string[], mentioned: Set<string>, body: string, quote?: string) {
  if (!mailConfigured() || !to.length) return;
  const sent = (store.db.prepare("SELECT COUNT(*) AS n FROM doc_mail_log WHERE doc_id=? AND sent_at>?").get(doc.id, Date.now() - 86_400_000) as { n: number }).n;
  for (const person of to.slice(0, Math.max(0, MAX_COMMENT_MAIL_PER_DOC - sent))) {
    try {
      await sendMail(docCommentMail({ to: person, author: nameOf(store, author), title: doc.title, body, quote, link: docLink(doc.id), mentioned: mentioned.has(person) }));
      store.db.prepare("INSERT INTO doc_mail_log(doc_id,sent_at) VALUES(?,?)").run(doc.id, Date.now());
    } catch {
      // A comment is saved even when its email can't be sent.
    }
  }
}
const commentRow = (store: Store, docIdValue: string, id: unknown) => {
  const c = store.db.prepare("SELECT * FROM doc_comments WHERE id=? AND doc_id=? AND deleted_at IS NULL").get(String(id ?? ""), docIdValue) as CommentRow | undefined;
  if (!c) throw fail("That comment doesn't exist.", 404);
  return c;
};
export function editComment(store: Store, identity: Identity, ref: unknown, commentId: unknown, input: unknown) {
  const { doc, email } = open(store, identity, ref, "comment");
  const c = commentRow(store, doc.id, commentId);
  if (c.author !== email) throw fail("You can only edit your own comments.", 403);
  const body = commentSchema.shape.body.parse((input as { body?: unknown })?.body);
  store.db.prepare("UPDATE doc_comments SET body=?, edited_at=? WHERE id=?").run(body, Date.now(), c.id);
  return listComments(store, identity, doc.id, { resolved: true });
}
// Deleting the first comment of a thread deletes the whole thread.
export function deleteComment(store: Store, identity: Identity, ref: unknown, commentId: unknown) {
  const { doc, email, role } = open(store, identity, ref, "comment");
  const c = commentRow(store, doc.id, commentId);
  if (c.author !== email && role !== "owner") throw fail("You can delete your own comments; the doc's owner can delete any.", 403);
  const now = Date.now();
  if (c.id === c.thread_id) store.db.prepare("UPDATE doc_comments SET deleted_at=? WHERE thread_id=?").run(now, c.id);
  else store.db.prepare("UPDATE doc_comments SET deleted_at=? WHERE id=?").run(now, c.id);
  return listComments(store, identity, doc.id, { resolved: true });
}
export function resolveThread(store: Store, identity: Identity, ref: unknown, threadId: unknown, resolved: boolean) {
  const { doc, email } = open(store, identity, ref, "comment");
  const c = commentRow(store, doc.id, threadId);
  if (c.id !== c.thread_id) throw fail("Resolve the thread by its first comment.");
  store.db.prepare("UPDATE doc_comments SET resolved_at=?, resolved_by=? WHERE id=?").run(resolved ? Date.now() : null, resolved ? email : null, c.id);
  store.audit(doc.workspace, email, resolved ? "doc.comment.resolved" : "doc.comment.reopened", doc.title);
  return listComments(store, identity, doc.id, { resolved: true });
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
    return { ...summary(store, d, roleOf(store, d, email)!, email), preview: plain(text).slice(0, 160) };
  });
}
