// Generated from bundled skills, verified connection presets and workflow templates.
window.orbytCatalog = {
  "skills": [
    {
      "name": "Internal comms",
      "category": "Communication",
      "description": "A set of resources to help me write all kinds of internal communications, using the formats that my company likes to use. Claude should use this skill whenever asked to write some sort of internal communications (status reports, leadership updates, 3P updates, company newsletters, FAQs, incident reports, project updates, etc.).",
      "source": "anthropics/skills",
      "url": "https://github.com/anthropics/skills/tree/ca45fc496a3436251f191354091d557da31c15b5/skills/internal-comms"
    },
    {
      "name": "Frontend design",
      "category": "Design",
      "description": "Guidance for distinctive, intentional visual design when building new UI or reshaping an existing one. Helps with aesthetic direction, typography, and making choices that don't read as templated defaults.",
      "source": "anthropics/skills",
      "url": "https://github.com/anthropics/skills/tree/ca45fc496a3436251f191354091d557da31c15b5/skills/frontend-design"
    },
    {
      "name": "Discernment check",
      "category": "Thinking",
      "description": "After you give a substantive answer or draft that the user may act on — advice or recommendations, drafted artifacts such as goals, plans, pitches, proposals, or emails, estimates or projections, analysis or interpretation of data, factual claims they may rely on, or a multi-step argument — invoke this skill BEFORE finalizing your reply and then, if it applies, append 2-3 short follow-up questions, each tied to something specific in what you just produced, that help the user check key facts, probe the reasoning or assumptions, and notice missing context. Do this at most once per conversation. Skip it when the user asked a trivial how-to or simple lookup, wants a purely educational explanation, asked you only to format, convert, or assemble a file from content they provided, is writing code they will run, is doing creative writing or casual chat, or already asked you to double-check, cite, or review — the skill file explains these boundaries and the exact output format.",
      "source": "anthropics/skills",
      "url": "https://github.com/anthropics/skills/tree/ca45fc496a3436251f191354091d557da31c15b5/skills/discernment-nudge"
    },
    {
      "name": "Grilling",
      "category": "Thinking",
      "description": "Grill the user relentlessly about a plan, decision, or idea. Use when the user wants to stress-test their thinking, or uses any 'grill' trigger phrases.",
      "source": "mattpocock/skills",
      "url": "https://github.com/mattpocock/skills/tree/a496f5513d4a4cf889bc48e189e579f4b0bdf6aa/skills/productivity/grilling"
    },
    {
      "name": "Handoff",
      "category": "Planning",
      "description": "Compact the current conversation into a handoff document for another agent to pick up.",
      "source": "mattpocock/skills",
      "url": "https://github.com/mattpocock/skills/tree/a496f5513d4a4cf889bc48e189e579f4b0bdf6aa/skills/productivity/handoff"
    },
    {
      "name": "Teach",
      "category": "Writing & learning",
      "description": "Teach the user a new skill or concept, within this workspace.",
      "source": "mattpocock/skills",
      "url": "https://github.com/mattpocock/skills/tree/a496f5513d4a4cf889bc48e189e579f4b0bdf6aa/skills/productivity/teach"
    },
    {
      "name": "Writing for agents",
      "category": "Writing & learning",
      "description": "Writing documents for agents. Use when creating or editing skills, or modifying AGENTS.md or CLAUDE.md.",
      "source": "mattpocock/skills",
      "url": "https://github.com/mattpocock/skills/tree/a496f5513d4a4cf889bc48e189e579f4b0bdf6aa/skills/productivity/writing-for-agents"
    },
    {
      "name": "Spec from conversation",
      "category": "Planning",
      "description": "Turn the current conversation into a spec and publish it to the project issue tracker: no interview, just synthesis of what you've already discussed.",
      "source": "mattpocock/skills",
      "url": "https://github.com/mattpocock/skills/tree/a496f5513d4a4cf889bc48e189e579f4b0bdf6aa/skills/engineering/to-spec"
    },
    {
      "name": "Tickets from a plan",
      "category": "Planning",
      "description": "Break a plan, spec, or the current conversation into a set of tracer-bullet tickets, each declaring its blocking edges, published to the configured tracker (edges as text in one file per ticket locally, or native blocking links on a real tracker).",
      "source": "mattpocock/skills",
      "url": "https://github.com/mattpocock/skills/tree/a496f5513d4a4cf889bc48e189e579f4b0bdf6aa/skills/engineering/to-tickets"
    },
    {
      "name": "Issue triage",
      "category": "Engineering",
      "description": "Move issues and external PRs through a state machine of triage roles, categorise, verify, grill if needed, and write agent-ready briefs.",
      "source": "mattpocock/skills",
      "url": "https://github.com/mattpocock/skills/tree/a496f5513d4a4cf889bc48e189e579f4b0bdf6aa/skills/engineering/triage"
    },
    {
      "name": "Test-driven development",
      "category": "Engineering",
      "description": "Test-driven development. Use when the user wants to build features or fix bugs test-first, mentions \"red-green-refactor\", or wants integration tests.",
      "source": "mattpocock/skills",
      "url": "https://github.com/mattpocock/skills/tree/a496f5513d4a4cf889bc48e189e579f4b0bdf6aa/skills/engineering/tdd"
    },
    {
      "name": "Code review",
      "category": "Engineering",
      "description": "Review the changes since a fixed point (commit, branch, tag, or merge-base) along two axes: Standards (does the code follow this repo's documented coding standards?) and Spec (does the code match what the originating issue/spec asked for?). Runs both reviews in parallel sub-agents and reports them side by side. Use when the user wants to review a branch, a PR, work-in-progress changes, or asks to \\\"review since X\\\".",
      "source": "mattpocock/skills",
      "url": "https://github.com/mattpocock/skills/tree/a496f5513d4a4cf889bc48e189e579f4b0bdf6aa/skills/engineering/code-review"
    },
    {
      "name": "Domain modeling",
      "category": "Engineering",
      "description": "Build and sharpen a project's domain model. Use when discussing codebase terminology, writing or editing a GLOSSARY.md, or recording or editing an ADR.",
      "source": "mattpocock/skills",
      "url": "https://github.com/mattpocock/skills/tree/a496f5513d4a4cf889bc48e189e579f4b0bdf6aa/skills/engineering/domain-modeling"
    },
    {
      "name": "Architecture review",
      "category": "Engineering",
      "description": "Scan a codebase for deepening opportunities, present them as a visual HTML report, then grill through whichever one you pick.",
      "source": "mattpocock/skills",
      "url": "https://github.com/mattpocock/skills/tree/a496f5513d4a4cf889bc48e189e579f4b0bdf6aa/skills/engineering/improve-codebase-architecture"
    },
    {
      "name": "Codebase design",
      "category": "Engineering",
      "description": "Shared vocabulary for designing deep modules. Use when the user wants to design or improve a module's interface, find deepening opportunities, decide where a seam goes, make code more testable or AI-navigable, or when another skill needs the deep-module vocabulary.",
      "source": "mattpocock/skills",
      "url": "https://github.com/mattpocock/skills/tree/a496f5513d4a4cf889bc48e189e579f4b0bdf6aa/skills/engineering/codebase-design"
    },
    {
      "name": "Prototype",
      "category": "Engineering",
      "description": "Build a throwaway prototype to answer a design question. Use when the user wants to sanity-check whether a state model or logic feels right, or explore what a UI should look like.",
      "source": "mattpocock/skills",
      "url": "https://github.com/mattpocock/skills/tree/a496f5513d4a4cf889bc48e189e579f4b0bdf6aa/skills/engineering/prototype"
    }
  ],
  "tools": [
    {
      "name": "Academic literature",
      "category": "Research & knowledge",
      "ready": false,
      "jobs": []
    },
    {
      "name": "AccuWeather",
      "category": "Maps, travel & weather",
      "ready": true,
      "jobs": [],
      "description": "Forecasts, current conditions and weather alerts from AccuWeather Core Weather."
    },
    {
      "name": "Ahrefs",
      "category": "Search & web data",
      "ready": false,
      "jobs": [
        "Track SEO and AI search"
      ]
    },
    {
      "name": "AI judgment",
      "category": "AI & content",
      "ready": false,
      "jobs": []
    },
    {
      "name": "AI Visibility / AEO",
      "category": "Search & web data",
      "ready": false,
      "jobs": [
        "Track SEO and AI search"
      ]
    },
    {
      "name": "Airbnb",
      "category": "Maps, travel & weather",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Airtable",
      "category": "Project management",
      "description": "Bases, tables and records.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Akta",
      "category": "Other APIs",
      "ready": true,
      "jobs": [],
      "description": "Search companies, pull structured profiles, monitor news and check hiring, traffic and review signals."
    },
    {
      "name": "Alpha Vantage",
      "category": "Finance & markets",
      "ready": true,
      "jobs": [],
      "description": "Stock, forex, crypto and economic data."
    },
    {
      "name": "Amazon",
      "category": "Shopping & marketplaces",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Anthropic",
      "category": "AI & content",
      "description": "Claude models through the Messages API.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "API Ninjas",
      "category": "Other APIs",
      "ready": true,
      "jobs": [],
      "description": "Query API Ninjas' data APIs (nutrition, exercises, finance, geography and more)."
    },
    {
      "name": "API-Sports",
      "category": "Other APIs",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Apify",
      "category": "Search & web data",
      "ready": true,
      "jobs": [],
      "description": "Run Apify Actors (scrapers and automations) and search the Actor store."
    },
    {
      "name": "Apollo.io",
      "category": "People & companies",
      "ready": true,
      "jobs": [
        "Find customers"
      ],
      "description": "Search prospects, enrich contacts and companies, manage sequences."
    },
    {
      "name": "Apple App Store",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Apple Maps",
      "category": "Maps, travel & weather",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Apple Music",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Artificial Analysis",
      "category": "AI & content",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Asana",
      "category": "Project management",
      "description": "Tasks, projects, workspaces and teams.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Atlassian (Jira & Confluence)",
      "category": "Project management",
      "ready": true,
      "jobs": [],
      "description": "Jira, Confluence, Jira Service Management, Bitbucket and more."
    },
    {
      "name": "Bing Keyword Data",
      "category": "Search & web data",
      "ready": false,
      "jobs": [
        "Track SEO and AI search"
      ]
    },
    {
      "name": "Black Forest Labs",
      "category": "AI & content",
      "ready": true,
      "jobs": [],
      "description": "Generate and edit images with the FLUX models."
    },
    {
      "name": "Bluesky",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Booking.com",
      "category": "Maps, travel & weather",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Bright Data",
      "category": "Search & web data",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Browser Use",
      "category": "Search & web data",
      "ready": true,
      "jobs": [],
      "description": "Runs browser automation tasks on Browser Use cloud browsers and returns the result."
    },
    {
      "name": "CarsXE",
      "category": "Maps, travel & weather",
      "ready": true,
      "jobs": [],
      "description": "Decode VINs and license plates and look up vehicle specs, market value, history, recalls and OBD codes."
    },
    {
      "name": "Clay",
      "category": "People & companies",
      "ready": true,
      "jobs": [
        "Find customers"
      ],
      "description": "Search and enrich people and companies and run your Clay workspace functions."
    },
    {
      "name": "ClickUp",
      "category": "Project management",
      "description": "Tasks, lists, spaces and time tracking.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Cloro",
      "category": "Search & web data",
      "ready": true,
      "jobs": [
        "Track SEO and AI search"
      ],
      "description": "Query ChatGPT, Perplexity, Gemini, Copilot, Grok, Google AI Mode, Google Search and Google News and get structured results."
    },
    {
      "name": "Cloudflare",
      "category": "Developer tools",
      "description": "Manage accounts, zones, Workers and DNS through the Cloudflare API.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "CoinGecko",
      "category": "Finance & markets",
      "ready": true,
      "jobs": [],
      "description": "Crypto prices, market data and on-chain data."
    },
    {
      "name": "Company data",
      "category": "People & companies",
      "ready": false,
      "jobs": [
        "Find customers"
      ]
    },
    {
      "name": "CompanyEnrich",
      "category": "People & companies",
      "ready": true,
      "jobs": [
        "Find customers"
      ],
      "description": "Enrich, search and find similar companies and people from a B2B database."
    },
    {
      "name": "Composio",
      "category": "Platforms",
      "ready": false,
      "jobs": [],
      "description": "One connection to 1,000+ apps. Composio runs each app’s sign-in and tools."
    },
    {
      "name": "ContactOut",
      "category": "People & companies",
      "ready": true,
      "jobs": [
        "Find customers"
      ],
      "description": "Search people and companies and reveal verified emails and phone numbers."
    },
    {
      "name": "Context.dev",
      "category": "Search & web data",
      "ready": true,
      "jobs": [],
      "description": "Web scraping, crawling, search and brand data tools for agents."
    },
    {
      "name": "Creators & influencers",
      "category": "Advertising & creators",
      "ready": false,
      "jobs": [
        "Run campaigns"
      ]
    },
    {
      "name": "Crunchbase",
      "category": "People & companies",
      "ready": false,
      "jobs": [
        "Find customers"
      ],
      "description": "Search Crunchbase company, funding, investor and people data."
    },
    {
      "name": "Crustdata",
      "category": "People & companies",
      "ready": true,
      "jobs": [
        "Find customers"
      ],
      "description": "Live company and people data from Crustdata for search and enrichment."
    },
    {
      "name": "Crypto Market Data",
      "category": "Finance & markets",
      "ready": false,
      "jobs": []
    },
    {
      "name": "DataForSEO",
      "category": "Search & web data",
      "ready": true,
      "jobs": [
        "Track SEO and AI search"
      ],
      "description": "SERP, keyword and backlink data."
    },
    {
      "name": "Deepgram",
      "category": "AI & content",
      "ready": false,
      "jobs": []
    },
    {
      "name": "DeepSeek",
      "category": "AI & content",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Discord",
      "category": "Communication",
      "description": "Guilds, channels, messages and members.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "DuckDuckGo SERP",
      "category": "Search & web data",
      "ready": false,
      "jobs": [
        "Track SEO and AI search"
      ]
    },
    {
      "name": "eBay",
      "category": "Shopping & marketplaces",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Economic indicators",
      "category": "Finance & markets",
      "ready": false,
      "jobs": []
    },
    {
      "name": "ElevenLabs",
      "category": "AI & content",
      "ready": true,
      "jobs": [],
      "description": "Manage voice agents and generate text to speech."
    },
    {
      "name": "EODHD APIs",
      "category": "Finance & markets",
      "ready": true,
      "jobs": [],
      "description": "Stock prices, fundamentals, and financial market data from EODHD."
    },
    {
      "name": "Etsy",
      "category": "Shopping & marketplaces",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Exa",
      "category": "Search & web data",
      "ready": true,
      "jobs": [],
      "description": "Web search, page fetching and a research agent."
    },
    {
      "name": "Facebook",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Fal.ai",
      "category": "AI & content",
      "ready": true,
      "jobs": [],
      "description": "Generate images, video and audio with fal's hosted models."
    },
    {
      "name": "Finnhub",
      "category": "Finance & markets",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Firecrawl",
      "category": "Search & web data",
      "ready": true,
      "jobs": [],
      "description": "Scrape, crawl, search and extract web pages into clean data."
    },
    {
      "name": "Fish Audio",
      "category": "AI & content",
      "ready": true,
      "jobs": [],
      "description": "Generate speech, search and clone voices, and transcribe audio with Fish Audio."
    },
    {
      "name": "GitHub",
      "category": "Jobs & developer tools",
      "description": "Repositories, issues, pull requests and more.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "GitLab",
      "category": "Developer tools",
      "description": "Projects, merge requests, pipelines and issues.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Glassdoor",
      "category": "Jobs & developer tools",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Gmail",
      "category": "Communication",
      "ready": true,
      "jobs": [
        "Run campaigns"
      ],
      "description": "Search, read and draft email."
    },
    {
      "name": "Google Ads",
      "category": "Advertising & creators",
      "ready": false,
      "jobs": [
        "Run campaigns"
      ]
    },
    {
      "name": "Google Analytics (GA4)",
      "category": "Search & web data",
      "ready": true,
      "jobs": [
        "Track SEO and AI search"
      ]
    },
    {
      "name": "Google Business Profile",
      "category": "Search & web data",
      "ready": false,
      "jobs": [
        "Track SEO and AI search"
      ]
    },
    {
      "name": "Google Calendar",
      "category": "Calendar & contacts",
      "ready": false,
      "jobs": [],
      "description": "Check availability and read events."
    },
    {
      "name": "Google Chat",
      "category": "Communication",
      "ready": false,
      "jobs": [],
      "description": "Read spaces and messages, post messages."
    },
    {
      "name": "Google Classroom",
      "category": "Education",
      "ready": false,
      "jobs": [],
      "description": "Courses, rosters, announcements and coursework."
    },
    {
      "name": "Google Contacts",
      "category": "Calendar & contacts",
      "ready": false,
      "jobs": [],
      "description": "Look up people and contacts (People API)."
    },
    {
      "name": "Google Docs",
      "category": "Documents & files",
      "ready": false,
      "jobs": [],
      "description": "Read and edit Google Docs."
    },
    {
      "name": "Google Drive",
      "category": "Documents & files",
      "ready": false,
      "jobs": [],
      "description": "Search, read and organise files in Drive."
    },
    {
      "name": "Google Gemini",
      "category": "AI & content",
      "description": "Gemini models through the Gemini API.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Google Keyword Data",
      "category": "Search & web data",
      "ready": false,
      "jobs": [
        "Track SEO and AI search"
      ]
    },
    {
      "name": "Google Maps",
      "category": "Maps, travel & weather",
      "ready": true,
      "jobs": [],
      "description": "Search places, look up weather and compute routes with Google Maps data (Grounding Lite)."
    },
    {
      "name": "Google Play",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Google Search Console",
      "category": "Search & web data",
      "ready": true,
      "jobs": [
        "Track SEO and AI search"
      ]
    },
    {
      "name": "Google Sheets",
      "category": "Documents & files",
      "ready": false,
      "jobs": [],
      "description": "Read and update spreadsheets."
    },
    {
      "name": "Google Slides",
      "category": "Documents & files",
      "ready": false,
      "jobs": [],
      "description": "Read and edit presentations."
    },
    {
      "name": "Google Tag Manager",
      "category": "Search & web data",
      "ready": false,
      "jobs": [
        "Track SEO and AI search"
      ]
    },
    {
      "name": "GraphHopper",
      "category": "Maps, travel & weather",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Groq",
      "category": "AI & content",
      "description": "Fast inference with an OpenAI-compatible API.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Hacker News",
      "category": "Jobs & developer tools",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Health & biomedical",
      "category": "Research & knowledge",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Higgsfield",
      "category": "AI & content",
      "ready": true,
      "jobs": [],
      "description": "Generate and edit images and videos with Higgsfield's models."
    },
    {
      "name": "Home Depot",
      "category": "Shopping & marketplaces",
      "ready": false,
      "jobs": []
    },
    {
      "name": "HTML/CSS to Image",
      "category": "AI & content",
      "ready": true,
      "jobs": [],
      "description": "Render HTML/CSS or a public URL into an image, and manage image templates."
    },
    {
      "name": "HubSpot",
      "category": "CRM & support",
      "description": "Contacts, companies, deals and tickets.",
      "ready": true,
      "jobs": [
        "Find customers",
        "Run campaigns"
      ]
    },
    {
      "name": "Hunter",
      "category": "People & companies",
      "ready": true,
      "jobs": [
        "Find customers"
      ],
      "description": "Find and verify professional emails and enrich companies."
    },
    {
      "name": "Icypeas",
      "category": "People & companies",
      "ready": true,
      "jobs": [
        "Find customers"
      ],
      "description": "Find and verify work emails and build enriched lead lists with Icypeas."
    },
    {
      "name": "Ignav Flights",
      "category": "Maps, travel & weather",
      "ready": true,
      "jobs": [],
      "description": "Search live one-way and round-trip flight fares with booking links and airport lookup."
    },
    {
      "name": "Image generation",
      "category": "AI & content",
      "ready": false,
      "jobs": []
    },
    {
      "name": "IMDb",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Indeed",
      "category": "Jobs & developer tools",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Instagram",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Intercom",
      "category": "CRM & support",
      "description": "Conversations, contacts, companies and articles.",
      "ready": true,
      "jobs": [
        "Find customers"
      ]
    },
    {
      "name": "IPinfo",
      "category": "Maps, travel & weather",
      "ready": true,
      "jobs": [],
      "description": "Look up geolocation, ASN, company and privacy data for IP addresses."
    },
    {
      "name": "Jev",
      "category": "Other APIs",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Job Search",
      "category": "Jobs & developer tools",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Just One API",
      "category": "Other APIs",
      "ready": true,
      "jobs": [],
      "description": "Find and call data APIs for 30+ platforms such as Douyin, Xiaohongshu, Taobao, TikTok and Amazon."
    },
    {
      "name": "Kick",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Lazada",
      "category": "Shopping & marketplaces",
      "ready": false,
      "jobs": []
    },
    {
      "name": "LeadMagic",
      "category": "People & companies",
      "ready": true,
      "jobs": [
        "Find customers"
      ],
      "description": "Find and verify B2B emails, phones and company data."
    },
    {
      "name": "Lemon8",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "LimaData",
      "category": "People & companies",
      "ready": false,
      "jobs": [
        "Find customers"
      ]
    },
    {
      "name": "Linear",
      "category": "Project management",
      "description": "Find, create and update issues, projects and comments.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Link-in-bio pages",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "LinkedIn",
      "category": "People & companies",
      "ready": true,
      "jobs": [
        "Find customers",
        "Run campaigns"
      ]
    },
    {
      "name": "Listen Notes",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Logo.dev",
      "category": "Other APIs",
      "ready": true,
      "jobs": [],
      "description": "Look up company logos and brand data by domain, ticker, ISIN, crypto symbol or name."
    },
    {
      "name": "Luma Labs",
      "category": "AI & content",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Lusha",
      "category": "People & companies",
      "ready": true,
      "jobs": [
        "Find customers"
      ],
      "description": "Find and enrich B2B contacts and companies, with buyer signals and lookalikes."
    },
    {
      "name": "MagicSlides",
      "category": "AI & content",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Mailchimp",
      "category": "Communication",
      "description": "Audiences, campaigns and automations.",
      "ready": true,
      "jobs": [
        "Run campaigns"
      ]
    },
    {
      "name": "Marketstack",
      "category": "Finance & markets",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Mathpix",
      "category": "AI & content",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Medium",
      "category": "Research & knowledge",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Memelord",
      "category": "AI & content",
      "ready": true,
      "jobs": [],
      "description": "Search meme templates and generate or edit image and video memes."
    },
    {
      "name": "Meta Ads",
      "category": "Advertising & creators",
      "ready": true,
      "jobs": [
        "Run campaigns"
      ],
      "description": "Manage and report on Meta (Facebook and Instagram) ad campaigns, ad sets, ads and catalogs."
    },
    {
      "name": "Microsoft Advertising",
      "category": "Advertising & creators",
      "ready": false,
      "jobs": [
        "Run campaigns"
      ]
    },
    {
      "name": "MiniMax",
      "category": "AI & content",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Mistral AI",
      "category": "AI & content",
      "description": "Manage your Mistral Studio workspace: agents' apps, prompts, knowledge, libraries, workflows and docs.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "MrScraper",
      "category": "Search & web data",
      "ready": true,
      "jobs": [],
      "description": "Scrape web pages and run web searches through MrScraper."
    },
    {
      "name": "Music generation",
      "category": "AI & content",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Notion",
      "category": "Documents & files",
      "description": "Search, read, create and update pages and databases.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Open web & SEO data",
      "category": "Search & web data",
      "ready": false,
      "jobs": [
        "Track SEO and AI search"
      ]
    },
    {
      "name": "OpenAI",
      "category": "AI & content",
      "description": "Models, embeddings, images, audio and files.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "OpenAlex",
      "category": "Research & knowledge",
      "ready": true,
      "jobs": [],
      "description": "Search scholarly works, authors, institutions and citations in OpenAlex."
    },
    {
      "name": "OpenRouter",
      "category": "AI & content",
      "ready": true,
      "jobs": [],
      "description": "Look up OpenRouter models, pricing and rankings, and send prompts or generate images."
    },
    {
      "name": "OpenWeather",
      "category": "Maps, travel & weather",
      "description": "Current weather, forecasts and air quality.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "OpenWeb Ninja",
      "category": "Search & web data",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Other market data",
      "category": "Finance & markets",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Package registries",
      "category": "Jobs & developer tools",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Parallel",
      "category": "Search & web data",
      "ready": true,
      "jobs": [],
      "description": "Web search, page fetch and deep research for agents."
    },
    {
      "name": "PDF.co",
      "category": "AI & content",
      "ready": false,
      "jobs": []
    },
    {
      "name": "People & contact data",
      "category": "People & companies",
      "ready": false,
      "jobs": [
        "Find customers"
      ]
    },
    {
      "name": "People Data Labs",
      "category": "People & companies",
      "ready": false,
      "jobs": [
        "Find customers"
      ]
    },
    {
      "name": "Perplexity",
      "category": "AI & content",
      "description": "Search-grounded answers through the Sonar API.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "PhotoRoom",
      "category": "AI & content",
      "ready": true,
      "jobs": [],
      "description": "Remove backgrounds and edit product photos with the Photoroom API."
    },
    {
      "name": "Pinterest",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Pinterest Ads",
      "category": "Advertising & creators",
      "ready": false,
      "jobs": [
        "Run campaigns"
      ]
    },
    {
      "name": "Pipedrive",
      "category": "CRM & support",
      "description": "Deals, persons, organizations and activities.",
      "ready": true,
      "jobs": [
        "Find customers",
        "Run campaigns"
      ]
    },
    {
      "name": "Places (local search)",
      "category": "Maps, travel & weather",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Postmark",
      "category": "Communication",
      "description": "Transactional email and message streams.",
      "ready": true,
      "jobs": [
        "Run campaigns"
      ]
    },
    {
      "name": "PredictLeads",
      "category": "People & companies",
      "ready": true,
      "jobs": [
        "Find customers"
      ],
      "description": "Company signals: job openings, tech stack, funding, news and connections."
    },
    {
      "name": "Product Hunt",
      "category": "Jobs & developer tools",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Prospeo",
      "category": "People & companies",
      "ready": true,
      "jobs": [
        "Find customers"
      ],
      "description": "Find and verify professional emails and mobile numbers and enrich people and companies."
    },
    {
      "name": "Razorpay",
      "category": "Payments & finance",
      "description": "Orders, payments, refunds and settlements.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Reddit",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Remote OK",
      "category": "Jobs & developer tools",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Resend",
      "category": "Communication",
      "description": "Email sending, domains and audiences.",
      "ready": true,
      "jobs": [
        "Run campaigns"
      ]
    },
    {
      "name": "Rumble",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "ScrapeCreators",
      "category": "Search & web data",
      "ready": true,
      "jobs": [],
      "description": "Scrape public social media profiles, posts and videos across 20+ platforms."
    },
    {
      "name": "Semrush",
      "category": "Search & web data",
      "ready": true,
      "jobs": [
        "Track SEO and AI search"
      ],
      "description": "SEO and market data from Semrush’s APIs."
    },
    {
      "name": "SendGrid",
      "category": "Communication",
      "description": "Transactional email sending.",
      "ready": true,
      "jobs": [
        "Run campaigns"
      ]
    },
    {
      "name": "Sentry",
      "category": "Developer tools",
      "description": "Issues, events, releases and projects.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "SEOptimer",
      "category": "Search & web data",
      "ready": true,
      "jobs": [
        "Track SEO and AI search"
      ],
      "description": "Run SEO audits on websites and read audit reports."
    },
    {
      "name": "SerpApi",
      "category": "Search & web data",
      "ready": true,
      "jobs": [
        "Track SEO and AI search"
      ],
      "description": "Run Google and other search-engine queries and get structured results."
    },
    {
      "name": "Serper",
      "category": "Search & web data",
      "ready": false,
      "jobs": [
        "Track SEO and AI search"
      ]
    },
    {
      "name": "Shopee",
      "category": "Shopping & marketplaces",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Shopify",
      "category": "Shopping & marketplaces",
      "description": "Products, orders, customers and inventory (Admin API).",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Shopify stores",
      "category": "Shopping & marketplaces",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Slack",
      "category": "Jobs & developer tools",
      "description": "Search messages, read channels and threads, send messages, canvases.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Snapchat",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Snapchat Ads",
      "category": "Advertising & creators",
      "ready": false,
      "jobs": [
        "Run campaigns"
      ]
    },
    {
      "name": "Social Media Cross-Platform Search",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "SoundCloud",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Spotify",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Stack Overflow",
      "category": "Jobs & developer tools",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Steam",
      "category": "Shopping & marketplaces",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Stock Market Data",
      "category": "Finance & markets",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Strale",
      "category": "Other APIs",
      "ready": true,
      "jobs": [],
      "description": "Search and run hundreds of verified data capabilities for agents, such as company, VAT, IBAN and email checks."
    },
    {
      "name": "Stripe",
      "category": "Payments & finance",
      "description": "Customers, payments, invoices, subscriptions and the Stripe docs.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Substack",
      "category": "Research & knowledge",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Supabase",
      "category": "Developer tools",
      "description": "Management API: projects, databases, functions and secrets.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Supadata",
      "category": "Search & web data",
      "ready": true,
      "jobs": [],
      "description": "Get transcripts from YouTube, TikTok, X and file URLs, and scrape or crawl web pages."
    },
    {
      "name": "Surf",
      "category": "Search & web data",
      "ready": true,
      "jobs": [],
      "description": "Query crypto market, on-chain and social data from the Surf API."
    },
    {
      "name": "Tavily",
      "category": "Search & web data",
      "ready": true,
      "jobs": [],
      "description": "Real-time web search, extraction and crawling built for AI agents."
    },
    {
      "name": "Telegram",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Temu",
      "category": "Shopping & marketplaces",
      "ready": false,
      "jobs": []
    },
    {
      "name": "The Companies API",
      "category": "People & companies",
      "ready": false,
      "jobs": [
        "Find customers"
      ]
    },
    {
      "name": "Threads",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "TikHub",
      "category": "Search & web data",
      "ready": true,
      "jobs": [],
      "description": "Pull TikTok profiles, videos, comments and trends through TikHub's data API."
    },
    {
      "name": "TikTok",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "TikTok Ads",
      "category": "Advertising & creators",
      "ready": false,
      "jobs": [
        "Run campaigns"
      ]
    },
    {
      "name": "TikTok Shop",
      "category": "Shopping & marketplaces",
      "ready": false,
      "jobs": []
    },
    {
      "name": "TinyFish",
      "category": "Search & web data",
      "ready": true,
      "jobs": [],
      "description": "Web search, page fetching and browser agents that browse sites and extract data."
    },
    {
      "name": "Tomba",
      "category": "People & companies",
      "ready": true,
      "jobs": [
        "Find customers"
      ],
      "description": "Find, verify and enrich professional email addresses."
    },
    {
      "name": "Tripadvisor",
      "category": "Maps, travel & weather",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Trustpilot",
      "category": "Other APIs",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Truth Social",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Twelve Data",
      "category": "Finance & markets",
      "ready": true,
      "jobs": [],
      "description": "Stock, forex, crypto and ETF data, fundamentals and indicators."
    },
    {
      "name": "Twilio",
      "category": "Communication",
      "description": "SMS, voice calls and phone numbers.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Twitch",
      "category": "Social & media",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Vaquill",
      "category": "Research & knowledge",
      "ready": true,
      "jobs": [],
      "description": "Search US and Indian case law, statutes and citations."
    },
    {
      "name": "Vercel",
      "category": "Developer tools",
      "description": "Projects, deployments, domains and environment variables.",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Video generation",
      "category": "AI & content",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Voice generation",
      "category": "AI & content",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Walmart",
      "category": "Shopping & marketplaces",
      "ready": false,
      "jobs": []
    },
    {
      "name": "We Work Remotely",
      "category": "Jobs & developer tools",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Weather",
      "category": "Maps, travel & weather",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Web3 Career",
      "category": "Jobs & developer tools",
      "ready": false,
      "jobs": []
    },
    {
      "name": "Wikipedia",
      "category": "Research & knowledge",
      "ready": true,
      "jobs": [],
      "description": "Search and read Wikipedia articles, with attributed links."
    },
    {
      "name": "X (Twitter)",
      "category": "Social & media",
      "ready": false,
      "jobs": [],
      "description": "Read and post on X: posts, users, lists, bookmarks, DMs and more via the X API."
    },
    {
      "name": "Yahoo SERP",
      "category": "Search & web data",
      "ready": false,
      "jobs": [
        "Track SEO and AI search"
      ]
    },
    {
      "name": "Yelp",
      "category": "Maps, travel & weather",
      "ready": false,
      "jobs": []
    },
    {
      "name": "You.com",
      "category": "Search & web data",
      "ready": true,
      "jobs": [],
      "description": "Web and news search with AI-ready results from You.com."
    },
    {
      "name": "YouTube",
      "category": "Social & media",
      "ready": true,
      "jobs": []
    },
    {
      "name": "Zendesk",
      "category": "CRM & support",
      "description": "Tickets, users, organizations and help center.",
      "ready": true,
      "jobs": [
        "Find customers"
      ]
    },
    {
      "name": "ZeroBounce",
      "category": "People & companies",
      "ready": false,
      "jobs": [
        "Find customers"
      ]
    },
    {
      "name": "Zillow",
      "category": "Maps, travel & weather",
      "ready": false,
      "jobs": []
    }
  ],
  "workflows": [
    {
      "name": "Build a lead list",
      "category": "Workflow templates",
      "description": "Describe your ideal customer and get matching people with work emails, saved in Outreach.",
      "steps": [
        {
          "app": "OrbytLink",
          "label": "Find people and their work emails"
        }
      ]
    },
    {
      "name": "Write a campaign for a lead list",
      "category": "Workflow templates",
      "description": "Writes three emails for a list and holds every one for your approval. Needs Gmail.",
      "steps": [
        {
          "app": "Decision",
          "label": "Write the emails"
        },
        {
          "app": "OrbytLink",
          "label": "Create the campaign, held for review"
        },
        {
          "app": "OrbytLink",
          "label": "Add the list"
        },
        {
          "app": "OrbytLink",
          "label": "Prepare the emails for review"
        }
      ]
    },
    {
      "name": "Sort campaign replies",
      "category": "Workflow templates",
      "description": "Sorts replies by what people want and suggests CRM updates for you to approve.",
      "steps": [
        {
          "app": "OrbytLink",
          "label": "Read the replies"
        },
        {
          "app": "Decision",
          "label": "Sort them"
        },
        {
          "app": "OrbytLink",
          "label": "Suggest CRM updates"
        }
      ]
    },
    {
      "name": "Weekly search and AI report",
      "category": "Workflow templates",
      "description": "How your Google rankings and mentions in AI answers changed this week.",
      "steps": [
        {
          "app": "OrbytLink",
          "label": "Rankings, this week against last"
        },
        {
          "app": "OrbytLink",
          "label": "Mentions in AI answers"
        },
        {
          "app": "Decision",
          "label": "Write the report"
        }
      ]
    },
    {
      "name": "Find a gap and brief the page",
      "category": "Workflow templates",
      "description": "Finds a search where a competitor ranks and you don't, and drafts a content brief.",
      "steps": [
        {
          "app": "OrbytLink",
          "label": "Searches they rank for and you don't"
        },
        {
          "app": "Decision",
          "label": "Pick the best one"
        },
        {
          "app": "OrbytLink",
          "label": "See what ranks today"
        },
        {
          "app": "Decision",
          "label": "Draft the brief"
        }
      ]
    },
    {
      "name": "File an issue and announce it",
      "category": "Workflow templates",
      "description": "Create a Linear issue, then post its title to a Slack channel. The issue is filed even if the announcement fails.",
      "steps": [
        {
          "app": "Linear",
          "label": "Create a Linear issue"
        },
        {
          "app": "Slack",
          "label": "Send a Slack message"
        }
      ]
    },
    {
      "name": "Post an update and log it",
      "category": "Workflow templates",
      "description": "Share an update in Slack and append it as a row in a Google Sheet.",
      "steps": [
        {
          "app": "Slack",
          "label": "Send a Slack message"
        },
        {
          "app": "Google Sheets",
          "label": "Append a row"
        }
      ]
    },
    {
      "name": "Write a Notion page and share it",
      "category": "Workflow templates",
      "description": "Create a page in Notion, then post a note about it in Slack. The page is kept even if the note fails.",
      "steps": [
        {
          "app": "Notion",
          "label": "Create a Notion page"
        },
        {
          "app": "Slack",
          "label": "Send a Slack message"
        }
      ]
    },
    {
      "name": "Draft an email from notes",
      "category": "Workflow templates",
      "description": "Turn rough notes into a Gmail draft, ready to review and send. The wording is a decision: the agent (or an AI model, if you switch it) writes it.",
      "steps": [
        {
          "app": "Decision",
          "label": "Write the email"
        },
        {
          "app": "Gmail",
          "label": "Create a draft"
        }
      ]
    },
    {
      "name": "Summarise open issues for the team",
      "category": "Workflow templates",
      "description": "Read your Linear issues, have them summarised into a short digest, and post it to Slack. Set it to AI and a schedule to run unattended.",
      "steps": [
        {
          "app": "Linear",
          "label": "List issues"
        },
        {
          "app": "Decision",
          "label": "Write the digest"
        },
        {
          "app": "Slack",
          "label": "Send a Slack message"
        }
      ]
    }
  ]
};
