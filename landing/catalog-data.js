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
      "category": "Research & knowledge"
    },
    {
      "name": "AccuWeather",
      "category": "Maps, travel & weather",
      "description": "Forecasts, current conditions and weather alerts from AccuWeather Core Weather."
    },
    {
      "name": "Ahrefs",
      "category": "Search & web data"
    },
    {
      "name": "AI judgment",
      "category": "AI & content"
    },
    {
      "name": "AI Visibility / AEO",
      "category": "Search & web data"
    },
    {
      "name": "Airbnb",
      "category": "Maps, travel & weather"
    },
    {
      "name": "Akta",
      "category": "Other APIs",
      "description": "Search companies, pull structured profiles, monitor news and check hiring, traffic and review signals."
    },
    {
      "name": "Alpha Vantage",
      "category": "Finance & markets",
      "description": "Stock, forex, crypto and economic data."
    },
    {
      "name": "Amazon",
      "category": "Shopping & marketplaces"
    },
    {
      "name": "API Ninjas",
      "category": "Other APIs",
      "description": "Query API Ninjas' data APIs (nutrition, exercises, finance, geography and more)."
    },
    {
      "name": "API-Sports",
      "category": "Other APIs"
    },
    {
      "name": "Apify",
      "category": "Search & web data",
      "description": "Run Apify Actors (scrapers and automations) and search the Actor store."
    },
    {
      "name": "Apollo",
      "category": "People & companies"
    },
    {
      "name": "Apollo.io",
      "category": "Sales & Leads",
      "description": "Search prospects, enrich contacts and companies, manage sequences."
    },
    {
      "name": "Apple App Store",
      "category": "Social & media"
    },
    {
      "name": "Apple Maps",
      "category": "Maps, travel & weather"
    },
    {
      "name": "Apple Music",
      "category": "Social & media"
    },
    {
      "name": "Artificial Analysis",
      "category": "AI & content"
    },
    {
      "name": "Atlassian (Jira & Confluence)",
      "category": "Project management",
      "description": "Jira, Confluence, Jira Service Management, Bitbucket and more."
    },
    {
      "name": "Bing Keyword Data",
      "category": "Search & web data"
    },
    {
      "name": "Black Forest Labs",
      "category": "AI & content",
      "description": "Generate and edit images with the FLUX models."
    },
    {
      "name": "Bluesky",
      "category": "Social & media"
    },
    {
      "name": "Booking.com",
      "category": "Maps, travel & weather"
    },
    {
      "name": "Bright Data",
      "category": "Search & web data"
    },
    {
      "name": "Browser Use",
      "category": "Search & web data",
      "description": "Runs browser automation tasks on Browser Use cloud browsers and returns the result."
    },
    {
      "name": "CarsXE",
      "category": "Maps, travel & weather",
      "description": "Decode VINs and license plates and look up vehicle specs, market value, history, recalls and OBD codes."
    },
    {
      "name": "Clay",
      "category": "People & companies",
      "description": "Search and enrich people and companies and run your Clay workspace functions."
    },
    {
      "name": "Cloro",
      "category": "Search & web data",
      "description": "Query ChatGPT, Perplexity, Gemini, Copilot, Grok, Google AI Mode, Google Search and Google News and get structured results."
    },
    {
      "name": "Cloudflare",
      "category": "Developer tools",
      "description": "Manage accounts, zones, Workers and DNS through the Cloudflare API."
    },
    {
      "name": "Cloudflare Api Key",
      "category": "Jobs & developer tools"
    },
    {
      "name": "CoinGecko",
      "category": "Finance & markets",
      "description": "Crypto prices, market data and on-chain data."
    },
    {
      "name": "Company data",
      "category": "People & companies"
    },
    {
      "name": "CompanyEnrich",
      "category": "People & companies",
      "description": "Enrich, search and find similar companies and people from a B2B database."
    },
    {
      "name": "Composio",
      "category": "Platforms",
      "description": "One connection to 1,000+ apps. Composio runs each app’s sign-in and tools."
    },
    {
      "name": "ContactOut",
      "category": "People & companies",
      "description": "Search people and companies and reveal verified emails and phone numbers."
    },
    {
      "name": "Context.dev",
      "category": "Search & web data",
      "description": "Web scraping, crawling, search and brand data tools for agents."
    },
    {
      "name": "Creators & influencers",
      "category": "Advertising & creators"
    },
    {
      "name": "Crunchbase",
      "category": "People & companies",
      "description": "Search Crunchbase company, funding, investor and people data."
    },
    {
      "name": "Crustdata",
      "category": "People & companies",
      "description": "Live company and people data from Crustdata for search and enrichment."
    },
    {
      "name": "Crypto Market Data",
      "category": "Finance & markets"
    },
    {
      "name": "DataForSEO",
      "category": "Search & web data",
      "description": "SERP, keyword and backlink data."
    },
    {
      "name": "Deepgram",
      "category": "AI & content"
    },
    {
      "name": "DeepSeek",
      "category": "AI & content"
    },
    {
      "name": "DuckDuckGo SERP",
      "category": "Search & web data"
    },
    {
      "name": "eBay",
      "category": "Shopping & marketplaces"
    },
    {
      "name": "Economic indicators",
      "category": "Finance & markets"
    },
    {
      "name": "ElevenLabs",
      "category": "AI & content",
      "description": "Manage voice agents and generate text to speech."
    },
    {
      "name": "EODHD APIs",
      "category": "Finance & markets",
      "description": "Stock prices, fundamentals, and financial market data from EODHD."
    },
    {
      "name": "Etsy",
      "category": "Shopping & marketplaces"
    },
    {
      "name": "Exa",
      "category": "Search & web data",
      "description": "Web search, page fetching and a research agent."
    },
    {
      "name": "Exa Search",
      "category": "Search & web data"
    },
    {
      "name": "Facebook",
      "category": "Social & media"
    },
    {
      "name": "Fal.ai",
      "category": "AI & content",
      "description": "Generate images, video and audio with fal's hosted models."
    },
    {
      "name": "Finnhub",
      "category": "Finance & markets"
    },
    {
      "name": "Firecrawl",
      "category": "Search & web data",
      "description": "Scrape, crawl, search and extract web pages into clean data."
    },
    {
      "name": "Firecrawl Scrape URL",
      "category": "Search & web data"
    },
    {
      "name": "Fish Audio",
      "category": "AI & content",
      "description": "Generate speech, search and clone voices, and transcribe audio with Fish Audio."
    },
    {
      "name": "Gemini",
      "category": "AI & content"
    },
    {
      "name": "GitHub",
      "category": "Jobs & developer tools",
      "description": "Repositories, issues, pull requests and more."
    },
    {
      "name": "Glassdoor",
      "category": "Jobs & developer tools"
    },
    {
      "name": "Gmail",
      "category": "Communication",
      "description": "Search, read and draft email."
    },
    {
      "name": "Google Ads",
      "category": "Advertising & creators"
    },
    {
      "name": "Google Analytics (GA4)",
      "category": "Search & web data"
    },
    {
      "name": "Google Business Profile",
      "category": "Search & web data"
    },
    {
      "name": "Google Calendar",
      "category": "Calendar & contacts",
      "description": "Check availability and read events."
    },
    {
      "name": "Google Chat",
      "category": "Communication",
      "description": "Read spaces and messages, post messages."
    },
    {
      "name": "Google Classroom",
      "category": "Education",
      "description": "Courses, rosters, announcements and coursework."
    },
    {
      "name": "Google Contacts",
      "category": "Calendar & contacts",
      "description": "Look up people and contacts (People API)."
    },
    {
      "name": "Google Docs",
      "category": "Documents & files",
      "description": "Read and edit Google Docs."
    },
    {
      "name": "Google Drive",
      "category": "Documents & files",
      "description": "Search, read and organise files in Drive."
    },
    {
      "name": "Google Keyword Data",
      "category": "Search & web data"
    },
    {
      "name": "Google Maps",
      "category": "Maps, travel & weather",
      "description": "Search places, look up weather and compute routes with Google Maps data (Grounding Lite)."
    },
    {
      "name": "Google Maps Geocoding",
      "category": "Maps, travel & weather"
    },
    {
      "name": "Google Play",
      "category": "Social & media"
    },
    {
      "name": "Google Search Console",
      "category": "Search & web data"
    },
    {
      "name": "Google Sheets",
      "category": "Documents & files",
      "description": "Read and update spreadsheets."
    },
    {
      "name": "Google Slides",
      "category": "Documents & files",
      "description": "Read and edit presentations."
    },
    {
      "name": "Google Tag Manager",
      "category": "Search & web data"
    },
    {
      "name": "GraphHopper",
      "category": "Maps, travel & weather"
    },
    {
      "name": "Hacker News",
      "category": "Jobs & developer tools"
    },
    {
      "name": "Health & biomedical",
      "category": "Research & knowledge"
    },
    {
      "name": "Higgsfield",
      "category": "AI & content",
      "description": "Generate and edit images and videos with Higgsfield's models."
    },
    {
      "name": "Home Depot",
      "category": "Shopping & marketplaces"
    },
    {
      "name": "HTML/CSS to Image",
      "category": "AI & content",
      "description": "Render HTML/CSS or a public URL into an image, and manage image templates."
    },
    {
      "name": "Hunter",
      "category": "People & companies",
      "description": "Find and verify professional emails and enrich companies."
    },
    {
      "name": "Icypeas",
      "category": "People & companies",
      "description": "Find and verify work emails and build enriched lead lists with Icypeas."
    },
    {
      "name": "Ignav Flights",
      "category": "Maps, travel & weather",
      "description": "Search live one-way and round-trip flight fares with booking links and airport lookup."
    },
    {
      "name": "Image generation",
      "category": "AI & content"
    },
    {
      "name": "IMDb",
      "category": "Social & media"
    },
    {
      "name": "Indeed",
      "category": "Jobs & developer tools"
    },
    {
      "name": "Instagram",
      "category": "Social & media"
    },
    {
      "name": "IPinfo",
      "category": "Maps, travel & weather",
      "description": "Look up geolocation, ASN, company and privacy data for IP addresses."
    },
    {
      "name": "Jev",
      "category": "Other APIs"
    },
    {
      "name": "Job Search",
      "category": "Jobs & developer tools"
    },
    {
      "name": "Just One API",
      "category": "Other APIs",
      "description": "Find and call data APIs for 30+ platforms such as Douyin, Xiaohongshu, Taobao, TikTok and Amazon."
    },
    {
      "name": "Kick",
      "category": "Social & media"
    },
    {
      "name": "Lazada",
      "category": "Shopping & marketplaces"
    },
    {
      "name": "LeadMagic",
      "category": "People & companies",
      "description": "Find and verify B2B emails, phones and company data."
    },
    {
      "name": "Lemon8",
      "category": "Social & media"
    },
    {
      "name": "LimaData",
      "category": "People & companies"
    },
    {
      "name": "Linear",
      "category": "Project management",
      "description": "Find, create and update issues, projects and comments."
    },
    {
      "name": "Link-in-bio pages",
      "category": "Social & media"
    },
    {
      "name": "LinkedIn",
      "category": "People & companies"
    },
    {
      "name": "Listen Notes",
      "category": "Social & media"
    },
    {
      "name": "Logo.dev",
      "category": "Other APIs",
      "description": "Look up company logos and brand data by domain, ticker, ISIN, crypto symbol or name."
    },
    {
      "name": "Luma Labs",
      "category": "AI & content"
    },
    {
      "name": "Lusha",
      "category": "People & companies",
      "description": "Find and enrich B2B contacts and companies, with buyer signals and lookalikes."
    },
    {
      "name": "MagicSlides",
      "category": "AI & content"
    },
    {
      "name": "Marketstack",
      "category": "Finance & markets"
    },
    {
      "name": "Mathpix",
      "category": "AI & content"
    },
    {
      "name": "Medium",
      "category": "Research & knowledge"
    },
    {
      "name": "Memelord",
      "category": "AI & content",
      "description": "Search meme templates and generate or edit image and video memes."
    },
    {
      "name": "Meta Ads",
      "category": "Advertising & creators",
      "description": "Manage and report on Meta (Facebook and Instagram) ad campaigns, ad sets, ads and catalogs."
    },
    {
      "name": "Microsoft Advertising",
      "category": "Advertising & creators"
    },
    {
      "name": "MiniMax",
      "category": "AI & content"
    },
    {
      "name": "Mistral AI",
      "category": "AI & content",
      "description": "Manage your Mistral Studio workspace: agents' apps, prompts, knowledge, libraries, workflows and docs."
    },
    {
      "name": "MrScraper",
      "category": "Search & web data",
      "description": "Scrape web pages and run web searches through MrScraper."
    },
    {
      "name": "Music generation",
      "category": "AI & content"
    },
    {
      "name": "Notion",
      "category": "Documents & files",
      "description": "Search, read, create and update pages and databases."
    },
    {
      "name": "Open web & SEO data",
      "category": "Search & web data"
    },
    {
      "name": "OpenAI",
      "category": "AI & content"
    },
    {
      "name": "OpenAlex",
      "category": "Research & knowledge",
      "description": "Search scholarly works, authors, institutions and citations in OpenAlex."
    },
    {
      "name": "OpenRouter",
      "category": "AI & content",
      "description": "Look up OpenRouter models, pricing and rankings, and send prompts or generate images."
    },
    {
      "name": "OpenWeb Ninja",
      "category": "Search & web data"
    },
    {
      "name": "Other market data",
      "category": "Finance & markets"
    },
    {
      "name": "Package registries",
      "category": "Jobs & developer tools"
    },
    {
      "name": "Parallel",
      "category": "Search & web data",
      "description": "Web search, page fetch and deep research for agents."
    },
    {
      "name": "PDF.co",
      "category": "AI & content"
    },
    {
      "name": "People & contact data",
      "category": "People & companies"
    },
    {
      "name": "People Data Labs",
      "category": "People & companies"
    },
    {
      "name": "PhotoRoom",
      "category": "AI & content",
      "description": "Remove backgrounds and edit product photos with the Photoroom API."
    },
    {
      "name": "Pinterest",
      "category": "Social & media"
    },
    {
      "name": "Pinterest Ads",
      "category": "Advertising & creators"
    },
    {
      "name": "Places (local search)",
      "category": "Maps, travel & weather"
    },
    {
      "name": "PredictLeads",
      "category": "People & companies",
      "description": "Company signals: job openings, tech stack, funding, news and connections."
    },
    {
      "name": "Product Hunt",
      "category": "Jobs & developer tools"
    },
    {
      "name": "Prospeo",
      "category": "People & companies",
      "description": "Find and verify professional emails and mobile numbers and enrich people and companies."
    },
    {
      "name": "Reddit",
      "category": "Social & media"
    },
    {
      "name": "Remote OK",
      "category": "Jobs & developer tools"
    },
    {
      "name": "Rumble",
      "category": "Social & media"
    },
    {
      "name": "ScrapeCreators",
      "category": "Search & web data",
      "description": "Scrape public social media profiles, posts and videos across 20+ platforms."
    },
    {
      "name": "Semrush",
      "category": "Search & web data",
      "description": "SEO and market data from Semrush’s APIs."
    },
    {
      "name": "SEOptimer",
      "category": "Search & web data",
      "description": "Run SEO audits on websites and read audit reports."
    },
    {
      "name": "SerpApi",
      "category": "Search & web data",
      "description": "Run Google and other search-engine queries and get structured results."
    },
    {
      "name": "Serper",
      "category": "Search & web data"
    },
    {
      "name": "Shopee",
      "category": "Shopping & marketplaces"
    },
    {
      "name": "Shopify stores",
      "category": "Shopping & marketplaces"
    },
    {
      "name": "Slack",
      "category": "Jobs & developer tools",
      "description": "Search messages, read channels and threads, send messages, canvases."
    },
    {
      "name": "Snapchat",
      "category": "Social & media"
    },
    {
      "name": "Snapchat Ads",
      "category": "Advertising & creators"
    },
    {
      "name": "Social Media Cross-Platform Search",
      "category": "Social & media"
    },
    {
      "name": "SoundCloud",
      "category": "Social & media"
    },
    {
      "name": "Spotify",
      "category": "Social & media"
    },
    {
      "name": "Stack Overflow",
      "category": "Jobs & developer tools"
    },
    {
      "name": "Steam",
      "category": "Shopping & marketplaces"
    },
    {
      "name": "Stock Market Data",
      "category": "Finance & markets"
    },
    {
      "name": "Strale",
      "category": "Other APIs",
      "description": "Search and run hundreds of verified data capabilities for agents, such as company, VAT, IBAN and email checks."
    },
    {
      "name": "Stripe",
      "category": "Payments & finance",
      "description": "Customers, payments, invoices, subscriptions and the Stripe docs."
    },
    {
      "name": "Substack",
      "category": "Research & knowledge"
    },
    {
      "name": "Supadata",
      "category": "Search & web data",
      "description": "Get transcripts from YouTube, TikTok, X and file URLs, and scrape or crawl web pages."
    },
    {
      "name": "Surf",
      "category": "Search & web data",
      "description": "Query crypto market, on-chain and social data from the Surf API."
    },
    {
      "name": "Tavily",
      "category": "Search & web data",
      "description": "Real-time web search, extraction and crawling built for AI agents."
    },
    {
      "name": "Telegram",
      "category": "Social & media"
    },
    {
      "name": "Temu",
      "category": "Shopping & marketplaces"
    },
    {
      "name": "The Companies API",
      "category": "People & companies"
    },
    {
      "name": "Threads",
      "category": "Social & media"
    },
    {
      "name": "TikHub",
      "category": "Search & web data",
      "description": "Pull TikTok profiles, videos, comments and trends through TikHub's data API."
    },
    {
      "name": "TikTok",
      "category": "Social & media"
    },
    {
      "name": "TikTok Ads",
      "category": "Advertising & creators"
    },
    {
      "name": "TikTok Shop",
      "category": "Shopping & marketplaces"
    },
    {
      "name": "TinyFish",
      "category": "Search & web data",
      "description": "Web search, page fetching and browser agents that browse sites and extract data."
    },
    {
      "name": "Tomba",
      "category": "People & companies",
      "description": "Find, verify and enrich professional email addresses."
    },
    {
      "name": "Tripadvisor",
      "category": "Maps, travel & weather"
    },
    {
      "name": "Trustpilot",
      "category": "Other APIs"
    },
    {
      "name": "Truth Social",
      "category": "Social & media"
    },
    {
      "name": "Twelve Data",
      "category": "Finance & markets",
      "description": "Stock, forex, crypto and ETF data, fundamentals and indicators."
    },
    {
      "name": "Twitch",
      "category": "Social & media"
    },
    {
      "name": "Twitter",
      "category": "Social & media"
    },
    {
      "name": "Vaquill",
      "category": "Research & knowledge",
      "description": "Search US and Indian case law, statutes and citations."
    },
    {
      "name": "Video generation",
      "category": "AI & content"
    },
    {
      "name": "Voice generation",
      "category": "AI & content"
    },
    {
      "name": "Walmart",
      "category": "Shopping & marketplaces"
    },
    {
      "name": "We Work Remotely",
      "category": "Jobs & developer tools"
    },
    {
      "name": "Weather",
      "category": "Maps, travel & weather"
    },
    {
      "name": "Web3 Career",
      "category": "Jobs & developer tools"
    },
    {
      "name": "Wikipedia",
      "category": "Research & knowledge",
      "description": "Search and read Wikipedia articles, with attributed links."
    },
    {
      "name": "X (Twitter)",
      "category": "Social & media",
      "description": "Read and post on X: posts, users, lists, bookmarks, DMs and more via the X API."
    },
    {
      "name": "Yahoo SERP",
      "category": "Search & web data"
    },
    {
      "name": "Yelp",
      "category": "Maps, travel & weather"
    },
    {
      "name": "You.com",
      "category": "Search & web data",
      "description": "Web and news search with AI-ready results from You.com."
    },
    {
      "name": "YouTube",
      "category": "Social & media"
    },
    {
      "name": "ZeroBounce",
      "category": "People & companies"
    },
    {
      "name": "Zillow",
      "category": "Maps, travel & weather"
    }
  ],
  "workflows": [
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
