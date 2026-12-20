import { z } from "zod";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import { appsReady } from "./runtime.js";
import { ACTIONS } from "./manifest.js";
import { connectionsOfKind } from "./connectors.js";
import { APP_UI } from "./ui.js";
import {
  addRows,
  appDetail,
  appRows,
  appViews,
  archiveApp,
  catalog,
  createAppFrom,
  describeApp,
  listApps,
  pauseApp,
  runCommand,
  runManual,
  saveAppManifest,
  startApp,
  updateAppSettings,
} from "./service.js";
import { installApp, shareApp, sharedWithMe } from "./sharing.js";

// ── Apps as agent tools ──────────────────────────────────────────────────────
// The same nine tools serve every app, built-in or written by an agent: the manifest says what an
// app's settings, tables and commands are, and these tools take them as data.

export const APPS = "orbytlink__apps";
export const CREATE = "orbytlink__create_app";
export const SAVE_MANIFEST = "orbytlink__save_app_manifest";
export const ROWS = "orbytlink__app_rows";
export const CONTROL = "orbytlink__app_control";
export const COMMAND = "orbytlink__app_command";
export const OPEN = "orbytlink__open_app";
export const SHARE = "orbytlink__share_app";
export const INSTALL = "orbytlink__install_app";
export const APP_TOOLS = [APPS, CREATE, SAVE_MANIFEST, ROWS, CONTROL, COMMAND, OPEN, SHARE, INSTALL];

const canConfigure = (i: Identity) => i.permissions.includes("configure") || !!i.ownerCanConfigure;
const appId = { type: "string", description: "The app's id from orbytlink__apps" };

const MANIFEST_GUIDE = `A manifest is JSON:
{key: "kebab-name", name, description, version: 1,
 settings: {field: {type, label?, required?, default?, min?, max?, enum?, connection?: "gmail", items?: {...}}},
 rules?: [{check: expr, message, path?}], start_rules?: [{check, message}], consts?: {...},
 tables: {name: {scope?: "instance"|"workspace", fields: {...; input: false for fields only workflows set}, unique?: field, status?: field, skip?: [{when, reason}]}},
 workflows: {name: {trigger: {insert: table, when?} | {every: minutes} | {manual: true, inputs?} | {webhook: true}, signals?: [names], on_signal?: steps, steps}},
 routines?: {name: {params, steps}}, commands?: {name: {table, label, steps}}, links?: {name: {table, title, confirm, button, done, steps}},
 views: [{type: "stats", table?, by?, items?: [{label, value}]} | {type: "table", table, columns: [{field|value, label}], commands?, add?} | {type: "log"}],
 summary?: {name: expr}}
Field types: ${["string", "text", "email", "number", "integer", "boolean", "map", "json", "list", "connection", "datetime"].join(", ")}.
Steps (each an object with one of): set {var: expr}; reload: true (re-read row, settings); query {table, where?: {field: expr}, filter?: expr over item (runs in the database; on item's values use only the pure functions, work out now(), count() and the like in the parts that don't read item), order?, desc?, limit?, one?} with as; insert {table, values, on_conflict?: "ignore"|"update"}; update {row?: expr, set}; if: expr, then, else?; loop: steps, while?, max?; break: true; for_each: expr, as, do; wait {for: ms expr | until}; quota {name, limit, per: "day"|"hour"}; action: name, args, as?, catch?: true (failure → {error}), on_hold?: "skip"; signal {workflow, row?, signal}; start {workflow, row?}; log {kind, detail?}; call: routine, with?; finish: expr; fail: text.
Actions: ${Object.entries(ACTIONS).map(([n, a]) => `${n}(${a.args.join(", ")}${a.optional.length ? `; optional ${a.optional.join(", ")}` : ""}): ${a.description}`).join(" ")}
Expressions: literals, a.b, a[0], ! - * / % + < <= > >= == != && || ?? ?:, x => … lambdas, and functions len lower upper trim string number round floor abs min max contains starts_with ends_with replace split join slice first_word coalesce keys merge unique flat map filter find some every sum sort_by json parse_json date day_of render(text, values) vars(text), and now() today() days(n) hours(n) minutes(n) count(table, where?) lookup(table, where) count_events(kind) running() link(name). Variables: settings, app, consts, row (in row workflows, commands, links), input, signal. Text fields (log, messages, pages) are templates with {{ expression }}.`;

export function appTools(store: Store, identity: Identity) {
  if (!canConfigure(identity) || !appsReady()) return [];
  const templates = catalog(store, identity.workspace);
  const gmail = connectionsOfKind(store, identity.workspace, "gmail");
  const shared = sharedWithMe(store, identity);
  return [
    {
      name: APPS,
      title: "Apps",
      description: `List this workspace's apps (long-running automations like email sequences) and the apps that can be made: ${templates.map((t) => `${t.key} (${t.name})`).join(", ")}. Give an app id for its rows and recent activity. Gmail connections for settings of type connection: ${gmail.length ? gmail.map((g) => `${g.id} (${g.name})`).join("; ") : "none yet: the user connects Gmail in OrbytLink → Catalog → APIs → Gmail (one click), then you list apps again"}.${shared.length ? ` Shared with you from other workspaces, to install with orbytlink__install_app: ${shared.map((x) => `${x.from} (${x.name}${x.installed ? (x.installed.updateAvailable ? ", installed, update available" : ", installed") : ""})`).join(", ")}.` : ""}`,
      inputSchema: { type: "object", properties: { app: appId, templates: { type: "boolean", description: "true for the full description of every app that can be made: settings, tables, commands" } } },
      annotations: { readOnlyHint: true },
    },
    {
      name: CREATE,
      title: "Create an app",
      description:
        "Create an app from one listed by orbytlink__apps (template is its key), as a draft, with its settings; or update an app's name and settings with app. Nothing runs until orbytlink__app_control start. Show the user the settings (for an email sequence: the emails) before starting.",
      inputSchema: {
        type: "object",
        properties: {
          template: { type: "string", enum: templates.map((t) => t.key) },
          name: { type: "string", description: "What the user calls it, e.g. 'Q1 outreach'" },
          settings: { type: "object", description: "The app's settings, as orbytlink__apps {templates: true} describes them" },
          app: { type: "string", description: "Only to update an existing app" },
        },
        required: ["name"],
      },
      annotations: { idempotentHint: true },
    },
    {
      name: SAVE_MANIFEST,
      title: "Write an app",
      description: `Write a new kind of app for this workspace when no listed one fits: a manifest describing its data, durable workflows (they can wait days, retry, react to signals) and views. Saving again with the same key makes a new version; apps already made keep theirs. Then create it with orbytlink__create_app. Only when the user asks for an automation that needs it.\n\n${MANIFEST_GUIDE}`,
      inputSchema: { type: "object", properties: { manifest: { type: "object" } }, required: ["manifest"] },
    },
    {
      name: ROWS,
      title: "Add rows to an app",
      description: "Add up to 1,000 rows to a table of an app (contacts to an email sequence, keywords to a tracker), or list a table's rows when rows is left out. Rows already there or blocked (unsubscribed) are skipped. If the app is running, rows start their workflow right away.",
      inputSchema: {
        type: "object",
        properties: { app: appId, table: { type: "string" }, rows: { type: "array", items: { type: "object" } } },
        required: ["app", "table"],
      },
    },
    {
      name: CONTROL,
      title: "Start, pause or archive an app",
      description: "start (or resume) an app, pause it, archive it, or run one of its workflows now (run, with workflow). Starting an app that sends email or calls tools acts as the workspace: only after the user approved it.",
      inputSchema: {
        type: "object",
        properties: { app: appId, action: { type: "string", enum: ["start", "pause", "archive", "run"] }, workflow: { type: "string" }, input: { type: "object" } },
        required: ["app", "action"],
      },
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    {
      name: COMMAND,
      title: "Run an app command on a row",
      description: "Run one of an app's commands on a row, such as stop on an email sequence's contact.",
      inputSchema: { type: "object", properties: { app: appId, row: { type: "string" }, command: { type: "string" } }, required: ["app", "row", "command"] },
    },
    {
      name: OPEN,
      title: "Open an app",
      description: "Show an app's page: its numbers, tables with their buttons, and activity. The user can add rows, start, pause and use commands there.",
      inputSchema: { type: "object", properties: { app: appId }, required: ["app"] },
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: APP_UI }, "ui/resourceUri": APP_UI },
    },
    {
      name: SHARE,
      title: "Share an app with another workspace",
      description:
        "Share one of this workspace's own apps (its manifest and the functions it calls, by key) with people (emails) or organizations the user belongs to, so they can install a copy in their workspace; or stop sharing (stop: true, optionally naming whom). They get the file, never this workspace's running apps, rows or connections: their copy runs on their own settings, schedules and credit. Later versions saved here reach them as an update they choose to install.",
      inputSchema: {
        type: "object",
        properties: {
          key: { type: "string", description: "The app's key, as orbytlink__apps lists it" },
          people: { type: "array", items: { type: "string" }, description: "Email addresses" },
          orgs: { type: "array", items: { type: "string" }, description: "Organization ids the user belongs to" },
          stop: { type: "boolean" },
        },
        required: ["key"],
      },
    },
    {
      name: INSTALL,
      title: "Install a shared app",
      description:
        "Copy an app another workspace shared with the user into this workspace (from: <workspace>/<key>, as orbytlink__apps lists it), with the functions it calls; installing again takes its newest version. Then make apps from it with orbytlink__create_app: settings, connections and schedules are this workspace's, and runs are paid from this workspace's credit. Only when the user asks for it.",
      inputSchema: {
        type: "object",
        properties: {
          from: { type: "string" },
          as: { type: "string", description: "A different key, if this workspace already uses the app's" },
          replaceFunctions: { type: "boolean", description: "Use the shared app's functions where this workspace has its own of the same name" },
        },
        required: ["from"],
      },
    },
  ];
}

const out = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 1) }] });
const str = (v: unknown) => (typeof v === "string" ? v : "");
export async function callAppTool(store: Store, identity: Identity, name: string, args: Record<string, unknown>) {
  if (!APP_TOOLS.includes(name)) return undefined;
  if (!canConfigure(identity)) return { content: [{ type: "text" as const, text: "Only an admin's agent can run apps." }], isError: true };
  const i: Identity = identity.permissions.includes("configure") ? identity : { ...identity, permissions: [...identity.permissions, "configure"] };
  const app = str(args.app);
  try {
    if (name === APPS) {
      if (app) return out(appDetail(store, i, app));
      const shared = sharedWithMe(store, i);
      return out({
        apps: listApps(store, i.workspace).map((a) => describeApp(store, a)),
        ...(args.templates ? { templates: catalog(store, i.workspace) } : {}),
        ...(shared.length ? { sharedWithYou: shared } : {}),
      });
    }
    if (name === CREATE) return out(app ? updateAppSettings(store, i, app, { name: args.name, settings: args.settings }) : createAppFrom(store, i, { app: args.template, name: args.name, settings: args.settings }));
    if (name === SAVE_MANIFEST) return out(saveAppManifest(store, i, args.manifest));
    if (name === ROWS) return out(args.rows === undefined ? appRows(store, i, app, str(args.table)) : await addRows(store, i, app, str(args.table), args.rows));
    if (name === CONTROL) {
      if (args.action === "start") return out(await startApp(store, i, app));
      if (args.action === "pause") return out(pauseApp(store, i, app));
      if (args.action === "archive") return out(await archiveApp(store, i, app));
      if (args.action === "run") return out(await runManual(store, i, app, str(args.workflow), args.input));
      return { content: [{ type: "text" as const, text: "action: start, pause, archive or run" }], isError: true };
    }
    if (name === COMMAND) return out(await runCommand(store, i, app, str(args.row), str(args.command)));
    if (name === SHARE) return out(shareApp(store, i, args));
    if (name === INSTALL) return out(await installApp(store, i, args));
    const v = appViews(store, i, app);
    const counts = Object.entries(v.app.counts)
      .map(([t, c]) => `${t}: ${typeof c === "number" ? c : Object.entries(c).map(([k, n]) => `${n} ${k}`).join(", ") || "none"}`)
      .join("; ");
    return {
      content: [{ type: "text" as const, text: `${v.app.name} (${v.app.app.name}) is ${v.app.status}${v.app.holdReason ? `, held: ${v.app.holdReason}` : ""}. ${counts}. The user sees the app's page.` }],
      structuredContent: v,
    };
  } catch (error) {
    const message =
      error instanceof z.ZodError ? error.issues.map((x) => `${x.path.join(".") || "input"}: ${x.message}`).join("; ") : String((error as Error).message ?? error);
    return { content: [{ type: "text" as const, text: message }], isError: true };
  }
}
