import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async (host: string) => [{ address: host === "internal.example" ? "10.0.0.5" : "93.184.216.34", family: 4 }]) }));
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import { API_CALL, setPrice } from "../server/catalog";
import { inject } from "./inject";
import { mcpClient } from "./mcp-client";

let app: Express, store: Store, cookie: string;
const api = (url: string, body?: unknown, method = body ? "POST" : "GET", headers: Record<string, string> = { Cookie: cookie }) => inject(app, { url, method, headers, body });
const save = (name: string, code: string, extra: Record<string, unknown> = {}) => api("/api/functions", { name, description: `Test function ${name}`, code, ...extra });
const run = (name: string, input: unknown = {}) => api(`/api/functions/${name}/run`, { input });

beforeEach(async () => {
  process.env.OUTBOUND_HOSTS = "*.example.com,api.example.net,internal.example";
  store = new Store(":memory:");
  ({ app } = createApp(store));
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "Owner", email: `owner${Date.now()}@example.invalid`, password: "Correct-horse-ship-2026" } });
  cookie = String(r.headers["set-cookie"]).split(";")[0];
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.OUTBOUND_HOSTS;
});

describe("functions", () => {
  it("saves, versions and runs code with its input, returning JSON and logs", async () => {
    const code = "async function run(input) { console.log('scoring', input.title); return { score: (/vp|head/i.test(input.title) ? 50 : 10) + (input.company ? 20 : 0) }; }";
    const saved = await save("score_lead", code);
    expect(saved.data).toMatchObject({ name: "score_lead", tool: "fn__score_lead", version: 1 });
    expect((await save("score_lead", code)).data.version).toBe(1);
    expect((await save("score_lead", code.replace("50", "60"))).data.version).toBe(2);
    const out = await run("score_lead", { title: "VP Sales", company: "Acme" });
    expect(out.data).toMatchObject({ result: { score: 80 }, logs: ["scoring VP Sales"] });
    expect((await api("/api/functions")).data.map((f: any) => f.name)).toEqual(["score_lead"]);
    expect((await api("/api/functions/score_lead")).data.code).toContain("60");
    expect((await api("/api/functions/score_lead", undefined, "DELETE")).data).toEqual({ ok: true });
    expect((await run("score_lead")).status).toBe(404);
  });

  it("refuses bad code and names before saving", async () => {
    expect((await save("Bad Name", "function run(){}")).data.error).toMatch(/^name:/);
    expect((await save("nope", "function main() { return 1 }")).data.error).toContain("must define run(input)");
    expect((await save("broken", "function run( { return 1 }")).data.error).toContain("doesn't compile");
    // Compiling never runs it.
    expect((await save("never_runs", "while (true) {}\nfunction run() { return 1 }")).status).toBe(200);
  });

  it("is sealed off from the server", async () => {
    await save("probe", "function run() { return { process: typeof process, require: typeof require, module: typeof module, globalThisKeys: Object.keys(globalThis).filter((k) => !k.startsWith('__')).sort() }; }");
    const out = (await run("probe")).data.result;
    expect(out).toMatchObject({ process: "undefined", require: "undefined", module: "undefined" });
    expect(out.globalThisKeys).toEqual(["api", "console", "fetch", "run"]);
  });

  it("stops code that runs too long or takes too much memory, and the server keeps answering", async () => {
    await save("forever", "function run() { while (true) {} }");
    const started = Date.now();
    const slow = await run("forever");
    expect(slow.status).toBe(400);
    expect(slow.data.error).toContain("ran out of time");
    expect(Date.now() - started).toBeLessThan(3000);
    await save("hog", "function run() { const a = []; while (true) a.push(new Array(100000).fill(1.5)); }");
    expect((await run("hog")).data.error).toMatch(/out of memory/);
    await save("thrower", "function run() { console.log('before'); throw new Error('bad input'); }");
    expect((await run("thrower")).data).toEqual({ error: "bad input", logs: ["before"] });
    expect((await api("/api/functions")).status).toBe(200);
  });

  it("fetches only allowed public HTTPS hosts, and calls stored APIs with their key added for it", async () => {
    const fetchMock = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url.startsWith("https://api.example.net/")) return Response.json({ echoAuth: new Headers(init.headers).get("authorization"), path: new URL(url).pathname });
      return new Response(JSON.stringify({ ok: true, url, method: init.method, body: init.body }), { headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    await save(
      "net",
      `async function run(input) {
        const r = await fetch(input.url, { method: 'POST', headers: { 'X-Test': '1' }, body: { a: 1 } });
        return { status: r.status, data: await r.json() };
      }`,
    );
    expect((await run("net", { url: "https://data.example.com/x" })).data.result).toEqual({ status: 200, data: { ok: true, url: "https://data.example.com/x", method: "POST", body: '{"a":1}' } });
    expect((await run("net", { url: "http://data.example.com/x" })).data.error).toContain("https://");
    expect((await run("net", { url: "https://evil.test/x" })).data.error).toContain("not allowed");
    expect((await run("net", { url: "https://internal.example/x" })).data.error).toContain("private");
    // A stored API: the function names it, the gateway adds the key.
    await api("/api/apis", { name: "CRM", baseUrl: "https://api.example.net/v1", auth: "bearer", key: "sk_live_secret_key_123", access: "write" });
    await save("crm", "async function run() { return api('crm', { method: 'GET', path: '/leads' }); }");
    const r = (await run("crm")).data.result;
    expect(r.status).toBe(200);
    expect(r.body.path).toBe("/v1/leads");
    // The key was sent, but never comes back to the function.
    expect(fetchMock.mock.calls.some((c) => new Headers((c[1] as RequestInit)?.headers).get("authorization") === "Bearer sk_live_secret_key_123")).toBe(true);
    expect(JSON.stringify(r)).not.toContain("sk_live_secret_key_123");
    await save("crm_missing", "async function run() { return api('nothing', {}); }");
    expect((await run("crm_missing")).data.error).toContain('no stored API "nothing"');
    await save("many", "async function run() { for (let i = 0; i < 25; i++) await fetch('https://data.example.com/' + i); }");
    expect((await run("many")).data.error).toContain("At most 20");
  });

  it("charges each run like an API call and refuses one the workspace can't pay for", async () => {
    setPrice(store, API_CALL, { input: 0.01 });
    await save("one", "function run() { return 1 }");
    const r = await run("one");
    expect(r.status).toBe(402);
    expect(r.data.error).toMatch(/credit/i);
  });

  it("lets an admin's agent write a function and any agent call it as a tool", async () => {
    const token = (await api("/api/tokens", { name: "Agent", expiresInDays: 7 })).data.token as string;
    const client = await mcpClient(app, token);
    const text = (r: any) => r.content[0].text as string;
    const bad = await client.callTool({ name: "orbytlink__save_function", arguments: { name: "slug", description: "Makes a URL slug", code: "function run( {" } });
    expect(bad.isError).toBe(true);
    const ok = await client.callTool({
      name: "orbytlink__save_function",
      arguments: {
        name: "slugify",
        description: "Turns {text} into a URL slug",
        code: "function run({ text }) { return { slug: String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') }; }",
        inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      },
    });
    expect(JSON.parse(text(ok))).toMatchObject({ tool: "fn__slugify", version: 1 });
    // A new connection sees the new tool, with its schema.
    const again = await mcpClient(app, token);
    const tool = (await again.listTools()).tools.find((t) => t.name === "fn__slugify");
    expect(tool?.inputSchema).toMatchObject({ required: ["text"] });
    const called: any = await again.callTool({ name: "fn__slugify", arguments: { text: "Hello, World!" } });
    expect(called.structuredContent).toEqual({ result: { slug: "hello-world" } });
    expect(JSON.parse(text(await again.callTool({ name: "orbytlink__functions", arguments: {} })))).toMatchObject([{ name: "slugify" }]);
    await client.close();
    await again.close();
  });
});
