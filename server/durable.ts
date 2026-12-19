import { DBOS } from "@dbos-inc/dbos-sdk";
// Importing the app runtime registers its workflow with DBOS, which must happen before launch.
import "./apps/runtime.js";

// ── Durable execution (DBOS) ─────────────────────────────────────────────────
// Long-running work (an app's workflows: an email sequence that waits days between emails and
// stops on a reply) runs as DBOS workflows: every step is checkpointed in Postgres, sleeps and waits for messages survive
// restarts and deploys, and a workflow interrupted by a crash resumes where it stopped. DBOS keeps
// only its own state in Postgres; OrbytLink's data stays in SQLite.
//
// Off unless DBOS_SYSTEM_DATABASE_URL is set; features that need it say so instead of running.
//
// The application version is fixed on purpose. DBOS recovers a pending workflow only in a process
// with the version it started on, and by default that version is a hash of the code, so every
// deploy would strand sequences that are waiting. With a fixed version every deploy picks them up,
// which means workflow code must stay replay-compatible: keep the order of steps, sleeps and
// receives in a workflow the same, or branch on DBOS.patch() for a change. Change this value only
// together with a plan for the workflows still pending on the old one.
export const DURABLE_VERSION = "orbytlink-durable-1";

export const durableConfigured = () => !!process.env.DBOS_SYSTEM_DATABASE_URL;
export const durableReady = () => DBOS.isInitialized();

export async function startDurable(url = process.env.DBOS_SYSTEM_DATABASE_URL) {
  if (!url) return false;
  DBOS.setConfig({
    name: "orbytlink",
    systemDatabaseUrl: url,
    applicationVersion: DURABLE_VERSION,
    logLevel: process.env.DBOS_LOG_LEVEL || "warn",
  });
  await DBOS.launch();
  return true;
}

export async function stopDurable() {
  if (DBOS.isInitialized()) await DBOS.shutdown();
}

// Keep trying to start until Postgres answers (on a fresh deploy it can come up after the app).
// Never throws; calls onUp once DBOS is running. Returns a function that stops trying.
export function keepStartingDurable(onUp: () => void, retryMs = Number(process.env.DBOS_RETRY_MS) || 30_000) {
  let stopped = false,
    attempt = 0,
    timer: NodeJS.Timeout | undefined;
  const tryOnce = async () => {
    if (stopped) return;
    try {
      if (await startDurable()) onUp();
    } catch (error) {
      if (DBOS.isInitialized()) await DBOS.shutdown().catch(() => {});
      // The first failure in full, then a short line now and then.
      if (attempt === 0) console.error("Durable workflows could not start yet; apps wait for Postgres. Retrying.", error);
      else if (attempt % 10 === 0) console.error(`Durable workflows still not started after ${attempt + 1} attempts: ${(error as Error).message}`);
      attempt++;
      if (!stopped) timer = setTimeout(() => void tryOnce(), retryMs);
    }
  };
  void tryOnce();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
