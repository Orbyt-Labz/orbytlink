import { describe, expect, it, vi } from "vitest";
import { buildRaw, gmailMailer, headerText, MailAuthError, MailRejected } from "../server/apps/gmail";

const decode = (raw: string) => Buffer.from(raw, "base64url").toString("utf8");
const bodyOf = (message: string) => Buffer.from(message.split("\r\n\r\n")[1].replace(/\r\n/g, ""), "base64").toString("utf8");

describe("buildRaw", () => {
  it("writes a plain-text message with our Message-ID, threading and unsubscribe headers", () => {
    const m = decode(
      buildRaw({ to: "ada@example.com", toName: "Ada Lovelace", subject: "Re: Hello", text: "Hi Ada,\nquick follow-up.", messageId: "<seq.c1.1@app.example>", inReplyTo: "<abc@mail.gmail.com>", threadId: "t1", unsubscribeUrl: "https://app.example/u/tok" }),
    );
    expect(m).toContain('To: "Ada Lovelace" <ada@example.com>\r\n');
    expect(m).toContain("Subject: Re: Hello\r\n");
    expect(m).toContain("Message-ID: <seq.c1.1@app.example>\r\n");
    expect(m).toContain("In-Reply-To: <abc@mail.gmail.com>\r\nReferences: <abc@mail.gmail.com>\r\n");
    expect(m).toContain("List-Unsubscribe: <https://app.example/u/tok>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n");
    expect(m).toContain("Content-Type: text/plain; charset=UTF-8");
    const body = bodyOf(m);
    expect(body).toBe("Hi Ada,\r\nquick follow-up.\r\n\r\n--\r\nTo stop getting these emails: https://app.example/u/tok");
  });
  it("encodes non-ASCII subjects and names, and never lets a value break a header line", () => {
    expect(headerText("Héllo")).toBe(`=?UTF-8?B?${Buffer.from("Héllo").toString("base64")}?=`);
    const m = decode(buildRaw({ to: "a@example.com\r\nBcc: evil@example.com", toName: "José", subject: "Ça va?\r\nBcc: evil@example.com", text: "x", messageId: "<id@x>" }));
    expect(m).not.toMatch(/\r\nBcc:/);
    expect(m).toContain(`To: ${headerText("José")} <a@example.com Bcc: evil@example.com>`);
    expect(m).not.toContain("In-Reply-To");
    expect(m).not.toContain("List-Unsubscribe");
  });
});

describe("gmailMailer", () => {
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  function gmail(routes: (url: string, init: RequestInit) => Response) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = vi.fn(async (url: any, init: any = {}) => {
      calls.push({ url: String(url), init });
      return routes(String(url), init);
    });
    return { mailer: gmailMailer(async () => "access-token", fetchImpl as any), calls };
  }

  it("sends in the thread and reads back the Message-ID Gmail used", async () => {
    const { mailer, calls } = gmail((url) =>
      url.endsWith("/messages/send") ? reply(200, { id: "m2", threadId: "t1" }) : reply(200, { id: "m2", threadId: "t1", payload: { headers: [{ name: "Message-Id", value: "<real@mail.gmail.com>" }] } }),
    );
    const sent = await mailer.send({ to: "ada@example.com", subject: "Re: Hi", text: "x", messageId: "<ours@x>", threadId: "t1", inReplyTo: "<prev@x>" });
    expect(sent).toEqual({ providerId: "m2", threadId: "t1", messageId: "<real@mail.gmail.com>" });
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.threadId).toBe("t1");
    expect(decode(body.raw)).toContain("In-Reply-To: <prev@x>");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer access-token");
    expect(calls[1].url).toContain("/messages/m2?format=metadata&metadataHeaders=Message-ID");
  });

  it("finds an earlier send by its Message-ID, or nothing", async () => {
    const found = gmail((url) =>
      url.includes("/messages?q=") ? reply(200, { messages: [{ id: "m1", threadId: "t1" }] }) : reply(200, { id: "m1", threadId: "t1", payload: { headers: [] } }),
    );
    expect(await found.mailer.findSent("<seq.c1.0@app.example>")).toEqual({ providerId: "m1", threadId: "t1", messageId: "<seq.c1.0@app.example>" });
    expect(decodeURIComponent(found.calls[0].url)).toContain("q=rfc822msgid:seq.c1.0@app.example");
    expect(found.calls[0].url).toContain("includeSpamTrash=true");
    const none = gmail(() => reply(200, { resultSizeEstimate: 0 }));
    expect(await none.mailer.findSent("<x@y>")).toBeUndefined();
  });

  it("tells a reply from our own mail, auto-replies and bounces", async () => {
    const msg = (at: number, from: string, extra: { name: string; value: string }[] = [], labels: string[] = ["INBOX"]) => ({
      internalDate: String(at),
      labelIds: labels,
      payload: { headers: [{ name: "From", value: from }, ...extra] },
    });
    const thread = (messages: unknown[]) => gmail(() => reply(200, { messages })).mailer;
    // Our own sends, and anything before the sequence started, don't count.
    expect(await thread([msg(500, "Ada <ada@example.com>"), msg(1500, "Me <me@example.com>", [], ["SENT"])]).thread("t", 1000)).toEqual({ replied: false, bounced: false, autoReplies: 0 });
    expect(await thread([msg(1500, "Ada <ada@example.com>", [{ name: "Auto-Submitted", value: "auto-replied" }])]).thread("t", 1000)).toEqual({ replied: false, bounced: false, autoReplies: 1 });
    expect(await thread([msg(1500, "Ada <ada@example.com>", [{ name: "Auto-Submitted", value: "no" }])]).thread("t", 1000)).toMatchObject({ replied: true });
    expect(await thread([msg(1500, "Mail Delivery Subsystem <mailer-daemon@googlemail.com>")]).thread("t", 1000)).toMatchObject({ bounced: true, replied: false });
    expect(await thread([msg(1500, "Colleague <bob@example.com>")]).thread("t", 1000)).toMatchObject({ replied: true });
  });

  it("sorts Gmail's errors into auth problems, rejections and temporary failures", async () => {
    const failing = (status: number) => gmail(() => reply(status, { error: { message: "nope" } })).mailer;
    const mail = { to: "a@example.com", subject: "s", text: "t", messageId: "<i@x>" };
    await expect(failing(401).send(mail)).rejects.toBeInstanceOf(MailAuthError);
    await expect(failing(403).send(mail)).rejects.toBeInstanceOf(MailAuthError);
    await expect(failing(400).send(mail)).rejects.toBeInstanceOf(MailRejected);
    const busy = failing(429).send(mail);
    await expect(busy).rejects.toThrow(/busy \(429\)/);
    await expect(failing(503).send(mail)).rejects.not.toBeInstanceOf(MailRejected);
  });
});
