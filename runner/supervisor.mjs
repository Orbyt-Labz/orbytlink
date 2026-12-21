// Starts workerd with the runner's config and keeps it healthy. workerd does not stop code that
// loops forever, and it keeps every app version it has loaded in memory, so this restarts it when
// it stops answering or grows too big. App data is on disk, so a restart loses nothing but
// requests in flight.
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const env = process.env;
if (!env.APPS_RUNNER_SECRET) {
  console.error("Set APPS_RUNNER_SECRET (the same value the gateway has).");
  process.exit(1);
}
const settings = {
  GATEWAY_ADDRESS: env.GATEWAY_ADDRESS || "api:3100",
  DATA_DIR: env.APPS_DATA_DIR || "/data",
  LISTEN: env.LISTEN || "*:8787",
  APP_MEMORY_MB: String(Number(env.APP_MEMORY_MB) || 128),
};
const port = Number(settings.LISTEN.split(":").pop());
const MAX_RSS_MB = Number(env.MAX_RSS_MB) || 2500;
mkdirSync(settings.DATA_DIR, { recursive: true });
// Written to a temp folder with a copy of host.js (workerd embeds files relative to the config),
// so the runner's own files can stay read-only.
const work = mkdtempSync(join(tmpdir(), "orbytlink-runner-"));
copyFileSync(join(here, "host.js"), join(work, "host.js"));
const config = join(work, "config.capnp");
writeFileSync(config, readFileSync(join(here, "config.template.capnp"), "utf8").replace(/\{\{(\w+)\}\}/g, (_, k) => settings[k]));

const bin = join(here, "node_modules", ".bin", "workerd");
let child, stopping = false, failures = 0, started = 0;
function start() {
  started = Date.now();
  failures = 0;
  child = spawn(bin, ["serve", config, "--experimental"], { stdio: "inherit", env });
  child.on("exit", (code, signal) => {
    if (stopping) process.exit(0);
    if (signal !== "SIGKILL") console.error(`workerd exited (${signal || code}); starting it again`);
    setTimeout(start, 500);
  });
}
function restart(why) {
  console.error(`Restarting workerd: ${why}`);
  started = Date.now(); // no health checks until the new one is up
  child.kill("SIGKILL"); // the exit handler starts it again
}
function rssMb(pid) {
  try {
    const m = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, "utf8"));
    return m ? Number(m[1]) / 1024 : 0;
  } catch {
    return 0; // not Linux: no check
  }
}
setInterval(async () => {
  if (!child?.pid || Date.now() - started < 10_000) return;
  const ok = await fetch(`http://127.0.0.1:${port}/__health`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);
  failures = ok ? 0 : failures + 1;
  if (failures >= 3) return restart("it stopped answering (an app may be stuck in a loop)");
  const rss = rssMb(child.pid);
  if (rss > MAX_RSS_MB) restart(`it uses ${Math.round(rss)} MB, over ${MAX_RSS_MB} MB`);
}, 5000).unref?.();
for (const s of ["SIGTERM", "SIGINT"])
  process.on(s, () => {
    stopping = true;
    child?.kill("SIGTERM");
    setTimeout(() => process.exit(0), 10_000).unref();
  });
start();
