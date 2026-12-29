import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";

// Gateway, workflows and SEO refer to each other. Whichever is loaded first, every file must find the
// values it needs while loading: a mistake here stops the server from starting, or quietly turns the
// SEO cache off (repeated searches would be paid for again). Each starts in its own process.
const run = promisify(execFile);
const first = ["gateway", "workflows", "workflow-cost", "first-run", "crm", "seo/tools", "seo/service", "seo/engine", "outreach/tools", "app"];
it("loads whichever server file comes first", async () => {
  const failed: string[] = [];
  const queue = [...first];
  const worker = async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      await run(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `await import(${JSON.stringify(new URL(`../server/${f}.ts`, import.meta.url).href)}); process.exit(0)`], { env: { ...process.env, NODE_ENV: "test" } }).catch((e) => failed.push(`${f}: ${String(e.stderr).slice(0, 300)}`));
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  expect(failed).toEqual([]);
}, 60_000);
