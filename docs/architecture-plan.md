# Micro-apps: Phase 2 architecture plan

> **Superseded (2026-12-21).** Manifest apps, their runtime and DBOS were removed. Apps are now code
> that Claude writes, run in the workerd apps runner (`runner/`, `server/codeapps/`). Kept as history.

As of 2026-12-04. Follows `docs/analysis.md`. Phase 3 questions are at the end.

**Decision (2026-12-04, owner): DBOS is the durable engine.** It runs as a TypeScript library inside the
OrbytLink process, with its own state in a Postgres container. All OrbytLink data stays in SQLite. The first
slice, email sequences on DBOS, is built and tested (section 11). The rest of this plan is still a plan.

## 1. Recommendation

- **Build micro-apps on the current TypeScript stack.** The one addition is DBOS for durable execution:
  - DBOS gives durable steps, sleeps, messages between workflows, and automatic resume after a crash or deploy.
  - Its state lives in Postgres (`DBOS_SYSTEM_DATABASE_URL`).
  - OrbytLink's own data (workspaces, credentials, credit, ledger, app data) stays in SQLite.
- **The DBOS version is pinned** (`DURABLE_VERSION`, `server/durable.ts`), so a deploy resumes waiting
  workflows instead of stranding them. Workflow code must therefore stay replay-compatible: keep the order of
  steps, sleeps and receives, or branch on `DBOS.patch()`.
- **An app manifest** grows out of today's `workflowSchema`. It adds app data tables, durable waits, more
  triggers (webhook, record change) and views rendered as MCP Apps.
- **One generic runtime** runs every manifest as a DBOS workflow: an interpreter whose input is the manifest
  version. It reuses the gateway's credentials, charging, ledger, logging and per-request tool lists unchanged.
- **Not adopted:** Go, Temporal, and moving OrbytLink data to Postgres.
  - None of them is needed for the product's load.
  - Each adds a second language, a cluster or a data migration.

## 2. Alternatives considered

| Option | For, in this codebase | Against, in this codebase |
|---|---|---|
| Extend current engine, SQLite only (first recommendation) | Reuses about 1,000 lines of engine and its tests, plus charging, logging, sharing and MCP exposure. No new infrastructure. Shared TypeScript types with the console. | One process. Timers, resume and leases must be written by hand, a few hundred lines. Throughput is limited to one box. |
| **DBOS (TypeScript) with Postgres for its state only (chosen)** | A library in the same process: durable steps, `DBOS.sleep`, `DBOS.send`/`recv`, queues, automatic recovery. MIT licence. No data migration: only DBOS's own tables are in Postgres. | One Postgres container to run and back up. Two stores, so a send and its credit charge aren't one transaction (handled with idempotent sends). The TypeScript SDK has no SQLite support. Its suspend mode, which parks waiting workflows outside memory, is an Enterprise feature, so waiting contacts are held in memory. |
| River (Go) | Durable jobs on Postgres | Go-only, so the engine would be rewritten in Go. |
| Temporal on Postgres, self-hosted | The strongest durable waits, signals and versioning, and you know it. Its TypeScript SDK fits the stack. | A Temporal server plus Postgres to run on the VPS. Deterministic-workflow rules. A second store for run state, so a run and its ledger charge can't be written in one transaction. |
| Temporal Cloud | Temporal without running it | A usage bill on every step and timer. Run data leaves your box. Still a second store. |
| Restate | A single binary with durable steps and timers | One more system to learn, run and back up. Early in its ecosystem. |
| Temporal on SQLite | Easiest Temporal start | Temporal supports SQLite for development only. Not for production. |
| Rewrite backend in Go | Lower memory and CPU | Weeks of rewrite of 15,000 lines and 7,700 lines of tests. The MCP SDK lags the TypeScript one. No user-visible gain (see the earlier discussion: calls wait on upstream services, not on CPU). |

**On the brief's SQLite claim** ("one writer breaks under shared team apps"):
- SQLite in WAL mode takes thousands of short write transactions a second from one process, and readers never
  block.
- The real limit is one process on one machine, not team sharing.
- That limit is far off for this product's load. It becomes real only when a second app server is needed.

## 3. Manifest schema draft

A manifest is JSON validated by zod (the same pattern as `workflowSchema`), exported as JSON Schema for
agents. It has the four parts from the brief plus `triggers`. Draft shape:

```ts
app = {
  name, description, icon?,
  // Data: app-owned tables. Rows are JSON; listed fields are indexed and filterable.
  tables: { [table]: { fields: { [field]: { type: "text"|"number"|"date"|"bool"|"email"|"url"|"select"|"json", options?, required? } },
                       index?: field[] /* at most 3 */ } },
  // Actions: named, typed wrappers around one gateway tool, stored API, AI call or record operation.
  actions: { [action]: { tool | record: "insert"|"update"|"query"|"delete", args: {templates}, input: {schema}, writes: bool, approval?: bool } },
  // Workflows: today's steps, plus the new step kinds below.
  workflows: { [workflow]: { trigger: Trigger, steps: Step[] } },
  // Views: preset components bound to tables and actions; rendered as MCP Apps and in the console.
  views: { [view]: { component: "table"|"form"|"kanban"|"timeline"|"run_log"|"approval"|"stats"|"chart", source?, fields?, actions? } },
  budget?: { monthlyUsd, perRunUsd },
}
Trigger = { manual } | { schedule: {every, at, timezone} } | { webhook: {} } | { record: {table, on: "insert"|"update"} } | { tick: { everyMinutes } }
Step    = today's step (tool, args, forEach, when, retries, repeatable, cache, remember)
        | { wait: { until: expr } | { for: "3d" } }          // a stored timer: the run sleeps, costs nothing
        | { branch: [{ when: expr, steps: Step[] }], else?: Step[] }
        | { record: "insert"|"update"|"query", table, set?, where? }
        | { approval: { message, to: "owner"|"runner" } }  // generalises today's judge pause
        | { judge } | { ai }                               // as today
expr    = one-line expression (comparisons, dates, maths) over input/steps/row/state
```

Example: the email sequencer as a manifest (trimmed):

```json
{
  "name": "Email sequencer",
  "tables": {
    "contacts": { "fields": { "email": {"type":"email","required":true}, "name": {"type":"text"},
                  "step": {"type":"number"}, "next_at": {"type":"date"},
                  "status": {"type":"select","options":["active","replied","bounced","unsubscribed","done"]} },
                  "index": ["status", "next_at"] },
    "steps": { "fields": { "n": {"type":"number"}, "delay_days": {"type":"number"}, "subject": {"type":"text"}, "body": {"type":"text"} } }
  },
  "actions": {
    "send": { "tool": "gmail__send_message", "writes": true, "args": { "to": "{{row.email}}", "subject": "{{steps.write.json.subject}}", "body": "{{steps.write.json.body}}" } },
    "check_reply": { "tool": "gmail__search_messages", "writes": false, "args": { "query": "from:{{row.email}} newer_than:30d" } }
  },
  "workflows": {
    "tick": {
      "trigger": { "tick": { "everyMinutes": 15 } },
      "steps": [
        { "id": "due", "record": "query", "table": "contacts", "where": "status == 'active' && next_at <= now()", "limit": 50 },
        { "id": "each", "forEach": "{{steps.due.json}}", "steps": [
          { "id": "reply", "action": "check_reply" },
          { "branch": [{ "when": "size(steps.reply.json.messages) > 0", "steps": [
              { "record": "update", "table": "contacts", "set": { "status": "'replied'" } } ] }],
            "else": [
              { "id": "write", "tool": "orbytlink__ai_generate", "args": { "task": "Personalise step {{row.step}} for {{row.name}}" } },
              { "id": "sent", "action": "send" },
              { "record": "update", "table": "contacts", "set": { "step": "row.step + 1", "next_at": "now() + days(next_step.delay_days)" } } ] }
        ] }
      ]
    }
  },
  "views": {
    "contacts": { "component": "table", "source": "contacts", "fields": ["email","name","step","status","next_at"] },
    "add": { "component": "form", "source": "contacts", "fields": ["email","name"] },
    "runs": { "component": "run_log" }
  },
  "budget": { "monthlyUsd": 20 }
}
```

How it scales:
- The sequence is one workflow per 15-minute tick, working through due rows in batches.
- It is never one workflow per contact, as the brief asks.
- "Wait 3 days" is just the `next_at` column on the row.

## 4. Component diagram

```
 Claude / ChatGPT / VS Code ──MCP──▶  /mcp gateway (gateway.ts)
   (MCP Apps iframe) ◀──ui://app/…──   │  tools: app__<app>__<action>, app__<app>__open
                                       │  resources: ui://orbytlink/app/<id>/<view>
 Browser / scripts ──REST, webhook──▶ /api/apps/:id/…  (app.ts)
                                       │
                                       ▼
                         App runtime (new: server/apps/)
                ┌────────── compile manifest version → plan (cached by hash)
                │           run slices ≤ 2 min, checkpoint, sleep on wait/approval
                │           expressions, record ops, budgets, idempotency
                ▼
     Worker loop (extends startScheduler): picks due runs + ticks by lease
                │
                ├──▶ step runner (workflows.ts callStep: tools, APIs, AI, scrape, Instant…)
                │        └──▶ checkService / chargeService → usage_calls ledger
                │        └──▶ credentialFor (workspace connections, OAuth refresh)
                ▼
     SQLite (store.ts): apps, app_versions, app_rows, app_runs, app_effects, records, ledger
```

## 5. Data model

All new tables are keyed by `workspace`, like the rest of the store.

| Table | Columns | Purpose |
|---|---|---|
| `apps` | id, workspace, slug, name, owner, visibility (workspace/private), live_version, status (draft/live/archived), last_run_at | One row per app |
| `app_versions` | app_id, version, manifest JSON, hash, created_by, created_at, tested_at | Immutable versions; runs pin one |
| `app_rows` | workspace, app_id, tbl, id, data JSON, k1, k2, k3, updated_at | App data; `k1–k3` hold the manifest's indexed fields; index on (app_id, tbl, k1), (app_id, tbl, k2)… |
| `app_runs` | id, workspace, app_id, version, workflow, trigger, status (queued/running/sleeping/waiting/succeeded/failed), wake_at, lease_until, cursor JSON, cost_micro, started_by, created_at | Durable runs; the worker picks `status='sleeping' AND wake_at<=now` or queued |
| `app_steps` | run_id, seq, step_id, item, status, ms, cost_micro, input, output (truncated) | Run history shown in the run log view |
| `app_effects` | workspace, key (hash of run+step+item), result, created_at | Idempotency: a write whose key is present is not repeated |
| `app_budgets` | app_id, month, spent_micro | Per-app monthly spend, checked beside workspace credit |

Today's `workflows`, `workflow_runs`, `workflow_state` and `run_checkpoints` stay. Existing workflows keep
working unchanged (section 7).

## 6. How each gap is handled

- **Shared credentials:**
  - v1 is as today: an app uses the workspace's connections, which an admin set up.
  - v2 adds an optional per-member connection that the runtime prefers when the runner has one (a
    `credentialFor(store, w, c, user)` overload). For example, each rep sends from their own Gmail.
  - Needs your call (question 1).
- **Cost guardrails:**
  - Every step already goes through `checkService` / AI credit checks. Add a per-app monthly budget and a
    per-run cap, both checked in the same place.
  - A cost estimate before a run, from catalog prices × planned calls (the batch size is known).
  - Existing `cache` and per-workspace concurrency stay.
- **Safe side effects:**
  - Every writing step (`changesThings`, already in `workflows.ts:287`) gets an idempotency key, hash of
    run + step + item, recorded in `app_effects` after success. A retry or resume skips keys already done.
  - Upstreams that accept an `Idempotency-Key` header get it.
  - Actions marked `approval: true` pause the run on an approval card, extending today's `judge` pause.
- **Run history:**
  - `app_steps` with status, time, cost and error per step and item, shown in a `run_log` view in the console
    and in Claude.
  - "Retry failed items" re-runs only failed items, using the idempotency keys.
- **Versioning:**
  - Publishing makes a new immutable `app_versions` row. Runs pin the version they started on, and sleeping
    runs wake on their pinned version.
  - Data tables only gain fields. Removing a field needs an explicit migration step.
- **Test mode:**
  - A dry run against the draft version. Writing steps are stubbed: their arguments are shown, not sent, using
    the existing `changesThings` classification.
  - Reads and AI run for real, with cost shown. A version must pass a dry run before it can go live
    (`tested_at`).
- **App sprawl:**
  - Every app has an owner. Apps with no run for 60 days are archived, which stops their triggers.
  - A template gallery reuses today's `src/workflow-templates.ts` pattern. Templates are manifests.

## 7. Migration path

- **Existing workflows** keep their schema and runner. Each one can be read as a one-workflow app with no tables
  (a manual or schedule trigger, today's steps). The runtime accepts both.
- **Step-runner reuse:** `callStep`, `render`, `holds` and `withRetries` move into a shared module used by both.
  Behaviour stays the same, and the existing tests prove it.
- **No forced migration.** Later, the console can offer "convert to app" once apps are stable.

## 8. Milestones

Each ends with something you can try.

1. **Manifest schema + validator.** The email sequencer manifest validates. Bad manifests give clear errors.
   *Demo:* validate the sequencer manifest and a broken one, using the CLI and tests.
2. **Runtime core on DBOS.** The email sequencer first (done, section 11), then the general manifest interpreter
   as a DBOS workflow: `wait`, `record` steps, idempotency keys, budgets.
   *Demo:* a sequence that waits days between emails survives a container restart and charges correctly
   (done for sequences).
3. **Expressions + branches**, then AI steps with an output schema. Code steps (QuickJS in WASM) only if a real
   app needs them.
   *Demo:* the sequencer's due-row query and branch run in a dry run.
4. **Gateway integration.** Published apps appear as `app__<slug>__<action>` tools on `/mcp`, with REST
   endpoints and a webhook trigger URL per app.
   *Demo:* call an app from Claude and from `curl`.
5. **UI components on MCP Apps:** table, form, run log and approval card. They are built once, shared by the console
   and `ui://` resources, and follow `docs/DESIGN.md`.
   *Demo:* open the sequencer in Claude, add a contact in the form, see it in the table.
6. **Email sequencer** as the first full template, used end to end by a real user.
   *Demo:* a 3-step sequence to test addresses, with a reply stopping it.
7. **Claude-generated apps.** `orbytlink__draft_app`, `validate_app`, `test_app` and `publish_app` tools, so an agent
   writes a manifest, dry-runs it and publishes it after approval.
   *Demo:* "make me an SEO content tracker" turns into a working app.

## 9. Risks and unknowns

- **Sending email:** settled. The owner is changing the Gmail connection's scopes to allow sending
  (2026-12-04). The catalog entry text, "Search, read and draft email" (`src/catalog.ts:122`), should be
  updated along with it.
- **Deliverability:** unsubscribe handling, bounce handling, daily caps per mailbox and the risk to the account
  of cold email from Gmail are product work, not engine work.
- **MCP Apps in live clients:** only the GA4 view exists, and its live-client test is pending (memory notes).
  Interactive views that call tools back need testing in Claude and ChatGPT early, in milestone 5.
- **One process:** fine on one VPS. A second app server would require Postgres plus moving the leases and
  semaphores into the database. The `Store` interface and lease columns keep that path open.
- **Expression language:** pick a safe, sandboxed evaluator with no `eval` (for example JSONata or a CEL
  implementation for JavaScript) after a short spike. Do not use `node:vm`.
- **Code steps:** sandboxing is the riskiest part. Defer it until a real app needs it.
- **No CI:** every milestone adds tests, but nothing runs them automatically. Adding a GitHub Actions run of
  lint, typecheck, test and build is cheap and recommended before milestone 2.

## 10. Questions for the owner (Phase 3)

Each has a suggested answer you can confirm.

1. **Whose credentials run a shared app?** Suggested: the workspace's connections in v1 (as today). Optional
   per-member connections in v2 for things like "send from my own Gmail".
2. **Which durable engine?** Decided: DBOS, with Postgres for its state only.
3. **Extend the current workflow engine or replace it?** Suggested: extend. Share the step runner and keep
   existing workflows working.
4. **Self-hosted only, managed cloud, or both?** Suggested: your VPS only (today's deploy), with no managed
   services.
5. **Default cost limits?** Suggested: per-app budget off by default. Workspace credit and the monthly limit
   still apply. Admins set app budgets. A per-run cap of $5 by default.
6. **Which actions always need approval?** Suggested: the first run of any writing action in a new app version,
   plus deletes. Sends need approval only in test mode. Admins can mark any action `approval: true`.
7. **Who can publish and edit a shared app?** Suggested: as workflows today. Anyone can make a private app.
   Only admins publish to the workspace or edit a workspace app.
8. **Which hosts must the UI support?** Suggested: Claude first, then ChatGPT (both support MCP Apps), plus the
   console page for use outside an agent.
9. **Is the email sequencer the right first template, and what must v1 do?** Suggested: yes. v1 has a contact
   list (CSV import + form), 1–5 steps with day delays, AI personalisation, stop on reply, unsubscribe link,
   and a per-mailbox daily cap.
10. **New: should outreach come back into OrbytLink?** It was removed at the gateway pivot (2026-10-29). An
    email sequencer template brings it back as an app. Suggested: yes, as a template, not a core feature.

## 11. Built so far: the app framework on DBOS (2026-12-04)

An app is a **manifest** (JSON). One generic runtime runs every manifest, and nothing in the runtime is written for a particular app. The email sequencer is now a manifest file (`server/apps/templates/email-sequencer.json`). The first, hand-written sequencer was removed.

**Code (`server/apps/`)**

| File | What it does |
|---|---|
| `manifest.ts` | The manifest format (zod) plus semantic checks: every expression is parsed, and table, field, routine and workflow references are checked. Unknown functions and unset variables are reported with their path. It also checks settings and row values against fields. |
| `expr.ts` | A small expression language of its own (not JavaScript). Operators, `x => …` lambdas, about 45 whitelisted functions, `{{ }}` templates, a work budget, and no access to prototypes. It also flags *impure* expressions (those that read the clock or the data) so workflows checkpoint them. |
| `store.ts` | `app_manifests` (immutable versions; built-in templates use workspace `*`), `apps`, generic `app_rows` (JSON data; scope per app or per workspace; unique key), `app_events` and `app_quota`. |
| `runtime.ts` | One DBOS workflow (`appWorkflow`) interprets the steps of any manifest. Steps: set, reload, query, insert, update, if, loop/break, for_each, wait, quota, action, signal, start, log, call, finish, fail. Triggers: row insert, every N minutes (one run per slot), manual with inputs, webhook. Also handles signals with `on_signal`, pause/resume/archive, holds with reasons (auth, credit, paused), retries, and idempotency keys per action. Commands and links run the same interpreter inline. |
| `connectors.ts`, `gmail.ts` | Actions: `gmail.send` (idempotent via its own Message-ID, threaded, List-Unsubscribe), `gmail.thread`, and `tool` (any gateway tool, through the same path workflow steps use, with charging). |
| `service.ts`, `http.ts`, `tools.ts` | Generic REST (`/api/apps…`, `/api/app-manifests`), public signed links `/l/:token`, and webhooks `/hooks/:app/:wf/:token`. Seven MCP tools for every app: `apps`, `create_app`, `save_app_manifest` (Claude writes new apps), `app_rows`, `app_control`, `app_command`, `open_app`. Admins' agents only. |
| `ui.ts` | One MCP App view, `ui://orbytlink/app`, draws any manifest's views: stats, table (with an add form and row commands) and the log. It acts through `tools/call`. |

**Apps so far**

- **Email sequencer** (template).
- **Keyword rank tracker** (template). Runs daily, calls a connected search tool, keeps history and raises alerts.
- **Lead nudger** (test only). Written through `save_app_manifest`; uses a webhook, a wait, a tool call, a command that signals, and a manual report.

**Tests**

- 38 app tests across five files: `tests/apps-manifest`, `apps-gmail`, `apps-sequencer` (the 16 earlier sequencer scenarios ported, plus archive and the app page), `apps-generic` and `apps-crash` (SIGKILL mid-wait, then a resume in a new process; each email is sent exactly once).
- The DBOS tests need `DBOS_TEST_DATABASE_URL`.

**Not done yet**

- **Console page.** There is no console page for apps; the MCP App view is the only UI so far.
- **Manifest upgrades.** An app can't move to a newer manifest version; it stays on the version it was made from.
- **Query filters.** Filters are evaluated in memory after a SQL equality match.
- **Unverified in production.** Neither real Gmail nor a real MCP host rendering the app view has been tried.
- **Actions.** Only Gmail and gateway tools so far; `ai` goes through `tool` with `orbytlink__ai_generate`.

### Functions (WebAssembly sandbox)

`server/functions.ts` lets a workspace write its own code without changing OrbytLink.

- **What a function is:** JavaScript that defines `async function run(input)`. It is versioned per workspace (`app_functions`) and runs in a fresh QuickJS engine compiled to WebAssembly (`quickjs-emscripten`, MIT) on every call.
- **What it can reach:** only what the host hands it:
  - `fetch` to public HTTPS hosts allowed by `OUTBOUND_HOSTS` (private addresses blocked)
  - `api(name, …)` for stored APIs, with the key added by the host
  - `console.log`
- **Limits per call:** 64 MB of memory, 2 s of computing (at most 0.5 s at a stretch), 30 s overall, 20 fetch/api calls, and 1 MB in and out. Each call is charged like an API call.
- **How it's called:**
  - by agents, as the tool `fn__<name>` (written with `orbytlink__save_function`)
  - by apps, through the `function` action
  - by old workflows, as a `fn__` step
  - over REST, at `/api/functions`, with a test-run endpoint
- **Not done:** a console editor. Also, functions run on the main thread, so heavy use should move to worker threads later.
