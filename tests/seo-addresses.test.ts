import { expect, it } from "vitest";
import { askForAddresses, isRedirect, realAddresses } from "../server/seo/addresses";
import { answerOf, citedIn, rankIn } from "../server/seo/engine";
import { serpRows } from "../server/seo/service";

// Shapes from real results of December 2026, where every link is a Google redirect.
const goto = (id: string) => `https://google.com/goto?url=CAESbQHEIkXX${id}`;
const organic = (n: number, breadcrumb: string | null, name: string, extra = {}) => ({ type: "organic", rank_group: n, title: `Result ${n}`, domain: "google.com", url: goto(String(n)), breadcrumb, website_name: name, ...extra });
const page = (...items: any[]) => realAddresses([{ result: [{ item_types: ["organic"], items }] }])[0].result!;

it("asks for resolved links on live searches only", () => {
  expect(askForAddresses("/v3/serp/google/organic/live/advanced", [{ keyword: "a" }])).toEqual([{ keyword: "a", resolve_goto_urls: true }]);
  expect(askForAddresses("/v3/dataforseo_labs/google/keyword_ideas/live", [{ keyword: "a" }])).toEqual([{ keyword: "a" }]);
});

it("finds the real site behind Google's redirect, and never says google.com", () => {
  const r = page(
    organic(1, "https://www.toolify.ai › alternative › composio-mcp", "Toolify AI"),
    organic(2, null, "Acme", { url: "https://www.google.com/url?q=https://acme.example/pricing&sa=U" }),
    organic(3, "https://blog.shop.co.uk › a", "Shop", { url: "https://blog.shop.co.uk/a", domain: "blog.shop.co.uk" }),
    organic(4, null, "Somewhere"),
    organic(5, "20+ comments  ·  5 months ago", "Reddit\u00a0·\u00a0r/CFP"),
  );
  expect(serpRows(r).rows.map((x) => [x.domain, x.url, x.unknownAddress])).toEqual([
    ["www.toolify.ai", "", undefined],
    ["acme.example", "https://acme.example/pricing", undefined],
    ["blog.shop.co.uk", "https://blog.shop.co.uk/a", undefined],
    ["", "", true],
    ["reddit.com", "", undefined],
  ]);
  expect(JSON.stringify(r)).not.toMatch(/google\.com/);
  // Running it again (a cached answer) changes nothing.
  expect(realAddresses([{ result: structuredClone(r) }])[0].result).toEqual(r);
});

it("leaves Google's own pages as they are", () => {
  const own = "https://support.google.com/analytics/answer/1";
  expect(isRedirect(own)).toBe(false);
  expect(isRedirect("https://www.google.co.in/goto?url=x")).toBe(true);
  expect(isRedirect("https://google.com.evil.example/goto?url=x")).toBe(false);
  expect(page(organic(1, "https://support.google.com › analytics", "Google Help", { url: own, domain: "support.google.com" }))[0].items[0]).toMatchObject({ url: own, domain: "support.google.com" });
});

it("finds a site's rank through the redirect, and doesn't call an unknown result 'not ranking'", () => {
  const toolify = organic(1, "https://www.toolify.ai › x", "Toolify AI");
  expect(rankIn(page(toolify), "toolify.ai")).toMatchObject({ position: 1, url: null, unsure: false });
  expect(rankIn(page(structuredClone(toolify), organic(2, null, "?")), "acme.example")).toMatchObject({ position: null, unsure: true });
  expect(rankIn(page(organic(1, "https://other.example › x", "Other")), "acme.example")).toMatchObject({ position: null, unsure: false });
});

it("names the sites an AI overview cites, and says when it can't tell", () => {
  const ref = (source: string, id: string) => ({ type: "ai_overview_reference", source, domain: "google.com", url: goto(id), title: `About ${source}` });
  const r = page(
    { type: "ai_overview", markdown: `Try [Nango](${goto("z")})[[1]](${goto("y")}) or [Acme](https://acme.example/).`, references: [ref("YouTube", "a"), ref("Toolify AI", "b"), ref("tryglen.com", "c"), ref("Mystery Blog", "d")], items: [{ type: "ai_overview_element", references: [ref("YouTube", "a")] }] },
    organic(1, "https://www.toolify.ai › x", "Toolify AI"),
  );
  const a = answerOf("google_ai_overview", r);
  expect(a.text).toBe("Try Nango[1] or [Acme](https://acme.example/).");
  expect(a.sources.map((s) => s.domain)).toEqual(["youtube.com", "toolify.ai", "tryglen.com", "", "acme.example"]);
  expect(citedIn(a.sources, "toolify.ai")).toBe(true);
  expect(citedIn(a.sources, "rival.example")).toBeNull();
  expect(citedIn(a.sources.filter((s) => s.domain), "rival.example")).toBe(false);
});
