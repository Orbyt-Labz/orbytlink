import { timingSafeEqual } from "node:crypto";
import type { Express } from "express";
import { rateLimit } from "express-rate-limit";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

// A tiny, harmless MCP server for the people who review OrbytLink for app directories. It holds a
// few sample notes in memory so a reviewer can watch an agent read, add and delete something
// without touching any real data. It is off unless DEMO_NOTES_TOKEN is set, needs that token as a
// bearer credential, keeps at most MAX_NOTES small notes, and forgets everything on restart.

const MAX_NOTES = 25;
const MAX_TITLE = 80;
const MAX_BODY = 500;
type Note = { id: string; title: string; body: string; created: string };

const seedNotes = (): Note[] => [
  { id: "n1", title: "Welcome", body: "This is a sample note in the OrbytLink demo notes app. Ask your agent to list, read, add or delete notes.", created: "2026-12-01T09:00:00.000Z" },
  { id: "n2", title: "Weekly sync agenda", body: "1. Review open tasks. 2. Plan next sprint. 3. Share demo feedback.", created: "2026-12-01T09:05:00.000Z" },
  { id: "n3", title: "Reading list", body: "Model Context Protocol specification; notes on tool annotations.", created: "2026-12-01T09:10:00.000Z" },
];

const text = (value: unknown, isError = false) => ({
  content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 1) }],
  ...(isError ? { isError: true } : {}),
});
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const idSchema = { type: "object", properties: { id: { type: "string", description: "The note id, e.g. n1" } }, required: ["id"] };

export const demoNotesTools = [
  {
    name: "list_notes",
    title: "List notes",
    description: "List all notes with their ids and titles.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_note",
    title: "Read a note",
    description: "Read one note by id.",
    inputSchema: idSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "search_notes",
    title: "Search notes",
    description: "Find notes whose title or text contains a word.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "A word or phrase" } }, required: ["query"] },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "add_note",
    title: "Add a note",
    description: `Add a note. The demo keeps at most ${MAX_NOTES}; titles up to ${MAX_TITLE} and text up to ${MAX_BODY} characters.`,
    inputSchema: {
      type: "object",
      properties: { title: { type: "string", description: "Short title" }, body: { type: "string", description: "The note text" } },
      required: ["title", "body"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "delete_note",
    title: "Delete a note",
    description: "Permanently delete one note by id.",
    inputSchema: idSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
];

export class DemoNotes {
  notes = seedNotes();
  private next = 4;
  run(name: string, args: Record<string, unknown>) {
    switch (name) {
      case "list_notes":
        return text(this.notes.map(({ id, title, created }) => ({ id, title, created })));
      case "get_note": {
        const note = this.notes.find((n) => n.id === str(args.id));
        return note ? text(note) : text("No note with that id.", true);
      }
      case "search_notes": {
        const q = str(args.query).toLowerCase();
        if (!q) return text("Give a word to search for.", true);
        return text(this.notes.filter((n) => `${n.title} ${n.body}`.toLowerCase().includes(q)));
      }
      case "add_note": {
        const title = str(args.title).slice(0, MAX_TITLE),
          body = str(args.body).slice(0, MAX_BODY);
        if (!title || !body) return text("A note needs a title and some text.", true);
        if (this.notes.length >= MAX_NOTES) return text(`The demo holds at most ${MAX_NOTES} notes. Delete one first.`, true);
        const note = { id: `n${this.next++}`, title, body, created: new Date().toISOString() };
        this.notes.push(note);
        return text(note);
      }
      case "delete_note": {
        const at = this.notes.findIndex((n) => n.id === str(args.id));
        if (at < 0) return text("No note with that id.", true);
        const [gone] = this.notes.splice(at, 1);
        return text(`Deleted "${gone.title}".`);
      }
      default:
        return text(`Unknown tool ${name}.`, true);
    }
  }
}

function demoServer(notes: DemoNotes) {
  const server = new Server({ name: "OrbytLink Demo Notes", version: "1.0.0" }, { capabilities: { tools: { listChanged: false } } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: demoNotesTools }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => notes.run(request.params.name, (request.params.arguments || {}) as Record<string, unknown>));
  return server;
}

const sameToken = (given: string, wanted: string) => {
  const a = Buffer.from(given),
    b = Buffer.from(wanted);
  return a.length === b.length && timingSafeEqual(a, b);
};

export function configureDemoNotes(app: Express) {
  const notes = new DemoNotes();
  app.use("/demo-notes", rateLimit({ windowMs: 60000, limit: 60 }));
  app.post("/demo-notes/mcp", async (req, res) => {
    const wanted = process.env.DEMO_NOTES_TOKEN || "";
    // Off unless configured, and indistinguishable from a missing page.
    if (!wanted) return void res.status(404).json({ error: "Not found" });
    if (!sameToken((req.headers.authorization || "").replace(/^Bearer /, ""), wanted)) return void res.status(401).json({ error: "Invalid token" });
    const server = demoServer(notes);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all("/demo-notes/mcp", (_req, res) => res.status(405).json({ error: "Use Streamable HTTP POST" }));
}
