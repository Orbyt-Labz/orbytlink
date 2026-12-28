import { DBOS } from "@dbos-inc/dbos-sdk";

// ── Durable execution (DBOS) ─────────────────────────────────────────────────
// Workflow runs execute as DBOS workflows: every tool call is a checkpointed step in Postgres, runs
// wait in a durable queue with a limit per workspace, a run that pauses for a decision waits durably
// (for a day) and a run cut off by a crash or a deploy carries on where it stopped when the server is
// back. DBOS keeps only its own state in Postgres; OrbytLink's data stays in SQLite.
//
// Off unless DBOS_SYSTEM_DATABASE_URL is set. Without it workflows run in-process as before (tests,
// local development): the same interpreter, without the durability.
//
// The application version is fixed on purpose. DBOS recovers a pending workflow only in a process
// with the version it started on, and by default that version is a hash of the code, so every
// deploy would strand runs that are waiting. With a fixed version every deploy picks them up, which
// means the run interpreter must stay replay-compatible: keep the order of steps and waits the same
// for the same definition, or branch on DBOS.patch() for a change. Change this value only together
// with a plan for the runs still pending on the old one.
export const DURABLE_VERSION = "orbytlink-workflows-1";
export const WORKFLOW_QUEUE = "orbytlink-workflows";

export const durableConfigured = () => !!process.env.DBOS_SYSTEM_DATABASE_URL;
let ready = false;
export const durableReady = () => ready && DBOS.isInitialized();

// Stopping (a deploy): calls under way finish and are saved, and each run is then held before its
// next step. DBOS still has it as pending, so the restarted server carries it on from there and no
// finished call is made twice.
let stopping = false;
let runs = { active: 0, held: 0 };
const stopListeners = new Set<() => void>();
export const durableStopping = () => stopping;
export const onDurableStop = (listener: () => void) => void stopListeners.add(listener);
export async function trackRun<T>(body: () => Promise<T>): Promise<T> {
  const mine = runs;
  mine.active++;
  try {
    return await body();
  } finally {
    mine.active--;
  }
}
// Called before each step. Inside a step (a nested workflow) the outer call has to finish, so it goes on.
export async function holdIfStopping() {
  if (!stopping || DBOS.isInStep()) return;
  runs.held++;
  await new Promise<never>(() => undefined);
}

// Limits: how many runs this server works on at once, and how many of those one workspace can have.
export const queueLimits = () => ({
  workerConcurrency: Number(process.env.WORKFLOW_CONCURRENCY) || 32,
  partitionConcurrency: Number(process.env.WORKFLOW_CONCURRENCY_PER_WORKSPACE) || 4,
});

export async function startDurable(url = process.env.DBOS_SYSTEM_DATABASE_URL) {
  if (!url) return false;
  stopping = false;
  runs = { active: 0, held: 0 };
  DBOS.setConfig({
    name: "orbytlink",
    systemDatabaseUrl: url,
    applicationVersion: DURABLE_VERSION,
    logLevel: process.env.DBOS_LOG_LEVEL || "warn",
  });
  await DBOS.launch();
  // Queue settings live in Postgres, so they are registered after launch. Per-workspace limits come
  // from partitions: every run is enqueued with its workspace as the partition key.
  await DBOS.registerQueue(WORKFLOW_QUEUE, { ...queueLimits(), onConflict: "always_update" });
  ready = true;
  return true;
}

// Waits up to drainMs for calls under way (a tool call can take two minutes).
export async function stopDurable(drainMs = 115_000) {
  if (!DBOS.isInitialized()) {
    ready = false;
    return;
  }
  stopping = true;
  ready = false;
  for (const listener of stopListeners) listener();
  const until = Date.now() + drainMs;
  while (runs.active > runs.held && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  // The second is for DBOS to save the outcome of runs that just finished.
  await DBOS.shutdown({ workflowCompletionTimeoutMS: 1000 });
}

// Keep trying to start until Postgres answers (on a fresh deploy it can come up after the app).
// Never throws; calls onUp once DBOS is running. Returns a function that stops trying.
export function keepStartingDurable(onUp: () => void = () => undefined, retryMs = Number(process.env.DBOS_RETRY_MS) || 15_000) {
  let stopped = false,
    attempt = 0,
    timer: NodeJS.Timeout | undefined;
  const tryOnce = async () => {
    if (stopped) return;
    try {
      if (await startDurable()) onUp();
    } catch (error) {
      ready = false;
      if (DBOS.isInitialized()) await DBOS.shutdown().catch(() => {});
      // The first failure in full, then a short line now and then.
      if (attempt === 0) console.error("Durable workflows could not start yet; runs stay in-process until Postgres answers. Retrying.", error);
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
