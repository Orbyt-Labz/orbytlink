// Gmail for apps (the gmail.send and gmail.thread actions). The runtime only sees the Mailer interface, so tests
// (and later other providers) plug in without touching the flow. Gmail is reached through its REST
// API with the access token of the workspace's Gmail connection; its MCP server is not used here,
// because an email sequence needs exact control over threading headers and an idempotent send.

export type OutgoingMail = {
  to: string;
  toName?: string;
  subject: string;
  text: string;
  // Our own Message-ID for this exact send (contact + step). Used to find a send that went out
  // when the process stopped before it could record it, so a retry never sends twice.
  messageId: string;
  // A follow-up: the previous message's Message-ID and the provider's thread, so it lands in the
  // same conversation as a reply to it.
  inReplyTo?: string;
  threadId?: string;
  unsubscribeUrl?: string;
};
export type SentMail = { messageId: string; providerId: string; threadId: string };
export type ThreadState = { replied: boolean; bounced: boolean; autoReplies: number };

export interface Mailer {
  send(mail: OutgoingMail): Promise<SentMail>;
  // A message sent earlier with this Message-ID, if the provider has it.
  findSent(messageId: string): Promise<SentMail | undefined>;
  // What happened in a thread after `after` (epoch ms): a reply from someone else, a bounce.
  thread(threadId: string, after: number): Promise<ThreadState>;
}

// Errors the flow treats differently. Anything else is assumed temporary and retried.
export class MailAuthError extends Error {}
export class MailRejected extends Error {}

const crlf = (lines: string[]) => lines.join("\r\n");
const ascii = (s: string) => /^[\x20-\x7e]*$/.test(s);
// RFC 2047 for header text that isn't plain ASCII (subjects and names in any language).
export const headerText = (s: string) => (ascii(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);
// Header injection: a value never carries a line break.
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
const address = (email: string, name?: string) => {
  const n = name ? oneLine(name).replace(/["\\]/g, "") : "";
  return n ? `${ascii(n) ? `"${n}"` : headerText(n)} <${email}>` : email;
};

// The message as RFC 5322 text, base64url-encoded the way Gmail's send endpoint takes it.
export function buildRaw(m: OutgoingMail) {
  const text = m.unsubscribeUrl ? `${m.text}\n\n--\nTo stop getting these emails: ${m.unsubscribeUrl}` : m.text;
  const headers = [
    `To: ${address(oneLine(m.to), m.toName)}`,
    `Subject: ${headerText(oneLine(m.subject))}`,
    `Message-ID: ${m.messageId}`,
    ...(m.inReplyTo ? [`In-Reply-To: ${oneLine(m.inReplyTo)}`, `References: ${oneLine(m.inReplyTo)}`] : []),
    ...(m.unsubscribeUrl ? [`List-Unsubscribe: <${oneLine(m.unsubscribeUrl)}>`, "List-Unsubscribe-Post: List-Unsubscribe=One-Click"] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
  ];
  // Body lines wrapped at 76 characters, as base64 in mail must be.
  const body = (Buffer.from(text.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64").match(/.{1,76}/g) || []).join("\r\n");
  return Buffer.from(crlf([...headers, "", body]), "utf8").toString("base64url");
}

const emailOf = (from: string) => (from.match(/<([^>]+)>/)?.[1] || from).trim().toLowerCase();
const BOUNCE = /^(mailer-daemon|postmaster)@/i;

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
type Header = { name: string; value: string };
const header = (headers: Header[] | undefined, name: string) => headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;

export function gmailMailer(token: () => Promise<string>, fetchImpl: typeof fetch = (...a) => fetch(...a)): Mailer {
  async function call(path: string, init: RequestInit = {}) {
    const r = await fetchImpl(`${GMAIL}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json", ...(init.headers as Record<string, string>) },
      signal: AbortSignal.timeout(30_000),
    });
    const body: any = await r.json().catch(() => ({}));
    if (r.ok) return body;
    const reason = String(body?.error?.message || `HTTP ${r.status}`).slice(0, 300);
    if (r.status === 401 || r.status === 403) throw new MailAuthError(`Gmail refused access (${r.status}): ${reason}. Reconnect Gmail with permission to send.`);
    // 429 and 5xx are temporary; any other 4xx means this message can't be sent as it is.
    if (r.status === 429 || r.status >= 500) throw new Error(`Gmail is busy (${r.status}): ${reason}`);
    throw new MailRejected(`Gmail rejected the message (${r.status}): ${reason}`);
  }
  // Gmail can set its own Message-ID; read back the one it used, since a follow-up must quote it.
  async function sent(id: string, fallback: string): Promise<SentMail> {
    const m = await call(`/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Message-ID`);
    return { providerId: id, threadId: String(m.threadId), messageId: header(m.payload?.headers, "Message-ID") || fallback };
  }
  return {
    async send(mail) {
      const r = await call("/messages/send", { method: "POST", body: JSON.stringify({ raw: buildRaw(mail), ...(mail.threadId ? { threadId: mail.threadId } : {}) }) });
      return sent(String(r.id), mail.messageId);
    },
    async findSent(messageId) {
      const q = encodeURIComponent(`rfc822msgid:${messageId.replace(/^<|>$/g, "")}`);
      const r = await call(`/messages?q=${q}&includeSpamTrash=true&maxResults=1`);
      const id = r.messages?.[0]?.id;
      return id ? sent(String(id), messageId) : undefined;
    },
    async thread(threadId, after) {
      const t = await call(`/threads/${encodeURIComponent(threadId)}?format=metadata&metadataHeaders=From&metadataHeaders=Auto-Submitted&metadataHeaders=X-Autoreply`);
      const state: ThreadState = { replied: false, bounced: false, autoReplies: 0 };
      for (const m of t.messages || []) {
        if (Number(m.internalDate) <= after || (m.labelIds || []).includes("SENT")) continue;
        const from = emailOf(header(m.payload?.headers, "From") || "");
        const auto = header(m.payload?.headers, "Auto-Submitted");
        if (BOUNCE.test(from)) state.bounced = true;
        else if ((auto && auto.toLowerCase() !== "no") || header(m.payload?.headers, "X-Autoreply")) state.autoReplies++;
        else state.replied = true;
      }
      return state;
    },
  };
}
