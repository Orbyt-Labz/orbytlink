import { randomUUID } from "node:crypto";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import { isOperator } from "../admin.js";

// ── Apps written as code ─────────────────────────────────────────────────────
// An app is a few files Claude writes: app.js (a module exporting default { fetch(request, env) })
// plus pages, styles and data it imports. Each save is a new version, kept for ever; the app runs
// its newest version. The code runs in the apps runner (runner/, workerd), never in this process.
//
//   code_apps          one row per app: who made it, where it lives, who can see it
//   code_app_versions  the files of every version
//   code_app_logs      what the app logged, and its errors (the newest 500 per app)
//
// Who can open an app:
//   private    the person who made it, in the workspace they made it in
//   workspace  everyone in that workspace
//   platform   everyone on OrbytLink, listed under Apps; only an operator publishes one
// Its data: one SQLite database per app per workspace (in the runner). A platform app keeps each
// workspace's data apart; private and workspace apps use their own workspace's.

export const VISIBILITIES = ["private", "workspace", "platform"] as const;
export type Visibility = (typeof VISIBILITIES)[number];
export type CodeApp = {
  id: string;
  workspace: string;
  name: string;
  description: string;
  visibility: Visibility;
  created_by: string;
  version: number;
  created_at: number;
  updated_at: number;
};
export type Files = Record<string, string>;

export const MAX_FILES = 60;
export const MAX_BYTES = 2_000_000;
const PATH = /^(?!.*\.\.)(?!\/)[A-Za-z0-9_][A-Za-z0-9_./-]{0,119}$/;
const TEXT_EXT = ["js", "mjs", "json", "html", "css", "txt", "md", "svg", "csv", "xml"];
const MAX_LOGS = 500;

export class AppError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
  safe = true;
}

export function initCodeAppTables(store: Store) {
  store.db.exec(`
CREATE TABLE IF NOT EXISTS code_apps(id TEXT PRIMARY KEY, workspace TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'private', created_by TEXT NOT NULL, version INTEGER NOT NULL, created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, deleted_at INTEGER);
CREATE INDEX IF NOT EXISTS code_apps_ws ON code_apps(workspace, deleted_at);
CREATE INDEX IF NOT EXISTS code_apps_vis ON code_apps(visibility, deleted_at);
CREATE TABLE IF NOT EXISTS code_app_versions(app_id TEXT NOT NULL, version INTEGER NOT NULL, files TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(app_id, version));
CREATE TABLE IF NOT EXISTS code_app_logs(id INTEGER PRIMARY KEY AUTOINCREMENT, app_id TEXT NOT NULL, workspace TEXT NOT NULL, user TEXT,
  level TEXT NOT NULL, message TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS code_app_logs_app ON code_app_logs(app_id, id);`);
}

export function checkFiles(raw: unknown): Files {
  const list: { path: string; content: string }[] = Array.isArray(raw)
    ? raw.map((f: any) => ({ path: String(f?.path ?? ""), content: typeof f?.content === "string" ? f.content : "" }))
    : raw && typeof raw === "object"
      ? Object.entries(raw).map(([path, content]) => ({ path, content: typeof content === "string" ? content : "" }))
      : [];
  if (!list.length) throw new AppError("Give the app's files: at least app.js");
  if (list.length > MAX_FILES) throw new AppError(`An app has at most ${MAX_FILES} files`);
  const files: Files = {};
  let bytes = 0;
  for (const { path, content } of list) {
    if (!PATH.test(path) || path.startsWith("__")) throw new AppError(`${path || "A file"}: use a relative path of letters, digits, _ - . and /`);
    const ext = path.split(".").pop()!.toLowerCase();
    if (!TEXT_EXT.includes(ext)) throw new AppError(`${path}: files can be ${TEXT_EXT.map((e) => `.${e}`).join(" ")}`);
    if (ext === "json")
      try {
        JSON.parse(content);
      } catch {
        throw new AppError(`${path}: not valid JSON`);
      }
    bytes += Buffer.byteLength(content);
    files[path] = content;
  }
  if (bytes > MAX_BYTES) throw new AppError(`An app's files can be at most ${MAX_BYTES / 1_000_000} MB in all`);
  if (!files["app.js"]) throw new AppError("app.js is missing: it is the app's entry, exporting default { async fetch(request, env) {...} }");
  if (!/export\s+default/.test(files["app.js"])) throw new AppError("app.js must `export default { async fetch(request, env) {...} }`");
  return files;
}

const row = (r: any): CodeApp | undefined => (r ? { ...r, version: Number(r.version), created_at: Number(r.created_at), updated_at: Number(r.updated_at) } : undefined);
export function getApp(store: Store, id: string): CodeApp | undefined {
  return row(store.db.prepare("SELECT id,workspace,name,description,visibility,created_by,version,created_at,updated_at FROM code_apps WHERE id=? AND deleted_at IS NULL").get(String(id)));
}
export function appFiles(store: Store, id: string, version: number): Files | undefined {
  const r = store.db.prepare("SELECT files FROM code_app_versions WHERE app_id=? AND version=?").get(id, version) as { files: string } | undefined;
  return r ? JSON.parse(r.files) : undefined;
}

// ── Access ───────────────────────────────────────────────────────────────────
const isAdmin = (i: Identity) => i.permissions.includes("configure") || !!i.ownerCanConfigure;
export function canUse(store: Store, i: Identity, a: CodeApp) {
  if (a.visibility === "platform") return true;
  if (i.workspace !== a.workspace) return false;
  return a.visibility === "workspace" || a.created_by === i.user;
}
export function canEdit(store: Store, i: Identity, a: CodeApp) {
  if (a.visibility === "platform") return isOperator(store, i) || (a.created_by === i.user && i.workspace === a.workspace);
  if (i.workspace !== a.workspace) return false;
  return a.created_by === i.user || (a.visibility === "workspace" && isAdmin(i));
}
// Whose database a person's use of the app reads and writes.
export const dataWorkspace = (i: Identity, a: CodeApp) => (a.visibility === "platform" ? i.workspace : a.workspace);

export function visibleApps(store: Store, i: Identity) {
  const rows = store.db
    .prepare(
      "SELECT id,workspace,name,description,visibility,created_by,version,created_at,updated_at FROM code_apps WHERE deleted_at IS NULL AND (visibility='platform' OR workspace=?) ORDER BY visibility='platform' DESC, updated_at DESC LIMIT 500",
    )
    .all(i.workspace)
    .map(row) as CodeApp[];
  return rows.filter((a) => canUse(store, i, a));
}
export function describe(store: Store, i: Identity, a: CodeApp) {
  return {
    id: a.id,
    name: a.name,
    description: a.description,
    visibility: a.visibility,
    version: a.version,
    createdBy: a.created_by,
    mine: a.created_by === i.user,
    canEdit: canEdit(store, i, a),
    updatedAt: a.updated_at,
  };
}

export function mustUse(store: Store, i: Identity, id: unknown) {
  const a = getApp(store, String(id ?? ""));
  if (!a || !canUse(store, i, a)) throw new AppError("No such app, or you can't open it", 404);
  return a;
}
function mustEdit(store: Store, i: Identity, id: unknown) {
  const a = mustUse(store, i, id);
  if (!canEdit(store, i, a)) throw new AppError(a.visibility === "platform" ? "Only an OrbytLink operator can change a platform app" : "Only the person who made this app, or a workspace admin, can change it", 403);
  return a;
}

// ── Saving ───────────────────────────────────────────────────────────────────
const cleanName = (v: unknown, fallback = "") => String(v ?? fallback).replace(/\s+/g, " ").trim().slice(0, 80);
export function saveApp(store: Store, i: Identity, raw: { app?: unknown; name?: unknown; description?: unknown; files?: unknown; note?: unknown }) {
  if (!i.permissions.includes("call") && !i.permissions.includes("configure")) throw new AppError("You can't build apps in this workspace", 403);
  const now = Date.now();
  const existing = raw.app ? mustEdit(store, i, raw.app) : undefined;
  const base = existing ? appFiles(store, existing.id, existing.version)! : {};
  // On an update, only the files given change; a file given as "" is removed.
  const given = raw.files === undefined && existing ? {} : raw.files;
  const merged: Record<string, string> = { ...base };
  const changes = Array.isArray(given) ? given : given && typeof given === "object" ? Object.entries(given).map(([path, content]) => ({ path, content })) : [];
  for (const f of changes as any[]) {
    const path = String(f?.path ?? "");
    if (existing && f?.content === "") delete merged[path];
    else merged[path] = f?.content;
  }
  const files = checkFiles(merged);
  const note = String(raw.note ?? "").slice(0, 300);
  if (!existing) {
    const name = cleanName(raw.name);
    if (!name) throw new AppError("Give the app a name");
    const id = `app_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    store.db
      .prepare("INSERT INTO code_apps(id,workspace,name,description,visibility,created_by,version,created_at,updated_at) VALUES(?,?,?,?,'private',?,1,?,?)")
      .run(id, i.workspace, name, String(raw.description ?? "").slice(0, 500), i.user, now, now);
    store.db.prepare("INSERT INTO code_app_versions(app_id,version,files,note,created_by,created_at) VALUES(?,?,?,?,?,?)").run(id, 1, JSON.stringify(files), note, i.user, now);
    store.audit(i.workspace, i.user, "app.created", `${name} (${id})`);
    return getApp(store, id)!;
  }
  const version = existing.version + 1;
  store.db.exec("BEGIN");
  try {
    store.db.prepare("INSERT INTO code_app_versions(app_id,version,files,note,created_by,created_at) VALUES(?,?,?,?,?,?)").run(existing.id, version, JSON.stringify(files), note, i.user, now);
    store.db
      .prepare("UPDATE code_apps SET version=?, name=?, description=?, updated_at=? WHERE id=?")
      .run(version, cleanName(raw.name, existing.name) || existing.name, raw.description === undefined ? existing.description : String(raw.description).slice(0, 500), now, existing.id);
    store.db.exec("COMMIT");
  } catch (e) {
    store.db.exec("ROLLBACK");
    throw e;
  }
  store.audit(existing.workspace, i.user, "app.updated", `${existing.name} v${version}`);
  return getApp(store, existing.id)!;
}

export function revertApp(store: Store, i: Identity, id: unknown, to: unknown) {
  const a = mustEdit(store, i, id);
  const files = appFiles(store, a.id, Number(to));
  if (!files) throw new AppError(`No version ${String(to)}`);
  return saveApp(store, i, { app: a.id, files: Object.entries(files).map(([path, content]) => ({ path, content })), note: `Back to version ${Number(to)}` });
}

export function setVisibility(store: Store, i: Identity, id: unknown, visibility: unknown, viaAgent = false) {
  const a = mustEdit(store, i, id);
  if (!VISIBILITIES.includes(visibility as Visibility)) throw new AppError("visibility is private, workspace or platform");
  const v = visibility as Visibility;
  if (v === a.visibility) return a;
  if (v === "workspace" && !isAdmin(i)) throw new AppError("Only a workspace admin can share an app with the whole workspace", 403);
  if (v === "platform" || a.visibility === "platform") {
    if (viaAgent) throw new AppError("Publishing to everyone on OrbytLink is done by an operator in OrbytLink → Apps, not by an agent", 403);
    if (!isOperator(store, i)) throw new AppError("Only an OrbytLink operator can publish an app to everyone", 403);
  }
  store.db.prepare("UPDATE code_apps SET visibility=?, updated_at=? WHERE id=?").run(v, Date.now(), a.id);
  store.audit(a.workspace, i.user, "app.visibility", `${a.name}: ${v}`);
  return getApp(store, a.id)!;
}

export function deleteApp(store: Store, i: Identity, id: unknown) {
  const a = mustEdit(store, i, id);
  store.db.prepare("UPDATE code_apps SET deleted_at=? WHERE id=?").run(Date.now(), a.id);
  store.audit(a.workspace, i.user, "app.deleted", a.name);
  return { ok: true };
}

export function versions(store: Store, i: Identity, id: unknown) {
  const a = mustUse(store, i, id);
  return (store.db.prepare("SELECT version, note, created_by, created_at FROM code_app_versions WHERE app_id=? ORDER BY version DESC LIMIT 100").all(a.id) as any[]).map((v) => ({
    version: Number(v.version),
    note: v.note,
    by: v.created_by,
    at: Number(v.created_at),
  }));
}

// ── Logs ─────────────────────────────────────────────────────────────────────
export function addLog(store: Store, app: string, workspace: string, user: string | undefined, level: string, message: string) {
  store.db.prepare("INSERT INTO code_app_logs(app_id,workspace,user,level,message,at) VALUES(?,?,?,?,?,?)").run(app, workspace, user ?? null, level === "error" ? "error" : "info", message.slice(0, 4000), Date.now());
  store.db.prepare("DELETE FROM code_app_logs WHERE app_id=? AND id <= (SELECT id FROM code_app_logs WHERE app_id=? ORDER BY id DESC LIMIT 1 OFFSET ?)").run(app, app, MAX_LOGS);
}
// Builders see every workspace's lines of their app; anyone else only their own workspace's.
export function logs(store: Store, i: Identity, id: unknown, limit = 100) {
  const a = mustUse(store, i, id);
  const all = canEdit(store, i, a);
  const rows = store.db
    .prepare(`SELECT level, message, at, user, workspace FROM code_app_logs WHERE app_id=? ${all ? "" : "AND workspace=?"} ORDER BY id DESC LIMIT ?`)
    .all(...(all ? [a.id, Math.min(limit, 500)] : [a.id, dataWorkspace(i, a), Math.min(limit, 500)])) as any[];
  // Who used a platform app in another workspace is not the builder's business.
  return rows.map((r) => ({ level: r.level, message: r.message, at: Number(r.at), user: r.workspace === i.workspace ? r.user : null }));
}
