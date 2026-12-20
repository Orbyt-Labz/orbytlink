import { z } from "zod";
import type { Express, RequestHandler, Response } from "express";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import { DOC_UI } from "./ui.js";
import { createDoc, deleteDoc, docHistory, listDocs, readDoc, revertDoc, setWorkspaceAccess, shareDoc, updateDoc } from "./service.js";

// ── Docs as agent tools ──────────────────────────────────────────────────────
// Agents write and edit docs in Markdown; the person sees the doc as a view in the chat (MCP App
// ui://orbytlink/doc), which opens in the host's side panel on a click. Anyone it is shared with
// opens the same doc by its link.

export const DOC_CREATE = "orbytlink__doc_create";
export const DOC_OPEN = "orbytlink__doc_open";
export const DOC_READ = "orbytlink__doc_read";
export const DOC_EDIT = "orbytlink__doc_edit";
export const DOC_LIST = "orbytlink__doc_list";
export const DOC_SHARE = "orbytlink__doc_share";
export const DOC_HISTORY = "orbytlink__doc_history";
export const DOC_DELETE = "orbytlink__doc_delete";
const DOC_TOOLS = [DOC_CREATE, DOC_OPEN, DOC_READ, DOC_EDIT, DOC_LIST, DOC_SHARE, DOC_HISTORY, DOC_DELETE];

const uiMeta = { ui: { resourceUri: DOC_UI }, "ui/resourceUri": DOC_UI };
const docRef = { type: "string", description: "The doc's id or its link" };
const FORMAT =
  "Markdown: # headings (up to ####), **bold**, *italic*, ~~strike~~, `code`, [links](https://…), ![images](https://…), - and 1. lists (indent to nest; - [ ] tasks), > quotes, > [!NOTE] / [!TIP] / [!WARNING] / [!IMPORTANT] / [!CAUTION] callouts, ``` code blocks, | tables | (with |:--:| alignment), --- rules, and charts: a ```chart block holding JSON such as {\"type\":\"bar\",\"title\":\"MRR\",\"x\":[\"Jan\",\"Feb\"],\"series\":[{\"name\":\"MRR\",\"values\":[1200,1800]}],\"prefix\":\"$\"} (type bar, line, area or pie; bar takes stacked and horizontal; up to 8 series, one value per x label, null for a gap; optional suffix and yLabel).";
// The doc lives in OrbytLink: an agent edits it there and never makes a copy of it elsewhere.
const KEEP = "The doc lives in OrbytLink: change it with orbytlink__doc_edit, and never copy it into an artifact, canvas or another document. If the user can't see it beside the chat, give them its link, which opens it to read and edit.";

export function docTools(identity: Identity) {
  if (!identity.email || !identity.permissions.includes("call")) return [];
  return [
    {
      name: DOC_CREATE,
      title: "Create a doc",
      description: `Create a doc in OrbytLink: a page the user keeps, edits with you, and shares by link with named people. Use it when the user asks for a doc, report, plan, brief or notes to keep or share. ${FORMAT} The user sees it beside the chat; give them its link. Use this instead of an artifact when the user wants the doc in OrbytLink, and don't make an artifact of it as well.`,
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "Short title (default: the first heading)" },
          content: { type: "string", description: "The whole doc, in Markdown" },
          workspaceAccess: { type: "string", enum: ["none", "view", "edit"], description: "Whether everyone in the workspace can view or edit it (default none: only the user and the people it's shared with)" },
        },
        required: ["content"],
      },
      _meta: uiMeta,
    },
    {
      name: DOC_OPEN,
      title: "Show a doc",
      description: "Show a doc to the user beside the chat, where they can read and edit it. Use this when the user asks to open or see a doc, never an artifact copy. Use orbytlink__doc_read to read its text yourself.",
      inputSchema: { type: "object", properties: { doc: docRef, version: { type: "integer", description: "Optional: an earlier version to show" } }, required: ["doc"] },
      annotations: { readOnlyHint: true },
      _meta: uiMeta,
    },
    {
      name: DOC_READ,
      title: "Read a doc",
      description: "Read a doc's Markdown and its current version (needed to edit it).",
      inputSchema: { type: "object", properties: { doc: docRef, version: { type: "integer", description: "Optional: an earlier version" } }, required: ["doc"] },
      annotations: { readOnlyHint: true },
    },
    {
      name: DOC_EDIT,
      title: "Edit a doc",
      description:
        "Change a doc; every change is a new version that can be undone. Prefer edits: exact find/replace pairs, each find copied from the doc and occurring once. Or append text, rename with title, or replace all with content (needs baseVersion from orbytlink__doc_read). To undo, give revertTo with an earlier version number.",
      inputSchema: {
        type: "object",
        properties: {
          doc: docRef,
          edits: { type: "array", items: { type: "object", properties: { find: { type: "string" }, replace: { type: "string" } }, required: ["find", "replace"] } },
          append: { type: "string", description: "Markdown to add at the end" },
          content: { type: "string", description: "The whole new text (needs baseVersion)" },
          title: { type: "string" },
          baseVersion: { type: "integer", description: "The version you read; the edit is refused if the doc changed since" },
          note: { type: "string", description: "A few words on what changed, shown in the history" },
          revertTo: { type: "integer", description: "Restore this earlier version (as a new version)" },
        },
        required: ["doc"],
      },
      _meta: uiMeta,
    },
    {
      name: DOC_LIST,
      title: "List docs",
      description: "List the docs the user can open (their own, shared with them, and their workspace's), newest first. query searches titles and text.",
      inputSchema: { type: "object", properties: { query: { type: "string" } } },
      annotations: { readOnlyHint: true },
    },
    {
      name: DOC_SHARE,
      title: "Share a doc",
      description:
        "Share a doc with a person by email as view or edit (or remove their access). They get an email with the link and open it by signing in to OrbytLink with that address. Only share when the user asks, with the people they name. workspaceAccess (owner only) opens it to everyone in its workspace.",
      inputSchema: {
        type: "object",
        properties: {
          doc: docRef,
          email: { type: "string" },
          role: { type: "string", enum: ["view", "edit", "remove"], description: "Default view" },
          notify: { type: "boolean", description: "Send them an email with the link (default true)" },
          workspaceAccess: { type: "string", enum: ["none", "view", "edit"] },
        },
        required: ["doc"],
      },
    },
    {
      name: DOC_HISTORY,
      title: "Doc history",
      description: "List a doc's versions: who changed it, when, and their note. Undo with orbytlink__doc_edit revertTo.",
      inputSchema: { type: "object", properties: { doc: docRef }, required: ["doc"] },
      annotations: { readOnlyHint: true },
    },
    {
      name: DOC_DELETE,
      title: "Delete a doc",
      description: "Delete a doc (owner only). Its link stops working for everyone. Only when the user asks.",
      inputSchema: { type: "object", properties: { doc: docRef }, required: ["doc"] },
      annotations: { destructiveHint: true },
    },
  ];
}

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError: true } : {}) });
const json = (v: unknown) => text(JSON.stringify(v, null, 1));
// What the agent is told alongside a view: the doc's facts, not its whole text again.
function shown(d: ReturnType<typeof readDoc>, what: string) {
  const { html: _h, content, headings: _x, ...facts } = d;
  return {
    content: [{ type: "text" as const, text: `${what} It is shown to the user beside the chat. ${KEEP} ${JSON.stringify({ ...facts, characters: content.length })}` }],
    structuredContent: d,
    _meta: uiMeta,
  };
}

export async function callDocTool(store: Store, identity: Identity, name: string, args: Record<string, unknown>) {
  if (!DOC_TOOLS.includes(name)) return;
  if (!docTools(identity).length) return text("Docs need a signed-in person with an email address.", true);
  try {
    const version = typeof args.version === "number" ? args.version : undefined;
    if (name === DOC_CREATE) return shown(createDoc(store, identity, args), "Created the doc.");
    if (name === DOC_OPEN) return shown(readDoc(store, identity, args.doc, version), "Opened the doc.");
    if (name === DOC_READ) {
      const { html: _h, ...d } = readDoc(store, identity, args.doc, version);
      return json(d);
    }
    if (name === DOC_EDIT) {
      if (args.revertTo !== undefined) return shown(revertDoc(store, identity, args.doc, args.revertTo), `Restored version ${args.revertTo}.`);
      const { doc: _d, revertTo: _r, ...change } = args;
      const d = updateDoc(store, identity, args.doc, change);
      return shown(d, "unchanged" in d ? "Nothing changed." : `Saved version ${d.version}.`);
    }
    if (name === DOC_LIST) {
      const docs = listDocs(store, identity, { query: args.query });
      return docs.length ? json({ docs }) : text(args.query ? `No docs match "${String(args.query).slice(0, 100)}".` : "No docs yet. Create one with orbytlink__doc_create.");
    }
    if (name === DOC_SHARE) {
      const out: Record<string, unknown> = {};
      if (args.workspaceAccess !== undefined) Object.assign(out, setWorkspaceAccess(store, identity, args.doc, args.workspaceAccess));
      if (args.email !== undefined) Object.assign(out, await shareDoc(store, identity, args.doc, { email: args.email, role: args.role, notify: args.notify }));
      if (!Object.keys(out).length) return text("Give email (and role), or workspaceAccess.", true);
      return json(out);
    }
    if (name === DOC_HISTORY) return json(docHistory(store, identity, args.doc));
    return json(deleteDoc(store, identity, args.doc));
  } catch (error) {
    const message = error instanceof z.ZodError ? error.issues.map((x) => `${x.path.join(".") || "input"}: ${x.message}`).join("; ") : String((error as Error).message ?? error);
    return text(message, true);
  }
}

// The same docs for people in the browser: the shared page at /d/<id> and its editor.
export function configureDocRoutes(app: Express, store: Store, permit: (p: string) => RequestHandler) {
  const me = (res: Response) => res.locals.identity as Identity;
  const route =
    (fn: (req: any, res: Response) => unknown): RequestHandler =>
    async (req, res, next) => {
      try {
        res.json(await fn(req, res));
      } catch (e) {
        next(e);
      }
    };
  app.get("/api/docs", permit("read"), route((req, res) => ({ docs: listDocs(store, me(res), { query: req.query.q, workspace: req.query.workspace === "current" ? me(res).workspace : undefined, limit: 200 }) })));
  app.post("/api/docs", permit("read"), route((req, res) => createDoc(store, me(res), req.body || {})));
  app.get("/api/docs/:id", permit("read"), route((req, res) => readDoc(store, me(res), req.params.id, req.query.version ? Number(req.query.version) : undefined)));
  app.put("/api/docs/:id", permit("read"), route((req, res) => updateDoc(store, me(res), req.params.id, req.body || {})));
  app.get("/api/docs/:id/versions", permit("read"), route((req, res) => docHistory(store, me(res), req.params.id)));
  app.post("/api/docs/:id/revert", permit("read"), route((req, res) => revertDoc(store, me(res), req.params.id, req.body?.version)));
  app.post("/api/docs/:id/shares", permit("read"), route((req, res) => shareDoc(store, me(res), req.params.id, req.body || {})));
  app.delete("/api/docs/:id/shares/:email", permit("read"), route((req, res) => shareDoc(store, me(res), req.params.id, { email: req.params.email, role: "remove" })));
  app.put("/api/docs/:id/access", permit("read"), route((req, res) => setWorkspaceAccess(store, me(res), req.params.id, req.body?.workspaceAccess)));
  app.delete("/api/docs/:id", permit("read"), route((req, res) => deleteDoc(store, me(res), req.params.id)));
  app.get("/api/docs/:id/markdown", permit("read"), (req, res, next) => {
    try {
      const d = readDoc(store, me(res), req.params.id);
      const file = d.title.replace(/[^\w .-]+/g, "").trim().slice(0, 80) || "doc";
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${file}.md"`);
      res.send(d.content);
    } catch (e) {
      next(e);
    }
  });
}
