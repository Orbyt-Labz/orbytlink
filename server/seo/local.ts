// Local SEO: where a business shows up on Google Maps across its area. Local results depend on
// where the searcher stands, so one search says little: a grid does it right. Points are laid out
// around the business (3×3, 5×5 or 7×7, a set distance apart), the same keyword is searched on Maps
// from each, and the business's place in each answer is recorded: a heat map of its local reach.
//
// Steps: find the business on Maps (find_business: name and area → listings with their Maps ids
// and coordinates), save a grid for a keyword (create_grid), then scan it (scan_grid, or weekly).
// Each point is one Maps search on the workspace's SEO data source, so a 5×5 scan is 25 searches.
import { mayUse, requirePlan } from "../limits.js";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import type { ServiceAdapters } from "../adapters.js";
import { DAY } from "./base.js";
import { dfs, fail, instantPrice, items, needCredit, num, source, type Ctx } from "./dfs.js";
import { getProject } from "./service.js";

export const MAPS_PATH = "/v3/serp/google/maps/live/advanced";
export const GRID_SIZES = [3, 5, 7];
const DEPTH = 20;
const MISSING = DEPTH + 1; // a point where the business isn't in the top 20 counts as 21 in the average
const KM_PER_LAT = 110.574;
const kmPerLng = (lat: number) => 111.32 * Math.cos((lat * Math.PI) / 180);
const now = () => Date.now();
const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const r1 = (v: number) => Math.round(v * 10) / 10;

export function initLocalTables(store: Store) {
  store.db.exec(`
CREATE TABLE IF NOT EXISTS seo_local_grids(id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, project_id INTEGER NOT NULL, keyword TEXT NOT NULL,
  business TEXT NOT NULL, cid TEXT, place_id TEXT, address TEXT, lat REAL NOT NULL, lng REAL NOT NULL, size INTEGER NOT NULL DEFAULT 5, spacing_km REAL NOT NULL DEFAULT 1,
  schedule TEXT NOT NULL DEFAULT 'off', next_at INTEGER, schedule_user TEXT, schedule_error TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, deleted_at INTEGER);
CREATE INDEX IF NOT EXISTS seo_local_grids_project ON seo_local_grids(project_id, deleted_at);
CREATE TABLE IF NOT EXISTS seo_local_scans(id INTEGER PRIMARY KEY AUTOINCREMENT, grid_id INTEGER NOT NULL, workspace TEXT NOT NULL, status TEXT NOT NULL,
  points TEXT NOT NULL DEFAULT '[]', avg_rank REAL, found INTEGER, top3 INTEGER, total INTEGER NOT NULL, competitors TEXT NOT NULL DEFAULT '[]', cost REAL NOT NULL DEFAULT 0,
  error TEXT, user TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER);
CREATE INDEX IF NOT EXISTS seo_local_scans_grid ON seo_local_scans(grid_id, started_at);`);
}

// ── Grid geometry ────────────────────────────────────────────────────────────
export function gridPoints(lat: number, lng: number, size: number, km: number) {
  const mid = (size - 1) / 2;
  return Array.from({ length: size * size }, (_, i) => {
    const row = Math.floor(i / size),
      col = i % size;
    return { row, col, lat: +(lat + ((mid - row) * km) / KM_PER_LAT).toFixed(7), lng: +(lng + ((col - mid) * km) / kmPerLng(lat)).toFixed(7) };
  });
}
// A zoom where every point's map reaches back to the grid's center (as open-seo derives it).
export function gridZoom(size: number, km: number, lat: number) {
  const edge = Math.max(0.1, ((size - 1) / 2) * km);
  return Math.min(18, Math.max(4, Math.floor(Math.log2((24045 * Math.max(Math.abs(Math.cos((lat * Math.PI) / 180)), 0.01)) / edge))));
}

// Maps results: the paid listings carry no rank; the rest are counted in order.
type Listing = { rank: number | null; title: string; cid: string | null; place_id: string | null; address: string; rating: number | null; reviews: number | null; category: string; lat: number | null; lng: number | null; paid: boolean };
function listings(result: any[]): Listing[] {
  return items(result)
    .filter((it: any) => it && /maps_search|maps_paid_item|local_pack/.test(String(it.type ?? "maps_search")))
    .map((it: any) => {
      const paid = it.type === "maps_paid_item";
      return {
        rank: paid ? null : (num(it.rank_group) ?? num(it.rank_absolute)),
        title: str(it.title, 200),
        cid: it.cid ? String(it.cid) : null,
        place_id: it.place_id ? String(it.place_id) : null,
        address: str(it.address, 300),
        rating: num(it.rating?.value),
        reviews: num(it.rating?.votes_count),
        category: str(it.category, 100),
        lat: num(it.latitude),
        lng: num(it.longitude),
        paid,
      };
    });
}
type Target = { business: string; cid: string | null; place_id: string | null };
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function isTarget(l: Listing, t: Target) {
  if (t.cid && l.cid) return l.cid === t.cid;
  if (t.place_id && l.place_id) return l.place_id === t.place_id;
  return !!t.business && norm(l.title).includes(norm(t.business));
}

// ── Finding the business ─────────────────────────────────────────────────────
export async function findBusiness(ctx: Ctx, projectId: unknown, input: Record<string, unknown>) {
  const p = getProject(ctx.store, ctx.identity.workspace, projectId);
  const query = str(input.business ?? input.keyword, 200);
  if (!query) throw fail("Give the business name, with its town if it's a common name.", 400);
  const r = await dfs(ctx, MAPS_PATH, [{ keyword: query, location_code: p.location_code, language_code: p.language_code, depth: 10 }], { cacheFor: 7 * DAY });
  const found = listings(r.result)
    .filter((l) => !l.paid && l.lat != null && l.lng != null)
    .slice(0, 10);
  return { query, businesses: found, cost: r.cost };
}

// ── Grids ────────────────────────────────────────────────────────────────────
const gridOf = (r: any) => (r ? { ...r } : r);
function getGrid(store: Store, w: string, id: unknown) {
  const g = store.db.prepare("SELECT * FROM seo_local_grids WHERE id=? AND workspace=? AND deleted_at IS NULL").get(Number(id) || 0, w) as any;
  if (!g) throw fail("That local grid doesn't exist (or was deleted).", 404);
  return gridOf(g);
}
export function scanEstimate(store: Store, w: string, size: number) {
  const each = source(store, w).via === "instant" ? (instantPrice(store, MAPS_PATH) ?? 0.002) : 0.002;
  return Math.round(size * size * each * 10000) / 10000;
}

export function createGrid(store: Store, i: Identity, projectId: unknown, input: Record<string, unknown>) {
  const w = i.workspace;
  const p = getProject(store, w, projectId);
  const keyword = str(input.keyword, 200);
  const business = str(input.business, 200);
  const lat = Number(input.lat ?? input.latitude),
    lng = Number(input.lng ?? input.longitude);
  if (!keyword) throw fail("Give the keyword to search on Maps, e.g. \"dentist\" or \"coffee shop near me\".", 400);
  if (!business) throw fail("Give the business name (find it first with find_business).", 400);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw fail("Give the business's latitude and longitude (find_business returns them).", 400);
  const size = GRID_SIZES.includes(Number(input.size)) ? Number(input.size) : 5;
  const km = Math.max(0.2, Math.min(10, Number(input.spacing_km) || 1));
  const count = (store.db.prepare("SELECT count(*) n FROM seo_local_grids WHERE project_id=? AND deleted_at IS NULL").get(p.id) as any).n;
  if (count >= 25) throw fail("A project holds up to 25 local grids. Delete one first.", 400);
  const id = Number(
    store.db
      .prepare("INSERT INTO seo_local_grids(workspace,project_id,keyword,business,cid,place_id,address,lat,lng,size,spacing_km,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(w, p.id, keyword, business, str(input.cid, 64) || null, str(input.place_id, 256) || null, str(input.address, 300) || null, lat, lng, size, km, i.user, now()).lastInsertRowid,
  );
  return localGrid(store, w, id);
}

export function updateGrid(store: Store, i: Identity, id: unknown, input: Record<string, unknown>) {
  const g = getGrid(store, i.workspace, id);
  const set: Record<string, unknown> = {};
  if (input.keyword !== undefined) set.keyword = str(input.keyword, 200) || g.keyword;
  if (input.size !== undefined && GRID_SIZES.includes(Number(input.size))) set.size = Number(input.size);
  if (input.spacing_km !== undefined) set.spacing_km = Math.max(0.2, Math.min(10, Number(input.spacing_km) || g.spacing_km));
  if (input.schedule !== undefined) {
    const s = str(input.schedule);
    if (!["off", "weekly"].includes(s)) throw fail("schedule is off or weekly.", 400);
    if (s !== "off" && s !== g.schedule) requirePlan(store, i.workspace, "seo.schedules");
    set.schedule = s;
    set.next_at = s === "off" ? null : now() + 60_000;
    set.schedule_user = i.user;
    set.schedule_error = null;
  }
  const keys = Object.keys(set);
  if (keys.length) store.db.prepare(`UPDATE seo_local_grids SET ${keys.map((k) => `${k}=?`).join(",")} WHERE id=?`).run(...(Object.values(set) as any[]), g.id);
  return localGrid(store, i.workspace, g.id);
}
export function deleteGrid(store: Store, w: string, id: unknown) {
  const g = getGrid(store, w, id);
  store.db.prepare("UPDATE seo_local_grids SET deleted_at=?, schedule='off' WHERE id=?").run(now(), g.id);
  return { deleted: g.id };
}

const scanOf = (s: any) => (s ? { ...s, points: JSON.parse(s.points || "[]"), competitors: JSON.parse(s.competitors || "[]") } : null);
export function localGrids(store: Store, w: string, projectId: unknown) {
  const p = getProject(store, w, projectId);
  const grids = store.db.prepare("SELECT * FROM seo_local_grids WHERE project_id=? AND deleted_at IS NULL ORDER BY id DESC").all(p.id) as any[];
  const last = store.db.prepare("SELECT id, status, avg_rank, found, top3, total, cost, started_at, finished_at, error FROM seo_local_scans WHERE grid_id=? ORDER BY id DESC LIMIT 2");
  return {
    grids: grids.map((g) => {
      const [latest, before] = last.all(g.id) as any[];
      return { ...g, latest: latest ?? null, previous: before ?? null, estimate: scanEstimate(store, w, g.size) };
    }),
  };
}
export function localGrid(store: Store, w: string, id: unknown, input: { scan?: unknown } = {}) {
  const g = getGrid(store, w, id);
  const scan = input.scan
    ? store.db.prepare("SELECT * FROM seo_local_scans WHERE id=? AND grid_id=?").get(Number(input.scan) || 0, g.id)
    : store.db.prepare("SELECT * FROM seo_local_scans WHERE grid_id=? ORDER BY id DESC LIMIT 1").get(g.id);
  const history = store.db.prepare("SELECT id, status, avg_rank, found, top3, total, cost, started_at FROM seo_local_scans WHERE grid_id=? ORDER BY id DESC LIMIT 26").all(g.id);
  return { grid: { ...g, estimate: scanEstimate(store, w, g.size), zoom: gridZoom(g.size, g.spacing_km, g.lat), points: gridPoints(g.lat, g.lng, g.size, g.spacing_km) }, scan: scanOf(scan), history };
}

// ── Scanning ─────────────────────────────────────────────────────────────────
const scanning = new Set<number>();
export function scanGrid(ctx: Ctx, id: unknown) {
  const { store, identity } = ctx;
  const g = getGrid(store, identity.workspace, id);
  const busy = store.db.prepare("SELECT id FROM seo_local_scans WHERE grid_id=? AND status='running'").get(g.id) as any;
  if (busy) return localGrid(store, identity.workspace, g.id);
  const src = source(store, identity.workspace);
  if (src.via === "none") throw fail(src.hint, 412);
  needCredit(store, identity.workspace, scanEstimate(store, identity.workspace, g.size), `a ${g.size}×${g.size} scan`);
  const total = g.size * g.size;
  const scan = Number(store.db.prepare("INSERT INTO seo_local_scans(grid_id,workspace,status,total,user,started_at) VALUES(?,?,?,?,?,?)").run(g.id, identity.workspace, "running", total, identity.user, now()).lastInsertRowid);
  void runScan(ctx, g, scan);
  return localGrid(store, identity.workspace, g.id);
}

type PointResult = { row: number; col: number; lat: number; lng: number; rank: number | null; top: string[]; error?: string };
async function runScan(ctx: Ctx, g: any, scanId: number) {
  const { store } = ctx;
  if (scanning.has(scanId)) return;
  scanning.add(scanId);
  const points = gridPoints(g.lat, g.lng, g.size, g.spacing_km);
  const zoom = gridZoom(g.size, g.spacing_km, g.lat);
  const p = store.db.prepare("SELECT language_code FROM seo_projects WHERE id=?").get(g.project_id) as any;
  const target: Target = { business: g.business, cid: g.cid, place_id: g.place_id };
  const results: PointResult[] = [];
  const seen = new Map<string, { title: string; ranks: number[] }>();
  let cost = 0,
    k = 0,
    stop = "";
  const save = (status: string, error?: string) => {
    const ranked = results.filter((r) => !r.error);
    const found = ranked.filter((r) => r.rank != null).length;
    const top3 = ranked.filter((r) => r.rank != null && r.rank <= 3).length;
    const avg = ranked.length ? r1(ranked.reduce((s, r) => s + (r.rank ?? MISSING), 0) / ranked.length) : null;
    // Who else shows up most across the grid, and how high.
    const competitors = [...seen.values()]
      .map((c) => ({ title: c.title, points: c.ranks.length, avg: r1(c.ranks.reduce((a, b) => a + b, 0) / c.ranks.length), top3: c.ranks.filter((x) => x <= 3).length }))
      .sort((a, b) => b.top3 - a.top3 || b.points - a.points || a.avg - b.avg)
      .slice(0, 10);
    store.db
      .prepare("UPDATE seo_local_scans SET status=?, points=?, avg_rank=?, found=?, top3=?, competitors=?, cost=?, error=?, finished_at=? WHERE id=?")
      .run(status, JSON.stringify(results.sort((a, b) => a.row - b.row || a.col - b.col)), avg, found, top3, JSON.stringify(competitors), Math.round(cost * 10000) / 10000, error ?? null, status === "running" ? null : now(), scanId);
  };
  try {
    await Promise.all(
      Array.from({ length: 5 }, async () => {
        while (k < points.length && !stop) {
          const pt = points[k++];
          try {
            const r = await dfs(ctx, MAPS_PATH, [{ keyword: g.keyword, location_coordinate: `${pt.lat},${pt.lng},${zoom}z`, language_code: p?.language_code || "en", device: "mobile", os: "android", depth: DEPTH }], { cacheFor: 0 });
            cost += r.cost;
            const ls = listings(r.result).filter((l) => !l.paid && l.rank != null);
            const me = ls.find((l) => isTarget(l, target));
            for (const l of ls) {
              if (l === me) continue;
              const key = l.cid || l.place_id || norm(l.title);
              const c = seen.get(key) ?? { title: l.title, ranks: [] };
              c.ranks.push(l.rank!);
              seen.set(key, c);
            }
            results.push({ ...pt, rank: me?.rank ?? null, top: ls.slice(0, 3).map((l) => l.title) });
          } catch (error) {
            const status = (error as any)?.status;
            if ([402, 403, 412].includes(status)) stop = (error as Error).message;
            results.push({ ...pt, rank: null, top: [], error: (error as Error).message.slice(0, 200) });
          }
          if (results.length % 5 === 0) save("running");
        }
      }),
    );
    const failed = results.filter((r) => r.error).length;
    if (stop) save(results.length > failed ? "done" : "failed", stop);
    else if (failed === results.length) save("failed", results[0]?.error || "Every search failed.");
    else save("done", failed ? `${failed} of ${results.length} points couldn't be searched.` : undefined);
  } catch (error) {
    save("failed", (error as Error).message.slice(0, 300));
  } finally {
    scanning.delete(scanId);
  }
}

// Background: scans interrupted by a restart, and weekly scans.
export function localTick(store: Store, services: ServiceAdapters, personIn: (store: Store, user: string, w: string) => Identity | undefined) {
  store.db.prepare("UPDATE seo_local_scans SET status='failed', error='The scan was interrupted (the server restarted). Run it again.', finished_at=? WHERE status='running' AND started_at < ?").run(now(), now() - 30 * 60_000);
  const due = store.db.prepare("SELECT * FROM seo_local_grids WHERE deleted_at IS NULL AND schedule<>'off' AND next_at<=?").all(now()) as any[];
  for (const g of due) {
    // Left due: it runs once when the plan is back.
    if (!mayUse(store, g.workspace, "seo.schedules")) continue;
    store.db.prepare("UPDATE seo_local_grids SET next_at=? WHERE id=?").run(now() + 7 * DAY, g.id);
    const identity = g.schedule_user ? personIn(store, g.schedule_user, g.workspace) : undefined;
    if (!identity) {
      store.db.prepare("UPDATE seo_local_grids SET schedule_error=? WHERE id=?").run("The person who set the schedule left the workspace. Set it again.", g.id);
      continue;
    }
    try {
      scanGrid({ store, services, identity }, g.id);
      store.db.prepare("UPDATE seo_local_grids SET schedule_error=NULL WHERE id=?").run(g.id);
    } catch (e) {
      store.db.prepare("UPDATE seo_local_grids SET schedule_error=? WHERE id=?").run(`Scheduled scan: ${(e as Error).message}`.slice(0, 300), g.id);
    }
  }
}
