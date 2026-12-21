import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { Store } from "../server/store";
import { createApp } from "../server/app";
import { grantOperator } from "../server/admin";
import { checkFiles } from "../server/codeapps/service";
import { inject } from "./inject";

// ── Apps written as code: files, access, and the runner (real workerd when installed) ──
let store: Store, app: ReturnType<typeof createApp>["app"];
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const as = (cookie: string) => (url: string, body?: unknown, method = body !== undefined ? "POST" : "GET") => inject(app, { url, body, method, headers: { Cookie: cookie } });
async function signUp(name: string, email: string) {
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name, email, password: "Correct-horse-ship-2026" } });
  return as(String(r.headers["set-cookie"]).split(";")[0]);
}
async function agentFor(person: ReturnType<typeof as>) {
  const c = (await person("/oauth/register", { client_name: "Claude", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" })).data;
  const verifier = randomBytes(32).toString("base64url");
  const qs = new URLSearchParams({ response_type: "code", client_id: c.client_id, redirect_uri: CALLBACK, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" });
  const id = /#authorize=(.+)$/.exec(String((await inject(app, { url: `/oauth/authorize?${qs}` })).headers.location))![1];
  const code = new URL((await person(`/api/oauth/requests/${id}`, { allow: true })).data.redirect).searchParams.get("code")!;
  const t = await inject(app, {
    url: "/oauth/token",
    method: "POST",
    body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: c.client_id, redirect_uri: CALLBACK }).toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });
  const token = t.data.access_token as string;
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = await inject(app, { url: "/mcp", method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, headers: { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream" } });
    const data = typeof r.data === "string" ? JSON.parse(/^data: (.+)$/m.exec(r.data)![1]) : r.data;
    return { ...data.result, text: data.result.content.map((c: any) => c.text).join("\n") as string };
  };
}

const APP_JS = `import page from "./index.html";
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    await env.OL.sql("CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY, body TEXT)");
    if (url.pathname === "/api/notes" && request.method === "POST") {
      const { body } = await request.json();
      await env.OL.sql("INSERT INTO notes(body) VALUES (?)", body);
      await env.OL.log("added", body);
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/notes") return Response.json((await env.OL.sql("SELECT body FROM notes ORDER BY id")).rows);
    if (url.pathname === "/who") return Response.json(env.OL.user);
    if (url.pathname === "/escape") {
      const out = {};
      try { await fetch("https://example.com"); out.fetch = "allowed"; } catch { out.fetch = "blocked"; }
      try { await env.OL.sql("ATTACH DATABASE 'x.db' AS x"); out.attach = "allowed"; } catch { out.attach = "blocked"; }
      try { await env.OL.tool("orbytlink__app_list", {}); out.tool = "allowed"; } catch (e) { out.tool = e.message; }
      return Response.json(out);
    }
    if (url.pathname === "/cookie") return new Response("x", { headers: { "set-cookie": "orbyt_session=stolen; Path=/" } });
    if (url.pathname === "/boom") throw new Error("kaboom");
    return new Response(page, { headers: { "content-type": "text/html" } });
  },
};`;
const FILES = [
  { path: "app.js", content: APP_JS },
  { path: "index.html", content: "<h1>Notes</h1>" },
];

describe("app files", () => {
  it("takes app.js plus pages and modules, and refuses anything else", () => {
    expect(Object.keys(checkFiles(FILES))).toEqual(["app.js", "index.html"]);
    expect(() => checkFiles([{ path: "index.html", content: "x" }])).toThrow(/app.js is missing/);
    expect(() => checkFiles([{ path: "app.js", content: "console.log(1)" }])).toThrow(/export default/);
    expect(() => checkFiles([...FILES, { path: "../etc/passwd.txt", content: "" }])).toThrow(/relative path/);
    expect(() => checkFiles([...FILES, { path: "/abs.js", content: "" }])).toThrow(/relative path/);
    expect(() => checkFiles([...FILES, { path: "__orbytlink.js", content: "" }])).toThrow(/relative path/);
    expect(() => checkFiles([...FILES, { path: "run.sh", content: "" }])).toThrow(/files can be/);
    expect(() => checkFiles([...FILES, { path: "d.json", content: "{" }])).toThrow(/not valid JSON/);
    expect(() => checkFiles([...FILES, { path: "big.txt", content: "x".repeat(2_000_001) }])).toThrow(/2 MB/);
  });
});

// The gateway and a real runner: needs runner/node_modules (cd runner && npm install).
const workerd = join(__dirname, "..", "runner", "node_modules", ".bin", "workerd");
describe.skipIf(!existsSync(workerd))("apps on the runner", () => {
  let server: Server, runner: ChildProcess, dataDir: string;
  const secret = randomBytes(24).toString("hex");
  const runnerPort = 18000 + Math.floor(Math.random() * 2000);
  beforeAll(async () => {
    store = new Store(":memory:");
    app = createApp(store).app;
    server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as any).port;
    dataDir = mkdtempSync(join(tmpdir(), "ol-apps-"));
    runner = spawn(process.execPath, [join(__dirname, "..", "runner", "supervisor.mjs")], {
      env: { ...process.env, APPS_RUNNER_SECRET: secret, GATEWAY_ADDRESS: `127.0.0.1:${port}`, APPS_DATA_DIR: dataDir, LISTEN: `127.0.0.1:${runnerPort}` },
      stdio: "ignore",
    });
    for (let i = 0; i < 100; i++) {
      if (await fetch(`http://127.0.0.1:${runnerPort}/__health`).then((r) => r.ok, () => false)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  }, 20_000);
  afterAll(async () => {
    runner?.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
    server?.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  beforeEach(() => {
    vi.stubEnv("APPS_RUNNER_URL", `http://127.0.0.1:${runnerPort}`);
    vi.stubEnv("APPS_RUNNER_SECRET", secret);
  });
  afterEach(() => vi.unstubAllEnvs());

  let n = 0;
  const fresh = async () => {
    n++;
    const ann = await signUp("Ann", `ann${n}@example.invalid`);
    const ben = await signUp("Ben", `ben${n}@example.invalid`);
    return { ann, ben, annAgent: await agentFor(ann), annEmail: `ann${n}@example.invalid` };
  };
  const page = async (person: ReturnType<typeof as>, id: string, path = "", init: { method?: string; body?: unknown } = {}) => {
    const s = await person(`/api/code-apps/${id}/session`, {});
    expect(s.status).toBe(200);
    return inject(app, { url: `${s.data.url}${path}`, method: init.method || "GET", body: init.body });
  };

  it("builds an app with Claude, serves it sandboxed, and keeps its data", async () => {
    const { ann, annAgent } = await fresh();
    const built = await annAgent("orbytlink__app_write", { name: "Notes", description: "Team notes", files: FILES });
    expect(built.text).toMatch(/Saved "Notes" \(app_\w+\) as version 1, private to this user\. GET \/ answered 200 \(text\/html\)/);
    const id = /\((app_\w+)\)/.exec(built.text)![1];
    const home = await page(ann, id);
    expect(home.data).toBe("<h1>Notes</h1>");
    expect(String(home.headers["content-security-policy"])).toMatch(/^sandbox allow-scripts/);
    expect(home.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect((await page(ann, id, "api/notes", { method: "POST", body: { body: "first" } })).data).toEqual({ ok: true });
    expect((await page(ann, id, "api/notes")).data).toEqual([{ body: "first" }]);
    // Tried by the agent, with the log.
    const tried = await annAgent("orbytlink__app_try", { app: id, path: "api/notes", method: "POST", body: { body: "second" } });
    expect(tried.text).toContain("added second");
    expect((await annAgent("orbytlink__app_logs", { app: id })).text).toMatch(/info: added first/);
    // A thrown error is a 500 with the stack in the log.
    expect((await page(ann, id, "boom")).status).toBe(500);
    expect((await annAgent("orbytlink__app_logs", { app: id })).text).toContain("kaboom");
  }, 30_000);

  it("gives the app no network, no other files and no agent-only tools, and drops its cookies", async () => {
    const { ann, annAgent } = await fresh();
    const id = /\((app_\w+)\)/.exec((await annAgent("orbytlink__app_write", { name: "Probe", files: FILES })).text)![1];
    expect((await page(ann, id, "escape")).data).toEqual({ fetch: "blocked", attach: "blocked", tool: "Apps can't call orbytlink__app_list" });
    expect((await page(ann, id, "cookie")).headers["set-cookie"]).toBeUndefined();
    // A forged or someone else's session opens nothing.
    expect((await inject(app, { url: "/a/abc.def/" })).status).toBe(404);
    // The runner's callbacks need the shared secret.
    expect((await inject(app, { url: "/internal/apps/code" })).status).toBe(404);
  }, 30_000);

  it("keeps a private app to its maker, shares it with the workspace, and versions every change", async () => {
    const { ann, ben, annAgent } = await fresh();
    const org = (await ann("/api/orgs", { name: "Acme" })).data.id;
    await ann("/api/workspaces/switch", { workspace: org });
    const invite = await ann("/api/org/invites", { role: "member" });
    await ben("/api/invites/accept", { token: invite.data.token });
    await ben("/api/workspaces/switch", { workspace: org });
    const agent = await agentFor(ann);
    void annAgent;
    const id = /\((app_\w+)\)/.exec((await agent("orbytlink__app_write", { name: "Board", files: FILES })).text)![1];
    expect((await ben(`/api/code-apps/${id}/session`, {})).status).toBe(404);
    expect((await ben("/api/code-apps")).data.apps.map((a: any) => a.id)).not.toContain(id);
    expect((await agent("orbytlink__app_share", { app: id, visibility: "workspace" })).text).toContain("open to everyone in this workspace");
    expect((await agent("orbytlink__app_share", { app: id, visibility: "platform" })).isError).toBe(true);
    // Ben uses it and shares its data; he can't change it.
    await page(ann, id, "api/notes", { method: "POST", body: { body: "from ann" } });
    expect((await page(ben, id, "api/notes")).data).toEqual([{ body: "from ann" }]);
    expect((await page(ben, id, "who")).data).toMatchObject({ email: expect.stringMatching(/^ben/), workspace: "Acme", admin: false });
    expect((await ben(`/api/code-apps/${id}/files`)).status).toBe(403);
    // A change is a new version; only the files given change.
    const v2 = await agent("orbytlink__app_write", { app: id, files: [{ path: "index.html", content: "<h1>Board v2</h1>" }], note: "New title" });
    expect(v2.text).toContain("as version 2");
    expect((await page(ben, id)).data).toBe("<h1>Board v2</h1>");
    expect((await ann(`/api/code-apps/${id}`)).data.versions.map((v: any) => [v.version, v.note])).toEqual([[2, "New title"], [1, ""]]);
    expect((await ann(`/api/code-apps/${id}/revert`, { version: 1 })).data.version).toBe(3);
    expect((await page(ben, id)).data).toBe("<h1>Notes</h1>");
  }, 30_000);

  it("publishes an app to everyone, by an operator only, with each workspace's data apart", async () => {
    const { ann, ben, annAgent, annEmail } = await fresh();
    const id = /\((app_\w+)\)/.exec((await annAgent("orbytlink__app_write", { name: "Everyone's notes", files: FILES })).text)![1];
    expect((await ann(`/api/code-apps/${id}/visibility`, { visibility: "platform" }, "PUT")).status).toBe(403);
    grantOperator(store, annEmail);
    expect((await ann(`/api/code-apps/${id}/visibility`, { visibility: "platform" }, "PUT")).data.visibility).toBe("platform");
    const listed = (await ben("/api/code-apps")).data.apps.find((a: any) => a.id === id);
    expect(listed).toMatchObject({ name: "Everyone's notes", visibility: "platform", canEdit: false });
    await page(ann, id, "api/notes", { method: "POST", body: { body: "ann's" } });
    await page(ben, id, "api/notes", { method: "POST", body: { body: "ben's" } });
    expect((await page(ann, id, "api/notes")).data).toEqual([{ body: "ann's" }]);
    expect((await page(ben, id, "api/notes")).data).toEqual([{ body: "ben's" }]);
    // The builder sees the log of every workspace, without who used it elsewhere.
    const lines = (await ann(`/api/code-apps/${id}/logs`)).data.logs;
    expect(lines.find((l: any) => l.message === "added ben's").user).toBeNull();
    expect((await ben(`/api/code-apps/${id}/logs`)).data.logs.map((l: any) => l.message)).toEqual(["added ben's"]);
  }, 30_000);
});
