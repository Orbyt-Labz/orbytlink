// A real crash: the process running the email-sequencer app is killed with SIGKILL while a contact
// waits for the next email, and a new process picks it up from Postgres. Needs DBOS_TEST_DATABASE_URL
// (see tests/apps-sequencer.test.ts); skipped without it.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";
import { DatabaseSync } from "node:sqlite";

const SERVER = process.env.DBOS_TEST_DATABASE_URL;
const child = path.resolve("tests/fixtures/apps-crash-child.ts");

describe.skipIf(!SERVER)("an app workflow after a crash", () => {
  const dbName = `orbytlink_crash_test_${process.pid}_${Date.now()}`;
  const dbUrl = SERVER ? Object.assign(new URL(SERVER), { pathname: `/${dbName}` }).toString() : "";
  const dir = mkdtempSync(path.join(tmpdir(), "orbytlink-crash-"));
  const procs: ChildProcess[] = [];
  const run = (mode: string) => {
    const p = spawn(process.execPath, ["--import", "tsx", child, mode, dir, dbUrl], { stdio: ["ignore", "pipe", "pipe"] });
    procs.push(p);
    let err = "";
    p.stderr!.on("data", (b) => (err += b));
    return new Promise<ChildProcess>((resolve, reject) => {
      p.stdout!.on("data", (b) => String(b).includes("ready") && resolve(p));
      p.on("exit", (code) => reject(new Error(`child exited ${code}: ${err}`)));
    });
  };
  const sent = () => (existsSync(`${dir}/sent.jsonl`) ? readFileSync(`${dir}/sent.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const status = () => {
    const db = new DatabaseSync(`${dir}/orbytlink.sqlite`, { readOnly: true });
    try {
      const r = db.prepare("SELECT data FROM app_rows WHERE tbl='contacts'").get() as { data: string } | undefined;
      if (!r) return null;
      const { status, step } = JSON.parse(r.data);
      return { status, step } as { status: string; step: number };
    } finally {
      db.close();
    }
  };
  async function until(ok: () => boolean, ms = 20_000) {
    const end = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`Timed out: sent=${JSON.stringify(sent())} status=${JSON.stringify(status())}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  afterAll(async () => {
    for (const p of procs) if (p.exitCode === null) p.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
    const c = new pg.Client({ connectionString: SERVER });
    await c.connect();
    await c.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await c.end();
  }, 30_000);

  it("resumes in a new process and sends each email exactly once", async () => {
    const first = await run("start");
    await until(() => sent().length === 1);
    // Killed mid-wait: no shutdown, no chance to save anything.
    first.kill("SIGKILL");
    await new Promise((r) => first.once("exit", r));
    expect(status()).toEqual({ status: "active", step: 1 });
    await new Promise((r) => setTimeout(r, 2500)); // the 2-"day" delay passes while nothing runs
    expect(sent()).toHaveLength(1);
    await run("resume");
    await until(() => status()?.status === "done");
    expect(sent().map((s) => s.text)).toEqual(["One", "Two"]);
    expect(new Set(sent().map((s) => s.requested)).size).toBe(2);
  }, 60_000);
});

it("is skipped without DBOS_TEST_DATABASE_URL", () => expect(true).toBe(true));
