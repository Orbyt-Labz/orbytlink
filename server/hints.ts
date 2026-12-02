// Every tool OrbytLink lists carries all three MCP behaviour hints, stated outright. Directories
// (Claude, ChatGPT, others) review them, and clients decide when to ask the user before a call
// from them, so none is left to a protocol default.
//
// Our own tools are listed here by name. An app's tool keeps what the app declared; without
// hints, a tool named like a read is a read and anything else may change or delete data.

export type Hints = { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };

const ro = (openWorldHint = false): Hints => ({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint });
const add = (openWorldHint = false, idempotentHint = false): Hints => ({ readOnlyHint: false, destructiveHint: false, idempotentHint, openWorldHint });
const risky = (openWorldHint = true): Hints => ({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint });

// A name an app tool uses for a read (get_, list_, search_ ...). Same rule the workflow engine uses.
export const READ_NAME = /^(get|list|search|find|read|fetch|query|lookup|describe|count|check|retrieve|view|show)([_\-A-Z]|$)/;

const OWN: Record<string, Hints> = {
  orbytlink__find_tools: ro(),
  orbytlink__list_apps: ro(),
  // Runs any tool of any connected app, including ones that delete data in that app.
  orbytlink__call_tool: risky(),
  orbytlink__connect_app: ro(),
  orbytlink__find_skills: ro(true),
  orbytlink__use_skill: ro(),
  orbytlink__add_skill: add(true, true),
  // Replaces a skill of the same name.
  orbytlink__write_skill: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  orbytlink__api_docs: ro(),
  // Any HTTP method, including DELETE, against an API the user stored.
  orbytlink__api_request: risky(),
  orbytlink__save_workflow: add(),
  orbytlink__create_workflow: add(),
  orbytlink__export_workflow: ro(),
  orbytlink__analytics_chart: ro(true),
  orbytlink__browse: risky(),
  orbytlink__scrape: ro(true),
  orbytlink__scrape_maps: ro(true),
  orbytlink__instant_search: ro(),
  orbytlink__instant_get: ro(),
  orbytlink__instant_call: add(true),
  // Text, image, speech and other model answers: billed, but nothing in the user's accounts changes.
  orbytlink__ai_generate: ro(true),
};

export function hintsFor(name: string, declared?: Record<string, unknown>): Hints {
  if (OWN[name]) return OWN[name];
  // A workflow runs several tool calls, some of which write.
  if (name.startsWith("workflow__") || name.startsWith("orbytlink__")) return risky();
  const d = declared || {};
  const openWorldHint = typeof d.openWorldHint === "boolean" ? d.openWorldHint : true;
  const idempotentHint = d.idempotentHint === true;
  if (d.readOnlyHint === true) return { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint };
  if (typeof d.destructiveHint === "boolean") return { readOnlyHint: false, destructiveHint: d.destructiveHint, idempotentHint, openWorldHint };
  // The app said nothing: read-looking names are reads, everything else is treated as able to delete.
  const tool = name.replace(/^.*?__/, "");
  return READ_NAME.test(tool) ? { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint } : { readOnlyHint: false, destructiveHint: true, idempotentHint, openWorldHint };
}

export const hinted = <T extends { name: string; annotations?: Record<string, unknown> }>(tool: T): T => ({
  ...tool,
  annotations: { ...tool.annotations, ...hintsFor(tool.name, tool.annotations) },
});
