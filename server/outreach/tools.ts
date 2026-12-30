// Outreach as one agent tool: everything the /outreach page does, by action, on the same service
// code, so what an agent does shows up on the page and the other way round. Connecting a Gmail
// mailbox still needs a person in the browser (Google's sign-in); the tool returns that link.
import type { Store } from "../store.js";
import { buildList } from "./find.js";
import type { Identity } from "../schema.js";
import { startAppConnect } from "../oauth.js";
import { personIn } from "../codeapps/runner.js";
import {
  approve,
  campaignView,
  campaigns,
  createCampaign,
  createList,
  deleteCampaign,
  deleteLeads,
  deleteList,
  editMessage,
  enroll,
  enrollments,
  importLeads,
  inbox,
  listLeads,
  lists,
  mailboxes,
  messages,
  overview,
  saveCampaign,
  saveMailbox,
  setStatus,
  suppress,
  suppressions,
  unsuppress,
} from "./service.js";
import { tick } from "./engine.js";
import { health } from "./health.js";

export const OUTREACH_TOOL = "orbytlink__outreach";

const ACTIONS = [
  "overview",
  "list_leads",
  "import_leads",
  "build_list",
  "delete_leads",
  "create_list",
  "delete_list",
  "suppression",
  "suppress",
  "unsuppress",
  "list_campaigns",
  "get_campaign",
  "create_campaign",
  "update_campaign",
  "add_leads",
  "campaign_leads",
  "start_campaign",
  "pause_campaign",
  "delete_campaign",
  "list_emails",
  "edit_email",
  "review_emails",
  "inbox",
  "mailboxes",
  "health",
  "update_mailbox",
  "connect_mailbox",
  "send_now",
] as const;
const ADMIN_ACTIONS = new Set(["unsuppress", "update_mailbox", "connect_mailbox"]);

const origin = () => (process.env.APP_ORIGIN || "http://127.0.0.1:3100").replace(/\/+$/, "");
const link = (id?: number) => `${origin()}/outreach${id ? `#campaign=${id}` : ""}`;
const isAdmin = (i: Identity) => i.permissions.includes("configure") || !!i.ownerCanConfigure;

const DESCRIPTION = `Cold email outreach from the workspace's Gmail mailboxes (OrbytLink Outreach, also at ${"<origin>"}/outreach). Pick an action:
- overview: counts, mailboxes, lists and campaigns. Start here.
- Leads: list_leads {list?, search?, offset?}; import_leads {rows: [{email, first_name?, last_name?, company?, title?, ...any other field}], list? (new list name) or listId?}, up to 5000 rows a call; build_list {description of the ideal customer: role, industry, size, place; list: name; limit?: 5-50, default 25}: find matching people with work emails and save them (paid from credit: tell the user the price first, from orbytlink__instant_get parallel.people.search and best.people.email.find); delete_leads {ids}; create_list {name}; delete_list {id}.
- Do-not-contact: suppression; suppress {value: email or @domain.com}; unsuppress {value} (admins).
- Campaigns: list_campaigns; get_campaign {campaign}; create_campaign {name, steps?, settings?}; update_campaign {campaign, name?, steps?, settings?}; add_leads {campaign, lists?: [list ids], leads?: [lead ids]}; campaign_leads {campaign, status?}; start_campaign / pause_campaign / delete_campaign {campaign}.
  steps (replaces all, max 10): [{subject, body, delay_days, mode}]. Step 1 goes out at once (in the window); each later step waits delay_days after the one before and stops when the lead replies, bounces or unsubscribes. A follow-up with an empty subject replies in the same thread. mode "template" uses body as written, with merge fields like {{first_name|there}} ({{field|fallback}}, any imported field); mode "ai" writes each email per lead, with body as instructions and settings.brief as context.
  settings: {mailboxes: [mailbox apiId], dailyLimit, window: {start: "09:00", end: "17:00", days: [1,2,3,4,5] (0=Sunday), tz: IANA zone like "Asia/Kolkata"}, review: true (each email waits for approval before sending), trackOpens, unsubscribe, brief, model}.
- Emails: list_emails {campaign?, status?: draft (waiting for review) | queued | sent | failed | skipped}; edit_email {id, subject?, body?}; review_emails {ids, decision: approve | skip} (skip takes that lead out of the campaign).
- inbox {type?: replies (default) | bounce | unsubscribe | all}.
- mailboxes; update_mailbox {mailbox, enabled?, dailyLimit?, gapSeconds?, gradual?, bounceLimit?, fromName?, signature?} (admins); connect_mailbox (admins): returns a link the user opens to connect Gmail; you can't connect it yourself.
- health: for each mailbox and domain, a status (good, attention, risk, or new: too few emails to judge) with the reasons and fixes, bounce, reply and unsubscribe rates, and the domain's SPF, DKIM and DMARC. Check it before start_campaign. A new mailbox starts at 5 emails a day and rises by 2 each day it sends, up to dailyLimit (gradual: false turns that off). A mailbox pauses itself when bounceLimit percent (5 unless changed) of its last 7 days' emails bounce; only a person can resume it, in Outreach → Mailboxes.
- send_now: write and send what is due now instead of waiting for the next pass (it runs every 30 seconds anyway).
Sending is real email to real people: before start_campaign, show the user the steps, settings and how many leads are enrolled, and start only when they say so. Ask before delete_campaign, delete_leads and delete_list. Campaigns run on OrbytLink's server on their own once started; the user can watch them at the link returned.`;

export function outreachTools(identity: Identity) {
  if (!identity.permissions.includes("call")) return [];
  return [
    {
      name: OUTREACH_TOOL,
      title: "Outreach (email campaigns)",
      description: DESCRIPTION.replace("<origin>", origin()),
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: [...ACTIONS] },
          campaign: { type: "integer", description: "Campaign id" },
          id: { type: "integer", description: "List id (delete_list) or email id (edit_email)" },
          ids: { type: "array", items: { type: "integer" }, description: "Lead ids (delete_leads) or email ids (review_emails)" },
          name: { type: "string" },
          rows: { type: "array", items: { type: "object" }, description: "Leads to import: each has email, plus any fields" },
          list: { type: "string", description: "import_leads and build_list: name of a new list to put them in; list_leads: a list id to filter by; add_leads: a list's name" },
          description: { type: "string", description: "build_list: the ideal customer in words" },
          limit: { type: "integer", description: "build_list: how many people to look for" },
          listId: { type: "integer", description: "import_leads: an existing list to add them to" },
          lists: { type: "array", items: { type: "integer" }, description: "add_leads: list ids" },
          leads: { type: "array", items: { type: "integer" }, description: "add_leads: lead ids" },
          search: { type: "string" },
          status: { type: "string" },
          type: { type: "string" },
          offset: { type: "integer" },
          value: { type: "string", description: "An email address or @domain.com" },
          steps: {
            type: "array",
            items: {
              type: "object",
              properties: { subject: { type: "string" }, body: { type: "string" }, delay_days: { type: "integer" }, mode: { type: "string", enum: ["template", "ai"] } },
              required: ["body"],
            },
          },
          settings: { type: "object", description: "Campaign settings; only the keys given change" },
          subject: { type: "string" },
          body: { type: "string" },
          decision: { type: "string", enum: ["approve", "skip"] },
          mailbox: { type: "string", description: "A mailbox's apiId, from mailboxes" },
          enabled: { type: "boolean" },
          dailyLimit: { type: "integer" },
          gapSeconds: { type: "integer" },
          gradual: { type: "boolean", description: "Start a new mailbox slowly (on unless changed)" },
          bounceLimit: { type: "number", description: "Percent of bounces that pauses the mailbox, 1-20" },
          fromName: { type: "string" },
          signature: { type: "string" },
        },
        required: ["action"],
      },
    },
  ];
}

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError: true } : {}) });
const json = (v: unknown) => text(JSON.stringify(v, null, 1));

export async function callOutreachTool(store: Store, identity: Identity, name: string, args: Record<string, any>) {
  if (name !== OUTREACH_TOOL) return;
  if (!outreachTools(identity).length) return text("This connection can't use Outreach.", true);
  const action = String(args.action ?? "");
  if (!(ACTIONS as readonly string[]).includes(action)) return text(`Unknown action. Use one of: ${ACTIONS.join(", ")}.`, true);
  if (ADMIN_ACTIONS.has(action) && !isAdmin(identity)) return text("Only a workspace admin can do that. Ask an admin, or do it in OrbytLink → Outreach.", true);
  const w = identity.workspace;
  // A tool call is never a person pressing Approve, even from an app function a signed-in person runs.
  const asAgent: Identity = { ...identity, authMethod: "token" };
  const c = args.campaign;
  try {
    switch (action) {
      case "overview":
        return json({ ...overview(store, w), link: link(), admin: isAdmin(identity), mailboxes: mailboxes(store, w), lists: lists(store, w), campaigns: campaigns(store, w) });
      case "list_leads":
        return json(listLeads(store, w, { list: args.list, search: args.search, offset: args.offset }));
      case "import_leads":
        return json(importLeads(store, identity, { rows: args.rows, list: args.list, listId: args.listId }));
      case "build_list":
        return json(await buildList(store, identity, { description: args.description, limit: args.limit, list: args.list }));
      case "delete_leads":
        return json(deleteLeads(store, identity, args.ids));
      case "create_list":
        return json(createList(store, identity, String(args.name ?? "").trim()));
      case "delete_list":
        return json(deleteList(store, w, Number(args.id)));
      case "suppression":
        return json({ entries: suppressions(store, w) });
      case "suppress":
        return json(suppress(store, w, String(args.value ?? ""), "added"));
      case "unsuppress":
        return json(unsuppress(store, w, String(args.value ?? "")));
      case "list_campaigns":
        return json({ campaigns: campaigns(store, w), link: link() });
      case "get_campaign":
        return json({ ...campaignView(store, w, Number(c)), link: link(Number(c)) });
      case "create_campaign": {
        const { id } = createCampaign(store, identity, String(args.name ?? ""));
        const view = args.steps || args.settings ? saveCampaign(store, asAgent, id, { steps: args.steps, settings: args.settings }) : campaignView(store, w, id);
        return json({ ...view, link: link(id), next: "Add leads with add_leads, check the settings, then start_campaign once the user agrees." });
      }
      case "update_campaign":
        return json({ ...saveCampaign(store, asAgent, c, { name: args.name, steps: args.steps, settings: args.settings }), link: link(Number(c)) });
      case "add_leads":
        return json(enroll(store, identity, c, { list: args.list, lists: args.lists, leads: args.leads }));
      case "campaign_leads":
        return json(enrollments(store, w, Number(c), { status: args.status, offset: args.offset }));
      case "start_campaign":
      case "pause_campaign":
        return json({ ...setStatus(store, identity, c, action === "start_campaign" ? "active" : "paused"), link: link(Number(c)) });
      case "delete_campaign":
        return json(deleteCampaign(store, identity, c));
      case "list_emails":
        return json(messages(store, w, { campaign: c, status: args.status, offset: args.offset }));
      case "edit_email":
        return json(editMessage(store, w, args.id, { subject: args.subject, body: args.body }));
      case "review_emails":
        if (!["approve", "skip"].includes(String(args.decision))) return text("decision is approve or skip.", true);
        return json(approve(store, asAgent, args.ids, String(args.decision)));
      case "inbox":
        return json(inbox(store, w, { type: args.type === "replies" ? undefined : args.type, offset: args.offset }));
      case "mailboxes":
        return json({ mailboxes: mailboxes(store, w) });
      case "health":
        return json(await health(store, w));
      case "update_mailbox":
        return json(saveMailbox(store, identity, String(args.mailbox ?? ""), args));
      case "connect_mailbox": {
        const who = identity.accountId ? identity : personIn(store, identity.email || identity.user, w);
        if (!who?.accountId) return text("Connect the mailbox in OrbytLink → Outreach → Mailboxes.", true);
        return json({ url: startAppConnect(store, who, "gmail", { send: true }), next: "Give the user this link to connect their Gmail; then call mailboxes to see it." });
      }
      case "send_now":
        await tick(store);
        return json({ ok: true, ...overview(store, w) });
    }
  } catch (error) {
    return text(String((error as Error).message ?? error), true);
  }
}
