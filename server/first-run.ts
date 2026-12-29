// "What do you want to do first?": the shortest way from a new account to one real result. The page
// (src/first-run.tsx) shows the steps for one of three choices; this file says which are done, from what
// is really there, so a step done elsewhere (by an agent, or on another page) counts too.
import type { Express, RequestHandler, Response } from "express";
import type { Store } from "./store.js";
import type { Identity } from "./schema.js";
import { mailboxes } from "./outreach/service.js";
import { findCost } from "./outreach/find.js";
import { instantConfigured } from "./instant.js";
import { aiEstimate, getProject, rankEstimate } from "./seo/service.js";
import { source } from "./seo/dfs.js";

export const CHOICES = ["customers", "campaign", "seo"] as const;
export type Choice = (typeof CHOICES)[number];
export const FIRST_PEOPLE = 10; // how many people the first lead list looks for
const KIND = "first_run";
const mine = (store: Store, i: Identity) => store.list(i.workspace, KIND).find((r) => r.user === i.user);

export function firstRun(store: Store, i: Identity) {
  const w = i.workspace;
  const n = (sql: string, ...a: any[]) => Number((store.db.prepare(sql).get(w, ...a) as { n: number }).n);
  const row = mine(store, i);
  const leads = n("SELECT count(*) n FROM ob_leads WHERE workspace=?");
  const last = store.db.prepare("SELECT id FROM seo_projects WHERE workspace=? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1").get(w) as { id: number } | undefined;
  const p = last && getProject(store, w, last.id);
  const kws = p ? n("SELECT count(*) n FROM seo_keywords WHERE workspace=? AND project_id=? AND tracked=1", p.id) : 0;
  const checked = p ? n("SELECT count(*) n FROM seo_keywords WHERE workspace=? AND project_id=? AND tracked=1 AND checked_at IS NOT NULL", p.id) : 0;
  const checking = p ? n("SELECT count(*) n FROM seo_rank_tasks WHERE workspace=? AND project_id=?", p.id) : 0;
  const answers = p ? n("SELECT count(*) n FROM seo_ai_runs WHERE workspace=? AND project_id=? AND status='done'", p.id) : 0;
  const answering = p ? n("SELECT count(*) n FROM seo_ai_runs WHERE workspace=? AND project_id=? AND status='running'", p.id) : 0;
  const results: Record<Choice, boolean> = {
    // Found by a search, not brought in by hand.
    customers: n("SELECT count(*) n FROM ob_leads WHERE workspace=? AND fields LIKE '%\"linkedin\"%'") > 0,
    campaign: n("SELECT count(*) n FROM ob_messages WHERE workspace=?") > 0,
    seo: checked > 0 && !checking && !answering,
  };
  const unused = !row && !leads && !p && !["connections", "apis", "workflows"].some((k) => store.list(w, k).length);
  const choice = (row?.choice as Choice | undefined) ?? null;
  const via = source(store, w).via;
  const rank = p && kws ? rankEstimate(store, p) : null;
  const ai = p ? aiEstimate(store, p) : null;
  return {
    // `open`: a workspace nobody has started with, so the console opens on the question.
    open: unused,
    show: unused || (!!row && !row.dismissed && !(choice && results[choice])),
    choice,
    results,
    // An agent counts once it has called.
    agent: n("SELECT count(*) n FROM access_tokens WHERE workspace=? AND last_used IS NOT NULL") > 0,
    mailbox: mailboxes(store, w).some((m) => m.connected),
    lists: store.db.prepare("SELECT l.name, count(x.lead_id) leads FROM ob_lists l JOIN ob_list_leads x ON x.list_id=l.id WHERE l.workspace=? GROUP BY l.id ORDER BY l.id DESC LIMIT 20").all(w),
    findPrice: instantConfigured() ? (findCost(store, FIRST_PEOPLE)?.max ?? null) : null,
    people: FIRST_PEOPLE,
    site: p ? { id: p.id, domain: p.domain, keywords: kws, prompts: ai!.prompts, checked, checking: checking > 0, answers, answering: answering > 0 } : null,
    // Through the workspace's own DataForSEO account the price is that account's, not credit.
    seo: { via, price: via === "none" ? null : Math.round(((rank?.usd ?? 0) + (ai?.usd ?? 0)) * 1e6) / 1e6 },
  };
}

export function configureFirstRun(app: Express, store: Store, permit: (p: string) => RequestHandler) {
  app.post("/api/first-run", permit("read"), (req, res: Response) => {
    const i = res.locals.identity as Identity;
    const { choice, dismissed } = req.body ?? {};
    if (choice !== undefined && choice !== null && !CHOICES.includes(choice)) throw Object.assign(new Error(`choice is one of: ${CHOICES.join(", ")}.`), { status: 400, safe: true });
    const row = mine(store, i) ?? { user: i.user };
    store.put(i.workspace, KIND, { ...row, ...(choice !== undefined ? { choice } : {}), dismissed: dismissed === true });
    res.json(firstRun(store, i));
  });
}
