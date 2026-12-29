import { mayUse } from "../limits.js";
import { randomUUID } from "node:crypto";
import type { Store } from "../store.js";
import type { ServiceAdapters } from "../adapters.js";
import { addLog, AppError, everyMs, getApp, versionFor, versionMeta, type Mode, type Schedule } from "./service.js";
import { invoke, personIn, runnerReady } from "./runner.js";

// ── Background jobs ──────────────────────────────────────────────────────────
// An app declares jobs in its code (export const jobs = { name: async (input, step, env) => {...} })
// and starts them with env.OL.jobs.start(name, input), or on a schedule (export const schedules).
// A job is durable: every step.run(name, fn) result is saved here as soon as it is done, and
// step.sleep(name, "3d") parks the job until then. When a job runs again (after a sleep, a
// crash, a deploy or an error) its code runs from the top and each step already done returns its
// saved result instead of running again, so an email sent in a step is never sent twice.
//
// Jobs run here, in the gateway: the runner only executes code. A job runs as the person who
// started it (or who the app runs as in the background, for schedules), in the same workspace,
// on live data or on the draft's test data. Each run of a job's code gets up to two minutes.

export const MAX_INPUT = 64_000;
const MAX_STEP = 64_000;
const MAX_STEPS = 1000;
const MAX_ACTIVE = 200_000;
const ATTEMPTS = 5;
const CONCURRENCY = 8;
const PER_APP = 3;
const LEASE_MS = 3 * 60_000;
const KEEP_MS = 14 * 86_400_000;
const ACTIVE = "('queued','running','waiting')";

type JobRow = {
  id: string;
  app_id: string;
  workspace: string;
  mode: Mode;
  name: string;
  key: string | null;
  input: string;
  steps: string;
  user: string;
  status: string;
  run_at: number;
  attempts: number;
  error: string | null;
  result: string | null;
};

export function parseDelay(v: unknown): number {
  if (v === undefined || v === null || v === "" || v === 0) return 0;
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)$/.exec(String(v).trim());
  if (!m) throw new AppError(`A delay is milliseconds or like "30s", "5m", "2h", "3d": ${String(v).slice(0, 40)}`);
  return Number(m[1]) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as "ms"];
}
const json = (v: unknown, max: number, what: string) => {
  const s = JSON.stringify(v ?? null);
  if (s === undefined) throw new AppError(`${what} must be plain data (JSON)`);
  if (s.length > max) throw new AppError(`${what} is ${s.length} bytes; at most ${max}`);
  return s;
};

export function startJob(store: Store, o: { app: string; workspace: string; mode: Mode; user: string; name: unknown; input?: unknown; key?: unknown; delay?: unknown; at?: number }) {
  const name = String(o.name ?? "");
  if (!/^[\w-]{1,64}$/.test(name)) throw new AppError("A job's name is letters, digits, _ and -");
  const input = json(o.input, MAX_INPUT, "A job's input");
  const key = o.key === undefined || o.key === null || o.key === "" ? null : String(o.key).slice(0, 200);
  if (key) {
    const same = store.db.prepare(`SELECT id, status FROM code_app_jobs WHERE app_id=? AND workspace=? AND mode=? AND key=? AND status IN ${ACTIVE}`).get(o.app, o.workspace, o.mode, key) as any;
    if (same) return { id: same.id as string, status: same.status as string, existing: true };
  }
  const active = (store.db.prepare(`SELECT COUNT(*) n FROM code_app_jobs WHERE app_id=? AND workspace=? AND mode=? AND status IN ${ACTIVE}`).get(o.app, o.workspace, o.mode) as { n: number }).n;
  if (active >= MAX_ACTIVE) throw new AppError(`This app already has ${MAX_ACTIVE} jobs waiting to run in this workspace`);
  const id = `job_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
  const now = Date.now();
  store.db
    .prepare("INSERT INTO code_app_jobs(id,app_id,workspace,mode,name,key,input,user,status,run_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'queued',?,?,?)")
    .run(id, o.app, o.workspace, o.mode, name, key, input, o.user, o.at ?? now + parseDelay(o.delay), now, now);
  return { id, status: "queued", existing: false };
}

const jobBy = (store: Store, app: string, workspace: string, mode: Mode, idOrKey: string) =>
  (store.db.prepare("SELECT * FROM code_app_jobs WHERE app_id=? AND workspace=? AND mode=? AND id=?").get(app, workspace, mode, idOrKey) ??
    store.db.prepare("SELECT * FROM code_app_jobs WHERE app_id=? AND workspace=? AND mode=? AND key=? ORDER BY created_at DESC LIMIT 1").get(app, workspace, mode, idOrKey)) as JobRow | undefined;

export const showJob = (j: JobRow) => ({
  id: j.id,
  name: j.name,
  key: j.key,
  status: j.status,
  runAt: Number(j.run_at),
  attempts: Number(j.attempts),
  error: j.error,
  result: j.result ? JSON.parse(j.result) : null,
  steps: Object.keys(JSON.parse(j.steps)).length,
  mode: j.mode,
});
export function getJob(store: Store, app: string, workspace: string, mode: Mode, idOrKey: string) {
  const j = jobBy(store, app, workspace, mode, idOrKey);
  return j ? showJob(j) : null;
}
export function cancelJob(store: Store, app: string, workspace: string, mode: Mode, idOrKey: string) {
  const j = jobBy(store, app, workspace, mode, idOrKey);
  if (!j || !["queued", "waiting", "running"].includes(j.status)) return { cancelled: false };
  // A running job finishes its current run, then stays cancelled.
  store.db.prepare("UPDATE code_app_jobs SET status='cancelled', updated_at=? WHERE id=?").run(Date.now(), j.id);
  return { cancelled: true };
}
export function listJobs(store: Store, app: string, workspace: string, mode: Mode, limit = 50) {
  const rows = store.db.prepare("SELECT * FROM code_app_jobs WHERE app_id=? AND workspace=? AND mode=? ORDER BY updated_at DESC LIMIT ?").all(app, workspace, mode, Math.min(limit, 200)) as JobRow[];
  const counts = store.db.prepare("SELECT status, COUNT(*) n FROM code_app_jobs WHERE app_id=? AND workspace=? AND mode=? GROUP BY status").all(app, workspace, mode) as { status: string; n: number }[];
  return { counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])), jobs: rows.map(showJob) };
}

// A step done: saved before the job goes on. A sleep is a step whose wake time parks the job.
export function recordStep(store: Store, app: string, workspace: string, jobId: string, args: any) {
  const j = store.db.prepare("SELECT * FROM code_app_jobs WHERE id=? AND app_id=? AND workspace=?").get(jobId, app, workspace) as JobRow | undefined;
  if (!j || j.status !== "running") throw new AppError("This job isn't running any more");
  const name = String(args?.name ?? "");
  if (!name || name.length > 200) throw new AppError("Give each step a name (at most 200 characters)");
  const steps = JSON.parse(j.steps);
  if (Object.keys(steps).length >= MAX_STEPS) throw new AppError(`A job has at most ${MAX_STEPS} steps`);
  steps[name] = JSON.parse(json(args?.value, MAX_STEP, `Step "${name}"'s result`));
  const wake = Number(args?.wake);
  store.db.prepare("UPDATE code_app_jobs SET steps=?, run_at=?, updated_at=? WHERE id=?").run(JSON.stringify(steps), Number.isFinite(wake) && wake > 0 ? wake : j.run_at, Date.now(), j.id);
  return { ok: true };
}

// ── Running jobs ─────────────────────────────────────────────────────────────
const running = new Map<string, Promise<void>>();
const runningMeta = new Map<string, string>(); // job id -> app:workspace

export async function runJob(store: Store, j: JobRow): Promise<{ outcome: string; error?: string; result?: unknown }> {
  const finish = (status: string, fields: { error?: string | null; result?: unknown; run_at?: number; attempts?: number } = {}) => {
    const cur = store.db.prepare("SELECT status FROM code_app_jobs WHERE id=?").get(j.id) as { status: string } | undefined;
    if (cur?.status === "cancelled") return;
    store.db
      .prepare("UPDATE code_app_jobs SET status=?, error=?, result=?, run_at=COALESCE(?, run_at), attempts=COALESCE(?, attempts), lease=NULL, updated_at=? WHERE id=?")
      .run(status, fields.error ?? null, fields.result === undefined ? null : JSON.stringify(fields.result), fields.run_at ?? null, fields.attempts ?? null, Date.now(), j.id);
  };
  const app = getApp(store, j.app_id);
  if (!app) return finish("cancelled", { error: "The app was deleted" }), { outcome: "cancelled" };
  if (versionFor(app, j.mode) == null) return finish("failed", { error: "The app isn't deployed" }), { outcome: "failed" };
  const identity = personIn(store, j.user, j.workspace);
  if (!identity) {
    const error = `${j.user} is no longer in this workspace, so the job can't run as them`;
    addLog(store, app.id, j.workspace, j.user, "error", `Job ${j.name} (${j.id}): ${error}`);
    return finish("failed", { error }), { outcome: "failed", error };
  }
  let out: any;
  try {
    const r = await invoke(store, { app, workspace: j.workspace, user: j.user, identity, mode: j.mode, kind: "job", job: j.id }, {
      method: "POST",
      path: "/",
      headers: { "content-type": "application/json" },
      body: Buffer.from(JSON.stringify({ job: j.name, input: JSON.parse(j.input), steps: JSON.parse((store.db.prepare("SELECT steps FROM code_app_jobs WHERE id=?").get(j.id) as any).steps), attempt: j.attempts + 1 })),
    });
    out = JSON.parse(r.body.toString());
  } catch (error) {
    out = { outcome: "error", error: (error as Error).message };
  }
  if (out?.outcome === "done") {
    finish("done", { result: out.result ?? null });
    return { outcome: "done", result: out.result ?? null };
  }
  if (out?.outcome === "sleep") {
    // The step saved the wake time as run_at.
    finish("waiting");
    return { outcome: "sleep" };
  }
  const error = String(out?.error || "The job failed").slice(0, 2000);
  const attempts = j.attempts + 1;
  const final = attempts >= ATTEMPTS || out?.final;
  addLog(store, app.id, j.workspace, j.user, "error", `${j.mode === "draft" ? "(test) " : ""}Job ${j.name} (${j.id}) failed${final ? "" : `, retrying (attempt ${attempts} of ${ATTEMPTS})`}: ${error}`);
  if (final) finish("failed", { error, attempts });
  else finish("queued", { error, attempts, run_at: Date.now() + 30_000 * 2 ** (attempts - 1) });
  return { outcome: final ? "failed" : "retry", error };
}

// Claim a job and run it now (the scheduler, or a builder trying one).
export async function claimAndRun(store: Store, id: string) {
  const now = Date.now();
  const claimed = store.db.prepare("UPDATE code_app_jobs SET status='running', lease=?, updated_at=? WHERE id=? AND status IN ('queued','waiting')").run(now + LEASE_MS, now, id);
  if (!claimed.changes) return;
  const j = store.db.prepare("SELECT * FROM code_app_jobs WHERE id=?").get(id) as JobRow;
  return runJob(store, j);
}

// ── Schedules ────────────────────────────────────────────────────────────────
// The slot a schedule is in now: one per interval for every, one per day (once the time has
// passed in its time zone) for at. A slot runs once.
export function slotOf(s: Schedule, now: number): string | undefined {
  if (s.every) {
    const ms = everyMs(s.every)!;
    return `e${Math.floor(now / ms)}`;
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: s.tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" })
      .formatToParts(new Date(now))
      .map((p) => [p.type, p.value]),
  );
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday);
  if (s.days === "weekdays" && (day === 0 || day === 6)) return;
  if (Array.isArray(s.days) && !s.days.includes(day)) return;
  if (`${parts.hour}:${parts.minute}` < s.at!) return;
  return `d${parts.year}-${parts.month}-${parts.day}`;
}
const scheduleKey = (s: Schedule) => `${s.job}@${s.every ?? `${s.at} ${s.tz} ${JSON.stringify(s.days)}`}`;

function enqueueSchedules(store: Store, now: number) {
  const rows = store.db
    .prepare("SELECT i.app_id, i.workspace, i.run_as, a.live_version FROM code_app_installs i JOIN code_apps a ON a.id=i.app_id WHERE a.deleted_at IS NULL AND a.live_version IS NOT NULL")
    .all() as { app_id: string; workspace: string; run_as: string; live_version: number }[];
  for (const r of rows) {
    if (!mayUse(store, r.workspace)) continue;
    const meta = versionMeta(store, r.app_id, r.live_version);
    for (const s of meta?.schedules ?? []) {
      const slot = slotOf(s, now);
      if (!slot) continue;
      const key = scheduleKey(s);
      const last = store.db.prepare("SELECT slot FROM code_app_schedule_runs WHERE app_id=? AND workspace=? AND schedule=?").get(r.app_id, r.workspace, key) as { slot: string } | undefined;
      if (last?.slot === slot) continue;
      store.db.prepare("INSERT INTO code_app_schedule_runs(app_id,workspace,schedule,slot) VALUES(?,?,?,?) ON CONFLICT(app_id,workspace,schedule) DO UPDATE SET slot=excluded.slot").run(r.app_id, r.workspace, key, slot);
      // A daily time first seen after it passed waits for tomorrow; an interval starts now.
      if (!last && s.at) continue;
      try {
        // Keyed by schedule: a run still going when the next is due isn't doubled.
        startJob(store, { app: r.app_id, workspace: r.workspace, mode: "live", user: r.run_as, name: s.job, input: { schedule: s.every ? `every ${s.every}` : `at ${s.at}`, slot }, key: `schedule:${key}` });
      } catch (error) {
        addLog(store, r.app_id, r.workspace, r.run_as, "error", `Schedule ${key} couldn't start: ${(error as Error).message}`);
      }
    }
  }
}

// One pass of the scheduler: due schedules become jobs, and due jobs run (up to CONCURRENCY at
// once, PER_APP per app and workspace). Returns the runs it started, for tests to await.
export function tick(store: Store, now = Date.now()) {
  store.db.prepare("UPDATE code_app_jobs SET status='queued', lease=NULL WHERE status='running' AND lease < ?").run(now);
  store.db.prepare(`DELETE FROM code_app_jobs WHERE status NOT IN ${ACTIVE} AND updated_at < ?`).run(now - KEEP_MS);
  enqueueSchedules(store, now);
  const started: Promise<void>[] = [];
  const free = CONCURRENCY - running.size;
  if (free <= 0) return started;
  const due = store.db.prepare("SELECT id, app_id, workspace FROM code_app_jobs WHERE status IN ('queued','waiting') AND run_at <= ? ORDER BY run_at LIMIT 200").all(now) as { id: string; app_id: string; workspace: string }[];
  const perApp = new Map<string, number>();
  for (const [, meta] of runningMeta) perApp.set(meta, (perApp.get(meta) ?? 0) + 1);
  for (const d of due) {
    if (started.length >= free) break;
    const k = `${d.app_id}:${d.workspace}`;
    if ((perApp.get(k) ?? 0) >= PER_APP) continue;
    perApp.set(k, (perApp.get(k) ?? 0) + 1);
    const p = claimAndRun(store, d.id)
      .then(() => undefined)
      .catch((e) => console.error("[apps] job", d.id, e))
      .finally(() => {
        running.delete(d.id);
        runningMeta.delete(d.id);
      });
    running.set(d.id, p);
    runningMeta.set(d.id, k);
    started.push(p);
  }
  return started;
}
export function startCodeAppScheduler(store: Store, services: ServiceAdapters) {
  void services;
  const timer = setInterval(() => {
    if (!runnerReady()) return;
    try {
      tick(store);
    } catch (error) {
      console.error("[apps] scheduler", error);
    }
  }, 5_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
