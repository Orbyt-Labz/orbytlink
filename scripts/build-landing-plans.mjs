// The two ways to pay, written into every page that names them, between <!-- plan:NAME --> markers.
// To take pay as you go off the whole site: set PAYG to false and run npm run landing.
// The facts match server/plans.ts (tests/landing.test.ts checks them).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PAYG = true;
const LANDING = join(dirname(fileURLToPath(import.meta.url)), "../landing");
const core = "Adds email campaigns, scheduled SEO tracking and scheduled workflows.";
const credit = "Includes $15 of credit each month for data and AI.";
const payg = "Connect apps, run workflows by hand, and pay for the data and AI you use from prepaid credit.";
const price = "$110 a month";
const link = '<a href="/pricing">pricing</a>';

const text = {
  // pricing.html
  intro: PAYG
    ? "There are two ways to pay for OrbytLink: pay as you go with no monthly fee, or Core at $110 a month."
    : "OrbytLink's plan is Core: $110 a month for each workspace.",
  cards: `
        <div class="price-grid">${PAYG ? `
          <div class="price-card"><h3>Pay as you go</h3><div class="price">No monthly fee</div><p>${payg}</p></div>` : ""}
          <div class="price-card"><h3>Core</h3><div class="price">${price}</div><p>${PAYG ? `Everything in pay as you go. ${core}` : `Connect apps and run workflows. ${core}`} ${credit}</p></div>
        </div>
        `,
  // index.html
  "home-head": `<h2 class="heading-2" style="margin-top:16px">${PAYG ? "Two ways to pay." : "One plan for your workspace."}</h2>
        <p class="lead-lg">${PAYG ? "Start with no monthly fee, or add campaigns and schedules with Core." : "Core covers your whole workspace."}</p>`,
  "home-cards": `
      <div class="blk-body price two">${PAYG ? `
        <div class="price-card rv" style="--d:0ms"><span class="caption-3">Pay as you go</span><span class="amt">No monthly fee</span><p class="body-3">${payg}</p></div>` : ""}
        <div class="price-card hl rv" style="--d:100ms"><span class="caption-3">Core</span><span class="amt">${price}</span><p class="body-3">${core} ${credit}</p></div>
      </div>
      `,
  "home-faq": `${PAYG ? "You can pay as you go with no monthly fee, using prepaid credit for data and AI. " : ""}Core is $110 a month for each workspace, with $15 of credit each month${PAYG ? ", and adds email campaigns, scheduled SEO tracking and scheduled workflows" : ""}. See <a href="/pricing" style="color:var(--accent)">pricing</a>.`,
  // the rest
  about: `${PAYG ? "Pay as you go with no monthly fee, or choose Core" : "Core is one plan"} at $110 a month. Data and AI are paid from credit. See ${link}.`,
  llms: `${PAYG ? "pay as you go with no monthly fee, or Core" : "Core"} at $110 a month with $15 of credit each month; Core adds email campaigns, scheduled SEO tracking and scheduled workflows; AI models at provider cost, plus an 8% payment fee when buying credit`,
  terms: `${PAYG ? "You can use OrbytLink with no monthly fee and pay for data and AI from prepaid credit. " : ""}The Core plan costs $110 a month for each workspace, plus any tax shown at checkout.`,
};
const describe = `${PAYG ? "Pay as you go with no monthly fee, or Core" : "OrbytLink Core is"} ${PAYG ? "at " : ""}$110 a month with campaigns, scheduled SEO tracking and scheduled workflows. AI models at provider cost.`;

const used = new Set();
for (const file of ["pricing.html", "index.html", "about.html", "terms.html", "llms.txt"]) {
  const path = join(LANDING, file);
  let page = readFileSync(path, "utf8").replace(/<!-- plan:([a-z-]+) -->[\s\S]*?<!-- \/plan -->/g, (_, name) => {
    if (!(name in text)) throw new Error(`${file}: no plan text called ${name}`);
    used.add(name);
    return `<!-- plan:${name} -->${text[name]}<!-- /plan -->`;
  });
  if (file === "pricing.html") page = page.replace(/(<meta (?:name|property)="(?:og:|twitter:)?description" content=")[^"]*/g, (_, start) => start + describe);
  writeFileSync(path, page);
}
for (const name of Object.keys(text)) if (!used.has(name)) throw new Error(`No page has the ${name} plan text`);
console.log(`Plans written (${PAYG ? "Core and pay as you go" : "Core only"})`);
