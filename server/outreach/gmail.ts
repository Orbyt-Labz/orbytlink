// Gmail for outreach: send an email (in its thread for follow-ups), and find replies and bounces.
// Uses the workspace's connected Gmail accounts (social.ts keeps their tokens fresh).
import { randomBytes } from "node:crypto";
import type { Store } from "../store.js";
import { freshChannel, providerById, send } from "../social.js";

const BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
const gmail = () => providerById("gmail")!;
let fetcher: typeof call | null = null;
// Tests replace Gmail with a stand-in.
export const setGmail = (f: typeof call | null) => void (fetcher = f);

async function call(store: Store, w: string, apiId: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<{ ok: boolean; status: number; json: any }> {
  const api = store.get(w, "apis", apiId);
  await freshChannel(store, w, api);
  const token = store.secret(w, apiId);
  if (!token) throw Object.assign(new Error("This mailbox needs to be connected again."), { status: 409 });
  return send(gmail(), `${BASE}${path}`, {
    method: init.method || "GET",
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
}
const gcall = (...a: Parameters<typeof call>) => (fetcher ?? call)(...a);
const why = (r: { status: number; json: any }) => `Gmail answered HTTP ${r.status}${r.json?.error?.message ? `: ${String(r.json.error.message).slice(0, 200)}` : ""}`;

// RFC 2047 for non-ASCII header text, RFC 5322 header-safe otherwise.
const header = (v: string) => {
  const clean = v.replace(/[\r\n]+/g, " ").trim();
  return /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
};
const addr = (name: string, email: string) => (name ? `${header(name.replace(/["\\]/g, ""))} <${email}>` : email);
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");

export type Outgoing = {
  from: string;
  fromName?: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  threadId?: string | null;
  inReplyTo?: string | null;
  unsubscribeUrl?: string;
};
export function mime(m: Outgoing) {
  const boundary = `ol_${randomBytes(12).toString("hex")}`;
  const lines = [
    `From: ${addr(m.fromName || "", m.from)}`,
    `To: ${m.to}`,
    `Subject: ${header(m.subject)}`,
    "MIME-Version: 1.0",
    ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`, `References: ${m.inReplyTo}`] : []),
    ...(m.unsubscribeUrl ? [`List-Unsubscribe: <${m.unsubscribeUrl}>`, "List-Unsubscribe-Post: List-Unsubscribe=One-Click"] : []),
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(m.text),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64(m.html),
    `--${boundary}--`,
    "",
  ];
  return lines.join("\r\n");
}

// Sends; returns Gmail's ids and the Message-ID header, for the next email in the thread.
export async function sendMail(store: Store, w: string, apiId: string, m: Outgoing) {
  const raw = Buffer.from(mime(m), "utf8").toString("base64url");
  const r = await gcall(store, w, apiId, "/messages/send", { method: "POST", body: { raw, ...(m.threadId ? { threadId: m.threadId } : {}) } });
  if (!r.ok) throw Object.assign(new Error(why(r)), { status: r.status });
  const id = String(r.json?.id || ""), threadId = String(r.json?.threadId || "");
  let messageId: string | null = null;
  try {
    const meta = await gcall(store, w, apiId, `/messages/${id}?format=metadata&metadataHeaders=Message-ID`);
    messageId = headerOf(meta.json, "Message-ID") || null;
  } catch {
    // Follow-ups still thread by threadId.
  }
  return { id, threadId, messageId };
}

export const headerOf = (msg: any, name: string) =>
  String((msg?.payload?.headers || []).find((h: any) => String(h.name).toLowerCase() === name.toLowerCase())?.value ?? "");

// Messages that arrived since `after` (ms): ids and thread ids only.
export async function recent(store: Store, w: string, apiId: string, after: number, query = "") {
  const q = `${query} after:${Math.floor(after / 1000)} -in:sent -in:chats`.trim();
  const out: { id: string; threadId: string }[] = [];
  let page = "";
  for (let n = 0; n < 5; n++) {
    const r = await gcall(store, w, apiId, `/messages?maxResults=100&q=${encodeURIComponent(q)}${page ? `&pageToken=${page}` : ""}`);
    if (!r.ok) throw Object.assign(new Error(why(r)), { status: r.status });
    out.push(...((r.json?.messages || []) as any[]).map((m) => ({ id: String(m.id), threadId: String(m.threadId) })));
    page = r.json?.nextPageToken || "";
    if (!page) break;
  }
  return out;
}
export async function metadata(store: Store, w: string, apiId: string, id: string) {
  const r = await gcall(store, w, apiId, `/messages/${id}?format=metadata${["From", "Subject", "Auto-Submitted", "X-Failed-Recipients", "Content-Type"].map((h) => `&metadataHeaders=${h}`).join("")}`);
  if (!r.ok) throw Object.assign(new Error(why(r)), { status: r.status });
  return r.json;
}
