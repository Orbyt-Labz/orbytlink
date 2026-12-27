import { z } from "zod";
import type { Express, RequestHandler, Response } from "express";
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import { DOC_UI } from "./ui.js";
import {
  addComment,
  createDoc,
  deleteComment,
  deleteDoc,
  docHistory,
  editComment,
  listComments,
  listDocs,
  listTrash,
  policyFor,
  purgeDoc,
  readDoc,
  resolveThread,
  restoreDoc,
  revertDoc,
  setDocPolicy,
  setLinkAccess,
  setTask,
  setWorkspaceAccess,
  shareDoc,
  updateDoc,
} from "./service.js";
import { docTemplates } from "./templates.js";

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
export const DOC_COMMENT = "orbytlink__doc_comment";
const DOC_TOOLS = [DOC_CREATE, DOC_OPEN, DOC_READ, DOC_EDIT, DOC_LIST, DOC_SHARE, DOC_HISTORY, DOC_DELETE, DOC_COMMENT];

const uiMeta = { ui: { resourceUri: DOC_UI }, "ui/resourceUri": DOC_UI };
const docRef = { type: "string", description: "The doc's id or its link" };
const FORMAT =
  "Markdown: # headings (up to ####), **bold**, *italic*, ~~strike~~, ==highlight==, `code`, [links](https://…), ![images](https://…), - and 1. lists (indent to nest; - [ ] tasks, which readers tick off), > quotes, callouts (> [!SUMMARY] / [!DECISION] / [!NOTE] / [!TIP] / [!IMPORTANT] / [!WARNING] / [!CAUTION] / [!QUESTION], optionally followed by a title), ``` code blocks, | tables | (with |:--:| alignment; readers can sort and filter them), --- rules, inline status badges :badge[On track]{green} (green, amber, red, blue, gray), doc properties as a front-matter block at the very top (---\\nstatus: Draft\\nowner: Priya\\nreviewers: …\\n---; status shows as a badge), [[toc]] for a table of contents, :::details Title … ::: for collapsible sections, :::columns … +++ … ::: for side-by-side columns, \\newpage for a page break in print/PDF, and charts: a ```chart block holding JSON such as {\"type\":\"bar\",\"title\":\"MRR\",\"x\":[\"Jan\",\"Feb\"],\"series\":[{\"name\":\"MRR\",\"values\":[1200,1800]}],\"prefix\":\"$\"} (type bar, line, area or pie; bar takes stacked and horizontal; up to 8 series, one value per x label, null for a gap; optional suffix and yLabel).";
// How a doc should read: the crisp-docs skill in brief (the full skill: orbytlink__use_skill crisp-docs).
const STYLE =
  "Write it crisp: bottom line first (a > [!SUMMARY] with the decision, status or ask, owner and date), descriptive sentence-case headings, short paragraphs, active voice, plain words, numbers over adjectives, tables for comparisons, owners and dates on every action, risks and open questions in their own sections. No filler. For a long or important doc, load the crisp-docs skill first (orbytlink__use_skill).";
const templateList = () => docTemplates().filter((t) => t.id !== "blank").map((t) => `${t.id} (${t.name})`).join(", ");
// The doc lives in OrbytLink: an agent edits it there and never makes a copy of it elsewhere.
const KEEP = "The doc lives in OrbytLink: change it with orbytlink__doc_edit, and never copy it into an artifact, canvas or another document. If the user can't see it beside the chat, give them its link, which opens it to read and edit.";

export function docTools(identity: Identity) {
  if (!identity.email || !identity.permissions.includes("call")) return [];
  return [
    {
      name: DOC_CREATE,
      title: "Create a doc",
      description: `Create a doc in OrbytLink: a page the user keeps, edits with you, gets reviewed with comments, and shares with named people, their workspace, or by link. Use it when the user asks for a doc, report, plan, brief, policy or notes to keep or share. ${STYLE} ${FORMAT} Templates (give template instead of content to start from one, then fill it in with orbytlink__doc_edit; or follow its structure in your content): ${templateList()}. The user sees it beside the chat; give them its link. Use this instead of an artifact when the user wants the doc in OrbytLink, and don't make an artifact of it as well.`,
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "Short title (default: the first heading)" },
          content: { type: "string", description: "The whole doc, in Markdown" },
          template: { type: "string", enum: docTemplates().map((t) => t.id), description: "Start from a template instead of content" },
          workspaceAccess: { type: "string", enum: ["none", "view", "comment", "edit"], description: "Whether everyone in the workspace can view, comment on or edit it (default none: only the user and the people it's shared with)" },
        },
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
        "Share a doc. With email: give a person view, comment or edit access (or remove it); they get an email with the link and sign in to OrbytLink with that address. workspaceAccess (owner only): everyone in its workspace can view, comment or edit. linkAccess (owner only): general access by link: restricted (only people added), signed_in (anyone signed in to OrbytLink who has the link) or public (anyone with the link, no sign-in, view only); linkRole view or comment sets what signed-in link readers can do. The workspace's admins may have turned link or outside sharing off. Only share when the user asks, with the people and the reach they name; never make a doc public unless the user says so.",
      inputSchema: {
        type: "object",
        properties: {
          doc: docRef,
          email: { type: "string" },
          role: { type: "string", enum: ["view", "comment", "edit", "remove"], description: "Default view" },
          notify: { type: "boolean", description: "Send them an email with the link (default true)" },
          workspaceAccess: { type: "string", enum: ["none", "view", "comment", "edit"] },
          linkAccess: { type: "string", enum: ["restricted", "signed_in", "public"] },
          linkRole: { type: "string", enum: ["view", "comment"] },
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
      description: "Delete a doc (owner only): it moves to the owner's Trash and its link stops working for everyone; it can be restored for 30 days. restore: true brings a doc back from the Trash. Only when the user asks.",
      inputSchema: { type: "object", properties: { doc: docRef, restore: { type: "boolean", description: "Restore it from the Trash instead" } }, required: ["doc"] },
      annotations: { destructiveHint: true },
    },
    {
      name: DOC_COMMENT,
      title: "Comment on a doc",
      description:
        "Review a doc with comments, or work through its reviewers' comments. action list (default): open threads (resolved: true for all), each with the quoted text it is anchored to. add: a new comment; give quote (exact text copied from the doc, a few words to a sentence, occurring once) to anchor it, or none for the whole doc; mention people as @name@company.com. reply: answer a thread. resolve / reopen: a thread. edit / delete: your own comment. When asked to review a doc, add anchored comments, each naming the problem and a concrete fix, rather than rewriting it. When asked to address comments, make the edits with orbytlink__doc_edit, then reply and resolve each thread.",
      inputSchema: {
        type: "object",
        properties: {
          doc: docRef,
          action: { type: "string", enum: ["list", "add", "reply", "resolve", "reopen", "edit", "delete"] },
          body: { type: "string", description: "The comment (add, reply, edit)" },
          quote: { type: "string", description: "add: exact text from the doc to anchor the comment to" },
          thread: { type: "string", description: "reply, resolve, reopen: the thread's id" },
          comment: { type: "string", description: "edit, delete: the comment's id" },
          resolved: { type: "boolean", description: "list: include resolved threads" },
        },
        required: ["doc"],
      },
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
      if (args.linkAccess !== undefined || args.linkRole !== undefined) Object.assign(out, setLinkAccess(store, identity, args.doc, { linkAccess: args.linkAccess, linkRole: args.linkRole }));
      if (args.email !== undefined) Object.assign(out, await shareDoc(store, identity, args.doc, { email: args.email, role: args.role, notify: args.notify }));
      if (!Object.keys(out).length) return text("Give email (and role), workspaceAccess, or linkAccess.", true);
      return json(out);
    }
    if (name === DOC_HISTORY) return json(docHistory(store, identity, args.doc));
    if (name === DOC_COMMENT) {
      const action = String(args.action ?? "list");
      if (action === "list") return json(listComments(store, identity, args.doc, { resolved: args.resolved === true }));
      if (action === "add") {
        // Anchor to the quote with a little of the text around it, so the reader's view can find it.
        const d = readDoc(store, identity, args.doc);
        const quote = typeof args.quote === "string" ? args.quote.trim() : "";
        let anchor = {};
        if (quote) {
          const body = d.content;
          const at = body.indexOf(quote);
          if (at < 0) return text("The quote isn't in the doc. Copy a few words exactly from orbytlink__doc_read, or leave quote out to comment on the whole doc.", true);
          anchor = { quote, prefix: body.slice(Math.max(0, at - 40), at), suffix: body.slice(at + quote.length, at + quote.length + 40) };
        }
        return json(await addComment(store, identity, args.doc, { body: args.body, ...anchor }));
      }
      if (action === "reply") return json(await addComment(store, identity, args.doc, { body: args.body, thread: args.thread }));
      if (action === "resolve" || action === "reopen") return json(resolveThread(store, identity, args.doc, args.thread, action === "resolve"));
      if (action === "edit") return json(editComment(store, identity, args.doc, args.comment, { body: args.body }));
      if (action === "delete") return json(deleteComment(store, identity, args.doc, args.comment));
      return text("action must be list, add, reply, resolve, reopen, edit or delete.", true);
    }
    if (args.restore === true) {
      const { html: _h, content: _c, ...d } = restoreDoc(store, identity, args.doc);
      return json({ ...d, restored: true });
    }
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
  // Fixed paths before /api/docs/:id.
  app.get("/api/docs/templates", permit("read"), route(() => ({ templates: docTemplates().map(({ id, name, description }) => ({ id, name, description })) })));
  app.get("/api/docs/trash", permit("read"), route((_req, res) => ({ docs: listTrash(store, me(res)) })));
  app.get("/api/docs/policy", permit("read"), route((_req, res) => policyFor(store, me(res))));
  app.put("/api/docs/policy", permit("read"), route((req, res) => setDocPolicy(store, me(res), req.body || {})));
  app.get("/api/docs/:id", permit("read"), route((req, res) => readDoc(store, me(res), req.params.id, req.query.version ? Number(req.query.version) : undefined)));
  app.put("/api/docs/:id", permit("read"), route((req, res) => updateDoc(store, me(res), req.params.id, req.body || {})));
  app.get("/api/docs/:id/versions", permit("read"), route((req, res) => docHistory(store, me(res), req.params.id)));
  app.post("/api/docs/:id/revert", permit("read"), route((req, res) => revertDoc(store, me(res), req.params.id, req.body?.version)));
  app.post("/api/docs/:id/tasks", permit("read"), route((req, res) => setTask(store, me(res), req.params.id, req.body || {})));
  app.post("/api/docs/:id/shares", permit("read"), route((req, res) => shareDoc(store, me(res), req.params.id, req.body || {})));
  app.delete("/api/docs/:id/shares/:email", permit("read"), route((req, res) => shareDoc(store, me(res), req.params.id, { email: req.params.email, role: "remove" })));
  app.put("/api/docs/:id/access", permit("read"), route((req, res) => setWorkspaceAccess(store, me(res), req.params.id, req.body?.workspaceAccess)));
  app.put("/api/docs/:id/link", permit("read"), route((req, res) => setLinkAccess(store, me(res), req.params.id, req.body || {})));
  app.delete("/api/docs/:id", permit("read"), route((req, res) => deleteDoc(store, me(res), req.params.id)));
  app.post("/api/docs/:id/restore", permit("read"), route((req, res) => restoreDoc(store, me(res), req.params.id)));
  app.delete("/api/docs/:id/purge", permit("read"), route((req, res) => purgeDoc(store, me(res), req.params.id)));
  app.get("/api/docs/:id/comments", permit("read"), route((req, res) => listComments(store, me(res), req.params.id, { resolved: req.query.resolved === "1" })));
  app.post("/api/docs/:id/comments", permit("read"), route((req, res) => addComment(store, me(res), req.params.id, req.body || {})));
  app.put("/api/docs/:id/comments/:cid", permit("read"), route((req, res) => editComment(store, me(res), req.params.id, req.params.cid, req.body || {})));
  app.delete("/api/docs/:id/comments/:cid", permit("read"), route((req, res) => deleteComment(store, me(res), req.params.id, req.params.cid)));
  app.post("/api/docs/:id/comments/:cid/resolve", permit("read"), route((req, res) => resolveThread(store, me(res), req.params.id, req.params.cid, req.body?.resolved !== false)));
  app.get("/api/docs/:id/markdown", permit("read"), (req, res, next) => {
    try {
      sendExport(res, readDoc(store, me(res), req.params.id), req.query.format);
    } catch (e) {
      next(e);
    }
  });
}

// A doc as a file: Markdown, a standalone HTML page, or a Word document (HTML that Word opens).
function sendExport(res: Response, d: ReturnType<typeof readDoc>, format: unknown) {
  const file = d.title.replace(/[^\w .-]+/g, "").trim().slice(0, 80) || "doc";
  if (format === "html" || format === "word") {
    const word = format === "word";
    const page = `<!doctype html><html${word ? ' xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"' : ""} lang="en"><head><meta charset="utf-8"><title>${d.title.replace(/[<&>"]/g, "")}</title><style>${EXPORT_CSS}</style></head><body><article class="doc-body">${d.html}</article></body></html>`;
    res.setHeader("Content-Type", word ? "application/msword; charset=utf-8" : "text/html; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${file}.${word ? "doc" : "html"}"`);
    res.send(page);
    return;
  }
  res.setHeader("Content-Type", "text/markdown; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${file}.md"`);
  res.send(d.content);
}
const EXPORT_CSS = `body{font:16px/1.6 Inter,Calibri,Arial,sans-serif;color:#191919;max-width:760px;margin:40px auto;padding:0 24px}
h1{font-size:28px}h2{font-size:20px;margin-top:28px}h3{font-size:16px}table{border-collapse:collapse;width:100%;margin:12px 0}
th,td{border:1px solid #d4d4d4;padding:6px 10px;text-align:left;font-size:14px}th{background:#f5f5f5}
.callout{border:1px solid #d4d4d4;border-left:4px solid #257de0;padding:8px 14px;margin:12px 0;background:#f8f8f8}.callout-title{font-weight:600;margin:0 0 4px}
.callout-warning,.callout-caution{border-left-color:#d97706}.callout-decision,.callout-tip{border-left-color:#16a34a}
.badge{display:inline-block;padding:0 8px;border-radius:10px;font-size:12px;font-weight:600;background:#eee}.badge-green{background:#dcfce7;color:#166534}.badge-amber{background:#fef3c7;color:#92400e}.badge-red{background:#fee2e2;color:#991b1b}.badge-blue{background:#dbeafe;color:#1e40af}
.doc-props{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px 16px;border:1px solid #e5e5e5;padding:12px 16px;margin:0 0 20px}.doc-props dt{font-size:12px;color:#737373}.doc-props dd{margin:0}
.columns{display:grid;grid-template-columns:repeat(var(--cols),1fr);gap:24px}.pagebreak{page-break-after:always}
pre{background:#f5f5f5;padding:12px;overflow:auto}code{font-family:Menlo,Consolas,monospace;font-size:13px}mark{background:#fef08a}
.toc a{display:block}.toc .l3{padding-left:16px}.toc .l4{padding-left:32px}.toc p{font-weight:600}
.chart svg{max-width:600px}.chart .chart-data{display:none}`;

// Docs open to anyone with the link, for people who aren't signed in. Registered before sign-in
// is required; they only ever read, and say nothing about docs that aren't public.
export function configurePublicDocRoutes(app: Express, store: Store) {
  app.get("/api/public/docs/:id", (req, res, next) => {
    try {
      res.setHeader("X-Robots-Tag", "noindex");
      res.json(readDoc(store, null, req.params.id));
    } catch (e) {
      next(e);
    }
  });
  app.get("/api/public/docs/:id/export", (req, res, next) => {
    try {
      res.setHeader("X-Robots-Tag", "noindex");
      sendExport(res, readDoc(store, null, req.params.id), req.query.format);
    } catch (e) {
      next(e);
    }
  });
}
