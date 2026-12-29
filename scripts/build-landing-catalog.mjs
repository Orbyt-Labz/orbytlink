// Refresh with: npm run landing (then scripts/build-landing-pages.mjs writes the lists into the pages)
import fs from 'node:fs';
import { vendoredSkills } from '../server/skills-data.ts';
import { workflowTemplates } from '../src/workflow-templates.ts';
import { catalog as connectionPresets } from '../src/catalog.ts';
import { apiPresets } from '../src/api-presets.ts';
import { brands } from '../src/brand-icons.ts';

function parseCSV(text) {
  const rows = []; let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') { if (quoted && text[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted; }
    else if (char === ',' && !quoted) { row.push(field); field = ''; }
    else if (char === '\n' && !quoted) { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += char;
  }
  if (field || row.length) { row.push(field.replace(/\r$/, '')); rows.push(row); }
  const headers = rows.shift();
  return rows.map(values => Object.fromEntries(headers.map((key, i) => [key, values[i] || ''])));
}
const groups = [
  ['Advertising & creators', /\bads$|advertising|\bcreators?\b|influencer|xingtu|pugongying|huxuan/i],
  ['Shopping & marketplaces', /shop|commerce|amazon|taobao|tmall|jd\.com|walmart|ebay|1688|xianyu|goofish|dewu|poizon|etsy|home depot|lazada|steam|temu/i],
  ['People & companies', /people|company|companies|contact|crunchbase|leadmagic|limadata|lusha|predictleads|prospeo|tomba|zerobounce|apollo|clay|crustdata|hunter|icypeas|linkedin/i],
  ['Search & web data', /seo|serp|keyword|search console|analytics|tag manager|ahrefs|exa$|exa search|firecrawl|scrap|openweb|parallel|semrush|serper|supadata|surf$|tavily|tikhub|tinyfish|you\.com|apify|bright data|browser use|cloro|context\.dev|open web|visibility|business profile/i],
  ['AI & content', /generation|judgment|luma|magicSlides|mathpix|memelord|minimax|mistral|openai|openrouter|pdf\.co|photoroom|artificial analysis|black forest|deepgram|deepseek|elevenlabs|fal\.ai|fish audio|gemini|higgsfield|html\/css/i],
  ['Finance & markets', /market data|marketstack|twelve data|alpha vantage|coingecko|eodhd|finnhub|economic/i],
  ['Maps, travel & weather', /weather|maps|places|airbnb|booking|tripadvisor|yelp|beike|zillow|graphhopper|flights|ipinfo|carsxe/i],
  ['Research & knowledge', /academic|biomedical|wikipedia|openalex|vaquill|medium|substack|douban/i],
  ['Jobs & developer tools', /github|package registr|stack overflow|slack|hacker news|product hunt|indeed|remote|glassdoor|career|job search|cloudflare/i],
  ['Social & media', /douyin|tiktok|instagram|youtube|twitter|facebook|weibo|zhihu|reddit|bilibili|kuaishou|xiaohongshu|wechat|threads|pipixia|lemon8|toutiao|xigua|spotify|link-in-bio|pinterest|rumble|apple music|twitch|bluesky|snapchat|soundcloud|truth social|youku|kick$|imdb|app store|google play|telegram|listen notes|social media/i],
];
const rows = parseCSV(fs.readFileSync('docs/pay-per-call-tools.csv', 'utf8'));
// Keep the public catalog focused on English-facing tools. Exclude the requested
// regional marketplaces and related local-language platforms, not global brands
// based on their country of origin. Preserve the original research CSV.
const excludedRegionalTools = /douyin|xingtu|pugongying|xiaohongshu|qq huxuan|weibo|zhihu|bilibili|kuaishou|wechat|pipixia|toutiao|xigua|youku|taobao|tmall|jd\.com|beike|lianjia|^1688$|xianyu|goofish|dewu|poizon|douban|baidu|naver|yandex|seznam/i;
const tools = new Map();
for (const row of rows) {
  if (row.category === 'Platform' || row.tool === '(A-Z gaps)' || excludedRegionalTools.test(row.tool)) continue;
  const key = row.tool.toLowerCase();
  if (!tools.has(key)) tools.set(key, { name: row.tool, category: groups.find(([, pattern]) => pattern.test(row.tool))?.[0] || 'Other APIs', sources: [] });
  tools.get(key).sources.push({ name: row.source, notes: row.notes });
}
// The research CSV covers paid APIs, not common workspace connectors. Add the
// verified connections from the app's preset catalog, skipping duplicates.
const presetCategories = {
  'Documents & Files': 'Documents & files',
  Communication: 'Communication',
  'Calendar & Contacts': 'Calendar & contacts',
  'Project Management': 'Project management',
  'Developer Tools': 'Developer tools',
  'Payments & Finance': 'Payments & finance',
  'Sales & Leads': 'People & companies',
};
for (const preset of connectionPresets) {
  const key = preset.name.toLowerCase();
  if (!tools.has(key)) tools.set(key, {
    name: preset.name,
    category: presetCategories[preset.segment] || preset.segment,
    sources: [],
  });
}
// The app's ready-made API connections (HubSpot, Pipedrive, Slack and others), same rule.
const apiCategories = {
  AI: 'AI & content', Payments: 'Payments & finance', Developer: 'Developer tools', Productivity: 'Project management',
  Communication: 'Communication', 'CRM & Support': 'CRM & support', Commerce: 'Shopping & marketplaces', Data: 'Maps, travel & weather',
};
// The research CSV's own names for apps the catalog already has under another name.
const sameAs = {
  Apollo: 'Apollo.io', 'Exa Search': 'Exa', 'Firecrawl Scrape URL': 'Firecrawl', 'Google Maps Geocoding': 'Google Maps',
  Twitter: 'X (Twitter)', 'Cloudflare Api Key': 'Cloudflare', Gemini: 'Google Gemini',
};
for (const name of Object.keys(sameAs)) tools.delete(name.toLowerCase());
for (const preset of apiPresets) {
  const key = preset.name.toLowerCase();
  if (!tools.has(key)) tools.set(key, { name: preset.name, category: apiCategories[preset.category] || preset.category, sources: [] });
  tools.get(key).description ??= preset.description;
}
// Ready: a customer can connect it today by signing in or pasting a key. Anything else needs their own
// MCP server, API details or developer app, so it is marked "Add your own".
// Sign-ins that are switched on in production and have been used there, or were checked with the provider.
const signIns = ['Gmail', 'LinkedIn', 'YouTube', 'Google Search Console', 'Google Analytics (GA4)'];
const ready = new Set([...connectionPresets.filter(p => p.endpoint && !p.ownClient && !p.hidden), ...apiPresets].map(p => p.name.toLowerCase()).concat(signIns.map(n => n.toLowerCase())));
for (const [key, tool] of tools) tool.ready = ready.has(key);
for (const name of signIns) if (!tools.has(name.toLowerCase())) throw new Error(`${name} is not in the tool list`);
// What people come to do. The page puts these first and can filter by them.
const jobs = [
  ['Find customers', t => t.category === 'People & companies' || t.category === 'CRM & support'],
  ['Run campaigns', t => ['Gmail', 'Resend', 'SendGrid', 'Postmark', 'Mailchimp', 'HubSpot', 'Pipedrive', 'LinkedIn'].includes(t.name) || t.category === 'Advertising & creators'],
  ['Track SEO and AI search', t => /seo|serp|keyword|search console|analytics|tag manager|ahrefs|semrush|visibility|business profile|cloro/i.test(t.name)],
];
for (const tool of tools.values()) tool.jobs = jobs.filter(([, test]) => test(tool)).map(([name]) => name);
// The app's own one-line description, where the tool is one of its verified connections.
for (const preset of connectionPresets) tools.get(preset.name.toLowerCase()).description = preset.description;
const existingLogoScript = fs.readFileSync('landing/catalog-logos.js', 'utf8');
const logosMatch = existingLogoScript.match(/window\.orbytLogos = (.*);\s*$/s);
const logos = logosMatch ? JSON.parse(logosMatch[1]) : {};
const brandAliases = {
  'Google Drive': 'google-drive', 'Google Docs': 'google-docs',
  'Google Sheets': 'google-sheets', 'Google Slides': 'google-slides',
  Gmail: 'gmail', 'Google Chat': 'google-chat', 'Google Calendar': 'google-calendar',
  'Google Contacts': 'google-people', Notion: 'notion', Linear: 'linear',
  'Atlassian (Jira & Confluence)': 'atlassian', Stripe: 'stripe',
  ...Object.fromEntries(apiPresets.filter(p => !logos[p.name]).map(p => [p.name, `api-${p.id}`])),
};
for (const [name, iconId] of Object.entries(brandAliases)) {
  const icon = brands[iconId];
  if (icon) logos[name] = { path: icon.path, hex: icon.hex };
}
fs.writeFileSync('landing/catalog-logos.js', `// Brand marks: Simple Icons (CC0-1.0) and toolkit logos. Trademarks belong to their owners.\nwindow.orbytLogos = ${JSON.stringify(logos)};\n`);
const metadata = fs.readFileSync('server/skills.ts', 'utf8');
const skills = vendoredSkills.map(skill => {
  const match = metadata.match(new RegExp(`(?:"${skill.id}"|\\b${skill.id}): \\{ title: "([^"]+)", category: "([^"]+)"`));
  return { name: match?.[1] || skill.name, category: match?.[2] || 'Other', description: skill.description, source: skill.source.repo, url: `https://github.com/${skill.source.repo}/tree/${skill.source.commit}/${skill.source.path}` };
});
const workflows = workflowTemplates.map(item => ({ name: item.name, category: 'Workflow templates', description: item.description, steps: item.steps.map(step => ({ app: step.app, label: step.label })) }));
fs.writeFileSync('landing/catalog-data.js', `// Generated from bundled skills, verified connection presets and workflow templates.\nwindow.orbytCatalog = ${JSON.stringify({ skills, tools: [...tools.values()].map(({ sources, ...tool }) => tool).sort((a,b) => a.name.localeCompare(b.name)), workflows }, null, 2)};\n`);
console.log(`${skills.length} skills, ${tools.size} tools (${[...tools.values()].filter(t => t.ready).length} ready), ${workflows.length} workflows`);
