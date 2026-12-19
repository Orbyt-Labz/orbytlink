import { beforeEach, describe, expect, it } from "vitest";
import type { Express } from "express";
import { createApp } from "../server/app";
import { Store } from "../server/store";
import { inject } from "./inject";

// An app is a file: sharing lets another workspace copy its manifest and functions. The copy is
// that workspace's own, run on its settings, schedules and credit.
let app: Express;
const people: Record<string, string> = {};
const as = (who: string) => (url: string, body?: unknown, method = body ? "POST" : "GET") => inject(app, { url, method, headers: { Cookie: people[who] }, body });
async function register(name: string) {
  const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name, email: `${name.toLowerCase()}@example.invalid`, password: "Correct-horse-ship-2026" } });
  people[name] = String(r.headers["set-cookie"]).split(";")[0];
}
const manifest = (version: string) => ({
  key: "lead-scorer",
  name: "Lead scorer",
  description: `Scores leads (${version})`,
  tables: { leads: { fields: { title: { type: "string", required: true }, grade: { type: "string", input: false } } } },
  workflows: {
    score: {
      trigger: { insert: "leads" },
      steps: [
        { action: "function", args: { name: "'grade'", input: "{title: row.title}" }, as: "g" },
        { update: { set: { grade: "g.grade" } } },
      ],
    },
  },
  views: [{ type: "log" }],
});
const GRADE = "function run({ title }) { return { grade: /vp/i.test(title) ? 'A' : 'B' }; }";

beforeEach(async () => {
  ({ app } = createApp(new Store(":memory:")));
  for (const n of ["Ana", "Ben", "Cal"]) await register(n);
  // Ana builds the app in her organization's workspace.
  expect((await as("Ana")("/api/orgs", { name: "Acme" })).status).toBe(200);
  expect((await as("Ana")("/api/functions", { name: "grade", description: "Grades a lead", code: GRADE })).status).toBe(200);
  expect((await as("Ana")("/api/app-manifests", manifest("v1"))).data).toMatchObject({ key: "lead-scorer", version: 1 });
});

describe("sharing apps between workspaces", () => {
  it("copies the manifest and its functions into the other workspace, which then runs its own app from it", async () => {
    const shared = await as("Ana")("/api/app-manifests/lead-scorer/share", { people: ["ben@example.invalid"] });
    expect(shared.data).toMatchObject({ key: "lead-scorer", sharedWith: { people: ["ben@example.invalid"], orgs: [] }, functions: ["grade"] });

    const offered = (await as("Ben")("/api/app-manifests/shared")).data;
    expect(offered).toEqual([expect.objectContaining({ name: "Lead scorer", version: 1, sharedBy: "ana@example.invalid", functions: ["grade"], installed: null })]);
    // Someone it wasn't shared with sees nothing and can't install it.
    expect((await as("Cal")("/api/app-manifests/shared")).data).toEqual([]);
    expect((await as("Cal")("/api/app-manifests/install", { from: offered[0].from })).status).toBe(404);

    const installed = await as("Ben")("/api/app-manifests/install", { from: offered[0].from });
    expect(installed.data).toMatchObject({ key: "lead-scorer", version: 1, functions: ["grade"] });
    expect((await as("Ben")("/api/functions/grade")).data.code).toBe(GRADE);
    // Ben's app is Ben's: his settings, in his workspace; Ana's workspace has no new app.
    const made = await as("Ben")("/api/apps", { app: "lead-scorer", name: "Ben's leads", settings: {} });
    expect(made.data).toMatchObject({ status: "draft", app: { key: "lead-scorer", version: 1 } });
    expect((await as("Ana")("/api/apps")).data.apps).toEqual([]);

    // A new version at Ana's reaches Ben as an update he chooses to take.
    await as("Ana")("/api/app-manifests", manifest("v2"));
    expect((await as("Ben")("/api/app-manifests/shared")).data[0].installed).toEqual({ key: "lead-scorer", version: 1, updateAvailable: true });
    expect((await as("Ben")("/api/app-manifests/install", { from: offered[0].from })).data).toMatchObject({ key: "lead-scorer", version: 2 });
    expect((await as("Ben")("/api/app-manifests/shared")).data[0].installed).toEqual({ key: "lead-scorer", version: 2, updateAvailable: false });
    // The app Ben already made stays on the version it was made from.
    expect((await as("Ben")(`/api/apps/${made.data.id}`)).data.app.version).toBe(1);

    // Stopping the share takes the offer away; Ben's copy stays his.
    expect((await as("Ana")("/api/app-manifests/lead-scorer/share", { stop: true })).data.sharedWith).toEqual({ people: [], orgs: [] });
    expect((await as("Ben")("/api/app-manifests/shared")).data).toEqual([]);
    expect((await as("Ben")("/api/apps")).data.templates.map((t: any) => t.key)).toContain("lead-scorer");
  });

  it("never replaces a function or app of the other workspace's own without being asked", async () => {
    await as("Ana")("/api/app-manifests/lead-scorer/share", { people: ["ben@example.invalid"] });
    const from = (await as("Ben")("/api/app-manifests/shared")).data[0].from;
    await as("Ben")("/api/functions", { name: "grade", description: "Ben's own grader", code: "function run() { return { grade: 'C' }; }" });
    const clash = await as("Ben")("/api/app-manifests/install", { from });
    expect(clash.status).toBe(409);
    expect(clash.data.error).toContain("replaceFunctions");
    expect((await as("Ben")("/api/functions/grade")).data.code).toContain("'C'");
    expect((await as("Ben")("/api/app-manifests/install", { from, replaceFunctions: true })).status).toBe(200);
    expect((await as("Ben")("/api/functions/grade")).data).toMatchObject({ version: 2, code: GRADE });

    // An app of Ben's own under the same key is never overwritten: install under another key.
    await as("Ana")("/api/app-manifests", { ...manifest("v1"), key: "scorer" });
    await as("Ana")("/api/app-manifests/scorer/share", { people: ["ben@example.invalid"] });
    await as("Ben")("/api/app-manifests", { ...manifest("Ben's"), key: "scorer" });
    const scorer = (await as("Ben")("/api/app-manifests/shared")).data.find((x: any) => x.from.endsWith("/scorer")).from;
    expect((await as("Ben")("/api/app-manifests/install", { from: scorer })).status).toBe(409);
    expect((await as("Ben")("/api/app-manifests/install", { from: scorer, as: "acme-scorer" })).data).toMatchObject({ key: "acme-scorer", version: 1 });
  });

  it("shares only with organizations the sharer belongs to, and only the workspace's own apps", async () => {
    const beta = (await as("Ben")("/api/orgs", { name: "Beta" })).data.id;
    expect((await as("Ana")("/api/app-manifests/lead-scorer/share", { orgs: [beta] })).status).toBe(403);
    expect((await as("Ana")("/api/app-manifests/email-sequencer/share", { people: ["ben@example.invalid"] })).status).toBe(400);
    expect((await as("Ben")("/api/app-manifests/lead-scorer/share", { people: ["cal@example.invalid"] })).status).toBe(404);
  });
});
