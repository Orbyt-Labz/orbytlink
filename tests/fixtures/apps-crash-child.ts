// A stand-in OrbytLink process for tests/apps-crash.test.ts: it runs the email-sequencer app on DBOS
// with a file-backed fake Gmail, so a second process can see what the first one sent.
//   start <dataDir> <dbUrl>   make a two-email sequence for one contact and start it
//   resume <dataDir> <dbUrl>  only launch DBOS, which recovers whatever was pending
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { Store } from "../../server/store";
import { startDurable } from "../../server/durable";
import { configureApps, startRowWorkflows } from "../../server/apps/runtime";
import { initAppTables, insertApp, insertRow, latestManifest, listRows, updateApp } from "../../server/apps/store";
import type { Mailer } from "../../server/apps/gmail";

const [mode, dataDir, dbUrl] = process.argv.slice(2);
const log = `${dataDir}/sent.jsonl`;
const sent = (): any[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const mailer: Mailer = {
  async send(m) {
    const n = sent().length + 1;
    const out = { providerId: `m${n}`, threadId: "t1", messageId: `<gmail-${n}@mail.gmail.com>` };
    appendFileSync(log, JSON.stringify({ requested: m.messageId, to: m.to, text: m.text, ...out }) + "\n");
    return out;
  },
  async findSent(messageId) {
    const s = sent().find((x) => x.requested === messageId);
    return s ? { providerId: s.providerId, threadId: s.threadId, messageId: s.messageId } : undefined;
  },
  async thread() {
    return { replied: false, bounced: false, autoReplies: 0 };
  },
};

const store = new Store(dataDir, "a".repeat(64));
initAppTables(store);
configureApps({ store, mailer: () => mailer, dayMs: 1000, holdMs: 250, retrySeconds: 0.05 });
process.env.DBOS_LOG_LEVEL = "error";
await startDurable(dbUrl);
if (mode === "start") {
  const now = Date.now();
  const { ws, manifest } = latestManifest(store, "w1", "email-sequencer")!;
  const settings = { connection: "c1", steps: [{ subject: "Hi", body: "One", delayDays: 0 }, { subject: "", body: "Two", delayDays: 2 }], dailyCap: 50, finalWaitDays: 0 };
  const app = insertApp(store, { workspace: "w1", ws, manifest, name: "Crash test", settings, user: "u1" }, now);
  insertRow(store, app, manifest, "contacts", { email: "ada@example.com", name: "Ada", fields: {}, status: "pending", step: 0 }, now);
  updateApp(store, app.id, { status: "active" }, now);
  await startRowWorkflows({ ...app, status: "active" }, manifest, "contacts", listRows(store, app, manifest, "contacts"));
}
console.log("ready");
// Stay up until killed.
setInterval(() => {}, 1 << 30);
