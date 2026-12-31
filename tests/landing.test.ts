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

it("the menu's Pricing link scrolls on the home page and opens the pricing page everywhere else", () => {
  const links = (f: string) => parse(read(f)).querySelectorAll(".nav a, .mobile-nav a").filter((a) => a.text === "Pricing").map((a) => a.getAttribute("href"));
  expect(links("index.html")).toEqual(["#pricing", "#pricing"]);
  expect(parse(read("index.html")).querySelector("section#pricing")).toBeTruthy();
  for (const f of ["tools.html", "models.html", "find-customers.html"]) expect(links(f), f).toEqual(["/pricing", "/pricing"]);
});

it("the home and pricing pages sell what the app sells, and give no price for Managed", () => {
  const [core] = activePlans();
  for (const f of ["index.html", "pricing.html"]) {
    const page = parse(read(f)), cards = page.querySelectorAll(".price-card"), named = (n: string) => cards.find((c) => c.querySelector("h3")!.text === n)!;
    expect(read(f).match(/early.access|no subscriptions?|no seats|no plans|seats or plans|nothing renews|never expires/i)?.[0], f).toBeUndefined();
    expect(named("Core").text).toContain(`$${core.priceUsd} a month per workspace`);
    expect(named("Core").text).toContain(`$${core.includedCreditUsd} of credit every month`);
    expect(named("Managed").text).not.toMatch(/[$₹\d]/);
    expect(named("Managed").querySelector("a")!.getAttribute("href")).toBe("/contact");
  }
});
