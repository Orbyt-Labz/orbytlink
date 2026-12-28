import { afterAll, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DBOS } from "@dbos-inc/dbos-sdk";
import { Store } from "../server/store";
import type { ServiceAdapters } from "../server/adapters";
import { startDurable, stopDurable } from "../server/durable";
import { bindWorkflowEngine, waitFor } from "../server/workflows";

// A real crash: a child process runs the server, is killed with SIGKILL in the middle of a run, and
// this process (a "restarted server" on the same SQLite file and Postgres) must finish the run
// without repeating the step that had already finished. Needs DBOS_TEST_DATABASE_URL.
const base = process.env.DBOS_TEST_DATABASE_URL;
const durable = base ? it : it.skip;
afterAll(async () => {
  if (base) await stopDurable();
});

durable("carries on a run cut off by a crash, without repeating finished steps", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orbytlink-crash-"));
  const dbFile = join(dir, "orbytlink.sqlite");
  const callLog = join(dir, "calls.log");
  writeFileSync(callLog, "");
  const url = new URL(base!);
  url.pathname = `/orbytlink_wf_crash_${Date.now()}`;
  waitFor.console = 200;

  const child = spawn(process.execPath, ["--import", "tsx", "tests/fixtures/durable-crash-child.ts", dbFile, url.toString(), callLog], { stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  const runId = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`child never started the run: ${out}`)), 45_000);
    child.stdout.on("data", (d) => {
      out += String(d);
      const m = /RUN (\S+)/.exec(out);
      if (m && out.includes("SEND_STARTED")) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
  });
  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));
  expect(readFileSync(callLog, "utf8").trim().split("\n")).toEqual(["child:list", "child:send"]);

  // The "restarted" server: same files, a working "send" this time. DBOS picks the run up on launch.
  const store = new Store(dbFile);
  const services = {
    test: async () => ({}),
    call: async (_c: unknown, tool: string) => {
      writeFileSync(callLog, `${readFileSync(callLog, "utf8")}parent:${tool}\n`);
      return { content: [{ type: "text", text: JSON.stringify({ tool, sent: true }) }] };
    },
  } as unknown as ServiceAdapters;
  bindWorkflowEngine(store, services);
  await startDurable(url.toString());
  const result: any = await DBOS.retrieveWorkflow(runId).getResult();
  expect(result.status).toBe("succeeded");
  expect(result.output).toContain('"sent":true');
  // "list" ran once, before the crash; only the call that was cut off ran again.
  expect(readFileSync(callLog, "utf8").trim().split("\n")).toEqual(["child:list", "child:send", "parent:send"]);
  const record = store.list(store.db.prepare("SELECT workspace FROM records WHERE kind='workflow_runs' LIMIT 1").get()!.workspace as string, "workflow_runs").find((r) => r.id === runId);
  expect(record).toMatchObject({ status: "succeeded", durable: true });
}, 90_000);
