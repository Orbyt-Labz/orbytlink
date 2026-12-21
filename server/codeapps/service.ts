import { createHmac, randomUUID } from "node:crypto";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import { isOperator } from "../admin.js";
import { bundleApp } from "./bundle.js";

// ── Apps written as code ─────────────────────────────────────────────────────
// An app is a few files Claude writes: app.js (a module exporting default { fetch(request, env) })
// plus pages, styles and data it imports. Each save is a new version, kept for ever. A save is a
// draft: its builders try it on test data, then deploy it, and people use the deployed (live)
// version. The code runs in the apps runner (runner/, workerd), never in this process.
//
//   code_apps            one row per app: who made it, where it lives, who can see it, which
//                        version is the newest (draft) and which is deployed (live_version)
//   code_app_versions    the files of every version, the npm bundle if it imports packages, and
//                        what the code declares (schedules, jobs, secrets, a public handler)
//   code_app_logs        what the app logged, and its errors (the newest 500 per app)
//   code_app_installs    who an app runs as in a workspace when nobody is using it (schedules,
//                        public links): "background running", turned on by a person
//   code_app_secrets     names of the secrets set for an app in a workspace (values: store.secret)
//   code_app_public      the public link of an app in a workspace (/p/<tag>/)
//   code_app_jobs        background jobs, with the result of every step done (jobs.ts)
//
// Who can open an app:
//   private    the person who made it, in the workspace they made it in
//   workspace  everyone in that workspace
//   platform   everyone on OrbytLink, listed under Apps; only an operator publishes one
// Its data: one SQLite database per app per workspace (in the runner), and a separate test
// database for drafts. A platform app keeps each workspace's data apart; private and workspace
// apps use their own workspace's.

export const VISIBILITIES = ["private", "workspace", "platform"] as const;
export type Visibility = (typeof VISIBILITIES)[number];
export type Mode = "live" | "draft";
export type CodeApp = {
  id: string;
  workspace: string;
  name: string;
  description: string;
  visibility: Visibility;
  created_by: string;
  version: number;
  live_version: number | null;
  created_at: number;
  updated_at: number;
};
export type Files = Record<string, string>;
export type Schedule = { job: string; every?: string; at?: string; days?: "every" | "weekdays" | number[]; tz?: string };
export type Meta = { schedules: Schedule[]; jobs: string[]; secrets: string[]; public: boolean };

export const MAX_FILES = 60;
export const MAX_BYTES = 2_000_000;
const PATH = /^(?!.*\.\.)(?!\/)[A-Za-z0-9_][A-Za-z0-9_./-]{0,119}$/;
const TEXT_EXT = ["js", "mjs", "json", "html", "css", "txt", "md", "svg", "csv", "xml"];
const MAX_LOGS = 500;
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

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
CREATE INDEX IF NOT EXISTS code_app_logs_app ON code_app_logs(app_id, id);
CREATE TABLE IF NOT EXISTS code_app_installs(app_id TEXT NOT NULL, workspace TEXT NOT NULL, run_as TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(app_id, workspace));
CREATE TABLE IF NOT EXISTS code_app_secrets(app_id TEXT NOT NULL, workspace TEXT NOT NULL, name TEXT NOT NULL, updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL, PRIMARY KEY(app_id, workspace, name));
CREATE TABLE IF NOT EXISTS code_app_public(tag TEXT PRIMARY KEY, app_id TEXT NOT NULL, workspace TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS code_app_jobs(id TEXT PRIMARY KEY, app_id TEXT NOT NULL, workspace TEXT NOT NULL, mode TEXT NOT NULL,
  name TEXT NOT NULL, key TEXT, input TEXT NOT NULL, steps TEXT NOT NULL DEFAULT '{}', user TEXT NOT NULL, status TEXT NOT NULL,
  run_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, error TEXT, result TEXT, lease INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS code_app_jobs_due ON code_app_jobs(status, run_at);
CREATE INDEX IF NOT EXISTS code_app_jobs_app ON code_app_jobs(app_id, workspace, mode, status);
CREATE UNIQUE INDEX IF NOT EXISTS code_app_jobs_key ON code_app_jobs(app_id, workspace, mode, key)
  WHERE key IS NOT NULL AND status IN ('queued', 'running', 'waiting');
CREATE TABLE IF NOT EXISTS code_app_schedule_runs(app_id TEXT NOT NULL, workspace TEXT NOT NULL, schedule TEXT NOT NULL, slot TEXT NOT NULL,
  PRIMARY KEY(app_id, workspace, schedule));`);
  const cols = (t: string) => (store.db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
  // Apps made before drafts existed were live as soon as they were saved: they stay live.
  if (!cols("code_apps").includes("live_version")) {
    store.db.exec("ALTER TABLE code_apps ADD COLUMN live_version INTEGER");
    store.db.exec("UPDATE code_apps SET live_version=version");
  }
  const v = cols("code_app_versions");
  if (!v.includes("bundle")) store.db.exec("ALTER TABLE code_app_versions ADD COLUMN bundle TEXT");
  if (!v.includes("meta")) store.db.exec("ALTER TABLE code_app_versions ADD COLUMN meta TEXT");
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

const COLS = "id,workspace,name,description,visibility,created_by,version,live_version,created_at,updated_at";
const row = (r: any): CodeApp | undefined =>
  r ? { ...r, version: Number(r.version), live_version: r.live_version == null ? null : Number(r.live_version), created_at: Number(r.created_at), updated_at: Number(r.updated_at) } : undefined;
export function getApp(store: Store, id: string): CodeApp | undefined {
  return row(store.db.prepare(`SELECT ${COLS} FROM code_apps WHERE id=? AND deleted_at IS NULL`).get(String(id)));
}
export function appFiles(store: Store, id: string, version: number): Files | undefined {
  const r = store.db.prepare("SELECT files FROM code_app_versions WHERE app_id=? AND version=?").get(id, version) as { files: string } | undefined;
  return r ? JSON.parse(r.files) : undefined;
}
// What the runner loads: the files, or the bundle when the app imports npm packages.
export function appCode(store: Store, id: string, version: number) {
  const r = store.db.prepare("SELECT files, bundle FROM code_app_versions WHERE app_id=? AND version=?").get(id, version) as { files: string; bundle: string | null } | undefined;
  if (!r) return;
  return { files: JSON.parse(r.files) as Files, bundle: r.bundle ?? undefined };
}
export const versionFor = (a: CodeApp, mode: Mode) => (mode === "draft" ? a.version : a.live_version);

// ── What the code declares ───────────────────────────────────────────────────
// Read from the module by the runner (export const schedules / jobs / secrets, default.public),
// checked here, and kept with the version.
const EVERY = /^(\d{1,5})\s*(m|min|minutes?|h|hours?|d|days?)$/i;
export function everyMs(every: string) {
  const m = EVERY.exec(every.trim());
  if (!m) return;
  const n = Number(m[1]),
    unit = m[2][0].toLowerCase();
  const ms = n * (unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000);
  return ms >= 60_000 && ms <= 7 * 86_400_000 ? ms : undefined;
}
export function checkMeta(raw: any): { meta: Meta; problems: string[] } {
  const problems: string[] = [];
  const jobs = Array.isArray(raw?.jobs) ? raw.jobs.map(String).slice(0, 50) : [];
  const secrets = (Array.isArray(raw?.secrets) ? raw.secrets.map(String) : []).filter((s: string) => {
    if (SECRET_NAME.test(s)) return true;
    problems.push(`Secret name ${s}: use capitals, digits and _ (like STRIPE_KEY)`);
    return false;
  });
  const schedules: Schedule[] = [];
  for (const s of Array.isArray(raw?.schedules) ? raw.schedules.slice(0, 20) : []) {
    const job = String(s?.job ?? "");
    const label = `Schedule ${JSON.stringify(s).slice(0, 80)}`;
    if (!jobs.includes(job)) problems.push(`${label}: job "${job}" is not in export const jobs`);
    else if (s.every !== undefined && s.at === undefined) {
      if (!everyMs(String(s.every))) problems.push(`${label}: every is like "5m", "1h" or "1d" (1 minute to 7 days)`);
      else schedules.push({ job, every: String(s.every) });
    } else if (s.at !== undefined && s.every === undefined) {
      const tz = s.tz === undefined ? "UTC" : String(s.tz);
      let tzOk = true;
      try {
        new Intl.DateTimeFormat("en", { timeZone: tz });
      } catch {
        tzOk = false;
      }
      const days = s.days === undefined || s.days === "every" ? "every" : s.days === "weekdays" ? "weekdays" : Array.isArray(s.days) && s.days.every((d: unknown) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6) ? (s.days as number[]) : null;
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(s.at))) problems.push(`${label}: at is a time like "09:00"`);
      else if (!tzOk) problems.push(`${label}: unknown time zone ${tz}`);
      else if (!days) problems.push(`${label}: days is "every", "weekdays" or a list of 0 (Sunday) to 6`);
      else schedules.push({ job, at: String(s.at), days, tz });
    } else problems.push(`${label}: give either every or at`);
  }
  return { meta: { schedules, jobs, secrets, public: !!raw?.public }, problems };
}
export function versionMeta(store: Store, id: string, version: number | null): Meta | undefined {
  if (version == null) return;
  const r = store.db.prepare("SELECT meta FROM code_app_versions WHERE app_id=? AND version=?").get(id, version) as { meta: string | null } | undefined;
  return r?.meta ? JSON.parse(r.meta) : undefined;
}
export function setVersionMeta(store: Store, id: string, version: number, meta: Meta) {
  store.db.prepare("UPDATE code_app_versions SET meta=? WHERE app_id=? AND version=?").run(JSON.stringify(meta), id, version);
}

// ── Access ───────────────────────────────────────────────────────────────────
export const isAdmin = (i: Identity) => i.permissions.includes("configure") || !!i.ownerCanConfigure;
export function canEdit(store: Store, i: Identity, a: CodeApp) {
  if (a.visibility === "platform") return isOperator(store, i) || (a.created_by === i.user && i.workspace === a.workspace);
  if (i.workspace !== a.workspace) return false;
  return a.created_by === i.user || (a.visibility === "workspace" && isAdmin(i));
}
// An app nobody has deployed yet is open to its builders only (they see the draft).
export function canUse(store: Store, i: Identity, a: CodeApp) {
  if (a.live_version == null) return canEdit(store, i, a);
  if (a.visibility === "platform") return true;
  if (i.workspace !== a.workspace) return false;
  return a.visibility === "workspace" || a.created_by === i.user;
}
// Whose database a person's use of the app reads and writes.
export const dataWorkspace = (i: Identity, a: CodeApp) => (a.visibility === "platform" ? i.workspace : a.workspace);
// The version a person gets when they don't ask: live, or the draft for builders before a deploy.
export const defaultMode = (a: CodeApp): Mode => (a.live_version == null ? "draft" : "live");

export function visibleApps(store: Store, i: Identity) {
  const rows = store.db
    .prepare(`SELECT ${COLS} FROM code_apps WHERE deleted_at IS NULL AND (visibility='platform' OR workspace=?) ORDER BY visibility='platform' DESC, updated_at DESC LIMIT 500`)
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
    liveVersion: a.live_version,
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
export function mustEdit(store: Store, i: Identity, id: unknown) {
  const a = mustUse(store, i, id);
  if (!canEdit(store, i, a)) throw new AppError(a.visibility === "platform" ? "Only an OrbytLink operator can change a platform app" : "Only the person who made this app, or a workspace admin, can change it", 403);
  return a;
}
// Settings a workspace keeps for an app (background running, secrets): its admins, or for an app
// of their own workspace, its builders.
export function mustManage(store: Store, i: Identity, id: unknown) {
  const a = mustUse(store, i, id);
  if (!(isAdmin(i) || (a.visibility !== "platform" && canEdit(store, i, a)))) throw new AppError("Only a workspace admin or the app's builders can change this", 403);
  return a;
}

// ── Saving and deploying ─────────────────────────────────────────────────────
const cleanName = (v: unknown, fallback = "") => String(v ?? fallback).replace(/\s+/g, " ").trim().slice(0, 80);
export async function saveApp(store: Store, i: Identity, raw: { app?: unknown; name?: unknown; description?: unknown; files?: unknown; note?: unknown }) {
  if (!i.permissions.includes("call") && !i.permissions.includes("configure")) throw new AppError("You can't build apps in this workspace", 403);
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
  // npm packages: bundled now, so the runner never fetches anything.
  const bundle = await bundleApp(files);
  const note = String(raw.note ?? "").slice(0, 300);
  const now = Date.now();
  if (!existing) {
    const name = cleanName(raw.name);
    if (!name) throw new AppError("Give the app a name");
    const id = `app_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    store.db
      .prepare("INSERT INTO code_apps(id,workspace,name,description,visibility,created_by,version,live_version,created_at,updated_at) VALUES(?,?,?,?,'private',?,1,NULL,?,?)")
      .run(id, i.workspace, name, String(raw.description ?? "").slice(0, 500), i.user, now, now);
    store.db.prepare("INSERT INTO code_app_versions(app_id,version,files,bundle,note,created_by,created_at) VALUES(?,?,?,?,?,?,?)").run(id, 1, JSON.stringify(files), bundle ?? null, note, i.user, now);
    store.audit(i.workspace, i.user, "app.created", `${name} (${id})`);
    return getApp(store, id)!;
  }
  const version = existing.version + 1;
  store.db.exec("BEGIN");
  try {
    store.db.prepare("INSERT INTO code_app_versions(app_id,version,files,bundle,note,created_by,created_at) VALUES(?,?,?,?,?,?,?)").run(existing.id, version, JSON.stringify(files), bundle ?? null, note, i.user, now);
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

// Make a version live (the newest by default; an older one to roll back). For an app of one
// workspace, the person deploying becomes who it runs as in the background there.
export function deployApp(store: Store, i: Identity, id: unknown, version?: unknown) {
  const a = mustEdit(store, i, id);
  const v = version === undefined || version === null || version === "" ? a.version : Number(version);
  if (!appFiles(store, a.id, v)) throw new AppError(`No version ${String(version)}`);
  store.db.prepare("UPDATE code_apps SET live_version=?, updated_at=? WHERE id=?").run(v, Date.now(), a.id);
  if (a.visibility !== "platform" && !runAs(store, a.id, a.workspace)) setBackground(store, a.id, a.workspace, i.user);
  store.audit(a.workspace, i.user, "app.deployed", `${a.name} v${v}`);
  return getApp(store, a.id)!;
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
    if (v === "platform" && a.live_version == null) throw new AppError("Deploy the app before publishing it");
  }
  store.db.prepare("UPDATE code_apps SET visibility=?, updated_at=? WHERE id=?").run(v, Date.now(), a.id);
  store.audit(a.workspace, i.user, "app.visibility", `${a.name}: ${v}`);
  return getApp(store, a.id)!;
}

export function deleteApp(store: Store, i: Identity, id: unknown) {
  const a = mustEdit(store, i, id);
  store.db.prepare("UPDATE code_apps SET deleted_at=? WHERE id=?").run(Date.now(), a.id);
  store.db.prepare("UPDATE code_app_jobs SET status='cancelled', updated_at=? WHERE app_id=? AND status IN ('queued','waiting')").run(Date.now(), a.id);
  store.db.prepare("DELETE FROM code_app_installs WHERE app_id=?").run(a.id);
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
    live: Number(v.version) === a.live_version,
  }));
}

// ── Background running ───────────────────────────────────────────────────────
// Schedules and public links run with nobody signed in. In each workspace an app runs as one
// person who turned that on (the deployer, for an app of one workspace): their tools, their
// workspace's credit.
export function runAs(store: Store, app: string, workspace: string) {
  return (store.db.prepare("SELECT run_as FROM code_app_installs WHERE app_id=? AND workspace=?").get(app, workspace) as { run_as: string } | undefined)?.run_as;
}
export function setBackground(store: Store, app: string, workspace: string, user: string | null) {
  if (user) store.db.prepare("INSERT INTO code_app_installs(app_id,workspace,run_as,at) VALUES(?,?,?,?) ON CONFLICT(app_id,workspace) DO UPDATE SET run_as=excluded.run_as, at=excluded.at").run(app, workspace, user, Date.now());
  else store.db.prepare("DELETE FROM code_app_installs WHERE app_id=? AND workspace=?").run(app, workspace);
}

// ── Secrets ──────────────────────────────────────────────────────────────────
// Kept per workspace, encrypted like every other credential. The app's code reads them with
// env.OL.secret(name); nobody can read one back in OrbytLink.
const secretId = (app: string, name: string) => `codeapp:${app}:${name}`;
export function setSecret(store: Store, i: Identity, id: unknown, name: unknown, value: unknown) {
  const a = mustManage(store, i, id);
  const n = String(name ?? "");
  if (!SECRET_NAME.test(n)) throw new AppError("A secret's name uses capitals, digits and _ (like STRIPE_KEY)");
  const w = dataWorkspace(i, a);
  const v = typeof value === "string" ? value : "";
  if (v.length > 8000) throw new AppError("A secret is at most 8,000 characters");
  if (!v) {
    store.deleteSecret(w, secretId(a.id, n));
    store.db.prepare("DELETE FROM code_app_secrets WHERE app_id=? AND workspace=? AND name=?").run(a.id, w, n);
  } else {
    store.secret(w, secretId(a.id, n), v);
    store.db
      .prepare("INSERT INTO code_app_secrets(app_id,workspace,name,updated_by,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(app_id,workspace,name) DO UPDATE SET updated_by=excluded.updated_by, updated_at=excluded.updated_at")
      .run(a.id, w, n, i.user, Date.now());
  }
  store.audit(w, i.user, v ? "app.secret-set" : "app.secret-removed", `${a.name}: ${n}`);
  return { ok: true };
}
export const readSecret = (store: Store, app: string, workspace: string, name: string) => (SECRET_NAME.test(name) ? store.secret(workspace, secretId(app, name)) : undefined);
export function secretNames(store: Store, app: string, workspace: string) {
  return (store.db.prepare("SELECT name, updated_by, updated_at FROM code_app_secrets WHERE app_id=? AND workspace=? ORDER BY name").all(app, workspace) as any[]).map((r) => ({
    name: r.name as string,
    by: r.updated_by as string,
    at: Number(r.updated_at),
  }));
}

// ── Public links ─────────────────────────────────────────────────────────────
// /p/<tag>/ reaches an app's public handler for one workspace's data: unsubscribe links, forms
// anyone can fill in, webhooks. The tag is derived from the app and workspace, so it is stable.
export function publicTag(store: Store, app: string, workspace: string) {
  const tag = createHmac("sha256", store.key).update(`codeapp:public:${app}:${workspace}`).digest("base64url").slice(0, 22);
  store.db.prepare("INSERT OR IGNORE INTO code_app_public(tag,app_id,workspace) VALUES(?,?,?)").run(tag, app, workspace);
  return tag;
}
export function byPublicTag(store: Store, tag: string) {
  return store.db.prepare("SELECT app_id, workspace FROM code_app_public WHERE tag=?").get(tag) as { app_id: string; workspace: string } | undefined;
}

// ── Logs ─────────────────────────────────────────────────────────────────────
export function addLog(store: Store, app: string, workspace: string, user: string | undefined, level: string, message: string) {
  store.db.prepare("INSERT INTO code_app_logs(app_id,workspace,user,level,message,at) VALUES(?,?,?,?,?,?)").run(app, workspace, user || null, level === "error" ? "error" : "info", message.slice(0, 4000), Date.now());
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
