import { afterEach, beforeEach, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { Store } from "../server/store";
import { createApp } from "../server/app";
import { inject } from "./inject";

// One agent connection reaches every workspace its person belongs to: a default workspace, and the
// others when a call names them (unless the person chose "Only this workspace").
let store: Store, app: ReturnType<typeof createApp>["app"];
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const as = (cookie: string) => (url: string, body?: unknown, method = body !== undefined ? "POST" : "GET") =>
  inject(app, { url, body, method, headers: { Cookie: cookie } });
async function signUp(name: string, email: string) {
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name, email, password: "Correct-horse-ship-2026" } });
  return as(String(r.headers["set-cookie"]).split(";")[0]);
}
async function connect(person: ReturnType<typeof as>, answer: Record<string, unknown> = {}) {
  const c = (await person("/oauth/register", { client_name: "Claude", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" })).data;
  const verifier = randomBytes(32).toString("base64url");
  const qs = new URLSearchParams({
    response_type: "code",
    client_id: c.client_id,
    redirect_uri: CALLBACK,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  const id = /#authorize=(.+)$/.exec(String((await inject(app, { url: `/oauth/authorize?${qs}` })).headers.location))![1];
  const done = await person(`/api/oauth/requests/${id}`, { allow: true, ...answer });
  const code = new URL(done.data.redirect).searchParams.get("code")!;
  const t = await inject(app, {
    url: "/oauth/token",
    method: "POST",
    body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: c.client_id, redirect_uri: CALLBACK }).toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });
  return t.data.access_token as string;
}
const rpc = async (token: string, method: string, params: Record<string, unknown> = {}) => {
  const r = await inject(app, {
    url: "/mcp",
    method: "POST",
    body: { jsonrpc: "2.0", id: 1, method, params },
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream" },
  });
  const data = typeof r.data === "string" ? JSON.parse(/^data: (.+)$/m.exec(r.data)![1]) : r.data;
  return data.result;
};
const call = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const result = await rpc(token, "tools/call", { name, arguments: args });
  return { text: result.content.map((c: any) => c.text).join("\n") as string, isError: !!result.isError };
};

let me: ReturnType<typeof as>, acme: string, beta: string;
beforeEach(async () => {
  store = new Store(":memory:");
  app = createApp(store).app;
  me = await signUp("Prabal", "prabalp@example.invalid");
  const personal = (await me("/api/state")).data.identity.workspace;
  // An organization of my own, with a stored API in it so its workspace is easy to tell apart.
  acme = (await me("/api/orgs", { name: "Acme Corp" })).data.id;
  await me("/api/workspaces/switch", { workspace: acme });
  expect((await me("/api/apis", { name: "Acme CRM", baseUrl: "https://api.example.net/v1", auth: "bearer", key: "k_123", access: "read" })).status).toBeLessThan(300);
  // Someone else's organization, where I'm a member.
  const alice = await signUp("Alice", "alice@example.invalid");
  beta = (await alice("/api/orgs", { name: "Beta Labs" })).data.id;
  await alice("/api/workspaces/switch", { workspace: beta });
  const invite = await alice("/api/org/invites", { role: "member" });
  expect((await me("/api/invites/accept", { token: invite.data.token })).status).toBe(200);
  await me("/api/workspaces/switch", { workspace: personal });
});
afterEach(() => store.db.close());

it("connects with a default workspace and reaches the person's other workspaces by name", async () => {
  const token = await connect(me);
  const { tools } = await rpc(token, "tools/list");
  expect(tools.map((t: any) => t.name)).toContain("orbytlink__list_workspaces");
  expect(tools.find((t: any) => t.name === "orbytlink__connect_app").inputSchema.properties.workspace.type).toBe("string");

  const list = JSON.parse((await call(token, "orbytlink__list_workspaces")).text);
  expect(list.default.name).toBe("Prabal’s workspace");
  expect(list.workspaces.map((w: any) => [w.name, w.role])).toEqual([
    ["Prabal’s workspace", "admin"],
    ["Acme Corp", "admin"],
    ["Beta Labs", "member"],
  ]);

  // The default workspace has nothing connected; Acme has its stored API (name matched without case).
  expect((await call(token, "orbytlink__list_apps")).text).not.toContain("Acme CRM");
  expect((await call(token, "orbytlink__list_apps", { workspace: "acme corp" })).text).toContain("Acme CRM");
  expect((await call(token, "orbytlink__list_apps", { workspace: acme })).text).toContain("Acme CRM");
  // A member can use a workspace too.
  expect((await call(token, "orbytlink__list_apps", { workspace: "Beta Labs" })).isError).toBe(false);

  const unknown = await call(token, "orbytlink__list_apps", { workspace: "Nope Inc" });
  expect(unknown).toMatchObject({ isError: true });
  expect(unknown.text).toContain("Your workspaces");

  // Leaving a workspace takes effect on the next call, with no reconnect.
  store.db.prepare("DELETE FROM memberships WHERE workspace=?").run(beta);
  expect((await call(token, "orbytlink__list_apps", { workspace: "Beta Labs" })).isError).toBe(true);
  expect((await call(token, "orbytlink__list_apps", { workspace: "Acme Corp" })).isError).toBe(false);
});

it("keeps a connection to one workspace when the person chooses Only this workspace", async () => {
  const token = await connect(me, { workspace: acme, onlyThisWorkspace: true });
  const { tools } = await rpc(token, "tools/list");
  expect(tools.map((t: any) => t.name)).not.toContain("orbytlink__list_workspaces");
  expect(tools.find((t: any) => t.name === "orbytlink__connect_app").inputSchema.properties?.workspace).toBeUndefined();
  expect((await call(token, "orbytlink__list_apps")).text).toContain("Acme CRM");
  // Naming its own workspace is fine; any other is refused.
  expect((await call(token, "orbytlink__list_apps", { workspace: "Acme Corp" })).isError).toBe(false);
  const other = await call(token, "orbytlink__list_apps", { workspace: "Beta Labs" });
  expect(other).toMatchObject({ isError: true });
  expect(other.text).toContain("can only use");
});

it("shows an agent that reaches every workspace in each of them, where it can be disconnected", async () => {
  await connect(me, { workspace: acme });
  await me("/api/workspaces/switch", { workspace: beta });
  const grant = (await me("/api/state")).data.tokens.find((t: any) => t.signedIn);
  expect(grant).toMatchObject({ allWorkspaces: true, defaultHere: false, mine: true });
  expect((await me(`/api/tokens/${grant.id}`, {}, "DELETE")).status).toBeLessThan(300);
  expect(store.db.prepare("SELECT COUNT(*) AS n FROM access_tokens WHERE id=?").get(grant.id)).toEqual({ n: 0 });
});
