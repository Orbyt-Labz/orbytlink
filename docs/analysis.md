# Micro-apps: Phase 1 analysis

As of 2026-12-04. Written against the brief "Orbit Link Micro-Apps: Architecture Brief for Claude Code".
Every claim cites the file it comes from.

**Summary.** The brief assumes a Go backend, Postgres and Temporal. The code is none of these: it is one
TypeScript/Node process on SQLite, with no job runner. But it already has most of a micro-app runtime in
small form: a declarative workflow format, a run-screen UI described as data, a generic JSON record store,
per-workspace credit and limits, an MCP Apps view, and per-request tool lists. The brief says to trust the
code where it contradicts the brief; this analysis does, and the plan follows from it.

## 1. Repo layout, languages, build and deploy

- **Language and runtime:** TypeScript on Node 24 (`package.json` `engines`). Development runs TypeScript directly
  through `tsx` (`npm run dev`); production compiles with `tsc -p tsconfig.server.json` into `build/server/`.
- **Server:** Express 5 (`server/app.ts`). One process serves the API, `/mcp` and the React console
  (`server/index.ts`, Vite middleware in development, static files in production).
- **Code layout:** about 15,000 lines in `server/`, one file per feature (`gateway.ts`, `workflows.ts`,
  `catalog.ts`, `routing.ts`, `payments.ts`, …). Instant tool sources are in `server/instant/`. `v0/` is retired
  (`CLAUDE.md`).
- **Frontend:** React 19 + Vite in `src/`. It imports types and catalog data from the server side
  (`src/main.tsx`, `src/catalog.ts`).
- **Deploy:** two-stage Docker image on `node:24-bookworm-slim` (`Dockerfile`), run with
  `deploy-compose.yml` behind Caddy on one VPS: the `api` container plus a `scraper` container. Data lives on
  a volume at `/app/data`. `stop_grace_period: 135s` lets two-minute tool calls finish on deploy.

## 2. The MCP gateway

- **Transport:** stateless Streamable HTTP. A new `StreamableHTTPServerTransport` with
  `sessionIdGenerator: undefined` and JSON responses is created per `POST /mcp` (`server/app.ts:798-812`).
- **Tool registration:** none at startup. `gatewayServer()` builds the tool list fresh on every
  `tools/list` from the workspace's current configuration (`server/gateway.ts:140-168`). Connected app tools
  (`gatewayTools`), gateway-owned tools (`ownTools`) and one tool per enabled workflow (`visibleWorkflowTools`,
  `server/gateway.ts:433`) are all merged at that point.
  - **So yes, it can expose new tools per app at runtime.** A new app appears the next time the client lists
    tools. `listChanged` is `false` (`server/gateway.ts:158`), so clients are not pushed a change. Most
    re-list per session.
- **Routing:** `callTool` → `runTool` (`server/gateway.ts:212-269`). The gateway's own tools first, then
  workflows, then connected app tools, all resolved against the live configuration.
- **Large tool sets:** above 30 app tools the gateway switches to search mode (`find_tools` / `call_tool`,
  `server/gateway.ts:71-80`).
- **Auth:** gateway tokens and MCP OAuth (DCR + PKCE, `server/mcp-oauth.ts`). Both resolve to an `Identity`
  carrying workspace, user and permissions (`server/schema.ts:140-160`). Calling needs the `call` permission.

## 3. Connectors, credentials, metering

- **Definition:** one `connectionSchema` covers MCP servers and HTTP APIs (`server/schema.ts:66-127`), with
  auth `none | bearer | api-key | basic | oauth`. Stored APIs and channels (Google, LinkedIn…) are separate
  kinds (`server/apis.ts`, `server/social.ts`).
- **Credentials are per workspace, not per user.** Secrets are AES-256-GCM encrypted with the workspace and
  record id as authenticated data (`server/store.ts:117-152`). `credentialFor(store, workspace, connection)`
  takes no user (`server/oauth.ts:240`). In an organization, every member's calls use the one connection an
  admin set up.
- **Metering and billing:**
  - Every paid call is checked before it runs and charged after it succeeds: `checkService` / `chargeService`
    (`server/service-charges.ts`), AI through `server/ai.ts`.
  - Each call is written to the `usage_calls` ledger with cost and charge (`server/ledger.ts`).
  - Workspace credit, an on/off switch and a monthly limit live in `ai_settings` (`server/ai.ts:29-100`).
  - There is no per-app or per-workflow budget.

## 4. The current workflow engine

`server/workflows.ts` (791 lines) + `server/workflow-data.ts`.

- **Data model:** a zod `workflowSchema` (`server/workflows.ts:100-168`), stored as JSON records of kind
  `workflows`. Fields: inputs, up to 20 steps, visibility, an optional `ui`, schedule, judgment mode and notes.
- **Step types:** any gateway tool call, a stored API, AI generate, scrape, maps, browser, Instant, a nested
  workflow (up to 3 deep), and `judge` (a decision by AI or by the agent) (`server/workflows.ts:315-352`).
- **Step options:**
  - `forEach` over a list, `when` conditions (truthy, equals, contains and their negations), retries 0–3,
    `repeatable`, `onError`, `cache` seconds and `remember` (`server/workflows.ts:30-51`).
  - Templates are `{{input.x}}`, `{{steps.s.json.path}}`, `{{state.k}}` and `{{item}}` (`server/workflows.ts:171-216`).
  - There are no arithmetic, date or general expressions.
- **Triggers:**
  - Console, agent (MCP tool), schedule, or a parent workflow (`Trigger`, `server/workflows.ts:380`).
  - No webhook trigger and no event trigger.
- **Scheduling:** `every hour | day | weekday | week` at HH:MM in a time zone (`server/workflows.ts:92-99`). A
  20-second in-process loop runs due workflows (`startScheduler`, `server/workflows.ts:782`). It claims the
  minute before running so a slow run never starts twice (`server/workflows.ts:766`).
- **Retries and side-effect safety:**
  - `changesThings` decides whether a step writes (`server/workflows.ts:287-297`).
  - A writing step is retried only when the failure certainly happened before delivery (429, connection
    refused, `server/workflows.ts:300`).
  - There are no idempotency keys sent upstream.
- **Durability:**
  - Checkpoints after each step (`run_checkpoints`, `server/workflow-data.ts:87`).
  - On restart, runs are marked `interrupted` (`markInterrupted`, `server/workflows.ts:654`) and a person
    continues them by hand (`continueRun`, `server/workflows.ts:658`). Nothing resumes automatically.
- **Waits:**
  - A `judge` step in agent mode pauses the run (`status: "waiting"`, record `workflow_waits`,
    `server/workflows.ts:453-461`) for up to 24 hours (`WAIT_MS`, `server/workflows.ts:580`).
  - This is the only wait. There is no timer wait ("3 days later").
- **Limits:**
  - 50 items per `forEach`, 200 calls per run, and 2 minutes per run (`server/workflows.ts:308-311`, `:400`).
  - Concurrency is 32 global and 4 per workspace, queued for up to 30 seconds (`limits`, `server/workflows.ts:579`).
- **Already present beyond the basics:**
  - A run screen described as data, drawn by one fixed renderer (`ui.inputs`, `ui.output.view: table | list | cards | stats | json`, `server/workflows.ts:56-83`, `src/workflow-ui.tsx`).
  - Workflow templates (`src/workflow-templates.ts`).
  - Capture of a workflow from an agent's real calls (`server/capture.ts`).
  - Self-repair proposals (`tests/workflow-repair.test.ts`).
  - Markdown import and export (`server/workflow-md.ts`).
- **What it cannot do, for micro-apps:**
  - Durable waits measured in days.
  - Per-item state at scale: `state` is a flat key-value store per workflow (`workflow_state`).
  - App-owned data tables.
  - Webhook or event triggers.
  - Branches beyond skip-a-step.
  - Runs longer than 2 minutes or larger than 50 items.
  - Automatic resume.
  - Versions.

**Extend or replace:** extend. The format, validation, runner, charging, logging, UI renderer and MCP
exposure are the parts a micro-app runtime needs. What is missing (timers, app data, triggers, versions) can
be added beside them without throwing them away.

## 5. Storage

- **Engine:** SQLite through Node's built-in `node:sqlite`, in WAL mode, one file, `orbytlink.sqlite`
  (`server/store.ts:32-37`).
- **Generic store:** a `records(workspace, kind, id, data JSON)` table with `list/get/put/remove`
  (`server/store.ts:74-113`). Most product data uses it: connections, workflows, runs, settings, audit.
  Encrypted secrets are in `secrets(workspace, id, value)`.
- **Dedicated tables** exist where queries need them:
  - the catalog and ledger (`server/catalog.ts:39-113`)
  - orgs and memberships (`server/orgs.ts:36-40`)
  - workflow checkpoints, state, schedule and cache (`server/workflow-data.ts`)
  - payments, OAuth, library and FTS5
- **Migrations:** `CREATE TABLE IF NOT EXISTS` plus small in-code upgrades (for example
  `Store.migrateConnections`, `server/store.ts:41`, and the catalog rebuild in `server/catalog.ts:279-310`).
  There is no migration tool or version table.
- **Multi-tenancy:** every row is keyed by `workspace`. An org is a workspace with memberships
  (`server/orgs.ts:8-11`). One database, shared tables, no schema per tenant.
- **Single writer:** only one process writes. `BEGIN IMMEDIATE` transactions are used where needed
  (`server/store.ts:63`).

## 6. Temporal, queues or job runners

None. No Temporal, BullMQ, Redis or cron library is in `package.json`. Background work runs as in-process
`setInterval` loops: the workflow scheduler every 20 seconds (`server/index.ts`, `server/workflows.ts:782`), the
daily Instant catalog sync (`startInstantSync`, `server/instant.ts`), and data pruning. Concurrency is the
in-memory semaphore above. All of it assumes one process.

## 7. Auth, users, teams and sharing

- **Accounts:** email + password (Passport local) and OIDC (`server/auth.ts`). Sessions are in SQLite
  (`server/session-types.d.ts`).
- **Teams:** organizations with roles `admin` (read, configure, call) and `member` (read, call)
  (`server/orgs.ts:13-17`). Invite links are sent by email (`server/orgs.ts`, `server/mail.ts`).
- **Sharing model:**
  - Workflows have `visibility: workspace | private` (`server/workflows.ts:110-111`). A workspace workflow is
    shared with every member as a tool on their `/mcp` (`visibleTo`, `server/workflows.ts:261`).
  - Only admins (or the owner of a private workflow) can edit (`manageable`, `server/workflows.ts:262`).
  - Skills have private, shared and public access (`server/library.ts`).

## 8. UI and MCP Apps

- **Console:** the React console in `src/` with a Workflows page, editor, flow diagram and run screen
  (`src/main.tsx:764`, `src/workflow-flow.tsx`, `src/workflow-ui.tsx`). Design rules are in `docs/DESIGN.md`.
- **MCP Apps support exists:**
  - The gateway lists and reads `ui://` resources (`server/gateway.ts:169-174`).
  - It ships one view, a GA4 chart: self-contained HTML, MIME `text/html;profile=mcp-app`, an empty CSP
    allow-list, and a tool linked through `_meta.ui.resourceUri` (`server/mcp-apps.ts`, `server/mcp-apps-ui.ts`).
- **Limits of the current MCP Apps support:**
  - The resource list is static (`resources` array, `server/mcp-apps.ts:19`). There are no per-app views yet.
  - Your memory notes say a live client test is still pending.

## 9. Observability

- **Run history:** `workflow_runs` records (status, steps, trigger, user) and per-step input/output logs,
  truncated (`logStep`, `server/workflow-data.ts:72`).
- **Cost:** every paid call is in `usage_calls` (`server/ledger.ts`). There is an admin report by item, source,
  workspace, day and kind (`report`, `server/ledger.ts:61`) and an admin portal (`server/admin.ts`).
- **Audit:** an audit log per workspace, capped at 2,000 rows (`server/store.ts:197-205`).
- **Logs:** `console.warn` / `console.error` to Docker json-file logs (`deploy-compose.yml`). There are no
  metrics, tracing or alerting.

## 10. Tests and CI

- **Unit and integration tests:** about 7,700 lines of Vitest tests in `tests/` (`npm test`). Workflow coverage
  includes `workflow-engine`, `workflow-data`, `workflow-repair`, `workflow-capture` and `workflow-templates`.
- **End-to-end:** Playwright (`npm run test:e2e`, `tests/e2e`). There are also lint, typecheck and build checks
  (`CLAUDE.md`).
- **CI:** none. There is no `.github/workflows`. Checks run by hand before a deploy.

## Reuse, change, missing

| Area | Reuse as is | Needs changes | Missing |
|---|---|---|---|
| Gateway / MCP | Per-request tool list, auth, metering in `runTool` | Expose an app's actions as tools; per-app `ui://` resources | `listChanged` notifications (optional) |
| Workflow engine | Schema + validation, templates, step runner, judge pauses, retries rules, capture, repair | Lift the 2-minute / 50-item limits for background runs; branches; expressions | Durable timers (`wait`), automatic resume, webhook/event triggers, versions |
| Data | `records` table and workspace keying | — | App-owned tables (rows, indexes on chosen fields) |
| UI | Run-screen renderer (`ui` field), MCP Apps plumbing, GA4 view as a pattern | Turn the run-screen views into MCP Apps components | Component library (table, form, kanban, run log, approval card) |
| Cost | Credit, checks, ledger, monthly limit | — | Per-app budget, cost estimate before a run |
| Sharing | Org roles, workspace/private visibility | — | Per-user credentials for shared apps, publish step, app owner |
| Ops | Docker deploy, backups volume | — | CI, metrics, auto-resume after deploy |
