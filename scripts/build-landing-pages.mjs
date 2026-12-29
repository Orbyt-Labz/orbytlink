// Writes the introductions and the full lists into landing/{skills,tools,models,workflows}.html, so
// they are in the page source and readable without JavaScript. Run with: npm run landing
// Only the text between the intro/list markers and the counts is ever rewritten.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const LANDING = join(dirname(fileURLToPath(import.meta.url)), "../landing");
const window = {};
const context = vm.createContext({ window });
for (const file of ["catalog-data.js", "catalog-logos.js", "model-data.js", "model-catalog.js", "catalog-view.js"])
  vm.runInContext(readFileSync(join(LANDING, file), "utf8"), context, { filename: file });
const data = { ...window.orbytCatalog, models: window.orbytModels.models };
const count = (view) => data[view].length;
const readyTools = data.tools.filter((t) => t.ready).length;

const intros = {
  skills: `<p>A skill is a set of written instructions that teaches an agent how to do one kind of task. This page lists the ${count("skills")} skills bundled with OrbytLink, covering areas such as engineering, planning, design, writing and communication. They come from public repositories, and each entry links to the exact version of the instructions on GitHub, so you can read a skill before you use it.</p>
<p>Turn a skill on in your workspace and any agent connected to OrbytLink can find it and load it when a task calls for it. You can also add your own. A skill can stay private, be shared with your team, or be public. Skills work alongside the <a href="/tools">tools</a> your agents call and the <a href="/workflows">workflows</a> that repeat a finished task.</p>`,
  tools: `<p>This page lists ${count("tools")} tools and data sources. ${readyTools} are ready: sign in or paste a key. For the rest, add your own server or API details. It includes workplace apps such as Gmail, Google Drive, Notion, Linear and GitHub, along with services for web search, company and contact data, finance, maps, social media and AI content.</p>
<p>You connect an app to OrbytLink once. Claude, Cursor or any other MCP client then reaches it through a single endpoint, so you don't set it up again for each agent. Keys and sign-ins are held by OrbytLink and are never returned to the agent. When many apps are connected, agents search for the tools that fit the task instead of loading every tool. Teams can share a connection without sharing its secret. The <a href="/docs">docs</a> explain how to connect your first agent, and <a href="/workflows">workflows</a> show how tools combine.</p>`,
  models: `<p>This page lists ${count("models")} AI models and their usage prices in US dollars, where a public rate is available. It covers text and reasoning, image, video and speech generation, transcription, embeddings, reranking, realtime and evaluation models from creators including OpenAI, Anthropic, Google, Mistral AI and DeepSeek.</p>
<p>Each row shows the input and output rate and the unit it is charged in, because models are priced in different ways: by tokens, images, seconds or requests. Prices were last updated on ${window.orbytModels.updatedAt} and are at provider cost, with no markup. Usage is paid from prepaid credit. There is no subscription, and nothing is charged when a model call fails. Workspace admins can set a monthly limit or turn AI models off. See <a href="/pricing">pricing</a> for how credit works, or the <a href="/docs">docs</a> to connect an agent.</p>`,
  workflows: `<p>A workflow is a fixed, ordered list of tool calls that runs the same way every time. When an agent finishes a task well, OrbytLink can capture it as a workflow, so the next run follows the same steps instead of being worked out again.</p>
<p>This page lists the ${count("workflows")} templates that ship with OrbytLink. Each one names the apps it uses and the steps it takes. To use a template, connect the apps it needs, review the matched tools and inputs, then turn it on. You can run a workflow on demand or on a schedule. Workflows can include decision steps and retries, and every run keeps a step-by-step log. You can also export a workflow to a plain Markdown file and import it again. Browse the <a href="/tools">tools</a> to see which apps you can connect.</p>`,
};

function put(html, pattern, replacement, what) {
  if (!pattern.test(html)) throw new Error(`landing page no longer has its ${what}; update scripts/build-landing-pages.mjs`);
  return html.replace(pattern, () => replacement);
}
const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

for (const view of Object.keys(intros)) {
  const words = intros[view].replace(/<[^>]+>/g, " ").trim().split(/\s+/).length;
  if (words < 100 || words > 150) throw new Error(`${view}: the introduction is ${words} words; keep it between 100 and 150`);
  const path = join(LANDING, `${view}.html`);
  const list = view === "models" ? window.orbytModelView.renderAll(data.models) : window.orbytCatalogView.render(view, data[view]);
  let html = readFileSync(path, "utf8");
  html = put(html, /<!-- intro:start -->[\s\S]*?<!-- intro:end -->/, `<!-- intro:start --><div class="catalog-intro">\n${intros[view]}\n</div><!-- intro:end -->`, "intro markers");
  html = put(html, /<!-- list:start -->[\s\S]*?<!-- list:end -->/, `<!-- list:start -->${list}<!-- list:end -->`, "list markers");
  html = put(html, /(?<=<p id="result-count"[^>]*>)[^<]*/, `${count(view)} of ${count(view)} ${view}`, "result count");
  html = put(html, /(?<=<p id="catalog-note"[^>]*>)[^<]*/, escape(window.orbytCatalogView.notes[view]), "note");
  for (const key of Object.keys(intros)) html = put(html, new RegExp(`(?<=<span id="${key}-count">)[^<]*`), String(count(key)), `${key} count`);
  writeFileSync(path, html);
  console.log(`${view}.html: ${count(view)} entries, ${words}-word introduction, ${Math.round(html.length / 1024)} KB`);
}

// The home page's four counts. Tools counts only the ones that are ready to connect.
let home = readFileSync(join(LANDING, "index.html"), "utf8");
for (const [view, n] of Object.entries({ tools: readyTools, models: count("models"), skills: count("skills"), workflows: count("workflows") }))
  home = put(home, new RegExp(`(?<=<a class="rv" href="/${view}"[^>]*><span class="num" )data-count="\\d+">\\d+`), `data-count="${n}">${n}`, `${view} count`);
writeFileSync(join(LANDING, "index.html"), home);
