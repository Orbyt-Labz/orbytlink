import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { Store } from "../server/store";
import { createApp } from "../server/app";
import { render } from "../server/docs/render";
import { inject } from "./inject";

describe("charts in docs", () => {
  const chart = (spec: unknown) => render("```chart\n" + (typeof spec === "string" ? spec : JSON.stringify(spec)) + "\n```").html;
  it("draws bar, line, area and pie charts as SVG with exact values to hover and a data table", () => {
    const bar = chart({ type: "bar", title: "MRR", x: ["Jan", "Feb"], series: [{ name: "MRR", values: [1200, 1800] }], prefix: "$" });
    expect(bar).toContain('<figure class="chart"><figcaption>MRR</figcaption><svg');
    expect(bar.match(/<path class="s1"/g)).toHaveLength(2);
    expect(bar).toContain("<title>Feb · MRR: $1,800</title>");
    expect(bar).toContain("<summary>Data</summary>");
    // One series: no legend. Two bar series: a legend.
    expect(bar).not.toContain("chart-legend");
    expect(chart({ type: "bar", x: ["a"], series: [{ name: "A", values: [1] }, { name: "B", values: [2] }], stacked: true })).toContain("chart-legend");
    // Lines with up to four series are named at their ends instead.
    const line = chart({ type: "line", x: ["a", "b", "c"], series: [{ name: "Paid", values: [1, null, 3] }, { name: "Free", values: [2, 2, 2] }] });
    expect(line).toContain('<text class="end"');
    expect(line).not.toContain("chart-legend");
    expect(line).toMatch(/class="s1 line" d="M[\d.,]+M[\d.,]+"/);
    expect(chart({ type: "area", x: ["a", "b"], series: [{ name: "A", values: [1, 2] }] })).toContain('class="s1 area"');
    const pie = chart({ type: "pie", x: ["Card", "UPI"], series: [{ name: "Payments", values: [3, 1] }] });
    expect(pie).toContain("<title>Card: 3 (75%)</title>");
    expect(pie).toContain("chart-legend");
  });
  it("escapes chart text and explains a chart it can't draw", () => {
    const evil = chart({ type: "bar", title: "<script>x</script>", x: ['<img src=x onerror="a">'], series: [{ name: "a&b", values: [1] }] });
    expect(evil).not.toContain("<script>");
    expect(evil).not.toContain("<img");
    expect(evil).toContain("&lt;script&gt;");
    expect(chart("{not json")).toContain("This chart couldn't be drawn:</strong> it isn&#39;t valid JSON");
    expect(chart({ type: "bar", x: ["a", "b"], series: [{ name: "A", values: [1] }] })).toContain("one value per x label");
    expect(chart({ type: "pie", x: ["a"], series: [{ name: "A", values: [-1] }] })).toContain("can&#39;t show negative values");
    expect(chart({ type: "bar", x: ["a"], series: [{ name: "A", values: [1] }], onclick: "x" })).toContain("couldn't be drawn");
  });
});

describe("the doc renderer", () => {
  it("turns Markdown into HTML", () => {
    const { html, headings } = render(
      [
        "# Plan",
        "Some **bold**, *italic*, ~~gone~~ and `code` with a [link](https://example.com).",
        "## Steps",
        "1. First",
        "2. Second",
        "   - nested",
        "- [x] done",
        "- [ ] todo",
        "> [!WARNING]",
        "> Careful.",
        "| Name | Price |",
        "|:--|--:|",
        "| A | 1 |",
        "```js",
        "const a = 1 < 2;",
        "```",
        "## Steps",
        "---",
      ].join("\n"),
    );
    expect(html).toContain('<h1 id="plan">Plan</h1>');
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<del>gone</del>");
    expect(html).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer">link</a>');
    expect(html).toMatch(/<ol><li>First<\/li><li>Second<ul><li>nested<\/li><\/ul><\/li><\/ol>/);
    expect(html).toContain('<li class="task"><input type="checkbox" disabled checked> done</li>');
    expect(html).toContain('<aside class="callout callout-warning"><p class="callout-title">Warning</p><p>Careful.</p></aside>');
    expect(html).toContain('<th style="text-align:right">Price</th>');
    expect(html).toContain('<pre data-lang="js"><code>const a = 1 &lt; 2;</code></pre>');
    expect(html).toContain("<hr>");
    // Repeated headings get distinct ids for the outline.
    expect(headings.map((h) => h.id)).toEqual(["plan", "steps", "steps-1"]);
  });
  it("never lets doc text become markup", () => {
    const evil = [
      "<script>alert(1)</script>",
      '<img src=x onerror="alert(1)">',
      "[click](javascript:alert(1))",
      "![x](http://insecure.example/x.png)",
      '[x](https://ok.example/" onmouseover="alert(1))',
      "| <b>cell</b> |",
      "|---|",
      "| <iframe> |",
      "`<code>` and **<b>**",
    ].join("\n\n");
    const { html } = render(evil);
    expect(html).not.toMatch(/<(script|iframe|b)[\s>]/i);
    expect(html).not.toMatch(/<img src="x"/);
    expect(html).not.toContain('href="javascript');
    expect(html).not.toContain("http://insecure.example/x.png\"");
    expect(html).toContain("![x](http://insecure.example/x.png)");
    expect(html).not.toMatch(/\son\w+="/);
    expect(html).toContain("&lt;script&gt;");
  });
});

// ── Docs through the API and the gateway ─────────────────────────────────────
let store: Store, app: ReturnType<typeof createApp>["app"];
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const as = (cookie: string) => (url: string, body?: unknown, method = body !== undefined ? "POST" : "GET") =>
  inject(app, { url, body, method, headers: { Cookie: cookie } });
async function signUp(name: string, email: string) {
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name, email, password: "Correct-horse-ship-2026" } });
  return as(String(r.headers["set-cookie"]).split(";")[0]);
}
async function agentFor(person: ReturnType<typeof as>) {
  const c = (await person("/oauth/register", { client_name: "Claude", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" })).data;
  const verifier = randomBytes(32).toString("base64url");
  const qs = new URLSearchParams({ response_type: "code", client_id: c.client_id, redirect_uri: CALLBACK, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" });
  const id = /#authorize=(.+)$/.exec(String((await inject(app, { url: `/oauth/authorize?${qs}` })).headers.location))![1];
  const code = new URL((await person(`/api/oauth/requests/${id}`, { allow: true })).data.redirect).searchParams.get("code")!;
  const t = await inject(app, {
    url: "/oauth/token",
    method: "POST",
    body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: c.client_id, redirect_uri: CALLBACK }).toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });
  const token = t.data.access_token as string;
  const rpc = async (method: string, params: Record<string, unknown> = {}) => {
    const r = await inject(app, { url: "/mcp", method: "POST", body: { jsonrpc: "2.0", id: 1, method, params }, headers: { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream" } });
    const data = typeof r.data === "string" ? JSON.parse(/^data: (.+)$/m.exec(r.data)![1]) : r.data;
    return data.result;
  };
  return {
    rpc,
    call: async (name: string, args: Record<string, unknown> = {}) => {
      const result = await rpc("tools/call", { name, arguments: args });
      return { ...result, text: result.content.map((c: any) => c.text).join("\n") as string };
    },
  };
}

let ann: ReturnType<typeof as>, ben: ReturnType<typeof as>;
beforeEach(async () => {
  store = new Store(":memory:");
  app = createApp(store).app;
  ann = await signUp("Ann", "ann@example.invalid");
  ben = await signUp("Ben", "ben@example.invalid");
});
afterEach(() => {
  store.db.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("docs", () => {
  it("lets an agent create a doc that opens beside the chat", async () => {
    const agent = await agentFor(ann);
    const { tools } = await agent.rpc("tools/list");
    const create = tools.find((t: any) => t.name === "orbytlink__doc_create");
    expect(create._meta.ui.resourceUri).toBe("ui://orbytlink/doc");
    const { resources } = await agent.rpc("resources/list");
    expect(resources.map((r: any) => r.uri)).toContain("ui://orbytlink/doc");
    const view = await agent.rpc("resources/read", { uri: "ui://orbytlink/doc" });
    expect(view.contents[0].text).toContain("ui/request-display-mode");

    const made = await agent.call("orbytlink__doc_create", { content: "# Launch plan\n\nShip it **Friday**." });
    expect(made.isError).toBeFalsy();
    expect(made.structuredContent).toMatchObject({ title: "Launch plan", version: 1, role: "owner", owner: "ann@example.invalid" });
    expect(made.structuredContent.html).toContain("<strong>Friday</strong>");
    expect(made.structuredContent.link).toMatch(/\/d\/[A-Za-z0-9_-]{16}$/);
    expect(made.text).toContain("shown to the user beside the chat");
    // Claude is asked to open it in its side panel, and never to copy it into an artifact.
    expect(view.contents[0]._meta.ui.preferredDisplayMode).toBe("fullscreen");
    expect(made.text).toContain("never copy it into an artifact");
    // The agent is told the facts, not the whole doc again.
    expect(made.text).not.toContain("Ship it");
  });

  it("keeps every version, refuses stale edits, and restores old versions", async () => {
    const agent = await agentFor(ann);
    const { id } = (await agent.call("orbytlink__doc_create", { title: "Notes", content: "alpha\nbeta" })).structuredContent;
    const edited = await agent.call("orbytlink__doc_edit", { doc: id, edits: [{ find: "beta", replace: "gamma" }], note: "rename" });
    expect(edited.structuredContent).toMatchObject({ version: 2, content: "alpha\ngamma" });
    // A find that isn't there, or isn't unique, is refused with nothing changed.
    expect((await agent.call("orbytlink__doc_edit", { doc: id, edits: [{ find: "zzz", replace: "x" }] })).text).toContain("isn't in the doc");
    // Replacing the whole text needs the version it was based on.
    expect((await agent.call("orbytlink__doc_edit", { doc: id, content: "new" })).text).toContain("needs baseVersion");
    // A hand edit from the page, based on version 2...
    const page = await ann(`/api/docs/${id}`, { content: "alpha\ngamma\ndelta", baseVersion: 2, note: "Edited by hand" }, "PUT");
    expect(page.data.version).toBe(3);
    // ...makes an agent edit based on version 2 fail instead of overwriting it.
    const stale = await agent.call("orbytlink__doc_edit", { doc: id, content: "overwrite", baseVersion: 2 });
    expect(stale).toMatchObject({ isError: true });
    expect(stale.text).toContain("now at version 3");

    const history = JSON.parse((await agent.call("orbytlink__doc_history", { doc: id })).text);
    expect(history.versions.map((v: any) => [v.version, v.note])).toEqual([
      [3, "Edited by hand"],
      [2, "rename"],
      [1, "Created"],
    ]);
    const restored = await agent.call("orbytlink__doc_edit", { doc: id, revertTo: 1 });
    expect(restored.structuredContent).toMatchObject({ version: 4, content: "alpha\nbeta" });
    expect((await ann(`/api/docs/${id}?version=2`)).data).toMatchObject({ viewingVersion: 2, content: "alpha\ngamma" });
  });

  it("is private until shared, then opens for the named person by its link", async () => {
    const send = vi.fn(async () => new Response(JSON.stringify({ id: "m1" }), { status: 200 }));
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("MAIL_FROM", "OrbytLink <hi@orbytlink.example>");
    vi.stubGlobal("fetch", send);
    const agent = await agentFor(ann);
    const { id, link } = (await agent.call("orbytlink__doc_create", { title: "Q3 plan", content: "Budget: 10k" })).structuredContent;
    expect((await ben(`/api/docs/${id}`)).status).toBe(404);
    expect((await ben("/api/docs")).data.docs).toEqual([]);

    // Shared by link with Ben as a viewer: he gets an email with the link.
    const shared = JSON.parse((await agent.call("orbytlink__doc_share", { doc: link, email: "Ben@Example.invalid" })).text);
    expect(shared).toMatchObject({ sharedWith: "ben@example.invalid", role: "view", emailed: true });
    const mail = JSON.parse(String((send.mock.calls[0] as any)[1].body));
    expect(mail.to).toEqual(["ben@example.invalid"]);
    expect(mail.text).toContain(link);

    const seen = await ben(`/api/docs/${id}`);
    expect(seen.data).toMatchObject({ title: "Q3 plan", role: "view" });
    expect(seen.data.shares).toBeUndefined();
    expect((await ben("/api/docs")).data.docs.map((d: any) => d.id)).toEqual([id]);
    // A viewer can't change or share it.
    expect((await ben(`/api/docs/${id}`, { content: "mine", baseVersion: 1 }, "PUT")).status).toBe(403);
    expect((await ben(`/api/docs/${id}/shares`, { email: "cat@example.invalid" })).status).toBe(403);

    // As an editor he can, through his own agent too; only the owner deletes.
    await agent.call("orbytlink__doc_share", { doc: id, email: "ben@example.invalid", role: "edit" });
    const bens = await agentFor(ben);
    expect((await bens.call("orbytlink__doc_edit", { doc: id, append: "Ben's note" })).structuredContent).toMatchObject({ version: 2, role: "edit" });
    expect((await ben(`/api/docs/${id}`, undefined, "DELETE")).status).toBe(403);
    expect((await bens.call("orbytlink__doc_delete", { doc: id })).isError).toBe(true);

    // Removing him closes it again.
    await agent.call("orbytlink__doc_share", { doc: id, email: "ben@example.invalid", role: "remove" });
    expect((await ben(`/api/docs/${id}`)).status).toBe(404);
    // The owner deletes it for everyone.
    expect((await agent.call("orbytlink__doc_delete", { doc: id })).isError).toBeFalsy();
    expect((await ann(`/api/docs/${id}`)).status).toBe(404);
  });

  it("opens a doc to its workspace when the owner chooses", async () => {
    const org = (await ann("/api/orgs", { name: "Acme" })).data.id;
    await ann("/api/workspaces/switch", { workspace: org });
    const invite = await ann("/api/org/invites", { role: "member" });
    await ben("/api/invites/accept", { token: invite.data.token });
    const { data: doc } = await ann("/api/docs", { title: "Handbook", content: "Rules" });
    expect(doc.workspaceName).toBe("Acme");
    expect((await ben(`/api/docs/${doc.id}`)).status).toBe(404);
    expect((await ann(`/api/docs/${doc.id}/access`, { workspaceAccess: "view" }, "PUT")).status).toBe(200);
    expect((await ben(`/api/docs/${doc.id}`)).data.role).toBe("view");
    // Only the owner sets workspace access.
    expect((await ben(`/api/docs/${doc.id}/access`, { workspaceAccess: "edit" }, "PUT")).status).toBe(403);
  });

  it("lists docs for the current workspace or for all of them", async () => {
    const { data: personal } = await ann("/api/docs", { title: "Notes", content: "Mine" });
    const org = (await ann("/api/orgs", { name: "Acme" })).data.id;
    await ann("/api/workspaces/switch", { workspace: org });
    const { data: team } = await ann("/api/docs", { title: "Handbook", content: "Rules" });
    const ids = async (q = "") => (await ann(`/api/docs${q}`)).data.docs.map((d: any) => d.id);
    expect(await ids("?workspace=current")).toEqual([team.id]);
    expect((await ids()).sort()).toEqual([personal.id, team.id].sort());
    await ann("/api/workspaces/switch", { workspace: personal.workspaceId });
    expect(await ids("?workspace=current")).toEqual([personal.id]);
  });

  it("downloads a doc as Markdown", async () => {
    const { data: doc } = await ann("/api/docs", { title: "Spec / v2", content: "# Spec\n\nText" });
    const r = await ann(`/api/docs/${doc.id}/markdown`);
    expect(r.headers["content-disposition"]).toBe('attachment; filename="Spec  v2.md"');
    expect(r.text ?? r.data).toBe("# Spec\n\nText");
  });
});
