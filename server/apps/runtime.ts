import { DBOS } from "@dbos-inc/dbos-sdk";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import { adapters, type ServiceAdapters } from "../adapters.js";
import { origin } from "../mcp-oauth.js";
import { checkService, chargeService } from "../service-charges.js";
import { ExprError, evaluate, isImpure, parse, renderTemplate, textOf, type Fn, type Scope } from "./expr.js";
import { ACTIONS, stepKind, type Manifest, type Step, type Workflow } from "./manifest.js";
import { ActionHold, ActionRejected, CONNECTORS, gmailFor, type ActionContext } from "./connectors.js";
import type { Mailer } from "./gmail.js";
import { compileFilter } from "./filter.js";
import {
  appsWithStatus,
  claimQuota,
  countEvents,
  countRows,
  getApp,
  getManifest,
  insertRow,
  listRows,
  logEvent,
  manifestOf,
  periodOf,
  rowFor,
  setHoldReason,
  updateRow,
  type AppRecord,
  type AppRow,
} from "./store.js";

// ── The app runtime ──────────────────────────────────────────────────────────
// One durable workflow, registered once with DBOS, runs every workflow of every app: it reads the
// app's manifest and interprets its steps. Each step that reads or changes the outside world (the
// database, the clock, Gmail, a tool) runs inside DBOS.runStep, so its result is checkpointed in
// Postgres; after a crash or deploy the workflow replays from those results and carries on where
// it stopped. Waits are DBOS.recv with a deadline, so a signal (a reply, a Stop) ends them at once.
//
// Replay needs the same path through the steps, so:
//   - an app keeps the manifest version it was made from (manifests are immutable once saved)
//   - pure expressions run outside steps; any expression that reads the clock or the data runs
//     inside one
//   - the order of runStep/recv calls in this file must stay stable: see DURABLE_VERSION in
//     durable.ts, and branch on DBOS.patch() for a change.
//
// Commands and links (a Stop button, an unsubscribe page) run the same interpreter inline, with
// no waits and no outside actions.

type Deps = {
  store: Store;
  services: ServiceAdapters;
  mailer: (store: Store, workspace: string, connectionId: string) => Mailer;
  now: () => number;
  // How long a "day" is for days(); tests shorten it.
  dayMs: number;
  // How long to hold before trying again when an action can't run (paused, out of credit…).
  holdMs: number;
  retrySeconds: number;
};
let deps: Deps | undefined;
const D = () => {
  if (!deps) throw new Error("Apps are not configured");
  return deps;
};
export function configureApps(options: Partial<Deps> & { store: Store }) {
  deps = { services: adapters, mailer: gmailFor, now: Date.now, dayMs: 86_400_000, holdMs: 3_600_000, retrySeconds: 30, ...options };
}
export const appsReady = () => !!deps && DBOS.isInitialized();

const fail = (status: number, message: string) => Object.assign(new Error(message), { status, safe: true });
export class AppFail extends Error {
  status = 400;
  safe = true;
}
class Finish {
  constructor(public value: unknown) {}
}
class Break {}
class Signalled {
  constructor(public signal: string) {}
}

type Exec = {
  durable: boolean;
  step<T>(name: string, fn: () => T | Promise<T>, retry?: { retriesAllowed: boolean; maxAttempts: number; intervalSeconds: number; backoffRate: number }): Promise<T>;
  recv(deadline: number): Promise<string | null>;
  clock(): Promise<number>;
};
const durableExec: Exec = {
  durable: true,
  step: (name, fn, retry) => DBOS.runStep(async () => fn(), { name, ...(retry ?? {}) }),
  recv: (deadline) => DBOS.recv<string>("signal", { deadlineEpochMS: deadline }),
  clock: () => DBOS.now(),
};
const inlineExec: Exec = {
  durable: false,
  step: async (_name, fn) => fn(),
  recv: async () => {
    throw new AppFail("Only a workflow can wait");
  },
  clock: async () => D().now(),
};

type St = {
  app: AppRecord;
  manifest: Manifest;
  wf?: Workflow;
  wfId: string;
  vars: Record<string, unknown>;
  // Counts actions and quota claims in the order they run, for idempotency keys; replay counts the same.
  seq: number;
  exec: Exec;
};

export const identityOf = (app: AppRecord): Identity => ({ workspace: app.workspace, user: app.created_by, permissions: ["call"], demo: false });
const publicApp = (app: AppRecord) => ({ id: app.id, name: app.name, status: app.status });
// A row as expressions see it: its fields plus id, without internal keys.
const plainRow = (r: (AppRow & { _table?: string }) | undefined | null) => {
  if (!r) return null;
  const { _table, ...row } = r;
  void _table;
  return row;
};

// ── Signed links ─────────────────────────────────────────────────────────────
// A link's token names the app, row and link, signed with the store's key; nothing is stored.
const sign = (payload: string) => createHmac("sha256", D().store.key).update(payload).digest("base64url").slice(0, 32);
export function linkToken(appId: string, rowId: string, link: string) {
  const payload = Buffer.from(`${appId}.${rowId}.${link}`).toString("base64url");
  return `${payload}.${sign(`link:${payload}`)}`;
}
export function readLinkToken(token: string): { app: string; row: string; link: string } | undefined {
  const m = /^([A-Za-z0-9_-]{10,300})\.([A-Za-z0-9_-]{32})$/.exec(token);
  if (!m) return undefined;
  const want = Buffer.from(sign(`link:${m[1]}`)),
    got = Buffer.from(m[2]);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return undefined;
  const [app, row, link] = Buffer.from(m[1], "base64url").toString().split(".");
  return app && row && link ? { app, row, link } : undefined;
}
export const hookToken = (appId: string, workflow: string) => sign(`hook:${appId}:${workflow}`);
export function checkHookToken(appId: string, workflow: string, token: string) {
  const want = Buffer.from(hookToken(appId, workflow)),
    got = Buffer.from(String(token));
  return want.length === got.length && timingSafeEqual(want, got);
}

// ── Expressions with the app's functions ─────────────────────────────────────
function fnsFor(st: St): Record<string, Fn> {
  const d = D();
  const tbl = (t: unknown) => {
    if (typeof t !== "string" || !st.manifest.tables[t]) throw new ExprError(`No table "${String(t)}"`);
    return t;
  };
  const where = (w: unknown) => (w && typeof w === "object" && !Array.isArray(w) ? (w as Record<string, unknown>) : {});
  return {
    now: () => d.now(),
    today: () => periodOf(d.now(), "day"),
    days: (n) => Number(n) * d.dayMs,
    hours: (n) => (Number(n) * d.dayMs) / 24,
    minutes: (n) => (Number(n) * d.dayMs) / 1440,
    count: (t, w) => countRows(d.store, st.app, st.manifest, tbl(t), where(w)),
    lookup: (t, w) => listRows(d.store, st.app, st.manifest, tbl(t), { where: where(w), limit: 1 })[0] ?? null,
    count_events: (k) => countEvents(d.store, st.app.id, String(k)),
    running: () => appsReady(),
    link: (name) => {
      const row = st.vars.row as { id?: string } | null;
      if (!st.manifest.links?.[String(name)]) throw new ExprError(`No link "${String(name)}"`);
      if (!row?.id) throw new ExprError("link() needs a row");
      return `${origin()}/l/${linkToken(st.app.id, row.id, String(name))}`;
    },
  };
}
const scopeOf = (st: St): Scope => ({ vars: st.vars, fns: fnsFor(st) });
// Evaluates now, wherever we are (inside a step, or for something pure).
function evalNow(st: St, src: unknown): unknown {
  if (typeof src !== "string") return src ?? null;
  const v = evaluate(parse(src), scopeOf(st));
  if (v && typeof v === "object" && (v as any).__lambda) throw new ExprError("An expression can't end as a function");
  return v ?? null;
}
// Evaluates in a workflow: an expression that reads the clock or data is checkpointed.
async function ev(st: St, src: unknown): Promise<unknown> {
  if (typeof src === "string" && st.exec.durable && isImpure(parse(src))) return st.exec.step("evaluate", () => evalNow(st, src));
  return evalNow(st, src);
}
const textNow = (st: St, tpl: unknown) => textOf(renderTemplate(String(tpl ?? ""), scopeOf(st)));
const evalValues = (st: St, values: unknown) => Object.fromEntries(Object.entries((values as Record<string, unknown>) ?? {}).map(([k, e]) => [k, evalNow(st, e)]));

// ── Waiting ──────────────────────────────────────────────────────────────────
// Until the deadline, or until a signal the workflow handles ends it. "resume" ends only a hold.
async function waitUntil(st: St, deadline: number, wakeOnResume: boolean) {
  if (!st.exec.durable) throw new AppFail("Only a workflow can wait");
  for (;;) {
    const m = await st.exec.recv(deadline);
    if (m === null) return;
    if (m === "resume") {
      if (wakeOnResume) return;
      continue;
    }
    if (st.wf?.signals?.includes(m)) throw new Signalled(m);
  }
}
const ended = (st: St, why: "archived" | "deleted"): never => {
  if (why === "archived" && st.wf?.signals?.includes("archived")) throw new Signalled("archived");
  throw new Finish(null);
};

// ── Steps ────────────────────────────────────────────────────────────────────
async function runSteps(st: St, steps: unknown, path: string) {
  const list = (steps as Step[]) ?? [];
  for (let i = 0; i < list.length; i++) await runStep(st, list[i], `${path}.${i}`);
}

function targetRow(st: St, rowExpr: unknown, table?: string) {
  const d = D();
  const id = rowExpr === undefined ? (st.vars.row as { id?: string } | null)?.id : String(evalNow(st, rowExpr) ?? "");
  if (!id) throw new AppFail("No row to change");
  const row = rowFor(d.store, st.app, st.manifest, id);
  if (!row || (table && row._table !== table)) return undefined;
  return row;
}

async function runStep(st: St, s: Step, path: string): Promise<void> {
  const d = D();
  const kind = stepKind(s);
  const v = s[kind] as any;
  switch (kind) {
    case "set":
      for (const [k, e] of Object.entries(v as Record<string, unknown>)) st.vars[k] = await ev(st, e);
      return;
    case "reload": {
      const r = await st.exec.step("reload", () => {
        const app = getApp(d.store, st.app.id);
        const id = (st.vars.row as { id?: string } | null)?.id;
        return { app: app ?? null, row: app && id ? plainRow(rowFor(d.store, app, st.manifest, id)) : null };
      });
      if (!r.app) throw new Finish(null);
      st.app = r.app;
      st.vars.app = publicApp(r.app);
      st.vars.settings = r.app.settings;
      st.vars.row = r.row;
      return;
    }
    case "query":
      st.vars[String(s.as)] = await st.exec.step("query", () => {
        const where = evalValues(st, v.where);
        // The filter runs in SQLite; its parts that don't read item are worked out here, in the step.
        const filter = v.filter ? compileFilter(parse(v.filter), (a) => evaluate(a, scopeOf(st))) : undefined;
        const rows = listRows(d.store, st.app, st.manifest, v.table, { where, filter, order: v.order, desc: !!v.desc, limit: v.limit ?? 100 });
        return v.one ? (rows[0] ?? null) : rows;
      });
      return;
    case "update": {
      const r = await st.exec.step("update", () => {
        const row = targetRow(st, v.row, v.table);
        if (!row) return null;
        return plainRow(updateRow(d.store, st.manifest, row.id, evalValues(st, v.set), d.now()) as AppRow);
      });
      if (r && (st.vars.row as { id?: string } | null)?.id === r.id) st.vars.row = { ...(st.vars.row as object), ...r };
      return;
    }
    case "insert": {
      const r = await st.exec.step("insert", () => {
        const { id, inserted } = insertRow(d.store, st.app, st.manifest, v.table, evalValues(st, v.values), d.now(), v.on_conflict ?? "ignore");
        const app = getApp(d.store, st.app.id);
        // A new row starts the workflows its table triggers, as a row added by a person does.
        const start = inserted && app?.status === "active" && Object.values(st.manifest.workflows).some((w) => "insert" in w.trigger && w.trigger.insert === v.table);
        return { id, row: start ? plainRow(rowFor(d.store, app!, st.manifest, id)) : null };
      });
      if (r.row) await startRowWorkflows(st.app, st.manifest, v.table, [r.row as AppRow]);
      if (s.as) st.vars[String(s.as)] = r.id;
      return;
    }
    case "if":
      if (await ev(st, v)) await runSteps(st, s.then, `${path}.then`);
      else if (s.else) await runSteps(st, s.else, `${path}.else`);
      return;
    case "loop": {
      const max = Number(s.max ?? 1000);
      for (let n = 0; n < max; n++) {
        if (s.while !== undefined && !(await ev(st, s.while))) return;
        try {
          await runSteps(st, v, `${path}.loop`);
        } catch (e) {
          if (e instanceof Break) return;
          throw e;
        }
      }
      return;
    }
    case "break":
      throw new Break();
    case "for_each": {
      const items = await ev(st, v);
      if (!Array.isArray(items)) {
        if (items === null) return;
        throw new AppFail("for_each needs a list");
      }
      for (const item of items.slice(0, 1000)) {
        st.vars[String(s.as)] = item;
        try {
          await runSteps(st, s.do, `${path}.do`);
        } catch (e) {
          if (e instanceof Break) return;
          throw e;
        }
      }
      return;
    }
    case "wait": {
      const now = await st.exec.clock();
      const deadline = v.for !== undefined ? now + Math.max(0, Number(await ev(st, v.for)) || 0) : Number(await ev(st, v.until)) || now;
      await waitUntil(st, deadline, false);
      return;
    }
    case "quota": {
      const per: "day" | "hour" = v.per === "hour" ? "hour" : "day";
      const claim = `${st.wfId}#${++st.seq}`;
      for (;;) {
        const r = await st.exec.step("quota", () => {
          const limit = Number(evalNow(st, v.limit)) || 0;
          const now = d.now();
          if (claimQuota(d.store, st.app.id, v.name, periodOf(now, per), claim, limit, now)) return { ok: true, ms: 0 };
          const periodMs = per === "day" ? 86_400_000 : 3_600_000;
          return { ok: false, ms: Math.min(d.holdMs, periodMs - (now % periodMs) + 1000) };
        });
        if (r.ok) return;
        await waitUntil(st, (await st.exec.clock()) + r.ms, true);
      }
    }
    case "action":
      return action(st, s);
    case "signal":
    case "start": {
      if (!appsReady()) throw fail(503, "Apps need the durable engine: set DBOS_SYSTEM_DATABASE_URL and restart OrbytLink.");
      const id = v.row === undefined ? (st.vars.row as { id?: string } | null)?.id : String(await ev(st, v.row));
      if (!id) throw new AppFail(`${kind} needs a row`);
      if (kind === "signal") await signalRow(st.app.id, v.workflow, id, String(await ev(st, v.signal)));
      else await DBOS.startWorkflow(appWorkflow, { workflowID: rowWorkflowId(st.app.id, v.workflow, id) })({ app: st.app.id, workflow: v.workflow, row: id });
      return;
    }
    case "log":
      await st.exec.step("log", () => {
        const row = v.row !== undefined ? evalNow(st, v.row) : ((st.vars.row as { id?: string } | null)?.id ?? null);
        logEvent(d.store, st.app.id, row ? String(row) : null, textNow(st, v.kind), v.detail !== undefined ? textNow(st, v.detail) : "", d.now());
      });
      return;
    case "call": {
      const routine = st.manifest.routines?.[v as string];
      if (!routine) throw new AppFail(`No routine "${String(v)}"`);
      const given = (s.with as Record<string, unknown>) ?? {};
      const values: Record<string, unknown> = {};
      for (const p of routine.params ?? []) values[p] = p in given ? await ev(st, given[p]) : null;
      Object.assign(st.vars, values);
      await runSteps(st, routine.steps, `routine.${String(v)}`);
      return;
    }
    case "finish":
      throw new Finish(v === null ? null : await ev(st, v));
    case "fail":
      throw new AppFail(textNow(st, v));
  }
}

type ActionResult = { kind: "ok"; value: unknown } | { kind: "error"; message: string } | { kind: "hold"; reason: string; quiet?: boolean } | { kind: "end"; why: "archived" | "deleted" };

async function action(st: St, s: Step) {
  const d = D();
  const name = String(s.action);
  const spec = ACTIONS[name];
  const connector = CONNECTORS[name];
  const key = `${st.wfId}#${++st.seq}`;
  const as = s.as ? String(s.as) : undefined;
  if (!st.exec.durable) throw new AppFail("Actions run only in workflows");
  for (;;) {
    let r: ActionResult;
    try {
      r = await st.exec.step(
        `action ${name}`,
        async (): Promise<ActionResult> => {
          const app = getApp(d.store, st.app.id);
          if (!app) return { kind: "end", why: "deleted" };
          if (app.status === "archived") return { kind: "end", why: "archived" };
          if (spec.writes && app.status !== "active") return { kind: "hold", reason: "Paused", quiet: true };
          const args = evalValues(st, s.args);
          const identity = identityOf(app);
          let price = 0;
          if (connector.charge) {
            try {
              price = checkService(d.store, app.workspace, connector.charge);
            } catch (error) {
              return { kind: "hold", reason: (error as Error).message };
            }
          }
          const ctx: ActionContext = { store: d.store, services: d.services, identity, key, mailer: d.mailer };
          try {
            const value = await connector.run(ctx, args);
            if (connector.charge) chargeService(d.store, identity, connector.charge, price, "workflow", `${app.name} · ${s.label ? textNow(st, s.label) : name}`);
            if (spec.writes) setHoldReason(d.store, app.id, null);
            return { kind: "ok", value: value ?? null };
          } catch (error) {
            if (error instanceof ActionRejected) return { kind: "error", message: error.message };
            if (error instanceof ActionHold) return { kind: "hold", reason: error.message };
            throw error; // temporary: DBOS retries the step
          }
        },
        { retriesAllowed: true, maxAttempts: 5, intervalSeconds: d.retrySeconds, backoffRate: 3 },
      );
    } catch (error) {
      // Still failing after the retries: hold and try again later.
      r = { kind: "hold", reason: `${String((error as Error)?.message ?? error).slice(0, 300)}; trying again later` };
    }
    if (r.kind === "end") return ended(st, r.why);
    if (r.kind === "ok") {
      if (as) st.vars[as] = r.value;
      return;
    }
    if (r.kind === "error") {
      if (s.catch) {
        if (as) st.vars[as] = { error: r.message };
        return;
      }
      throw new AppFail(r.message);
    }
    // A hold: say why (unless it is only a pause), then wait for a resume or the hold to pass.
    if (!r.quiet) {
      const reason = r.reason;
      await st.exec.step("hold", () => setHoldReason(d.store, st.app.id, reason));
    }
    if (s.on_hold === "skip") {
      if (as) st.vars[as] = { error: r.reason, held: true };
      return;
    }
    await waitUntil(st, (await st.exec.clock()) + d.holdMs, true);
  }
}

// ── The workflow ─────────────────────────────────────────────────────────────
type FlowInput = { app: string; workflow: string; row?: string; input?: unknown };

async function finishBody(st: St, steps: unknown, wf?: Workflow): Promise<unknown> {
  try {
    await runSteps(st, steps, "steps");
    return null;
  } catch (e) {
    if (e instanceof Finish) return e.value;
    if (e instanceof Signalled) {
      if (!wf?.on_signal) return e.signal;
      st.vars.signal = e.signal;
      try {
        await runSteps(st, wf.on_signal, "on_signal");
        return e.signal;
      } catch (e2) {
        if (e2 instanceof Finish) return e2.value;
        throw e2;
      }
    }
    if ((e instanceof AppFail || e instanceof ExprError) && st.exec.durable) {
      const message = e.message;
      await st.exec.step("failed", () => logEvent(D().store, st.app.id, (st.vars.row as { id?: string } | null)?.id ?? null, "error", message, D().now()));
      return { error: message };
    }
    throw e;
  }
}

async function appFlow(input: FlowInput): Promise<unknown> {
  const d = D();
  const init = await DBOS.runStep(
    async () => {
      const app = getApp(d.store, input.app);
      if (!app) return null;
      const row = input.row ? plainRow(rowFor(d.store, app, manifestOf(d.store, app), input.row)) : null;
      if (input.row && !row) return null;
      return { app, row };
    },
    { name: "load" },
  );
  if (!init) return null;
  const manifest = getManifest(d.store, init.app.manifest_ws, init.app.manifest_key, init.app.manifest_version)!;
  const wf = manifest.workflows[input.workflow];
  if (!wf) return null;
  const st: St = {
    app: init.app,
    manifest,
    wf,
    wfId: DBOS.workflowID ?? `${input.app}:${input.workflow}`,
    vars: { app: publicApp(init.app), settings: init.app.settings, consts: manifest.consts ?? {}, row: init.row, input: input.input ?? null },
    seq: 0,
    exec: durableExec,
  };
  return finishBody(st, wf.steps, wf);
}
export const appWorkflow = DBOS.registerWorkflow(appFlow, { name: "appWorkflow" });

// ── What the rest of OrbytLink calls ─────────────────────────────────────────
export const rowWorkflowId = (appId: string, workflow: string, rowId: string) => `app-${appId}-${workflow}-${rowId}`;

function inlineState(app: AppRecord, manifest: Manifest, vars: Record<string, unknown>): St {
  return { app, manifest, wfId: `inline-${randomUUID()}`, vars: { app: publicApp(app), settings: app.settings, consts: manifest.consts ?? {}, row: null, input: null, ...vars }, seq: 0, exec: inlineExec };
}
// An expression evaluated right now for an app, outside any workflow (checks, views, skip rules).
export function evalForApp(app: AppRecord, manifest: Manifest, src: unknown, vars: Record<string, unknown> = {}) {
  return evalNow(inlineState(app, manifest, vars), src);
}
export function textForApp(app: AppRecord, manifest: Manifest, tpl: string, vars: Record<string, unknown> = {}) {
  return textNow(inlineState(app, manifest, vars), tpl);
}
// A command's or link's steps, run at once. Returns what finish gave.
export async function runInline(app: AppRecord, manifest: Manifest, steps: unknown, vars: Record<string, unknown>) {
  const st = inlineState(app, manifest, vars);
  try {
    await runSteps(st, steps, "steps");
    return null;
  } catch (e) {
    if (e instanceof Finish) return e.value;
    if (e instanceof ExprError) throw new AppFail(e.message);
    throw e;
  }
}

// Starts the workflows that rows of this table trigger (when their condition holds). The workflow
// id is the row's, so starting one twice never makes two.
export async function startRowWorkflows(app: AppRecord, manifest: Manifest, table: string, rows: AppRow[]) {
  for (const [name, wf] of Object.entries(manifest.workflows)) {
    const tr = wf.trigger;
    if (!("insert" in tr) || tr.insert !== table) continue;
    for (const row of rows) {
      if (tr.when && !evalForApp(app, manifest, tr.when, { row: plainRow(row) })) continue;
      await DBOS.startWorkflow(appWorkflow, { workflowID: rowWorkflowId(app.id, name, row.id) })({ app: app.id, workflow: name, row: row.id });
    }
  }
}
export async function signalRow(appId: string, workflow: string, rowId: string, signal: string) {
  const id = rowWorkflowId(appId, workflow, rowId);
  if (!(await DBOS.getWorkflowStatus(id))) throw new AppFail("That row has no workflow running yet");
  // A terminal signal is sent once per row; "resume" can repeat (pause, resume, pause, resume).
  await DBOS.send(id, signal, "signal", signal === "resume" ? undefined : `${rowId}:${workflow}:${signal}`);
}
// A signal to every workflow of the app that is still running ("resume" after a pause, "archived").
export async function signalApp(appId: string, signal: string) {
  for (const w of await DBOS.listWorkflows({ workflow_id_prefix: `app-${appId}-`, status: "PENDING" }))
    await DBOS.send(w.workflowID, signal, "signal", signal === "resume" ? undefined : `${w.workflowID}:${signal}`);
}
export const rowWorkflowResult = (appId: string, workflow: string, rowId: string) => DBOS.retrieveWorkflow(rowWorkflowId(appId, workflow, rowId)).getResult();

// Runs a workflow once (manual, webhook, or a test calling a scheduled one) and, if asked, waits.
export async function runAppWorkflow(appId: string, workflow: string, input?: unknown, wait = true) {
  const id = `app-${appId}-${workflow}-m${randomUUID()}`;
  const handle = await DBOS.startWorkflow(appWorkflow, { workflowID: id })({ app: appId, workflow, input });
  return wait ? { id, result: await handle.getResult() } : { id, result: undefined };
}

// Schedules: each due slot starts once (its id names the slot), however often this runs.
export async function runSchedules(now = D().now()) {
  const started: string[] = [];
  for (const app of appsWithStatus(D().store, ["active", "paused"])) {
    const m = manifestOf(D().store, app);
    for (const [name, wf] of Object.entries(m.workflows)) {
      const tr = wf.trigger;
      if (!("every" in tr) || (app.status === "paused" && !tr.when_paused)) continue;
      const id = `app-${app.id}-${name}-s${Math.floor(now / (tr.every * 60_000))}`;
      await DBOS.startWorkflow(appWorkflow, { workflowID: id })({ app: app.id, workflow: name });
      started.push(id);
    }
  }
  return started;
}
export function startAppScheduler(everyMs = 60_000) {
  const timer = setInterval(() => void runSchedules().catch((e) => console.error("App schedules", e)), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
