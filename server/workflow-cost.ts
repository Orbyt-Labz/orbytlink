// What a run is likely to cost the workspace, shown before it starts: the listed price of each paid
// step, taking the most it may use. Steps in the person's own apps cost them nothing here.
import type { Store, Row } from "./store.js";
import type { Identity } from "./schema.js";
import { AI_TOOL, priceMicro } from "./ai.js";
import { INSTANT_CALL, instantTool } from "./instant.js";
import { findCost, findLimit } from "./outreach/find.js";
import { instantPrice, source } from "./seo/dfs.js";
import { aiEstimate, getProject, projectRef, rankEstimate } from "./seo/service.js";
import { DEFAULT_JUDGE_MODEL, JUDGE, render } from "./workflows.js";

const SEO: Record<string, string[]> = {
  serp: ["/v3/serp/google/organic/live/advanced"],
  keyword_gap: ["/v3/dataforseo_labs/google/domain_intersection/live"],
  keyword_research: ["/v3/dataforseo_labs/google/keyword_ideas/live"],
  keyword_metrics: ["/v3/dataforseo_labs/google/keyword_overview/live"],
  ranked_keywords: ["/v3/dataforseo_labs/google/ranked_keywords/live"],
};
type Line = { step: string; usd: number };
export function estimateRun(store: Store, identity: Identity, wf: Row, inputs: Record<string, unknown> = {}) {
  const w = identity.workspace;
  const lines: Line[] = [];
  let unknown = false;
  const add = (step: string, usd: number | null | undefined) => (usd == null ? void (unknown = true) : usd > 0 && lines.push({ step, usd }));
  for (const s of (wf.steps || []) as Row[]) {
    const arg = (k: string) => (s.args?.[k] === undefined ? undefined : render(String(s.args[k]), inputs, {}));
    if (s.forEach && [INSTANT_CALL, AI_TOOL].includes(s.tool)) unknown = true; // one call per item; how many isn't known yet
    if (s.tool === JUDGE && (s.mode || wf.judgment) === "ai") {
      const p = priceMicro(store, wf.judgeModel || DEFAULT_JUDGE_MODEL);
      // A long prompt and a full answer.
      add(s.id, p && (7_000 * p.input + 2_048 * p.output) / 1e6);
    } else if (s.tool === AI_TOOL) {
      const p = priceMicro(store, String(arg("model") ?? ""));
      add(s.id, p && (4_000 * p.input + (Number(arg("maxTokens")) || 1024) * p.output) / 1e6);
    } else if (s.tool === INSTANT_CALL) {
      try {
        add(s.id, instantTool(store, String(arg("id") ?? "")).price.usd);
      } catch {
        unknown = true;
      }
    } else if (s.tool === "orbytlink__outreach" && arg("action") === "build_list") add(s.id, findCost(store, findLimit(arg("limit")))?.max);
    else if (s.tool === "orbytlink__seo") {
      const action = String(arg("action") ?? "");
      if (source(store, w).via !== "instant") continue; // their own DataForSEO account, or none
      if (SEO[action]) for (const path of SEO[action]) add(s.id, instantPrice(store, path));
      else if (action === "check_rankings" || action === "run_ai_visibility") {
        try {
          const p = getProject(store, w, projectRef(store, w, arg("project")));
          add(s.id, (action === "check_rankings" ? rankEstimate(store, p) : aiEstimate(store, p)).usd);
        } catch {
          unknown = true;
        }
      }
    }
  }
  const total = lines.reduce((n, l) => n + l.usd, 0);
  return { usd: Math.round(total * 1e6) / 1e6, lines, unknown };
}
export function costLine(e: { usd: number; unknown: boolean }) {
  // Rounded up: it says "up to". The small step back keeps 0.11 from becoming 0.12.
  const up = (places: number) => (Math.ceil(e.usd * 10 ** places - 1e-6) / 10 ** places).toFixed(places);
  const amount = `$${e.usd >= 0.01 ? up(2) : up(4)}`;
  if (!e.usd) return e.unknown ? "Uses credit; the amount depends on what it finds." : "";
  return `Likely cost: up to ${amount} of credit${e.unknown ? ", plus steps whose cost depends on what it finds" : ""}.`;
}
