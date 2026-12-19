# OrbytLink Apps: vision

Status: idea and plan only. Nothing is built. Written 2026-11-26 from a planning conversation.

## The idea

OrbytLink is an MCP gateway. Workflows are already meant to turn repeated tasks into one call. The vision is to go one step further: let users get whole interactive apps for a task, either **built on the go** (Claude assembles it) or **from a pre-built template**, without anyone writing UI or backend code from scratch.

Example that started this: a user gets leads, then wants to connect several mailboxes and keep a sequencer open, all inside Claude, without leaving to a web console.

The user's mental model:

1. A **database** (external like Supabase, or Google Sheets, or self-hosted).
2. A **backend logic layer** that does the work.
3. A **UI** configured from pre-built components (forms, tables, etc.), not generated from the ground up, wired to the backend with authentication. A few UI pieces plus a "wire".

The goal is a library/framework around this.

## Principles

- **No generated code.** An app is a JSON spec validated by a schema. Claude fills in the spec; it never writes UI code.
- **Pre-built components only**, about eight: table, form, detail, stats, chart, kanban, tabs, button.
- **One renderer.** Extend the existing renderer (`src/workflow-ui.tsx`), used in the console and inside Claude.
- **The panel holds no credentials.** Every call goes through the gateway under the user's own session, and the server checks permissions on each call. Writes need confirmation.
- **Drafts need review**, as with workflows (agent-created apps are saved disabled until reviewed).
- **Console is the fallback** for clients that don't render MCP Apps.
- **Keep scope tight.** Do not grow into Retool or Airtable: small component list, very small expression language.

## What exists today (checked 2026-11-26)

- **Logic:** workflows with forEach, conditions, retries, schedules, judge steps, write-safe retries, run logs, and `.md` import/export (`server/workflows.ts`).
- **Partial UI:** each workflow has a declarative `ui` run screen drawn by one renderer.
- **Capture:** `save_workflow` builds drafts from recorded real calls.
- **Storage:** only per-workflow state (50 keys of 20 KB each) and stored APIs.
- **Gateway:** `server/gateway.ts` declares only `tools` and `prompts`. No `resources`, no `_meta` passthrough, so MCP Apps support starts at zero.
- **No sequencer.** `server/mail.ts` is just Resend invite mail.

## Architecture

An app is a spec:

```
app
 ├─ data:    tables / sources (adapter + schema)
 ├─ actions: workflows, API calls, MCP tool calls
 └─ pages:   components bound to data and actions
```

**Data adapters** share one interface (`schema`, `list`, `get`, `insert`, `update`, `delete`, `query`):
- Built-in per-workspace SQLite (zero-setup default)
- Google Sheets (light use: rate limits, no transactions)
- Postgres / Supabase
- Any stored API or MCP app that returns rows (for example Mail Orbyt `list_leads`)

Credentials stay in the existing vault.

**Logic:** existing workflows as actions, plus button and row-change triggers. Webhooks and branching come later (not built yet).

**UI:** components bind to data and actions with simple expressions, for example `{{leads.selected}}` and `onClick: run(send_to_sequence, rows)`.

**Delivery in Claude (MCP Apps):** one generic `ui://app` resource takes the spec as input, so one bundle serves every app. Needs the gateway to add the `resources` capability and pass `_meta.ui` through tool results, including in search mode (`find_tools` / `call_tool`).

**Auth:** one gateway tool, `app_call(appId, action, args)`, runs under the user's MCP OAuth session.

**Authoring:**
- On the go: Claude calls `create_app`, saved as a draft for review.
- Pre-built: templates (lead tracker, outreach sequencer, CRM board).
- From work already done: capture a task, promote it to an app.
- Specs export and import as Markdown, like workflows.

## About MCP Apps

MCP Apps (SEP-1865) lets a tool return an interactive UI: a `ui://` resource, usually HTML, rendered by the host in a sandboxed iframe that talks to the host over `postMessage` JSON-RPC. It can call tools on its server and send messages into the chat.

**Connect flows from inside Claude:**
- Catalog, status, enable/disable, and API-key forms can live in a panel.
- OAuth consent screens cannot be iframed (providers block it). The panel asks the host to open the consent page (`ui/open-link`), then polls and shows "Connected".
- URL elicitation (newer MCP spec) is a related fallback for clients without MCP Apps.
- Pasted secrets pass through the host, so prefer the link-out path for secrets.
- Unverified: which clients render MCP Apps and how well. Test Claude.ai and Claude Desktop first.

## Sequencer options (do not build one from scratch)

A sequencer engine is a product-sized backend: scheduler, per-mailbox limits and warmup, reply and bounce detection, unsubscribe handling, compliance. MCP Apps only gives the UI. Options:

1. Iframe a third-party web app. Weak: most block framing, and it does not work inside Claude.
2. **Pass through the vendor's MCP server** as a catalog app. Cheap; gives control by conversation.
3. **Use the vendor's API and render our own thin panel.** Vendor runs the engine; we build the UI. Wrap it behind our own `sequence.*` tools so vendors can be swapped.

Catalog rule: only vendor-verified entries. Check the vendor's ToS for being fronted by another product.

**Mail Orbyt as the sequencer (option 2):** `~/p_projects/mail-orbyt/apps/mcp-server` is a real Streamable HTTP MCP server at `/mcp` with about 60 tools (leads, companies, campaigns including `create_campaign_with_sequence`, inboxes including `connect_inbox` and `get_gmail_connect_url`, conversations, signatures, settings, overviews), plus resources, prompts and its own OAuth. It already contains the sequencer engine. Caveats:
- Needs hosting: Postgres, a worker process, and the MCP server, none on our VPS today.
- Returns no `ui://` panels yet.
- Its web app sends `X-Frame-Options: DENY`.
- About 60 tools is a lot of context; use search mode or per-token tool filtering.
- The `mail-orbyt` folder is read-only reference. Changing it (for example adding panels) needs explicit go-ahead. Running it as a service does not.

## Example app

Leads in a table (SQLite or Sheets), a "Send to sequence" button calling Mail Orbyt `create_campaign_with_sequence`, a mailboxes tab calling `connect_inbox`, and a stats card from `get_campaign_overview`. One spec, no custom UI code.

## Risks

- Scope creep toward a low-code platform.
- Spec versioning: add a `version` field and migrations from day one.
- Sheets limits.
- Client support for MCP Apps is unverified.

## Phases

0. **Spike (1-2 days):** pass `_meta.ui` through the gateway, serve one `ui://` resource, test in Claude Desktop and Claude.ai. Settles client support, useful regardless.
1. Tables, with SQLite and Sheets adapters.
2. App spec, renderer and bindings; build one real app by hand.
3. Agent authoring, templates, draft-review flow.
4. Postgres/Supabase adapter, webhooks, branching.
5. Sequencer app on Mail Orbyt as the proof.

Keep it in this repo as separate modules (`app-spec`, `app-runtime`, `adapters`); extract a library later if wanted.

## Open decisions

1. Is built-in SQLite the right zero-setup default, with Sheets and Supabase optional?
2. Run the phase 0 spike before committing to the rest?
3. Is lead-to-sequencer the right first proof app, or something simpler?
4. Sequencer: pass through Mail Orbyt, a third-party vendor, or build one? If a vendor, which one do users already use?
5. If Mail Orbyt: how do we host it, and do we hide its consent screen behind OrbytLink sign-in?
