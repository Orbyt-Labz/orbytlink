// The ways to pay, written into pricing.html and the home page between <!-- plan:NAME --> markers.
// To take pay as you go off both pages: set PAYG to false and run npm run landing.
// The facts match server/plans.ts (tests/landing.test.ts checks them).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PAYG = true;
const LANDING = join(dirname(fileURLToPath(import.meta.url)), "../landing");

const plans = [
  PAYG && {
    name: "Pay as you go",
    amount: "No monthly fee",
    points: ["Connect your apps and run workflows by hand", "Pay for data and AI models from prepaid credit, at the current prices"],
    limit: "Campaigns, scheduled tracking and scheduled workflows need Core",
  },
  {
    name: "Core",
    amount: "$110",
    per: "a month per workspace",
    main: true,
    points: ["$15 of credit every month, for data and AI models", "Email campaigns from your own Gmail", "Scheduled SEO and AI search tracking", "Scheduled workflows", "Connected apps, skills and docs"],
  },
  {
    name: "Managed",
    amount: "Contact sales",
    points: ["We set up your customer-finding and campaign workflows, and look after them for you", "Everything in Core"],
    sales: true,
  },
].filter(Boolean);

const list = (p) => `${p.points.map((t) => `<li>${t}</li>`).join("")}${p.limit ? `<li class="limit">${p.limit}</li>` : ""}`;
const amount = (p, tag, name) => `<${tag} class="${name}">${p.amount}${p.per ? ` <small>${p.per}</small>` : ""}</${tag}>`;
const button = (p, signup, plain, main) => `<a class="btn ${p.main ? main : plain}" href="${p.sales ? "/contact" : signup}">${p.sales ? "Contact sales" : "Get started"}</a>`;
const columns = plans.length === 2 ? " two" : "";

const text = {
  // pricing.html
  intro: PAYG
    ? "Pay as you go with no monthly fee, choose Core for campaigns and schedules, or have us set it up and look after it for you."
    : "Choose Core for your workspace, or have us set it up and look after it for you.",
  cards: `
      <div class="price-grid${columns}">
${plans.map((p) => `        <div class="price-card${p.main ? " main" : ""}"><h3>${p.name}</h3>${amount(p, "div", "price")}<ul>${list(p)}</ul>${button(p, "/#access", "alt", "")}</div>`).join("\n")}
      </div>
      `,
  // index.html
  "home-head": `<h2 class="heading-2" style="margin-top:16px">${PAYG ? "Pay as you go,<br>or go with Core." : "One plan for<br>your workspace."}</h2>
        <p class="lead-lg">${PAYG ? "Start with no monthly fee. Move to Core when you want campaigns and schedules." : "Core covers your workspace, with campaigns and schedules included."}</p>`,
  "home-cards": `
      <div class="blk-body price${columns}">
${plans.map((p, i) => `        <div class="price-card${p.main ? " hl" : ""} rv" style="--d:${i * 100}ms"><h3 class="caption-3">${p.name}</h3>${amount(p, "span", "amt")}<ul class="ticks">${list(p)}</ul>${button(p, "#access", "btn-secondary", "btn-primary")}</div>`).join("\n")}
      </div>
      `,
  "home-faq": `${PAYG ? "You can pay as you go with no monthly fee, and pay for data and AI models from prepaid credit. " : ""}Core is $110 a month per workspace, with $15 of credit every month, email campaigns, scheduled tracking and scheduled workflows. If you'd like us to set up and look after your workflows, <a href="/contact" style="color:var(--accent)">contact sales</a>. See <a href="/pricing" style="color:var(--accent)">pricing</a>.`,
};
const description = `${PAYG ? "Pay as you go with no monthly fee, or choose Core at $110 a month per workspace" : "OrbytLink Core is $110 a month per workspace"}, with campaigns, scheduled tracking and scheduled workflows.`;

const used = new Set();
for (const file of ["pricing.html", "index.html"]) {
  const path = join(LANDING, file);
  let page = readFileSync(path, "utf8").replace(/<!-- plan:([a-z-]+) -->[\s\S]*?<!-- \/plan -->/g, (_, name) => {
    if (!(name in text)) throw new Error(`${file}: no plan text called ${name}`);
    used.add(name);
    return `<!-- plan:${name} -->${text[name]}<!-- /plan -->`;
  });
  if (file === "pricing.html") page = page.replace(/(<meta (?:name|property)="(?:og:|twitter:)?description" content=")[^"]*/g, (_, start) => start + description);
  writeFileSync(path, page);
}
for (const name of Object.keys(text)) if (!used.has(name)) throw new Error(`No page has the ${name} plan text`);
console.log(`Plans written: ${plans.map((p) => p.name).join(", ")}`);
