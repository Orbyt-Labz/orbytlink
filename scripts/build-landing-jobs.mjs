// Writes landing/find-customers.html, run-campaigns.html and connect-claude-to-apollo-and-hubspot.html. The header, icons and footer come
// from the catalog pages, so the site has one of each. Run with: npm run landing
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { withMenu } from "./build-landing-pages.mjs";

const LANDING = join(dirname(fileURLToPath(import.meta.url)), "../landing");
const APP = "https://app.orbytlink.com/";
const shell = readFileSync(join(LANDING, "tools.html"), "utf8");
const between = (a, b) => shell.slice(shell.indexOf(a), shell.indexOf(b, shell.indexOf(a)) + b.length);
const icon = shell.match(/<link rel="icon"[^>]*>/)[0];

const pages = [
  {
    slug: "find-customers",
    title: "Find customers from Claude | Orbytlink",
    description: "Tell Claude who you sell to and get a list of matching people with work emails, saved and ready for your next campaign.",
    h1: "Find customers from Claude",
    intro: "Tell Claude who you sell to. Orbytlink finds matching people, adds their work emails and keeps the list ready for your next campaign.",
    steps: [
      ["Describe your customer", "Say it in plain words: their role, industry, company size and place."],
      ["See the price, then run it", "One search looks for up to 50 people. You see the most it can cost before it starts."],
      ["Get a saved list", "People with a work email are saved to a named list, without anyone on your do-not-contact list."],
    ],
    demo: {
      ask: "Find 50 heads of growth at US software companies with 20 to 200 people.",
      lines: [
        ["people_search", "heads of growth, US software", "ok", "done"],
        ["email_find", "work emails", "ok", "done"],
        ["outreach", "saved as growth-leads-us", "ok", "list ready"],
      ],
      table: [
        ["Jordan Example", "Head of Growth, Northpine", "jordan@northpine.example.com"],
        ["Sam Sample", "VP Growth, Tallgrass", "sam@tallgrass.example.com"],
        ["Alex Placeholder", "Growth Lead, Brightloop", "alex@brightloop.example.com"],
      ],
    },
    blockTitle: "The data you can add",
    points: [
      ["On every list", "Name, work email, LinkedIn profile, company website and a short summary of the person."],
      ["From your own files", "Import a CSV with any columns you like, such as plan, region or last contact."],
      ["From tools you already pay for", 'Connect Apollo, Clay, Hunter and others from the <a href="/tools">catalog</a>, and Claude can use them too.'],
    ],
    controlTitle: "You control the cost and the contact",
    controls: [
      ["Price first", "Each search shows the most it can cost. It is paid from your prepaid credit."],
      ["A monthly limit", "Workspace admins can cap what the workspace spends in a month."],
      ["Nothing is sent", "Building a list never emails anyone. Campaign emails wait for your approval unless you turn that off."],
    ],
    questions: [
      ["Will every person have an email?", "No. People whose work email can't be found are left out of the list, so it can be shorter than the number you asked for."],
      ["Where does the data come from?", "From business data providers that OrbytLink calls for you. Check important details before you rely on them."],
      ["Can I use a list I already have?", "Yes. Import it as a CSV, or ask Claude to add the rows for you."],
      ["Do I need a CRM?", "No. Lists live in OrbytLink. You can connect a CRM such as HubSpot if you use one."],
      ["Does it only work with Claude?", "No. ChatGPT, Cursor and any other agent that supports MCP can do the same."],
    ],
    next: ["Ready to write to them?", "/run-campaigns", "See how campaigns work"],
    end: "Tell Claude who you sell to.",
  },
  {
    slug: "run-campaigns",
    title: "Run email campaigns from Claude | Orbytlink",
    description: "Claude writes an email for each lead and you approve it. Orbytlink sends it from your own Gmail and follows up until they reply.",
    h1: "Run campaigns from Claude",
    intro: "Claude writes an email for each lead. You approve it, and Orbytlink sends it from your own Gmail and follows up until they reply.",
    steps: [
      ["Pick a list and say what you offer", "Use a list you built or imported. Tell Claude what you offer and what you want people to do."],
      ["Approve the emails", "Every email waits in a review queue. Edit it, approve it or skip that person."],
      ["Orbytlink sends and follows up", "Emails go out from your Gmail in the hours you set. Replies show up in one place."],
    ],
    demo: {
      ask: "Write a campaign for the growth-leads-us list. Hold every email for me.",
      lines: [
        ["outreach.create_campaign", "three emails", "ok", "done"],
        ["outreach.add_leads", "growth-leads-us", "ok", "done"],
        ["outreach.start_campaign", "", "wait", "waiting for your approval"],
      ],
      table: [
        ["jordan@northpine.example.com", "Your onboarding emails", "Needs approval"],
        ["sam@tallgrass.example.com", "A question about trial signups", "Needs approval"],
        ["alex@brightloop.example.com", "Growth hiring at Brightloop", "Needs approval"],
      ],
    },
    blockTitle: "What you control",
    points: [
      ["Approval", "Each email waits for a person by default. You can turn review off for a campaign once you trust it."],
      ["Daily limits", "Set how many emails a campaign and each mailbox can send in a day."],
      ["Sending hours", "Choose the days, the hours and the time zone. Nothing goes out outside them."],
      ["Unsubscribes", "Emails carry an unsubscribe link by default. Anyone who uses it goes on your do-not-contact list."],
    ],
    controlTitle: "Follow-ups stop on their own",
    controls: [
      ["When someone replies", "Their remaining follow-ups are cancelled and the reply is there for you to answer."],
      ["When an email bounces", "The address is marked and left out of later campaigns."],
      ["When someone unsubscribes", "They get nothing more from any campaign in your workspace."],
    ],
    questions: [
      ["Do I need a paid plan?", 'Yes. Email campaigns are part of the Core plan. See <a href="/pricing">pricing</a>.'],
      ["Which mailboxes can I send from?", "Gmail. You sign in with Google and emails are sent from your own address."],
      ["Can Claude send without me?", "Only if you turn off review for a campaign. With it on, nothing goes out until the email is approved."],
      ["Does each lead get a different email?", "They can. Use one template with details such as first name, or let AI write each email from what is known about the person."],
      ["Where do I read replies?", "In Gmail as usual, and in Outreach in OrbytLink, or ask Claude to read them to you."],
      ["Can I stop a campaign?", "Yes, at any time. Pausing stops new emails, and replies are still recorded."],
    ],
    next: ["Need people to write to?", "/find-customers", "See how to find customers"],
    end: "Write the first campaign with Claude.",
  },
  {
    slug: "connect-claude-to-apollo-and-hubspot",
    title: "Connect Claude to Apollo and HubSpot | Orbytlink",
    description: "Connect Apollo and HubSpot to Orbytlink once, add one link to Claude, and ask for work that uses both.",
    h1: "Connect Claude to Apollo and HubSpot",
    intro: "Connect Apollo and HubSpot to Orbytlink once, then add one link to Claude. Claude can then use both in the same request.",
    points: [
      ["Search and enrich in Apollo", "Claude can search prospects, and enrich contacts and companies, with your own Apollo account."],
      ["Look things up in HubSpot", "Claude can read your contacts, companies and deals."],
      ["Suggest HubSpot updates", "Claude can suggest a change. It waits in Approvals until a person approves it."],
      ["Keep keys away from Claude", "Your Apollo sign-in and HubSpot token are stored encrypted by OrbytLink. Claude never sees them."],
    ],
    blockTitle: "What it does",
    pointsFirst: true,
    stepsTitle: "Set it up",
    steps: [
      ["Connect Apollo", "In OrbytLink, open Catalog → MCP servers → Apollo.io and sign in with Apollo."],
      ["Connect HubSpot", "Create a private app in HubSpot and copy its access token. In OrbytLink, open Catalog → APIs → HubSpot and paste it."],
      ["Add OrbytLink to Claude", "In Claude, open Settings → Connectors, add a custom connector, paste <code>https://app.orbytlink.com/mcp</code>, then sign in and approve access."],
    ],
    controlTitle: "Three things to ask",
    controls: [
      ["Check before you prospect", "“Find heads of sales at fintech companies in Germany in Apollo, and tell me which ones are already in HubSpot.”"],
      ["Fill the gaps", "“Find HubSpot contacts at northpine.example.com with no job title. Look them up in Apollo and suggest the missing titles.”"],
      ["Prepare for a deal", "“For our open deal with Northpine in HubSpot, find two more people in Apollo who work in finance there.”"],
    ],
    questions: [
      ["What do I need in Apollo?", "An active Apollo account with credits. Apollo says free accounts on a personal email can't use people or company search."],
      ["What access does the HubSpot token need?", "Give the private app read access to contacts, companies and deals. Add write access if you want to approve updates from OrbytLink."],
      ["Can Claude change HubSpot by itself?", "Not at first. HubSpot connects as read only, and suggested updates wait for a person. An admin can allow Claude to write directly."],
      ["Can Claude change things in Apollo?", "Yes, Apollo's connection can read and change records. You can turn off any Apollo tool you don't want Claude to use."],
      ["Who pays for Apollo searches?", "They use the credits in your own Apollo account."],
    ],
    next: ["No Apollo account?", "/find-customers", "Find customers with OrbytLink's own data"],
    end: "Connect both, then ask Claude.",
  },
];

const signup = (cls = "") => `<a class="btn btn-primary btn-lg${cls}" href="${APP}">Create your workspace <svg width="20" height="20" aria-hidden="true"><use href="#i-arrow"/></svg></a>`;
const cards = (items) => items.map(([h, t]) => `<div class="price-card"><h3 class="title-2">${h}</h3><p class="body-3">${t}</p></div>`).join("\n        ");

const steps = (p) => `  <section class="job-sec"><div class="wrap">
    <h2 class="heading-3">${p.stepsTitle || "How it works"}</h2>
    <ol class="steps">
      ${p.steps.map(([h, t], i) => `<li class="step"><span class="n">${i + 1}</span><h3 class="title-2">${h}</h3><p class="body-3">${t}</p></li>`).join("\n      ")}
    </ol>
  </div></section>
`;
const demo = (p) => `  <section class="job-sec"><div class="wrap">
    <div class="job-demo">
      <div class="term">
        <div class="ln show"><div class="t ask">${p.demo.ask}</div></div>
        ${p.demo.lines.map(([tool, arg, cls, r]) => `<div class="ln show"><span class="k">↳</span><div class="t tool">${tool} <span class="arg">${arg}</span></div><span class="r ${cls}">${r}</span></div>`).join("\n        ")}
      </div>
      <ul class="job-rows">
        ${p.demo.table.map((r) => `<li>${r.map((c) => `<span>${c}</span>`).join("")}</li>`).join("\n        ")}
      </ul>
      <p class="caption-5">Illustration. The people and companies are made up.</p>
    </div>
  </div></section>
`;
const points = (p) => `  <section class="job-sec"><div class="wrap">
    <h2 class="heading-3">${p.blockTitle}</h2>
    <div class="job-cards-${p.points.length}">
        ${cards(p.points)}
    </div>
  </div></section>
`;

for (const p of pages) {
  const url = `https://orbytlink.com/${p.slug}`;
  const html = withMenu(`<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${p.title}</title>
<meta name="description" content="${p.description}">
<link rel="canonical" href="${url}">
<meta property="og:title" content="${p.title}">
<meta property="og:description" content="${p.description}">
<meta property="og:type" content="website">
<meta property="og:url" content="${url}">
<meta property="og:image" content="https://orbytlink.com/og-image.png?v=2">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="OrbytLink: the self optimizing workspace for AI agents.">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${p.title}">
<meta name="twitter:description" content="${p.description}">
<meta name="twitter:image" content="https://orbytlink.com/og-image.png?v=2">
<meta name="theme-color" content="#000000">
${icon}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700&display=swap" rel="stylesheet">
<script>document.documentElement.dataset.theme = "light";</script>
<link rel="stylesheet" href="redesign.css">
<link rel="stylesheet" href="catalog.css">
<link rel="stylesheet" href="home.css">
<link rel="stylesheet" href="job.css">
<link rel="stylesheet" href="nav.css">
</head><body class="job">
<a class="skip-link" href="#content">Skip to content</a>
${between('<svg width="0" height="0"', "</defs>\n</svg>")}
${between('<header class="site-header">', "</header>").replace('href="./#access"', `href="${APP}"`)}
${between('<nav class="mobile-nav"', "</nav>")}
<main id="content" tabindex="-1">
  <section class="job-hero"><div class="wrap">
    <h1 class="heading-1">${p.h1}</h1>
    <p class="lead-lg">${p.intro}</p>
    ${signup()}
  </div></section>
${p.pointsFirst ? points(p) + steps(p) : steps(p) + demo(p) + points(p)}  <section class="job-sec"><div class="wrap">
    <h2 class="heading-3">${p.controlTitle}</h2>
    <div class="job-cards-${p.controls.length}">
        ${cards(p.controls)}
    </div>
  </div></section>
  <section class="job-sec"><div class="wrap qa">
    <h2 class="heading-3">Questions</h2>
    <div class="qa-list">
      ${p.questions.map(([q, a]) => `<details><summary>${q}</summary><p class="body-3">${a}</p></details>`).join("\n      ")}
    </div>
  </div></section>
  <section class="end"><div class="wrap"><div class="end-card">
    <h2 class="heading-2">${p.end}</h2>
    <p class="lead-lg">Create a workspace and paste one link into Claude.</p>
    ${signup()}
    <p class="signup-note">${p.next[0]} <a href="${p.next[1]}">${p.next[2]}</a></p>
  </div></div></section>
</main>
${between('<footer class="catalog-footer">', "</footer>")}
<script src="job.js" defer></script>
<script src="nav.js" defer></script>
<script src="/ref.js" defer></script>
<script src="/analytics.js" defer></script>
</body></html>
`, `/${p.slug}`);
  writeFileSync(join(LANDING, `${p.slug}.html`), html);
  console.log(`${p.slug}.html`);
}
