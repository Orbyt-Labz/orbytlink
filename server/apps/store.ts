import { randomUUID } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import type { Store } from "../store.js";
import type { Manifest, Table } from "./manifest.js";
import { registerFilterFunctions, type SqlFilter } from "./filter.js";
import sequencer from "./templates/email-sequencer.json" with { type: "json" };
import keywords from "./templates/keyword-tracker.json" with { type: "json" };

// ── What apps store ──────────────────────────────────────────────────────────
// Every app, whatever its manifest, is kept in the same few tables of the main SQLite store:
//
//   app_manifests  manifests, immutable once saved: (workspace, key, version). Built-in templates
//                  are workspace '*'. An app stays on the version it was made from, so a workflow
//                  that is waiting never finds its steps changed underneath it.
//   apps           one row per app: its manifest, name, settings and status
//   app_rows       the rows of every table of every app: data is JSON. scope_key is the app id for
//                  an "instance" table and workspace:manifest for a "workspace" table (shared by
//                  the workspace's apps of that manifest). uniq holds the table's unique value.
//   app_events     the activity log
//   app_quota      claims against quotas (a daily send limit), one per action
//   app_shares     who may copy a workspace's manifest into their own workspace (sharing.ts)

export const TEMPLATES = [sequencer, keywords] as unknown as Manifest[];
export const APP_STATUSES = ["draft", "active", "paused", "archived"] as const;
export type AppStatus = (typeof APP_STATUSES)[number];
export type AppRecord = {
  id: string;
  workspace: string;
  manifest_ws: string;
  manifest_key: string;
  manifest_version: number;
  name: string;
  settings: Record<string, any>;
  status: AppStatus;
  hold_reason: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
};
export type AppRow = { id: string; created_at: number; updated_at: number; [field: string]: any };

export function initAppTables(store: Store) {
  store.db.exec(`
CREATE TABLE IF NOT EXISTS app_manifests(workspace TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL,
  created_by TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(workspace, key, version));
CREATE TABLE IF NOT EXISTS apps(id TEXT PRIMARY KEY, workspace TEXT NOT NULL, manifest_ws TEXT NOT NULL, manifest_key TEXT NOT NULL,
  manifest_version INTEGER NOT NULL, name TEXT NOT NULL, settings TEXT NOT NULL, status TEXT NOT NULL, hold_reason TEXT,
  created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS apps_ws ON apps(workspace, status);
CREATE TABLE IF NOT EXISTS app_rows(id TEXT PRIMARY KEY, app_id TEXT NOT NULL, workspace TEXT NOT NULL, tbl TEXT NOT NULL, scope_key TEXT NOT NULL,
  uniq TEXT, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS app_rows_uniq ON app_rows(scope_key, tbl, uniq) WHERE uniq IS NOT NULL;
CREATE INDEX IF NOT EXISTS app_rows_tbl ON app_rows(scope_key, tbl, created_at);
CREATE TABLE IF NOT EXISTS app_events(id INTEGER PRIMARY KEY AUTOINCREMENT, app_id TEXT NOT NULL, row_id TEXT, kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS app_events_app ON app_events(app_id, id);
CREATE INDEX IF NOT EXISTS app_events_kind ON app_events(app_id, kind);
CREATE TABLE IF NOT EXISTS app_quota(app_id TEXT NOT NULL, name TEXT NOT NULL, period TEXT NOT NULL, claim TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(app_id, name, claim));
CREATE INDEX IF NOT EXISTS app_quota_period ON app_quota(app_id, name, period);`);
  registerFilterFunctions(store.db);
  // Shared apps: who may copy a manifest, and where a copy came from (sharing.ts).
  const cols = (store.db.prepare("PRAGMA table_info(app_manifests)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("source")) store.db.exec("ALTER TABLE app_manifests ADD COLUMN source TEXT");
  store.db.exec(`CREATE TABLE IF NOT EXISTS app_shares(workspace TEXT NOT NULL, key TEXT NOT NULL, principal TEXT NOT NULL,
  shared_by TEXT NOT NULL, shared_at INTEGER NOT NULL, PRIMARY KEY(workspace, key, principal));
CREATE INDEX IF NOT EXISTS app_shares_principal ON app_shares(principal);`);
  // Built-in templates: each version is stored once and never changed.
  const put = store.db.prepare("INSERT OR IGNORE INTO app_manifests(workspace, key, version, body, created_by, created_at) VALUES('*',?,?,?,NULL,?)");
  for (const t of TEMPLATES) put.run(t.key, t.version, JSON.stringify(t), Date.now());
}

// ── Manifests ────────────────────────────────────────────────────────────────
const manifestCache = new Map<string, Manifest>();
export function getManifest(store: Store, ws: string, key: string, version: number): Manifest | undefined {
  const id = `${ws}\n${key}\n${version}`;
  const hit = manifestCache.get(id);
  if (hit) return hit;
  const r = store.db.prepare("SELECT body FROM app_manifests WHERE workspace=? AND key=? AND version=?").get(ws, key, version) as { body: string } | undefined;
  if (!r) return undefined;
  const m = JSON.parse(r.body) as Manifest;
  if (manifestCache.size > 500) manifestCache.clear();
  manifestCache.set(id, m);
  return m;
}
// The newest version of a manifest the workspace can use: its own first, then a built-in one.
export function latestManifest(store: Store, workspace: string, key: string): { ws: string; manifest: Manifest } | undefined {
  for (const ws of [workspace, "*"]) {
    const r = store.db.prepare("SELECT version FROM app_manifests WHERE workspace=? AND key=? ORDER BY version DESC LIMIT 1").get(ws, key) as { version: number } | undefined;
    if (r) return { ws, manifest: getManifest(store, ws, key, r.version)! };
  }
  return undefined;
}
export function listManifests(store: Store, workspace: string) {
  const rows = store.db
    .prepare("SELECT workspace, key, MAX(version) AS version FROM app_manifests WHERE workspace IN (?, '*') GROUP BY workspace, key ORDER BY workspace='*' DESC, key")
    .all(workspace) as { workspace: string; key: string; version: number }[];
  return rows.map((r) => ({ builtIn: r.workspace === "*", manifest: getManifest(store, r.workspace, r.key, r.version)! }));
}
// Saves a workspace's manifest as a new version (or returns the current one if nothing changed).
// `source` marks a copy of an app shared from another workspace (sharing.ts); a version saved
// without one is the workspace's own.
export function saveManifest(store: Store, workspace: string, user: string, m: Manifest, source: string | null = null) {
  if (TEMPLATES.some((t) => t.key === m.key)) throw Object.assign(new Error(`"${m.key}" is a built-in template's key; choose another key`), { status: 400, safe: true });
  const last = latestManifest(store, workspace, m.key);
  const ownLast = last?.ws === workspace ? last.manifest : undefined;
  const body = { ...m, version: (ownLast?.version ?? 0) + 1 };
  if (ownLast && JSON.stringify({ ...ownLast, version: 0 }) === JSON.stringify({ ...m, version: 0 })) {
    if (source) store.db.prepare("UPDATE app_manifests SET source=? WHERE workspace=? AND key=? AND version=?").run(source, workspace, m.key, ownLast.version);
    return ownLast;
  }
  store.db
    .prepare("INSERT INTO app_manifests(workspace, key, version, body, created_by, created_at, source) VALUES(?,?,?,?,?,?,?)")
    .run(workspace, m.key, body.version, JSON.stringify(body), user, Date.now(), source);
  return body;
}

// ── Apps ─────────────────────────────────────────────────────────────────────
const parseApp = (r: any): AppRecord => ({ ...r, settings: JSON.parse(r.settings) });
export function getApp(store: Store, id: string, workspace?: string): AppRecord | undefined {
  const r = store.db.prepare(`SELECT * FROM apps WHERE id=?${workspace ? " AND workspace=?" : ""}`).get(...(workspace ? [id, workspace] : [id]));
  return r ? parseApp(r) : undefined;
}
export const manifestOf = (store: Store, app: AppRecord) => getManifest(store, app.manifest_ws, app.manifest_key, app.manifest_version)!;
export function listApps(store: Store, workspace: string): AppRecord[] {
  return (store.db.prepare("SELECT * FROM apps WHERE workspace=? AND status<>'archived' ORDER BY created_at DESC").all(workspace) as any[]).map(parseApp);
}
export function appsWithStatus(store: Store, statuses: AppStatus[]): AppRecord[] {
  return (store.db.prepare(`SELECT * FROM apps WHERE status IN (${statuses.map(() => "?").join(",")})`).all(...statuses) as any[]).map(parseApp);
}
export function insertApp(store: Store, a: { workspace: string; ws: string; manifest: Manifest; name: string; settings: Record<string, unknown>; user: string }, now: number) {
  const id = randomUUID();
  store.db.prepare("INSERT INTO apps VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").run(id, a.workspace, a.ws, a.manifest.key, a.manifest.version, a.name, JSON.stringify(a.settings), "draft", null, a.user, now, now);
  return getApp(store, id)!;
}
export function updateApp(store: Store, id: string, set: { name?: string; settings?: Record<string, unknown>; status?: AppStatus }, now: number) {
  const cols: string[] = [],
    vals: (string | number)[] = [];
  const add = (col: string, v: string) => {
    cols.push(`${col}=?`);
    vals.push(v);
  };
  if (set.name !== undefined) add("name", set.name);
  if (set.settings !== undefined) add("settings", JSON.stringify(set.settings));
  if (set.status !== undefined) add("status", set.status);
  if (!cols.length) return;
  store.db.prepare(`UPDATE apps SET ${cols.join(", ")}, updated_at=? WHERE id=?`).run(...vals, now, id);
}
// Why the app's work is held (out of credit, Gmail disconnected), for people; null when all is well.
export function setHoldReason(store: Store, id: string, reason: string | null) {
  store.db.prepare("UPDATE apps SET hold_reason=? WHERE id=? AND COALESCE(hold_reason,'')<>COALESCE(?,'')").run(reason, id, reason);
}

// ── Rows ─────────────────────────────────────────────────────────────────────
export const scopeKey = (app: AppRecord, table: Table) => (table.scope === "workspace" ? `${app.workspace}:${app.manifest_ws}:${app.manifest_key}` : app.id);
const rowOf = (r: any): AppRow => ({ ...JSON.parse(r.data), id: r.id, created_at: r.created_at, updated_at: r.updated_at });
const uniqOf = (table: Table, data: Record<string, unknown>) => (table.unique && data[table.unique] != null ? String(data[table.unique]).toLowerCase() : null);

export function getRow(store: Store, id: string): (AppRow & { _app: string; _table: string }) | undefined {
  const r = store.db.prepare("SELECT * FROM app_rows WHERE id=?").get(id) as any;
  return r ? { ...rowOf(r), _app: r.app_id, _table: r.tbl } : undefined;
}
// Only rows this app may see: its own, or the shared rows of a workspace table.
export function rowFor(store: Store, app: AppRecord, manifest: Manifest, id: string): (AppRow & { _table: string }) | undefined {
  const r = getRow(store, id);
  if (!r) return undefined;
  const table = manifest.tables[r._table];
  if (!table) return undefined;
  const scoped = store.db.prepare("SELECT 1 FROM app_rows WHERE id=? AND scope_key=?").get(id, scopeKey(app, table));
  if (!scoped) return undefined;
  const { _app, ...row } = r;
  void _app;
  return row;
}

type Where = Record<string, unknown>;
function whereSql(where: Where) {
  const parts: string[] = [],
    vals: SQLInputValue[] = [];
  for (const [k, v] of Object.entries(where)) {
    if (v === null || v === undefined) {
      parts.push("json_extract(data, ?) IS NULL");
      vals.push(`$.${k}`);
    } else {
      parts.push("json_extract(data, ?) = ?");
      vals.push(`$.${k}`, typeof v === "boolean" ? (v ? 1 : 0) : typeof v === "number" ? v : String(v));
    }
  }
  return { sql: parts.length ? ` AND ${parts.join(" AND ")}` : "", vals };
}
export function listRows(
  store: Store,
  app: AppRecord,
  manifest: Manifest,
  table: string,
  opts: { where?: Where; filter?: SqlFilter; limit?: number; offset?: number; order?: string; desc?: boolean } = {},
): AppRow[] {
  const t = manifest.tables[table];
  const w = whereSql(opts.where ?? {});
  // A query step's filter, compiled to SQL (filter.ts).
  const sql = opts.filter ? `${w.sql} AND (${opts.filter.sql})` : w.sql;
  const vals = opts.filter ? [...w.vals, ...opts.filter.vals] : w.vals;
  const order = opts.order ? (["created_at", "updated_at"].includes(opts.order) ? opts.order : "json_extract(data, ?)") : "created_at";
  const orderVals = opts.order && !["created_at", "updated_at"].includes(opts.order) ? [`$.${opts.order}`] : [];
  const dir = opts.desc ? "DESC" : "ASC";
  // NULLs first going up (never checked = check first), last going down.
  const rows = store.db
    .prepare(`SELECT * FROM app_rows WHERE scope_key=? AND tbl=?${sql} ORDER BY ${order} IS ${opts.desc ? "NULL" : "NOT NULL"}, ${order} ${dir}, rowid ${dir} LIMIT ? OFFSET ?`)
    .all(scopeKey(app, t), table, ...vals, ...orderVals, ...orderVals, opts.limit ?? 500, opts.offset ?? 0);
  return (rows as any[]).map(rowOf);
}
export function countRows(store: Store, app: AppRecord, manifest: Manifest, table: string, where: Where = {}) {
  const t = manifest.tables[table];
  if (!t) throw new Error(`No table "${table}"`);
  const { sql, vals } = whereSql(where);
  return (store.db.prepare(`SELECT COUNT(*) AS n FROM app_rows WHERE scope_key=? AND tbl=?${sql}`).get(scopeKey(app, t), table, ...vals) as { n: number }).n;
}
export function countBy(store: Store, app: AppRecord, manifest: Manifest, table: string, field: string) {
  const t = manifest.tables[table];
  const rows = store.db
    .prepare("SELECT json_extract(data, ?) AS v, COUNT(*) AS n FROM app_rows WHERE scope_key=? AND tbl=? GROUP BY v")
    .all(`$.${field}`, scopeKey(app, t), table) as { v: unknown; n: number }[];
  return Object.fromEntries(rows.map((r) => [String(r.v ?? ""), r.n]));
}
export function insertRow(store: Store, app: AppRecord, manifest: Manifest, table: string, data: Record<string, unknown>, now: number, onConflict: "ignore" | "update" | "error" = "error") {
  const t = manifest.tables[table];
  if (!t) throw new Error(`No table "${table}"`);
  const uniq = uniqOf(t, data);
  const key = scopeKey(app, t);
  if (uniq !== null) {
    const existing = store.db.prepare("SELECT id FROM app_rows WHERE scope_key=? AND tbl=? AND uniq=?").get(key, table, uniq) as { id: string } | undefined;
    if (existing) {
      if (onConflict === "update") updateRow(store, manifest, existing.id, data, now);
      return { id: existing.id, inserted: false };
    }
  }
  if (t.max_rows && countRows(store, app, manifest, table) >= t.max_rows) throw Object.assign(new Error(`${t.label ?? table} is full (at most ${t.max_rows} rows)`), { status: 400, safe: true });
  const id = randomUUID();
  store.db.prepare("INSERT INTO app_rows VALUES(?,?,?,?,?,?,?,?,?)").run(id, app.id, app.workspace, table, key, uniq, JSON.stringify(data), now, now);
  return { id, inserted: true };
}
export function updateRow(store: Store, manifest: Manifest, id: string, set: Record<string, unknown>, now: number) {
  const r = store.db.prepare("SELECT tbl, data FROM app_rows WHERE id=?").get(id) as { tbl: string; data: string } | undefined;
  if (!r) return undefined;
  const t = manifest.tables[r.tbl];
  const data = { ...JSON.parse(r.data), ...set };
  store.db.prepare("UPDATE app_rows SET data=?, uniq=?, updated_at=? WHERE id=?").run(JSON.stringify(data), t ? uniqOf(t, data) : null, now, id);
  return { ...data, id };
}
export function deleteAppData(store: Store, appId: string) {
  store.db.prepare("DELETE FROM app_rows WHERE scope_key=?").run(appId);
}

// ── Events ───────────────────────────────────────────────────────────────────
export function logEvent(store: Store, appId: string, rowId: string | null, kind: string, detail: string, now: number) {
  store.db.prepare("INSERT INTO app_events(app_id,row_id,kind,detail,at) VALUES(?,?,?,?,?)").run(appId, rowId, kind.slice(0, 40), detail.slice(0, 500), now);
  // Keep the newest 5,000 events per app.
  store.db.prepare("DELETE FROM app_events WHERE app_id=? AND id <= (SELECT id FROM app_events WHERE app_id=? ORDER BY id DESC LIMIT 1 OFFSET 5000)").run(appId, appId);
}
export function listEvents(store: Store, appId: string, limit = 100) {
  return (store.db.prepare("SELECT row_id AS row, kind, detail, at FROM app_events WHERE app_id=? ORDER BY id DESC LIMIT ?").all(appId, limit) as any[]).map((e) => ({
    ...e,
    at: new Date(e.at).toISOString(),
  }));
}
export const countEvents = (store: Store, appId: string, kind: string) =>
  (store.db.prepare("SELECT COUNT(*) AS n FROM app_events WHERE app_id=? AND kind=?").get(appId, kind) as { n: number }).n;

// ── Quotas ───────────────────────────────────────────────────────────────────
export const periodOf = (ms: number, per: "day" | "hour") => new Date(ms).toISOString().slice(0, per === "day" ? 10 : 13);
// Claims one unit of this period's quota for `claim` (the action it is for). Node runs this
// synchronously, so two workflows can never both take the last unit. A claim already held counts.
export function claimQuota(store: Store, appId: string, name: string, period: string, claim: string, limit: number, now: number) {
  if (store.db.prepare("SELECT 1 FROM app_quota WHERE app_id=? AND name=? AND claim=?").get(appId, name, claim)) return true;
  const used = (store.db.prepare("SELECT COUNT(*) AS n FROM app_quota WHERE app_id=? AND name=? AND period=?").get(appId, name, period) as { n: number }).n;
  if (used >= limit) return false;
  store.db.prepare("INSERT INTO app_quota VALUES(?,?,?,?,?)").run(appId, name, period, claim, now);
  return true;
}
