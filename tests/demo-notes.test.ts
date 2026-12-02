import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import { inject } from "./inject";
import { hintsFor } from "../server/hints";

let app: Express;
const TOKEN = "demo-token-for-tests";

async function connect(token: string) {
  const client = new Client({ name: "reviewer", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://gateway.example/demo-notes/mcp"), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: async (_input, init) => {
        const r = await inject(app, {
          url: "/demo-notes/mcp",
          method: init?.method || "POST",
          headers: Object.fromEntries(new Headers(init?.headers)),
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return new Response(r.text, {
          status: r.status,
          headers: Object.fromEntries(Object.entries(r.headers).filter(([k]) => !["transfer-encoding", "content-length"].includes(k)).map(([k, v]) => [k, String(v)])),
        });
      },
    }),
  );
  return client;
}
const out = (r: any) => r.content[0].text as string;

beforeEach(() => {
  vi.stubEnv("DEMO_NOTES_TOKEN", TOKEN);
  app = createApp(new Store(":memory:"), { test: vi.fn(), call: vi.fn() } as any).app;
});
afterEach(() => vi.unstubAllEnvs());

describe("demo notes server", () => {
  it("is a 404 until a token is configured, and a 401 without the right one", async () => {
    vi.stubEnv("DEMO_NOTES_TOKEN", "");
    expect((await inject(app, { url: "/demo-notes/mcp", method: "POST", body: {} })).status).toBe(404);
    vi.stubEnv("DEMO_NOTES_TOKEN", TOKEN);
    expect((await inject(app, { url: "/demo-notes/mcp", method: "POST", body: {}, headers: { authorization: "Bearer nope" } })).status).toBe(401);
  });
  it("lists five tools that all state their hints, with only delete marked destructive", async () => {
    const client = await connect(TOKEN);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["list_notes", "get_note", "search_notes", "add_note", "delete_note"]);
    for (const t of tools) {
      expect(Object.keys(t.annotations || {}).sort()).toEqual(["destructiveHint", "idempotentHint", "openWorldHint", "readOnlyHint"]);
      expect(hintsFor(`demo_notes__${t.name}`, t.annotations as any).destructiveHint).toBe(t.name === "delete_note");
    }
  });
  it("reads, adds, searches and deletes notes, within its limits", async () => {
    const client = await connect(TOKEN);
    const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
    expect(out(await call("list_notes"))).toContain("Weekly sync agenda");
    const added: any = JSON.parse(out(await call("add_note", { title: "Hello", body: "x".repeat(900) })));
    expect(added.body).toHaveLength(500);
    expect(out(await call("search_notes", { query: "hello" }))).toContain(added.id);
    expect(out(await call("delete_note", { id: added.id }))).toContain("Deleted");
    expect((await call("get_note", { id: added.id })).isError).toBe(true);
    for (let i = 0; i < 30; i++) await call("add_note", { title: `n${i}`, body: "b" });
    expect(out(await call("add_note", { title: "one more", body: "b" }))).toContain("at most 25");
  });
});
