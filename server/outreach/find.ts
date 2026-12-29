// A lead list from a description of the ideal customer: people who match, then a work email for each,
// from OrbytLink's ready data tools at their listed prices. Only people with an email are kept, and
// nobody on the do-not-contact list or who has bounced or unsubscribed.
import type { Store } from "../store.js";
import type { Identity } from "../schema.js";
import { callInstant, instantConfigured, instantTool } from "../instant.js";
import { aiSummary, creditLink, usd } from "../ai.js";
import { cleanEmail, fail, importLeads, suppressed } from "./service.js";

const PEOPLE = "parallel.people.search"; // a plain description in; name, profile and summary out
const EMAIL = "best.people.email.find"; // a profile in; the work email out, charged only when found
export const MAX_FIND = 50;
export const findLimit = (v: unknown) => Math.max(5, Math.min(MAX_FIND, Math.round(Number(v)) || 25));
export function findCost(store: Store, limit: number) {
  const price = (id: string) => {
    try {
      return instantTool(store, id).price.usd;
    } catch {
      return null;
    }
  };
  const [search, email] = [price(PEOPLE), price(EMAIL)];
  return search === null || email === null ? null : { search, email, max: search + limit * email };
}
// The first email address in an answer, wherever the provider put it.
const ADDRESS = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;
export function emailIn(v: any, depth = 0): string | undefined {
  if (!v || typeof v !== "object" || depth > 5) return;
  for (const k of ["email", "work_email", "email_address"]) if (typeof v[k] === "string" && ADDRESS.test(v[k].trim())) return cleanEmail(v[k]);
  for (const k of Object.keys(v)) if (k !== "raw") {
    const hit = emailIn(v[k], depth + 1);
    if (hit) return hit;
  }
}
const FREE = /^(gmail|googlemail|yahoo|hotmail|outlook|live|icloud|me|aol|proton|protonmail|gmx)\./;

export async function buildList(store: Store, i: Identity, input: { description?: unknown; limit?: unknown; list?: unknown }) {
  const w = i.workspace;
  const description = String(input.description ?? "").trim().slice(0, 1500);
  const list = String(input.list ?? "").trim();
  if (description.length < 8) throw fail("Describe the customers: their role, industry, company size and place.", 400);
  if (!list) throw fail("Give the list a name.", 400);
  const limit = findLimit(input.limit);
  const cost = instantConfigured() ? findCost(store, limit) : null;
  if (!cost) throw fail("Finding people isn't available on this OrbytLink server right now. You can still import leads from a file.", 412);
  const s = aiSummary(store, w);
  if (s.balance < Math.ceil(cost.max * 1_000_000)) throw fail(`Not enough credit: finding ${limit} people costs up to $${cost.max.toFixed(2)} and the balance is $${usd(s.balance).toFixed(2)}. An admin can add credit at ${creditLink()}.`, 402);

  const found = await callInstant(store, i, { id: PEOPLE, body: { entity_type: "people", objective: description, match_limit: limit } }, "workflow");
  let spent = found.costUsd;
  const answer: any = found.result;
  const people = ((answer?.entities ?? answer?.output?.entities ?? answer?.data?.entities ?? []) as any[]).filter((p) => p?.name && /^https?:\/\/([a-z]+\.)?linkedin\.com\/in\//i.test(String(p.url))).slice(0, limit);
  const rows: Record<string, string>[] = [];
  let noEmail = 0, blocked = 0, failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < people.length) {
      const p = people[next++];
      try {
        const r = await callInstant(store, i, { id: EMAIL, body: { linkedin_url: String(p.url) } }, "workflow");
        spent += r.costUsd;
        const email = emailIn(r.result);
        const domain = email?.split("@")[1] ?? "";
        if (!email || FREE.test(domain)) noEmail++;
        else if (suppressed(store, w, email)) blocked++;
        else {
          const [first, ...rest] = String(p.name).trim().split(/\s+/);
          rows.push({ email, first_name: first, last_name: rest.join(" "), company: "", linkedin: String(p.url), website: domain, about: String(p.description ?? "").replace(/\s+/g, " ").slice(0, 600) });
        }
      } catch {
        // Not found, or this one lookup failed: the others go on.
        failed++;
      }
    }
  };
  await Promise.all(Array.from({ length: 5 }, worker));
  const saved = rows.length ? importLeads(store, i, { rows, list }) : { added: 0, updated: 0, skipped: 0, listId: null };
  return {
    list: rows.length ? list : null,
    listId: saved.listId,
    leads: rows.map(({ email, first_name, last_name, about, linkedin }) => ({ name: `${first_name} ${last_name}`.trim(), email, about, linkedin })),
    matched: people.length,
    withEmail: rows.length,
    withoutEmail: noEmail + failed,
    leftOut: blocked,
    costUsd: Math.round(spent * 1e6) / 1e6,
    ...(rows.length ? {} : { note: people.length ? "No work emails were found for the people who matched. Try a different description." : "Nobody matched. Try a broader description." }),
  };
}
