import type { Store, Row } from "./store.js";
import type { Identity } from "./schema.js";
import { apiCall } from "./apis.js";
import { checkService, chargeService } from "./service-charges.js";
import { API_CALL } from "./catalog.js";
import { ANALYTICS_HTML } from "./mcp-apps-ui.js";
import { DOC_HTML, DOC_UI } from "./docs/ui.js";
import { CODE_APP_HTML, CODE_APP_UI } from "./codeapps/ui.js";
import { origin } from "./mcp-oauth.js";

// MCP Apps (the io.modelcontextprotocol/ui extension): a tool names a ui:// resource in its _meta,
// and hosts that support it (Claude, ChatGPT, VS Code…) render that HTML in a sandboxed frame
// beside the result. Hosts without it just show the tool's text, so every tool here also answers
// in plain words.
export const UI_MIME = "text/html;profile=mcp-app";
export const ANALYTICS_TOOL = "orbytlink__analytics_chart";
export const ANALYTICS_UI = "ui://orbytlink/analytics-chart";

const uiMeta = (uri: string) => ({ ui: { resourceUri: uri }, "ui/resourceUri": uri });

// The views this server ships. Self-contained HTML: no outside scripts, styles or fetches.
const resources = [
  {
    uri: ANALYTICS_UI,
    name: "analytics-chart",
    title: "Google Analytics chart",
    description: "An interactive chart of a Google Analytics (GA4) report.",
    html: ANALYTICS_HTML,
  },
  {
    uri: DOC_UI,
    name: "doc",
    title: "OrbytLink doc",
    description: "A doc kept in OrbytLink: read it, open it beside the chat, and edit it.",
    html: DOC_HTML,
    // Claude opens a doc in its side panel, as it does its own artifacts (where the panel is on).
    preferredDisplayMode: "fullscreen",
  },
  {
    uri: CODE_APP_UI,
    name: "code-app",
    title: "OrbytLink app",
    description: "An app hosted by OrbytLink, shown in a frame: use it here, or open it beside the chat.",
    html: CODE_APP_HTML,
    // The app itself is a page on OrbytLink's own origin, in a frame.
    frameDomains: true,
  },
];
export const uiResources = () => resources.map(({ uri, name, title, description }) => ({ uri, name, title, description, mimeType: UI_MIME }));
export function readUiResource(uri: string) {
  const r = resources.find((x) => x.uri === uri);
  if (!r) return undefined;
  const ui = {
    prefersBorder: true,
    csp: { connectDomains: [], resourceDomains: [], ...("frameDomains" in r ? { frameDomains: [origin()] } : {}) },
    ...("preferredDisplayMode" in r ? { preferredDisplayMode: r.preferredDisplayMode } : {}),
  };
  return { contents: [{ uri: r.uri, mimeType: UI_MIME, text: r.html, _meta: { ui } }] };
}

// ── Google Analytics chart ───────────────────────────────────────────────────
const METRICS: Record<string, { label: string; kind: "count" | "ratio" | "seconds" }> = {
  activeUsers: { label: "Active users", kind: "count" },
  newUsers: { label: "New users", kind: "count" },
  sessions: { label: "Sessions", kind: "count" },
  screenPageViews: { label: "Views", kind: "count" },
  keyEvents: { label: "Key events", kind: "count" },
  engagementRate: { label: "Engagement rate", kind: "ratio" },
  averageSessionDuration: { label: "Avg. session duration", kind: "seconds" },
};
const DIMENSIONS: Record<string, string> = {
  date: "Day",
  sessionDefaultChannelGroup: "Channel",
  sessionSource: "Source",
  pagePath: "Page",
  country: "Country",
  deviceCategory: "Device",
};
// Rates and averages don't add up across rows, so they get no total.
const summable = (metric: string) => METRICS[metric].kind === "count";

type Account = { slug: string; api: Row };
export const analyticsAccounts = (apis: Account[]) => apis.filter((a) => a.api.channel?.provider === "google-analytics" && !a.api.channel?.error);
const propertyId = (api: Row) => String(api.channel?.accountId || "");

export function analyticsTool(accounts: Account[]) {
  if (!accounts.length) return undefined;
  return {
    name: ANALYTICS_TOOL,
    title: "Google Analytics chart",
    description:
      "Show a Google Analytics (GA4) report as an interactive chart the user can explore: one metric over time (dimension date) or broken down by channel, source, page, country or device. Use it whenever the user asks how their site or traffic is doing. The result also comes back as text. For anything this doesn't cover, use orbytlink__api_request with the same account.",
    inputSchema: {
      type: "object",
      properties: {
        property: { type: "string", enum: accounts.map((a) => a.slug), description: `The connected GA4 property. ${accounts.map((a) => `${a.slug}: ${a.api.channel?.account}`).join("; ")}`.slice(0, 1000) },
        metric: { type: "string", enum: Object.keys(METRICS), description: "Default activeUsers" },
        dimension: { type: "string", enum: Object.keys(DIMENSIONS), description: "date for a trend over time (default); another for a top-10 breakdown" },
        days: { type: "integer", minimum: 1, maximum: 365, description: "The last N full days, ending yesterday. Default 28" },
      },
      ...(accounts.length > 1 ? { required: ["property"] } : {}),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
    _meta: uiMeta(ANALYTICS_UI),
  };
}

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError: true } : {}) });
const fmt = (metric: string, v: number) => {
  const kind = METRICS[metric].kind;
  if (kind === "ratio") return `${(v * 100).toFixed(1)}%`;
  if (kind === "seconds") return `${Math.floor(v / 60)}m ${String(Math.round(v % 60)).padStart(2, "0")}s`;
  return Math.round(v).toLocaleString("en-US");
};

export async function runAnalytics(store: Store, identity: Identity, accounts: Account[], args: Record<string, unknown>) {
  const w = identity.workspace;
  const account = accounts.find((a) => a.slug === args.property) || (args.property === undefined && accounts.length === 1 ? accounts[0] : undefined);
  if (!account) return text(`Choose a property: ${accounts.map((a) => a.slug).join(", ")}.`, true);
  const metric = typeof args.metric === "string" && args.metric in METRICS ? args.metric : "activeUsers";
  const dimension = typeof args.dimension === "string" && args.dimension in DIMENSIONS ? args.dimension : "date";
  const days = Number.isInteger(args.days) ? Math.min(365, Math.max(1, args.days as number)) : 28;
  const trend = dimension === "date";
  const id = propertyId(account.api);
  const body = {
    dateRanges: [{ startDate: `${days}daysAgo`, endDate: "yesterday" }],
    dimensions: [{ name: dimension }],
    metrics: [{ name: metric }],
    ...(summable(metric) ? { metricAggregations: ["TOTAL"] } : {}),
    ...(trend
      ? { orderBys: [{ dimension: { dimensionName: "date" } }], keepEmptyRows: true, limit: 400 }
      : { orderBys: [{ metric: { metricName: metric }, desc: true }], limit: 10 }),
  };
  try {
    const price = checkService(store, w, API_CALL);
    const out = await apiCall(store, w, account.api, { method: "POST", path: `/properties/${id}:runReport`, body });
    chargeService(store, identity, API_CALL, price, "agent", `${account.api.name} · chart`);
    store.audit(w, identity.user, "api.request", `${account.api.name} · chart ${metric} by ${dimension} · ${out.status}`);
    const r: any = out.body;
    if (!out.ok) return text(`Google Analytics answered HTTP ${out.status}: ${String(r?.error?.message || "").slice(0, 300) || "no reason given"}`, true);
    const rows = (Array.isArray(r?.rows) ? r.rows : []).map((row: any) => {
      const key = String(row?.dimensionValues?.[0]?.value ?? "");
      const value = Number(row?.metricValues?.[0]?.value ?? 0) || 0;
      // GA sends dates as YYYYMMDD.
      const label = trend && /^\d{8}$/.test(key) ? `${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6)}` : key || "(not set)";
      return { key, label, value };
    });
    const totalRaw = r?.totals?.[0]?.metricValues?.[0]?.value;
    const total = summable(metric) ? Number(totalRaw ?? rows.reduce((s: number, x: { value: number }) => s + x.value, 0)) || 0 : null;
    const name = String(account.api.channel?.account || id);
    const m = METRICS[metric].label,
      d = DIMENSIONS[dimension];
    const lines = rows.slice(0, trend ? 400 : 10).map((x: { label: string; value: number }) => `${x.label}: ${fmt(metric, x.value)}`);
    const peak = trend && rows.length ? rows.reduce((a: any, b: any) => (b.value > a.value ? b : a)) : null;
    const summary = [
      `${m} ${trend ? "by day" : `by ${d.toLowerCase()}`}, last ${days} days, for ${name} (GA4 property ${id}).`,
      total !== null ? `Total: ${fmt(metric, total)}.` : "",
      peak ? `Highest: ${fmt(metric, peak.value)} on ${peak.label}.` : "",
      rows.length ? `\n${lines.join("\n")}` : "No data for this period.",
      "\nThe user sees this as an interactive chart; they can change the metric, breakdown and period themselves.",
    ]
      .filter(Boolean)
      .join(" ");
    return {
      ...text(summary),
      structuredContent: {
        property: account.slug,
        propertyName: name,
        propertyId: id,
        metric,
        metricLabel: m,
        metricKind: METRICS[metric].kind,
        dimension,
        dimensionLabel: d,
        days,
        total,
        rows,
        options: {
          properties: accounts.map((a) => ({ value: a.slug, label: String(a.api.channel?.account || a.slug) })),
          metrics: Object.entries(METRICS).map(([value, x]) => ({ value, label: x.label })),
          dimensions: Object.entries(DIMENSIONS).map(([value, label]) => ({ value, label })),
        },
      },
    };
  } catch (error) {
    return text((error as Error).message, true);
  }
}
