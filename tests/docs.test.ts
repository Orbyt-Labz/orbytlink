import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { Store } from "../server/store";
import { createApp } from "../server/app";
import { render } from "../server/docs/render";
import { toggleTask } from "../server/docs/service";
import { existsSync, readFileSync } from "node:fs";
import { crispDocsSkill } from "../server/docs/skill";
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

describe("rich blocks in docs", () => {
  it("draws properties, contents, collapsible sections, columns, badges, highlights and new callouts", () => {
    const { html, props, tasks } = render(
      [
        "---",
        "status: In review",
        "owner: Priya",
        "---",
        "# Plan",
        "[[toc]]",
        "## Why",
        "> [!SUMMARY]",
        "> Ship ==in March==. :badge[On track]{green} :badge[Odd]{purple}",
        "",
        "> [!DECISION] Use vendor B",
        "> Cheaper.",
        ":::details Appendix",
        "- [ ] hidden task",
        ":::",
        ":::columns",
        "Left",
        "+++",
        "Right",
        ":::",
        "\\newpage",
        "## How",
      ].join("\n"),
    );
    expect(props).toEqual([{ key: "status", value: "In review" }, { key: "owner", value: "Priya" }]);
    expect(html).toMatch(/^<dl class="doc-props"><div><dt>Status<\/dt><dd><span class="badge badge-amber">In review<\/span><\/dd><\/div>/);
    expect(html).toContain('<nav class="toc" aria-label="Contents"><p>Contents</p><a href="#why" class="l2">Why</a><a href="#how" class="l2">How</a></nav>');
    expect(html).toContain('<aside class="callout callout-summary"><p class="callout-title">Summary</p><p>Ship <mark>in March</mark>. <span class="badge badge-green">On track</span> <span class="badge badge-gray">Odd</span></p></aside>');
    expect(html).toContain('<p class="callout-title">Use vendor B</p><p>Cheaper.</p>');
    expect(html).toContain('<details class="details"><summary>Appendix</summary><ul><li class="task"><input type="checkbox" data-task="0" disabled> hidden task</li></ul></details>');
    expect(html).toContain('<div class="columns" style="--cols:2"><div><p>Left</p></div><div><p>Right</p></div></div>');
    expect(html).toContain('<div class="pagebreak" aria-hidden="true"></div>');
    expect(tasks).toBe(1);
    // A doc that merely starts with a rule isn't taken for properties.
    expect(render("---\nJust text\n---").props).toEqual([]);
  });
  it("keeps property and badge text escaped", () => {
    const { html } = render('---\nstatus: <script>x</script>\nowner: <img src=x onerror="a">\n---\n:badge[<b>x</b>]{red}');
    expect(html).not.toMatch(/<(script|img|b)[\s>]/);
    expect(html).toContain("&lt;script&gt;");
  });
  it("ticks the right task, inside quotes and lists but not code", () => {
    const md = "---\nstatus: Draft\n---\n- [ ] one\n```\n- [ ] not a task\n```\n> - [ ] two\n- [x] three";
    expect(render(md).tasks).toBe(3);
    expect(toggleTask(md, 1, true)).toBe(md.replace("> - [ ] two", "> - [x] two"));
    expect(toggleTask(md, 2, false)).toBe(md.replace("- [x] three", "- [ ] three"));
    expect(() => toggleTask(md, 7, true)).toThrow("couldn't be found");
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
    expect(html).toContain('<li class="task done"><input type="checkbox" data-task="0" disabled checked> done</li>');
    expect(html).toContain('<li class="task"><input type="checkbox" data-task="1" disabled> todo</li>');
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

describe("docs for real teams", () => {
  const orgWithBen = async () => {
    const org = (await ann("/api/orgs", { name: "Acme" })).data.id;
    await ann("/api/workspaces/switch", { workspace: org });
    const invite = await ann("/api/org/invites", { role: "member" });
    await ben("/api/invites/accept", { token: invite.data.token });
    return org;
  };

  it("starts docs from templates that put the bottom line first", async () => {
    const t = (await ann("/api/docs/templates")).data.templates;
    expect(t.map((x: any) => x.id)).toEqual(expect.arrayContaining(["blank", "prd", "design-doc", "meeting-notes", "status-update", "sop", "policy", "postmortem", "decision-record", "proposal", "report", "one-pager"]));
    const { data: doc } = await ann("/api/docs", { template: "prd" });
    expect(doc).toMatchObject({ title: "Product requirements (PRD)", status: "Draft" });
    expect(doc.content).toContain("> [!SUMMARY]");
    expect(doc.html).toContain('class="doc-props"');
    expect((await ann("/api/docs", { template: "nope" })).status).toBe(400);
    // The status kept in the list follows the doc's properties.
    await ann(`/api/docs/${doc.id}`, { edits: [{ find: "status: Draft", replace: "status: Approved" }] }, "PUT");
    expect((await ann("/api/docs")).data.docs[0].status).toBe("Approved");
  });

  it("shares by link: anyone with it (no sign-in), or anyone signed in", async () => {
    const { data: doc } = await ann("/api/docs", { title: "Launch FAQ", content: "Public answers" });
    const anon = (url: string) => inject(app, { url });
    expect((await anon(`/api/public/docs/${doc.id}`)).status).toBe(401);
    expect((await ben(`/api/docs/${doc.id}`)).status).toBe(404);

    // Anyone signed in with the link: Ben can comment, nobody signed out can read.
    await ann(`/api/docs/${doc.id}/link`, { linkAccess: "signed_in", linkRole: "comment" }, "PUT");
    expect((await ben(`/api/docs/${doc.id}`)).data).toMatchObject({ role: "comment", canComment: true });
    expect((await anon(`/api/public/docs/${doc.id}`)).status).toBe(401);

    // Public: readable without signing in, view only, with no email addresses or comments.
    await ann(`/api/docs/${doc.id}/link`, { linkAccess: "public", linkRole: "view" }, "PUT");
    const pub = await anon(`/api/public/docs/${doc.id}`);
    expect(pub.status).toBe(200);
    expect(pub.headers["x-robots-tag"]).toBe("noindex");
    expect(pub.data).toMatchObject({ title: "Launch FAQ", role: "view", canComment: false, ownerName: "Ann", signedIn: false });
    expect(JSON.stringify(pub.data)).not.toContain("ann@example.invalid");
    expect(pub.data.shares).toBeUndefined();
    expect(pub.data.openComments).toBeUndefined();
    const word = await anon(`/api/public/docs/${doc.id}/export?format=word`);
    expect(word.headers["content-type"]).toContain("application/msword");
    expect(word.headers["content-disposition"]).toBe('attachment; filename="Launch FAQ.doc"');
    // Only the owner sets general access.
    expect((await ben(`/api/docs/${doc.id}/link`, { linkAccess: "restricted" }, "PUT")).status).toBe(403);
    await ann(`/api/docs/${doc.id}/link`, { linkAccess: "restricted" }, "PUT");
    expect((await anon(`/api/public/docs/${doc.id}`)).status).toBe(401);
  });

  it("lets workspace admins turn link and outside sharing off", async () => {
    await orgWithBen();
    const { data: doc } = await ann("/api/docs", { title: "Board deck notes", content: "Secret" });
    await ann(`/api/docs/${doc.id}/link`, { linkAccess: "public" }, "PUT");
    expect((await inject(app, { url: `/api/public/docs/${doc.id}` })).status).toBe(200);
    // Members can't change the policy; admins can.
    expect((await ben("/api/docs/policy")).data).toMatchObject({ canChange: false, publicLinks: true });
    expect((await ben("/api/docs/policy", { publicLinks: false }, "PUT")).status).toBe(403);
    expect((await ann("/api/docs/policy", { publicLinks: false, outsideSharing: false }, "PUT")).data).toMatchObject({ publicLinks: false, signedInLinks: true, outsideSharing: false });
    // Existing public docs stop being public straight away, and can't be made public again.
    expect((await inject(app, { url: `/api/public/docs/${doc.id}` })).status).toBe(401);
    expect((await ann(`/api/docs/${doc.id}`)).data.linkAccess).toBe("signed_in");
    expect((await ann(`/api/docs/${doc.id}/link`, { linkAccess: "public" }, "PUT")).status).toBe(403);
    // Sharing by email stays open to members only.
    expect((await ann(`/api/docs/${doc.id}/shares`, { email: "outsider@example.invalid", notify: false })).status).toBe(403);
    expect((await ann(`/api/docs/${doc.id}/shares`, { email: "ben@example.invalid", notify: false })).status).toBe(200);
  });

  it("lets reviewers comment on text, reply, mention, resolve and delete", async () => {
    const send = vi.fn(async () => new Response(JSON.stringify({ id: "m1" }), { status: 200 }));
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("MAIL_FROM", "OrbytLink <hi@orbytlink.example>");
    vi.stubGlobal("fetch", send);
    const cat = await signUp("Cat", "cat@example.invalid");
    const { data: doc } = await ann("/api/docs", { title: "Pricing", content: "We charge $10 a seat.\n\nAnnual plans get two months free." });
    await ann(`/api/docs/${doc.id}/shares`, { email: "ben@example.invalid", role: "comment", notify: false });
    await ann(`/api/docs/${doc.id}/shares`, { email: "cat@example.invalid", role: "view", notify: false });

    // Ben comments on a quote and mentions Cat, who can only view: she can't be told yet.
    const added = await ben(`/api/docs/${doc.id}/comments`, { body: "Is $10 too low? @cat@example.invalid", quote: "$10 a seat", prefix: "We charge ", suffix: "." });
    expect(added.status).toBe(200);
    expect(added.data.open).toBe(1);
    expect(added.data.note).toContain("cat@example.invalid can't open this doc");
    const thread = added.data.threads[0];
    expect(thread).toMatchObject({ quote: "$10 a seat", prefix: "We charge ", resolved: false });
    expect(thread.comments[0]).toMatchObject({ authorName: "Ben", body: "Is $10 too low? @cat@example.invalid", mine: true });
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    const mail = JSON.parse(String((send.mock.calls[0] as any)[1].body));
    expect(mail.to).toEqual(["ann@example.invalid"]);
    expect(mail.subject).toBe("Ben commented on “Pricing”");

    // Viewers don't see comments; the owner replies and resolves.
    expect((await cat(`/api/docs/${doc.id}/comments`)).status).toBe(403);
    expect((await cat(`/api/docs/${doc.id}`)).data.openComments).toBeUndefined();
    expect((await ben(`/api/docs/${doc.id}/comments/${thread.id}`, undefined, "DELETE")).status).toBe(200);
    const again = await ben(`/api/docs/${doc.id}/comments`, { body: "Second try", quote: "two months free" });
    const t2 = again.data.threads.find((t: any) => t.comments[0].body === "Second try");
    await ann(`/api/docs/${doc.id}/comments`, { body: "Agreed, keeping it.", thread: t2.id });
    const resolved = await ann(`/api/docs/${doc.id}/comments/${t2.id}/resolve`, { resolved: true });
    expect(resolved.data).toMatchObject({ open: 0, resolved: 1 });
    expect((await ann(`/api/docs/${doc.id}/comments`)).data.threads).toEqual([]);
    // A reply reopens it. People can edit only their own comments.
    await ben(`/api/docs/${doc.id}/comments`, { body: "One more thing", thread: t2.id });
    const list = (await ann(`/api/docs/${doc.id}/comments`)).data;
    expect(list.open).toBe(1);
    const annsReply = list.threads[0].comments.find((c: any) => c.body === "Agreed, keeping it.");
    expect((await ben(`/api/docs/${doc.id}/comments/${annsReply.id}`, { body: "hijack" }, "PUT")).status).toBe(403);
    expect((await ann(`/api/docs/${doc.id}/comments/${annsReply.id}`, { body: "Agreed." }, "PUT")).data.threads[0].comments[1]).toMatchObject({ body: "Agreed." });
    // An editor who mentions someone gives them comment access.
    await ann(`/api/docs/${doc.id}/comments`, { body: "@cat@example.invalid can you check?", thread: t2.id });
    expect((await cat(`/api/docs/${doc.id}`)).data.role).toBe("comment");
  });

  it("lets an agent review a doc with anchored comments and work through them", async () => {
    const agent = await agentFor(ann);
    const { id } = (await agent.call("orbytlink__doc_create", { title: "Brief", content: "The project will leverage synergies to deliver value." })).structuredContent;
    const bad = await agent.call("orbytlink__doc_comment", { doc: id, action: "add", body: "x", quote: "not in the doc" });
    expect(bad.isError).toBe(true);
    const added = JSON.parse((await agent.call("orbytlink__doc_comment", { doc: id, action: "add", quote: "leverage synergies", body: "Vague: say what the project does, with a number." })).text);
    expect(added.threads[0]).toMatchObject({ quote: "leverage synergies", prefix: "The project will " });
    const thread = added.threads[0].id;
    await agent.call("orbytlink__doc_edit", { doc: id, edits: [{ find: "leverage synergies to deliver value", replace: "cut onboarding time from 5 days to 2" }] });
    await agent.call("orbytlink__doc_comment", { doc: id, action: "reply", thread, body: "Fixed." });
    const done = JSON.parse((await agent.call("orbytlink__doc_comment", { doc: id, action: "resolve", thread })).text);
    expect(done).toMatchObject({ open: 0, resolved: 1 });
  });

  it("ticks tasks from the page for editors only", async () => {
    const { data: doc } = await ann("/api/docs", { title: "Launch", content: "- [ ] Write post\n- [ ] Ship" });
    const r = await ann(`/api/docs/${doc.id}/tasks`, { index: 1, checked: true, baseVersion: 1 });
    expect(r.data).toMatchObject({ version: 2, content: "- [ ] Write post\n- [x] Ship" });
    expect((await ann(`/api/docs/${doc.id}/tasks`, { index: 0, checked: true, baseVersion: 1 })).status).toBe(409);
    await ann(`/api/docs/${doc.id}/shares`, { email: "ben@example.invalid", role: "comment", notify: false });
    expect((await ben(`/api/docs/${doc.id}/tasks`, { index: 0, checked: true })).status).toBe(403);
  });

  it("moves deleted docs to the owner's Trash, to restore or delete for good", async () => {
    const agent = await agentFor(ann);
    const { data: doc } = await ann("/api/docs", { title: "Old plan", content: "x" });
    await ann(`/api/docs/${doc.id}/comments`, { body: "note" });
    expect((await ann(`/api/docs/${doc.id}`, undefined, "DELETE")).data).toMatchObject({ deleted: true });
    expect((await ann(`/api/docs/${doc.id}`)).status).toBe(404);
    expect((await ann("/api/docs/trash")).data.docs).toMatchObject([{ id: doc.id, title: "Old plan" }]);
    expect((await ben(`/api/docs/${doc.id}/restore`, {})).status).toBe(404);
    expect(JSON.parse((await agent.call("orbytlink__doc_delete", { doc: doc.id, restore: true })).text)).toMatchObject({ restored: true, title: "Old plan" });
    expect((await ann(`/api/docs/${doc.id}`)).status).toBe(200);
    // Purging needs the doc in the Trash first, and removes everything.
    expect((await ann(`/api/docs/${doc.id}/purge`, undefined, "DELETE")).status).toBe(404);
    await ann(`/api/docs/${doc.id}`, undefined, "DELETE");
    expect((await ann(`/api/docs/${doc.id}/purge`, undefined, "DELETE")).data).toMatchObject({ purged: true });
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM doc_comments WHERE doc_id=?").get(doc.id)).toEqual({ n: 0 });
    expect((await ann("/api/docs/trash")).data.docs).toEqual([]);
    // Docs past 30 days are removed as the Trash is read.
    const { data: old } = await ann("/api/docs", { title: "Ancient", content: "x" });
    store.db.prepare("UPDATE docs SET deleted_at=? WHERE id=?").run(Date.now() - 31 * 86_400_000, old.id);
    expect((await ann("/api/docs/trash")).data.docs).toEqual([]);
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM docs WHERE id=?").get(old.id)).toEqual({ n: 0 });
  });

  it("downloads a doc for Word or as a web page", async () => {
    const { data: doc } = await ann("/api/docs", { title: "Spec", content: "# Spec\n\n| a | b |\n|--|--|\n| 1 | 2 |" });
    const word = await ann(`/api/docs/${doc.id}/markdown?format=word`);
    expect(word.headers["content-type"]).toContain("application/msword");
    expect(String(word.text ?? word.data)).toContain("<table>");
    const page = await ann(`/api/docs/${doc.id}/markdown?format=html`);
    expect(page.headers["content-disposition"]).toBe('attachment; filename="Spec.html"');
  });

  it("brings docs made before comments and link sharing forward", () => {
    const old = new Store(":memory:");
    old.db.exec(`CREATE TABLE docs(id TEXT PRIMARY KEY, workspace TEXT NOT NULL, title TEXT NOT NULL,
      owner_email TEXT NOT NULL, workspace_access TEXT NOT NULL DEFAULT 'none' CHECK(workspace_access IN ('none','view','edit')),
      version INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, deleted_at INTEGER);
    CREATE TABLE doc_shares(doc_id TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('view','edit')),
      shared_by TEXT NOT NULL, created_at INTEGER NOT NULL, emailed_at INTEGER, PRIMARY KEY(doc_id, email));
    INSERT INTO docs VALUES('abcdefgh12345678','w','Kept','a@example.invalid','view',1,1,1,'a@example.invalid',NULL);
    INSERT INTO doc_shares VALUES('abcdefgh12345678','b@example.invalid','edit','a@example.invalid',1,NULL);`);
    createApp(old);
    expect(old.db.prepare("SELECT title, workspace_access, link_access, link_role FROM docs").get()).toEqual({ title: "Kept", workspace_access: "view", link_access: "restricted", link_role: "view" });
    old.db.prepare("UPDATE doc_shares SET role='comment'").run();
    old.db.prepare("UPDATE docs SET workspace_access='comment'").run();
    expect(old.db.prepare("SELECT role FROM doc_shares").get()).toEqual({ role: "comment" });
    old.db.close();
  });

  it("offers the crisp-docs skill to agents and points the doc tools to it", async () => {
    const agent = await agentFor(ann);
    const { tools } = await agent.rpc("tools/list");
    const create = tools.find((t: any) => t.name === "orbytlink__doc_create");
    expect(create.description).toContain("crisp-docs");
    expect(create.inputSchema.properties.template.enum).toContain("postmortem");
    expect(tools.map((t: any) => t.name)).toContain("orbytlink__doc_comment");
    const skill = await agent.call("orbytlink__use_skill", { name: "crisp-docs" });
    expect(skill.text).toContain("Bottom line up front");
    expect(skill.text).toContain("Written for OrbytLink.");
    // The copy Claude Code uses while building matches the one agents get.
    const local = ".claude/skills/crisp-docs/SKILL.md";
    if (existsSync(local)) expect(readFileSync(local, "utf8")).toContain(crispDocsSkill.body);
  });
});
