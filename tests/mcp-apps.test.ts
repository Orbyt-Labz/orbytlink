import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) }));
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import type { ServiceAdapters } from "../server/adapters";
import { inject } from "./inject";

let store: Store, app: ReturnType<typeof createApp>["app"], cookie: string;
const services: ServiceAdapters = { test: vi.fn(), call: vi.fn() };
const request = (url: string, body?: unknown, method = body ? "POST" : "GET") => inject(app, { url, body, method, headers: { Cookie: cookie } });
const cookieOf = (r: any, name: string) => ([] as string[]).concat(r.headers["set-cookie"] || []).map((c) => c.split(";")[0]).find((c) => c.startsWith(`${name}=`))!;
let reports: any[];

beforeEach(async () => {
  Object.assign(process.env, { YOUTUBE_CLIENT_ID: "yt-id", YOUTUBE_CLIENT_SECRET: "yt-secret" });
  store = new Store(":memory:");
  app = createApp(store, services).app;
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "Alice", email: "alice@example.invalid", password: "Correct-horse-ship-2026" } });
  cookie = String(r.headers["set-cookie"]).split(";")[0];
  reports = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "ga-token", refresh_token: "ga-refresh", expires_in: 3600 });
      if (url.startsWith("https://analyticsadmin.googleapis.com/"))
        return Response.json({ accountSummaries: [{ displayName: "Acme", propertySummaries: [{ property: "properties/123", displayName: "acme.example" }] }] });
      if (url === "https://analyticsdata.googleapis.com/v1beta/properties/123:runReport") {
        const body = JSON.parse(String(init.body));
        reports.push(body);
        return body.dimensions[0].name === "date"
          ? Response.json({ rows: [{ dimensionValues: [{ value: "20261101" }], metricValues: [{ value: "40" }] }, { dimensionValues: [{ value: "20261102" }], metricValues: [{ value: "60" }] }], totals: [{ metricValues: [{ value: "100" }] }] })
          : Response.json({ rows: [{ dimensionValues: [{ value: "Organic Search" }], metricValues: [{ value: "70" }] }] });
      }
      return new Response("not found", { status: 404 });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.YOUTUBE_CLIENT_ID;
  delete process.env.YOUTUBE_CLIENT_SECRET;
});

async function agent() {
  const token = (await request("/api/tokens", { name: "Agent", expiresInDays: 7 })).data.token as string;
  const client = new Client({ name: "agent-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://gateway.example/mcp"), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: async (_input, init) => {
        const r = await inject(app, { url: "/mcp", method: init?.method || "POST", headers: Object.fromEntries(new Headers(init?.headers)), body: init?.body ? JSON.parse(String(init.body)) : undefined });
        return new Response(r.text, { status: r.status, headers: Object.fromEntries(Object.entries(r.headers).filter(([k]) => !["transfer-encoding", "content-length"].includes(k)).map(([k, v]) => [k, String(v)])) });
      },
    }),
  );
  return client;
}

it("offers the Google Analytics chart as an MCP App only once a property is connected", async () => {
  const before = await agent();
  expect((await before.listTools()).tools.map((t) => t.name)).not.toContain("orbytlink__analytics_chart");
  // The view itself is always readable, so a host can prefetch it.
  const { resources } = await before.listResources();
  expect(resources).toEqual([
    expect.objectContaining({ uri: "ui://orbytlink/analytics-chart", mimeType: "text/html;profile=mcp-app" }),
    expect.objectContaining({ uri: "ui://orbytlink/doc", mimeType: "text/html;profile=mcp-app" }),
    expect.objectContaining({ uri: "ui://orbytlink/code-app", mimeType: "text/html;profile=mcp-app" }),
  ]);

  const start = await request("/api/channels/google-analytics/start", {});
  const state = new URL(start.data.url).searchParams.get("state");
  await inject(app, { url: `/api/oauth/callback?code=c&state=${state}`, headers: { Cookie: cookieOf(start, "orbyt_oauth") } });

  const client = await agent();
  const tool = (await client.listTools()).tools.find((t) => t.name === "orbytlink__analytics_chart")!;
  expect(tool._meta).toEqual({ ui: { resourceUri: "ui://orbytlink/analytics-chart" }, "ui/resourceUri": "ui://orbytlink/analytics-chart" });
  expect(tool.annotations?.readOnlyHint).toBe(true);

  const page = await client.readResource({ uri: "ui://orbytlink/analytics-chart" });
  const html = (page.contents[0] as any).text as string;
  expect(page.contents[0].mimeType).toBe("text/html;profile=mcp-app");
  expect(html).toContain('"ui/initialize"');
  expect(html).toContain("orbytlink__analytics_chart");
  // Self-contained: nothing loaded from elsewhere.
  expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+href=|https?:\/\/(?!www\.w3\.org)/);
  await expect(client.readResource({ uri: "ui://orbytlink/nope" })).rejects.toThrow();

  const trend: any = await client.callTool({ name: "orbytlink__analytics_chart", arguments: { days: 7 } });
  expect(reports[0]).toMatchObject({ dateRanges: [{ startDate: "7daysAgo", endDate: "yesterday" }], dimensions: [{ name: "date" }], metrics: [{ name: "activeUsers" }], keepEmptyRows: true });
  expect(trend.structuredContent).toMatchObject({ propertyId: "123", metric: "activeUsers", total: 100, rows: [{ label: "2026-11-01", value: 40 }, { label: "2026-11-02", value: 60 }] });
  expect(trend.content[0].text).toMatch(/Total: 100\. Highest: 60 on 2026-11-02/);

  const byChannel: any = await client.callTool({ name: "orbytlink__analytics_chart", arguments: { dimension: "sessionDefaultChannelGroup", metric: "engagementRate" } });
  expect(reports[1]).toMatchObject({ orderBys: [{ metric: { metricName: "engagementRate" }, desc: true }], limit: 10 });
  expect(reports[1].metricAggregations).toBeUndefined();
  expect(byChannel.structuredContent).toMatchObject({ total: null, rows: [{ label: "Organic Search", value: 70 }] });
});
