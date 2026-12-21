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
import { checkFiles, checkMeta } from "../server/codeapps/service";
import { bundleApp, packageImports, setPackageFetch } from "../server/codeapps/bundle";
import { slotOf, tick } from "../server/codeapps/jobs";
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

// Jobs, a schedule, a public handler, a secret and the Gmail accounts, in one app.
const JOBS_JS = `export const secrets = ["API_KEY"];
export const schedules = [{ job: "tick", every: "1m" }];
const table = (env) => env.OL.sql("CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, what TEXT)");
export const jobs = {
  async seq(input, step, env) {
    await table(env);
    await step.run("first", () => env.OL.sql("INSERT INTO events(what) VALUES (?)", "first " + input.who));
    await step.sleep("pause", "1h");
    const n = await step.run("second", async () => (await env.OL.sql("INSERT INTO events(what) VALUES ('second')")).changes);
    return { inserted: n };
  },
  async tick(input, step, env) {
    await table(env);
    await step.run("tick", () => env.OL.sql("INSERT INTO events(what) VALUES ('tick')"));
  },
};
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    await table(env);
    if (url.pathname === "/events") return Response.json((await env.OL.sql("SELECT what FROM events ORDER BY id")).rows.map((r) => r.what));
    if (url.pathname === "/start") return Response.json(await env.OL.jobs.start("seq", { who: "ann" }, { key: "k1" }));
    if (url.pathname === "/secret") return Response.json({ key: await env.OL.secret("API_KEY"), mode: env.OL.mode, publicUrl: env.OL.publicUrl });
    if (url.pathname === "/accounts") return Response.json(await env.OL.accounts("gmail"));
    return new Response("jobs");
  },
  async public(request, env) {
    const url = new URL(request.url);
    await table(env);
    if (url.pathname === "/unsubscribe") {
      await env.OL.sql("INSERT INTO events(what) VALUES (?)", "unsubscribed " + url.searchParams.get("t"));
      return new Response("You're unsubscribed", { headers: { "content-type": "text/plain" } });
    }
    return Response.json({ user: env.OL.user });
  },
};`;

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

  it("checks what the code declares", () => {
    const { meta, problems } = checkMeta({
      jobs: ["tick", "digest"],
      schedules: [{ job: "tick", every: "5m" }, { job: "digest", at: "09:00", days: "weekdays", tz: "Asia/Kolkata" }, { job: "nope", every: "1m" }, { job: "tick", every: "10s" }, { job: "tick", at: "9am" }],
      secrets: ["API_KEY", "bad name"],
      public: true,
    });
    expect(meta.schedules).toEqual([{ job: "tick", every: "5m" }, { job: "digest", at: "09:00", days: "weekdays", tz: "Asia/Kolkata" }]);
    expect(meta.secrets).toEqual(["API_KEY"]);
    expect(problems.join("\n")).toMatch(/Secret name bad name[\s\S]*"nope" is not in export const jobs[\s\S]*every is like[\s\S]*at is a time/);
  });

  it("puts schedules in slots: one per interval, one per day after the time in its zone", () => {
    const t = Date.UTC(2026, 11, 21, 3, 30); // Monday 09:00 in Kolkata
    expect(slotOf({ job: "x", every: "5m" }, t)).toBe(`e${Math.floor(t / 300_000)}`);
    expect(slotOf({ job: "x", at: "09:00", tz: "Asia/Kolkata", days: "weekdays" }, t)).toBe("d2026-12-21");
    expect(slotOf({ job: "x", at: "09:01", tz: "Asia/Kolkata", days: "every" }, t)).toBeUndefined();
    expect(slotOf({ job: "x", at: "09:00", tz: "Asia/Kolkata", days: [0, 6] }, t)).toBeUndefined();
  });

  it("bundles npm packages from esm.sh, and only from there", async () => {
    const fetched: string[] = [];
    setPackageFetch(async (url) => {
      fetched.push(url);
      if (url === "https://esm.sh/tiny-greet@1.0.0?target=es2022") return { url, text: 'export * from "/tiny-greet@1.0.0/es2022/tiny-greet.mjs";' };
      if (url === "https://esm.sh/tiny-greet@1.0.0/es2022/tiny-greet.mjs") return { url, text: "export const greet = (n) => 'hello ' + n;" };
      throw new Error("not found");
    });
    const files = { "app.js": 'import { greet } from "tiny-greet@1.0.0";\nimport page from "./p.html";\nexport default { fetch() { return new Response(greet("x") + page); } };', "p.html": "<b>!</b>" };
    expect(packageImports(files)).toEqual(["tiny-greet@1.0.0"]);
    const code = await bundleApp(files);
    expect(code).toContain("hello ");
    expect(code).toContain("<b>!</b>");
    expect(await bundleApp(FILES.reduce((o, f) => ({ ...o, [f.path]: f.content }), {}))).toBeUndefined();
    await expect(bundleApp({ "app.js": 'import x from "https://evil.example/x.js"; export default {}' })).rejects.toThrow(/only from esm.sh/);
    await expect(bundleApp({ "app.js": 'import fs from "node:fs"; export default {}' })).rejects.toThrow(/Node's own modules/);
    expect(fetched.every((u) => u.startsWith("https://esm.sh/"))).toBe(true);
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
  const page = async (person: ReturnType<typeof as>, id: string, path = "", init: { method?: string; body?: unknown; mode?: string } = {}) => {
    const s = await person(`/api/code-apps/${id}/session`, init.mode ? { mode: init.mode } : {});
    expect(s.status).toBe(200);
    return inject(app, { url: `${s.data.url}${path}`, method: init.method || "GET", body: init.body });
  };
  const idOf = (text: string) => /\((app_\w+)\)/.exec(text)![1];

  it("builds an app with Claude as a draft, serves it sandboxed, and keeps its data", async () => {
    const { ann, annAgent } = await fresh();
    const built = await annAgent("orbytlink__app_write", { name: "Notes", description: "Team notes", files: FILES });
    expect(built.text).toMatch(/Saved "Notes" \(app_\w+\) as version 1, a draft\. Nobody but its builders can open it until it is deployed\.[\s\S]*GET \/ answered 200 \(text\/html\)/);
    const id = idOf(built.text);
    const home = await page(ann, id);
    expect(home.data).toBe("<h1>Notes</h1>");
    expect(String(home.headers["content-security-policy"])).toMatch(/^sandbox allow-scripts/);
    expect(String(home.headers["content-security-policy"])).toContain("frame-ancestors 'self'");
    expect(home.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect((await page(ann, id, "api/notes", { method: "POST", body: { body: "first" } })).data).toEqual({ ok: true });
    expect((await page(ann, id, "api/notes")).data).toEqual([{ body: "first" }]);
    // Tried by the agent on the same test data, with the log.
    const tried = await annAgent("orbytlink__app_try", { app: id, path: "api/notes", method: "POST", body: { body: "second" } });
    expect(tried.text).toContain("(test) added second");
    expect((await annAgent("orbytlink__app_logs", { app: id })).text).toMatch(/info: \(test\) added first/);
    // A thrown error is a 500 with the stack in the log.
    expect((await page(ann, id, "boom")).status).toBe(500);
    expect((await annAgent("orbytlink__app_logs", { app: id })).text).toContain("kaboom");
    // Deployed, it runs on live data: the tests' notes stay in the test database.
    expect((await annAgent("orbytlink__app_deploy", { app: id })).text).toContain("Version 1 of \"Notes\" is live.");
    expect((await page(ann, id, "api/notes")).data).toEqual([]);
    expect((await page(ann, id, "api/notes", { mode: "draft" })).data).toEqual([{ body: "first" }, { body: "second" }]);
    await annAgent("orbytlink__app_try", { app: id, path: "api/notes", reset: true });
    expect((await page(ann, id, "api/notes", { mode: "draft" })).data).toEqual([]);
  }, 30_000);

  it("gives the app no network, no other files and no agent-only tools, and drops its cookies", async () => {
    const { ann, annAgent } = await fresh();
    const id = idOf((await annAgent("orbytlink__app_write", { name: "Probe", files: FILES })).text);
    expect((await page(ann, id, "escape")).data).toEqual({ fetch: "blocked", attach: "blocked", tool: "Apps can't call orbytlink__app_list" });
    expect((await page(ann, id, "cookie")).headers["set-cookie"]).toBeUndefined();
    // A forged or someone else's session opens nothing.
    expect((await inject(app, { url: "/a/abc.def/" })).status).toBe(404);
    // The runner's callbacks need the shared secret.
    expect((await inject(app, { url: "/internal/apps/code" })).status).toBe(404);
  }, 30_000);

  it("keeps a private app to its maker, shares it with the workspace once deployed, and deploys versions", async () => {
    const { ann, ben } = await fresh();
    const org = (await ann("/api/orgs", { name: "Acme" })).data.id;
    await ann("/api/workspaces/switch", { workspace: org });
    const invite = await ann("/api/org/invites", { role: "member" });
    await ben("/api/invites/accept", { token: invite.data.token });
    await ben("/api/workspaces/switch", { workspace: org });
    const agent = await agentFor(ann);
    const id = idOf((await agent("orbytlink__app_write", { name: "Board", files: FILES })).text);
    expect((await agent("orbytlink__app_share", { app: id, visibility: "workspace" })).text).toContain("open to everyone in this workspace");
    // Shared but never deployed: nobody else sees it yet.
    expect((await ben("/api/code-apps")).data.apps.map((a: any) => a.id)).not.toContain(id);
    expect((await ben(`/api/code-apps/${id}/session`, {})).status).toBe(404);
    await agent("orbytlink__app_deploy", { app: id });
    expect((await agent("orbytlink__app_share", { app: id, visibility: "platform" })).isError).toBe(true);
    // Ben uses it and shares its data; he can't change it or open the draft.
    await page(ann, id, "api/notes", { method: "POST", body: { body: "from ann" } });
    expect((await page(ben, id, "api/notes")).data).toEqual([{ body: "from ann" }]);
    expect((await page(ben, id, "who")).data).toMatchObject({ email: expect.stringMatching(/^ben/), workspace: "Acme", admin: false });
    expect((await ben(`/api/code-apps/${id}/files`)).status).toBe(403);
    expect((await ben(`/api/code-apps/${id}/session`, { mode: "draft" })).status).toBe(403);
    // A change is a draft: Ben keeps the live version until it is deployed.
    const v2 = await agent("orbytlink__app_write", { app: id, files: [{ path: "index.html", content: "<h1>Board v2</h1>" }], note: "New title" });
    expect(v2.text).toContain("as version 2, a draft. People still use version 1 until you deploy.");
    expect((await page(ben, id)).data).toBe("<h1>Notes</h1>");
    expect((await page(ann, id, "", { mode: "draft" })).data).toBe("<h1>Board v2</h1>");
    expect((await ann(`/api/code-apps/${id}/deploy`, {})).data.liveVersion).toBe(2);
    expect((await page(ben, id)).data).toBe("<h1>Board v2</h1>");
    expect((await ann(`/api/code-apps/${id}`)).data.versions.map((v: any) => [v.version, v.note, v.live])).toEqual([[2, "New title", true], [1, "", false]]);
    // Rolling back is deploying an older version.
    expect((await ann(`/api/code-apps/${id}/deploy`, { version: 1 })).data.liveVersion).toBe(1);
    expect((await page(ben, id)).data).toBe("<h1>Notes</h1>");
  }, 30_000);

  it("publishes an app to everyone, by an operator only, with each workspace's data apart", async () => {
    const { ann, ben, annAgent, annEmail } = await fresh();
    const id = idOf((await annAgent("orbytlink__app_write", { name: "Everyone's notes", files: FILES })).text);
    grantOperator(store, annEmail);
    expect((await ann(`/api/code-apps/${id}/visibility`, { visibility: "platform" }, "PUT")).data.error).toMatch(/Deploy the app/);
    await annAgent("orbytlink__app_deploy", { app: id });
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

  it("runs durable jobs: steps run once, sleeps wait, and a retry replays finished steps", async () => {
    const { ann, annAgent } = await fresh();
    const id = idOf((await annAgent("orbytlink__app_write", { name: "Jobs", files: [{ path: "app.js", content: JOBS_JS }] })).text);
    const first = await annAgent("orbytlink__app_try", { app: id, job: "seq", input: { who: "ann" } });
    expect(first.text).toMatch(/Job (job_\w+): waiting until [\d-]+T[\d:.]+Z \(continue now with job_id\)\.\nSteps done: first, pause/);
    const jobId = /Job (job_\w+)/.exec(first.text)![1];
    const second = await annAgent("orbytlink__app_try", { app: id, job_id: jobId });
    expect(second.text).toMatch(/: done\.\nSteps done: first, pause, second\nResult: \{"inserted":1\}/);
    // "first" ran once, although the job's code ran twice.
    expect((await page(ann, id, "events")).data).toEqual(["first ann", "second"]);
    // Started by the app itself, keyed: a second start while it is active is the same job.
    const a = (await page(ann, id, "start")).data;
    expect((await page(ann, id, "start")).data).toEqual({ ...a, existing: true });
    await Promise.all(tick(store));
    expect((await page(ann, id, "events")).data).toEqual(["first ann", "second", "first ann"]);
    const settings = (await ann(`/api/code-apps/${id}/settings?mode=draft`)).data;
    expect(settings.jobs.counts).toEqual({ done: 1, waiting: 1 });
  }, 30_000);

  it("runs schedules once per slot as the person background running is on for, and serves public links", async () => {
    const { ann, annAgent, annEmail } = await fresh();
    const id = idOf((await annAgent("orbytlink__app_write", { name: "Scheduled", files: [{ path: "app.js", content: JOBS_JS }] })).text);
    // Not deployed: the schedule doesn't run and the public link answers nothing.
    const pub = new URL((await ann(`/api/code-apps/${id}/settings`)).data.publicUrl).pathname;
    expect((await inject(app, { url: pub })).status).toBe(404);
    await Promise.all(tick(store));
    const deployed = await annAgent("orbytlink__app_deploy", { app: id });
    expect(deployed.text).toMatch(/It declares jobs: seq, tick; schedules: tick every 1m; secrets: API_KEY; a public handler\.\nSchedules run as ann\d+@example\.invalid\.\nPublic link: http:\/\/127\.0\.0\.1:3100\/p\/[\w-]{22}\/\nSecrets not set yet: API_KEY/);
    await Promise.all(tick(store));
    await Promise.all(tick(store));
    expect((await page(ann, id, "events")).data).toEqual(["tick"]);
    expect((await ann(`/api/code-apps/${id}/settings`)).data.background).toEqual({ runsAs: annEmail, you: annEmail });
    // Turned off: the next slot doesn't run.
    await ann(`/api/code-apps/${id}/background`, { on: false }, "PUT");
    await Promise.all(tick(store, Date.now() + 120_000));
    expect((await page(ann, id, "events")).data).toEqual(["tick"]);
    // Public: anyone, no sign-in, nobody as the user; framed by nobody.
    const un = await inject(app, { url: `${pub}unsubscribe?t=abc` });
    expect([un.status, un.data]).toEqual([200, "You're unsubscribed"]);
    expect(String(un.headers["content-security-policy"])).toContain("frame-ancestors 'none'");
    expect((await inject(app, { url: pub })).data).toEqual({ user: null });
    expect((await page(ann, id, "events")).data).toEqual(["tick", "unsubscribed abc"]);
    expect((await inject(app, { url: "/p/AAAAAAAAAAAAAAAAAAAAAA/" })).status).toBe(404);
    // A secret, set by an admin in the console, read by the code; listed by name only.
    await ann(`/api/code-apps/${id}/secrets`, { name: "API_KEY", value: "sk-123" }, "PUT");
    expect((await page(ann, id, "secret")).data).toMatchObject({ key: "sk-123", mode: "live", publicUrl: `http://127.0.0.1:3100${pub}` });
    expect((await ann(`/api/code-apps/${id}/settings`)).data.secrets).toEqual([expect.objectContaining({ name: "API_KEY", set: true, declared: true })]);
    expect(JSON.stringify((await ann(`/api/code-apps/${id}/settings`)).data)).not.toContain("sk-123");
    expect((await page(ann, id, "accounts")).data).toEqual([]);
  }, 30_000);

  it("bundles npm packages into the app at save", async () => {
    const { ann, annAgent } = await fresh();
    setPackageFetch(async (url) => {
      if (url === "https://esm.sh/tiny-greet@1.0.0?target=es2022") return { url, text: "export const greet = (n) => 'hello ' + n;" };
      throw new Error("not found");
    });
    const id = idOf((await annAgent("orbytlink__app_write", { name: "Pkg", files: [{ path: "app.js", content: 'import { greet } from "tiny-greet@1.0.0";\nexport default { fetch() { return new Response(greet("world")); } };' }] })).text);
    expect((await page(ann, id)).data).toBe("hello world");
    const bad = await annAgent("orbytlink__app_write", { app: id, files: [{ path: "app.js", content: 'import { x } from "missing-pkg";\nexport default { fetch() { return new Response(x); } };' }] });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/Bundling the app's packages failed: .*missing-pkg/);
  }, 30_000);

  it("opens in Claude through an embed link, and connects Gmail from inside the app", async () => {
    const { ann, annAgent } = await fresh();
    const id = idOf((await annAgent("orbytlink__app_write", { name: "Embed", files: FILES })).text);
    const opened = await annAgent("orbytlink__app_open", { app: id });
    expect(opened.structuredContent).toMatchObject({ name: "Embed", mode: "draft", link: `http://127.0.0.1:3100/apps/${id}` });
    expect(opened._meta.ui.resourceUri).toBe("ui://orbytlink/code-app");
    const embed = await inject(app, { url: new URL(opened.structuredContent.url).pathname });
    expect(String(embed.headers["content-security-policy"])).toContain("frame-ancestors 'self' https:");
    expect(embed.headers["x-frame-options"]).toBeUndefined();
    // Connect: Google's sign-in with the account picker, then a page that closes.
    vi.stubEnv("YOUTUBE_CLIENT_ID", "yt-id");
    vi.stubEnv("YOUTUBE_CLIENT_SECRET", "yt-secret");
    const s = await ann(`/api/code-apps/${id}/session`, {});
    const go = await inject(app, { url: `${s.data.url}__ol/connect/gmail?send=1` });
    expect(go.status).toBe(302);
    const google = new URL(String(go.headers.location));
    expect(google.origin + google.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(google.searchParams.get("prompt")).toBe("consent select_account");
    const back = await inject(app, { url: `/api/oauth/callback?state=${google.searchParams.get("state")}&error=access_denied` });
    expect([back.status, String(back.data)]).toEqual([400, expect.stringContaining("You cancelled the sign-in.")]);
    // The state works once.
    expect((await inject(app, { url: `/api/oauth/callback?state=${google.searchParams.get("state")}&error=access_denied` })).status).not.toBe(400);
  }, 30_000);
});
