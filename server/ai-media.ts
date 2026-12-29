import { isIP } from "node:net";
import { lookup } from "node:dns/promises";
import { z } from "zod";
import type { Store } from "./store.js";
import type { Identity } from "./schema.js";
import { callableRoutes, getItem, listOf, DECISION_LIST, MEDIA, mediaKindOf, mediaModels, priceOf, textModels, unitScale, type Item, type MediaKind } from "./catalog.js";
import { AI_TOOL, aiSummary, callRoutes, costOf, decide, fail, generate, hold, routesFor, settle, usd, type LiveRoute, type Via } from "./ai.js";
import { recordCall } from "./ledger.js";
import { plan } from "./routing.js";
import { isPublicAddress } from "./adapters.js";

// Every model kind beyond chat, called the same way: the price from the catalog, credit held for the
// worst case, each provider tried in turn (routing.ts), then the charge settled to what was really
// used (the provider's own counts where it gives them, otherwise the hold stands, so usage is never
// undercounted). Each kind has one tool; it is listed only while one of its models can be called.

type Counted = { unitsIn: number; unitsOut: number; exact: boolean };
type Paid<T> = T & { model: string; costMicro: number };

// Micro-USD for these units at this item's price.
const microFor = (item: Item, price: { input: number | null; output: number | null }, units: { unitsIn: number; unitsOut: number }) =>
  Math.ceil(units.unitsIn * (price.input ?? 0) * unitScale(item.unit_in) + units.unitsOut * (price.output ?? 0) * unitScale(item.unit_out));

async function paid<T>(
  store: Store,
  identity: Identity,
  via: Via,
  kind: MediaKind,
  model: string,
  estimate: { unitsIn: number; unitsOut: number },
  call: { body: (ref: string) => unknown; headers?: (ref: string) => Record<string, string>; timeout: number },
  read: (body: any) => { result: T } & Counted,
): Promise<Paid<T>> {
  const w = identity.workspace;
  const item = getItem(store, model);
  if (!item || mediaKindOf(item) !== kind) throw fail(`"${model.slice(0, 120)}" isn't a ${MEDIA[kind].category.toLowerCase()} model OrbytLink can call. Pick one from Catalog → AI models.`, 400);
  const price = priceOf(store, item.id);
  const scaled = (u: { unitsIn: number; unitsOut: number }) => ({ inTokens: u.unitsIn * unitScale(item.unit_in), outTokens: u.unitsOut * unitScale(item.unit_out) });
  const routes = routesFor(store, item.id, item.name, MEDIA[kind].protocol, scaled(estimate));
  const held = Math.max(1, microFor(item, price, estimate));
  const reserved = hold(store, w, held);
  let charged = 0;
  let paid: number | undefined;
  let served: LiveRoute | undefined;
  const note = (f: { route: LiveRoute; latencyMs: number; note: string }) =>
    recordCall(store, { workspace: w, user: identity.user, via, item: item.id, kind, source: f.route.source, ref: f.route.ref, status: "failed", chargedMicro: 0, latencyMs: f.latencyMs, note: f.note });
  try {
    const { r, route, latencyMs, failed } = await callRoutes(routes, call.body, call.timeout, call.headers);
    served = route;
    failed.forEach(note);
    const body: any = await r.json().catch(() => null);
    if (!r.ok) {
      const why = typeof body?.error?.message === "string" ? `: ${body.error.message.replace(/\s+/g, " ").slice(0, 200)}` : typeof body?.message === "string" ? `: ${body.message.slice(0, 200)}` : "";
      throw fail(`The model provider refused the request (HTTP ${r.status}${why}). No credit was used.`, 502);
    }
    const out = read(body);
    const used = { unitsIn: out.unitsIn, unitsOut: out.unitsOut };
    charged = out.exact ? Math.max(1, microFor(item, price, used)) : held;
    const s = scaled(used);
    paid = recordCall(store, { workspace: w, user: identity.user, via, item: item.id, kind, source: route.source, ref: route.ref, status: "ok", unitsIn: used.unitsIn, unitsOut: used.unitsOut, ...costOf(body, route, s.inTokens, s.outTokens), chargedMicro: charged, latencyMs });
    return { ...out.result, model: item.id, costMicro: charged };
  } catch (error) {
    const e = error as any;
    const attempts: { route: LiveRoute; latencyMs: number; note: string }[] = Array.isArray(e?.failed) ? e.failed : [];
    if (attempts.length) attempts.forEach(note);
    else recordCall(store, { workspace: w, user: identity.user, via, item: item.id, kind, source: served?.source, ref: served?.ref, status: "failed", chargedMicro: 0, note: e?.safe ? e.message : e?.name || "error" });
    if (e?.safe) throw e;
    throw fail(e?.name === "TimeoutError" ? "The model took too long. No credit was used." : "The model could not be reached. No credit was used.", 502);
  } finally {
    settle(store, reserved, charged, paid);
  }
}

// About 3 characters a token: deliberately high, as for text models.
const tokensOf = (...texts: string[]) => Math.ceil(texts.reduce((n, t) => n + t.length, 0) / 3) + 8;
const vercelHeaders = (spec: "speech" | "transcription") => (ref: string) => ({ "ai-gateway-protocol-version": "0.0.1", [`ai-${spec}-model-specification-version`]: "4", "ai-model-id": ref });
const mimeOfBase64 = (b64: string) =>
  b64.startsWith("iVBOR") ? "image/png" : b64.startsWith("/9j/") ? "image/jpeg" : b64.startsWith("UklGR") ? "image/webp" : b64.startsWith("R0lGOD") ? "image/gif" : "image/png";

// ── Embeddings ───────────────────────────────────────────────────────────────
const embedSchema = z.object({
  model: z.string().min(3).max(120),
  input: z.union([z.string().min(1).max(32_000), z.array(z.string().min(1).max(32_000)).min(1).max(100)]),
  dimensions: z.number().int().min(1).max(8192).optional(),
});
export async function embed(store: Store, identity: Identity, input: unknown, via: Via = "agent") {
  const req = embedSchema.parse(input);
  const texts = Array.isArray(req.input) ? req.input : [req.input];
  return paid(store, identity, via, "embedding", req.model, { unitsIn: tokensOf(...texts), unitsOut: 0 }, { body: (ref) => ({ model: ref, input: req.input, ...(req.dimensions ? { dimensions: req.dimensions } : {}) }), timeout: 60_000 }, (body) => {
    const data = Array.isArray(body?.data) ? body.data : [];
    if (!data.length) throw fail("The model returned no embeddings. No credit was used.", 502);
    const tokens = Number(body?.usage?.prompt_tokens ?? body?.usage?.total_tokens);
    return { result: { embeddings: data.sort((a: any, b: any) => (a.index ?? 0) - (b.index ?? 0)).map((d: any) => d.embedding), tokens: Number.isFinite(tokens) ? tokens : null }, unitsIn: Number.isFinite(tokens) ? tokens : 0, unitsOut: 0, exact: Number.isFinite(tokens) };
  });
}

// ── Images ───────────────────────────────────────────────────────────────────
const imageSchema = z.object({ model: z.string().min(3).max(120), prompt: z.string().min(1).max(4000), n: z.number().int().min(1).max(4).default(1) });
// A token-priced image model reports tokens when it can; the hold assumes a large, high-quality image.
const IMAGE_OUT_TOKENS = 8000;
export async function image(store: Store, identity: Identity, input: unknown, via: Via = "agent") {
  const req = imageSchema.parse(input);
  const item = getItem(store, req.model);
  const perImage = item?.unit_out === "image";
  const estimate = perImage ? { unitsIn: 0, unitsOut: req.n } : { unitsIn: tokensOf(req.prompt), unitsOut: IMAGE_OUT_TOKENS * req.n };
  return paid(store, identity, via, "image", req.model, estimate, { body: (ref) => ({ model: ref, prompt: req.prompt, n: req.n, response_format: "b64_json" }), timeout: 180_000 }, (body) => {
    const data: any[] = Array.isArray(body?.data) ? body.data : [];
    const images = data.filter((d) => typeof d?.b64_json === "string").map((d) => ({ data: d.b64_json as string, mimeType: mimeOfBase64(d.b64_json) }));
    const links = data.filter((d) => typeof d?.url === "string").map((d) => String(d.url));
    if (!images.length && !links.length) throw fail("The model returned no image. No credit was used.", 502);
    if (perImage) return { result: { images, links }, unitsIn: 0, unitsOut: images.length + links.length, exact: true };
    const u = body?.usage || {};
    const tin = Number(u.input_tokens ?? u.prompt_tokens),
      tout = Number(u.output_tokens ?? u.completion_tokens);
    const exact = Number.isFinite(tin) && Number.isFinite(tout);
    return { result: { images, links }, unitsIn: exact ? tin : estimate.unitsIn, unitsOut: exact ? tout : estimate.unitsOut, exact };
  });
}

// ── Speech ───────────────────────────────────────────────────────────────────
const speechSchema = z.object({ model: z.string().min(3).max(120), text: z.string().min(1).max(5000), voice: z.string().max(80).optional(), format: z.enum(["mp3", "wav", "opus", "aac", "flac", "pcm"]).default("mp3") });
const AUDIO_MIME: Record<string, string> = { mp3: "audio/mpeg", wav: "audio/wav", opus: "audio/ogg", aac: "audio/aac", flac: "audio/flac", pcm: "audio/pcm" };
export async function speech(store: Store, identity: Identity, input: unknown, via: Via = "agent") {
  const req = speechSchema.parse(input);
  const chars = req.text.length;
  return paid(
    store,
    identity,
    via,
    "speech",
    req.model,
    { unitsIn: chars, unitsOut: 0 },
    { body: () => ({ text: req.text, ...(req.voice ? { voice: req.voice } : {}), outputFormat: req.format }), headers: vercelHeaders("speech"), timeout: 120_000 },
    (body) => {
      if (typeof body?.audio !== "string" || !body.audio) throw fail("The model returned no audio. No credit was used.", 502);
      return { result: { audio: body.audio as string, mimeType: AUDIO_MIME[req.format] }, unitsIn: chars, unitsOut: 0, exact: true };
    },
  );
}

// ── Transcription ────────────────────────────────────────────────────────────
const MAX_AUDIO = 25 * 1024 * 1024;
const transcribeSchema = z
  .object({ model: z.string().min(3).max(120), audioUrl: z.string().url().max(2000).optional(), audioBase64: z.string().max(Math.ceil((MAX_AUDIO * 4) / 3)).optional(), mediaType: z.string().max(60).optional() })
  .refine((v) => !!v.audioUrl !== !!v.audioBase64, "Give either audioUrl or audioBase64");
// Audio from a public HTTPS address only, at most 25 MB.
async function fetchAudio(url: string) {
  const u = new URL(url);
  if (u.protocol !== "https:" || u.username || u.password) throw fail("audioUrl must be an https link without a username or password.", 400);
  const literal = u.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(literal) ? [{ address: literal }] : await lookup(u.hostname, { all: true }).catch(() => []);
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) throw fail("That address can't be reached from OrbytLink.", 400);
  const r = await fetch(u, { redirect: "error", signal: AbortSignal.timeout(30_000) }).catch(() => undefined);
  if (!r?.ok) throw fail(`The audio could not be downloaded${r ? ` (HTTP ${r.status})` : ""}.`, 400);
  if (Number(r.headers.get("content-length") || 0) > MAX_AUDIO) throw fail("The audio is larger than 25 MB.", 400);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_AUDIO) throw fail("The audio is larger than 25 MB.", 400);
  return { data: buf, mediaType: (r.headers.get("content-type") || "").split(";")[0].trim() };
}
const EXT_MIME: Record<string, string> = { mp3: "audio/mpeg", m4a: "audio/mp4", mp4: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", webm: "audio/webm", flac: "audio/flac", aac: "audio/aac" };
export async function transcribe(store: Store, identity: Identity, input: unknown, via: Via = "agent") {
  const req = transcribeSchema.parse(input);
  const audio = req.audioUrl ? await fetchAudio(req.audioUrl) : { data: Buffer.from(req.audioBase64!, "base64"), mediaType: "" };
  if (!audio.data.length) throw fail("The audio is empty.", 400);
  const ext = req.audioUrl ? new URL(req.audioUrl).pathname.split(".").pop()?.toLowerCase() || "" : "";
  const mediaType = req.mediaType || (audio.mediaType.startsWith("audio/") || audio.mediaType.startsWith("video/") ? audio.mediaType : EXT_MIME[ext] || "audio/mpeg");
  // The hold assumes very compressed audio (16 kbit/s), so a long file is never under-held.
  const heldMinutes = Math.max(1, audio.data.length / 2000 / 60);
  const b64 = audio.data.toString("base64");
  return paid(store, identity, via, "transcription", req.model, { unitsIn: heldMinutes, unitsOut: 0 }, { body: () => ({ audio: b64, mediaType }), headers: vercelHeaders("transcription"), timeout: 300_000 }, (body) => {
    if (typeof body?.text !== "string") throw fail("The model returned no transcript. No credit was used.", 502);
    const seconds = Number(body.durationInSeconds);
    const exact = Number.isFinite(seconds) && seconds > 0;
    return { result: { text: body.text as string, language: typeof body.language === "string" ? body.language : null, seconds: exact ? seconds : null }, unitsIn: exact ? seconds / 60 : heldMinutes, unitsOut: 0, exact };
  });
}

// ── Reranking ────────────────────────────────────────────────────────────────
const rerankSchema = z.object({ model: z.string().min(3).max(120), query: z.string().min(1).max(4000), documents: z.array(z.string().min(1).max(20_000)).min(1).max(1000), topN: z.number().int().min(1).max(1000).optional() });
export async function rerank(store: Store, identity: Identity, input: unknown, via: Via = "agent") {
  const req = rerankSchema.parse(input);
  // Each document is read together with the query; the provider returns no token count.
  const tokens = req.documents.reduce((n, d) => n + tokensOf(req.query, d), 0);
  return paid(store, identity, via, "reranking", req.model, { unitsIn: tokens, unitsOut: 0 }, { body: (ref) => ({ model: ref, query: req.query, documents: req.documents, ...(req.topN ? { top_n: req.topN } : {}) }), timeout: 60_000 }, (body) => {
    const results: any[] = Array.isArray(body?.results) ? body.results : [];
    return { result: { results: results.map((x) => ({ index: Number(x.index), score: Number(x.relevance_score), document: req.documents[Number(x.index)]?.slice(0, 300) })) }, unitsIn: tokens, unitsOut: 0, exact: false };
  });
}

// ── The one AI tool ──────────────────────────────────────────────────────────
// orbytlink__ai_generate does every task: the agent says what it wants done and, if it cares, which
// model. Without a model the operator's default for the task is used (npm run account -- catalog
// default image bfl/flux-pro-1.1, kept as the catalog list "ai-default-<task>"),
// else a sensible one: for text Gemini Flash Lite when it can be called, for the rest the cheapest.
export const AI_TASKS = ["text", "image", "speech", "transcribe", "embed", "rerank", "decide"] as const;
export type AiTask = (typeof AI_TASKS)[number];
const KIND_OF: Record<Exclude<AiTask, "text" | "decide">, MediaKind> = { image: "image", speech: "speech", transcribe: "transcription", embed: "embedding", rerank: "reranking" };
const TEXT_DEFAULT = "google/gemini-2.5-flash-lite";
const callable = (store: Store, id: string) => callableRoutes(store, id).length > 0;

// The models that can do a task now, cheapest first.
function modelsFor(store: Store, task: AiTask): Item[] {
  if (task === "text") return textModels(store);
  if (task === "decide") return listOf(store, DECISION_LIST).map((id) => getItem(store, id)).filter((i): i is Item => !!i && i.kind === "decision" && callable(store, i.id));
  return mediaModels(store, KIND_OF[task]).map((m) => m.item);
}
// A model some provider can take right now: key set, credit left there, not resting (routing.ts).
const readyNow = (store: Store, id: string) => plan(store, id).ranked.length > 0;
// The default for a task: the operator's choice, then Gemini Flash Lite for text, then the cheapest,
// each only if a provider can take it right now (so a provider out of credit doesn't block the task
// while another model would work).
export function defaultModel(store: Store, task: AiTask): string | undefined {
  const all = modelsFor(store, task);
  const ids = new Set(all.map((m) => m.id));
  const order = [...listOf(store, `ai-default-${task}`).filter((id) => ids.has(id)), ...(task === "text" && ids.has(TEXT_DEFAULT) ? [TEXT_DEFAULT] : []), ...all.map((m) => m.id)];
  return [...new Set(order)].find((id) => readyNow(store, id));
}

const TASK_HELP: Record<AiTask, string> = {
  text: "text: write or answer (prompt or messages; system, maxTokens, temperature, json)",
  image: "image: generate images (prompt; n up to 4); the images come back in the result",
  speech: "speech: text to spoken audio (text up to 5,000 characters; voice, format); the audio comes back in the result",
  transcribe: "transcribe: speech to text (audioUrl, a public https link, or audioBase64 with mediaType; up to 25 MB)",
  embed: "embed: embedding vectors (input: a text or up to 100 texts; dimensions)",
  rerank: "rerank: order documents by relevance to a query (query, documents up to 1,000, topN)",
  decide: "decide: typed answers about an input (input, questions: choice among values, or a yes/no predicate)",
};

export function aiTool(store: Store, w: string) {
  if (!aiSummary(store, w).enabled) return undefined;
  const tasks = AI_TASKS.filter((t) => defaultModel(store, t));
  if (!tasks.length) return undefined;
  const lines = tasks.map((t) => `- ${TASK_HELP[t]}. Default model: ${defaultModel(store, t)}.`).join("\n");
  return {
    name: AI_TOOL,
    title: "Use an AI model",
    description: `Use an AI model for a task. Set task (default text) and the inputs it takes; model is optional: leave it out for the default, or give any model ID from OrbytLink → Catalog → AI models to call that one. Charged to this workspace's AI credit at the listed price; failed calls are free.\n${lines}`.slice(0, 4000),
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", enum: tasks, description: "What to do (default text)" },
        model: { type: "string", description: "Optional model ID; the task's default when left out" },
        prompt: { type: "string", description: "text: the user message. image: what to draw" },
        system: { type: "string", description: "text: optional system instructions" },
        messages: { type: "array", description: "text: instead of prompt, [{role, content}]", items: { type: "object" } },
        maxTokens: { type: "integer", description: "text: most tokens to generate (default 1024, at most 16000)" },
        temperature: { type: "number" },
        json: { type: "boolean", description: "text: ask for a JSON object reply" },
        n: { type: "integer", minimum: 1, maximum: 4, description: "image: how many (default 1)" },
        text: { type: "string", description: "speech: the words to say" },
        voice: { type: "string", description: "speech: a voice the model supports, e.g. alloy" },
        format: { type: "string", enum: ["mp3", "wav", "opus", "aac", "flac", "pcm"], description: "speech: default mp3" },
        audioUrl: { type: "string", description: "transcribe: public https link to the audio" },
        audioBase64: { type: "string", description: "transcribe: the audio itself, base64" },
        mediaType: { type: "string", description: "transcribe: e.g. audio/mpeg" },
        input: { description: "embed: a text or an array of texts. decide: what to decide about" },
        dimensions: { type: "integer", description: "embed: optional vector size" },
        query: { type: "string", description: "rerank: the query" },
        documents: { type: "array", items: { type: "string" }, description: "rerank: the documents" },
        topN: { type: "integer", description: "rerank: only the best N" },
        questions: {
          type: "array",
          description: "decide: 1-10 questions, each {type: choice|predicate, name, instructions, choices: [{value, description}] for choice}",
          items: { type: "object" },
        },
      },
    },
    annotations: { openWorldHint: true },
  };
}

const decideSchema = z.object({
  input: z.string().min(1).max(100_000),
  questions: z
    .array(
      z.discriminatedUnion("type", [
        z.object({ type: z.literal("choice"), name: z.string().min(1).max(60), instructions: z.string().min(1).max(2000), choices: z.array(z.object({ value: z.string().min(1).max(200), description: z.string().max(500).optional() })).min(2).max(50) }),
        z.object({ type: z.literal("predicate"), name: z.string().min(1).max(60), instructions: z.string().min(1).max(2000) }),
      ]),
    )
    .min(1)
    .max(10),
});

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError: true } : {}) });
const cost = (micro: number) => `$${usd(micro).toFixed(micro < 10_000 ? 6 : 4)}`;

export async function callAiTool(store: Store, identity: Identity, args: Record<string, unknown>) {
  const task = (args.task ?? "text") as AiTask;
  try {
    if (!AI_TASKS.includes(task)) return text(`task must be one of: ${AI_TASKS.join(", ")}.`, true);
    const model = typeof args.model === "string" && args.model.trim() ? args.model.trim() : defaultModel(store, task);
    if (!model) return text(`No model can do "${task}" on this server right now.`, true);
    const { task: _t, ...rest } = args;
    const a = { ...rest, model };
    if (task === "text") {
      const r = await generate(store, identity, a, "agent");
      store.audit(identity.workspace, identity.user, "ai.generate", `${r.model} · $${usd(r.costMicro).toFixed(6)}`);
      return text(r.text);
    }
    if (task === "image") {
      const r = await image(store, identity, a);
      return {
        content: [
          { type: "text" as const, text: `${r.images.length + r.links.length} image(s) from ${r.model}. Cost ${cost(r.costMicro)}.${r.links.length ? `\n${r.links.join("\n")}` : ""}` },
          ...r.images.map((i) => ({ type: "image" as const, data: i.data, mimeType: i.mimeType })),
        ],
      };
    }
    if (task === "speech") {
      const r = await speech(store, identity, a);
      return { content: [{ type: "text" as const, text: `Audio from ${r.model} (${r.mimeType}). Cost ${cost(r.costMicro)}.` }, { type: "audio" as const, data: r.audio, mimeType: r.mimeType }] };
    }
    if (task === "transcribe") {
      const r = await transcribe(store, identity, a);
      return text(`${r.text}\n\n(${r.model}${r.seconds ? `, ${Math.round(r.seconds)} s of audio` : ""}${r.language ? `, ${r.language}` : ""}. Cost ${cost(r.costMicro)}.)`);
    }
    if (task === "embed") {
      const r = await embed(store, identity, a);
      return text(JSON.stringify({ model: r.model, count: r.embeddings.length, dimensions: r.embeddings[0]?.length ?? 0, tokens: r.tokens, costUsd: usd(r.costMicro), embeddings: r.embeddings }));
    }
    if (task === "rerank") {
      const r = await rerank(store, identity, a);
      return text(JSON.stringify({ model: r.model, costUsd: usd(r.costMicro), results: r.results }, null, 1));
    }
    const req = decideSchema.parse(args);
    if (getItem(store, model)?.kind !== "decision") return text(`"${model.slice(0, 120)}" isn't a decision model. Pick one from Catalog → AI models (category Decision).`, true);
    const r = await decide(store, identity, { model, input: req.input, questions: req.questions }, "agent");
    return text(JSON.stringify({ model: r.model, answers: r.answers, costUsd: usd(r.costMicro) }, null, 1));
  } catch (error) {
    const issues = (error as any)?.issues as { path: (string | number)[]; message: string }[] | undefined;
    return text(issues ? issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") : (error as Error).message, true);
  }
}
