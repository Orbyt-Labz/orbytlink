import { createApp } from "./app.js";
import { adapters } from "./adapters.js";
import { bindWorkflowEngine, startScheduler } from "./workflows.js";
import { durableConfigured, keepStartingDurable, stopDurable } from "./durable.js";
import { startInstantSync } from "./instant.js";
import { startCodeAppScheduler } from "./codeapps/jobs.js";
import { startOutreachEngine } from "./outreach/engine.js";
import { startSeoEngine } from "./seo/engine.js";
import { startBilling } from "./billing.js";
import { createServer as createHttpServer } from "node:http";
const { app, store } = createApp();
// Workflow runs are durable (DBOS on Postgres) when DBOS_SYSTEM_DATABASE_URL is set: bound to the
// store first, because DBOS carries on interrupted runs as soon as it starts.
bindWorkflowEngine(store, adapters);
const stopStarting = durableConfigured() ? keepStartingDurable(() => console.log("Durable workflows on (DBOS)")) : undefined;
// Scheduled workflows: checked every 20 seconds, each due minute runs once.
const scheduler = startScheduler(store, adapters);
// The instant-tools catalog: copied from upstream once a day.
startInstantSync(store);
// Apps' background jobs and schedules (codeapps/jobs.ts): checked every 5 seconds.
startCodeAppScheduler(store, adapters);
// Outreach: prepares, sends and watches for replies every 30 seconds (outreach/engine.ts).
startOutreachEngine(store);
// SEO: scheduled rank checks and AI runs, collecting queued checks, every minute (seo/engine.ts).
startSeoEngine(store, adapters);
// Plans: open checkouts and renewals are checked with the payment provider every 5 minutes (billing.ts).
startBilling(store);
const http = createHttpServer(app);
const serveFrontend = process.env.WORKSTATION_API_ONLY !== "true";
if (serveFrontend && process.env.NODE_ENV !== "production") {
  const { createServer } = await import("vite");
  const vite = await createServer({
    server: { middlewareMode: true, hmr: { server: http } },
    appType: "spa",
  });
  app.use(vite.middlewares);
} else if (serveFrontend) {
  const express = (await import("express")).default;
  app.use(express.static("dist"));
  app.get("/{*path}", (_req, res) => res.sendFile("index.html", { root: "dist" }));
}
const port = Number(process.env.PORT || 3100);
http.on("error", (error: NodeJS.ErrnoException) => {
  console.error(
    `OrbytLink could not listen on ${process.env.HOST || "127.0.0.1"}:${port}: ${error.code || error.message}`,
  );
  process.exit(1);
});
http.listen(port, process.env.HOST || "127.0.0.1", () =>
  console.log(`OrbytLink gateway http://127.0.0.1:${port} · MCP at /mcp`),
);
process.on("unhandledRejection", (error) =>
  console.error(`[${new Date().toISOString()}] Unhandled rejection`, error),
);
// Docker sends SIGTERM on stop/deploy: finish in-flight requests (tool calls run up to two
// minutes), then close the database cleanly. A second signal, or 130s, forces the exit.
let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log(`OrbytLink stopping (${signal})…`);
    setTimeout(() => process.exit(1), 130_000).unref();
    // Durable runs finish the call they are on, stop there, and carry on after the restart.
    clearInterval(scheduler);
    stopStarting?.();
    const drained = stopDurable().catch((e) => console.error("Stopping durable workflows", e));
    http.close(() => {
      void drained.finally(() => {
        store.db.close();
        process.exit(0);
      });
    });
    http.closeIdleConnections();
  });
