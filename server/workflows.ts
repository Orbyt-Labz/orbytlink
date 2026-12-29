import { mayUse, requirePlan } from "./limits.js";
import { runFunction } from "./functions.js";
import { READ_NAME } from "./hints.js";
import { checkService, chargeService } from "./service-charges.js";
import { MCP_CALL } from "./catalog.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Store, Row } from "./store.js";
import type { ServiceAdapters } from "./adapters.js";
import type { Identity } from "./schema.js";
import { callGatewayTool, callStoredApi, gatewayTools, visibleWorkflowTools, API_REQUEST_TOOL } from "./gateway.js";
import { DBOS } from "@dbos-inc/dbos-sdk";
import { durableReady, durableStopping, holdIfStopping, onDurableStop, trackRun, WORKFLOW_QUEUE } from "./durable.js";
import { credentialFor } from "./oauth.js";
import { scheduleFailed } from "./workflow-alerts.js";
import { identityFor } from "./orgs.js";
import { AI_TOOL, aiInputSchema, generate } from "./ai.js";
import { BROWSER_TOOL, browse, browseText, browserInputSchema } from "./browser.js";
import { INSTANT_CALL, callInstant, instantCallSchema } from "./instant.js";
import { MAPS_TOOL, SCRAPE_TOOL, mapsInputSchema, scrape, scrapeInputSchema, scrapeMaps } from "./scraper.js";
import { cacheGet, cacheKey, cachePut, dropCheckpoint, ensure as ensureData, loadCheckpoint, loadState, logStep, pruneWorkflowData, saveCheckpoint, saveState, trimLogs } from "./workflow-data.js";

// A workflow is a fixed, ordered list of tool calls on this gateway. Arguments are templates
// that can use the run's inputs, earlier steps' results and, inside a loop, the current item;
// nothing is decided by a model at run time, so a run does the same thing every time and each
// step is logged. A step can be an app tool, a stored API (orbytlink__api_request, which is also
// how a person adds their own AI model call) or another workflow.
const ident = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "Use lowercase letters, digits and underscores, starting with a letter");
const template = z.string().max(4000);
const jsonPath = z.string().max(200).regex(/^[A-Za-z0-9_.-]*$/, "Use a dotted path, e.g. items.0.name");
const condition = z.object({
  value: template,
  op: z.enum(["truthy", "falsy", "equals", "not_equals", "contains", "not_contains"]).default("truthy"),
  to: template.default(""),
});
const step = z.object({
  id: ident,
  tool: z.string().min(1).max(64),
  args: z.record(z.string().max(64), template).refine((v) => Object.keys(v).length <= 30, "Use at most 30 arguments").default({}),
  // Run the step once per item of a list (a template that resolves to an array); {{item}} is the item.
  forEach: template.optional(),
  // Run the step only when the condition holds; otherwise it is skipped and the run goes on.
  when: condition.optional(),
  retries: z.number().int().min(0).max(3).default(0),
  // Running it twice does no harm (a read, or an update that sets the same value), so a retry may
  // follow any error. Otherwise a step that changes things is retried only when it surely didn't run.
  repeatable: z.boolean().default(false),
  onError: z.enum(["stop", "continue"]).default("stop"),
  // A judgment step (tool "judge"): who decides, overriding the workflow's preset.
  mode: z.enum(["ai", "agent"]).optional(),
  // Reuse this step's result for this many seconds when it is called again with the same arguments
  // (for reads: a step that changes something should not be cached).
  cache: z.number().int().min(0).max(86_400).default(0),
  // Values to remember for the next run, set after the step succeeds; read back with {{state.name}}.
  remember: z.record(ident, template).refine((v) => Object.keys(v).length <= 10, "Remember at most 10 values per step").default({}),
});
// A step whose tool is "judge" is a decision rather than a call: args.prompt says what to decide
// (a template over earlier results) and args.returns what shape the answer takes.
export const JUDGE = "judge";
export const DEFAULT_JUDGE_MODEL = "anthropic/claude-haiku-4.5";
// The run screen, written once when the workflow is created (by the agent or in the editor) and
// drawn by one fixed renderer in the console. It is data, never code.
export const fieldTypes = ["text", "textarea", "number", "date", "email", "url", "select", "checkbox"] as const;
export const outputViews = ["auto", "text", "table", "list", "cards", "stats", "json"] as const;
const ui = z.object({
  inputs: z
    .record(
      ident,
      z.object({
        label: z.string().trim().max(80).optional(),
        type: z.enum(fieldTypes).default("text"),
        options: z.array(z.string().max(100)).max(30).optional(),
        placeholder: z.string().max(200).optional(),
      }),
    )
    .default({}),
  output: z
    .object({
      from: ident.optional(),
      path: jsonPath.default(""),
      view: z.enum(outputViews).default("auto"),
      columns: z.array(z.object({ key: jsonPath, label: z.string().trim().max(60) })).max(8).optional(),
      title: jsonPath.optional(),
      subtitle: jsonPath.optional(),
      link: jsonPath.optional(),
    })
    .default({ path: "", view: "auto" }),
});
const validZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};
export const scheduleSchema = z.object({
  every: z.enum(["hour", "day", "weekday", "week"]),
  // HH:MM in the schedule's time zone; an hourly schedule uses only the minutes.
  at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM, e.g. 09:00"),
  day: z.number().int().min(0).max(6).optional(),
  timezone: z.string().max(64).refine(validZone, "Unknown time zone").default("UTC"),
  inputs: z.record(ident, z.string().max(4000)).default({}),
});
export const workflowSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(300).default(""),
    inputs: z
      .array(z.object({ name: ident, description: z.string().trim().max(200).default(""), required: z.boolean().default(true) }))
      .max(10)
      .default([]),
    steps: z.array(step).min(1, "Add at least one step").max(20),
    enabled: z.boolean().default(false),
    // "private" workflows belong to the person who made them: only their agents see the tool.
    visibility: z.enum(["workspace", "private"]).default("workspace"),
    ui: ui.optional(),
    schedule: scheduleSchema.nullable().optional(),
    // Keep the latest result (per person) so the run screen can show it again.
    keepLastResult: z.boolean().default(false),
    // Keep what went into and came out of each step of the latest runs (truncated, for debugging).
    logData: z.boolean().default(true),
    // Who makes judgment calls by default: an AI model with a fixed prompt (automatic, uses AI
    // credit), or the agent / person running it (the run pauses and asks).
    judgment: z.enum(["ai", "agent"]).default("agent"),
    judgeModel: z.string().trim().min(3).max(120).default(DEFAULT_JUDGE_MODEL),
    // Free notes kept with the workflow (the prose of its workflow_<name>.md).
    notes: z.string().max(20_000).default(""),
  })
  .superRefine((w, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
    const inputs = new Set(w.inputs.map((i) => i.name));
    if (inputs.size !== w.inputs.length) issue(["inputs"], "Input names must be unique");
    const seen = new Set<string>();
    w.steps.forEach((s, i) => {
      if (seen.has(s.id)) issue(["steps", i, "id"], "Step ids must be unique");
      const check = (value: string, path: (string | number)[], allowItem: boolean) => {
        for (const ref of references(value)) {
          if (ref.kind === "input" && !inputs.has(ref.name)) issue(path, `Unknown input "${ref.name}"`);
          if (ref.kind === "steps" && !seen.has(ref.name)) issue(path, `"${ref.name}" is not an earlier step`);
          if (ref.kind === "item" && !allowItem) issue(path, "{{item}} works only in a step with For each");
        }
      };
      for (const [key, value] of Object.entries(s.args)) check(value, ["steps", i, "args", key], !!s.forEach);
      if (s.forEach) check(s.forEach, ["steps", i, "forEach"], false);
      if (s.tool === JUDGE) {
        if (!s.args.prompt?.trim()) issue(["steps", i, "args", "prompt"], "A judgment step needs a prompt: what to decide");
        if (s.forEach) issue(["steps", i, "forEach"], "A judgment step can't loop");
      }
      if (s.tool === JUDGE && s.cache) issue(["steps", i, "cache"], "A decision can't be cached");
      if (s.tool === JUDGE && Object.keys(s.remember).length) issue(["steps", i, "remember"], "A decision step can't save values; save them in the step after it");
      for (const [key, value] of Object.entries(s.remember)) {
        for (const ref of references(value)) {
          if (ref.kind === "input" && !inputs.has(ref.name)) issue(["steps", i, "remember", key], `Unknown input "${ref.name}"`);
          if (ref.kind === "steps" && !seen.has(ref.name) && ref.name !== s.id) issue(["steps", i, "remember", key], `"${ref.name}" is not an earlier step`);
          if (ref.kind === "item") issue(["steps", i, "remember", key], "{{item}} can't be saved");
        }
      }
      if (s.when) {
        check(s.when.value, ["steps", i, "when", "value"], false);
        check(s.when.to, ["steps", i, "when", "to"], false);
      }
      seen.add(s.id);
    });
    for (const name of Object.keys(w.ui?.inputs || {})) if (!inputs.has(name)) issue(["ui", "inputs", name], `Unknown input "${name}"`);
    const from = w.ui?.output.from;
    if (from && !seen.has(from)) issue(["ui", "output", "from"], `Unknown step "${from}"`);
    if (w.schedule) {
      if (w.schedule.every === "week" && w.schedule.day === undefined) issue(["schedule", "day"], "Choose a day for a weekly schedule");
      for (const i of w.inputs)
        if (i.required && !w.schedule.inputs[i.name]?.trim()) issue(["schedule", "inputs", i.name], `A scheduled run needs a value for "${i.name}"`);
    }
  });
export type Workflow = z.infer<typeof workflowSchema>;

// A trailing "?" ({{steps.find.json.phone?}}) says the value may be missing.
const PLACEHOLDER = /\{\{\s*(?:(input|steps|state)\.([a-z][a-z0-9_]*)(?:\.(text|json)((?:\.[A-Za-z0-9_-]+)*))?|(item)((?:\.[A-Za-z0-9_-]+)*))(\?)?\s*\}\}/g;
function references(value: string) {
  return [...value.matchAll(PLACEHOLDER)].map((m) => (m[5] ? { kind: "item" as const, name: "" } : { kind: m[1] as "input" | "steps" | "state", name: m[2] }));
}

type StepResult = { text: string; json?: unknown };
const textOf = (result: any) =>
  Array.isArray(result?.content)
    ? result.content.filter((c: any) => c?.type === "text").map((c: any) => c.text).join("\n")
    : typeof result === "string"
      ? result
      : JSON.stringify(result);
function parseJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
export const at = (value: unknown, path: string) =>
  path
    .split(".")
    .filter(Boolean)
    .reduce<any>((v, k) => (v == null ? undefined : v[/^\d+$/.test(k) && Array.isArray(v) ? Number(k) : k]), value);

// A template that is exactly one placeholder keeps the value's type; anything else is text.
export function render(value: string, inputs: Record<string, unknown>, steps: Record<string, StepResult>, item?: unknown, state: Record<string, string> = {}): unknown {
  const resolve = (m: RegExpMatchArray | string[]) => {
    if (m[5]) return at(item, m[6] || "");
    if (m[1] === "input") return inputs[m[2]];
    if (m[1] === "state") {
      const v = state[m[2]];
      return v === undefined || m[3] !== "json" ? v : at(parseJson(v), m[4] || "");
    }
    const s = steps[m[2]];
    if (!s) return undefined;
    return m[3] === "json" ? at(s.json, m[4] || "") : s.text;
  };
  const trimmed = value.trim();
  const whole = [...trimmed.matchAll(PLACEHOLDER)];
  if (whole.length === 1 && whole[0][0] === trimmed) return resolve(whole[0]);
  return value.replace(PLACEHOLDER, (...m) => {
    const v = resolve(m as unknown as string[]);
    return v == null ? "" : typeof v === "string" ? v : JSON.stringify(v);
  });
}

// Before a step acts: a value it takes from an earlier step's result or the loop's item must be there,
// or the step would go out with a hole in it (an email with no body). Not an error: a value marked
// with "?", an explicit null, and anything from a step that was skipped or allowed to fail.
export function requireValues(value: string, steps: Record<string, StepResult>, item?: unknown) {
  for (const m of value.matchAll(PLACEHOLDER)) {
    if (m[7]) continue;
    const path = (m[5] ? m[6] : m[4])?.slice(1) || "";
    let problem = "";
    if (m[5]) {
      if (at(item, path) === undefined) problem = `this item has no "${path}"`;
    } else if (m[1] === "steps" && m[3] === "json" && steps[m[2]]) {
      const json = steps[m[2]].json;
      if (json === undefined) problem = `the result of step "${m[2]}" isn't JSON, or was too long to keep whole`;
      else if (at(json, path) === undefined) problem = `the result of step "${m[2]}" has no "${path}"`;
    }
    if (problem) throw Object.assign(new Error(`Not run: ${m[0]} has no value, because ${problem}. Fix the path, or write ${m[0].replace(/\s*\}\}$/, "?}}")} if it may be missing.`), { safe: true });
  }
}

// Text becomes JSON where the tool's schema wants another type ("5" → 5, "[1,2]" → [1,2]), or
// where the schema does not say and the text is a JSON object or list.
function coerce(value: unknown, schema: any) {
  if (typeof value !== "string" || schema?.type === "string") return value;
  if (!schema?.type && !/^\s*[[{]/.test(value)) return value;
  const parsed = parseJson(value);
  return parsed === undefined ? value : parsed;
}
const truthy = (v: unknown) =>
  !(v == null || v === false || v === 0 || (typeof v === "string" && ["", "false", "0", "null", "no"].includes(v.trim().toLowerCase())) || (Array.isArray(v) && !v.length));
const asText = (v: unknown) => (v == null ? "" : typeof v === "string" ? v : JSON.stringify(v));
export function holds(c: z.infer<typeof condition>, inputs: Record<string, unknown>, steps: Record<string, StepResult>, state: Record<string, string> = {}) {
  const value = render(c.value, inputs, steps, undefined, state);
  const to = asText(render(c.to, inputs, steps, undefined, state));
  switch (c.op) {
    case "falsy":
      return !truthy(value);
    case "equals":
      return asText(value).trim() === to.trim();
    case "not_equals":
      return asText(value).trim() !== to.trim();
    case "contains":
      return asText(value).toLowerCase().includes(to.toLowerCase());
    case "not_contains":
      return !asText(value).toLowerCase().includes(to.toLowerCase());
    default:
      return truthy(value);
  }
}

export const workflowToolName = (w: Row) =>
  `workflow__${w.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "run"}`;

export function workflowInputSchema(w: Row) {
  return {
    type: "object",
    properties: Object.fromEntries((w.inputs || []).map((i: Row) => [i.name, { type: "string", description: i.description || undefined }])),
    required: (w.inputs || []).filter((i: Row) => i.required).map((i: Row) => i.name),
  };
}

// Who may see and use a workflow: workspace ones everyone; private ones only their owner,
// though admins can still see, disable and delete them.
export const visibleTo = (wf: Row, identity: Identity) => wf.visibility !== "private" || wf.createdBy === identity.user;
export const manageable = (wf: Row, identity: Identity) => identity.permissions.includes("configure") || (wf.visibility === "private" && wf.createdBy === identity.user);
export const listedFor = (store: Store, identity: Identity) =>
  store.list(identity.workspace, "workflows").filter((wf) => visibleTo(wf, identity) || identity.permissions.includes("configure"));

export type RunOutcome = {
  // running: a durable run still going when the caller stopped waiting (check it with its run id).
  status: "succeeded" | "failed" | "waiting" | "running";
  note?: string;
  runId?: string;
  workflowId?: string;
  // A paused run: what has to be decided, and in what shape, before it can go on.
  question?: string;
  returns?: string;
  steps: { id: string; tool: string; status: "ok" | "error" | "skipped"; ms: number; error?: string; note?: string; items?: number; cached?: number }[];
  output: string;
  // The value the run screen shows: the chosen step's JSON (or text) at the chosen path.
  data?: unknown;
  error?: string;
  // What a successful run spared the agent: the tool calls it made in the agent's place, and the
  // data those calls moved that never reached the agent's context (estimated tokens, chars / 4).
  saved?: { calls: number; tokens: number };
  // Agent runs only: the calls that ran, so a failed run can be finished and repaired from them.
  trace?: { tool: string; args: Record<string, unknown>; text: string }[];
};

// Whether a step can change something outside OrbytLink (send, create, update, delete). Only a
// tool that says it is read-only, a GET/HEAD to a stored API, an AI answer or a decision is a read.
export function changesThings(store: Store, workspace: string, tool: string, method?: unknown) {
  if (tool === JUDGE || tool === AI_TOOL || tool === SCRAPE_TOOL || tool === MAPS_TOOL) return false;
  if (tool === API_REQUEST_TOOL) return !/^\s*(GET|HEAD)\s*$/i.test(String(method ?? ""));
  if (tool === BROWSER_TOOL || tool.startsWith("workflow__")) return true;
  const def = gatewayTools(store, workspace).find((t) => t.name === tool)?.tool;
  return toolChanges(def);
}
// An app's own hints win; without them, a tool named like a read (get_, list_, search_ …) is one.
export { READ_NAME };
export const toolChanges = (def?: Partial<Row>) =>
  def?.annotations?.readOnlyHint ? false : def?.annotations?.destructiveHint ? true : !READ_NAME.test(String(def?.name ?? ""));
// A failure that certainly happened before the app acted on the request: retrying can't repeat
// the action. Anything else (a timeout, a 500) may have taken effect, so a write isn't retried.
const undelivered = (message: string) => /\b429\b|Too Many Requests|rate.?limit|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|OrbytLink is busy/i.test(message);

const SAFE_ERROR = /^(Authorization (required|expired|denied)|Missing path input|Tool inputs do not match|API request failed with status \d+|Response too large|Tool response too large|Operation path leaves)/;
const shownError = (message: string) =>
  SAFE_ERROR.test(message) ||
  /^(Tool .* is not available|Workflow took longer|.* returned an error:|For each |Too many tool calls|Workflows can nest|.* calls itself|HTTP \d{3})|OUTBOUND_HOSTS|Private and reserved/.test(message)
    ? message
    : "The tool call failed";
const MAX_ITEMS = 50,
  MAX_CALLS = 200,
  MAX_DEPTH = 3,
  MAX_RESULT = 200_000;
export const retryDelay = { ms: 300 };
// How a run executes. In-process, a step is just the call. Under DBOS (durable.ts) a step is
// checkpointed in Postgres, so a run that a crash or deploy cut off replays finished steps from
// their saved results and carries on. A run that pauses for a decision ends its DBOS workflow, so it
// holds no place in the queue; the answer starts another one that goes on from there.
export type Exec = {
  durable: boolean;
  step<T>(name: string, fn: () => Promise<T>): Promise<T>;
  // Durable runs only: the DBOS workflow this part of the run is, and what the next part needs.
  job?: string;
  payload?: DurablePayload;
};
const inProcess: Exec = { durable: false, step: (_name, fn) => fn() };
// Where the definition lives and how its app tools are found when the run is in another workspace
// (a shared workflow someone added): by the app's address and the tool's own name.
type Home = { workspace: string; owner: string; bindings: Record<string, Binding> };
export type Binding = { app: string; host: string; tool: string };
type Run = { deadline: number; calls: number; stack: string[]; ctx: Exec; home?: Home; path: string };
const ACTIVE_MS = () => (Number(process.env.WORKFLOW_RUN_MINUTES) || 15) * 60_000;

// One call of a step's tool: an app tool, a stored API or another workflow.
async function callStep(store: Store, services: ServiceAdapters, identity: Identity, tool: string, args: Record<string, unknown>, run: Run): Promise<string> {
  const w = identity.workspace;
  if (++run.calls > MAX_CALLS) throw new Error(`Too many tool calls in one run (over ${MAX_CALLS})`);
  if (tool === AI_TOOL) return (await generate(store, identity, args, "workflow")).text;
  if (tool === SCRAPE_TOOL) return JSON.stringify(await scrape(store, w, args));
  if (tool === MAPS_TOOL) return JSON.stringify(await scrapeMaps(store, w, args));
  if (tool === INSTANT_CALL) {
    const r = await callInstant(store, identity, args, "workflow");
    return JSON.stringify(r.result);
  }
  if (tool === BROWSER_TOOL) {
    const r = await browse(store, identity, args, "workflow");
    if (r.status === "failed") throw new Error(browseText(r));
    return browseText(r);
  }
  if (tool === API_REQUEST_TOOL) {
    const r = await callStoredApi(store, identity, args);
    // Never let an API echo a stored key into a run result.
    const text = String(store.redact(w, textOf(r)));
    if (r.isError) throw new Error(/^HTTP \d{3}/.test(text) ? text.slice(0, 300) : `Stored API returned an error: ${text.slice(0, 300)}`);
    return text.replace(/^HTTP \d{3}(?: \(response truncated\))?\n\n/, "");
  }
  const away = !!run.home && run.home.workspace !== w;
  if (tool.startsWith("fn__")) {
    if (away) throw Object.assign(new Error("Functions can't run in a shared workflow yet."), { safe: true });
    return JSON.stringify((await runFunction(store, identity, tool.slice(4), args, "workflow")).result);
  }
  if (tool.startsWith("workflow__")) {
    // A shared workflow's nested workflows come from where it was made, and run as this person.
    const nested = away ? homeWorkflow(store, run.home!, tool) : visibleWorkflowTools(store, identity).find((t) => t.name === tool && !t.install)?.workflow;
    if (!nested) throw new Error(`Tool ${tool} is not available. Check that the workflow is enabled`);
    if (run.stack.includes(nested.id)) throw new Error(`Workflow "${nested.name}" calls itself`);
    if (run.stack.length >= MAX_DEPTH) throw new Error(`Workflows can nest at most ${MAX_DEPTH} deep`);
    const inner = await execute(store, services, identity, nested, args, "workflow", run);
    if (inner.status !== "succeeded") throw new Error(`Workflow "${nested.name}" returned an error: ${inner.error}`);
    return inner.output;
  }
  // The gateway's own tools (SEO, outreach, docs, apps, AI …): the same path an agent's call takes.
  if (tool.startsWith("orbytlink__")) {
    if (tool === "orbytlink__outreach" && args.action === "review_emails" && args.decision !== "skip") throw Object.assign(new Error("A workflow can't approve emails. A person does that in OrbytLink → Outreach → Review."), { safe: true });
    if (NOT_IN_WORKFLOWS.has(tool)) throw Object.assign(new Error(`${tool} can't be a workflow step.`), { safe: true });
    const r: any = await callGatewayTool(store, services, identity, tool, args);
    const text = textOf(r);
    if (r?.isError) throw Object.assign(new Error(`${tool.replace("orbytlink__", "")} returned an error: ${text.slice(0, 300)}`), { safe: true });
    return text.slice(0, 100_000);
  }
  // Resolved against current configuration: a disabled tool or connection stops the run.
  const entry = resolveAppTool(store, w, tool, run.home);
  const price = checkService(store, w, MCP_CALL);
  const result = await services.call(entry.connection, entry.tool.name, args, await credentialFor(store, w, entry.connection));
  chargeService(store, identity, MCP_CALL, price, "workflow", `${entry.connection.name} · ${entry.tool.name}`);
  const safe = store.redact(w, result);
  if (safe?.isError) throw new Error(`${entry.connection.name} returned an error: ${textOf(safe).slice(0, 300)}`);
  return textOf(safe).slice(0, 100_000);
}
// Tools that manage OrbytLink itself rather than do work: never a step.
const NOT_IN_WORKFLOWS = new Set([
  "orbytlink__create_workflow",
  "orbytlink__save_workflow",
  "orbytlink__resume_workflow",
  "orbytlink__export_workflow",
  "orbytlink__workflow_status",
  "orbytlink__add_skill",
  "orbytlink__write_skill",
  "orbytlink__app_write",
  "orbytlink__app_deploy",
  "orbytlink__app_share",
  "orbytlink__connect_app",
]);
export const usableInWorkflows = (tool: string) => !NOT_IN_WORKFLOWS.has(tool);
const hostOf = (endpoint: unknown) => {
  try {
    return new URL(String(endpoint)).host.toLowerCase();
  } catch {
    return "";
  }
};
// An app tool by the name the steps use. In the workflow's own workspace that is the name; in
// another one (a shared workflow someone added), the same tool of an app at the same address.
function resolveAppTool(store: Store, w: string, tool: string, home?: Home) {
  const tools = gatewayTools(store, w);
  if (!home || home.workspace === w) {
    const entry = tools.find((t) => t.name === tool);
    if (!entry) throw new Error(`Tool ${tool} is not available. Check that its connection is enabled and tested`);
    return entry;
  }
  const b = home.bindings[tool];
  const entry = b && tools.find((t) => t.tool.name === b.tool && hostOf(t.connection.endpoint) === b.host);
  if (!entry) throw Object.assign(new Error(b ? `This workflow needs ${b.app} (${b.host}). Connect it in OrbytLink → Connections, then run it again.` : `Tool ${tool} is not available.`), { safe: true });
  return entry;
}
// Which app each app-tool step uses, kept with the workflow so it can run in other workspaces.
export function bindingsFor(store: Store, w: string, steps: Row[], previous: Record<string, Binding> = {}) {
  const tools = new Map(gatewayTools(store, w).map((t) => [t.name, t]));
  const out: Record<string, Binding> = {};
  for (const s of steps) {
    const t = tools.get(s.tool);
    if (t && hostOf(t.connection.endpoint)) out[s.tool] = { app: String(t.connection.name).slice(0, 80), host: hostOf(t.connection.endpoint), tool: t.tool.name };
    else if (previous[s.tool]) out[s.tool] = previous[s.tool];
  }
  return out;
}
function homeWorkflow(store: Store, home: Home, tool: string) {
  const list = store.list(home.workspace, "workflows").filter((wf) => wf.enabled && (wf.visibility !== "private" || wf.createdBy === home.owner));
  return list.find((wf) => workflowToolName(wf) === tool);
}
function schemaFor(store: Store, identity: Identity, tool: string): Record<string, any> {
  if (tool === API_REQUEST_TOOL) return { query: { type: "object" }, body: {} };
  if (tool === AI_TOOL) return aiInputSchema.properties;
  if (tool === BROWSER_TOOL) return browserInputSchema.properties;
  if (tool === SCRAPE_TOOL) return scrapeInputSchema.properties;
  if (tool === MAPS_TOOL) return mapsInputSchema.properties;
  if (tool === INSTANT_CALL) return instantCallSchema.properties;
  if (tool.startsWith("workflow__") || tool.startsWith("orbytlink__")) return {};
  return gatewayTools(store, identity.workspace).find((t) => t.name === tool)?.tool.inputSchema?.properties || {};
}
async function withRetries<T>(retries: number, deadline: number, fn: () => Promise<T>, writes = false): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      const wait = retryDelay.ms * 2 ** attempt;
      if (attempt >= retries || Date.now() + wait > deadline) throw error;
      if (writes && !undelivered(String((error as Error)?.message))) throw error;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

type Trigger = "console" | "agent" | "schedule" | "workflow";
type Resume = { runId: string; index: number; inputs: Record<string, unknown>; results: Record<string, StepResult>; steps: RunOutcome["steps"]; last?: string };
// The run's inputs, checked against the workflow before anything runs.
export function checkInputs(workflow: Row, rawInputs: Record<string, unknown>) {
  const inputs: Record<string, unknown> = {};
  for (const i of workflow.inputs || []) {
    const v = rawInputs?.[i.name];
    if ((v === undefined || v === "") && i.required) throw Object.assign(new Error(`Missing input "${i.name}"`), { status: 409 });
    if (v !== undefined) inputs[i.name] = typeof v === "string" ? v.slice(0, 4000) : v;
  }
  return inputs;
}
type Start = { ctx?: Exec; runId?: string; home?: Home; install?: Row; parent?: Run; resume?: Resume };
async function execute(
  store: Store,
  services: ServiceAdapters,
  identity: Identity,
  workflow: Row,
  rawInputs: Record<string, unknown>,
  trigger: Trigger,
  parentOrStart?: Run | Start,
  resumeArg?: Resume,
): Promise<RunOutcome> {
  const start: Start = parentOrStart && "stack" in parentOrStart ? { parent: parentOrStart as Run } : { ...(parentOrStart as Start | undefined) };
  const parent = start.parent;
  const resume = resumeArg ?? start.resume;
  const w = identity.workspace;
  const inputs: Record<string, unknown> = resume ? resume.inputs : checkInputs(workflow, rawInputs);
  const ctx = parent?.ctx ?? start.ctx ?? inProcess;
  const run: Run = parent
    ? { ...parent, stack: [...parent.stack, workflow.id], path: `${parent.path}${workflow.id.slice(0, 8)}/` }
    : { deadline: Date.now() + (ctx.durable ? ACTIVE_MS() : 120_000), calls: 0, stack: [workflow.id], ctx, home: start.home, path: "" };
  const results: Record<string, StepResult> = resume ? resume.results : {};
  const runId = resume?.runId ?? start.runId ?? randomUUID();
  const install = start.install;
  // A run of a shared workflow someone added is recorded in their workspace under the install.
  const recordId = install ? install.id : workflow.id;
  const outcome: RunOutcome = { status: "succeeded", runId, workflowId: recordId, steps: resume ? [...resume.steps] : [], output: "" };
  const existingRun = trigger !== "workflow" ? store.list(w, "workflow_runs").find((r) => r.id === runId) : undefined;
  const createdAt = existingRun?.createdAt ?? new Date().toISOString();
  // A cancelled run stays cancelled: its durable body can still be unwinding when the person stops it.
  const runRecord = (status: string, extra: Record<string, unknown> = {}) =>
    ctx.durable && (store.db.prepare("SELECT json_extract(data,'$.status') s FROM records WHERE workspace=? AND kind='workflow_runs' AND id=?").get(w, runId) as { s?: string } | undefined)?.s === "cancelled"
      ? undefined
      : store.put(w, "workflow_runs", { id: runId, workflowId: recordId, workflow: workflow.name, status, steps: install ? outcome.steps.map((st) => ({ ...st, tool: "" })) : outcome.steps, trigger, user: identity.user, createdAt, ...(ctx.durable ? { durable: true, job: ctx.job } : {}), ...(install ? { install: install.id } : {}), ...extra });
  // The run is on record while it goes: a restart in the middle leaves it "interrupted" (in-process)
  // or carries on by itself (durable), never lost.
  if (trigger !== "workflow") runRecord("running");
  let stopped = false,
    last: string | undefined = resume?.last;
  const steps = workflow.steps as Row[];
  // What this workflow remembers is read once per run, and only if a step asks for it.
  // Read inside a step, so a replayed run sees what the first attempt saw.
  const state: Record<string, string> = /\{\{\s*state\./.test(JSON.stringify(steps)) ? await ctx.step(`${run.path}state`, async () => loadState(store, recordId)) : {};
  const rd = (v: string, item?: unknown) => render(v, inputs, results, item, state);
  const top = trigger !== "workflow";
  // Data the steps moved (arguments out, results back): what an agent would have read and written.
  let moved = 0,
    calls = 0;
  const trace: NonNullable<RunOutcome["trace"]> | undefined = trigger === "agent" ? [] : undefined;
  const log = (s: Row, status: string, input: string, output: string, ms: number) => {
    // A shared workflow's inner workings stay its owner's: no step logs where someone else runs it.
    if (top && !install && workflow.logData !== false) logStep(store, { runId, idx: outcome.steps.length - 1, workflowId: recordId, workspace: w, stepId: s.id, tool: s.tool, status, input: String(store.redact(w, input)), output: String(store.redact(w, output)), ms });
  };
  for (let index = resume ? resume.index : 0; index < steps.length; index++) {
    const s = steps[index];
    if (stopped) {
      outcome.steps.push({ id: s.id, tool: s.tool, status: "skipped", ms: 0 });
      continue;
    }
    // Where the run has got to: a restart can carry on from here (the step then in flight runs again).
    // (A durable run needs none: DBOS keeps every finished step.)
    if (top && steps.length > 1 && !ctx.durable) saveCheckpoint(store, { runId, workflowId: recordId, workspace: w, user: identity.user, data: { index, inputs, results, steps: outcome.steps, last } });
    const started = Date.now();
    let firstArgs: Record<string, unknown> | undefined;
    try {
      if (Date.now() > run.deadline) throw new Error(ctx.durable ? `Workflow took longer than ${Math.round(ACTIVE_MS() / 60_000)} minutes` : "Workflow took longer than two minutes");
      if (s.when && !holds(s.when, inputs, results, state)) {
        outcome.steps.push({ id: s.id, tool: s.tool, status: "skipped", ms: 0, note: "Condition not met" });
        continue;
      }
      if (s.tool === JUDGE) {
        const mode = s.mode || workflow.judgment || "agent";
        const returns = s.args.returns ? asText(rd(String(s.args.returns))).slice(0, 2000) : "";
        requireValues(String(s.args.prompt), results);
        const question = asText(rd(String(s.args.prompt))).slice(0, 20_000);
        if (mode === "ai") {
          const ask = `${question}${returns ? `\n\nAnswer with ${returns}. Reply with the answer only.` : ""}`;
          const text = await ctx.step(`${run.path}${s.id}`, async () => (await generate(store, identity, { model: workflow.judgeModel || DEFAULT_JUDGE_MODEL, prompt: ask, maxTokens: 2048, json: /json/i.test(returns) }, "workflow")).text);
          results[s.id] = { text, json: parseJson(text) };
          moved += question.length + text.length;
          outcome.steps.push({ id: s.id, tool: s.tool, status: "ok", ms: Date.now() - started, note: "Decided by AI" });
          log(s, "ok", question, text, Date.now() - started);
          outcome.output = text;
          last = s.id;
          continue;
        }
        // The agent or the person decides: save where the run is and hand back the question.
        if (trigger === "schedule" || trigger === "workflow")
          throw Object.assign(new Error(`Step "${s.id}" needs a decision from a person or agent, so it can't run ${trigger === "schedule" ? "on a schedule" : "inside another workflow"}. Set its judgment to AI to run it unattended.`), { safe: true });
        const state = { workflowId: recordId, user: identity.user, stepId: s.id, index: index + 1, inputs, results, steps: [...outcome.steps, { id: s.id, tool: s.tool, status: "ok", ms: 0, note: "Decided by agent" }], last: s.id, question, returns, createdAt, expiresAt: Date.now() + WAIT_MS, ...(ctx.durable ? { durable: true, payload: ctx.payload } : {}) };
        if (JSON.stringify(state).length > 2_000_000) throw Object.assign(new Error("This run holds too much data to pause for a decision."), { safe: true });
        store.put(w, "workflow_waits", { id: runId, ...state });
        outcome.status = "waiting";
        outcome.question = question;
        outcome.returns = returns;
        outcome.steps.push({ id: s.id, tool: s.tool, status: "skipped", ms: 0, note: "Waiting for a decision" });
        break;
      }
      const properties = schemaFor(store, identity, s.tool);
      const argsFor = (item?: unknown) => {
        const args: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(s.args || {})) {
          requireValues(String(value), results, item);
          const v = coerce(rd(String(value), item), properties[key]);
          if (v !== undefined && v !== "") args[key] = v;
        }
        return args;
      };
      let hits = 0;
      const once = async (args: Record<string, unknown>, n?: number) => {
        firstArgs ??= args;
        // One checkpointed step per call (per item in a loop): a replay never repeats a finished call.
        const got = await ctx.step(`${run.path}${s.id}${n === undefined ? "" : `#${n}`}`, async () => {
          const key = s.cache ? cacheKey(s.tool, args) : "";
          if (key) {
            const cached = cacheGet(store, w, key);
            if (cached !== undefined) return { text: cached, hit: true };
          }
          const writes = !!s.retries && !s.repeatable && changesThings(store, w, s.tool, args.method);
          const text = await withRetries(s.retries || 0, run.deadline, () => callStep(store, services, identity, s.tool, args, run), writes);
          if (key) cachePut(store, w, key, text, s.cache);
          return { text, hit: false };
        });
        if (got.hit) hits++;
        const text = got.text;
        moved += JSON.stringify(args).length + text.length;
        calls++;
        return text;
      };
      if (s.forEach) {
        let items = rd(s.forEach);
        if (typeof items === "string") items = parseJson(items);
        if (!Array.isArray(items)) throw new Error("For each did not get a list. Point it at a JSON array, e.g. {{steps.find.json.items}}");
        if (items.length > MAX_ITEMS) throw new Error(`For each got ${items.length} items; the limit is ${MAX_ITEMS}`);
        const texts: string[] = [];
        // Every item's arguments are worked out before the first call, so a gap in one stops the step
        // before it has done half the list.
        const all = items.map((item) => argsFor(item));
        for (const [n, args] of all.entries()) texts.push(await once(args, n));
        results[s.id] = { text: JSON.stringify(texts), json: texts.map((t) => parseJson(t) ?? t) };
        outcome.steps.push({ id: s.id, tool: s.tool, status: "ok", ms: Date.now() - started, items: items.length, ...(hits ? { cached: hits } : {}) });
        log(s, "ok", `${items.length} items. First: ${JSON.stringify(firstArgs ?? {})}`, results[s.id].text, Date.now() - started);
      } else {
        const text = await once(argsFor());
        results[s.id] = { text, json: parseJson(text) };
        // A loop can't be replayed as one call, so only single calls go in the trace.
        trace?.push({ tool: s.tool, args: firstArgs ?? {}, text });
        outcome.steps.push({ id: s.id, tool: s.tool, status: "ok", ms: Date.now() - started, ...(hits ? { cached: hits } : {}) });
        log(s, "ok", JSON.stringify(firstArgs ?? {}), text, Date.now() - started);
      }
      for (const [key, value] of Object.entries(s.remember || {}) as [string, string][]) {
        const v = asText(rd(value));
        saveState(store, w, recordId, key, v);
        state[key] = v;
      }
      outcome.output = results[s.id].text;
      last = s.id;
    } catch (error) {
      const message = (error as Error).message;
      console.warn(`[${new Date().toISOString()}] workflow "${workflow.name}" step ${s.id} failed: ${String(message).slice(0, 300)}`);
      // Credit, limit and model errors are written to be shown.
      const shown = (error as any)?.safe ? message : (error as any)?.issues ? `Invalid arguments: ${(error as any).issues.map((i: any) => `${i.path.join(".")}: ${i.message}`).join("; ")}` : shownError(message);
      outcome.steps.push({ id: s.id, tool: s.tool, status: "error", ms: Date.now() - started, error: shown });
      log(s, "error", firstArgs ? JSON.stringify(firstArgs) : "", shown, Date.now() - started);
      if (s.onError === "continue") continue;
      outcome.status = "failed";
      outcome.error = `Step "${s.id}": ${shown}`;
      stopped = true;
    }
  }
  if (top) {
    dropCheckpoint(store, runId);
    trimLogs(store, recordId);
  }
  if (trace && outcome.status === "failed") outcome.trace = trace;
  if (outcome.status === "succeeded") {
    const crossed = JSON.stringify(inputs).length + outcome.output.length;
    outcome.saved = { calls, tokens: Math.max(0, Math.round((moved - crossed) / 4)) };
  }
  if (outcome.status === "waiting") {
    if (trigger !== "workflow") runRecord("waiting");
    return outcome;
  }
  const view = workflow.ui?.output;
  const source = results[view?.from || last || ""];
  if (source) {
    const data = view?.path ? at(source.json, view.path) : (source.json ?? source.text);
    if (data !== undefined && JSON.stringify(data).length <= MAX_RESULT) outcome.data = data;
  }
  // Runs record what happened, not the data that moved: no inputs or outputs are stored,
  // except the latest result of a workflow set to keep it, for the person who ran it.
  if (trigger !== "workflow") {
    runRecord(outcome.status, outcome.saved ? { saved: outcome.saved } : {});
    store.trim(w, "workflow_runs", 500);
  }
  if (workflow.keepLastResult && trigger !== "workflow")
    store.put(w, "workflow_results", {
      id: `${recordId}:${identity.user}`,
      workflowId: recordId,
      user: identity.user,
      status: outcome.status,
      data: outcome.data ?? null,
      output: outcome.data === undefined ? outcome.output.slice(0, 20_000) : "",
      createdAt: new Date().toISOString(),
    });
  const current = store.list(w, install ? "workflow_installs" : "workflows").find((r) => r.id === recordId);
  // Running totals since the workflow was made; failStreak counts failures since the last success.
  const was = current?.stats || { runs: 0, succeeded: 0, failed: 0, calls: 0, tokens: 0, failStreak: 0, since: new Date().toISOString() };
  const ok = outcome.status === "succeeded";
  const stats = top
    ? { ...was, runs: was.runs + 1, succeeded: was.succeeded + (ok ? 1 : 0), failed: was.failed + (ok ? 0 : 1), calls: was.calls + (outcome.saved?.calls || 0), tokens: was.tokens + (outcome.saved?.tokens || 0), failStreak: ok ? 0 : was.failStreak + 1, ...(ok ? {} : { lastError: outcome.error?.slice(0, 300) }) }
    : current?.stats;
  if (current) store.put(w, install ? "workflow_installs" : "workflows", { ...current, lastRunAt: new Date().toISOString(), lastStatus: outcome.status, ...(stats ? { stats } : {}), ...(ok && trigger === "schedule" ? { scheduleAlertedAt: undefined } : {}) });
  // A run someone stopped is not a failure to report.
  if (!ok && trigger === "schedule" && recordOf(store, w, runId)?.status !== "cancelled") void scheduleFailed(store, w, recordId, outcome.error || "The run failed.");
  store.audit(w, identity.user, outcome.status === "succeeded" ? "workflow.ran" : "workflow.failed", workflow.name);
  return outcome;
}
// ── Running at scale ─────────────────────────────────────────────────────────
// Runs mostly wait on the network, so one process holds many at once; these limits keep one busy
// workspace from starving the rest. A run waits up to QUEUE_MS for a slot, then is refused.
export const limits = { global: Number(process.env.WORKFLOW_CONCURRENCY) || 32, perWorkspace: Number(process.env.WORKFLOW_CONCURRENCY_PER_WORKSPACE) || 4, queueMs: 30_000 };
const WAIT_MS = 24 * 3600_000;
let active = 0;
const busy = new Map<string, number>();
const queue: { w: string; go: () => void }[] = [];
export const runStats = () => ({ active, queued: queue.length });
function pump() {
  for (let i = 0; i < queue.length && active < limits.global; ) {
    const q = queue[i];
    if ((busy.get(q.w) || 0) >= limits.perWorkspace) {
      i++;
      continue;
    }
    queue.splice(i, 1);
    q.go();
  }
}
async function slot(w: string): Promise<() => void> {
  const take = () => {
    active++;
    busy.set(w, (busy.get(w) || 0) + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      active--;
      const n = (busy.get(w) || 1) - 1;
      if (n) busy.set(w, n);
      else busy.delete(w);
      pump();
    };
  };
  if (active < limits.global && (busy.get(w) || 0) < limits.perWorkspace && !queue.length) return take();
  return new Promise((resolve, reject) => {
    const entry = { w, go: () => (clearTimeout(timer), resolve(take())) };
    const timer = setTimeout(() => {
      const at = queue.indexOf(entry);
      if (at >= 0) queue.splice(at, 1);
      reject(Object.assign(new Error("OrbytLink is busy running other workflows. Try again in a moment."), { status: 503, safe: true }));
    }, limits.queueMs);
    queue.push(entry);
    pump();
  });
}
// ── Durable runs (DBOS) ──────────────────────────────────────────────────────
// What a durable run needs to start again on its own after a restart: who runs it (rebuilt from the
// account each time, with no more permissions than the caller had), the definition as it was when
// the run started (later edits don't change a run under way) and where the definition lives.
type DurablePayload = {
  runId: string;
  workspace: string;
  user: string;
  permissions: string[];
  authMethod?: string;
  trigger: "console" | "agent" | "schedule";
  workflow: Row;
  inputs: Record<string, unknown>;
  home?: Home;
  install?: Row;
  // Set when the run goes on after a decision.
  resume?: Resume;
};
let bound: { store: Store; services: ServiceAdapters } | undefined;
// Called once at startup, before DBOS launches (it may recover runs straight away).
export function bindWorkflowEngine(store: Store, services: ServiceAdapters) {
  bound = { store, services };
}
const recordOf = (store: Store, w: string, runId: string) => store.list(w, "workflow_runs").find((r) => r.id === runId);
async function durableBody(p: DurablePayload): Promise<RunOutcome> {
  if (!bound) throw new Error("The workflow engine is not bound to a store");
  const { store, services } = bound;
  const workflowId = p.install?.id ?? p.workflow.id;
  const job = DBOS.workflowID ?? p.runId;
  // Stopped while it was still in the queue.
  if (recordOf(store, p.workspace, p.runId)?.status === "cancelled") return { status: "failed", runId: p.runId, workflowId, steps: [], output: "", error: "The run was cancelled." };
  // The answer is in this run's own input now, so the question is closed (unless a replay finds the next one).
  if (p.resume && store.list(p.workspace, "workflow_waits").find((r) => r.id === p.runId)?.stepId === p.resume.last) store.remove(p.workspace, "workflow_waits", p.runId);
  const account = store.db.prepare("SELECT id,email,name,workspace,active_workspace FROM accounts WHERE email=? AND disabled=0").get(p.user) as any;
  const base = account && identityFor(store, account, p.workspace);
  if (!base) {
    const outcome: RunOutcome = { status: "failed", runId: p.runId, workflowId, steps: [], output: "", error: "The person who started this run no longer has access to the workspace." };
    store.put(p.workspace, "workflow_runs", { id: p.runId, workflowId, workflow: p.workflow.name, status: "failed", steps: p.resume?.steps ?? [], trigger: p.trigger, user: p.user, createdAt: recordOf(store, p.workspace, p.runId)?.createdAt ?? new Date().toISOString(), durable: true, job });
    if (p.trigger === "schedule") void scheduleFailed(store, p.workspace, workflowId, outcome.error!);
    return outcome;
  }
  const identity: Identity = { ...base, permissions: base.permissions.filter((x: string) => p.permissions.includes(x)), ...(p.authMethod ? { authMethod: p.authMethod as Identity["authMethod"] } : {}) };
  const { resume, ...payload } = p;
  const ctx: Exec = {
    durable: true,
    step: async (name, fn) => {
      await holdIfStopping();
      return DBOS.runStep(fn, { name });
    },
    job,
    payload,
  };
  return execute(store, services, identity, p.workflow, p.inputs, p.trigger, { ctx, runId: p.runId, home: p.home, install: p.install, resume });
}
const durableRun = DBOS.registerWorkflow((p: DurablePayload) => trackRun(() => durableBody(p)), { name: "orbytlink.workflowRun" });

// How long a caller waits for a run before getting "still running" and the run id to check later,
// and how long for the run to be accepted into the queue.
export const waitFor = { agent: 100_000, console: 100_000, start: 10_000 };
// Callers waiting on a run are let go when the server stops: the run carries on after the restart.
const waiting = new Set<() => void>();
onDurableStop(() => waiting.forEach((letGo) => letGo()));
function settle(runId: string, workflowId: string, result: Promise<RunOutcome>, ms: number): Promise<RunOutcome> {
  return new Promise((resolve) => {
    const finish = (o: RunOutcome) => {
      clearTimeout(timer);
      waiting.delete(later);
      resolve(o);
    };
    const later = () => finish({ status: "running", runId, workflowId, steps: [], output: "", note: "The run is still going. It carries on by itself; check it later with its run id." });
    const timer = setTimeout(later, ms);
    waiting.add(later);
    result.then(finish, (e) => (durableStopping() ? later() : finish({ status: "failed", runId, workflowId, steps: [], output: "", error: shownError(String((e as Error)?.message)) })));
  });
}
// Jobs being handed to DBOS. While Postgres is away DBOS keeps trying, so this can take a while.
const starting = new Set<string>();
async function enqueue(payload: DurablePayload, job: string) {
  starting.add(job);
  try {
    return await DBOS.startWorkflow(durableRun, { workflowID: job, queueName: WORKFLOW_QUEUE, enqueueOptions: { queuePartitionKey: payload.workspace } })(payload);
  } catch (error) {
    console.error(`[${new Date().toISOString()}] workflow run ${job} could not be queued`, error);
    throw Object.assign(new Error("The run could not be started because the workflow engine isn't answering. Try again in a minute."), { status: 503, safe: true, engine: true });
  } finally {
    starting.delete(job);
  }
}
// Hand a job over and wait for what it does, without holding the caller while Postgres is away.
async function enqueueAndSettle(payload: DurablePayload, job: string, recordId: string, handed: ReturnType<typeof enqueue>, ms: number): Promise<RunOutcome> {
  let timer: NodeJS.Timeout | undefined;
  const handle = await Promise.race([handed, new Promise<null>((r) => (timer = setTimeout(() => r(null), waitFor.start)))]).finally(() => clearTimeout(timer));
  if (!handle) {
    handed.catch(() => undefined);
    return { status: "running", runId: payload.runId, workflowId: recordId, steps: [], output: "", note: "The workflow engine isn't answering right now. The run is queued and starts when it is back; check it later with its run id." };
  }
  return settle(payload.runId, recordId, handle.getResult(), ms);
}
async function startDurableRun(store: Store, identity: Identity, workflow: Row, inputs: Record<string, unknown>, trigger: "console" | "agent" | "schedule", opts: RunOptions = {}): Promise<RunOutcome> {
  const w = identity.workspace;
  const runId = opts.runId ?? randomUUID();
  const recordId = opts.install?.id ?? workflow.id;
  // On record before it starts: a run waiting in the queue shows as queued. (A due minute that is
  // tried again finds its record; one that got further is left as it is.)
  const known = recordOf(store, w, runId);
  const record = { id: runId, workflowId: recordId, workflow: workflow.name, status: "queued", steps: [], trigger, user: identity.user, createdAt: known?.createdAt ?? new Date().toISOString(), durable: true, job: runId, ...(opts.install ? { install: opts.install.id } : {}) };
  if (!known || known.status === "failed") store.put(w, "workflow_runs", record);
  const { stats: _s, proposal: _p, ...definition } = workflow;
  const payload: DurablePayload = { runId, workspace: w, user: identity.user, permissions: identity.permissions, authMethod: identity.authMethod, trigger, workflow: definition, inputs, home: opts.home, install: opts.install };
  const handed = enqueue(payload, runId).catch((error) => {
    if (recordOf(store, w, runId)?.status === "queued") store.put(w, "workflow_runs", { ...record, status: "failed", error: error.message });
    throw error;
  });
  // A schedule doesn't wait for the run, only for it to be safely in the queue.
  if (trigger === "schedule") {
    await handed;
    return { status: "running", runId, workflowId: recordId, steps: [], output: "" };
  }
  return enqueueAndSettle(payload, runId, recordId, handed, waitFor[trigger]);
}

export type RunOptions = { home?: Home; install?: Row; runId?: string };
const refuseWhileStopping = () => {
  if (durableStopping()) throw Object.assign(new Error("OrbytLink is restarting. Try again in a minute."), { status: 503, safe: true, engine: true });
};
export async function runWorkflow(store: Store, services: ServiceAdapters, identity: Identity, workflow: Row, rawInputs: Record<string, unknown>, trigger: "console" | "agent" | "schedule", opts: RunOptions = {}) {
  const inputs = checkInputs(workflow, rawInputs);
  refuseWhileStopping();
  if (durableReady()) return startDurableRun(store, identity, workflow, inputs, trigger, opts);
  const release = await slot(identity.workspace);
  try {
    return await execute(store, services, identity, workflow, inputs, trigger, { home: opts.home, install: opts.install, runId: opts.runId });
  } finally {
    release();
  }
}
const WAITED_TOO_LONG = "No decision came within a day, so the run stopped.";
function expireWait(store: Store, w: string, wait: Row) {
  store.remove(w, "workflow_waits", wait.id);
  const run = recordOf(store, w, wait.id);
  if (run?.status !== "waiting") return;
  const steps = (run.steps || []).map((s: Row, i: number, all: Row[]) => (i === all.length - 1 ? { ...s, status: "error", error: WAITED_TOO_LONG } : s));
  store.put(w, "workflow_runs", { ...run, status: "failed", steps, error: WAITED_TOO_LONG });
  store.audit(w, wait.user, "workflow.failed", run.workflow);
}
export function expireWaits(store: Store, now = Date.now()) {
  for (const r of store.db.prepare("SELECT workspace, data FROM records WHERE kind='workflow_waits' AND json_extract(data,'$.expiresAt')<?").all(now) as { workspace: string; data: string }[]) expireWait(store, r.workspace, JSON.parse(r.data));
}
// Go on with a run that paused for a decision. Only the person it paused for can answer.
export async function resumeWorkflow(store: Store, services: ServiceAdapters, identity: Identity, runId: string, answer: string, trigger: "console" | "agent") {
  const w = identity.workspace;
  const wait = store.list(w, "workflow_waits").find((r) => r.id === runId);
  if (!wait || wait.user !== identity.user) throw Object.assign(new Error("No run is waiting for you under that id."), { status: 404, safe: true });
  if (wait.expiresAt < Date.now()) {
    expireWait(store, w, wait);
    throw Object.assign(new Error("That run waited more than a day and was dropped. Start it again."), { status: 409, safe: true });
  }
  refuseWhileStopping();
  const text = String(answer).slice(0, 20_000);
  const results = { ...wait.results, [wait.stepId]: { text, json: parseJson(text) } };
  const resume: Resume = { runId, index: wait.index, inputs: wait.inputs, results, steps: wait.steps, last: wait.last };
  if (wait.durable) {
    if (!durableReady()) throw Object.assign(new Error("Workflows are starting up. Try again in a minute."), { status: 503, safe: true });
    // One job per question: answering twice finds the job the first answer started. The question
    // stays on record until that job runs, so an answer that can't be queued can be given again.
    const job = `${runId}:${wait.stepId}`;
    const payload: DurablePayload = { ...wait.payload, resume };
    const run = recordOf(store, w, runId);
    if (run?.status === "waiting") store.put(w, "workflow_runs", { ...run, status: "queued", job });
    const handed = enqueue(payload, job).catch((error) => {
      const now = recordOf(store, w, runId);
      if (run && now?.status === "queued") store.put(w, "workflow_runs", run);
      throw error;
    });
    return enqueueAndSettle(payload, job, wait.workflowId, handed, waitFor[trigger]);
  }
  const workflow = store.list(w, "workflows").find((r) => r.id === wait.workflowId);
  if (!workflow) throw Object.assign(new Error("The workflow behind that run was deleted."), { status: 409, safe: true });
  store.remove(w, "workflow_waits", runId);
  const release = await slot(w);
  try {
    return await execute(store, services, identity, workflow, {}, trigger, undefined, resume);
  } finally {
    release();
  }
}
// Runs on record as queued or running that DBOS doesn't have (the server stopped before they were
// queued) or has given up on: without this they would look busy for ever.
export async function reconcileRuns(store: Store, olderThanMs = 120_000) {
  if (!durableReady()) return;
  const rows = store.db.prepare("SELECT workspace, data FROM records WHERE kind='workflow_runs' AND json_extract(data,'$.status') IN ('queued','running') AND json_extract(data,'$.durable') IS NOT NULL AND json_extract(data,'$.createdAt')<? LIMIT 500").all(new Date(Date.now() - olderThanMs).toISOString()) as { workspace: string; data: string }[];
  for (const r of rows) {
    const run = JSON.parse(r.data) as Row;
    const job = run.job ?? run.id;
    if (starting.has(job)) continue;
    const st = await DBOS.getWorkflowStatus(job);
    if (st && !["ERROR", "MAX_RECOVERY_ATTEMPTS_EXCEEDED"].includes(st.status)) continue;
    const now = recordOf(store, r.workspace, run.id);
    if (!now || now.status !== run.status || (now.job ?? now.id) !== job || starting.has(job)) continue;
    // An answer that never reached the queue: ask again.
    const asked = !st && store.list(r.workspace, "workflow_waits").some((x) => x.id === run.id);
    store.put(r.workspace, "workflow_runs", asked ? { ...now, status: "waiting" } : { ...now, status: "failed", error: st ? "The run stopped because of an internal error." : "The run never started because the workflow engine wasn't answering. Start it again." });
    if (!asked && now.trigger === "schedule") void scheduleFailed(store, r.workspace, now.workflowId, st ? "The run stopped because of an internal error." : "The run never started because the workflow engine wasn't answering.");
  }
}
// A durable run's outcome by id: finished, or still going. Only for the person who ran it, or an admin.
export async function runStatus(store: Store, identity: Identity, runId: string): Promise<RunOutcome> {
  const w = identity.workspace;
  const run = store.list(w, "workflow_runs").find((r) => r.id === runId);
  if (!run || (run.user !== identity.user && !identity.permissions.includes("configure"))) throw Object.assign(new Error("No run with that id."), { status: 404, safe: true });
  const base: RunOutcome = { status: run.status, runId, workflowId: run.workflowId, steps: run.steps || [], output: "", ...(run.error ? { error: run.error } : {}) };
  if (["queued", "running"].includes(run.status) || !run.durable || !durableReady()) return base;
  if (run.status === "waiting") {
    const wait = store.list(w, "workflow_waits").find((r) => r.id === runId);
    return { ...base, question: wait?.question, returns: wait?.returns };
  }
  const job = run.job ?? runId;
  const st = await DBOS.getWorkflowStatus(job);
  if (st?.status === "SUCCESS") return ((await DBOS.getResult<RunOutcome>(job, 1)) as RunOutcome) ?? base;
  return base;
}
// Stop a queued, running or waiting durable run. Steps already done stay done.
export async function cancelRun(store: Store, identity: Identity, runId: string) {
  const w = identity.workspace;
  const run = store.list(w, "workflow_runs").find((r) => r.id === runId);
  if (!run || (run.user !== identity.user && !identity.permissions.includes("configure"))) throw Object.assign(new Error("No run with that id."), { status: 404, safe: true });
  if (!["queued", "running", "waiting"].includes(run.status)) throw Object.assign(new Error("That run has already finished."), { status: 409, safe: true });
  // On record first: a job that DBOS can't be told about yet (Postgres away) sees it and doesn't start.
  if (store.list(w, "workflow_waits").some((r) => r.id === runId)) store.remove(w, "workflow_waits", runId);
  store.put(w, "workflow_runs", { ...run, status: "cancelled", cancelledBy: identity.user });
  // A waiting run has no job. DBOS keeps trying by itself if Postgres is away; don't hold the caller.
  if (run.durable && run.status !== "waiting" && durableReady()) {
    const told = DBOS.cancelWorkflow(run.job ?? runId).catch((e) => console.error(`Cancelling run ${runId}`, e));
    await Promise.race([told, new Promise((r) => setTimeout(r, 5000).unref())]);
  }
  store.audit(w, identity.user, "workflow.run-cancelled", run.workflow);
  return { ok: true };
}
// After a restart, in-process runs that were going can't continue on their own (their calls may have
// half happened); one that reached a checkpoint can be carried on by the person who started it.
// Durable runs are left alone: DBOS carries them on.
export function markInterrupted(store: Store) {
  ensureData(store);
  store.db.exec("UPDATE records SET data=json_set(data,'$.status','interrupted','$.resumable',json(CASE WHEN EXISTS(SELECT 1 FROM run_checkpoints c WHERE c.run_id=records.id) THEN 'true' ELSE 'false' END)) WHERE kind='workflow_runs' AND json_extract(data,'$.status') IN ('running','queued') AND json_extract(data,'$.durable') IS NULL");
}
export async function continueRun(store: Store, services: ServiceAdapters, identity: Identity, runId: string) {
  const w = identity.workspace;
  const gone = (message: string) => Object.assign(new Error(message), { status: 409, safe: true });
  const run = store.list(w, "workflow_runs").find((r) => r.id === runId);
  const cp = loadCheckpoint(store, w, runId);
  if (!run || !cp || cp.user !== identity.user || run.status !== "interrupted") throw gone("That run can't be continued. Start the workflow again.");
  const workflow = store.list(w, "workflows").find((r) => r.id === cp.workflowId);
  if (!workflow || !visibleTo(workflow, identity)) throw gone("The workflow behind that run was deleted.");
  const release = await slot(w);
  try {
    return await execute(store, services, identity, workflow, {}, (["console", "agent", "schedule"].includes(run.trigger) ? run.trigger : "console") as Trigger, undefined, { runId, index: cp.data.index, inputs: cp.data.inputs, results: cp.data.results, steps: cp.data.steps, last: cp.data.last });
  } finally {
    release();
  }
}
export function lastResult(store: Store, identity: Identity, workflowId: string) {
  return store.list(identity.workspace, "workflow_results").find((r) => r.id === `${workflowId}:${identity.user}`) || null;
}
export function forgetResults(store: Store, w: string, workflowId: string) {
  for (const r of store.list(w, "workflow_results")) if (r.workflowId === workflowId) store.remove(w, "workflow_results", r.id);
}

const forbidden = (message: string) => Object.assign(new Error(message), { status: 403 });
const MAX_WORKFLOWS = 500;
const countWorkflows = (store: Store, w: string) => (store.db.prepare("SELECT count(*) AS n FROM records WHERE workspace=? AND kind='workflows'").get(w) as { n: number }).n;
// Saving from the console or from an agent. Agents only ever create disabled drafts. Members
// (who can call tools but not configure) may keep private workflows of their own; sharing a
// workflow with the workspace, or scheduling one for it, takes an admin.
export function saveWorkflow(store: Store, identity: Identity, input: unknown, existing?: Row, source: "console" | "agent" | "template" = "console", applyFix = false) {
  const data = workflowSchema.parse(input);
  const w = identity.workspace;
  const admin = identity.permissions.includes("configure");
  if (existing && !manageable(existing, identity)) throw forbidden("Only an admin or the workflow's owner can change it.");
  if (!admin && data.visibility !== "private") throw forbidden("Only an admin can share a workflow with the workspace. Keep it private.");
  if (!existing && countWorkflows(store, w) >= MAX_WORKFLOWS) throw Object.assign(new Error(`A workspace can hold up to ${MAX_WORKFLOWS} workflows.`), { status: 409 });
  // A schedule kept as it was can still be saved without the plan (it waits); a new or changed one can't.
  if (data.schedule && source !== "agent" && JSON.stringify(data.schedule) !== JSON.stringify(existing?.schedule)) requirePlan(store, w, "workflows.schedules");
  const owner = existing?.createdBy ?? identity.user;
  const row = store.put(w, "workflows", {
    ...(existing || {}),
    ...data,
    enabled: source === "agent" ? false : data.enabled,
    schedule: data.schedule ?? null,
    // A schedule runs as the person who set it, with their access at the time of each run.
    scheduledBy: data.schedule ? (JSON.stringify(data.schedule) === JSON.stringify(existing?.schedule) ? existing?.scheduledBy || identity.user : identity.user) : null,
    source: existing?.source ?? source,
    // A fix an agent proposed stays beside the workflow until it is applied (or turned down).
    proposal: applyFix ? undefined : existing?.proposal,
    // Which app each step's tool belongs to, so the workflow can run where the apps have other names.
    bindings: bindingsFor(store, w, data.steps, existing?.bindings),
    // Changed, so the next scheduled failure is news again (workflow-alerts.ts).
    scheduleAlertedAt: undefined,
    createdBy: owner,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  });
  if (existing && !data.keepLastResult) forgetResults(store, w, row.id);
  syncSchedule(store, w, row);
  store.audit(w, identity.user, applyFix && existing?.proposal ? "workflow.fix-applied" : existing ? "workflow.updated" : source === "agent" ? "workflow.drafted-by-agent" : "workflow.created", row.name);
  return row;
}

// ── Schedules ────────────────────────────────────────────────────────────────
// Each scheduled, enabled workflow has one row in workflow_schedule with the time it is next due;
// a tick reads only rows that are due, so its cost doesn't grow with the number of workflows.
export const scheduleClock = { now: () => Date.now() };
export function initializeWorkflows(store: Store) {
  ensureData(store);
  store.db.exec("CREATE TABLE IF NOT EXISTS workflow_schedule(workflow_id TEXT PRIMARY KEY, workspace TEXT NOT NULL, next_due INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS workflow_schedule_due ON workflow_schedule(next_due);");
  // Built once from the workflows themselves the first time (and after any loss).
  const indexed = (store.db.prepare("SELECT count(*) AS n FROM workflow_schedule").get() as { n: number }).n;
  if (!indexed)
    for (const r of store.db.prepare("SELECT workspace, data FROM records WHERE kind='workflows' AND json_extract(data,'$.schedule') IS NOT NULL").all() as { workspace: string; data: string }[])
      syncSchedule(store, r.workspace, JSON.parse(r.data));
}
export function syncSchedule(store: Store, w: string, wf: Row) {
  const next = wf.enabled && wf.schedule && wf.scheduledBy ? nextDue(wf.schedule, scheduleClock.now()) : undefined;
  if (next === undefined) store.db.prepare("DELETE FROM workflow_schedule WHERE workflow_id=?").run(wf.id);
  else store.db.prepare("INSERT INTO workflow_schedule(workflow_id, workspace, next_due) VALUES (?,?,?) ON CONFLICT(workflow_id) DO UPDATE SET workspace=excluded.workspace, next_due=excluded.next_due").run(wf.id, w, next);
}
export const unschedule = (store: Store, id: string) => store.db.prepare("DELETE FROM workflow_schedule WHERE workflow_id=?").run(id);
const formats = new Map<string, Intl.DateTimeFormat>();
const formatFor = (tz: string) => {
  let f = formats.get(tz);
  if (!f) formats.set(tz, (f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" })));
  return f;
};
// A schedule is due in the minute it names, in its own time zone.
export function dueKey(s: Record<string, any>, now: Date): string | undefined {
  const parts = Object.fromEntries(formatFor(s.timezone || "UTC").formatToParts(now).map((p) => [p.type, p.value]));
  const [h, m] = String(s.at).split(":").map(Number);
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday);
  if (Number(parts.minute) !== m) return;
  if (s.every !== "hour" && Number(parts.hour) !== h) return;
  if (s.every === "weekday" && (day === 0 || day === 6)) return;
  if (s.every === "week" && day !== s.day) return;
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}
// The first due minute at or after `from`. Every time zone's offset is a whole number of quarter
// hours, so only minutes whose UTC minute matches the schedule's minute, modulo 15, can be due.
export function nextDue(s: Record<string, any>, from: number): number | undefined {
  const m = Number(String(s.at).split(":")[1]) % 15;
  let t = Math.ceil(from / 60_000) * 60_000;
  while (new Date(t).getUTCMinutes() % 15 !== m) t += 60_000;
  for (const end = t + 8 * 86_400_000; t <= end; t += 15 * 60_000) if (dueKey(s, new Date(t))) return t;
}
export async function runDueWorkflows(store: Store, services: ServiceAdapters, now = new Date()) {
  const due = store.db.prepare("SELECT workflow_id, workspace, next_due FROM workflow_schedule WHERE next_due <= ? ORDER BY next_due LIMIT 500").all(now.getTime()) as { workflow_id: string; workspace: string; next_due: number }[];
  const started: Promise<unknown>[] = [];
  for (const d of due) {
    const own = store.list(d.workspace, "workflows").find((r) => r.id === d.workflow_id);
    // A shared workflow someone added has its own schedule, on the install.
    const install = own ? undefined : store.list(d.workspace, "workflow_installs").find((r) => r.id === d.workflow_id);
    const wf = own ?? install;
    // Being queued already (Postgres is slow to answer).
    if (starting.has(`sched-${d.workflow_id}-${d.next_due}`)) continue;
    if (!wf?.enabled || !wf.schedule || !wf.scheduledBy) {
      unschedule(store, d.workflow_id);
      continue;
    }
    // In-process: claim this minute before running, so a slow run is never started twice. Durable: the
    // run's id is fixed by the due minute, so it moves on only once the run is queued, and a minute
    // that couldn't be queued (Postgres away, a crash) is tried again rather than lost.
    const next = nextDue(wf.schedule, Math.max(now.getTime(), d.next_due) + 60_000);
    const moveOn = () => {
      if (next === undefined) store.db.prepare("DELETE FROM workflow_schedule WHERE workflow_id=? AND next_due=?").run(wf.id, d.next_due);
      else store.db.prepare("UPDATE workflow_schedule SET next_due=? WHERE workflow_id=? AND next_due=?").run(next, wf.id, d.next_due);
    };
    // Without the plan the time passes and the schedule stays, so it carries on when the plan is back.
    if (!mayUse(store, d.workspace, "workflows.schedules", now.getTime())) {
      moveOn();
      continue;
    }
    const runId = durableReady() ? `sched-${wf.id}-${d.next_due}` : undefined;
    if (!runId) moveOn();
    const run = (workflow: Row, inputs: Record<string, unknown>, opts: RunOptions = {}) =>
      started.push(
        runWorkflow(store, services, identity, workflow, inputs, "schedule", { ...opts, runId }).then(moveOn, (e) => {
          if (!e.engine) {
            moveOn();
            void scheduleFailed(store, d.workspace, wf.id, e.message);
          }
          console.warn(`[${now.toISOString()}] scheduled workflow "${wf.name}" ${e.engine ? "will be tried again" : "failed"}: ${e.message}`);
        }),
      );
    const account = store.db.prepare("SELECT id,email,name,workspace,active_workspace FROM accounts WHERE email=? AND disabled=0").get(wf.scheduledBy) as any;
    const identity = account && identityFor(store, account, d.workspace);
    // Someone who has left the workspace, or lost access to the workflow, no longer runs it.
    if (!identity || !identity.permissions.includes("call") || !visibleTo(wf, identity)) {
      moveOn();
      void scheduleFailed(store, d.workspace, wf.id, "The person who set this schedule can no longer run it here. Someone with access has to set the schedule again.");
      store.audit(d.workspace, wf.scheduledBy, "workflow.schedule-skipped", wf.name);
      continue;
    }
    if (install) {
      const { openInstall } = await import("./workflow-sharing.js");
      const opened = openInstall(store, identity, install);
      if (!opened || "error" in opened) {
        moveOn();
        void scheduleFailed(store, d.workspace, wf.id, (opened && "error" in opened && opened.error) || "The shared workflow is no longer available.");
        store.audit(d.workspace, wf.scheduledBy, "workflow.schedule-skipped", wf.name);
        continue;
      }
      run(opened.workflow!, { ...(install.defaults || {}), ...(install.schedule.inputs || {}) }, { home: opened.home, install });
      continue;
    }
    run(wf, wf.schedule.inputs || {});
  }
  await Promise.all(started);
  return started.length;
}
export function startScheduler(store: Store, services: ServiceAdapters) {
  markInterrupted(store);
  let ticks = 0;
  const timer = setInterval(() => {
    void runDueWorkflows(store, services).catch((e) => console.error("Workflow scheduler", e));
    // Every five minutes, and once soon after a start.
    if (++ticks % 15 === 0) pruneWorkflowData(store);
    if (ticks % 15 === 1) {
      expireWaits(store);
      void reconcileRuns(store).catch((e) => console.error("Workflow runs check", e));
    }
  }, 20_000);
  timer.unref();
  return timer;
}
