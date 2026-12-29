import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) }));
import { createApp } from "../server/app";
import { Store } from "../server/store";
import type { ServiceAdapters } from "../server/adapters";
import { callCrmTool } from "../server/crm";
import { callStoredApi, enabledApis } from "../server/gateway";
import { connectApp } from "../server/connect";
import { inject } from "./inject";

let store: Store, app: ReturnType<typeof createApp>["app"], cookie: string, w: string, me: any;
type Call = { url: URL; method: string; body: string; auth: string | null };
let calls: Call[], answer: (c: Call) => Response;
const api = (url: string, body?: unknown, method = body ? "POST" : "GET") => inject(app, { url: `/api${url}`, body, method, headers: { Cookie: cookie } });
const KEYS = ["HUBSPOT_CLIENT_ID", "HUBSPOT_CLIENT_SECRET", "SALESFORCE_CLIENT_ID", "SALESFORCE_CLIENT_SECRET"];
beforeEach(async () => {
  // The sign-ins work with no OUTBOUND_HOSTS at all.
  delete process.env.OUTBOUND_HOSTS;
  for (const k of KEYS) process.env[k] = k.toLowerCase();
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: any, init: any = {}) => {
    const c = { url: new URL(String(input)), method: init.method || "GET", body: String(init.body ?? ""), auth: new Headers(init.headers).get("authorization") };
    calls.push(c);
    return answer(c);
  }));
  store = new Store(":memory:");
  app = createApp(store, { test: vi.fn(), call: vi.fn() } as ServiceAdapters).app;
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "Alice", email: "alice@example.invalid", password: "Correct-horse-ship-2026" } });
  cookie = String(r.headers["set-cookie"]).split(";")[0];
  me = (await api("/state")).data.identity;
  w = me.workspace;
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.OUTBOUND_HOSTS;
  for (const k of KEYS) delete process.env[k];
});
async function connect(id: string) {
  const start = await api(`/channels/${id}/start`, {});
  expect(start.status, JSON.stringify(start.data)).toBe(200);
  const url = new URL(start.data.url);
  const flow = ([] as string[]).concat(start.headers["set-cookie"] || []).map((c) => c.split(";")[0]).find((c) => c.startsWith("orbyt_oauth="))!;
  await inject(app, { url: `/api/oauth/callback?code=the-code&state=${url.searchParams.get("state")}`, headers: { Cookie: flow } });
  return { url, row: store.list(w, "apis").find((a) => a.channel?.provider === id)! };
}
const crm = async (args: Record<string, unknown>) => {
  const r: any = await callCrmTool(store, { ...me, authMethod: "token" }, "orbytlink__crm", args);
  return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text);
};
// An agent calling the connection directly, as a stored API.
const direct = async (method: string, path: string, body?: unknown) => {
  const r: any = await callStoredApi(store, { ...me, authMethod: "token" }, { api: enabledApis(store, w)[0].slug, method, path, body });
  return { error: !!r.isError, text: r.content[0].text as string };
};

it("HubSpot: signs in, reads a contact, writes only after approval, and signs out", async () => {
  answer = (c) => {
    if (c.url.pathname === "/oauth/v3/token") return Response.json({ access_token: "hs-access", refresh_token: "hs/refresh", expires_in: 1800 });
    if (c.url.pathname === "/oauth/v3/token/introspect") return Response.json({ active: true, hub_id: 42, hub_domain: "acme.example" });
    if (c.method === "GET" && c.url.pathname.startsWith("/crm/v3/objects/contacts/")) return Response.json({ id: "501", properties: { email: "bo@acme.example", firstname: "Bo", hs_lead_status: "NEW" } });
    return c.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ id: "501" });
  };
  const { url, row } = await connect("hubspot");
  expect(url.origin + url.pathname).toBe("https://app.hubspot.com/oauth/authorize");
  expect(url.searchParams.get("redirect_uri")).toMatch(/\/api\/oauth\/callback$/);
  expect(url.searchParams.get("scope")).toBe("oauth crm.objects.contacts.read crm.objects.contacts.write crm.objects.companies.read crm.objects.companies.write crm.objects.deals.read crm.objects.deals.write");
  expect(calls[0].url.href).toBe("https://api.hubspot.com/oauth/v3/token");
  expect(row).toMatchObject({ name: "HubSpot · acme.example", access: "read", baseUrl: "https://api.hubapi.com" });
  expect(await crm({ action: "find", email: "bo@acme.example" })).toMatchObject({ records: [{ id: "501", name: "Bo" }] });
  // Agents can't write around the approval.
  expect(await direct("PATCH", "/crm/v3/objects/contacts/501", {})).toMatchObject({ error: true, text: expect.stringMatching(/read requests only/) });
  const s = await crm({ action: "suggest", email: "bo@acme.example", outcome: "interested", reason: "Asked for times" });
  expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  expect((await api(`/crm/changes/${s.id}`, { decision: "approve" })).data.status).toBe("applied");
  expect(calls.filter((c) => c.method === "PATCH")).toMatchObject([{ auth: "Bearer hs-access", body: JSON.stringify({ properties: { hs_lead_status: "CONNECTED" } }) }]);
  await api(`/apis/${row.id}`, undefined, "DELETE");
  await vi.waitFor(() => expect(calls.at(-1)).toMatchObject({ method: "DELETE" }));
  expect(calls.at(-1)!.url.pathname).toBe("/oauth/v1/refresh-tokens/hs%2Frefresh");
  expect(store.secret(w, row.id) || store.secret(w, `${row.id}:oauth-refresh`)).toBeFalsy();
  expect(await crm({ action: "find", email: "bo@acme.example" })).toEqual({ error: expect.stringMatching(/No CRM is connected/) });
});

it("HubSpot: a token connection keeps working, and is what's offered when sign-in isn't set up", async () => {
  process.env.OUTBOUND_HOSTS = "api.hubapi.com";
  delete process.env.HUBSPOT_CLIENT_ID;
  answer = () => Response.json({ id: "1", properties: { email: "bo@acme.example" } });
  expect(JSON.stringify(connectApp(store, w, true, { app: "hubspot" }))).not.toMatch(/isn't available/);
  await api("/apis", { name: "HubSpot", baseUrl: "https://api.hubapi.com", auth: "bearer", key: "pat-test", access: "read", enabled: true });
  expect(await crm({ action: "find", email: "bo@acme.example" })).toMatchObject({ records: [{ id: "1" }] });
  expect(calls.at(-1)!.auth).toBe("Bearer pat-test");
});

const LEAD = "00Q000000000001AAA";
it("Salesforce: signs in with PKCE, reads, writes after approval, and signs out", async () => {
  let session = "sf-1", renewals = 0;
  answer = (c) => {
    if (c.url.pathname === "/services/oauth2/token") {
      if (c.body.includes("grant_type=refresh_token")) {
        renewals++;
        expect(c.body).toContain("refresh_token=r1");
        session = "sf-2";
        return Response.json({ access_token: "sf-2", refresh_token: "r2", instance_url: "https://acme.my.salesforce.com" });
      }
      expect(c.body).toContain("code_verifier=");
      return Response.json({ access_token: "sf-1", refresh_token: "r1", instance_url: "https://acme.my.salesforce.com", id: "https://login.salesforce.com/id/00D000000000001AAA/005000000000001AAA", issued_at: "1" });
    }
    if (c.url.pathname === "/services/oauth2/revoke") return new Response("");
    if (c.auth !== `Bearer ${session}`) return Response.json([{ errorCode: "INVALID_SESSION_ID", message: "Session expired" }], { status: 401 });
    if (c.url.pathname.endsWith("/query")) return Response.json({ records: c.url.searchParams.get("q")!.includes("FROM Lead") ? [{ attributes: {}, Id: LEAD, Name: "Bo Diaz", Email: "bo@acme.example", Status: "Open - Not Contacted" }] : [] });
    return c.method === "PATCH" ? new Response(null, { status: 204 }) : Response.json({ Id: LEAD, Name: "Bo Diaz" });
  };
  const { url, row } = await connect("salesforce");
  expect(url.origin + url.pathname).toBe("https://login.salesforce.com/services/oauth2/authorize");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({ scope: "api refresh_token", code_challenge_method: "S256" });
  expect(row).toMatchObject({ name: "Salesforce · acme", access: "read", baseUrl: "https://acme.my.salesforce.com/services/data/v64.0" });

  // The session has ended: renewed once, the replaced refresh token kept, however many ask at once.
  session = "ended";
  const both = await Promise.all([crm({ action: "find", email: "bo@acme.example" }), crm({ action: "find", object: "contacts", query: "50%_o'x" })]);
  expect(both[0]).toMatchObject({ records: [{ object: "Lead", id: LEAD, name: "Bo Diaz" }] });
  expect(renewals).toBe(1);
  expect(store.secret(w, `${row.id}:oauth-refresh`)).toBe("r2");
  // What was typed stays text inside the query.
  expect(calls.map((c) => c.url.searchParams.get("q")).find((q) => q?.includes("FROM Contact"))).toContain(`Name LIKE '%50\\%\\_o\\'x%'`);

  // Agents reach the four kinds of record and nothing else, though the sign-in itself would allow it.
  for (const p of ["/sobjects/User/005000000000001AAA", "/query", "/sobjects/Contact/003000000000001AAA/Owner", "/tooling/query", "/sobjects/Contact/../User/005000000000001AAA", "/sobjects/Contact/%2e%2e/User"])
    expect((await direct("GET", p)).error, p).toBe(true);
  expect(calls.some((c) => /User|tooling|Owner/.test(c.url.pathname))).toBe(false);
  expect((await direct("GET", `/sobjects/Lead/${LEAD}`)).error).toBe(false);

  const s = await crm({ action: "suggest", email: "bo@acme.example", outcome: "interested", reason: "Asked for times" });
  expect(s).toMatchObject({ crm: "Salesforce", object: "Lead", changes: { Status: "Working - Contacted" }, before: { Status: "Open - Not Contacted" } });
  expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  expect((await api(`/crm/changes/${s.id}`, { decision: "approve" })).data).toMatchObject({ status: "applied" });
  expect(calls.find((c) => c.method === "PATCH")).toMatchObject({ body: '{"Status":"Working - Contacted"}' });
  await api(`/apis/${row.id}`, undefined, "DELETE");
  await vi.waitFor(() => expect(calls.at(-1)).toMatchObject({ method: "POST", body: "token=r2" }));
});

it("Salesforce: refuses an address that isn't Salesforce's, and a refusal by the CRM stays in Approvals", async () => {
  let host = "https://evil.example";
  answer = (c) =>
    c.url.pathname === "/services/oauth2/token"
      ? Response.json({ access_token: "a", refresh_token: "r", instance_url: host, id: "https://login.salesforce.com/id/00D000000000001AAA/005000000000001AAA" })
      : c.url.pathname.endsWith("/query") ? Response.json({ records: [] }) : Response.json([{ message: "Company is required", errorCode: "REQUIRED_FIELD_MISSING" }], { status: 400 });
  await connect("salesforce");
  expect(store.list(w, "apis")).toEqual([]);
  host = "https://acme.my.salesforce.com";
  await connect("salesforce");
  const s = await crm({ action: "suggest", email: "new@gamma.example", outcome: "interested", first_name: "Di" });
  expect(s.changes).toEqual({ Email: "new@gamma.example", LastName: "Di", Company: "gamma.example", Status: "Working - Contacted" });
  expect((await api(`/crm/changes/${s.id}`, { decision: "approve" })).data).toMatchObject({ status: "failed", error: expect.stringContaining("Company is required") });
  expect((await api("/crm/changes")).data.pending).toHaveLength(1);
});
