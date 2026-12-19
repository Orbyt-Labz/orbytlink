import { z } from "zod";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import { viewerFor } from "../library.js";
import { getFunction, saveFunction } from "../functions.js";
import { parse } from "./expr.js";
import { checkManifest, type Manifest } from "./manifest.js";
import { latestManifest, saveManifest, TEMPLATES } from "./store.js";

// ── Sharing an app between workspaces ────────────────────────────────────────
// An app is a file: its manifest, and the functions it calls. Sharing gives another workspace (or
// a person, for whichever workspace they run) the right to copy that file. The copy is theirs:
// they create apps from it with their own settings and connections, their schedules run there,
// and every run is paid from their workspace's credit. Nothing running is ever shared, so a
// workspace can't start work, or spend, in another.
//
// Inside one workspace there is nothing to share: every app is the workspace's, and everything
// it does is charged to the workspace.
//
//   app_shares  who may copy a workspace's manifest: user:<email> or org:<workspace id>
//   app_manifests.source  for a copy, where it came from: <workspace>/<key>@<version>

const fail = (status: number, message: string) => Object.assign(new Error(message), { status, safe: true });

// The functions an app calls by name: `function` actions whose name is a fixed text.
export function functionsOf(m: Manifest): { names: string[]; dynamic: boolean } {
  const names = new Set<string>();
  let dynamic = false;
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (o.action === "function" && o.args && typeof o.args === "object") {
      const src = (o.args as Record<string, unknown>).name;
      let ast;
      try {
        ast = typeof src === "string" ? parse(src) : undefined;
      } catch {
        ast = undefined;
      }
      if (ast?.t === "lit" && typeof ast.v === "string") names.add(ast.v);
      else dynamic = true;
    }
    Object.values(o).forEach(walk);
  };
  walk([m.workflows, m.routines, m.commands, m.links]);
  return { names: [...names].sort(), dynamic };
}

const shareSchema = z.object({
  key: z.string().min(1),
  people: z.array(z.string().trim().toLowerCase().email().max(200)).max(200).default([]),
  orgs: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  stop: z.boolean().default(false),
});
const principals = (store: Store, ws: string, key: string) =>
  (store.db.prepare("SELECT principal FROM app_shares WHERE workspace=? AND key=? ORDER BY principal").all(ws, key) as { principal: string }[]).map((r) => r.principal);
const describeShares = (list: string[]) => ({
  people: list.filter((p) => p.startsWith("user:")).map((p) => p.slice(5)),
  orgs: list.filter((p) => p.startsWith("org:")).map((p) => p.slice(4)),
});

// Shares this workspace's app (its newest version, now and as it changes) with people and
// organizations, or stops sharing it with them (stop, or with no one named: everyone).
export function shareApp(store: Store, i: Identity, raw: unknown) {
  const data = shareSchema.parse(raw);
  if (TEMPLATES.some((t) => t.key === data.key)) throw fail(400, `${data.key} is built in: every workspace has it already`);
  const own = latestManifest(store, i.workspace, data.key);
  if (!own || own.ws !== i.workspace) throw fail(404, `This workspace has no app "${data.key}" of its own to share`);
  const named = [...data.people.map((p) => `user:${p}`), ...data.orgs.map((o) => `org:${o}`)];
  if (data.stop) {
    if (named.length) {
      const del = store.db.prepare("DELETE FROM app_shares WHERE workspace=? AND key=? AND principal=?");
      for (const p of named) del.run(i.workspace, data.key, p);
    } else store.db.prepare("DELETE FROM app_shares WHERE workspace=? AND key=?").run(i.workspace, data.key);
    store.audit(i.workspace, i.user, "app.unshared", `${data.key}${named.length ? ` · ${named.join(", ")}` : ""}`);
    return { key: data.key, sharedWith: describeShares(principals(store, i.workspace, data.key)) };
  }
  if (!named.length) throw fail(400, "Name people (emails) or organizations to share with");
  // An app can go to organizations its sharer belongs to, never pushed into others.
  const mine = viewerFor(store, i).orgs;
  const foreign = data.orgs.filter((o) => !mine.includes(o));
  if (foreign.length) throw fail(403, `You can only share with organizations you belong to (not ${foreign.join(", ")})`);
  if (data.orgs.includes(i.workspace)) throw fail(400, "This app is already this workspace's");
  const { names, dynamic } = functionsOf(own.manifest);
  const missing = names.filter((n) => !getFunction(store, i.workspace, n));
  if (missing.length) throw fail(400, `It calls functions this workspace doesn't have: ${missing.join(", ")}. Save them first`);
  const add = store.db.prepare("INSERT OR IGNORE INTO app_shares VALUES(?,?,?,?,?)");
  for (const p of named) add.run(i.workspace, data.key, p, i.user, Date.now());
  store.audit(i.workspace, i.user, "app.shared", `${data.key} · ${named.join(", ")}`);
  return {
    key: data.key,
    from: `${i.workspace}/${data.key}`,
    sharedWith: describeShares(principals(store, i.workspace, data.key)),
    functions: names,
    ...(dynamic ? { note: "It chooses some functions by name at run time; those aren't copied with it" } : {}),
  };
}

type SharedRow = { workspace: string; key: string; shared_by: string; shared_at: number };
// The apps others shared with this person, or with an organization they belong to.
function visibleShares(store: Store, i: Identity): SharedRow[] {
  const v = viewerFor(store, i);
  const ps = [`user:${v.user}`, ...v.orgs.map((o) => `org:${o}`)];
  return store.db
    .prepare(
      `SELECT workspace, key, MIN(shared_by) AS shared_by, MIN(shared_at) AS shared_at FROM app_shares
       WHERE principal IN (${ps.map(() => "?").join(",")}) AND workspace<>? GROUP BY workspace, key ORDER BY MIN(shared_at) DESC`,
    )
    .all(...ps, i.workspace) as SharedRow[];
}
const sourceOf = (store: Store, ws: string, key: string) =>
  (store.db.prepare("SELECT source FROM app_manifests WHERE workspace=? AND key=? ORDER BY version DESC LIMIT 1").get(ws, key) as { source: string | null } | undefined)?.source ?? null;
// The copy this workspace made of a shared app, if any: the key it is under and its source version.
function copyOf(store: Store, workspace: string, from: string) {
  const r = store.db
    .prepare("SELECT key, source FROM app_manifests WHERE workspace=? AND source LIKE ? ESCAPE '\\' ORDER BY version DESC LIMIT 1")
    .get(workspace, `${from.replace(/[\\%_]/g, (c) => `\\${c}`)}@%`) as { key: string; source: string } | undefined;
  return r ? { key: r.key, version: Number(r.source.split("@").pop()) } : undefined;
}

export function sharedWithMe(store: Store, i: Identity) {
  return visibleShares(store, i).flatMap((s) => {
    const m = latestManifest(store, s.workspace, s.key);
    if (!m || m.ws !== s.workspace) return [];
    const from = `${s.workspace}/${s.key}`;
    const copy = copyOf(store, i.workspace, from);
    return [
      {
        from,
        name: m.manifest.name,
        description: m.manifest.description,
        version: m.manifest.version,
        sharedBy: s.shared_by,
        functions: functionsOf(m.manifest).names,
        installed: copy ? { key: copy.key, version: copy.version, updateAvailable: copy.version < m.manifest.version } : null,
      },
    ];
  });
}

const installSchema = z.object({
  from: z.string().regex(/^[^/\s]+\/[^/\s]+$/, "from: <workspace>/<key>, as orbytlink__apps lists it"),
  as: z.string().optional(),
  replaceFunctions: z.boolean().default(false),
});
// Copies a shared app into this workspace: its manifest (a new version if it was copied before)
// and the functions it calls. Apps are then made from it as from any other.
export async function installApp(store: Store, i: Identity, raw: unknown) {
  const data = installSchema.parse(raw);
  const [ws, key] = data.from.split("/");
  if (ws === i.workspace) throw fail(400, "That app is already this workspace's");
  const share = visibleShares(store, i).find((s) => s.workspace === ws && s.key === key);
  if (!share) throw fail(404, "No app was shared with you under that name");
  const src = latestManifest(store, ws, key);
  if (!src || src.ws !== ws) throw fail(404, "That app isn't there any more");
  const prior = copyOf(store, i.workspace, data.from);
  const target = data.as ?? prior?.key ?? key;
  // The key may already be taken here by an app of this workspace's own or from elsewhere.
  const here = latestManifest(store, i.workspace, target);
  if (here && here.ws === i.workspace) {
    const s = sourceOf(store, i.workspace, target);
    if (!s || !s.startsWith(`${data.from}@`)) throw fail(409, `This workspace already has an app "${target}" of its own (or changed its copy since installing it). Install it under another key with as`);
  }
  const manifest = checkManifest({ ...src.manifest, key: target });
  // Functions it calls, copied alongside; one this workspace has with other code isn't replaced
  // unless asked, since its own apps may depend on it.
  const { names, dynamic } = functionsOf(src.manifest);
  const fns = names.map((n) => ({ name: n, theirs: getFunction(store, ws, n), ours: getFunction(store, i.workspace, n) }));
  const gone = fns.filter((f) => !f.theirs).map((f) => f.name);
  if (gone.length) throw fail(409, `The shared app calls functions its workspace removed: ${gone.join(", ")}`);
  const clash = fns.filter((f) => f.ours && f.ours.code !== f.theirs!.code).map((f) => f.name);
  if (clash.length && !data.replaceFunctions)
    throw fail(409, `This workspace has its own functions named ${clash.join(", ")} with other code. Install with replaceFunctions to use the shared ones (a new version; the old one stays in history)`);
  for (const f of fns) if (!f.ours || f.ours.code !== f.theirs!.code) await saveFunction(store, i, { name: f.name, description: f.theirs!.description, code: f.theirs!.code, inputSchema: f.theirs!.input_schema });
  const saved = saveManifest(store, i.workspace, i.user, manifest, `${data.from}@${src.manifest.version}`);
  store.audit(i.workspace, i.user, "app.installed", `${data.from} v${src.manifest.version} as ${saved.key} v${saved.version}`);
  return {
    key: saved.key,
    name: saved.name,
    version: saved.version,
    functions: names,
    ...(dynamic ? { note: "It chooses some functions by name at run time; save those here yourself" } : {}),
    next: "Create an app from it with orbytlink__create_app: its settings, connections and schedules are this workspace's, and it runs on this workspace's credit",
  };
}
