import { createHash } from "node:crypto";
import type { Store, Row } from "../store.js";
import type { Identity } from "../schema.js";
import type { ServiceAdapters } from "../adapters.js";
import { API_CALL } from "../catalog.js";
import { credentialFor } from "../oauth.js";
import { freshChannel } from "../social.js";
import { origin } from "../mcp-oauth.js";
import { callToolForApp, changesThings, undelivered } from "../workflows.js";
import { FunctionError, runFunction } from "../functions.js";
import { gmailMailer, MailAuthError, MailRejected, type Mailer } from "./gmail.js";

// ── Actions: what an app's workflow does outside OrbytLink ───────────────────
// Each action gets its arguments (already evaluated) and an idempotency key unique to this one
// action in this one workflow, the same on every retry and after a crash. It answers with a value,
// or throws:
//   ActionHold      it can't run now but will later (Gmail disconnected): the workflow waits
//   ActionRejected  it will never work as asked (an invalid address): the step fails
//   anything else   temporary (a timeout, a 503): retried, then held
export class ActionHold extends Error {}
export class ActionRejected extends Error {}

export type ActionContext = {
  store: Store;
  services: ServiceAdapters;
  identity: Identity;
  key: string;
  mailer: (store: Store, workspace: string, connectionId: string) => Mailer;
};
type Connector = {
  // The catalog item charged for each successful call, if any.
  charge?: string;
  run(ctx: ActionContext, args: Record<string, any>): Promise<unknown>;
};

const GMAIL_HOST = "gmailmcp.googleapis.com";
export const isGmail = (c: Row) => {
  try {
    return c.auth === "oauth" && new URL(String(c.endpoint)).hostname === GMAIL_HOST;
  } catch {
    return false;
  }
};
// A Gmail account connected with one click (Catalog → APIs → Gmail): kept as a stored API whose key
// is the account's token, refreshed by social.ts.
const isGmailAccount = (a: Row) => a.channel?.provider === "gmail";
// The connections a settings field of a kind can name: one-click Gmail accounts first, then Gmail
// MCP connections made with the person's own Google client.
export const connectionsOfKind = (store: Store, workspace: string, kind: string): { id: string; name: string; connected: boolean }[] =>
  kind !== "gmail"
    ? []
    : [
        ...store.list(workspace, "apis").filter(isGmailAccount).map((a) => ({ id: a.id, name: String(a.channel.account || a.name), connected: !a.channel.error && a.hasKey !== false })),
        ...store.list(workspace, "connections").filter(isGmail).map((c) => ({ id: c.id, name: String(c.name), connected: !!c.oauthState?.connected })),
      ];

export function gmailFor(store: Store, workspace: string, connectionId: string): Mailer {
  const account = store.list(workspace, "apis").find((a) => a.id === connectionId && isGmailAccount(a));
  if (account)
    return gmailMailer(async () => {
      try {
        // Renewed shortly before it lapses; a revoked sign-in marks the account for reconnecting.
        await freshChannel(store, workspace, store.get(workspace, "apis", account.id));
        const token = store.secret(workspace, account.id);
        if (!token) throw new Error("no token");
        return token;
      } catch (error) {
        throw new MailAuthError(`Gmail isn't connected: ${(error as Error).message}`);
      }
    });
  let connection: Row;
  try {
    connection = store.get(workspace, "connections", connectionId);
  } catch {
    throw new MailAuthError("The Gmail connection this app sends from was removed. Choose another one.");
  }
  return gmailMailer(async () => {
    try {
      const token = await credentialFor(store, workspace, connection);
      if (!token) throw new Error("no token");
      return token;
    } catch (error) {
      throw new MailAuthError(`Gmail isn't connected: ${(error as Error).message}`);
    }
  });
}

const mailError = (error: unknown) => {
  if (error instanceof MailAuthError) return new ActionHold(error.message);
  if (error instanceof MailRejected) return new ActionRejected(error.message);
  return error;
};
// Our own Message-ID for one send, from its idempotency key: a retry finds the email it sent.
const messageIdFor = (key: string) => `<app.${createHash("sha256").update(key).digest("hex").slice(0, 32)}@${new URL(origin()).hostname || "orbytlink.com"}>`;
const opt = (v: unknown) => (v === null || v === undefined || v === "" ? undefined : String(v));

export const CONNECTORS: Record<string, Connector> = {
  "gmail.send": {
    charge: API_CALL,
    async run(ctx, a) {
      try {
        const mailer = ctx.mailer(ctx.store, ctx.identity.workspace, String(a.connection));
        const messageId = messageIdFor(ctx.key);
        // Sent already by an attempt that stopped before it could record it? Then that one counts.
        const sent =
          (await mailer.findSent(messageId)) ??
          (await mailer.send({
            to: String(a.to),
            toName: opt(a.toName),
            subject: String(a.subject ?? ""),
            text: String(a.text ?? ""),
            messageId,
            threadId: opt(a.threadId),
            inReplyTo: opt(a.inReplyTo),
            unsubscribeUrl: opt(a.unsubscribeUrl),
          }));
        return { messageId: sent.messageId, threadId: sent.threadId, providerId: sent.providerId };
      } catch (error) {
        throw mailError(error);
      }
    },
  },
  "gmail.thread": {
    async run(ctx, a) {
      try {
        return await ctx.mailer(ctx.store, ctx.identity.workspace, String(a.connection)).thread(String(a.threadId), Number(a.after) || 0);
      } catch (error) {
        throw mailError(error);
      }
    },
  },
  // A function of the workspace (functions.ts), charged there. Its code failing is final; a
  // function that is missing or out of credit holds.
  function: {
    async run(ctx, a) {
      try {
        return (await runFunction(ctx.store, ctx.identity, String(a.name ?? ""), a.input ?? {}, "workflow")).result;
      } catch (error) {
        if (error instanceof FunctionError) throw new ActionRejected(error.message);
        const status = (error as any)?.status;
        if (status === 402 || status === 404) throw new ActionHold((error as Error).message);
        throw error;
      }
    },
  },
  // Any tool the workspace's agents can call, through the same path as workflow steps (which
  // charges for it). A write that may have reached the app isn't retried.
  tool: {
    async run(ctx, a) {
      const name = String(a.name ?? "");
      const args = a.arguments && typeof a.arguments === "object" && !Array.isArray(a.arguments) ? a.arguments : {};
      try {
        const text = await callToolForApp(ctx.store, ctx.services, ctx.identity, name, args);
        try {
          return JSON.parse(text);
        } catch {
          return { text };
        }
      } catch (error) {
        const message = String((error as Error)?.message ?? error);
        if ((error as any)?.status === 402 || /is not available|Authorization (required|expired)/.test(message)) throw new ActionHold(message);
        if (changesThings(ctx.store, ctx.identity.workspace, name) && !undelivered(message)) throw new ActionRejected(message);
        throw error;
      }
    },
  },
};
