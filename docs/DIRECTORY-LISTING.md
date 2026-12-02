# Directory listing copy

Internal. Facts below describe what exists today. Items marked TODO depend on work not yet done.
Lengths are checked against Claude's form limits (name 100, one-liner 200, description 2,000).

## Claude Connectors Directory (claude.ai/directory/manage -> Submit new -> MCP connector)

| Field | Value |
|---|---|
| Connection URL | https://app.orbytlink.com/mcp |
| Server name (9/100) | OrbytLink |
| One-liner (110/200) | Connect your apps once, then reach all of them from Claude through one MCP address, with skills and workflows. |
| Documentation URL | https://orbytlink.com/docs |
| Privacy policy URL | https://orbytlink.com/privacy |
| Support contact | hello@orbytlink.com |
| Icon | https://app.orbytlink.com/favicon-256x256.png (also /assets/logo.svg); TODO confirm Claude's size/format rules in the portal |
| URL slug | orbytlink (permanent once published) |
| Categories (1-5) | Pick in the portal from its list; likely productivity, developer tools, automation |
| Company name / website | OrbytLink (or Orbyt Labz) / https://orbytlink.com |
| Primary contact | An address you are happy for Anthropic to see; not the work email |
| Authentication requirement | Always required |
| Authentication method | oauth_dcr (dynamic client registration, PKCE S256) |
| Users connect to | One URL |
| Reads / writes | Both (the user's connected apps decide) |

### Description (1036/2,000)

OrbytLink is one MCP endpoint for every app you connect. Add your apps once in OrbytLink, then sign in from Claude and use them all through a single connector. Credentials stay on OrbytLink's server and are never shown to the agent.

What you can do:
- Use the tools of your connected apps. With many apps connected, Claude searches for the right tool instead of loading hundreds up front, which keeps conversations fast.
- Load reusable skills: expert instructions Claude follows for a task.
- Run saved workflows: fixed sequences of tool calls that run the same way each time. A person reviews a drafted workflow before it is enabled.
- Control access: connect or disconnect an app, turn individual tools off, and revoke an agent's access at any time from the OrbytLink console.

Setup: create a free account at app.orbytlink.com, connect one or more apps, then add https://app.orbytlink.com/mcp as a connector and approve access on the OrbytLink sign-in screen. OrbytLink only reaches apps you have connected and authorized yourself.

### Use cases

1. Ask Claude to find and act on data across connected apps, for example list unread emails or enrol leads in a campaign.
2. Repeat a task reliably: save what Claude just did as a workflow and run it later.
3. Give Claude reusable expertise through skills.

### Setup needed before connecting

A free OrbytLink account and at least one connected app. OrbytLink works with apps the user has connected and authorized; some apps need the user's own account or API key with that app.

### Data handling answers

- API ownership: the tools come from apps and APIs the user connected and authorized themselves. OrbytLink proxies those calls on the user's behalf; it does not own the underlying APIs. Answer the "proxied from a partner or third party" question accordingly.
- What we keep: connected-app credentials (encrypted, never returned to the agent) and an activity log of calls with secrets removed. See https://orbytlink.com/privacy.
- Personal health data: no. Sponsored content: no.

### Compliance acknowledgements to check before ticking

- AI media generation: our AI model tool currently includes image and speech tasks. TODO limit to text-style tasks for the directory version (see the Anthropic email).
- Read/write separation: `orbytlink__api_request` (all HTTP methods) and `orbytlink__call_tool` (runs any app tool) mix reads and writes. TODO split after Anthropic answers.
- Financial transactions: none through the MCP tools. Credit top-ups happen in the console, not via a tool.
- Conversation data: we do not read Claude's memory or chat history.

### Verified-review readiness (only if escalated)

Reviewer sign-in: reviewer@orbytlink.com (password held by the owner; never put it in the portal). Connected apps: DeepWiki (read-only) and Demo Notes (sample notes: list, get, search, add, delete). Re-seed with scripts/seed-reviewer.mjs.

## mcp.so

- Name: OrbytLink. URL: https://app.orbytlink.com/mcp. Type: remote (streamable HTTP, OAuth).
- Short description: Connect your apps once, then reach all of them from Claude through one MCP address, with skills and workflows.
- Homepage: https://orbytlink.com/docs. No repository link (the repo is going private).
- Form checked 2026-12-02 (https://mcp.so/submit?type=remote-server): the Remote Server tab asks only for "Remote endpoint URL*" and "Name*"; no repository field (that is only on the MCP Server tab). A paid option ($39 one-time) publishes immediately without review and adds a verified badge; the free path presumably goes through review, timing not stated. Whether sign-in is needed is not stated on the page; there is a Sign In link.

## Cursor directory (cursor.directory) and install links

Cursor directory and Cursor docs could not be read on 2026-12-02 (directory returned 429; docs links redirected). Install link format below is from memory, unverified. TODO test both before publishing them:

- Cursor: `cursor://anysphere.cursor-deeplink/mcp/install?name=OrbytLink&config=eyJ1cmwiOiJodHRwczovL2FwcC5vcmJ5dGxpbmsuY29tL21jcCJ9`
- VS Code: `vscode:mcp/install?%7B%22name%22%3A%22OrbytLink%22%2C%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A//app.orbytlink.com/mcp%22%7D`

## Not suitable while the repo is private

Glama, GitHub MCP Registry, Gemini CLI extensions gallery, Cline marketplace, awesome-mcp lists: all need a public repository link.
