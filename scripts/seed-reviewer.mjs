/* global fetch */
// Sets up the workspace that directory reviewers (Claude, ChatGPT) sign in to: one account with a
// few harmless, public, no-login MCP servers connected, so every tool call works and nothing real
// can be changed. Talks to a running server over HTTP, so it works on a local test server and on
// production. Safe to run again: it signs in if the account exists and skips apps already added.
//
//   BASE_URL=http://127.0.0.1:3300 REVIEWER_EMAIL=reviewer@orbytlink.com \
//   REVIEWER_PASSWORD='…at least 12 characters…' [DEMO_NOTES_TOKEN=…] node scripts/seed-reviewer.mjs
//
// The password comes from the environment on purpose: it is never written to the repository.
const base = (process.env.BASE_URL || "").replace(/\/+$/, "");
const email = process.env.REVIEWER_EMAIL || "";
const password = process.env.REVIEWER_PASSWORD || "";
if (!base || !email || password.length < 12) {
  console.error("Set BASE_URL, REVIEWER_EMAIL and REVIEWER_PASSWORD (12+ characters).");
  process.exit(1);
}

// Public MCP servers that need no account and only read public information.
const APPS = [
  {
    name: "DeepWiki",
    description: "Read documentation and ask questions about public GitHub repositories.",
    endpoint: "https://mcp.deepwiki.com/mcp",
  },
];
// OrbytLink's own sample notes app (server/demo-notes.ts): the one a reviewer can write to and
// delete from without touching anything real. Needs the server's DEMO_NOTES_TOKEN.
if (process.env.DEMO_NOTES_TOKEN)
  APPS.push({
    name: "Demo Notes",
    description: "Sample notes for trying OrbytLink: read, search, add and delete notes. Nothing real is stored.",
    endpoint: `${base}/demo-notes/mcp`,
    auth: "bearer",
    secret: process.env.DEMO_NOTES_TOKEN,
  });

let cookie = "";
async function call(path, { method = "GET", body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", origin: base, ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
  const set = res.headers.getSetCookie?.() || [];
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${typeof data === "string" ? data.slice(0, 200) : data.error || JSON.stringify(data)}`);
  return data;
}

let signedIn = false;
try {
  await call("/api/auth/login", { method: "POST", body: { email, password } });
  signedIn = true;
  console.log("Signed in to the existing reviewer account.");
} catch {
  // No such account yet.
}
if (!signedIn) {
  await call("/api/auth/register", { method: "POST", body: { name: "Directory Reviewer", email, password } });
  console.log("Created the reviewer account.");
}

const state = await call("/api/state");
const have = new Map((state.connections || []).map((c) => [c.name, c]));
for (const app of APPS) {
  let row = have.get(app.name);
  if (!row) {
    row = await call("/api/connections", { method: "POST", body: { auth: "none", ...app, kind: "mcp", enabled: true } });
    console.log(`Added ${app.name}.`);
  }
  const tested = await call(`/api/connections/${row.id}/test`, { method: "POST" });
  const tools = tested.tools?.length ?? 0;
  console.log(`${app.name}: ${tested.status ?? "tested"}, ${tools} tools.`);
  if (!tools) {
    console.error(`${app.name} exposed no tools; the reviewer would have nothing to call.`);
    process.exitCode = 1;
  }
}
console.log("Done. Reviewer sign-in:", email);
