import { test, expect } from "@playwright/test";
test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Sign up", exact: true }).click();
  await page.locator("#name").fill("prabalp");
  await page.locator("#email").fill(`prabalp-${Date.now()}@example.invalid`);
  await page.locator("#password").fill("Correct-horse-ship-2026");
  await page.locator("#confirm_password").fill("Correct-horse-ship-2026");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  // A new account is asked what to do first, and can skip that.
  await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: /Run a campaign/ })).toBeVisible();
  await page.getByRole("button", { name: "Skip for now" }).click();
  await page.locator(".sidebar nav").getByRole("link", { name: "Connections" }).click();
  await expect(page.getByRole("heading", { name: "Connections" })).toBeVisible();
});
test("navigates the gateway and issues a token for Claude", async ({ page }) => {
  for (const name of ["Connect agents", "Settings", "Connections"]) {
    await page.locator(".sidebar nav").getByRole("link", { name }).click();
    await expect(page.getByRole("heading", { name: name === "Connect agents" ? "Connect any agent" : name, level: 1 })).toBeVisible();
  }
  // Team and Activity are tabs of Settings, each with its own address; old links still open them.
  await expect(page.locator(".sidebar nav").getByRole("link", { name: /^(Team|Activity)$/ })).toHaveCount(0);
  await page.goto("/#activity");
  await expect(page.getByRole("tab", { name: "Activity" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: "Audit trail" })).toBeVisible();
  await page.getByRole("tab", { name: "Team" }).click();
  await expect(page).toHaveURL(/#team$/);
  await page.reload();
  await expect(page.getByRole("tab", { name: "Team" })).toHaveAttribute("aria-selected", "true");
  await page.goBack();
  await expect(page.getByRole("tab", { name: "Activity" })).toHaveAttribute("aria-selected", "true");
  await page.locator(".sidebar nav").getByRole("link", { name: "Connect agents" }).click();
  await page.getByRole("button", { name: "Create token" }).first().click();
  await page.getByLabel("Token name").fill("Playwright");
  await expect(page.getByLabel("App tools")).toHaveValue("auto");
  await page.locator(".modal").getByRole("button", { name: "Create token" }).click();
  await expect(page.locator("textarea.token")).toHaveValue(/^ol_/);
  await page.locator(".modal").getByRole("button", { name: "Done" }).click();
  // Each token picks how its agent sees app tools.
  const mode = page.getByLabel("App tools for Playwright");
  await mode.selectOption("search");
  await expect(page.getByText("The agent now finds tools before calling them.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("App tools for Playwright")).toHaveValue("search");
});
test("opens sign-up with the email from the landing page's early-access link", async ({ browser, baseURL }) => {
  const visitor = await (await browser.newContext({ baseURL })).newPage();
  await visitor.goto("/#signup=ada%40example.invalid");
  await expect(visitor.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await expect(visitor.locator("#email")).toHaveValue("ada@example.invalid");
  expect(new URL(visitor.url()).hash).toBe("");
});
test("creates an organization, invites a teammate by link, and promotes them to admin", async ({ page, browser, baseURL }) => {
  await page.locator(".sidebar nav").getByRole("link", { name: "Settings" }).click();
  await page.getByRole("tab", { name: "Team" }).click();
  await page.getByRole("button", { name: "Create organization" }).first().click();
  await page.getByLabel("Organization name").fill("Acme Corp");
  await page.locator(".modal").getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByText("Members of Acme Corp")).toBeVisible();

  await page.getByRole("button", { name: "Invite member" }).click();
  await page.locator(".modal").getByRole("button", { name: "Create invite link" }).click();
  const link = await page.locator(".code-line").innerText();
  expect(link).toMatch(/#invite=oi_/);
  await page.locator(".modal").getByRole("button", { name: "Done" }).click();

  const guest = await browser.newContext({ baseURL });
  const bob = await guest.newPage();
  await bob.goto("/");
  await bob.getByRole("button", { name: "Sign up", exact: true }).click();
  await bob.locator("#name").fill("Bobby");
  await bob.locator("#email").fill(`bobby-${Date.now()}@example.invalid`);
  await bob.locator("#password").fill("Correct-horse-ship-2026");
  await bob.locator("#confirm_password").fill("Correct-horse-ship-2026");
  await bob.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(bob.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
  await bob.goto(link.trim());
  await bob.reload();
  await expect(bob.getByRole("dialog", { name: "Join organization" })).toBeVisible();
  await bob.getByRole("button", { name: "Join organization" }).click();
  await expect(bob.getByText("Members of Acme Corp")).toBeVisible();
  // Members cannot add connections.
  await bob.locator(".sidebar nav").getByRole("link", { name: "Connections" }).click();
  await expect(bob.getByRole("button", { name: "Add connection" })).toHaveCount(0);

  await expect(page.getByText("Bobby", { exact: true })).toBeVisible({ timeout: 8000 });
  await page.getByRole("row", { name: /Bobby/ }).getByRole("button", { name: "Make admin" }).click();
  await expect(page.getByRole("row", { name: /Bobby/ }).getByText("admin", { exact: true })).toBeVisible();
  await expect(bob.getByRole("button", { name: "Add connection" }).first()).toBeVisible({ timeout: 8000 });
  await guest.close();
});
test("browses the catalog with the category dropdown and opens a ready-made connection", async ({ page }) => {
  await page.locator(".sidebar nav").getByRole("link", { name: "Catalog" }).click();
  await expect(page.getByRole("heading", { name: "Catalog", level: 1 })).toBeVisible();
  for (const segment of ["Documents & Files", "Communication", "Project Management"])
    await expect(page.getByRole("region", { name: segment })).toBeVisible();

  const category = page.getByLabel("Filter apps by category");
  await expect(category).toHaveValue("All");
  await category.selectOption("Communication");
  await expect(page.getByRole("region", { name: "Communication" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Documents & Files" })).toHaveCount(0);
  await category.selectOption("All");
  await expect(page.getByRole("region", { name: "Documents & Files" })).toBeVisible();

  // A token-based app opens with its endpoint and bearer auth filled in.
  await page.getByPlaceholder("Search apps…").fill("github");
  const githubCard = page.getByRole("button", { name: "Connect GitHub" });
  await expect(githubCard.getByRole("img", { name: "GitHub logo" })).toBeVisible();
  await expect(githubCard.locator(".catalog-desc, .catalog-arrow")).toHaveCount(0);
  await githubCard.click();
  const dialog = page.getByRole("dialog", { name: "Connect GitHub" });
  await expect(dialog.locator('input[name="endpoint"]')).toHaveValue("https://api.githubcopilot.com/mcp/");
  await expect(dialog.locator("label.field", { hasText: /^Authentication/ }).locator("select")).toHaveValue("bearer");
  await dialog.getByRole("button", { name: "Close dialog" }).click();

  // An OAuth app shows the sign-in setup, including the redirect URI to register.
  await page.getByPlaceholder("Search apps…").fill("slack");
  await page.getByRole("button", { name: "Connect Slack" }).click();
  const slack = page.getByRole("dialog", { name: "Connect Slack" });
  await expect(slack.locator("label.field", { hasText: /^Authentication/ }).locator("select")).toHaveValue("oauth");
  await expect(slack.getByLabel("Authorization URL")).toHaveValue("https://slack.com/oauth/v2_user/authorize");
  await expect(slack.locator(".code-line")).toContainText("/api/oauth/callback");
  // Saving without a client ID is refused by the form.
  await slack.getByRole("button", { name: "Save connection" }).click();
  await expect(slack).toBeVisible();
});
test("generates a token in one click and fills it into the chosen agent's steps", async ({ page }) => {
  await page.locator(".sidebar nav").getByRole("link", { name: "Connect agents" }).click();
  await page.getByRole("radio", { name: /Cursor/ }).click();
  await page.getByRole("button", { name: "Generate a token for Cursor" }).click();
  await expect(page.locator(".token-pill code")).toHaveText(/^ol_.{4}•+.{4}$/);
  await expect(page.locator(".hero-token small")).toContainText("Cursor ·");
  // Signing in is the default setup; the token goes into the token setup.
  await expect(page.locator(".snippet pre").first()).not.toContainText("Bearer");
  await page.getByRole("radio", { name: "Token" }).click();
  await expect(page.locator(".snippet pre").first()).toContainText("Bearer ol_");
  await expect(page.getByRole("row", { name: /Cursor ·/ })).toBeVisible();
});
test("an agent signs in with only the /mcp URL and the person approves it", async ({ page, browser, baseURL }) => {
  // What an agent does on its own: register itself, then send the person's browser to authorize.
  const client = await (await page.request.post("/oauth/register", {
    data: { client_name: "E2E agent", redirect_uris: ["https://agent.example/callback"], token_endpoint_auth_method: "none" },
  })).json();
  const authorize = `/oauth/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: "https://agent.example/callback",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    state: "e2e-state",
  })}`;
  // Someone not signed in is asked to sign in first, and told which agent is asking.
  const stranger = await (await browser.newContext({ baseURL })).newPage();
  await stranger.goto(authorize);
  await expect(stranger.getByText("Sign in to connect E2E agent to OrbytLink.")).toBeVisible();
  await page.route("https://agent.example/**", (route) => route.fulfill({ body: "agent callback" }));
  await page.goto(authorize);
  await expect(page.getByRole("heading", { name: "Connect E2E agent", level: 1 })).toBeVisible();
  await expect(page.getByText("You’ll return to agent.example.")).toBeVisible();
  await page.getByLabel("App tools").selectOption("search");
  await page.getByRole("button", { name: "Allow" }).click();
  await page.waitForURL(/agent\.example\/callback/);
  const back = new URL(page.url());
  expect(back.searchParams.get("state")).toBe("e2e-state");
  expect(back.searchParams.get("code")).toMatch(/^olac_/);
  // The agent trades the code for tokens (the RFC 7636 example verifier matches the challenge above).
  const tokens = await (await page.request.post("/oauth/token", {
    form: { grant_type: "authorization_code", code: back.searchParams.get("code")!, code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", client_id: client.client_id, redirect_uri: "https://agent.example/callback" },
  })).json();
  expect(tokens.access_token).toMatch(/^ol_/);
  await page.goto("/#connect-agents");
  const row = page.getByRole("row", { name: /E2E agent/ });
  await expect(row).toContainText("Signed in");
  await expect(page.getByLabel("App tools for E2E agent")).toHaveValue("search");
});
test("turns a skill on, reads it, and sees workflow templates", async ({ page }) => {
  await page.locator(".sidebar nav").getByRole("link", { name: "Skills" }).click();
  await expect(page.getByRole("heading", { name: "Skills", level: 1 })).toBeVisible();
  const toggle = page.getByRole("switch", { name: "Use Test-driven development" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "Test-driven development", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Test-driven development" });
  await expect(dialog.getByRole("link", { name: /mattpocock\/skills/ })).toBeVisible();
  await expect(dialog.locator(".markdown")).toContainText("red → green");
  await dialog.getByRole("button", { name: "Close dialog" }).click();

  await page.locator(".sidebar nav").getByRole("link", { name: "Workflows" }).click();
  await expect(page.getByRole("button", { name: "Use template: File an issue and announce it" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Use template: File an issue and announce it" }).getByText("Needs Linear and Slack")).toBeVisible();
  await page.getByRole("button", { name: "New workflow" }).click();
  // With no apps connected, OrbytLink's own tools are still there to build with.
  await expect(page.getByRole("dialog", { name: "New workflow" }).locator('optgroup[label="OrbytLink"]').first()).toBeAttached();
});
test("adds an API with pasted docs and a key that is never shown again", async ({ page }) => {
  // Ready-made APIs live in the Catalog, next to the MCP servers.
  await page.locator(".sidebar nav").getByRole("link", { name: "Catalog" }).click();
  await page.getByRole("radio", { name: "APIs" }).click();
  const apiCategory = page.getByLabel("Filter APIs by category");
  await expect(apiCategory).toHaveValue("All");
  await apiCategory.selectOption("Developer");
  await expect(page.getByRole("button", { name: "Connect GitHub" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect OpenAI" })).toHaveCount(0);
  await apiCategory.selectOption("All");
  // Any other API is added from Connections: Add connection → API.
  await page.locator(".sidebar nav").getByRole("link", { name: "Connections" }).click();
  await page.getByRole("button", { name: "Add connection" }).first().click();
  await page.locator(".add-choice button", { hasText: "API" }).click();
  await page.locator('input[name="name"]').fill("Billing");
  await page.getByPlaceholder("https://api.example.com/v1").fill("https://api.billing.example/v1");
  await page.getByRole("radio", { name: "Paste docs" }).click();
  await page.locator('textarea[name="docsText"]').fill(JSON.stringify({ openapi: "3.1.0", paths: { "/invoices": { get: { summary: "List invoices" } } } }));
  await page.locator('input[name="key"]').fill("sk_test_e2e_secret_value_7781");
  await page.getByRole("button", { name: "Add API", exact: true }).last().click();
  const detail = page.getByRole("dialog", { name: "Billing" });
  await expect(detail.locator(".endpoint", { hasText: "/invoices" })).toBeVisible();
  await expect(detail.getByText("••••7781")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("sk_test_e2e_secret_value_7781");
});
test("walks a new workspace to its first campaign step by step, and back after skipping", async ({ page }) => {
  await page.getByRole("button", { name: "How the gateway works" }).click();
  await page.getByRole("button", { name: "Open the first steps" }).click();
  await page.getByRole("button", { name: /Run a campaign/ }).click();
  await expect(page.getByText("Connect your agent")).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect Gmail" })).toBeVisible();
  // Nothing to write to yet.
  await expect(page.getByRole("button", { name: "Write the campaign" })).toBeDisabled();
  await page.getByLabel("One person per line: email, first name").fill("bo@example.com, Bo\ncy@example.com");
  await page.getByRole("button", { name: "Save the list" }).click();
  await expect(page.getByText("Your list: My first list, 2 people.")).toBeVisible();
  await page.getByRole("button", { name: "Choose something else" }).click();
  await page.getByRole("button", { name: /Track SEO and AI search/ }).click();
  await page.getByLabel("Your site").fill("example.com");
  await page.getByLabel("Searches you want to rank for, one per line").fill("fleet routing\nroute planner");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("example.com: 2 searches.")).toBeVisible();
  // It is still there after a reload, until skipped.
  await page.goto("/");
  await page.reload();
  await expect(page.locator(".sidebar nav").getByRole("link", { name: "Start" })).toBeVisible();
});
