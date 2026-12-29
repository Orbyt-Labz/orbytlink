// The first thing a new workspace sees (#start): three choices, each with the few steps to a real
// result. Which steps are done comes from the server (server/first-run.ts).
import { useState, type ReactNode } from "react";
import { Check, LoaderCircle } from "./icons";

type Data = Record<string, any>;
type Call = (path: string, body?: unknown, method?: string) => Promise<any>;
const CHOICES = [
  { id: "customers", name: "Find customers", text: "Describe who you sell to and get a list of people with work emails.", need: "Needs credit" },
  { id: "campaign", name: "Run a campaign", text: "Write emails to a list you have. You approve each one before it goes out.", need: "Needs a Gmail account" },
  { id: "seo", name: "Track SEO and AI search", text: "See where your site ranks on Google and whether AI answers mention it.", need: "Needs your site's address" },
];
const money = (n: number) => `$${n >= 0.01 ? (Math.ceil(n * 100 - 1e-6) / 100).toFixed(2) : n.toFixed(4)}`;

function Step({ title, done, children }: { title: string; done?: boolean; children?: ReactNode }) {
  return (
    <li>
      <p><strong>{title}</strong>{done && <span className="step-done"><Check size={14} /> Done</span>}</p>
      <div className="step-body">{children}</div>
    </li>
  );
}

export function StartPage({ state: s, call, refresh, runReady, onSkip }: { state: Data; call: Call; refresh: () => Promise<void>; runReady: (id: string, inputs: Record<string, string>) => Promise<void>; onSkip: () => void }) {
  const f: Data = s.firstRun;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [people, setPeople] = useState("");
  const [site, setSite] = useState("");
  const [keywords, setKeywords] = useState("");
  const [questions, setQuestions] = useState("");
  const can = s.identity.permissions.includes("call"), admin = s.identity.permissions.includes("configure");
  const balance = (s.ai?.balance || 0) / 1e6;
  const act = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name);
    setError("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const choose = (choice: string | null) => act("choice", () => call("/first-run", { choice }));
  const agent = (ask: string) => (
    <Step title="Connect your agent" done={f.agent}>
      <p className="muted">Then you can ask Claude, ChatGPT or Cursor: “{ask}” You can also do this later and use the next steps here.</p>
      {!f.agent && <a className="secondary compact" href="#connect-agents">Connect an agent</a>}
    </Step>
  );
  // Shown only when the paid step costs more than the workspace has.
  const credit = (price: number | null) => price !== null && price > balance && (
    <Step title="Add credit">
      <p className="muted">The next step costs up to {money(price)}. You have ${balance.toFixed(2)}.</p>
      {admin ? <a className="secondary compact" href="#credit">Add credit</a> : <p className="muted">Ask an admin of this workspace to add it.</p>}
    </Step>
  );
  const chosen = CHOICES.find((c) => c.id === f.choice);
  const spin = (name: string, label: string) => <>{busy === name && <LoaderCircle size={15} className="spin" />} {label}</>;

  if (!chosen)
    return (
      <>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="tpl-grid">
          {CHOICES.map((c) => (
            <button type="button" className="tpl-card" key={c.id} disabled={!!busy} onClick={() => void choose(c.id)}>
              <span className="tpl-name">{c.name}</span>
              <span className="tpl-desc">{c.text}</span>
              <span className="tpl-foot"><span>{c.need}</span></span>
            </button>
          ))}
        </div>
        <div><button className="text-button" onClick={onSkip}>Skip for now</button></div>
      </>
    );

  const seoPrice = f.seo.price as number | null;
  return (
    <>
      {error && <div className="error" role="alert">{error}</div>}
      <section className="panel">
        <div className="section-heading"><h2>{chosen.name}</h2><button className="text-button" onClick={() => void choose(null)}>Choose something else</button></div>
        <ol className="setup-steps start-steps">
          {chosen.id === "customers" && (
            <>
              {agent("Build me a lead list of operations leaders at logistics companies in Spain.")}
              {credit(f.findPrice)}
              <Step title="Build your first list" done={f.results.customers}>
                {f.findPrice === null ? (
                  <p className="muted">Finding people isn't available on this server. You can import a list in <a href="/outreach#leads">Outreach</a>.</p>
                ) : (
                  <>
                    <p className="muted">Describe your ideal customer. Looking for {f.people} people costs up to {money(f.findPrice)}; you see the price again before it runs.</p>
                    {f.results.customers && <a className="secondary compact" href="/outreach#leads">See your leads</a>}
                    <button className={f.results.customers ? "secondary compact" : "primary"} disabled={!can || !!busy} onClick={() => void act("run", () => runReady("lead-list", { people: String(f.people), list: "My first list" }))}>{spin("run", f.results.customers ? "Build another" : "Describe your customer")}</button>
                  </>
                )}
              </Step>
            </>
          )}
          {chosen.id === "campaign" && (
            <>
              {agent("Write a campaign for my list and hold it for my approval.")}
              <Step title="Connect Gmail" done={f.mailbox}>
                <p className="muted">Your campaign is sent from this account.</p>
                {!f.mailbox && (admin ? <button className="secondary compact" disabled={!!busy} onClick={() => void act("gmail", async () => void window.open((await call("/outreach/mailboxes/connect", {})).url, "_blank", "popup,width=520,height=680"))}>{spin("gmail", "Connect Gmail")}</button> : <p className="muted">Ask an admin of this workspace to connect it.</p>)}
              </Step>
              <Step title="Add people to email" done={f.lists.length > 0}>
                {f.lists.length ? <p className="muted">Your list: {f.lists[0].name}, {f.lists[0].leads} {f.lists[0].leads === 1 ? "person" : "people"}.</p> : (
                  <>
                    <label className="field"><span>One person per line: email, first name</span><textarea rows={4} value={people} onChange={(e) => setPeople(e.target.value)} placeholder={"bo@example.com, Bo\ncy@example.com, Cy"} /></label>
                    <button className="secondary compact" disabled={!can || !!busy || !people.trim()} onClick={() => void act("people", async () => {
                      const rows = people.split("\n").map((l) => l.split(/[,;\t]/).map((x) => x.trim())).filter(([email]) => email).map(([email, first_name = ""]) => ({ email, first_name }));
                      const r = await call("/outreach/leads/import", { list: "My first list", rows });
                      if (!r.added && !r.updated) throw new Error("None of those lines has an email address that can be used.");
                    })}>{spin("people", "Save the list")}</button>
                  </>
                )}
              </Step>
              <Step title="Write the emails" done={f.results.campaign}>
                <p className="muted">Say what you offer. Three emails are written and held; none is sent until you approve it.</p>
                {f.results.campaign && <a className="secondary compact" href="/outreach#review">Review your emails</a>}
                <button className={f.results.campaign ? "secondary compact" : "primary"} disabled={!can || !!busy || !f.mailbox || !f.lists.length} onClick={() => void act("run", () => runReady("campaign-from-list", { list: f.lists[0].name, campaign: "My first campaign" }))}>{spin("run", f.results.campaign ? "Write another" : "Write the campaign")}</button>
              </Step>
            </>
          )}
          {chosen.id === "seo" && (
            <>
              {agent("How did my rankings and AI mentions change this week?")}
              <Step title="Add your site" done={!!f.site?.keywords}>
                {f.site?.keywords ? <p className="muted">{f.site.domain}: {f.site.keywords} {f.site.keywords === 1 ? "search" : "searches"}{f.site.prompts ? `, ${f.site.prompts} AI ${f.site.prompts === 1 ? "question" : "questions"}` : ""}.</p> : (
                  <>
                    <label className="field"><span>Your site</span><input value={f.site?.domain ?? site} disabled={!!f.site} onChange={(e) => setSite(e.target.value)} placeholder="example.com" /></label>
                    <label className="field"><span>Searches you want to rank for, one per line</span><textarea rows={3} value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="fleet routing software" /></label>
                    <label className="field"><span>Questions people ask AI about what you sell, one per line (optional)</span><textarea rows={2} value={questions} onChange={(e) => setQuestions(e.target.value)} placeholder="What is the best routing software for small fleets?" /></label>
                    <button className="secondary compact" disabled={!can || !!busy || !(f.site || site.trim()) || !keywords.trim()} onClick={() => void act("site", async () => {
                      const project = f.site?.id ?? (await call("/seo/do/create_project", { domain: site })).project.id;
                      if (questions.trim()) await call("/seo/do/add_prompts", { project, prompts: questions.split("\n") });
                      await call("/seo/do/save_keywords", { project, keywords: keywords.split("\n"), track: true });
                    })}>{spin("site", "Save")}</button>
                  </>
                )}
              </Step>
              {!!f.site?.keywords && f.seo.via === "instant" && !f.results.seo && credit(seoPrice)}
              <Step title="Run the first check" done={f.results.seo}>
                {f.seo.via === "none" ? <p className="muted">Checks need a DataForSEO account. {admin ? <a href="#catalog">Connect it from the Catalog</a> : "Ask an admin to connect it"}.</p>
                  : f.site?.checking || f.site?.answering ? <p className="muted"><LoaderCircle size={14} className="spin" /> Checking now. This usually takes a few minutes; you can leave this page.</p>
                  : f.results.seo ? <a className="secondary compact" href="/seo">See your positions</a>
                  : (
                    <>
                      <p className="muted">{!f.site?.keywords ? "You see the price once your site is saved." : `Costs up to ${money(seoPrice || 0)}${f.seo.via === "own" ? ", charged by your own DataForSEO account" : " of credit"}.`}</p>
                      <button className="primary" disabled={!can || !!busy || !f.site?.keywords} onClick={() => void act("check", async () => {
                        await call("/seo/do/check_rankings", { project: f.site.id });
                        if (f.site.prompts && !f.site.answers) await call("/seo/do/run_ai_visibility", { project: f.site.id });
                      })}>{spin("check", "Check now")}</button>
                    </>
                  )}
              </Step>
              <Step title="Get your report">
                <p className="muted">A short summary of where you stand and what to do next.</p>
                <button className={f.results.seo ? "primary" : "secondary compact"} disabled={!can || !!busy || !f.results.seo} onClick={() => void act("run", () => runReady("weekly-visibility", { site: f.site.domain }))}>{spin("run", "Write the report")}</button>
              </Step>
            </>
          )}
        </ol>
      </section>
      <div><button className="text-button" onClick={onSkip}>{f.results[chosen.id] ? "Finish setup" : "Skip for now"}</button></div>
    </>
  );
}
