import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import { checkManifest, fieldValue, ManifestError, objectValue, type Manifest } from "./manifest.js";
import { connectionsOfKind } from "./connectors.js";
import {
  appsReady,
  evalForApp,
  hookToken,
  runAppWorkflow,
  runInline,
  signalApp,
  startRowWorkflows,
  textForApp,
} from "./runtime.js";
import {
  countBy,
  countRows,
  getApp,
  getRow,
  insertApp,
  insertRow,
  latestManifest,
  listApps,
  listEvents,
  listManifests,
  listRows,
  manifestOf,
  rowFor,
  saveManifest,
  updateApp,
  type AppRecord,
  type AppRow,
} from "./store.js";

// ── Apps: what people and agents do with them ────────────────────────────────
// Every operation works from the app's manifest; there is no app-specific code here. Admins (who
// can configure) create and run apps, since an app acts as the workspace (sends its email, calls
// its tools); members can see them.

const fail = (status: number, message: string) => Object.assign(new Error(message), { status, safe: true });
const needEngine = () => {
  if (!appsReady()) throw fail(503, "Apps need the durable engine: set DBOS_SYSTEM_DATABASE_URL and restart OrbytLink.");
};

export function ownedApp(store: Store, workspace: string, id: string) {
  const app = getApp(store, id, workspace);
  if (!app || app.status === "archived") throw fail(404, "No such app");
  return { app, manifest: manifestOf(store, app) };
}
const tableOf = (manifest: Manifest, table: string) => {
  const t = manifest.tables[table];
  if (!t) throw fail(404, `This app has no table "${table}"`);
  return t;
};

// Settings checked against the manifest: field by field, then the manifest's rules.
function checkSettings(store: Store, workspace: string, manifest: Manifest, raw: unknown, draft: AppRecord) {
  const settings = objectValue(manifest.settings, raw ?? {}, "", (kind) => connectionsOfKind(store, workspace, kind).map((c) => c.id));
  const issues = (manifest.rules ?? []).filter((r) => !evalForApp({ ...draft, settings }, manifest, r.check)).map((r) => (r.path ? `${r.path}: ${r.message}` : r.message));
  if (issues.length) throw new ManifestError(issues);
  return settings;
}

export function describeApp(store: Store, app: AppRecord, manifest = manifestOf(store, app)) {
  const counts: Record<string, Record<string, number> | number> = {};
  for (const [name, t] of Object.entries(manifest.tables)) {
    if (t.scope === "workspace") continue;
    counts[name] = t.status ? countBy(store, app, manifest, name, t.status) : countRows(store, app, manifest, name);
  }
  const summary = Object.fromEntries(Object.entries(manifest.summary ?? {}).map(([k, e]) => [k, evalForApp(app, manifest, e)]));
  return {
    id: app.id,
    name: app.name,
    app: { key: manifest.key, name: manifest.name, version: manifest.version },
    status: app.status,
    settings: app.settings,
    holdReason: app.hold_reason,
    createdAt: new Date(app.created_at).toISOString(),
    counts,
    ...summary,
  };
}

export function catalog(store: Store, workspace: string) {
  return listManifests(store, workspace).map(({ builtIn, manifest: m }) => ({
    key: m.key,
    name: m.name,
    description: m.description,
    version: m.version,
    builtIn,
    settings: m.settings,
    tables: Object.fromEntries(Object.entries(m.tables).map(([n, t]) => [n, { label: t.label, fields: Object.fromEntries(Object.entries(t.fields).filter(([, f]) => f.input !== false)) }])),
    commands: Object.fromEntries(Object.entries(m.commands ?? {}).map(([n, c]) => [n, { table: c.table, label: c.label }])),
    workflows: Object.fromEntries(Object.entries(m.workflows).map(([n, w]) => [n, { label: w.label, trigger: w.trigger }])),
  }));
}

export function createAppFrom(store: Store, i: Identity, raw: { app?: unknown; name?: unknown; settings?: unknown }) {
  const key = String(raw.app ?? "");
  const found = latestManifest(store, i.workspace, key);
  if (!found) throw fail(400, `app: no app "${key}". Choose one of: ${listManifests(store, i.workspace).map((m) => m.manifest.key).join(", ")}`);
  const name = String(raw.name ?? "").trim();
  if (name.length < 2 || name.length > 80) throw new ManifestError(["name: 2 to 80 characters"]);
  const draft = { id: "", workspace: i.workspace, manifest_ws: found.ws, manifest_key: key, manifest_version: found.manifest.version, name, settings: {}, status: "draft", hold_reason: null, created_by: i.user, created_at: 0, updated_at: 0 } as AppRecord;
  const settings = checkSettings(store, i.workspace, found.manifest, raw.settings, draft);
  const app = insertApp(store, { workspace: i.workspace, ws: found.ws, manifest: found.manifest, name, settings, user: i.user }, Date.now());
  store.audit(i.workspace, i.user, "app.created", `${found.manifest.name} · ${name}`);
  return describeApp(store, app, found.manifest);
}

export function updateAppSettings(store: Store, i: Identity, id: string, raw: { name?: unknown; settings?: unknown }) {
  const { app, manifest } = ownedApp(store, i.workspace, id);
  const name = raw.name === undefined ? app.name : String(raw.name).trim();
  if (name.length < 2 || name.length > 80) throw new ManifestError(["name: 2 to 80 characters"]);
  // Workflows already running pick the change up the next time they reload.
  const settings = raw.settings === undefined ? app.settings : checkSettings(store, i.workspace, manifest, raw.settings, app);
  updateApp(store, app.id, { name, settings }, Date.now());
  store.audit(i.workspace, i.user, "app.updated", name);
  return describeApp(store, getApp(store, app.id)!, manifest);
}

export async function addRows(store: Store, i: Identity, id: string, table: string, raw: unknown) {
  const { app, manifest } = ownedApp(store, i.workspace, id);
  const t = tableOf(manifest, table);
  if (!Array.isArray(raw) || !raw.length) throw new ManifestError(["rows: a list of 1 to 1000 rows"]);
  if (raw.length > 1000) throw new ManifestError(["rows: at most 1000 at a time"]);
  const values = raw.map((r, n) => objectValue(t.fields, r, String(n), (kind) => connectionsOfKind(store, i.workspace, kind).map((c) => c.id), true));
  if (app.status === "active") needEngine();
  const added: AppRow[] = [];
  const skipped: { [k: string]: string }[] = [];
  const label = t.unique ?? "row";
  const now = Date.now();
  store.transaction(() => {
    for (const data of values) {
      const shown = String(data[label] ?? "");
      const skip = (t.skip ?? []).find((s) => evalForApp(app, manifest, s.when, { row: data }));
      if (skip) {
        skipped.push({ [label]: shown, reason: textForApp(app, manifest, skip.reason, { row: data }) });
        continue;
      }
      const r = insertRow(store, app, manifest, table, data, now, "ignore");
      if (r.inserted) added.push(rowFor(store, app, manifest, r.id)!);
      else skipped.push({ [label]: shown, reason: t.unique_message ?? "already there" });
    }
  });
  const warnings = (t.warnings ?? [])
    .map((w) => {
      const value = w.value !== undefined ? evalForApp(app, manifest, w.value, { rows: added }) : null;
      return evalForApp(app, manifest, w.when, { rows: added, value }) ? textForApp(app, manifest, w.message, { rows: added, value }) : null;
    })
    .filter(Boolean);
  if (app.status === "active") await startRowWorkflows(app, manifest, table, added);
  store.audit(i.workspace, i.user, "app.rows", `${app.name} · ${table} · ${added.length} added`);
  return { added: added.length, ids: added.map((r) => r.id), skipped, ...(warnings.length ? { warning: warnings.join(" ") } : {}) };
}

export async function startApp(store: Store, i: Identity, id: string) {
  const { app, manifest } = ownedApp(store, i.workspace, id);
  needEngine();
  if (app.status === "active") return describeApp(store, app, manifest);
  // Settings may name a connection that was removed since: check them again.
  checkSettings(store, i.workspace, manifest, app.settings, app);
  const issues = (manifest.start_rules ?? []).filter((r) => !evalForApp(app, manifest, r.check)).map((r) => r.message);
  if (issues.length) throw fail(400, issues.join("; "));
  const wasPaused = app.status === "paused";
  updateApp(store, app.id, { status: "active" }, Date.now());
  const live = getApp(store, app.id)!;
  // Rows waiting for their workflow start now (a running one is never started twice).
  for (const [, wf] of Object.entries(manifest.workflows)) {
    const tr = wf.trigger;
    if ("insert" in tr) await startRowWorkflows(live, manifest, tr.insert, listRows(store, live, manifest, tr.insert, { limit: 1_000_000 }));
  }
  if (wasPaused) await signalApp(app.id, "resume");
  store.audit(i.workspace, i.user, wasPaused ? "app.resumed" : "app.started", app.name);
  return describeApp(store, live, manifest);
}
export function pauseApp(store: Store, i: Identity, id: string) {
  const { app, manifest } = ownedApp(store, i.workspace, id);
  if (app.status !== "active") throw fail(409, "Only a running app can be paused");
  updateApp(store, app.id, { status: "paused" }, Date.now());
  store.audit(i.workspace, i.user, "app.paused", app.name);
  return describeApp(store, getApp(store, app.id)!, manifest);
}
export async function archiveApp(store: Store, i: Identity, id: string) {
  const { app } = ownedApp(store, i.workspace, id);
  if (app.status === "active" || app.status === "paused") needEngine();
  updateApp(store, app.id, { status: "archived" }, Date.now());
  if (appsReady()) await signalApp(app.id, "archived");
  store.audit(i.workspace, i.user, "app.archived", app.name);
  return { ok: true };
}

export function appRows(store: Store, i: Identity, id: string, table: string, opts: { limit?: number; where?: Record<string, unknown> } = {}) {
  const { app, manifest } = ownedApp(store, i.workspace, id);
  tableOf(manifest, table);
  return listRows(store, app, manifest, table, { where: opts.where, limit: Math.min(1000, Math.max(1, opts.limit ?? 500)) });
}
export function appDetail(store: Store, i: Identity, id: string) {
  const { app, manifest } = ownedApp(store, i.workspace, id);
  const tables = Object.fromEntries(
    Object.entries(manifest.tables)
      .filter(([, t]) => t.scope !== "workspace")
      .map(([n]) => [n, listRows(store, app, manifest, n, { limit: 500 })]),
  );
  return {
    ...describeApp(store, app, manifest),
    tables,
    events: listEvents(store, app.id),
    hooks: Object.entries(manifest.workflows)
      .filter(([, w]) => "webhook" in w.trigger)
      .map(([n]) => ({ workflow: n, path: `/hooks/${app.id}/${n}/${hookToken(app.id, n)}` })),
  };
}

export async function runCommand(store: Store, i: Identity, id: string, rowId: string, command: string) {
  const { app, manifest } = ownedApp(store, i.workspace, id);
  const c = manifest.commands?.[command];
  if (!c) throw fail(404, `This app has no command "${command}"`);
  const row = rowFor(store, app, manifest, rowId);
  if (!row || row._table !== c.table) throw fail(404, "No such row in this app");
  const { _table, ...plain } = row;
  void _table;
  const result = await runInline(app, manifest, c.steps, { row: plain });
  store.audit(i.workspace, i.user, "app.command", `${app.name} · ${command}`);
  return { result };
}

export async function runManual(store: Store, i: Identity, id: string, workflow: string, input: unknown) {
  const { app, manifest } = ownedApp(store, i.workspace, id);
  const wf = manifest.workflows[workflow];
  if (!wf || !("manual" in wf.trigger || "every" in wf.trigger)) throw fail(404, `This app has no workflow "${workflow}" to run by hand`);
  needEngine();
  const values = "manual" in wf.trigger && wf.trigger.inputs ? objectValue(wf.trigger.inputs, input ?? {}, "input") : (input ?? null);
  store.audit(i.workspace, i.user, "app.run", `${app.name} · ${workflow}`);
  // Most runs are quick; a long one carries on after this answers.
  const run = runAppWorkflow(app.id, workflow, values, true);
  const timeout = new Promise<undefined>((r) => setTimeout(() => r(undefined), 25_000).unref());
  const done = await Promise.race([run, timeout]);
  return done ? { status: "finished", result: done.result } : { status: "running" };
}

export async function runWebhook(store: Store, appId: string, workflow: string, body: unknown) {
  const app = getApp(store, appId);
  if (!app || app.status !== "active") throw fail(404, "No such hook");
  const wf = manifestOf(store, app).workflows[workflow];
  if (!wf || !("webhook" in wf.trigger)) throw fail(404, "No such hook");
  needEngine();
  const { id } = await runAppWorkflow(app.id, workflow, body ?? null, false);
  return { ok: true, run: id };
}

export function saveAppManifest(store: Store, i: Identity, raw: unknown) {
  const m = checkManifest(raw);
  const saved = saveManifest(store, i.workspace, i.user, m);
  store.audit(i.workspace, i.user, "app.manifest", `${saved.key} v${saved.version}`);
  return { key: saved.key, name: saved.name, version: saved.version };
}

// What an app's page shows, from its views: values are computed here, the page only draws them.
export function appViews(store: Store, i: Identity, id: string) {
  const { app, manifest } = ownedApp(store, i.workspace, id);
  const views = manifest.views.map((v) => {
    if (v.type === "stats") {
      const counts = v.table && v.by ? countBy(store, app, manifest, v.table, v.by) : {};
      return {
        type: "stats",
        label: v.label ?? null,
        items: [
          ...(v.table ? [{ label: "Total", value: countRows(store, app, manifest, v.table) }] : []),
          ...Object.entries(counts).map(([k, n]) => ({ label: k || "(none)", value: n })),
          ...(v.items ?? []).map((it) => ({ label: it.label, value: evalForApp(app, manifest, it.value) })),
        ],
      };
    }
    if (v.type === "table") {
      const t = manifest.tables[v.table];
      const rows = listRows(store, app, manifest, v.table, { limit: v.limit ?? 100, desc: true, order: "created_at" });
      return {
        type: "table",
        table: v.table,
        label: v.label ?? t.label ?? v.table,
        columns: v.columns.map((c) => c.label),
        rows: rows.map((r) => ({
          id: r.id,
          cells: v.columns.map((c) => {
            const value = c.field ? r[c.field] : evalForApp(app, manifest, c.value, { row: r });
            return value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
          }),
        })),
        commands: (v.commands ?? []).map((n) => ({ name: n, label: manifest.commands![n].label })),
        add: v.add ? Object.entries(t.fields).filter(([, f]) => f.input !== false && f.type !== "map" && f.type !== "json").map(([n, f]) => ({ name: n, label: f.label ?? n, type: f.type, required: !!f.required })) : null,
      };
    }
    return { type: "log", label: v.label ?? "Activity", events: listEvents(store, app.id, v.limit ?? 50) };
  });
  return { app: describeApp(store, app, manifest), views };
}

// ── Public links ─────────────────────────────────────────────────────────────
export function linkTarget(store: Store, t: { app: string; row: string; link: string }) {
  const app = getApp(store, t.app);
  if (!app) return undefined;
  const manifest = manifestOf(store, app);
  const link = manifest.links?.[t.link];
  const row = link && getRow(store, t.row);
  if (!link || !row || row._app !== app.id || row._table !== link.table) return undefined;
  const { _app, _table, ...plain } = row;
  void _app;
  void _table;
  return { app, manifest, link, row: plain };
}
export const linkDone = (x: NonNullable<ReturnType<typeof linkTarget>>) => !!x.link.done_when && !!evalForApp(x.app, x.manifest, x.link.done_when, { row: x.row });
export const linkText = (x: NonNullable<ReturnType<typeof linkTarget>>, tpl: string) => textForApp(x.app, x.manifest, tpl, { row: x.row });
export async function followLink(x: NonNullable<ReturnType<typeof linkTarget>>) {
  await runInline(x.app, x.manifest, x.link.steps, { row: x.row });
}
export { fieldValue, listApps };
