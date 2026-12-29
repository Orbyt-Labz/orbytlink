import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse } from "node-html-parser";
import { expect, it } from "vitest";
import { activePlans } from "../server/plans";
import { catalog } from "../src/catalog";

// The public site as it is served, without JavaScript.
const LANDING = join(__dirname, "../landing");
const posts = readdirSync(join(LANDING, "blog"), { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== "images").map((d) => `blog/${d.name}/index.html`);
const files = [...readdirSync(LANDING).filter((f) => f.endsWith(".html") && !["404.html", "index-old.html", "index-v1.html"].includes(f)), "blog/index.html", ...posts];
const read = (f: string) => readFileSync(join(LANDING, f), "utf8");
const address = (f: string) => `https://orbytlink.com/${f.replace(/index\.html$/, "").replace(/\.html$/, "")}`;

it.each(files)("%s: clean links, its own canonical, and a way to the docs", (file) => {
  const page = parse(read(file));
  const links = page.querySelectorAll("a[href]").map((a) => a.getAttribute("href")!);
  expect(links.filter((h) => /\.html([?#]|$)/.test(h) && (!/^https?:/.test(h) || h.startsWith("https://orbytlink.com")))).toEqual([]);
  expect(page.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(address(file));
  expect(page.querySelector('meta[property="og:url"]')?.getAttribute("content")).toBe(address(file));
  for (const s of page.querySelectorAll('script[type="application/ld+json"]')) expect(s.text).not.toMatch(/orbytlink\.com\/[^"]*\.html/);
  expect(links).toContain("/docs");
});

it("the sitemap and llms.txt list only clean addresses, and the sitemap lists every page", () => {
  const listed = [...read("sitemap.xml").matchAll(/<loc>([^<]+)/g)].map((m) => m[1]);
  expect(listed.sort()).toEqual(files.map(address).sort());
  expect(read("llms.txt")).not.toMatch(/orbytlink\.com\/\S*\.html/);
});

it.each([["skills", ".item-title"], ["tools", ".tool-name"], ["models", ".model-name"], ["workflows", ".item-title"]])("/%s has its whole list and an introduction in the source", (view, name) => {
  const window: any = {};
  for (const f of ["catalog-data.js", "model-data.js"]) new Function("window", read(f))(window);
  const items: any[] = view === "models" ? window.orbytModels.models : window.orbytCatalog[view];
  const page = parse(read(`${view}.html`));
  // Out of date? Run: npm run landing
  expect(page.querySelectorAll(`#catalog-results ${name}`).map((n) => n.text.trim()).sort()).toEqual(items.map((i) => i.name.trim()).sort());
  const words = page.querySelector(".catalog-intro")!.text.trim().split(/\s+/).length;
  expect(words).toBeGreaterThanOrEqual(100);
  expect(words).toBeLessThanOrEqual(150);
  if (view === "tools") for (const c of catalog) expect(page.querySelector("#catalog-results")!.text).toContain(c.description);
});

it("no page says OrbytLink is free, in early access or has no subscription, and the plan matches the app", () => {
  const stale = /early.access|gateway is free|free gateway|create a free account|no subscriptions?|no plans|seats or plans|nothing renews|never charged automatically/i;
  for (const f of [...files, "llms.txt", "blog/rss.xml"]) expect(read(f).match(stale)?.[0], f).toBeUndefined();
  const [core] = activePlans();
  for (const f of ["index.html", "pricing.html", "terms.html", "llms.txt"]) {
    expect(read(f)).toContain(`$${core.priceUsd} a month`);
    expect(read(f)).toContain(`$${core.includedCreditUsd} of credit each`);
  }
});
