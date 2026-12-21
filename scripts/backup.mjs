// Online SQLite backup, safe while the server runs. Keeps the newest BACKUP_KEEP copies.
// Backups hold encrypted credentials: they are useless without SECRET_KEY, so store that key
// separately (a password manager), never next to the backups.
//   docker compose exec api node scripts/backup.mjs
import { DatabaseSync, backup } from "node:sqlite";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const data = process.env.DATA_DIR || ".data";
const dir = process.env.BACKUP_DIR || (process.env.NODE_ENV === "production" ? "/app/backups" : "backups");
const keep = Number(process.env.BACKUP_KEEP) || 14;
mkdirSync(dir, { recursive: true, mode: 0o700 });
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const target = join(dir, `orbytlink-${stamp}.sqlite`);
const db = new DatabaseSync(join(data, "orbytlink.sqlite"), { readOnly: true });
await backup(db, target);
db.close();
// Holds password hashes and encrypted credentials: owner-only.
chmodSync(target, 0o600);
const old = readdirSync(dir).filter((f) => /^orbytlink-\d{8}-\d{6}\.sqlite$/.test(f)).sort().slice(0, -keep);
for (const f of old) rmSync(join(dir, f));
console.log(`Backed up to ${target}${old.length ? `; removed ${old.length} older` : ""}`);

// Apps' own databases (one SQLite file per app and workspace, written by the apps runner), when
// their volume is mounted here (APPS_DATA_DIR). Each is copied with SQLite's online backup, so a
// file being written is still copied whole. Keeps the newest APP_BACKUP_KEEP (7) nights.
const appData = process.env.APPS_DATA_DIR;
if (appData && existsSync(appData)) {
  const files = [];
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (f.endsWith(".sqlite")) files.push(p);
    }
  };
  walk(appData);
  const into = join(dir, `app-data-${stamp}`);
  let copied = 0;
  for (const f of files) {
    const out = join(into, relative(appData, f));
    mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
    const src = new DatabaseSync(f);
    try {
      await backup(src, out);
      chmodSync(out, 0o600);
      copied++;
    } catch (error) {
      console.error(`App data ${relative(appData, f)}: ${error.message}`);
    } finally {
      src.close();
    }
  }
  const keepApps = Number(process.env.APP_BACKUP_KEEP) || 7;
  const oldApps = readdirSync(dir).filter((f) => /^app-data-\d{8}-\d{6}$/.test(f)).sort().slice(0, -keepApps);
  for (const f of oldApps) rmSync(join(dir, f), { recursive: true, force: true });
  console.log(`Backed up ${copied} app database${copied === 1 ? "" : "s"} to ${into}`);
}
