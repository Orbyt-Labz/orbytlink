import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) }));
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DatabaseSync } from "node:sqlite";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import { grantCredits } from "../server/ai";
import { ensureCatalog, getItem, markupPercent, publicModels, setTaskDefault, syncVercel } from "../server/catalog";
import type { ServiceAdapters } from "../server/adapters";
import { inject } from "./inject";

let app: ReturnType<typeof createApp>["app"], store: Store, cookie: string, workspace: string;
let calls: { url: string; body: any; headers: Headers }[];
const api = (url: string, body?: unknown, method = body ? "POST" : "GET") => inject(app, { url, method, headers: { Cookie: cookie }, body });
const balance = async () => (await api("/api/ai")).data.balance as number;
const k = () => 1 + markupPercent() / 100;

// AI Gateway's model list, one or two of each media kind, priced the ways it prices them.
const MODELS = [
  { id: "openai/text-embedding-3-small", type: "embedding", pricing: { input: "0.00000002" } },
  { id: "bfl/flux-pro-1.1", type: "image", pricing: { image: "0.04" } },
  { id: "openai/gpt-image-2", type: "image", pricing: { input: "0.000005", output: "0.00003" } },
  { id: "bfl/flux-2-pro", type: "image", pricing: {} },
  { id: "openai/tts-1", type: "speech", pricing: { input: "0.000015", speech_input_character_cost: "0.000015" } },
  { id: "elevenlabs/music-v2", type: "speech", pricing: { speech_output_cost_per_second: "0.0025" } },
  { id: "openai/whisper-1", type: "transcription", pricing: { input: "0", transcription_duration_cost_per_second: "0.0001" } },
  { id: "voyage/rerank-2.5", type: "reranking", pricing: { input: "0.00000005" } },
  { id: "alibaba/wan-v2.6-t2v", type: "video", pricing: { video_duration_pricing: [{ resolution: "720p", cost_per_second: "0.1" }] } },
];

beforeEach(async () => {
  process.env.AI_GATEWAY_API_KEY = "vck_operator_key_123456";
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ url, body, headers: new Headers(init.headers) });
      if (url.endsWith("/v1/credits")) return Response.json({ balance: "100", total_used: "0" });
      if (url === "https://ai-gateway.vercel.sh/v1/embeddings") return Response.json({ data: [{ index: 1, embedding: [0.3, 0.4] }, { index: 0, embedding: [0.1, 0.2] }], usage: { prompt_tokens: 12, total_tokens: 12 } });
      if (url === "https://ai-gateway.vercel.sh/v1/images/generations")
        return Response.json(body.model === "openai/gpt-image-2" ? { data: [{ b64_json: "/9j/AAAA" }], usage: { input_tokens: 20, output_tokens: 4000 } } : { data: Array.from({ length: body.n }, () => ({ b64_json: "iVBORw0KGgo=" })) });
      if (url === "https://ai-gateway.vercel.sh/v4/ai/speech-model") return Response.json({ audio: "SUQzBAAA", warnings: [] });
      if (url === "https://ai-gateway.vercel.sh/v4/ai/transcription-model") return Response.json({ text: "hello there", segments: [], language: "en", durationInSeconds: 90, warnings: [] });
      if (url === "https://ai-gateway.vercel.sh/v2/rerank") return Response.json({ id: "r", results: [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.2 }], meta: { billed_units: { search_units: 1 } } });
      if (url === "https://ai-gateway.vercel.sh/v1/decisions") return Response.json({ answers: [{ type: "choice", name: "intent", choice: "buy", confidence: 0.8 }], usage: { input_tokens: 100, output_tokens: 5 } });
      if (url === "https://files.example/talk.mp3") return new Response(new Uint8Array(240_000), { headers: { "content-type": "audio/mpeg" } });
      return new Response("not found", { status: 404 });
    }),
  );
  store = new Store(":memory:");
  app = createApp(store, { test: vi.fn(), call: vi.fn() } as ServiceAdapters).app;
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "Alice", email: "alice@example.invalid", password: "Correct-horse-ship-2026" } });
  cookie = String(r.headers["set-cookie"]).split(";")[0];
  workspace = (await api("/api/state")).data.identity.workspace;
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.AI_GATEWAY_API_KEY;
});

async function agent() {
  const token = (await api("/api/tokens", { name: "Agent", expiresInDays: 7 })).data.token as string;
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

it("syncs each media kind with the unit it's billed in, and leaves the ones it can't count on the price list", () => {
  const out = syncVercel(store, MODELS as any, ["media"]);
  expect([...out.added, ...out.costChanged.map((c) => c.split(":")[0])]).toEqual(expect.arrayContaining(["openai/text-embedding-3-small", "bfl/flux-pro-1.1", "openai/gpt-image-2", "openai/tts-1", "openai/whisper-1", "voyage/rerank-2.5"]));
  expect(out.notListed.join(" ")).toMatch(/bfl\/flux-2-pro.*elevenlabs\/music-v2/);
  expect(getItem(store, "bfl/flux-pro-1.1")).toMatchObject({ kind: "listed", category: "Image generation", unit_in: null, unit_out: "image", list_out: 0.04 });
  expect(getItem(store, "openai/tts-1")).toMatchObject({ unit_in: "1M characters", list_in: 15 });
  expect(getItem(store, "openai/whisper-1")).toMatchObject({ unit_in: "minute", list_in: 0.006 });
  // Video has no REST endpoint to call: it stays on the price list.
  expect(publicModels(store).find((m) => m.id === "alibaba/wan-v2.6-t2v")?.task).toBeUndefined();
  const pub = publicModels(store);
  expect(pub.find((m) => m.id === "bfl/flux-pro-1.1")).toMatchObject({ task: "image", callable: false });
  expect(pub.find((m) => m.id === "openai/text-embedding-3-small")).toMatchObject({ task: "embed" });
});

it("lets agents call every media kind and a decision model, billing the units really used", async () => {
  syncVercel(store, MODELS as any, ["media"]);
  grantCredits(store, workspace, 10_000_000, "operator");
  const client = await agent();
  const names = (await client.listTools()).tools.map((t) => t.name);
  // One AI tool for every task.
  expect(names.filter((n) => n.startsWith("orbytlink__ai"))).toEqual(["orbytlink__ai_generate"]);
  const tool = (await client.listTools()).tools.find((t) => t.name === "orbytlink__ai_generate")!;
  expect((tool.inputSchema.properties as any).task.enum).toEqual(["text", "image", "speech", "transcribe", "embed", "rerank", "decide"]);
  expect(tool.description).toMatch(/image: generate images.*Default model: bfl\/flux-pro-1\.1/);
  const TASK: Record<string, string> = { orbytlink__ai_image: "image", orbytlink__ai_speech: "speech", orbytlink__ai_transcribe: "transcribe", orbytlink__ai_embed: "embed", orbytlink__ai_rerank: "rerank", orbytlink__ai_decide: "decide" };
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name: "orbytlink__ai_generate", arguments: { task: TASK[name], ...args } })) as any;
  let before = await balance();
  const spent = async () => {
    const now = await balance();
    const d = before - now;
    before = now;
    return d;
  };

  // Per image: two images at $0.04 each, plus markup.
  const img = await call("orbytlink__ai_image", { model: "bfl/flux-pro-1.1", prompt: "a red bicycle", n: 2 });
  expect(img.isError).toBeFalsy();
  expect(img.content.filter((c: any) => c.type === "image")).toEqual([{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }, { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }]);
  expect(calls.at(-1)!.body).toEqual({ model: "bfl/flux-pro-1.1", prompt: "a red bicycle", n: 2, response_format: "b64_json" });
  expect(Math.abs((await spent()) - 2 * 0.04 * k() * 1e6)).toBeLessThanOrEqual(1);

  // A token-priced image model is charged its reported tokens.
  const gpt = await call("orbytlink__ai_image", { model: "openai/gpt-image-2", prompt: "a logo" });
  expect(gpt.content[1]).toMatchObject({ type: "image", mimeType: "image/jpeg" });
  expect(Math.abs((await spent()) - (20 * 5 * k() + 4000 * 30 * k()))).toBeLessThanOrEqual(1);

  // Speech: per character, with AI Gateway's model headers.
  const tts = await call("orbytlink__ai_speech", { model: "openai/tts-1", text: "Hello world", voice: "alloy" });
  expect(tts.content[1]).toEqual({ type: "audio", data: "SUQzBAAA", mimeType: "audio/mpeg" });
  expect(calls.at(-1)!.headers.get("ai-model-id")).toBe("openai/tts-1");
  expect(calls.at(-1)!.headers.get("ai-speech-model-specification-version")).toBe("4");
  expect(calls.at(-1)!.body).toEqual({ text: "Hello world", voice: "alloy", outputFormat: "mp3" });
  expect(Math.abs((await spent()) - 11 * 15 * k())).toBeLessThanOrEqual(1);

  // Transcription from a link: 90 seconds at $0.006 a minute.
  const stt = await call("orbytlink__ai_transcribe", { model: "openai/whisper-1", audioUrl: "https://files.example/talk.mp3" });
  expect(stt.content[0].text).toMatch(/^hello there/);
  expect(calls.at(-1)!.body.mediaType).toBe("audio/mpeg");
  expect(calls.at(-1)!.body.audio.length).toBe(320_000);
  expect(Math.abs((await spent()) - 1.5 * 0.006 * k() * 1e6)).toBeLessThanOrEqual(1);
  // Private addresses are refused before anything is fetched or charged.
  const { lookup } = await import("node:dns/promises");
  vi.mocked(lookup).mockResolvedValueOnce([{ address: "10.0.0.5", family: 4 }] as any);
  expect((await call("orbytlink__ai_transcribe", { model: "openai/whisper-1", audioUrl: "https://intranet.example/a.mp3" })).isError).toBe(true);
  expect(await spent()).toBe(0);

  // Embeddings: the reported tokens, vectors in input order.
  const emb = JSON.parse((await call("orbytlink__ai_embed", { model: "openai/text-embedding-3-small", input: ["a", "b"] })).content[0].text);
  expect(emb).toMatchObject({ count: 2, dimensions: 2, tokens: 12, embeddings: [[0.1, 0.2], [0.3, 0.4]] });
  expect(Math.abs((await spent()) - 12 * 0.02 * k())).toBeLessThanOrEqual(1);

  // Reranking: no counts come back, so the estimate is the charge.
  const rr = JSON.parse((await call("orbytlink__ai_rerank", { model: "voyage/rerank-2.5", query: "pricing", documents: ["about us", "our prices"] })).content[0].text);
  expect(rr.results[0]).toMatchObject({ index: 1, score: 0.9, document: "our prices" });
  expect(await spent()).toBeGreaterThan(0);

  // A decision model, defaulting to the browser's list.
  const dec = JSON.parse((await call("orbytlink__ai_decide", { input: "I want to order 3 units", questions: [{ type: "choice", name: "intent", instructions: "What does the customer want?", choices: [{ value: "buy" }, { value: "support" }] }] })).content[0].text);
  expect(dec.answers.intent.choice).toBe("buy");
  expect(await spent()).toBeGreaterThan(0);

  // No model: the task's default (the cheapest, or the operator's choice).
  await call("orbytlink__ai_image", { prompt: "a cat" });
  expect(calls.at(-1)!.body.model).toBe("bfl/flux-pro-1.1");
  setTaskDefault(store, "image", ["openai/gpt-image-2"]);
  await call("orbytlink__ai_image", { prompt: "a cat" });
  expect(calls.at(-1)!.body.model).toBe("openai/gpt-image-2");
  await spent();

  // The wrong kind of model, or a model with no price, is refused for free.
  expect((await call("orbytlink__ai_image", { model: "openai/tts-1", prompt: "x" })).content[0].text).toMatch(/isn't a image generation model/);
  expect((await call("orbytlink__ai_image", { model: "bfl/flux-2-pro", prompt: "x" })).isError).toBe(true);
  expect(await spent()).toBe(0);
});

it("refuses a call the credit can't cover, and charges nothing when the provider fails", async () => {
  syncVercel(store, MODELS as any, ["media"]);
  grantCredits(store, workspace, 10_000, "operator"); // $0.01: less than one $0.042 image
  const client = await agent();
  const r: any = await client.callTool({ name: "orbytlink__ai_generate", arguments: { task: "image", model: "bfl/flux-pro-1.1", prompt: "x" } });
  expect(r.content[0].text).toMatch(/Not enough AI credit/);
  grantCredits(store, workspace, 1_000_000, "operator");
  vi.mocked(fetch).mockImplementationOnce(async () => Response.json({ error: { message: "content policy" } }, { status: 400 }));
  const before = await balance();
  const failed: any = await client.callTool({ name: "orbytlink__ai_generate", arguments: { task: "image", model: "bfl/flux-pro-1.1", prompt: "x" } });
  expect(failed.content[0].text).toMatch(/refused the request \(HTTP 400: content policy\)\. No credit was used/);
  expect(await balance()).toBe(before);
});

it("rebuilds an old routes table so the media protocols fit, keeping every row", () => {
  const db = new DatabaseSync(":memory:");
  const s = Object.assign(Object.create(Store.prototype), { db, transaction: (fn: () => unknown) => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } } }) as Store;
  db.exec(`CREATE TABLE records (workspace TEXT, kind TEXT, id TEXT, data TEXT NOT NULL, PRIMARY KEY(workspace,kind,id)); CREATE TABLE secrets (workspace TEXT, id TEXT, value TEXT, PRIMARY KEY(workspace,id));
    CREATE TABLE catalog_items (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('chat','decision','listed','service')), name TEXT NOT NULL, provider TEXT NOT NULL, category TEXT NOT NULL, context INTEGER, unit_in TEXT, unit_out TEXT, variable INTEGER NOT NULL DEFAULT 0, info_url TEXT, listed INTEGER NOT NULL DEFAULT 1, origin TEXT NOT NULL DEFAULT 'operator', updated_at TEXT NOT NULL);
    CREATE TABLE catalog_routes (id INTEGER PRIMARY KEY, item_id TEXT NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE, source TEXT NOT NULL, protocol TEXT NOT NULL CHECK (protocol IN ('openai-chat','openai-decisions','internal')), endpoint TEXT, ref TEXT NOT NULL, key_env TEXT, cost_in REAL, cost_out REAL, priority INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1, origin TEXT NOT NULL DEFAULT 'operator', updated_at TEXT NOT NULL, UNIQUE (item_id, source));
    INSERT INTO catalog_items(id,kind,name,provider,category,updated_at) VALUES('x/old','chat','Old','x','Text & reasoning','2026');
    INSERT INTO catalog_routes(item_id,source,protocol,ref,cost_in,priority,updated_at) VALUES('x/old','acme','openai-chat','old',1.5,3,'2026');`);
  ensureCatalog(s);
  expect(db.prepare("SELECT source, protocol, cost_in, priority, auth_header FROM catalog_routes WHERE item_id='x/old'").get()).toEqual({ source: "acme", protocol: "openai-chat", cost_in: 1.5, priority: 3, auth_header: null });
  db.prepare("INSERT INTO catalog_routes(item_id,source,protocol,ref,updated_at) VALUES('x/old','vercel2','openai-images','x','2026')").run();
});
