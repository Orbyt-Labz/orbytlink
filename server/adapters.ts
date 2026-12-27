import { Ajv, type ValidateFunction } from "ajv";
import { Ajv2019 } from "ajv/dist/2019.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { createHash } from "node:crypto";
import type { Row } from "./store.js";
// Every non-public range (RFC 6890 and successors). Only global unicast is reachable.
const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const)
  blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 127], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64],
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10],
  ["ff00::", 8],
] as const)
  blocked.addSubnet(net, prefix, "ipv6");
// Node's BlockList matches IPv4 rules against IPv4-mapped IPv6 and vice versa, so
// ::ffff:0:0/96 is handled by unwrapping the embedded address below instead.
export function isPublicAddress(address: string) {
  const family = isIP(address);
  if (!family) return false;
  // IPv4-mapped IPv6 hides an IPv4 destination; judge the embedded address.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return isPublicAddress(mapped[1]);
  return !blocked.check(address, family === 6 ? "ipv6" : "ipv4");
}
// OUTBOUND_HOSTS: exact hosts, "*.example.com" for subdomains, or "*" for any public host.
export function hostAllowed(hostname: string, list = process.env.OUTBOUND_HOSTS || "") {
  const host = hostname.toLowerCase();
  return list
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
    .some((rule) =>
      rule === "*" ||
      rule === host ||
      (rule.startsWith("*.") && host.endsWith(rule.slice(1)) && host.length > rule.length - 1),
    );
}
// `alsoAllowed`: hosts trusted by the server itself (a social platform's API), whatever OUTBOUND_HOSTS says.
export async function safeEndpoint(value: string, alsoAllowed: string[] = []) {
  const u = new URL(value);
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !(hostAllowed(u.hostname) || alsoAllowed.includes(u.hostname.toLowerCase()))
  )
    throw new Error(
      "Use an HTTPS endpoint without credentials or query parameters, on an OUTBOUND_HOSTS allowlisted host",
    );
  // An IP literal skips DNS; it must still be public.
  const literal = u.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(literal)
    ? [{ address: literal }]
    : await lookup(u.hostname, { all: true });
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address)))
    throw new Error("Private and reserved destinations are blocked");
  return u;
}
// Read at most `limit` bytes so an oversized upstream reply cannot exhaust memory.
export async function boundedText(r: Response, limit = 100000) {
  const reader = r.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error("Response too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
function headers(c: Row, secret?: string): Record<string, string> {
  const extra: Record<string, string> = { ...(c.headers || {}) };
  if (c.auth === "none" || !c.auth) return extra;
  if (!secret) throw new Error("Authentication credential is missing");
  if (c.auth === "api-key") return { ...extra, [c.authHeader || "X-API-Key"]: secret };
  if (c.auth === "basic")
    return {
      ...extra,
      Authorization: `Basic ${Buffer.from(secret, "utf8").toString("base64")}`,
    };
  return { ...extra, Authorization: `Bearer ${secret}` };
}
export type Protocol = "mcp" | "api";
export interface ServiceAdapters {
  test(c: Row, secret?: string): Promise<{ protocol: Protocol; tools: any[] }>;
  call(
    c: Row,
    tool: string,
    args: Record<string, unknown>,
    secret?: string,
    // OrbytLink's own server code (SEO) reads whole results; agents get them cut to RESULT_LIMIT.
    opts?: { resultLimit?: number },
  ): Promise<unknown>;
}
// Connecting and discovery are quick; a tool call may legitimately run much longer.
const CONNECT_TIMEOUT = 15000;
export const CALL_TIMEOUT = Number(process.env.TOOL_TIMEOUT_MS) || 120000;
// Results bigger than this are cut down to their text, not rejected.
export const RESULT_LIMIT = 100000;
// Opens an MCP session: Streamable HTTP first, then the older SSE transport some servers still use.
// Each request is limited to `timeout`; every URL must stay on the verified origin.
async function openMcp(c: Row, secret: string | undefined, timeout: number) {
  const endpoint = await safeEndpoint(c.endpoint);
  const auth = headers(c, secret);
  const guardedFetch = async (input: string | URL, init?: RequestInit) => {
    // SSE servers name their own message URL; keep it on the verified origin.
    if (new URL(String(input)).origin !== endpoint.origin)
      throw new Error("MCP server redirected to another origin");
    return fetch(input, {
      ...init,
      headers: (() => {
        const merged = new Headers(init?.headers);
        for (const [k, v] of Object.entries(auth)) merged.set(k, v);
        return merged;
      })(),
      redirect: "error",
      signal: AbortSignal.any([
        AbortSignal.timeout(timeout),
        ...(init?.signal ? [init.signal] : []),
      ]),
    });
  };
  const attempt = async (transport: "streamable" | "sse") => {
    const client = new Client({ name: "orbytlink", version: "0.1.0" });
    const t =
      transport === "streamable"
        ? new StreamableHTTPClientTransport(endpoint, { fetch: guardedFetch })
        : new SSEClientTransport(endpoint, { fetch: guardedFetch });
    await client.connect(t, { timeout: CONNECT_TIMEOUT });
    return client;
  };
  try {
    return await attempt("streamable");
  } catch (error) {
    // A server that rejects the credential speaks Streamable HTTP; retrying over SSE only hides that.
    if (error instanceof StreamableHTTPError && (error.code === 401 || error.code === 403))
      throw new Error(`Authorization ${error.code === 401 ? "required" : "denied"} by the server`);
    const client = await attempt("sse");
    sseClients.add(client);
    return client;
  }
}
// Legacy SSE sessions hang on one long-lived stream that the request timeout would cut, so
// they are never pooled: each call opens and closes its own.
const sseClients = new WeakSet<Client>();
const sseConnections = new Set<string>();
// A one-off session, for testing a connection and discovering its tools.
async function withMcp<T>(
  c: Row,
  secret: string | undefined,
  fn: (client: Client) => Promise<T>,
  timeout = CONNECT_TIMEOUT,
) {
  const client = await openMcp(c, secret, timeout);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

// Tool calls reuse one open session per connection, so a call costs one request instead of a
// fresh handshake. A session is keyed by everything that decides who we are to the server
// (endpoint, auth, headers, credential): change any of them and the next call starts a new one.
const POOL_IDLE_MS = Number(process.env.MCP_SESSION_IDLE_MS) || 5 * 60 * 1000;
const POOL_MAX = 100;
type Pooled = { key: string; client: Promise<Client>; lastUsed: number };
const pool = new Map<string, Pooled>();
const poolKey = (c: Row, secret?: string) =>
  createHash("sha256")
    .update(JSON.stringify([c.endpoint, c.auth, c.authHeader, c.headers || {}, secret || ""]))
    .digest("hex");
function dropSession(id: string, entry?: Pooled) {
  const current = pool.get(id);
  if (!current || (entry && current !== entry)) return;
  pool.delete(id);
  void current.client.then((client) => client.close()).catch(() => {});
}
// Close idle sessions; the timer never keeps the process alive.
setInterval(() => {
  const cutoff = Date.now() - POOL_IDLE_MS;
  for (const [id, entry] of pool) if (entry.lastUsed < cutoff) dropSession(id, entry);
}, Math.min(60_000, POOL_IDLE_MS)).unref();
export function closeMcpSessions() {
  for (const id of [...pool.keys()]) dropSession(id);
}
export const openMcpSessions = () => pool.size;
function session(c: Row, secret: string | undefined) {
  const key = poolKey(c, secret);
  const existing = pool.get(c.id);
  if (existing?.key === key) {
    existing.lastUsed = Date.now();
    return { entry: existing, reused: true };
  }
  if (existing) dropSession(c.id, existing);
  if (pool.size >= POOL_MAX) {
    const oldest = [...pool.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
    if (oldest) dropSession(oldest[0], oldest[1]);
  }
  const entry: Pooled = { key, client: openMcp(c, secret, CALL_TIMEOUT), lastUsed: Date.now() };
  pool.set(c.id, entry);
  // A session that fails to open, or that the server closes, is forgotten.
  entry.client.then(
    (client) => {
      client.onclose = () => {
        if (pool.get(c.id) === entry) pool.delete(c.id);
      };
    },
    () => {
      if (pool.get(c.id) === entry) pool.delete(c.id);
    },
  );
  return { entry, reused: false };
}
// Only a session the server says is gone is safe to retry: the request was never run.
// Anything else (timeouts, dropped connections) might have run, so it is never repeated.
function sessionExpired(error: unknown) {
  if (error instanceof StreamableHTTPError) return error.code === 404;
  return error instanceof Error && error.message === "Not connected";
}
async function withSession<T>(c: Row, secret: string | undefined, fn: (client: Client) => Promise<T>): Promise<T> {
  if (sseConnections.has(poolKey(c, secret))) return withMcp(c, secret, fn, CALL_TIMEOUT);
  const { entry, reused } = session(c, secret);
  try {
    const client = await entry.client;
    if (sseClients.has(client)) {
      if (sseConnections.size > 1000) sseConnections.clear();
      sseConnections.add(entry.key);
      dropSession(c.id, entry);
      return withMcp(c, secret, fn, CALL_TIMEOUT);
    }
    return await fn(client);
  } catch (error) {
    // A protocol-level error is an answer from a working session; keep it open.
    if (error instanceof McpError && error.code !== ErrorCode.ConnectionClosed && error.code !== ErrorCode.RequestTimeout) throw error;
    dropSession(c.id, entry);
    if (!reused || !sessionExpired(error)) throw error;
    const retry = session(c, secret);
    return fn(await retry.entry.client);
  }
}
async function mcpTools(c: Row, secret?: string) {
  return withMcp(c, secret, async (client) => {
    const tools: any[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools({ cursor }, { timeout: 10000 });
      tools.push(...page.tools);
      cursor = page.nextCursor;
      if (tools.length > 500 || JSON.stringify(tools).length > 1000000)
        throw new Error("Tool registry exceeds discovery limits");
    } while (cursor);
    return tools;
  });
}
// The endpoint itself is always callable as GET, even with no declared operations.
const endpointRead = {
  name: "GET",
  method: "GET",
  path: "",
  description: "Read the endpoint",
};
export function apiOperations(c: Row): (ApiOperation & { description?: string })[] {
  const declared = (c.operations || []) as ApiOperation[];
  return declared.some((o) => o.name === "GET")
    ? declared
    : [endpointRead, ...declared];
}
type ApiOperation = { name: string; method: string; path?: string };
async function apiRequest(
  c: Row,
  operation: ApiOperation,
  args: Record<string, unknown>,
  secret?: string,
) {
  const base = await safeEndpoint(c.endpoint);
  const rest = { ...args };
  const path = String(operation.path || "").replace(
    /\{([A-Za-z0-9_]+)\}/g,
    (_m, key: string) => {
      if (!(key in rest)) throw new Error(`Missing path input: ${key}`);
      const v = encodeURIComponent(String(rest[key]));
      delete rest[key];
      return v;
    },
  );
  const url = new URL(base.href.replace(/\/$/, "") + path);
  if (
    url.origin !== base.origin ||
    !url.pathname.startsWith(base.pathname.replace(/\/$/, ""))
  )
    throw new Error("Operation path leaves the endpoint");
  const bodyless = operation.method === "GET" || operation.method === "DELETE";
  if (bodyless)
    for (const [k, v] of Object.entries(rest))
      if (v !== undefined && v !== null)
        url.searchParams.set(
          k,
          typeof v === "object" ? JSON.stringify(v) : String(v),
        );
  const r = await fetch(url, {
    method: operation.method,
    headers: {
      Accept: "application/json, text/plain;q=0.9, */*;q=0.5",
      ...(bodyless ? {} : { "Content-Type": "application/json" }),
      ...headers(c, secret),
    },
    body: bodyless ? undefined : JSON.stringify(rest),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  const text = await boundedText(r);
  if (!r.ok) throw new Error(`API request failed with status ${r.status}`);
  if (r.headers.get("content-type")?.includes("json"))
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  return text;
}
async function apiProbe(c: Row, secret?: string) {
  const url = await safeEndpoint(c.endpoint);
  const r = await fetch(url, {
    method: "GET",
    headers: headers(c, secret),
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  await r.body?.cancel();
  if (!r.ok) throw new Error("API verification failed");
  return apiOperations(c).map((o) => ({
    name: o.name,
    description: [`${o.method} ${o.path || "/"}`, o.description]
      .filter(Boolean)
      .join(" · "),
    inputSchema: { type: "object" },
  }));
}
// Upstream schemas declare their own JSON Schema draft (zod 4 and the MCP SDK emit 2020-12),
// so each is checked by a validator for that draft. A schema no draft can compile is left to
// the upstream server to enforce: the gateway's check is a courtesy, never a reason to fail.
const ajvOptions = { strict: false, allErrors: false, validateFormats: false } as const;
const validators = {
  "2020-12": new Ajv2020(ajvOptions),
  "2019-09": new Ajv2019(ajvOptions),
  "draft-07": new Ajv(ajvOptions),
};
const compiled = new Map<string, ValidateFunction | null>();
export function inputValidator(schema: unknown): (args: unknown) => boolean {
  const s = schema && typeof schema === "object" ? (schema as Record<string, unknown>) : { type: "object" };
  const key = JSON.stringify(s);
  if (!compiled.has(key)) {
    const declared = String(s.$schema || "");
    const draft = declared.includes("2020-12") ? "2020-12" : declared.includes("2019-09") ? "2019-09" : "draft-07";
    // Older or unknown drafts are read as draft-07, the closest Ajv knows.
    const { $schema: _ignored, ...body } = s;
    let fn: ValidateFunction | null = null;
    try {
      fn = validators[draft].compile(draft === "draft-07" ? body : s);
    } catch (error) {
      console.warn(`Skipping gateway-side input check for an uncompilable tool schema: ${String((error as Error).message).slice(0, 200)}`);
    }
    if (compiled.size >= 2000) compiled.clear();
    compiled.set(key, fn);
  }
  const fn = compiled.get(key);
  return fn ? (args) => fn(args) as boolean : () => true;
}
// Which input is wrong and why, so the agent can correct its call. Names fields, never values.
export function inputProblem(schema: unknown, args: unknown): string | null {
  const check = inputValidator(schema) as ((a: unknown) => boolean) & { errors?: unknown };
  if (check(args)) return null;
  const fn = compiled.get(JSON.stringify(schema && typeof schema === "object" ? schema : { type: "object" }));
  const e = fn?.errors?.[0];
  if (!e) return "invalid input";
  const where = e.instancePath ? e.instancePath.slice(1).replace(/\//g, ".") : "input";
  const extra = e.keyword === "additionalProperties" ? ` (${String((e.params as any).additionalProperty).slice(0, 64)})`
    : e.keyword === "enum" ? ` (${((e.params as any).allowedValues || []).slice(0, 10).join(", ")})` : "";
  return `${where} ${e.message || "is invalid"}${extra}`.slice(0, 300);
}
export const adapters: ServiceAdapters = {
  async test(c, secret) {
    if (!c.endpoint) throw new Error("Endpoint is not configured");
    if (c.kind === "api")
      return { protocol: "api", tools: await apiProbe(c, secret) };
    if (c.kind === "mcp")
      return { protocol: "mcp", tools: await mcpTools(c, secret) };
    // Auto-detect: speak MCP if the server does, otherwise treat it as an HTTP API.
    try {
      return { protocol: "mcp", tools: await mcpTools(c, secret) };
    } catch {
      return { protocol: "api", tools: await apiProbe(c, secret) };
    }
  },
  async call(c, tool, args, secret, opts) {
    if ((c.protocol || c.kind) === "api") {
      const operation = apiOperations(c).find((o) => o.name === tool);
      if (!operation) throw new Error("Operation is not declared");
      return apiRequest(c, operation, args, secret);
    }
    const definition = c.tools.find((t: any) => t.name === tool);
    if (!definition) throw new Error("Tool is not registered");
    const problem = inputProblem(definition.inputSchema, args);
    if (problem) throw new Error(`Tool inputs do not match its discovered schema: ${problem}`);
    // Re-check the destination every call: DNS can change while a session stays open.
    await safeEndpoint(c.endpoint);
    return withSession(c, secret, async (client) => {
      const result = await client.callTool(
        { name: tool, arguments: args },
        undefined,
        { timeout: CALL_TIMEOUT },
      );
      // A tool-level error is a normal result; the client decides what to do with it.
      return truncateResult(result, opts?.resultLimit);
    });
  },
};
// An oversized result keeps its text, cut to the limit with a note, so the agent can narrow its query.
export function truncateResult(result: any, limit = RESULT_LIMIT) {
  const size = JSON.stringify(result).length;
  if (size <= limit) return result;
  const text = (Array.isArray(result?.content) ? result.content : [])
    .filter((c: any) => c?.type === "text")
    .map((c: any) => c.text)
    .join("\n");
  const body = (text || JSON.stringify(result.structuredContent ?? result)).slice(0, limit - 300);
  return {
    content: [
      {
        type: "text",
        text: `${body}\n\n[Truncated by OrbytLink: the full result was ${Math.round(size / 1000)} KB. Ask for less, e.g. a narrower search or fewer items.]`,
      },
    ],
    ...(result?.isError ? { isError: true } : {}),
  };
}
