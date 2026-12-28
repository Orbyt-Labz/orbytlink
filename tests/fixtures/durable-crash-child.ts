// Child process for tests/workflow-crash.test.ts: starts a durable run whose second call never
// returns, prints the run id once that call is under way, and waits to be killed (kill -9).
import { appendFileSync } from "node:fs";
import { createApp } from "../../server/app";
import { Store } from "../../server/store";
import type { ServiceAdapters } from "../../server/adapters";
import { startDurable } from "../../server/durable";
import { bindWorkflowEngine, waitFor } from "../../server/workflows";
import { inject } from "../inject";

const [dbFile, dbosUrl, callLog] = process.argv.slice(2);
process.env.OUTBOUND_HOSTS = "*";
const store = new Store(dbFile);
const services: ServiceAdapters = {
  test: async () => ({ protocol: "mcp", tools: ["list", "send"].map((t) => ({ name: t, description: t, inputSchema: { type: "object" } })) }) as any,
  call: async (_c, tool) => {
    appendFileSync(callLog, `child:${tool}\n`);
    if (tool === "send") {
      console.log("SEND_STARTED");
      await new Promise(() => undefined);
    }
    return { content: [{ type: "text", text: JSON.stringify({ tool }) }] };
  },
} as ServiceAdapters;
const { app } = createApp(store, services);
bindWorkflowEngine(store, services);
waitFor.console = 200;
await startDurable(dbosUrl);
const api = (url: string, cookie: string, body?: unknown) => inject(app, { url, method: body ? "POST" : "GET", headers: { Cookie: cookie }, body });
const r = await inject(app, { url: "/api/auth/register", method: "POST", body: { name: "Crash", email: "crash@example.invalid", password: "Correct-horse-ship-2026" } });
const cookie = String(r.headers["set-cookie"]).split(";")[0];
const conn = (await api("/api/connections", cookie, { name: "CRM", kind: "mcp", endpoint: "https://crm.example/mcp" })).data;
await api(`/api/connections/${conn.id}/test`, cookie, {});
const wf = (await api("/api/workflows", cookie, { name: "Two steps", enabled: true, steps: [{ id: "list", tool: "crm__list", args: {} }, { id: "send", tool: "crm__send", args: {} }] })).data;
const out = (await api(`/api/workflows/${wf.id}/run`, cookie, { inputs: {} })).data;
console.log(`RUN ${out.runId}`);
