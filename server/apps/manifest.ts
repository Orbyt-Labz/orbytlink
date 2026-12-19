import { z } from "zod";
import { ExprError, KNOWN_FNS, namesIn, parse, templateOf, type Ast, type Template } from "./expr.js";
import { filterIssue } from "./filter.js";

// ── App manifests ────────────────────────────────────────────────────────────
// An app is a manifest: plain JSON describing its settings, its tables, the durable workflows that
// run on them, and the views people see. The runtime (runtime.ts) runs any manifest; nothing in
// OrbytLink is written for one app. Built-in templates (templates/*.json) and the apps an agent
// writes with orbytlink__save_app_manifest use this same format.
//
//   settings   what a person fills in when they create the app (a name is always asked for)
//   tables     the app's data. scope "instance": each app has its own rows; scope "workspace":
//              shared by every app made from this manifest in the workspace (a suppression list)
//   workflows  steps that run durably, started by a trigger: a row inserted into a table, a
//              schedule (every N minutes), a person or agent (manual), or a webhook
//   routines   named step lists a workflow can call
//   commands   buttons on a table's rows (Stop), which run a short list of steps at once
//   links      public, signed links per row (unsubscribe) that show a page and run steps
//   views      what the app's page shows: stats, tables, the activity log
//   summary    named expressions shown with the app (emails sent)
//
// Values in steps are expressions (expr.ts); text shown to people (log lines, pages, messages) is a
// template with {{ expression }} placeholders.

export const NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
// Keys people give in a map field (contact fields used as {{variables}}): lowercase only.
const MAP_KEY = /^[a-z][a-z0-9_]{0,39}$/;
const name = z.string().regex(NAME, "Use letters, digits and _ (start with a letter)");
const text = (max: number) => z.string().trim().max(max);

export const FIELD_TYPES = ["string", "text", "email", "number", "integer", "boolean", "map", "json", "list", "connection", "datetime"] as const;
export const CONNECTION_KINDS = ["gmail"] as const;
export type Field = {
  type: (typeof FIELD_TYPES)[number];
  label?: string;
  description?: string;
  required?: boolean;
  default?: unknown;
  min?: number;
  max?: number;
  enum?: string[];
  input?: boolean;
  connection?: (typeof CONNECTION_KINDS)[number];
  items?: Record<string, Field>;
};
const fieldSchema: z.ZodType<Field> = z.lazy(() =>
  z
    .object({
      type: z.enum(FIELD_TYPES),
      label: text(80).optional(),
      description: text(300).optional(),
      required: z.boolean().optional(),
      default: z.unknown().optional(),
      min: z.number().optional(),
      max: z.number().optional(),
      enum: z.array(text(80)).max(50).optional(),
      // On a table: false for a field only workflows set (status, thread_id). Default true.
      input: z.boolean().optional(),
      connection: z.enum(CONNECTION_KINDS).optional(),
      // A list of objects: the fields of each item.
      items: z.record(name, fieldSchema).optional(),
    })
    .strict(),
);
const fields = (max: number) => z.record(name, fieldSchema).refine((f) => Object.keys(f).length <= max, `At most ${max} fields`);

const rule = z.object({ check: z.string(), message: text(300), path: text(80).optional() }).strict();
const steps = z.array(z.record(z.string(), z.unknown())).max(100);

const tableSchema = z
  .object({
    label: text(80).optional(),
    scope: z.enum(["instance", "workspace"]).default("instance"),
    fields: fields(40),
    // One field whose value is unique in the table (compared lowercased): an email address.
    unique: name.optional(),
    unique_message: text(200).optional(),
    // Rows that aren't added, and why ({{ row.… }} is the row being added).
    skip: z.array(z.object({ when: z.string(), reason: z.string().max(300) }).strict()).max(10).optional(),
    // Said after rows are added: value is an expression over `rows` (those added); when it holds,
    // message (a template that can use `value`) is returned as a warning.
    warnings: z.array(z.object({ value: z.string().optional(), when: z.string(), message: z.string().max(500) }).strict()).max(5).optional(),
    // The field that holds a row's state, for counts.
    status: name.optional(),
    max_rows: z.number().int().min(1).max(1_000_000).optional(),
  })
  .strict();

const triggerSchema = z.union([
  z.object({ insert: name, when: z.string().optional() }).strict(),
  z.object({ every: z.number().int().min(1).max(10_080), when_paused: z.boolean().optional() }).strict(),
  z.object({ manual: z.literal(true), inputs: fields(20).optional() }).strict(),
  z.object({ webhook: z.literal(true) }).strict(),
]);
const workflowSchema = z
  .object({
    label: text(80).optional(),
    description: text(500).optional(),
    trigger: triggerSchema,
    // Messages that end the workflow whenever it is waiting or held: on_signal runs, with `signal`.
    signals: z.array(name).max(20).optional(),
    on_signal: steps.optional(),
    steps,
  })
  .strict();

const viewSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("stats"),
      label: text(80).optional(),
      table: name.optional(),
      by: name.optional(),
      items: z.array(z.object({ label: text(80), value: z.string() }).strict()).max(12).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("table"),
      table: name,
      label: text(80).optional(),
      columns: z.array(z.object({ field: name.optional(), value: z.string().optional(), label: text(80) }).strict()).min(1).max(12),
      commands: z.array(name).max(6).optional(),
      add: z.boolean().optional(),
      limit: z.number().int().min(1).max(500).optional(),
    })
    .strict(),
  z.object({ type: z.literal("log"), label: text(80).optional(), limit: z.number().int().min(1).max(200).optional() }).strict(),
]);

export const manifestSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9-]{1,47}$/, "key: lowercase letters, digits and -"),
    name: text(80).min(2),
    description: text(1000).default(""),
    version: z.number().int().min(1).default(1),
    consts: z.record(name, z.unknown()).optional(),
    settings: fields(30).default({}),
    rules: z.array(rule).max(20).optional(),
    start_rules: z.array(rule).max(10).optional(),
    tables: z.record(name, tableSchema).refine((t) => Object.keys(t).length <= 20, "At most 20 tables").default({}),
    workflows: z.record(name, workflowSchema).refine((w) => Object.keys(w).length <= 20, "At most 20 workflows").default({}),
    routines: z.record(name, z.object({ params: z.array(name).max(10).optional(), steps }).strict()).optional(),
    commands: z
      .record(name, z.object({ table: name, label: text(40), description: text(300).optional(), confirm: text(200).optional(), steps }).strict())
      .optional(),
    links: z
      .record(
        name,
        z
          .object({
            table: name,
            title: text(80),
            confirm: z.string().max(500),
            button: text(40),
            done: z.string().max(500),
            // When this holds, the page says `done` without asking again.
            done_when: z.string().optional(),
            steps,
          })
          .strict(),
      )
      .optional(),
    views: z.array(viewSchema).max(12).default([]),
    summary: z.record(name, z.string()).optional(),
  })
  .strict();
export type Manifest = z.infer<typeof manifestSchema>;
export type Table = z.infer<typeof tableSchema>;
export type Workflow = z.infer<typeof workflowSchema>;
export type Step = Record<string, unknown>;

// Actions: what a workflow does outside OrbytLink. Implemented in connectors.ts.
export const ACTIONS: Record<string, { args: string[]; optional: string[]; writes: boolean; description: string }> = {
  "gmail.send": {
    args: ["connection", "to", "subject", "text"],
    optional: ["toName", "threadId", "inReplyTo", "unsubscribeUrl"],
    writes: true,
    description: "Send a plain-text email from a Gmail connection. Returns {messageId, threadId}. Never sent twice, even after a crash.",
  },
  "gmail.thread": {
    args: ["connection", "threadId"],
    optional: ["after"],
    writes: false,
    description: "What happened in a Gmail thread after `after` (ms): {replied, bounced, autoReplies}.",
  },
  function: {
    args: ["name"],
    optional: ["input"],
    writes: true,
    description: "Run one of the workspace's functions (orbytlink__save_function) with input; returns what its run() returned.",
  },
  tool: {
    args: ["name"],
    optional: ["arguments"],
    writes: true,
    description: "Call any tool of the workspace's connected apps or OrbytLink's own (orbytlink__ai_generate…). Returns its JSON result, or {text}.",
  },
};

// The keys a step can have. Exactly one main key names the step's kind.
const STEP_KINDS: Record<string, string[]> = {
  set: [],
  reload: [],
  query: ["as"],
  update: [],
  insert: ["as"],
  if: ["then", "else"],
  loop: ["while", "max"],
  break: [],
  for_each: ["as", "do"],
  wait: [],
  quota: [],
  action: ["args", "as", "catch", "label", "on_hold"],
  signal: [],
  start: [],
  log: [],
  call: ["with"],
  finish: [],
  fail: [],
};
const DURABLE_ONLY = new Set(["wait", "quota", "action"]);
export const stepKind = (s: Step) => Object.keys(s).find((k) => k in STEP_KINDS)!;

// ── Checking a manifest ──────────────────────────────────────────────────────
export class ManifestError extends Error {
  status = 400;
  safe = true;
  constructor(public issues: string[]) {
    super(issues.slice(0, 20).join("; "));
  }
}
const BUILT_IN_VARS = ["settings", "app", "consts", "row", "input", "signal", "rows", "item", "value"];
const MAX_STEPS = 400;

type Ctx = { m: Manifest; issues: string[]; defined: Set<string>; used: Map<string, string>; count: number };
function expression(ctx: Ctx, src: unknown, at: string, kind: "expr" | "template" = "expr"): Ast | Template | undefined {
  if (typeof src !== "string") {
    // A plain JSON value in place of an expression: numbers, booleans and null are fine.
    if (kind === "expr" && (typeof src === "number" || typeof src === "boolean" || src === null)) return undefined;
    ctx.issues.push(`${at}: expected ${kind === "expr" ? "an expression" : "text"}`);
    return undefined;
  }
  try {
    const ast = kind === "expr" ? parse(src) : templateOf(src);
    const { fns, vars } = namesIn(ast);
    for (const f of fns) if (!KNOWN_FNS.has(f)) ctx.issues.push(`${at}: unknown function ${f}()`);
    for (const v of vars) if (!ctx.used.has(v)) ctx.used.set(v, at);
    return ast;
  } catch (error) {
    ctx.issues.push(`${at}: ${error instanceof ExprError ? error.message : String(error)}`);
    return undefined;
  }
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function checkTableRef(ctx: Ctx, table: unknown, at: string) {
  if (typeof table !== "string" || !ctx.m.tables[table]) ctx.issues.push(`${at}: no table "${String(table)}"`);
  return typeof table === "string" ? ctx.m.tables[table] : undefined;
}
function checkValues(ctx: Ctx, values: unknown, at: string, table?: Table) {
  if (!isObj(values)) return void ctx.issues.push(`${at}: expected an object of field: expression`);
  for (const [k, v] of Object.entries(values)) {
    if (table && !table.fields[k]) ctx.issues.push(`${at}.${k}: the table has no field "${k}"`);
    expression(ctx, v, `${at}.${k}`);
  }
}

function checkSteps(ctx: Ctx, list: unknown, at: string, mode: { durable: boolean; inLoop: boolean; workflow?: string; rowTable?: string }) {
  if (!Array.isArray(list)) return void ctx.issues.push(`${at}: expected a list of steps`);
  list.forEach((raw, i) => {
    const p = `${at}[${i}]`;
    if (++ctx.count > MAX_STEPS) return;
    if (!isObj(raw)) return void ctx.issues.push(`${p}: a step is an object`);
    const kinds = Object.keys(raw).filter((k) => k in STEP_KINDS);
    if (kinds.length !== 1) return void ctx.issues.push(`${p}: a step needs exactly one of ${Object.keys(STEP_KINDS).join(", ")}`);
    const kind = kinds[0];
    for (const k of Object.keys(raw)) if (k !== kind && !STEP_KINDS[kind].includes(k)) ctx.issues.push(`${p}: "${k}" doesn't belong in a ${kind} step`);
    if (DURABLE_ONLY.has(kind) && !mode.durable) ctx.issues.push(`${p}: ${kind} can only run in a workflow, not in a command or link`);
    const v = raw[kind];
    const as = raw.as;
    if (as !== undefined) {
      if (typeof as !== "string" || !NAME.test(as)) ctx.issues.push(`${p}.as: a variable name`);
      else ctx.defined.add(as);
    }
    switch (kind) {
      case "set":
        if (!isObj(v)) ctx.issues.push(`${p}.set: expected {name: expression}`);
        else
          for (const [k, e] of Object.entries(v)) {
            if (!NAME.test(k) || BUILT_IN_VARS.includes(k)) ctx.issues.push(`${p}.set.${k}: not a name you can set`);
            ctx.defined.add(k);
            expression(ctx, e, `${p}.set.${k}`);
          }
        break;
      case "reload":
        if (v !== true) ctx.issues.push(`${p}.reload: true`);
        break;
      case "query":
        if (!isObj(v)) ctx.issues.push(`${p}.query: expected {table, where?, filter?, order?, limit?}`);
        else {
          const t = checkTableRef(ctx, v.table, `${p}.query.table`);
          if (v.where !== undefined) checkValues(ctx, v.where, `${p}.query.where`, t);
          if (v.filter !== undefined) {
            const ast = expression(ctx, v.filter, `${p}.query.filter`);
            // Filters run in SQLite (filter.ts): the row's part can only use pure functions.
            const issue = ast && !Array.isArray(ast) ? filterIssue(ast) : undefined;
            if (issue) ctx.issues.push(`${p}.query.filter: ${issue}`);
          }
          if (v.order !== undefined && (typeof v.order !== "string" || (t && !t.fields[v.order] && !["created_at", "updated_at"].includes(v.order))))
            ctx.issues.push(`${p}.query.order: a field of the table`);
          if (v.limit !== undefined && !(Number.isInteger(v.limit) && (v.limit as number) >= 1 && (v.limit as number) <= 1000)) ctx.issues.push(`${p}.query.limit: 1 to 1000`);
          for (const k of Object.keys(v)) if (!["table", "where", "filter", "order", "desc", "limit", "one"].includes(k)) ctx.issues.push(`${p}.query.${k}: unknown`);
        }
        if (as === undefined) ctx.issues.push(`${p}: a query needs "as"`);
        break;
      case "update":
      case "insert": {
        if (!isObj(v)) {
          ctx.issues.push(`${p}.${kind}: expected an object`);
          break;
        }
        const t =
          v.table === undefined && kind === "update" ? (v.row === undefined && mode.rowTable ? ctx.m.tables[mode.rowTable] : undefined) : checkTableRef(ctx, v.table, `${p}.${kind}.table`);
        if (v.row !== undefined) expression(ctx, v.row, `${p}.${kind}.row`);
        if (kind === "update") checkValues(ctx, v.set, `${p}.update.set`, t);
        else {
          checkValues(ctx, v.values, `${p}.insert.values`, t);
          if (v.on_conflict !== undefined && !["ignore", "update"].includes(String(v.on_conflict))) ctx.issues.push(`${p}.insert.on_conflict: ignore or update`);
        }
        for (const k of Object.keys(v)) if (!["table", "row", "set", "values", "on_conflict"].includes(k)) ctx.issues.push(`${p}.${kind}.${k}: unknown`);
        break;
      }
      case "if":
        expression(ctx, v, `${p}.if`);
        checkSteps(ctx, raw.then ?? [], `${p}.then`, mode);
        if (raw.else !== undefined) checkSteps(ctx, raw.else, `${p}.else`, mode);
        break;
      case "loop":
        if (raw.while !== undefined) expression(ctx, raw.while, `${p}.while`);
        if (raw.max !== undefined && !(Number.isInteger(raw.max) && (raw.max as number) >= 1 && (raw.max as number) <= 10_000)) ctx.issues.push(`${p}.max: 1 to 10000`);
        checkSteps(ctx, v, `${p}.loop`, { ...mode, inLoop: true });
        break;
      case "break":
        if (!mode.inLoop) ctx.issues.push(`${p}: break outside a loop`);
        break;
      case "for_each":
        expression(ctx, v, `${p}.for_each`);
        if (as === undefined) ctx.issues.push(`${p}: for_each needs "as"`);
        checkSteps(ctx, raw.do, `${p}.do`, { ...mode, inLoop: true });
        break;
      case "wait":
        if (!isObj(v) || (v.for === undefined) === (v.until === undefined)) ctx.issues.push(`${p}.wait: give for (ms, e.g. days(2)) or until (a time in ms)`);
        else expression(ctx, v.for ?? v.until, `${p}.wait.${v.for !== undefined ? "for" : "until"}`);
        break;
      case "quota":
        if (!isObj(v) || typeof v.name !== "string" || !NAME.test(v.name)) ctx.issues.push(`${p}.quota: {name, limit, per}`);
        else {
          expression(ctx, v.limit, `${p}.quota.limit`);
          if (!["day", "hour"].includes(String(v.per ?? "day"))) ctx.issues.push(`${p}.quota.per: day or hour`);
          if (v.message !== undefined) expression(ctx, v.message, `${p}.quota.message`, "template");
        }
        break;
      case "action": {
        const spec = typeof v === "string" ? ACTIONS[v] : undefined;
        if (!spec) {
          ctx.issues.push(`${p}.action: one of ${Object.keys(ACTIONS).join(", ")}`);
          break;
        }
        const args = raw.args;
        if (!isObj(args)) {
          ctx.issues.push(`${p}.args: expected {name: expression}`);
          break;
        }
        for (const a of spec.args) if (!(a in args)) ctx.issues.push(`${p}.args.${a}: required by ${v}`);
        for (const [k, e] of Object.entries(args)) {
          if (!spec.args.includes(k) && !spec.optional.includes(k)) ctx.issues.push(`${p}.args.${k}: ${v} doesn't take it`);
          expression(ctx, e, `${p}.args.${k}`);
        }
        if (raw.label !== undefined) expression(ctx, raw.label, `${p}.label`, "template");
        if (raw.catch !== undefined && typeof raw.catch !== "boolean") ctx.issues.push(`${p}.catch: true or false`);
        if (raw.on_hold !== undefined && !["wait", "skip"].includes(String(raw.on_hold))) ctx.issues.push(`${p}.on_hold: wait or skip`);
        break;
      }
      case "signal":
      case "start":
        if (!isObj(v) || typeof v.workflow !== "string" || !ctx.m.workflows[v.workflow]) ctx.issues.push(`${p}.${kind}.workflow: a workflow of this app`);
        else {
          const target = ctx.m.workflows[v.workflow];
          if (!("insert" in target.trigger)) ctx.issues.push(`${p}.${kind}: only a workflow started by rows (trigger insert) can be ${kind === "signal" ? "signalled" : "started for a row"}`);
          if (v.row !== undefined) expression(ctx, v.row, `${p}.${kind}.row`);
          if (kind === "signal") expression(ctx, v.signal, `${p}.signal.signal`);
        }
        break;
      case "log":
        if (!isObj(v)) ctx.issues.push(`${p}.log: {kind, detail?}`);
        else {
          expression(ctx, v.kind, `${p}.log.kind`, "template");
          if (v.detail !== undefined) expression(ctx, v.detail, `${p}.log.detail`, "template");
          if (v.row !== undefined) expression(ctx, v.row, `${p}.log.row`);
        }
        break;
      case "call": {
        const r = typeof v === "string" ? ctx.m.routines?.[v] : undefined;
        if (!r) ctx.issues.push(`${p}.call: a routine of this app`);
        else {
          if (raw.with !== undefined && !isObj(raw.with)) ctx.issues.push(`${p}.with: {param: expression}`);
          for (const [k, e] of Object.entries((raw.with as Record<string, unknown>) ?? {})) {
            if (!(r.params ?? []).includes(k)) ctx.issues.push(`${p}.with.${k}: the routine has no parameter "${k}"`);
            expression(ctx, e, `${p}.with.${k}`);
          }
        }
        break;
      }
      case "finish":
        if (v !== null) expression(ctx, v, `${p}.finish`);
        break;
      case "fail":
        expression(ctx, v, `${p}.fail`, "template");
        break;
    }
  });
}

// Routines may call each other but not in a cycle.
function routineCycles(m: Manifest, issues: string[]) {
  const calls = (list: unknown, out: Set<string>) => {
    if (!Array.isArray(list)) return;
    for (const s of list) {
      if (!isObj(s)) continue;
      if (typeof s.call === "string") out.add(s.call);
      for (const k of ["then", "else", "loop", "do"]) calls(s[k], out);
    }
  };
  const graph = new Map<string, Set<string>>();
  for (const [n, r] of Object.entries(m.routines ?? {})) {
    const s = new Set<string>();
    calls(r.steps, s);
    graph.set(n, s);
  }
  const seen = new Set<string>();
  const visit = (n: string, path: string[]): void => {
    if (path.includes(n)) return void issues.push(`routines: ${[...path, n].join(" → ")} calls itself`);
    if (seen.has(n)) return;
    seen.add(n);
    for (const next of graph.get(n) ?? []) visit(next, [...path, n]);
  };
  for (const n of graph.keys()) visit(n, []);
}

export function checkManifest(raw: unknown): Manifest {
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) throw new ManifestError(parsed.error.issues.map((i) => `${i.path.join(".") || "manifest"}: ${i.message}`));
  const m = parsed.data;
  const issues: string[] = [];
  const ctx: Ctx = { m, issues, defined: new Set(BUILT_IN_VARS), used: new Map(), count: 0 };
  for (const [n, f] of Object.entries(m.settings)) {
    if (f.type === "connection" && !f.connection) issues.push(`settings.${n}: a connection field names its kind (connection: "gmail")`);
    if (f.type === "list" && f.items) for (const [k, x] of Object.entries(f.items)) if (x.type === "list") issues.push(`settings.${n}.items.${k}: lists can't nest`);
  }
  for (const [n, t] of Object.entries(m.tables)) {
    if (t.unique && !t.fields[t.unique]) issues.push(`tables.${n}.unique: no field "${t.unique}"`);
    if (t.status && !t.fields[t.status]) issues.push(`tables.${n}.status: no field "${t.status}"`);
    for (const k of Object.keys(t.fields)) if (["id", "created_at", "updated_at"].includes(k)) issues.push(`tables.${n}.fields.${k}: reserved`);
    t.skip?.forEach((s, i) => {
      expression(ctx, s.when, `tables.${n}.skip[${i}].when`);
      expression(ctx, s.reason, `tables.${n}.skip[${i}].reason`, "template");
    });
    t.warnings?.forEach((w, i) => {
      if (w.value !== undefined) expression(ctx, w.value, `tables.${n}.warnings[${i}].value`);
      expression(ctx, w.when, `tables.${n}.warnings[${i}].when`);
      expression(ctx, w.message, `tables.${n}.warnings[${i}].message`, "template");
    });
  }
  m.rules?.forEach((r, i) => expression(ctx, r.check, `rules[${i}].check`));
  m.start_rules?.forEach((r, i) => expression(ctx, r.check, `start_rules[${i}].check`));
  for (const [n, r] of Object.entries(m.routines ?? {})) {
    for (const p of r.params ?? []) ctx.defined.add(p);
    ctx.count = 0;
    checkSteps(ctx, r.steps, `routines.${n}.steps`, { durable: true, inLoop: false });
  }
  for (const [n, w] of Object.entries(m.workflows)) {
    ctx.count = 0;
    const tr = w.trigger;
    if ("insert" in tr) {
      checkTableRef(ctx, tr.insert, `workflows.${n}.trigger.insert`);
      if (tr.when !== undefined) expression(ctx, tr.when, `workflows.${n}.trigger.when`);
    }
    if (w.on_signal && !w.signals?.length) issues.push(`workflows.${n}.on_signal: list the signals it handles`);
    const rowTable = "insert" in tr ? tr.insert : undefined;
    checkSteps(ctx, w.steps, `workflows.${n}.steps`, { durable: true, inLoop: false, workflow: n, rowTable });
    if (w.on_signal) {
      checkSteps(ctx, w.on_signal, `workflows.${n}.on_signal`, { durable: true, inLoop: false, rowTable });
      for (const s of new Set(JSON.stringify(w.on_signal).match(/"(wait|quota)":/g) ?? [])) issues.push(`workflows.${n}.on_signal: ${s.slice(1, -2)} can't run while handling a signal`);
    }
    if (ctx.count > MAX_STEPS) issues.push(`workflows.${n}: more than ${MAX_STEPS} steps`);
  }
  for (const [n, c] of Object.entries(m.commands ?? {})) {
    checkTableRef(ctx, c.table, `commands.${n}.table`);
    ctx.count = 0;
    checkSteps(ctx, c.steps, `commands.${n}.steps`, { durable: false, inLoop: false, rowTable: c.table });
  }
  for (const [n, l] of Object.entries(m.links ?? {})) {
    checkTableRef(ctx, l.table, `links.${n}.table`);
    if (l.done_when !== undefined) expression(ctx, l.done_when, `links.${n}.done_when`);
    for (const k of ["title", "confirm", "button", "done"] as const) expression(ctx, l[k], `links.${n}.${k}`, "template");
    ctx.count = 0;
    checkSteps(ctx, l.steps, `links.${n}.steps`, { durable: false, inLoop: false, rowTable: l.table });
  }
  m.views.forEach((v, i) => {
    if (v.type === "stats") {
      if (v.table) checkTableRef(ctx, v.table, `views[${i}].table`);
      if (v.by && v.table && !m.tables[v.table]?.fields[v.by]) issues.push(`views[${i}].by: no field "${v.by}"`);
      v.items?.forEach((it, j) => expression(ctx, it.value, `views[${i}].items[${j}].value`));
    }
    if (v.type === "table") {
      const t = checkTableRef(ctx, v.table, `views[${i}].table`);
      v.columns.forEach((c, j) => {
        if ((c.field === undefined) === (c.value === undefined)) issues.push(`views[${i}].columns[${j}]: give field or value`);
        if (c.field && t && !t.fields[c.field] && !["id", "created_at", "updated_at"].includes(c.field)) issues.push(`views[${i}].columns[${j}].field: no field "${c.field}"`);
        if (c.value) expression(ctx, c.value, `views[${i}].columns[${j}].value`);
      });
      for (const c of v.commands ?? []) if (m.commands?.[c]?.table !== v.table) issues.push(`views[${i}].commands: "${c}" is not a command on ${v.table}`);
    }
  });
  for (const [n, e] of Object.entries(m.summary ?? {})) expression(ctx, e, `summary.${n}`);
  routineCycles(m, issues);
  for (const [v, at] of ctx.used) if (!ctx.defined.has(v)) issues.push(`${at}: "${v}" is never set (set it with a set step, or "as")`);
  if (issues.length) throw new ManifestError(issues);
  return m;
}

// ── Values people give: settings and rows ────────────────────────────────────
// A value checked against a field. Returns the value to store, or throws with a message.
export function fieldValue(f: Field, v: unknown, at: string, connections?: (kind: string) => string[]): unknown {
  const fail = (msg: string): never => {
    throw new ManifestError([`${at}: ${msg}`]);
  };
  if (v === undefined || v === null || v === "") {
    if (f.default !== undefined) return structuredClone(f.default);
    if (f.required) fail(f.type === "connection" ? "choose a connection" : "required");
    return f.type === "list" ? [] : f.type === "map" ? {} : f.type === "boolean" ? false : null;
  }
  const range = (n: number, what: string) => {
    if (f.min !== undefined && n < f.min) fail(`at least ${f.min}${what}`);
    if (f.max !== undefined && n > f.max) fail(`at most ${f.max}${what}`);
  };
  switch (f.type) {
    case "string":
    case "text": {
      if (typeof v !== "string" && typeof v !== "number") fail("text expected");
      const s = String(v).trim();
      range(s.length, " characters");
      if (s.length > (f.type === "text" ? 20_000 : 1000)) fail("too long");
      if (f.enum && !f.enum.includes(s)) fail(`one of ${f.enum.join(", ")}`);
      return s;
    }
    case "email": {
      const s = String(v).trim().toLowerCase();
      if (s.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) fail("Invalid email address");
      return s;
    }
    case "number":
    case "integer":
    case "datetime": {
      const n = typeof v === "string" && f.type === "datetime" ? Date.parse(v) : Number(v);
      if (!Number.isFinite(n)) fail("a number expected");
      if (f.type === "integer" && !Number.isInteger(n)) fail("a whole number expected");
      range(n, "");
      return n;
    }
    case "boolean":
      if (typeof v !== "boolean") fail("true or false");
      return v;
    case "map": {
      if (!isObj(v)) fail("an object of name: text");
      const entries = Object.entries(v as object);
      if (entries.length > 30) fail("at most 30 values");
      return Object.fromEntries(
        entries.map(([k, x]) => {
          if (!MAP_KEY.test(k)) fail(`"${k}": names use lowercase letters, digits and _`);
          if (typeof x !== "string" && typeof x !== "number" && typeof x !== "boolean") fail(`${k}: text expected`);
          return [k, String(x).slice(0, 1000)];
        }),
      );
    }
    case "json":
      if (JSON.stringify(v).length > 50_000) fail("too large");
      return structuredClone(v);
    case "list": {
      if (!Array.isArray(v)) fail("a list expected");
      const l = v as unknown[];
      range(l.length, " items");
      if (l.length > 200) fail("at most 200 items");
      return f.items ? l.map((x, i) => objectValue(f.items!, x, `${at}.${i}`, connections)) : l.map((x) => structuredClone(x));
    }
    case "connection": {
      const id = String(v);
      if (connections && !connections(f.connection!).includes(id)) fail(`choose one of this workspace's ${f.connection === "gmail" ? "Gmail connections" : "connections"}`);
      return id;
    }
  }
}
export function objectValue(fs: Record<string, Field>, v: unknown, at: string, connections?: (kind: string) => string[], onlyInput = false) {
  if (!isObj(v)) throw new ManifestError([`${at || "input"}: an object expected`]);
  const out: Record<string, unknown> = {};
  for (const [k, f] of Object.entries(fs)) {
    if (onlyInput && f.input === false) {
      out[k] = f.default !== undefined ? structuredClone(f.default) : null;
      continue;
    }
    out[k] = fieldValue(f, v[k], at ? `${at}.${k}` : k, connections);
  }
  return out;
}
