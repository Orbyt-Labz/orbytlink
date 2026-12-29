import React, {
  Fragment,
  Suspense,
  lazy,
  useEffect,
  useState,
  useRef,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  ClipboardCheck,
  ListChecks,
  CreditCard,
  Activity,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Check,
  CircleHelp,
  Code2,
  Copy,
  Download,
  Ellipsis,
  Eye,
  EyeOff,
  BookOpen,
  FileText,
  Folder,
  KeyRound,
  LayoutGrid,
  Link2,
  LoaderCircle,
  Clock3,
  LockKeyhole,
  Menu,
  Moon,
  Play,
  PanelLeft,
  Plus,
  Search,
  Settings2,
  Sun,
  Trash2,
  Users,
  Workflow,
  UserRound,
  X,
  Zap,
  Sparkles,
  ShieldCheck,
  AppWindow,
} from "./icons";
import { catalog, segments, type Preset } from "./catalog";
import { logoFiles } from "./brand-logos";
import { moreApps, type ListedApp } from "./catalog-more";
import { brands, monograms } from "./brand-icons";
import { agents } from "./agents";
import { bindTemplate, missingApps, readyWorkflows, templateLogos, workflowTemplates, type WorkflowTemplate } from "./workflow-templates";
import { FlowDiagram, type Describe, type StepNote } from "./workflow-flow";
import { argSource, describeSchedule, ResultView, RunFields, StepOptions, stepChanges, WorkflowSettings } from "./workflow-ui";
import { AddedWorkflows, AddFromLink, InstallSettings, SharedWithYou, ShareWorkflow } from "./workflow-sharing-ui";
import { PlanSettings } from "./plan-ui";
import { ApprovalsPage } from "./approvals-ui";
import { StartPage } from "./first-run";
import { AiCredit, callable, ModelDetail, type ModelRow } from "./ai-ui";
import { LibraryView } from "./library-ui";
import { DocPage, docFromPath } from "./doc-page";
import { DocsPage, NewDocForm, openDoc } from "./docs-list";
import { AppFullPage, AppView, SidebarApps, appFromPath, appOfPage, useApps } from "./apps-ui";
import { OutreachPage, isOutreachPath } from "./outreach-page";
import { SeoPage, isSeoPath } from "./seo-page";
import { SkillEditor } from "./skill-editor";
import { googleSignInUrl, signupSource } from "./signup-source";
import { apiCategories, apiPresets, type ApiPreset } from "./api-presets";
import "./styles.css";
// The operator's admin portal, loaded only when an operator opens /admin.
const AdminApp = lazy(() => import("./admin-ui").then((m) => ({ default: m.AdminApp })));
type Data = Record<string, any>;
// Each tab of Settings has its own address, so it can be linked to (#credit from agents' "not enough
// credit" messages, #team from invites) and survives a reload.
const settingsHashes: Record<string, string> = { general: "settings", account: "account", team: "team", activity: "activity", gateway: "gateway", ai: "credit", plan: "plan" };
const settingsTabOfHash = () => Object.keys(settingsHashes).find((tab) => `#${settingsHashes[tab]}` === location.hash);
// Apps has no page of its own (it is a group in the sidebar), so old #apps links land on Connections.
const pageOfHash = () => (settingsTabOfHash() ? "settings" : location.hash === "#apps" ? "connections" : location.hash.slice(1) || "connections");
const nav = [
  ["Start", ListChecks],
  ["Connections", Link2],
  ["Catalog", LayoutGrid],
  ["Skills", BookOpen],
  ["Workflows", Workflow],
  ["Approvals", ClipboardCheck],
  ["Docs", FileText],
  ["Apps", AppWindow],
  ["Connect agents", Zap],
  ["Settings", Settings2],
] as const;
const slug = (s: string) => s.toLowerCase().replace(/ /g, "-");
const mcpUrl = () => `${location.origin}/mcp`;
// Whether someone is using this tab, not just leaving it open: it refreshes itself either way, and
// only use counts as activity (server/activity.ts).
let usedAt = Date.now();
for (const event of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"]) window.addEventListener(event, () => (usedAt = Date.now()), { passive: true, capture: true });
const inUse = () => document.visibilityState === "visible" && Date.now() - usedAt < 60_000;
export async function api(
  path: string,
  body?: unknown,
  method = body ? "POST" : "GET",
) {
  const response = await fetch(`/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(inUse() ? { "X-In-Use": "1" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) {
    // A feature that needs a plan: the app shows what it needs and a way to it (App, PlanNeeded).
    if (data.needsPlan) window.dispatchEvent(new CustomEvent("orbytlink:needs-plan", { detail: data.error }));
    throw new Error(data.error || "Request failed");
  }
  return data;
}
// An agent's sign-in request (#authorize=<id> from /oauth/authorize) is kept across sign-in,
// including Google's redirect, until the person allows or declines it.
const AUTHORIZE_KEY = "orbytlink:authorize";
function pendingAuthorize() {
  const m = /^#authorize=([A-Za-z0-9_-]+)$/.exec(location.hash);
  try {
    if (m) {
      sessionStorage.setItem(AUTHORIZE_KEY, m[1]);
      history.replaceState(null, "", location.pathname);
    }
    return sessionStorage.getItem(AUTHORIZE_KEY);
  } catch {
    // Without storage the request still works if the person is already signed in.
    if (m) history.replaceState(null, "", location.pathname);
    return m?.[1] ?? null;
  }
}
function forgetAuthorize() {
  try {
    sessionStorage.removeItem(AUTHORIZE_KEY);
  } catch {
    // Nothing stored, nothing to forget.
  }
}
const authorizeErrors: Record<string, string> = {
  "unknown-client": "That agent is no longer registered with OrbytLink. Remove OrbytLink in the agent and add the gateway address again.",
  "bad-redirect": "The agent asked to return to an address it never registered, so sign-in was stopped.",
};
function forgetInvite() {
  try {
    sessionStorage.removeItem("orbytlink:invite");
  } catch {
    // Nothing stored, nothing to forget.
  }
}
const when = (s?: string | number) =>
  s
    ? new Date(s).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "Never";
function Status({ value }: { value: string }) {
  return (
    <span
      className={`status ${["Connected", "Verified", "succeeded", "approved", "Enabled"].includes(value) ? "good" : ["Error", "failed", "rejected", "Failing"].includes(value) ? "bad" : ["waiting-for-approval", "pending", "Authorization needed", "Draft", "queued", "running", "waiting"].includes(value) ? "pending" : ""}`}
    >
      <i />
      {value.replaceAll("-", " ")}
    </span>
  );
}
export function Empty({
  icon: Icon = Folder,
  title,
  children,
  action,
}: {
  icon?: any;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon size={23} />
      </div>
      <h3>{title}</h3>
      <p>{children}</p>
      {action}
    </div>
  );
}
export function Modal({
  title,
  subtitle,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const container = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () =>
      Array.from(
        container.current?.querySelectorAll<HTMLElement>(
          "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary",
        ) || [],
      );
    focusable()[0]?.focus();
    const fn = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
      if (e.key === "Tab") {
        const items = focusable();
        const first = items[0],
          last = items.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", fn);
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", fn);
      document.body.style.overflow = old;
      previous?.focus();
    };
  }, []);
  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className={`modal ${wide ? "wide" : ""}`}
        ref={container}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header>
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button
            className="icon-button"
            aria-label="Close dialog"
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}
function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
const openPlan = () => {
  if (location.hash === "#plan") window.dispatchEvent(new HashChangeEvent("hashchange"));
  else location.hash = "plan";
};
// What is on hold because the workspace has no plan, on every page; and the dialog when something
// just asked for needs one.
function PlanNotice({ billing }: { billing?: Data }) {
  const [needs, setNeeds] = useState("");
  useEffect(() => {
    const show = (e: Event) => setNeeds((e as CustomEvent<string>).detail);
    window.addEventListener("orbytlink:needs-plan", show);
    return () => window.removeEventListener("orbytlink:needs-plan", show);
  }, []);
  const paused: string[] = billing?.paused || [];
  const text = billing?.usable === false
    ? "This workspace needs a plan. You can look at everything you made, and it is kept."
    : paused.length
      ? `On hold until this workspace has a plan: ${paused.map((p, n) => (n ? p[0].toLowerCase() + p.slice(1) : p)).join(", ")}. Nothing is deleted, and it carries on when the plan is on.`
      : "";
  return (
    <>
      {text && <div className="plan-notice" role="status"><span>{text}</span><button className="secondary compact" onClick={openPlan}>See plans</button></div>}
      {needs && (
        <Modal title="This needs a plan" onClose={() => setNeeds("")}>
          <p>{needs.replace(/ at https?:\/\/\S+\./, " in Settings.")}</p>
          <div className="plan-actions"><button className="primary" onClick={() => { setNeeds(""); openPlan(); }}>See plans</button></div>
        </Modal>
      )}
    </>
  );
}
export function App() {
  const [state, setState] = useState<Data | null>(null),
    [auth, setAuth] = useState(false),
    [page, setPage] = useState(pageOfHash()),
    [toast, setToast] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [mobile, setMobile] = useState(false),
    [expanded, setExpanded] = useState(() => {
      try {
        return localStorage.getItem("orbytlink:sidebar") !== "collapsed";
      } catch {
        return true;
      }
    }),
    // Whether the Apps group in the sidebar shows its apps; remembered between visits.
    [appsOpen, setAppsOpen] = useState(() => {
      try {
        return localStorage.getItem("orbytlink:sidebar-apps") !== "closed";
      } catch {
        return true;
      }
    }),
    [dialog, setDialog] = useState<{ type: string; data?: Data } | null>(null),
    [search, setSearch] = useState(""),
    // The token just created, kept in memory only so the setup snippets can include it.
    [freshToken, setFreshToken] = useState<Data | null>(null),
    [authorizeId, setAuthorizeId] = useState<string | null>(pendingAuthorize),
    // Which agent is asking, readable before sign-in; an expired request carries an error instead.
    [authorizeInfo, setAuthorizeInfo] = useState<Data | null>(null),
    // A doc opened by its link (/d/<id>), kept across sign-in.
    [docId] = useState<string | null>(docFromPath),
    // A doc open to anyone with its link is shown before sign-in; this is set once they ask to sign in.
    [docSignIn, setDocSignIn] = useState(false),
    // An app opened full screen by its link (/apps/<id>).
    [fullApp] = useState<string | null>(appFromPath),
    // Outreach, on its own page (/outreach).
    [outreach] = useState<boolean>(isOutreachPath),
    // SEO, on its own page (/seo).
    [seo] = useState<boolean>(isSeoPath),
    [appsChanged, setAppsChanged] = useState(0);
  // The apps this person can open, for the Apps page and the sidebar; read again on navigation.
  const apps = useApps(api, state?.identity?.workspace, `${appsChanged}:${page}`);
  const refresh = async () => {
    try {
      // Defaults keep the console usable against an older server that lacks newer fields.
      const next = await api("/state");
      setState({ skills: [], workflows: [], workflowRuns: [], apis: [], apiCalls: [], workspaces: [], tokens: [], gatewayTools: [], org: null, ...next });
      setAuth(false);
    } catch (e) {
      if ((e as Error).message === "Authentication required") setAuth(true);
      else setError((e as Error).message);
    }
  };
  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 5000);
    const route = () => {
      setPage(pageOfHash());
      setMobile(false);
      setSearch("");
    };
    window.addEventListener("hashchange", route);
    return () => {
      clearInterval(t);
      window.removeEventListener("hashchange", route);
    };
  }, []);
  // A theme picked in this browser (v0's "color-theme" key) wins over the workspace default.
  const [theme, setTheme] = useState<string | null>(() => {
    try {
      return localStorage.getItem("color-theme");
    } catch {
      return null;
    }
  });
  const appearance = theme ?? state?.settings?.[0]?.appearance ?? "dark";
  const changeTheme = (value: string) => {
    setTheme(value);
    try {
      localStorage.setItem("color-theme", value);
    } catch {
      // Storage can be unavailable; the choice then lasts for this visit.
    }
  };
  const dark = (value: string) =>
    value === "dark" ||
    (value === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    document.title = `${state?.settings?.[0]?.name || "OrbytLink"} · Gateway`;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme = dark(appearance) ? "dark" : "light";
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [appearance, state?.settings?.[0]?.name]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "t") {
        e.preventDefault();
        changeTheme(dark(appearance) ? "light" : "dark");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [appearance]);
  useEffect(() => {
    if (!authorizeId) return;
    api(`/oauth/requests/${authorizeId}`).then(setAuthorizeInfo, (e) => setAuthorizeInfo({ error: (e as Error).message }));
  }, [authorizeId]);
  useEffect(() => {
    const code = /^#authorize-error=([a-z-]+)$/.exec(location.hash)?.[1];
    if (!code) return;
    history.replaceState(null, "", location.pathname);
    setError(authorizeErrors[code] || "The agent's sign-in request was not valid. Start connecting again from the agent.");
  }, []);
  // An invite link is kept across sign-in (and Google's redirect) until the person answers it.
  const joinChecked = useRef(false);
  // A shared workflow's link (/w/<token>): kept across sign-in, then offered to add.
  const linkChecked = useRef(false);
  useEffect(() => {
    const m = location.pathname.match(/^\/w\/([A-Za-z0-9_-]{8,40})$/);
    if (!m) return;
    try {
      sessionStorage.setItem("orbytlink:workflow-link", m[1]);
    } catch {
      // Without storage the link still works if the person is already signed in.
    }
    history.replaceState(null, "", "/#workflows");
    setPage("workflows");
  }, []);
  useEffect(() => {
    if (!state || linkChecked.current) return;
    linkChecked.current = true;
    let token: string | null = null;
    try {
      token = sessionStorage.getItem("orbytlink:workflow-link");
      sessionStorage.removeItem("orbytlink:workflow-link");
    } catch {
      token = location.pathname.match(/^\/w\/([A-Za-z0-9_-]{8,40})$/)?.[1] ?? null;
    }
    if (token) setDialog({ type: "add-link", data: { id: token, token } });
  }, [state]);
  useEffect(() => {
    const m = location.hash.match(/^#invite=(oi_[A-Za-z0-9_-]+)$/);
    if (!m) return;
    try {
      sessionStorage.setItem("orbytlink:invite", m[1]);
    } catch {
      // Without storage the link still works if the person is already signed in.
    }
    history.replaceState(null, "", "#team");
    setPage("settings");
  }, []);
  useEffect(() => {
    if (!state || joinChecked.current) return;
    let token: string | null = null;
    try {
      token = sessionStorage.getItem("orbytlink:invite");
    } catch {
      return;
    }
    if (!token) return;
    joinChecked.current = true;
    api("/invites/preview", { token }).then(
      (d) => setDialog({ type: "join", data: { token, ...d } }),
      (e) => {
        forgetInvite();
        setError((e as Error).message);
      },
    );
  }, [state]);
  // Back from an app's sign-in page: test the new connection, or explain what went wrong.
  // First open with no page in the URL: a new workspace, or one part-way through its first steps, opens
  // on Start; people with no agent connected on Connect agents; everyone else to Connections. Runs once, so later navigation is never overridden.
  const landed = useRef(false);
  useEffect(() => {
    if (!state || landed.current) return;
    landed.current = true;
    if (location.hash.slice(1)) return;
    if (state.firstRun?.show) {
      history.replaceState(null, "", "#start");
      setPage("start");
    } else if (!state.tokens.length) {
      history.replaceState(null, "", "#connect-agents");
      setPage("connect-agents");
    }
  }, [state]);
  // Links from orbytlink__connect_app (#connect=mcp:<id> or #connect=api:<id>) open that app's
  // connect form, filled in, on the Connections page.
  // Checked on load and whenever the address changes, so a link pasted into an open tab works too;
  // each link is cleared from the address once handled, so it runs once.
  useEffect(() => {
    if (!state) return;
    // #social=<platform>: straight to that platform's sign-in page.
    const social = location.hash.match(/^#social=([a-z-]+)$/);
    if (social) {
      history.replaceState(null, "", "#apis");
      setPage("apis");
      if (!state.identity.permissions.includes("configure")) return setError("Only an admin of this workspace can connect accounts. Send them the link you were given.");
      startChannel(social[1]).then((url) => (location.href = url), (e) => setError((e as Error).message));
      return;
    }
    const m = location.hash.match(/^#connect=(mcp|api):([a-z0-9-]+)$/);
    if (!m) return;
    history.replaceState(null, "", "#connections");
    setPage("connections");
    if (!state.identity.permissions.includes("configure")) return setError("Only an admin of this workspace can connect apps. Send them the link you were given.");
    const preset = m[1] === "mcp" ? catalog.find((p) => p.id === m[2] && !p.hidden) : undefined;
    const apiPreset = m[1] === "api" ? apiPresets.find((p) => p.id === m[2]) : undefined;
    if (preset) setDialog({ type: "connection", data: presetDraft(preset) });
    else if (apiPreset) setDialog({ type: "api", data: presetApiDraft(apiPreset) });
    else setError("That connect link is out of date. Find the app in the Catalog instead.");
  }, [state, page]);
  const oauthHandled = useRef(false);
  useEffect(() => {
    if (!state || oauthHandled.current) return;
    const done = location.hash.match(/^#oauth-connected=([A-Za-z0-9-]+)$/);
    const failed = location.hash.match(/^#oauth-error=([a-z-]+)(?:~(.*))?$/);
    const channel = location.hash.match(/^#channel-connected=([a-z-]+)~(\d+)$/);
    const choose = location.hash.match(/^#channel-choose=([0-9a-f-]{36})$/);
    if (choose) {
      oauthHandled.current = true;
      history.replaceState(null, "", "#connections");
      setPage("connections");
      api(`/channels/pending/${choose[1]}`).then(
        (c) => setDialog({ type: "channel-choose", data: { id: choose[1], ...c } }),
        (e) => setError((e as Error).message),
      );
      return;
    }
    if (channel) {
      oauthHandled.current = true;
      history.replaceState(null, "", "#connections");
      setPage("connections");
      const name = state.channels?.find((c: Data) => c.id === channel[1])?.name || "Account";
      setToast(Number(channel[2]) > 1 ? `${channel[2]} ${name} accounts connected.` : `${name} connected.`);
      return;
    }
    if (!done && !failed) return;
    oauthHandled.current = true;
    history.replaceState(null, "", "#connections");
    setPage("connections");
    if (failed) {
      let why = "";
      try {
        why = failed[2] ? decodeURIComponent(failed[2]).slice(0, 200).replace(/\.$/, "") : "";
      } catch {
        // malformed reason: show the plain message
      }
      setError(`${oauthErrors[failed[1]] || oauthErrors["oauth-failed"]}${why ? ` Reason: ${why}.` : ""}`);
      return;
    }
    api(`/connections/${done![1]}/test`, {}).then(
      (c) => {
        setToast(c.status === "Connected" ? `Connected. ${c.tools.length} tools discovered.` : "Signed in, but the connection test failed. Check it below.");
        void refresh();
      },
      (e) => setError((e as Error).message),
    );
  }, [state]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 4000);
    return () => clearTimeout(t);
  }, [toast]);
  const act = async (
    fn: () => Promise<unknown>,
    success = "Saved",
    close = true,
  ) => {
    setBusy(true);
    setError("");
    try {
      const result = await fn();
      await refresh();
      if (close) setDialog(null);
      setToast((result as { toast?: string } | undefined)?.toast || success);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // Send the person to the app's own sign-in page; the callback brings them back here.
  const connectOAuth = (id: string) =>
    act(
      async () => {
        const { url } = await api(`/connections/${id}/oauth/start`, {});
        location.href = url;
      },
      "Redirecting to sign in…",
      false,
    );
  // A social account: the platform's own sign-in page, then back to Connections.
  const reconnect = (provider: string) =>
    act(
      async () => {
        location.href = await startChannel(provider);
      },
      "Redirecting to sign in…",
      false,
    );
  const copy = (text: string, label: string) =>
    void navigator.clipboard.writeText(text).then(() => setToast(`${label} copied`));
  if (auth && docId && !docSignIn)
    return (
      <>
        <DocPage id={docId} state={null} call={api} Modal={Modal} notify={setToast} onSignOut={() => undefined} onSignIn={() => setDocSignIn(true)} />
        {toast && (
          <div className="toast" role="status">
            <Check size={17} />
            {toast}
            <button className="icon-button" aria-label="Dismiss notification" onClick={() => setToast("")}><X size={14} /></button>
          </div>
        )}
      </>
    );
  if (auth)
    return (
      <EmailLogin
        busy={busy}
        error={error}
        onSubmit={(data, register) =>
          act(
            () => api(register ? "/auth/register" : "/auth/login", register ? { ...data, source: signupSource() } : data),
            register ? "Your gateway is ready" : "Signed in",
          )
        }
        clearError={() => setError("")}
        notice={authorizeInfo?.client ? `Sign in to connect ${authorizeInfo.client} to OrbytLink.` : docId ? "Sign in to open the doc shared with you. Use the email address it was shared with." : fullApp ? "Sign in to open the app." : outreach ? "Sign in to open Outreach." : seo ? "Sign in to open SEO." : undefined}
        dark={dark(appearance)}
        onToggleTheme={() => changeTheme(dark(appearance) ? "light" : "dark")}
      />
    );
  if (!state)
    return (
      <div className="loading">
        <LoaderCircle className="spin" /> Loading gateway…
        {error && <p>{error}</p>}
      </div>
    );
  if (authorizeId && authorizeInfo)
    return (
      <AuthorizeAgent
        id={authorizeId}
        info={authorizeInfo}
        state={state}
        onDone={() => {
          forgetAuthorize();
          setAuthorizeId(null);
          setAuthorizeInfo(null);
        }}
        onSignOut={() => act(() => api("/session/logout", {}), "Signed out")}
      />
    );
  if (fullApp && !authorizeId) return <AppFullPage id={fullApp} call={api} />;
  if ((outreach || seo) && !authorizeId)
    return (
      <>
        {outreach ? <OutreachPage call={api} workspaceName={state.identity.workspaceName} notify={setToast} /> : <SeoPage call={api} workspaceName={state.identity.workspaceName} notify={setToast} />}
        {toast && (
          <div className="toast" role="status">
            <Check size={17} />
            {toast}
            <button className="icon-button" aria-label="Dismiss notification" onClick={() => setToast("")}><X size={14} /></button>
          </div>
        )}
      </>
    );
  if (docId)
    return (
      <>
        <DocPage id={docId} state={state} call={api} Modal={Modal} notify={setToast} onSignOut={() => act(() => api("/session/logout", {}), "Signed out")} onSignIn={() => undefined} />
        {toast && (
          <div className="toast" role="status">
            <Check size={17} />
            {toast}
            <button className="icon-button" aria-label="Dismiss notification" onClick={() => setToast("")}><X size={14} /></button>
          </div>
        )}
      </>
    );
  // /admin is the operator's portal; anyone else is sent back to the console.
  if (location.pathname.startsWith("/admin")) {
    if (state.operator)
      return (
        <Suspense fallback={<div className="loading"><LoaderCircle className="spin" /> Loading admin…</div>}>
          <AdminApp state={state} />
        </Suspense>
      );
    history.replaceState(null, "", `/${location.hash}`);
  }
  const s = state,
    settings = s.settings[0],
    // Old links to #connect-claude still land on the renamed page.
    // Old links: #connect-claude is now Connect agents. #apis and #ai-models are Catalog views.
    title = nav.find(([n]) => slug(n) === (page === "connect-claude" ? "connect-agents" : page === "apis" || page === "ai-models" || page === "browser" || page === "scraper" || page === "instant" || page === "social" ? "catalog" : page.startsWith("app=") ? "apps" : page))?.[0] || "Connections",
    filtered = s.connections.filter((c: Data) =>
      `${c.name} ${c.description || ""} ${c.endpoint || ""}`
        .toLowerCase()
        .includes(search.toLowerCase()),
    ),
    // Stored APIs are connections too, so they are listed alongside MCP servers.
    filteredApis = s.apis.filter((a: Data) => `${a.name} ${a.description || ""} ${a.baseUrl}`.toLowerCase().includes(search.toLowerCase())),
    exposed = (c: Data) =>
      s.gatewayTools.filter((t: Data) => t.connectionId === c.id).length;
  const canConfigure = s.identity.permissions.includes("configure");
  const isAdmin = s.identity.role === "admin";
  const close = () => {
    if (dialog?.type === "join") forgetInvite();
    setDialog(null);
    setError("");
  };
  // On small screens the sidebar is an overlay and always shows labels.
  const open = expanded || mobile;
  const toggleExpanded = (value: boolean) => {
    setExpanded(value);
    try {
      localStorage.setItem("orbytlink:sidebar", value ? "expanded" : "collapsed");
    } catch {
      // Storage can be unavailable; the choice then lasts for this visit.
    }
  };
  // With the sidebar collapsed, Apps opens the sidebar too, so its list can show.
  const toggleApps = (value: boolean) => {
    if (!open) toggleExpanded(true);
    setAppsOpen(value);
    try {
      localStorage.setItem("orbytlink:sidebar-apps", value ? "open" : "closed");
    } catch {
      // Storage can be unavailable; the choice then lasts for this visit.
    }
  };
  const initial = (s.identity.displayName || s.identity.user).slice(0, 1).toUpperCase();
  return (
    <div className={`app-shell ${open ? "" : "sidebar-collapsed"}`}>
      {mobile && <button className="sidebar-scrim" aria-label="Close navigation" onClick={() => setMobile(false)} />}
      <aside className={`sidebar ${mobile ? "open" : ""}`} aria-label="Control panel">
        <div className="sidebar-top">
          {open ? (
            <>
              <a className="brand" href="#connections"><OrbitLogo /><span>{settings.name}</span></a>
              <button className="rail-button collapse-button" title="Collapse sidebar" aria-label="Collapse sidebar" aria-expanded="true" onClick={() => (mobile ? setMobile(false) : toggleExpanded(false))}><PanelLeft size={18} /></button>
            </>
          ) : (
            <button className="rail-button logo-button" title="Open sidebar" aria-label="Open sidebar" aria-expanded="false" onClick={() => toggleExpanded(true)}><OrbitLogo /></button>
          )}
        </div>
        <nav aria-label="Gateway navigation">
          {nav.filter(([name]) => (name !== "Approvals" || s.approvals?.connected || s.approvals?.crm > 0 || title === "Approvals") && (name !== "Start" || s.firstRun?.show || title === "Start")).map(([name, Icon]) =>
            name === "Apps" ? (
              // Apps is a group, not a page: it opens and closes the list of apps under it.
              <Fragment key={name}>
                <button type="button" className="nav-group" aria-expanded={open && appsOpen} aria-controls="sidebar-apps" title={open ? undefined : name} aria-label={open ? undefined : name} onClick={() => toggleApps(open ? !appsOpen : true)}>
                  <Icon size={16} />
                  {open && <span>{name}</span>}
                  {open && (appsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}
                </button>
                {open && appsOpen && <SidebarApps apps={apps.apps || []} current={appOfPage(page)} />}
              </Fragment>
            ) : (
              <a key={name} href={`#${slug(name)}`} className={title === name ? "active" : ""} aria-current={title === name ? "page" : undefined} title={open ? undefined : name} aria-label={open ? undefined : name}>
                <Icon size={16} />
                {open && <span>{name}</span>}
                {open && name === "Approvals" && s.approvals?.crm > 0 && <span className="count">{s.approvals.crm}</span>}
              </a>
            ),
          )}
        </nav>
        {open && (
          <div className="gateway-summary">
            <span className="sidebar-label">Workspace</span>
            <button className="secondary compact workspace-switch" title="Switch workspace" onClick={() => setDialog({ type: "workspaces" })}><Users size={16} /><span>{s.identity.workspaceName}</span></button>
            <button className="secondary compact" onClick={() => copy(mcpUrl(), "MCP URL")}><Copy size={16} /> Copy MCP URL</button>
          </div>
        )}
        <div className="sidebar-bottom">
          {s.operator && <a className="sidebar-help" href="/admin" title={open ? undefined : "Admin"} aria-label="Admin"><ShieldCheck size={16} />{open && <span>Admin</span>}</a>}
          <button className="sidebar-help" title={open ? undefined : "How the gateway works"} aria-label="How the gateway works" onClick={() => setDialog({ type: "help" })}><CircleHelp size={16} />{open && <> How the gateway works <ArrowUpRight size={14} /></>}</button>
          <button className="account-button" title={open ? undefined : "Account"} aria-label="Account" onClick={() => setDialog({ type: "session" })}><span className="avatar">{initial}</span>{open && <><span><strong>{s.identity.displayName || s.identity.user}</strong><small>{s.identity.email || s.identity.workspaceName}</small></span><Ellipsis size={18} /></>}</button>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div><button className="icon-button mobile-menu" onClick={() => setMobile(!mobile)} aria-label="Toggle navigation"><Menu size={20} /></button><span className="topbar-title">{title}</span></div>
        </header>
        <main className="workspace-main">
          <PlanNotice billing={s.billing} />
          {/* Connect agents opens with its own centred introduction instead of the page heading. */}
          {title !== "Connect agents" && !appOfPage(page) && (
          <div className="page-heading">
            <div>
              <h1>{title}</h1>
              <p>
                {({
                  Connections: "Apps your agents can use.",
                  Catalog: "Apps, tools and AI models, ready to connect.",
                  Skills: "Instructions your agents follow for specific tasks.",
                  Workflows: "Multi-step tasks across your apps, run in one go.",
                  Start: "What do you want to do first?",
                  Approvals: "Changes your agents and workflows suggest. Nothing happens until you approve it.",
                  Docs: "Docs you and your agents write. Private until you share them.",
                  "Connect agents": "Connect Claude, Codex, Cursor and any other MCP client to every app in this gateway.",
                  Settings: "Workspace, team and account.",
                } as Data)[title]}
              </p>
            </div>
            <div className="heading-actions">
              {title === "Connections" && canConfigure && <button className="primary" onClick={() => setDialog({ type: "add-choice" })}><Plus size={16} /> Add connection</button>}
              {title === "Skills" && s.identity.permissions.includes("call") && <button className="primary" onClick={() => setDialog({ type: "skill-editor", data: {} })}><Plus size={16} /> New skill</button>}
              {title === "Workflows" && s.identity.permissions.includes("call") && <button className="primary" onClick={() => setDialog({ type: "workflow", data: { draft: blankWorkflow(canConfigure) } })}><Plus size={16} /> New workflow</button>}
              {title === "Docs" && s.identity.email && <button className="primary" disabled={busy} onClick={() => setDialog({ type: "new-doc" })}><Plus size={16} /> New doc</button>}
            </div>
          </div>
          )}
          {error && !dialog && (
            <div className="error" role="alert">
              {error}
              <button className="icon-button" onClick={() => setError("")} aria-label="Dismiss error"><X size={16} /></button>
            </div>
          )}
          {title === "Connections" && (
            <>
              <Toolbar search={search} setSearch={setSearch} placeholder="Search connections…" count={`${s.connections.length + s.apis.length} connections`} />
              <section className="panel">
                {filtered.length + filteredApis.length > 0 && <div className="table-scroll">
                  <table className="conn-table">
                    <thead><tr><th>Connection</th><th>Endpoint</th><th>Status</th><th>Tools in Claude</th><th><span className="sr-only">Actions</span></th></tr></thead>
                    <tbody>
                      {filtered.map((c: Data) => (
                        <tr key={c.id}>
                          <td><div className="table-name"><AppLogo preset={presetFor(c)} kind={c.protocol || c.kind} logo={c.logo} name={c.name} /><div><strong>{c.name}</strong><small>{connectorType(c)}</small></div></div></td>
                          <td>
                            {c.endpoint ? <span className="conn-url" title={c.endpoint}>{c.endpoint.replace(/^https?:\/\//, "")}</span> : <span className="conn-url muted">Not configured</span>}
                            <small>{c.hasSecret ? "Credential stored" : c.auth === "none" ? "No authentication" : c.auth === "oauth" ? (c.oauthState?.connected ? "Signed in" : "Not signed in") : "Credential missing"}</small>
                          </td>
                          <td><Status value={!c.enabled ? "Disabled" : c.auth === "oauth" && !c.oauthState?.connected && c.status !== "Error" ? "Authorization needed" : c.status} /><small>{c.lastChecked ? `Checked ${when(c.lastChecked)}` : "Never checked"}</small></td>
                          <td>
                            {c.tools.length
                              ? (canConfigure ? <button className="text-button conn-tools" onClick={() => setDialog({ type: "tools", data: c })}>{exposed(c)} of {c.tools.length}</button> : <span className="conn-tools">{exposed(c)} of {c.tools.length}</span>)
                              : <span className="conn-tools muted">None yet</span>}
                            <small>{c.tools.length ? (exposed(c) === c.tools.length ? "All tools on" : `${c.tools.length - exposed(c)} turned off`) : canConfigure ? "Test to discover" : "Not tested"}</small>
                          </td>
                          <td>
                            {canConfigure ? <div className="row-actions">
                              {c.auth === "oauth" && !c.oauthState?.connected
                                ? <button className="secondary compact" disabled={busy || !c.enabled} onClick={() => void connectOAuth(c.id)}>Connect</button>
                                : <button className="secondary compact" disabled={busy || !c.enabled} onClick={() => act(() => api(`/connections/${c.id}/test`, {}), "Connection test complete", false)}>Test</button>}
                              <button className="secondary compact" onClick={() => setDialog({ type: "connection", data: c })}>Configure</button>
                              <button className="icon-button" aria-label={`Remove ${c.name}`} onClick={() => setDialog({ type: "delete", data: c })}><Trash2 size={15} /></button>
                            </div> : <span className="muted">Admins only</span>}
                          </td>
                        </tr>
                      ))}
                      {filteredApis.map((a: Data) => (
                        <tr key={`api-${a.id}`}>
                          <td><div className="table-name"><ApiLogo a={a} /><div><strong>{a.name}</strong><small>API</small></div></div></td>
                          <td>
                            <span className="conn-url" title={a.baseUrl}>{a.baseUrl.replace(/^https?:\/\//, "")}</span>
                            <small>{a.channel ? (a.channel.error ? "Reconnect needed" : `Signed in${a.channel.handle ? ` as ${a.channel.handle}` : ""}`) : a.auth === "none" ? "No key needed" : a.hasKey ? "Key stored" : "Key missing"}</small>
                          </td>
                          <td><Status value={a.enabled ? "Enabled" : "Disabled"} /><small>{a.access === "write" ? "Read and write" : "Read only"}</small></td>
                          <td>
                            <span className="conn-tools">API requests</span>
                            <small>{a.docsFormat ? (a.endpointCount ? `${a.endpointCount} endpoints in docs` : "Docs stored") : "No docs"}</small>
                          </td>
                          <td>
                            {canConfigure ? <div className="row-actions">
                              <button className="secondary compact" onClick={() => setDialog({ type: "api-detail", data: a })}>Open</button>
                              {a.channel ? <button className={`${a.channel.error ? "primary" : "secondary"} compact`} disabled={busy} onClick={() => reconnect(a.channel.provider)}>Reconnect</button> : <button className="secondary compact" onClick={() => setDialog({ type: "api", data: a })}>Configure</button>}
                              <button className="icon-button" aria-label={`Remove ${a.name}`} onClick={() => setDialog({ type: "delete-api", data: a })}><Trash2 size={15} /></button>
                            </div> : <button className="secondary compact" onClick={() => setDialog({ type: "api-detail", data: a })}>Open</button>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>}
                {!filtered.length && !filteredApis.length && (
                  <Empty icon={Link2} title={search ? "No connections found" : canConfigure ? "Connect your first app" : "Nothing connected yet"} action={!search && canConfigure && <button className="primary" onClick={() => setDialog({ type: "add-choice" })}><Plus size={16} /> Add connection</button>}>
                    {canConfigure ? "Add an MCP server or API to get started." : "An admin of this organization has not connected any apps yet."}
                  </Empty>
                )}
              </section>
              <div className="info-row">
                <LockKeyhole size={17} />
                <p>
                  Credentials are encrypted and never shown to Claude.
                </p>
              </div>
            </>
          )}
          {title === "Connect agents" && (
            <AgentsPage
              state={s}
              busy={busy}
              copy={copy}
              freshToken={freshToken}
              onQuickCreate={(name: string) =>
                act(async () => setFreshToken(await api("/tokens", { name, expiresInDays: 90 })), "Token ready. It’s in every step below.", false)
              }
              onCreate={() => setDialog({ type: "new-token" })} onRevoke={(t: Data) => setDialog({ type: "revoke", data: t })}
              onToolMode={(t: Data, toolMode: string) => act(() => api(`/tokens/${t.id}`, { toolMode }, "PUT"), toolModeSaved[toolMode] || "Saved", false)} />
          )}
          {title === "Catalog" && (
            <CatalogPage onRefresh={() => void refresh()} key={page} initialView={page === "apis" ? "api" : page === "ai-models" ? "models" : page === "browser" || page === "scraper" ? "scraper" : page === "instant" ? "instant" : page === "social" ? "api" : "mcp"} state={s} canConfigure={canConfigure} search={search} setSearch={setSearch} onConnect={(p: Preset) => setDialog({ type: "connection", data: presetDraft(p) })} onApi={(p: ApiPreset) => setDialog({ type: "api", data: presetApiDraft(p) })} onModel={(m: ModelRow) => setDialog({ type: "model", data: m })} />
          )}
          {title === "Skills" && (
            <SkillsPage state={s} busy={busy} canConfigure={canConfigure} search={search} setSearch={setSearch} onOpen={(skill: Data) => setDialog({ type: "skill", data: skill })} onToggle={(skill: Data, enabled: boolean) => act(() => api(`/skills/${skill.id}`, { enabled }, "PUT"), enabled ? `${skill.title} is on for your agents` : `${skill.title} is off`, false)} onChanged={() => void refresh()} notify={setToast} />
          )}
          {title === "Workflows" && (
            <WorkflowsPage
              state={s}
              busy={busy}
              canConfigure={canConfigure}
              onEdit={(wf: Data) => setDialog({ type: "workflow", data: { id: wf.id, draft: wf } })}
              onReviewFix={(wf: Data) => setDialog({ type: "workflow", data: { id: wf.id, proposal: wf.proposal, draft: { ...wf, name: wf.proposal.name, description: wf.proposal.description, inputs: wf.proposal.inputs, steps: wf.proposal.steps, judgment: wf.proposal.judgment } } })}
              onTemplate={(t: WorkflowTemplate) => setDialog({ type: "workflow", data: { draft: bindTemplate(t, toolIndex(s)), template: true } })}
              onRun={(wf: Data) => setDialog({ type: "run", data: wf })}
              onRunDetail={(r: Data) => setDialog({ type: "run-detail", data: r })}
              onToggle={(wf: Data) => act(() => api(`/workflows/${wf.id}`, { ...cleanWorkflow(wf), enabled: !wf.enabled }, "PUT"), wf.enabled ? "Workflow disabled" : "Workflow enabled", false)}
              onDelete={(wf: Data) => setDialog({ type: "delete-workflow", data: wf })}
              onShare={(wf: Data) => setDialog({ type: "share-workflow", data: wf })}
              onRunInstall={(i: Data) => setDialog({ type: "run-install", data: i })}
              onInstallSettings={(i: Data) => setDialog({ type: "install-settings", data: i })}
              onRemoveInstall={(i: Data) => setDialog({ type: "remove-install", data: i })}
              onChanged={() => void refresh()}
              notify={setToast}
            />
          )}
          {title === "Start" && s.firstRun && (
            <StartPage
              state={s}
              call={api}
              refresh={refresh}
              onSkip={() => void api("/first-run", { dismissed: true }).then(refresh).then(() => (location.hash = "connections"), (e) => setError(e.message))}
              runReady={async (id, firstInputs) => {
                const t = readyWorkflows.find((x) => x.id === id)!;
                const draft = bindTemplate(t, toolIndex(s)) as Data;
                const wf = s.workflows.find((x: Data) => x.source === "template" && x.name === t.name && x.enabled) ?? (await api("/workflows", { ...draft, steps: draft.steps.map(({ hint: _hint, ...st }: Data) => st), enabled: true, visibility: "private", source: "template" }));
                setDialog({ type: "run", data: { ...wf, firstInputs } });
              }}
            />
          )}
          {title === "Approvals" && <ApprovalsPage call={api} canDecide={s.identity.permissions.includes("call")} onChanged={() => void refresh()} />}
          {title === "Docs" && <DocsPage state={s} call={api} />}
          {appOfPage(page) && <AppView key={appOfPage(page)} id={appOfPage(page)} call={api} operator={!!apps.operator} onChanged={() => setAppsChanged((n) => n + 1)} />}
          {title === "Settings" && (
            <SettingsPage
              state={s}
              team={<TeamPage state={s} busy={busy} isAdmin={isAdmin} onDialog={setDialog} onRole={(m: Data, role: string) => act(() => api(`/org/members/${m.id}`, { role }, "PUT"), "Role updated", false)} onRevokeInvite={(i: Data) => act(() => api(`/org/invites/${i.id}`, {}, "DELETE"), "Invite revoked", false)} onResendInvite={(i: Data) => act(async () => { const invite = await api(`/org/invites/${i.id}/resend`, {}); if (!invite.emailed) setDialog({ type: "invite-link", data: invite }); return { toast: invite.emailed ? `Invite resent to ${invite.email}` : "Invite link renewed" }; }, "Invite resent", false)} />}
              onRefresh={() => void refresh()}
              busy={busy}
              canConfigure={canConfigure}
              appearance={appearance}
              copy={copy}
              onDialog={setDialog}
              onName={(name: string) => act(() => api("/settings", { name, appearance: settings.appearance || "dark" }, "PUT"), "Name saved", false)}
              onTheme={(value: string) => {
                changeTheme(value);
                // Admins also make it the workspace default for people who haven't picked one.
                if (canConfigure) void api("/settings", { name: settings.name, appearance: value }, "PUT").catch(() => undefined);
              }}
              onSignOut={() => act(() => api("/session/logout", {}), "Signed out")}
              onSignOutEverywhere={() => act(() => api("/auth/logout-all", {}), "All sessions and gateway tokens revoked")}
            />
          )}
        </main>
      </div>
      {toast && (
        <div className="toast" role="status">
          <Check size={17} />
          {toast}
          <button className="icon-button" aria-label="Dismiss notification" onClick={() => setToast("")}><X size={14} /></button>
        </div>
      )}
      {dialog && (
        <Modal
          key={`${dialog.type}:${dialog.data?.id || "new"}`}
          title={({
            connection: dialog.data?.id ? "Configure connection" : dialog.data?._preset ? `Connect ${dialog.data.name}` : dialog.data?.kind === "mcp" ? "Add MCP server" : "Add connection",
            "add-choice": "Add connection",
            "skill-editor": dialog.data?.id ? "Edit skill" : "New skill",
            "delete-skill": "Delete skill",
            model: dialog.data?.name,
            tools: `Tools from ${dialog.data?.name}`,
            delete: "Remove connection",
            "new-token": "Create gateway token",
            token: "Your gateway token",
            revoke: "Revoke token",
            help: "How the gateway works",
            session: "Your session",
            password: "Change password",
            workspaces: "Workspaces",
            "new-org": "Create organization",
            invite: "Invite a member",
            "invite-link": dialog.data?.emailed ? "Invite sent" : "Invite link",
            join: "Join organization",
            "remove-member": dialog.data?.you ? "Leave organization" : "Remove member",
            "delete-org": "Delete organization",
            skill: dialog.data?.title,
            api: dialog.data?.id ? `Edit ${dialog.data.name}` : dialog.data?._preset ? `Connect ${dialog.data.name}` : "Add API",
            "api-detail": dialog.data?.name,
            "delete-api": "Remove API",
            "channel-choose": `Choose what to connect · ${dialog.data?.name}`,
            workflow: dialog.data?.proposal ? "Review proposed fix" : dialog.data?.id ? "Edit workflow" : dialog.data?.template ? "New workflow from template" : "New workflow",
            run: `Run · ${dialog.data?.name}`,
            "run-detail": `Run · ${dialog.data?.workflow}`,
            "delete-workflow": "Delete workflow",
            "share-workflow": `Share · ${dialog.data?.name}`,
            "add-link": "Add a shared workflow",
            "run-install": `Run · ${dialog.data?.name}`,
            "install-settings": `Settings · ${dialog.data?.name}`,
            "remove-install": "Remove workflow",
            "new-doc": "New doc",
          } as Data)[dialog.type]}
          subtitle={dialog.type === "tools" ? "Choose which tools Claude can see and call." : dialog.type === "skill" ? dialog.data?.description : dialog.type === "new-doc" ? "Start blank or from a template. Each template puts the bottom line first and leaves room for owners and dates." : undefined}
          onClose={close}
          wide={["tools", "skill", "workflow", "run", "run-detail", "api-detail", "model", "skill-editor", "new-doc", "run-install"].includes(dialog.type)}
        >
          {error && <div className="error modal-error" role="alert">{error}</div>}
          {dialog.type === "new-doc" && <NewDocForm call={api} onCreated={(d) => openDoc(d.id, true)} />}
          {dialog.type === "skill-editor" && (
            <SkillEditor
              id={dialog.data?.id}
              orgs={(s.workspaces || []).filter((w: Data) => w.kind === "org").map((w: Data) => ({ id: w.id, name: w.name }))}
              call={api}
              onCancel={close}
              onSaved={(k: Data) => {
                setToast(dialog.data?.id ? `${k.name} saved` : `${k.name} created`);
                close();
                void refresh();
              }}
            />
          )}
          {dialog.type === "delete-skill" && (
            <div className="form-body">
              <p>Delete <strong>{dialog.data!.title}</strong>? Everyone it is shared with loses it, and agents can no longer load it. This can’t be undone.</p>
              <div className="form-footer">
                <button className="secondary" onClick={close}>Keep skill</button>
                <button className="danger" disabled={busy} onClick={() => act(() => api(`/skills/authored/${dialog.data!.id}`, {}, "DELETE"), "Skill deleted")}>Delete skill</button>
              </div>
            </div>
          )}
          {dialog.type === "model" && <ModelDetail model={dialog.data as ModelRow} ai={s.ai} call={api} onSpent={() => void refresh()} />}
          {dialog.type === "add-choice" && (
            <div className="form-body add-choice" role="group" aria-label="What are you connecting?">
              <button type="button" className="choice-card" onClick={() => setDialog({ type: "connection", data: { kind: "mcp" } })}>
                <div className="app-icon"><Link2 size={18} /></div>
                <strong>MCP</strong>
              </button>
              <button type="button" className="choice-card" onClick={() => setDialog({ type: "api" })}>
                <div className="app-icon"><Code2 size={18} /></div>
                <strong>API</strong>
              </button>
            </div>
          )}
          {dialog.type === "connection" && (
            <ConnectionForm
              data={dialog.data}
              busy={busy}
              redirectUri={s.oauthRedirectUri}
              copy={copy}
              onCancel={close}
              onOAuth={(action: "connect" | "disconnect") =>
                action === "connect"
                  ? connectOAuth(dialog.data!.id)
                  : act(() => api(`/connections/${dialog.data!.id}/oauth/disconnect`, {}), "Disconnected. Its tokens were deleted.")
              }
              onSave={(d: Data) =>
                act(
                  async () => {
                    const row = await api(`/connections${dialog.data?.id ? `/${dialog.data.id}` : ""}`, d, dialog.data?.id ? "PUT" : "POST");
                    // A new OAuth connection goes straight to the app's sign-in page.
                    if (d.auth === "oauth" && !dialog.data?.id) {
                      try {
                        const { url } = await api(`/connections/${row.id}/oauth/start`, {});
                        location.href = url;
                        return;
                      } catch (e) {
                        // Saved, but sign-in could not start: keep the dialog on the saved record.
                        setDialog({ type: "connection", data: row });
                        throw e;
                      }
                    }
                    // Tools reach /mcp only after a successful test, so test right away instead of leaving it "Not tested".
                    if (!row.enabled || !row.endpoint || (d.auth === "oauth" && !row.oauthState)) return;
                    const tested = await api(`/connections/${row.id}/test`, {});
                    return {
                      toast: tested.status === "Connected"
                        ? `Connected. ${tested.tools.length} tools are now available in Claude.`
                        : `Saved, but the test failed: ${tested.error || "check the connection below."}`,
                    };
                  },
                  "Connection saved.",
                )
              }
            />
          )}
          {dialog.type === "tools" && (
            <ToolsForm
              data={s.connections.find((c: Data) => c.id === dialog.data!.id) || dialog.data}
              busy={busy}
              onCancel={close}
              onSave={(disabledTools: string[]) =>
                act(() => api(`/connections/${dialog.data!.id}/tools`, { disabledTools }, "PUT"), "Tool access updated")
              }
            />
          )}
          {dialog.type === "channel-choose" && (
            <ChannelChoose
              data={dialog.data!}
              busy={busy}
              onCancel={close}
              onSave={(accounts: string[]) =>
                act(() => api(`/channels/pending/${dialog.data!.id}`, { accounts }).then((r) => ({ toast: `${r.connected} ${dialog.data!.name} ${r.connected === 1 ? "account" : "accounts"} connected.` })))
              }
            />
          )}
          {dialog.type === "delete" && (
            <div className="form-body">
              <p>Remove <strong>{dialog.data!.name}</strong>? Its encrypted credential is destroyed and its tools disappear from Claude immediately.</p>
              <div className="form-footer">
                <button className="secondary" onClick={close}>Keep connection</button>
                <button className="danger" disabled={busy} onClick={() => act(() => api(`/connections/${dialog.data!.id}`, {}, "DELETE"), "Connection removed")}>Remove connection</button>
              </div>
            </div>
          )}
          {dialog.type === "new-token" && (
            <form
              className="form-body"
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                const f = new FormData(event.currentTarget);
                void act(async () => {
                  const token = await api("/tokens", { name: f.get("name"), expiresInDays: Number(f.get("expires")), toolMode: f.get("toolMode") });
                  setFreshToken(token);
                  setDialog({ type: "token", data: token });
                }, "Token created", false);
              }}
            >
              <Field label="Token name" hint="So you can recognise it later.">
                <input name="name" required minLength={2} maxLength={80} autoFocus placeholder="e.g. Claude Code on my laptop" />
              </Field>
              <Field label="Expires after">
                <select name="expires" defaultValue="90">
                  <option value="7">7 days</option>
                  <option value="30">30 days</option>
                  <option value="90">90 days</option>
                  <option value="365">1 year</option>
                </select>
              </Field>
              <Field label="App tools" hint={toolModeHint}>
                <select name="toolMode" defaultValue="auto">
                  {toolModes.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </select>
              </Field>
              <p className="muted">It can only list and call your tools.</p>
              <FormActions busy={busy} onCancel={close} label="Create token" />
            </form>
          )}
          {dialog.type === "token" && (
            <div className="form-body">
              <div className="info-row">
                <LockKeyhole size={18} />
                <p>Copy it now. It won’t be shown again.</p>
              </div>
              <textarea className="token" readOnly value={dialog.data!.token} rows={3} aria-label="Gateway token" />
              <button className="primary" onClick={() => copy(dialog.data!.token, "Token")}><Copy size={15} /> Copy token</button>
              <div className="form-footer"><button className="secondary" onClick={close}>Done</button></div>
            </div>
          )}
          {dialog.type === "revoke" && (
            <div className="form-body">
              <p>Revoke <strong>{dialog.data!.name}</strong>? Any Claude client using it loses access immediately.</p>
              <div className="form-footer">
                <button className="secondary" onClick={close}>Keep token</button>
                <button className="danger" disabled={busy} onClick={() => act(async () => { await api(`/tokens/${dialog.data!.id}`, {}, "DELETE"); if (freshToken?.id === dialog.data!.id) setFreshToken(null); }, "Token revoked")}>Revoke token</button>
              </div>
            </div>
          )}
          {dialog.type === "help" && (
            <div className="form-body help-content">
              <ol>
                <li><strong>Connect apps.</strong> Add each app once, with its sign-in or key.</li>
                <li><strong>Test.</strong> A test finds the app's tools.</li>
                <li><strong>Choose tools.</strong> Turn off any tool Claude should not see.</li>
                <li><strong>Connect agents.</strong> Create a token and add <code>{mcpUrl()}</code> to Claude, Codex, Cursor or any MCP client. </li>
              </ol>
              <p><button className="secondary" onClick={() => { close(); void api("/first-run", { dismissed: false }).then(refresh); location.hash = "start"; }}>Open the first steps</button></p>
              <h3>What stays on the gateway</h3>
              <p>Your credentials never leave the server. Agents can only list and call tools.</p>
            </div>
          )}
          {dialog.type === "session" && (
            <div className="form-body">
              <p>Signed in as <strong>{s.identity.displayName || s.identity.user}</strong>{s.identity.email && <> ({s.identity.email})</>}.</p>
                            <button className="secondary" onClick={() => act(() => api("/session/logout", {}), "Signed out")}>Sign out</button>
              {s.identity.authMethod === "email" && <button className="secondary" onClick={() => setDialog({ type: "password" })}>Change password</button>}
              <button className="text-button" onClick={() => act(() => api("/auth/logout-all", {}), "All sessions and gateway tokens revoked")}>Sign out everywhere</button>
              <p className="muted">This also disconnects your agents.</p>
            </div>
          )}
          {dialog.type === "workspaces" && (
            <div className="form-body">
              <div className="member-list">
                {s.workspaces.map((w: Data) => (
                  <div className="member-row" key={w.id}>
                    <span><strong>{w.name}</strong><small>{w.kind === "org" ? `Organization · ${w.role}` : "Personal · only you"}</small></span>
                    {w.current ? <span className="tag">Current</span> : <button className="secondary compact" disabled={busy} onClick={() => act(() => api("/workspaces/switch", { workspace: w.id }), "Workspace switched")}>Switch</button>}
                  </div>
                ))}
              </div>
              <div className="form-footer">
                <button className="secondary" onClick={close}>Close</button>
                <button className="primary" onClick={() => setDialog({ type: "new-org" })}><Plus size={16} /> Create organization</button>
              </div>
            </div>
          )}
          {dialog.type === "new-org" && (
            <form
              className="form-body"
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                const f = new FormData(event.currentTarget);
                void act(async () => {
                  await api("/orgs", { name: f.get("name") });
                  location.hash = "#team";
                }, "Organization created. Invite your team from here.");
              }}
            >
              <Field label="Organization name" hint="You become its first admin, and can make any member an admin.">
                <input name="name" required minLength={2} maxLength={80} autoFocus placeholder="e.g. Acme Corp" />
              </Field>
              <p className="muted">Share apps with your team without sharing credentials.</p>
              <FormActions busy={busy} onCancel={close} label="Create organization" />
            </form>
          )}
          {dialog.type === "invite" && (
            <form
              className="form-body"
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                const f = new FormData(event.currentTarget);
                const email = String(f.get("email") || "").trim();
                void act(async () => {
                  const invite = await api("/org/invites", { role: f.get("role"), ...(email ? { email } : {}) });
                  setDialog({ type: "invite-link", data: invite });
                }, email ? "Invite created" : "Invite link created", false);
              }}
            >
              {s.org?.inviteEmails && (
                <Field label="Email" hint="Optional. Leave it empty to get a link to send yourself.">
                  <input name="email" type="email" maxLength={254} autoFocus placeholder="name@company.com" />
                </Field>
              )}
              <Field label="Role" hint="You can change anyone's role later.">
                <select name="role" defaultValue="member">
                  <option value="member">Member: uses the gateway, cannot change it</option>
                  <option value="admin">Admin: manages connections, members and settings</option>
                </select>
              </Field>
              <p className="muted">{s.org?.inviteEmails ? "We email them a one-time link, and you can copy it too." : "You get a one-time link to send them."} It works for one person and expires in 7 days.</p>
              <FormActions busy={busy} onCancel={close} label={s.org?.inviteEmails ? "Send invite" : "Create invite link"} />
            </form>
          )}
          {dialog.type === "invite-link" && (
            <div className="form-body">
              {dialog.data!.emailed && (
                <div className="info-row">
                  <Check size={18} />
                  <p>Invite sent to <strong>{dialog.data!.email}</strong>. You can also copy the link below.</p>
                </div>
              )}
              {dialog.data!.email && !dialog.data!.emailed && dialog.data!.emailError && (
                <div className="error" role="alert">{dialog.data!.emailError}</div>
              )}
              <div className="info-row">
                <LockKeyhole size={18} />
                <p>{dialog.data!.emailed ? "It won’t be shown again." : "Copy it now. It won’t be shown again."} Anyone who opens it while signed in can join as {dialog.data!.role === "admin" ? "an admin" : "a member"}, once.</p>
              </div>
              <CodeLine text={`${location.origin}/#invite=${dialog.data!.token}`} copy={copy} label="Invite link" />
              <div className="form-footer"><button className="primary" onClick={close}>Done</button></div>
            </div>
          )}
          {dialog.type === "join" && (
            <div className="form-body">
              <p>You have been invited to join <strong>{dialog.data!.org}</strong> as {dialog.data!.role === "admin" ? "an admin" : "a member"}.</p>
              <p className="muted">Your personal workspace stays separate.</p>
              <div className="form-footer">
                <button className="secondary" onClick={close}>Not now</button>
                <button className="primary" disabled={busy} onClick={() => act(async () => { await api("/invites/accept", { token: dialog.data!.token }); forgetInvite(); location.hash = "#team"; }, `You joined ${dialog.data!.org}`)}>Join organization</button>
              </div>
            </div>
          )}
          {dialog.type === "remove-member" && (
            <div className="form-body">
              <p>{dialog.data!.you ? <>Leave <strong>{s.org?.name}</strong>?</> : <>Remove <strong>{dialog.data!.name}</strong> ({dialog.data!.email}) from <strong>{s.org?.name}</strong>?</>} {dialog.data!.you ? "You" : "They"} lose access immediately and {dialog.data!.you ? "your" : "their"} gateway tokens for this organization are revoked.</p>
              <div className="form-footer">
                <button className="secondary" onClick={close}>Cancel</button>
                <button className="danger" disabled={busy} onClick={() => act(() => api(`/org/members/${dialog.data!.id}`, {}, "DELETE"), dialog.data!.you ? "You left the organization" : "Member removed")}>{dialog.data!.you ? "Leave organization" : "Remove member"}</button>
              </div>
            </div>
          )}
          {dialog.type === "delete-org" && (
            <form
              className="form-body"
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                const f = new FormData(event.currentTarget);
                void act(() => api("/org", { confirm: f.get("confirm") }, "DELETE"), "Organization deleted");
              }}
            >
              <p>Delete <strong>{s.org?.name}</strong>? Every connection and its encrypted credential, every member's access and every gateway token for it are destroyed. This cannot be undone.</p>
              <Field label={`Type “${s.org?.name}” to confirm`}>
                <input name="confirm" required autoFocus autoComplete="off" />
              </Field>
              <div className="form-footer">
                <button type="button" className="secondary" onClick={close}>Cancel</button>
                <button className="danger" disabled={busy}>Delete organization</button>
              </div>
            </form>
          )}
          {dialog.type === "api" && (
            <ApiForm
              data={dialog.data}
              busy={busy}
              onCancel={close}
              onSave={(d: Data) =>
                act(async () => {
                  const row = await api(`/apis${dialog.data?.id ? `/${dialog.data.id}` : ""}`, d, dialog.data?.id ? "PUT" : "POST");
                  setDialog({ type: "api-detail", data: row });
                }, dialog.data?.id ? "API saved" : "API added. Its key is encrypted and won’t be shown again.", false)
              }
            />
          )}
          {dialog.type === "api-detail" && (
            <ApiDetail
              api={s.apis.find((a: Data) => a.id === dialog.data!.id) || dialog.data}
              busy={busy}
              canConfigure={canConfigure}
              onEdit={() => setDialog({ type: "api", data: s.apis.find((a: Data) => a.id === dialog.data!.id) || dialog.data })}
              onReconnect={reconnect}
              onDelete={() => setDialog({ type: "delete-api", data: dialog.data })}
              onRefreshDocs={() => act(() => api(`/apis/${dialog.data!.id}/docs`, {}), "Docs refreshed", false)}
            />
          )}
          {dialog.type === "delete-api" && (
            <div className="form-body">
              <p>Remove <strong>{dialog.data!.name}</strong>? Its encrypted key is destroyed and agents can no longer call it.</p>
              <div className="form-footer">
                <button className="secondary" onClick={close}>Keep API</button>
                <button className="danger" disabled={busy} onClick={() => act(() => api(`/apis/${dialog.data!.id}`, {}, "DELETE"), "API removed")}>Remove API</button>
              </div>
            </div>
          )}
          {dialog.type === "skill" && (
            <SkillDetail skill={s.skills.find((k: Data) => k.id === dialog.data!.id) || dialog.data} busy={busy} canConfigure={canConfigure} onToggle={(enabled: boolean) => act(() => api(`/skills/${dialog.data!.id}`, { enabled }, "PUT"), enabled ? "On for your agents" : "Turned off", false)} onRemove={s.skills.some((k: Data) => k.id === dialog.data!.id) ? () => act(() => api(`/skills/${dialog.data!.id}`, {}, "DELETE"), "Removed from this workspace") : undefined} onEdit={() => setDialog({ type: "skill-editor", data: { id: dialog.data!.id } })} onDelete={() => setDialog({ type: "delete-skill", data: dialog.data })} />
          )}
          {dialog.type === "workflow" && (
            <WorkflowEditor
              state={s}
              canConfigure={canConfigure}
              data={dialog.data}
              busy={busy}
              copy={copy}
              onCancel={close}
              onDiscardFix={() => act(() => api(`/workflows/${dialog.data!.id}/proposal`, {}, "DELETE"), "Fix turned down. The workflow is unchanged.")}
              onSave={(wf: Data) =>
                act(
                  () => api(`/workflows${dialog.data?.id ? `/${dialog.data.id}` : ""}${dialog.data?.proposal ? "?fix=apply" : ""}`, { ...wf, ...(dialog.data?.template ? { source: "template" } : {}) }, dialog.data?.id ? "PUT" : "POST"),
                  dialog.data?.proposal ? "Fix applied" : wf.enabled ? "Workflow saved and enabled" : "Workflow saved as a draft",
                )
              }
            />
          )}
          {dialog.type === "run" && <RunWorkflow workflow={dialog.data!} initial={dialog.data!.firstInputs} onDone={() => void refresh()} />}
          {dialog.type === "run-install" && (
            <RunWorkflow
              workflow={{ ...dialog.data!.card, id: dialog.data!.id, enabled: true }}
              runPath={`/workflow-installs/${dialog.data!.id}/run`}
              initial={dialog.data!.defaults}
              onDone={() => void refresh()}
            />
          )}
          {dialog.type === "share-workflow" && <ShareWorkflow workflow={dialog.data!} notify={setToast} onChanged={() => void refresh()} onClose={close} />}
          {dialog.type === "add-link" && (
            <AddFromLink
              token={dialog.data!.token}
              workspaceName={s.identity.workspaceName}
              onAdded={async (install: Data) => {
                const next = await api("/state").catch(() => null);
                void refresh();
                const row = (next?.workflowInstalls || []).find((r: Data) => r.id === install.id);
                setToast("Added. It runs with this workspace's apps.");
                setPage("workflows");
                setDialog(row?.card ? { type: "run-install", data: row } : null);
              }}
            />
          )}
          {dialog.type === "install-settings" && <InstallSettings install={dialog.data!} canConfigure={canConfigure} onSaved={() => { setToast("Settings saved"); close(); void refresh(); }} />}
          {dialog.type === "remove-install" && (
            <div className="form-body">
              <p>Remove <strong>{dialog.data!.name}</strong> from this workspace? Agents lose its tool and its schedule stops. You can add it again while it is still shared with you.</p>
              <div className="form-footer">
                <button className="secondary" onClick={close}>Keep it</button>
                <button className="danger" disabled={busy} onClick={() => act(() => api(`/workflow-installs/${dialog.data!.id}`, {}, "DELETE"), "Workflow removed")}>Remove</button>
              </div>
            </div>
          )}
          {dialog.type === "run-detail" && (
            <RunDetail
              run={dialog.data!}
              workflow={s.workflows.find((w: Data) => w.id === dialog.data!.workflowId)}
              describe={describeFor(toolIndex(s))}
              me={s.identity.user}
              canConfigure={canConfigure}
              onDone={() => void refresh()}
            />
          )}
          {dialog.type === "delete-workflow" && (
            <div className="form-body">
              <p>Delete <strong>{dialog.data!.name}</strong>? Agents lose its tool immediately. Its run history is kept.</p>
              <div className="form-footer">
                <button className="secondary" onClick={close}>Keep workflow</button>
                <button className="danger" disabled={busy} onClick={() => act(() => api(`/workflows/${dialog.data!.id}`, {}, "DELETE"), "Workflow deleted")}>Delete workflow</button>
              </div>
            </div>
          )}
          {dialog.type === "password" && (
            <form
              className="form-body"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                if (form.get("newPassword") !== form.get("confirmPassword")) {
                  setError("New passwords do not match.");
                  return;
                }
                void act(
                  () => api("/auth/password", { currentPassword: form.get("currentPassword"), newPassword: form.get("newPassword") }),
                  "Password changed. Other sessions and gateway tokens were revoked.",
                );
              }}
            >
              <Field label="Current password"><input name="currentPassword" type="password" autoComplete="current-password" required maxLength={128} /></Field>
              <Field label="New password" hint="Use 12 to 128 characters and a unique password."><input name="newPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} /></Field>
              <Field label="Confirm new password"><input name="confirmPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} /></Field>
              <p className="muted">This signs out your other devices and agents.</p>
              <FormActions busy={busy} onCancel={close} label="Change password" />
            </form>
          )}
        </Modal>
      )}
    </div>
  );
}
const oauthErrors: Record<string, string> = {
  "oauth-cancelled": "Sign-in was cancelled. The app is not connected.",
  "oauth-forbidden": "Only organization admins can connect apps.",
  "oauth-failed": "Sign-in could not be completed. Try Connect again.",
  "channel-empty": "Nothing was shared. Connect again and choose at least one Page or channel. For Instagram, choose the Page your Instagram account is linked to.",
};
const googleErrors: Record<string, string> = {
  "google-not-configured": "Google sign-in is not set up on this server yet. Use email and password.",
  "google-cancelled": "Google sign-in was cancelled.",
  "google-unverified": "Your Google account's email address is not verified.",
  "google-mismatch": "This email is linked to a different Google account.",
  "signup-closed": "No account exists for this Google account, and registration is closed.",
  "account-disabled": "This account is disabled. Contact your administrator.",
  "google-failed": "Google sign-in could not be completed. Try again.",
};
function GoogleIcon() {
  return (
    <svg viewBox="0 0 512 512" width="20" height="20" aria-hidden="true">
      <path fill="#fbbb00" d="M113.47 309.408 95.648 375.94l-65.139 1.378C11.042 341.211 0 299.9 0 256c0-42.451 10.324-82.483 28.624-117.732h.014L86.63 148.9l25.404 57.644c-5.317 15.501-8.215 32.141-8.215 49.456.002 18.792 3.406 36.797 9.651 53.408z" />
      <path fill="#518ef8" d="M507.527 208.176C510.467 223.662 512 239.655 512 256c0 18.328-1.927 36.206-5.598 53.451-12.462 58.683-45.025 109.925-90.134 146.187l-.014-.014-73.044-3.727-10.338-64.535c29.932-17.554 53.324-45.025 65.646-77.911h-136.89V208.176h245.899z" />
      <path fill="#28b446" d="m416.253 455.624.014.014C372.396 490.901 316.666 512 256 512c-97.491 0-182.252-54.491-225.491-134.681l82.961-67.91c21.619 57.698 77.278 98.771 142.53 98.771 28.047 0 54.323-7.582 76.87-20.818l83.383 68.262z" />
      <path fill="#f14336" d="m419.404 58.936-82.933 67.896C313.136 112.246 285.552 103.82 256 103.82c-66.729 0-123.429 42.957-143.965 102.724l-83.397-68.276h-.014C71.23 56.123 157.06 0 256 0c62.115 0 119.068 22.126 163.404 58.936z" />
    </svg>
  );
}
// Mirrors the v0 sign-in and registration screens (components/Auth in v0).
function EmailLogin({
  busy,
  error,
  onSubmit,
  clearError,
  notice,
  dark,
  onToggleTheme,
}: {
  busy: boolean;
  error: string;
  onSubmit: (data: Data, register: boolean) => void;
  clearError: () => void;
  notice?: string;
  dark: boolean;
  onToggleTheme: () => void;
}) {
  // The landing page's early-access form links to #signup=<email>: open on registration with it filled in.
  const [invitedEmail] = useState(() => {
    const raw = /^#signup=([^&]*)$/.exec(location.hash)?.[1];
    if (raw === undefined) return null;
    history.replaceState(null, "", location.pathname);
    try {
      return decodeURIComponent(raw).slice(0, 254);
    } catch {
      return "";
    }
  });
  const [register, setRegister] = useState(invitedEmail !== null),
    [signup, setSignup] = useState(true),
    [mismatch, setMismatch] = useState(false),
    [oauthError] = useState(() => {
      // Google sign-in reports failures by redirecting to #auth-error=<code>.
      const code = /^#auth-error=([a-z-]+)$/.exec(location.hash)?.[1];
      if (!code) return "";
      history.replaceState(null, "", location.pathname);
      return googleErrors[code] || googleErrors["google-failed"];
    });
  useEffect(() => {
    void api("/auth/config")
      .then((data) => {
        setSignup(data.signupEnabled);
        if (!data.signupEnabled) setRegister(false);
      })
      .catch(() => setSignup(false));
  }, []);
  const switchMode = () => {
    setRegister(!register);
    setMismatch(false);
    clearError();
  };
  return (
    <div className="auth">
      <main className="auth-main">
        <div className="auth-card">
          <div className="auth-brand">
            <img src="/assets/logo.svg" alt="" aria-hidden="true" />
            <span>OrbytLink</span>
          </div>
          <h1>{register ? "Create your account" : "Welcome back"}</h1>
          {notice && <p className="auth-notice">{notice}</p>}
          {(error || oauthError) && <div className="auth-error" role="alert">{error || oauthError}</div>}
          <form
            className="auth-form"
            aria-label={register ? "Registration form" : "Login form"}
            key={register ? "register" : "login"}
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              if (register && form.get("password") !== form.get("confirm_password")) {
                setMismatch(true);
                return;
              }
              setMismatch(false);
              onSubmit(
                {
                  email: form.get("email"),
                  password: form.get("password"),
                  ...(register ? { name: form.get("name") } : {}),
                },
                register,
              );
            }}
          >
            {register && <AuthInput id="name" label="Full name" autoComplete="name" minLength={2} maxLength={80} />}
            <AuthInput id="email" label="Email address" type="email" autoComplete="email" maxLength={254} defaultValue={invitedEmail || undefined} />
            <AuthInput id="password" label="Password" secret autoComplete={register ? "new-password" : "current-password"} minLength={12} maxLength={128} />
            {register && (
              <AuthInput id="confirm_password" label="Confirm password" secret autoComplete="new-password" minLength={12} maxLength={128} error={mismatch ? "Passwords do not match" : undefined} />
            )}
            <button className="auth-submit" type="submit" aria-label="Continue" disabled={busy}>
              {busy ? <LoaderCircle className="spin" size={18} /> : "Continue"}
            </button>
          </form>
          {register ? (
            <p className="auth-switch">
              Already have an account?{" "}
              <button type="button" aria-label="Login" onClick={switchMode}>Login</button>
            </p>
          ) : (
            signup && (
              <p className="auth-switch">
                Don&apos;t have an account?{" "}
                <button type="button" onClick={switchMode}>Sign up</button>
              </p>
            )
          )}
          <div className="auth-divider"><span>Or</span></div>
          <a className="auth-social" href={googleSignInUrl()} aria-label="Continue with Google">
            <GoogleIcon />
            <span>Continue with Google</span>
          </a>
        </div>
      </main>
      <button className="auth-theme" type="button" aria-label="Toggle theme" aria-keyshortcuts="Ctrl+Shift+T" onClick={onToggleTheme}>
        {dark ? <Moon size={22} /> : <Sun size={22} />}
      </button>
    </div>
  );
}
// The consent screen an agent's OAuth sign-in lands on: which workspace it may use, how it sees
// app tools, and Allow or Cancel. Either answer sends the browser back to the agent.
function AuthorizeAgent({ id, info, state: s, onDone, onSignOut }: { id: string; info: Data; state: Data; onDone: () => void; onSignOut: () => void }) {
  const workspaces: Data[] = s.workspaces?.length ? s.workspaces : [{ id: s.identity.workspace, name: s.identity.workspaceName, current: true }];
  const [workspace, setWorkspace] = useState<string>(workspaces.find((w) => w.current)?.id || workspaces[0].id),
    [toolMode, setToolMode] = useState("auto"),
    [onlyThisWorkspace, setOnlyThisWorkspace] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const answer = async (allow: boolean) => {
    setBusy(true);
    setError("");
    try {
      const { redirect } = await api(`/oauth/requests/${id}`, { allow, workspace, toolMode, onlyThisWorkspace });
      onDone();
      location.href = redirect;
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="auth">
      <main className="auth-main">
        <div className="auth-card consent-card">
          <div className="auth-brand">
            <img src="/assets/logo.svg" alt="" aria-hidden="true" />
            <span>OrbytLink</span>
          </div>
          {info.error ? (
            <>
              <h1>Sign-in expired</h1>
              <p className="consent-lead">{info.error}</p>
              <div className="consent-actions single">
                <button className="primary" onClick={onDone}>Open OrbytLink</button>
              </div>
            </>
          ) : (
            <>
              <h1>Connect {info.client}</h1>
              <p className="consent-lead">
                {info.client} wants to use the connected apps, skills and workflows in your OrbytLink workspace. It can read data and make changes in those apps when you ask it to, including sending or deleting. Your keys and passwords stay in OrbytLink and are never shown to it.
              </p>
              <p className="consent-who">
                Signed in as {s.identity.email} · <button type="button" className="text-button" onClick={onSignOut}>Not you?</button>
              </p>
              {error && <div className="auth-error" role="alert">{error}</div>}
              <div className="consent-fields">
                {workspaces.length > 1 && (
                  <Field label="Default workspace" hint={onlyThisWorkspace ? `${info.client} can only use this workspace.` : `${info.client} works here unless you name another of your workspaces.`}>
                    <select value={workspace} onChange={(e) => setWorkspace(e.target.value)} disabled={busy}>
                      {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                    </select>
                  </Field>
                )}
                {workspaces.length > 1 && (
                  <label className="check-row">
                    <input type="checkbox" checked={onlyThisWorkspace} onChange={(e) => setOnlyThisWorkspace(e.target.checked)} disabled={busy} />
                    <span>Only this workspace<small>Leave it off to let {info.client} reach all {workspaces.length} of your workspaces.</small></span>
                  </label>
                )}
                <Field label="App tools" hint={toolModeHint}>
                  <select value={toolMode} onChange={(e) => setToolMode(e.target.value)} disabled={busy}>
                    {toolModes.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                  </select>
                </Field>
              </div>
              <div className="info-row">
                <LockKeyhole size={16} />
                <p>Only allow this if you started it from {info.client}. You’ll return to <strong>{info.destination}</strong>. Disconnect {info.client} any time from Connect agents.</p>
              </div>
              <div className="consent-actions">
                <button className="secondary" disabled={busy} onClick={() => void answer(false)}>Cancel</button>
                <button className="primary" disabled={busy} onClick={() => void answer(true)}>
                  {busy ? <LoaderCircle className="spin" size={16} /> : "Allow"}
                </button>
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
function AuthInput({
  id,
  label,
  secret = false,
  type = "text",
  error,
  ...props
}: {
  id: string;
  label: string;
  secret?: boolean;
  type?: string;
  error?: string;
  autoComplete?: string;
  minLength?: number;
  maxLength?: number;
  defaultValue?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="auth-field">
      <div className="auth-control">
        <input
          id={id}
          name={id}
          type={secret && !visible ? "password" : secret ? "text" : type}
          placeholder=" "
          required
          aria-label={label}
          aria-invalid={!!error}
          className={secret ? "with-toggle" : ""}
          {...props}
        />
        <label htmlFor={id}>{label}</label>
        {secret && (
          <button type="button" className="auth-reveal" aria-label={visible ? "Hide password" : "Show password"} onClick={() => setVisible(!visible)}>
            {visible ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        )}
      </div>
      {error && <span className="auth-field-error" role="alert">{error}</span>}
    </div>
  );
}
export function OrbitLogo() {
  return (
    <img
      className="product-logo"
      src="/assets/logo.svg"
      alt=""
      aria-hidden="true"
      width="28"
      height="28"
    />
  );
}

// The app's own mark on a white tile (readable in both themes); a coloured monogram when
// there is no mark; the generic link/API glyph for connections that are not in the catalog.
// An app's own mark on a white tile (readable in both themes), or a coloured monogram.
// Near-black marks get a class that turns them white in dark mode, where their tile is not white.
// Only neutral black/grey marks: dark brand colours (navy, purple, teal) keep their colour.
const inkClass = (hex: string) => {
  const c = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [r, g, b] = c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return Math.max(...c) - Math.min(...c) < 32 && 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.06 ? "logo-ink" : undefined;
};
// Logo files drawn in a single near-black colour; inverted to white in dark mode.
const inkFiles = new Set(["html-css-to-image", "lusha", "openalex", "parallel", "strale"]);
function BrandTile({ id, name }: { id: string; name: string }) {
  const brand = brands[id];
  if (!brand && logoFiles[id])
    return (
      <div className="app-icon logo" title={name}>
        <img className={inkFiles.has(id) ? "logo-ink" : undefined} src={logoFiles[id]} width="22" height="22" alt={`${name} logo`} />
      </div>
    );
  if (brand)
    return (
      <div className="app-icon logo" title={name}>
        <svg viewBox="0 0 24 24" width="22" height="22" role="img" aria-label={`${name} logo`}>
          <path className={inkClass(brand.hex)} fill={`#${brand.hex}`} d={brand.path} />
        </svg>
      </div>
    );
  return (
    <div className="app-icon logo mono" style={{ background: `#${monograms[id] || "18181B"}` }} title={name} aria-label={`${name} logo`}>
      {name.slice(0, 1)}
    </div>
  );
}
function ListedTile({ app }: { app: ListedApp }) {
  if (app.logo)
    return (
      <div className="app-icon logo" title={app.name}>
        <svg viewBox="0 0 24 24" width="22" height="22" role="img" aria-label={`${app.name} logo`}>
          <path className={inkClass(app.logo.hex)} fill={`#${app.logo.hex}`} d={app.logo.path} />
        </svg>
      </div>
    );
  return <BrandTile id={app.id} name={app.name} />;
}
// Catalog apps get their brand tile; other connections keep the generic link/API glyph.
function AppLogo({ preset, kind, logo, name }: { preset?: Preset; kind?: string; logo?: string | null; name?: string }) {
  if (preset && (brands[preset.id] || logoFiles[preset.id] || monograms[preset.id])) return <BrandTile id={preset.id} name={preset.name} />;
  // Any other MCP shows the mark fetched from its own site when it was saved.
  if (logo) return <div className="app-icon logo" title={name}><img src={logo} alt={`${name ?? "App"} logo`} width={22} height={22} /></div>;
  return <div className="app-icon"><ConnectionIcon kind={kind} /></div>;
}
const presetFor = (c: Data) => catalog.find((p) => p.endpoint && p.endpoint === c.endpoint);
function ConnectionIcon({ kind }: any) {
  return kind === "api" ? <Code2 size={18} /> : <Link2 size={18} />;
}
function connectorType(c: Data) {
  const label: Data = { mcp: "MCP server", api: "HTTP API" };
  if (c.kind !== "auto") return label[c.kind] || "Connector";
  return c.protocol
    ? `Auto-detected · ${label[c.protocol]}`
    : "Auto-detect · MCP or HTTP API";
}

export function Toolbar({
  search,
  setSearch,
  placeholder,
  count,
  control,
}: {
  search: string;
  setSearch: (v: string) => void;
  placeholder: string;
  count: string;
  control?: ReactNode;
}) {
  return (
    <div className="toolbar">
      <div className="toolbar-search-controls">
        <div className="search-box">
          <Search size={16} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={placeholder}
            aria-label={placeholder}
          />
        </div>
        {control}
      </div>
      <span>{count}</span>
    </div>
  );
}
function FormActions({
  busy,
  onCancel,
  label = "Save changes",
}: {
  busy: boolean;
  onCancel: () => void;
  label?: string;
}) {
  return (
    <div className="form-footer">
      <button type="button" className="secondary" onClick={onCancel}>
        Cancel
      </button>
      <button className="primary" disabled={busy}>
        {busy ? (
          <LoaderCircle size={15} className="spin" />
        ) : (
          <Check size={15} />
        )}{" "}
        {label}
      </button>
    </div>
  );
}
const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"];
function presetDraft(p: Preset): Data {
  return {
    _preset: p,
    name: p.name,
    description: p.description,
    kind: "mcp",
    endpoint: p.endpoint,
    auth: p.auth,
    authHeader: p.authHeader,
    oauth: p.oauth && {
      mode: p.oauth.mode,
      clientId: "",
      authorizationUrl: p.oauth.authorizationUrl || "",
      tokenUrl: p.oauth.tokenUrl || "",
      scopes: p.oauth.scopes || [],
      scopeParam: p.oauth.scopeParam || "scope",
      tokenAuth: p.oauth.tokenAuth || "body",
      authParams: p.oauth.authParams || {},
    },
  };
}
const SOON = "Coming soon";
type CatalogView = "mcp" | "api" | "models" | "scraper" | "instant";
const viewHash: Record<CatalogView, string> = { mcp: "#catalog", api: "#apis", models: "#ai-models", scraper: "#scraper", instant: "#instant" };
const instantPrice = (v: number | null) => (v === null ? "Varies" : v === 0 ? "Free" : v < 0.01 ? `$${v.toPrecision(2)}` : `$${v.toFixed(v < 1 ? 3 : 2)}`);
// Instant tools: ready data APIs with no account to connect, paid per call from the workspace's credit.
function InstantView({ state: s, search, setSearch, segment, setSegment }: any) {
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState("");
  const [open, setOpen] = useState<Data | null>(null);
  const [openQ, setOpenQ] = useState("");
  useEffect(() => {
    let live = true;
    api("/instant").then((d) => live && setData(d), (e) => live && setFailed((e as Error).message));
    return () => {
      live = false;
    };
  }, []);
  const show = async (slug: string) => {
    setOpenQ("");
    try {
      setOpen(await api(`/instant/${slug}`));
    } catch (e) {
      setFailed((e as Error).message);
    }
  };
  if (open) {
    const q = openQ.toLowerCase();
    const tools: Data[] = open.tools.filter((t: Data) => `${t.name} ${t.id} ${t.provider} ${t.summary} ${t.job}`.toLowerCase().includes(q));
    return (
      <>
        <Toolbar search={openQ} setSearch={setOpenQ} placeholder={`Search ${open.platform.label}…`} count={`${tools.length} tools`} control={<button type="button" className="secondary" onClick={() => setOpen(null)}>All groups</button>} />
        <section className="panel">
          <div className="section-heading"><h2>{open.platform.label}</h2><span className="count">Price per call · USD</span></div>
          {open.platform.summary && <p className="muted browser-note">{open.platform.summary}</p>}
          <div className="table-scroll">
            <table>
              <thead><tr><th>Tool</th><th>Provider</th><th>Price</th><th>Works</th></tr></thead>
              <tbody>
                {tools.slice(0, 300).map((t: Data) => (
                  <tr key={t.id}>
                    <td><strong>{t.name}</strong><small><code>{t.id}</code>{t.summary ? ` · ${t.summary.slice(0, 140)}` : ""}</small></td>
                    <td className="muted">{t.provider}</td>
                    <td className="model-price">{instantPrice(t.price.usd)}{t.price.type === "per_result" && <small>per {t.price.per > 1 ? `${t.price.per} ` : ""}{t.price.unit}</small>}{t.price.type === "per_success" && <small>only when found</small>}</td>
                    <td className="muted">{t.reliability ? `${Math.round(t.reliability.okRate * 100)}%` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {tools.length > 300 && <small className="muted">Showing 300 of {tools.length}. Search to narrow it down.</small>}
          </div>
        </section>
      </>
    );
  }
  const groups: Data[] = data?.platforms || [];
  const categories = [...new Set(groups.map((g) => g.category))].sort();
  const q = search.toLowerCase();
  const shown = groups.filter((g) => (segment === "All" || g.category === segment) && `${g.label} ${g.summary} ${g.category}`.toLowerCase().includes(q));
  const total = groups.reduce((n, g) => n + g.tools, 0);
  return (
    <>
      <Toolbar
        search={search}
        setSearch={setSearch}
        placeholder="Search instant tools…"
        count={data ? `${total.toLocaleString()} tools` : ""}
        control={(
          <div className="catalog-select-wrap">
            <label className="sr-only" htmlFor="instant-category">Filter by kind</label>
            <select id="instant-category" value={segment} onChange={(event) => setSegment(event.target.value)}>
              <option value="All">All kinds</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <ChevronDown size={16} />
          </div>
        )}
      />
      <div className="info-row">
        <Zap size={17} />
        <p>Ready to use, nothing to connect. Paid from your credit; failed calls are free.{s.instant?.configured ? "" : " Not available yet."}</p>
      </div>
      <section className="panel">
        <div className="section-heading"><h2>Instant tools</h2>{data?.syncedAt && <span className="count">Updated {new Date(data.syncedAt).toLocaleDateString()}</span>}</div>
        {failed ? (
          <Empty icon={LayoutGrid} title="Instant tools could not be loaded">{failed}</Empty>
        ) : !data ? (
          <p className="muted models-loading"><LoaderCircle size={15} className="spin" /> Loading tools…</p>
        ) : !groups.length ? (
          <Empty icon={LayoutGrid} title="The tool list is being prepared">Check back in a few minutes.</Empty>
        ) : shown.length ? (
          <div className="table-scroll">
            <table>
              <thead><tr><th>Group</th><th>Kind</th><th>Tools</th><th>From</th></tr></thead>
              <tbody>
                {shown.map((g) => (
                  <tr key={g.slug}>
                    <td><button type="button" className="model-open" onClick={() => void show(g.slug)} aria-label={`Open ${g.label}`}>{g.label}</button><small>{g.summary}</small></td>
                    <td className="muted">{g.category}</td>
                    <td className="muted">{g.tools}{g.providers > 1 ? ` · ${g.providers} providers` : ""}</td>
                    <td className="model-price">{instantPrice(g.priceFrom)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={LayoutGrid} title="Nothing matches">Try another word or kind.</Empty>
        )}
      </section>
    </>
  );
}
// The scraper that comes with OrbytLink: nothing to connect, so this is its status page.
function ScraperView({ state: s }: any) {
  const stealth = !!s.scraper?.stealth;
  const u: Data = s.scraper?.usage || { pages: 0, stealth: 0, maps: 0, limits: { pages: 0, stealth: 0, maps: 0 } };
  const n = (v: number) => v.toLocaleString();
  return (
    <section className="panel">
      <div className="section-heading">
        <h2>Scraper</h2>
        <span className="count">{stealth ? "On" : "Plain reads only"}</span>
      </div>
      <p className="muted browser-note">Agents can read public web pages and the contact details on them{stealth ? ", and search Google Maps for businesses" : ""}. Nothing to connect.</p>
      <div className="table-scroll">
        <table>
          <thead><tr><th>Today</th><th>Used</th><th>Daily allowance</th></tr></thead>
          <tbody>
            <tr><td>Pages read</td><td>{n(u.pages)}</td><td>{n(u.limits.pages)}</td></tr>
            <tr><td>Pages that needed the browser</td><td>{stealth ? n(u.stealth) : "—"}</td><td>{stealth ? n(u.limits.stealth) : "Not available"}</td></tr>
            <tr><td>Google Maps searches</td><td>{stealth ? n(u.maps) : "—"}</td><td>{stealth ? n(u.limits.maps) : "Not available"}</td></tr>
          </tbody>
        </table>
      </div>
      <p className="muted browser-note">Free. Resets daily at midnight UTC.</p>
    </section>
  );
}
// Social accounts, connected by signing in on the platform (the operator registers the app once).
const startChannel = async (provider: string): Promise<string> => (await api(`/channels/${provider}/start`, {})).url;
const socialLogo: Record<string, string> = { linkedin: "linkedin", "linkedin-page": "linkedin", facebook: "facebook", instagram: "instagram", threads: "threads", youtube: "youtube", "google-search-console": "google-search-console", "google-analytics": "google-analytics-ga4", gmail: "gmail", tiktok: "tiktok", reddit: "reddit", pinterest: "pinterest", x: "x-twitter", hubspot: "api-hubspot" };
function SocialLogo({ id, name }: { id: string; name: string }) {
  const logo = brands[socialLogo[id]] || moreApps.find((a) => a.id === socialLogo[id])?.logo;
  if (!logo) return <BrandTile id={`social-${id}`} name={name} />;
  return (
    <div className="app-icon logo" title={name}>
      <svg viewBox="0 0 24 24" width="22" height="22" role="img" aria-label={`${name} logo`}><path className={inkClass(logo.hex)} fill={`#${logo.hex}`} d={logo.path} /></svg>
    </div>
  );
}
// Sign-ins that are one platform show as one card; its popup offers the choices.
const socialGroups: Record<string, { name: string; options: Record<string, string> }> = {
  linkedin: { name: "LinkedIn", options: { linkedin: "Personal profile", "linkedin-page": "Company page" } },
};
const socialGroupOf = (id: string) => Object.keys(socialGroups).find((g) => id in socialGroups[g].options);
// Sign-in platforms that aren't social networks get their own section in Catalog → APIs.
const channelSection: Record<string, string> = { "google-analytics": "Analytics", "google-search-console": "Analytics", gmail: "Email", hubspot: "CRM", salesforce: "CRM" };
const channelSections = ["Social", "Analytics", "Email", "CRM"];
const sectionOf = (id: string) => channelSection[id] || "Social";
// The sign-in platforms in Catalog → APIs: just logo and name; clicking opens a small popup with the rest.
function SocialView({ channels, canConfigure, heading, title = "Social" }: { channels: Data[]; canConfigure: boolean; heading: boolean; title?: string }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [open, setOpen] = useState("");
  const connect = async (id: string) => {
    setBusy(id);
    setError("");
    try {
      location.href = await startChannel(id);
    } catch (e) {
      setError((e as Error).message);
      setBusy("");
    }
  };
  type Card = { group: string; name: string; members: Data[] };
  const cards: Card[] = [];
  for (const c of channels) {
    const g = socialGroupOf(c.id);
    const card = g && cards.find((x) => x.group === g);
    if (card) card.members.push(c);
    else cards.push({ group: g || c.id, name: g ? socialGroups[g].name : c.name, members: [c] });
  }
  const card = cards.find((c) => c.group === open);
  const close = () => {
    setOpen("");
    setError("");
  };
  return (
    <section className="catalog-segment" aria-label={title}>
      {heading && <h2>{title}</h2>}
      <div className="catalog-grid">
        {cards.map((c) => (
          <button type="button" className="catalog-card" key={c.group} aria-label={c.name} onClick={() => setOpen(c.group)}>
            <SocialLogo id={c.members[0].id} name={c.name} />
            <span className="catalog-body">
              <span className="catalog-name">{c.name}</span>
            </span>
          </button>
        ))}
      </div>
      {card && (
        <Modal title={card.name} onClose={close}>
          <div className="form-body social-popup">
            {error && <div className="error">{error}</div>}
            {card.members.map((c: Data) => {
              const label = socialGroups[card.group]?.options[c.id];
              return (
                <div className="social-option" key={c.id}>
                  <div>
                    {label && <strong>{label}</strong>}
                    <p>{c.note}</p>
                    {c.accounts > 0 && <small>{c.accounts} connected</small>}
                  </div>
                  {!c.configured ? (
                    <small className="muted">Not available yet</small>
                  ) : !canConfigure ? (
                    <small className="muted">Only admins can connect</small>
                  ) : (
                    <button type="button" className="primary" disabled={!!busy} onClick={() => connect(c.id)}>
                      {busy === c.id ? "Opening…" : c.accounts ? "Add another" : "Connect"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </Modal>
      )}
    </section>
  );
}
// The person's own Chrome profiles, paired through the extension. Agents use these first (their real
// logins), then fall back to the server's browser below.
function YourBrowsers({ state: s, onRefresh }: any) {
  const devices: Data[] = s.browser?.devices || [];
  const [pairing, setPairing] = useState<{ code: string; expiresAt: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // While a code is showing, look for the new browser so the box closes by itself once it pairs.
  useEffect(() => {
    if (!pairing) return;
    const t = setInterval(onRefresh, 3000);
    return () => clearInterval(t);
  }, [pairing, onRefresh]);
  useEffect(() => {
    if (pairing && devices.some((d) => Date.parse(d.createdAt) >= Date.parse(pairing.expiresAt) - 10 * 60_000)) setPairing(null);
  }, [devices, pairing]);
  const start = async () => {
    setBusy(true);
    setError("");
    try {
      setPairing(await api("/devices/pair", {}));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (d: Data) => {
    setError("");
    try {
      await api(`/devices/${d.id}`, undefined, "DELETE");
      onRefresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section className="panel">
      <div className="section-heading">
        <h2>Your browsers</h2>
        <button className="secondary compact" disabled={busy} onClick={start}><Plus size={15} /> Add my browser</button>
      </div>
      <p className="muted browser-note">Agents work in your own Chrome first, with the sites you’re already signed in to, and fall back to the server’s browser when yours is closed. You approve every site, and nothing new is bought, sent or deleted without asking.</p>
      {error && <p className="auth-field-error browser-note" role="alert">{error}</p>}
      {pairing && (
        <div className="browser-note">
          <ol className="muted">
            <li><a href="/orbytlink-extension.zip" download>Download the extension</a> and unzip it.</li>
            <li>In Chrome open <code>chrome://extensions</code>, turn on Developer mode, choose Load unpacked and pick the folder. Do this in each Chrome profile you want to use.</li>
            <li>Click the OrbytLink icon and type this code (good for 10 minutes): <strong><code>{pairing.code}</code></strong></li>
          </ol>
        </div>
      )}
      {devices.length > 0 ? (
        <div className="table-scroll">
          <table>
            <thead><tr><th>Profile</th><th>Status</th><th>Last seen</th><th><span className="sr-only">Remove</span></th></tr></thead>
            <tbody>
              {devices.map((d) => (
                <tr key={d.id}>
                  <td>{d.label}{d.privateWindow ? <small> · private window</small> : null}</td>
                  <td><span className={`status ${d.online ? "good" : ""}`}><i />{d.online ? "Online" : "Offline"}</span></td>
                  <td>{d.lastSeen ? new Date(d.lastSeen).toLocaleString() : "Not yet"}</td>
                  <td><button className="icon-button" aria-label={`Remove ${d.label}`} onClick={() => remove(d)}><Trash2 size={15} /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        !pairing && <p className="muted browser-note">No browser added yet. Agents use the server’s browser, which opens public pages only.</p>
      )}
    </section>
  );
}
// A real browser for tasks with no API or MCP server. It is a tool, not a connection, so this is its status page.
function BrowserView({ state: s }: any) {
  const on = !!s.browser?.configured;
  // About one page action: the browser's own fee plus one decision by the first decision model.
  const per = ((s.browser?.microPerStep || 0) + (s.browser?.microPerDecision || 0)) / 1_000_000;
  return (
    <section className="panel">
      <div className="section-heading">
        <h2>Server browser</h2>
        <span className="count">{on ? "On" : "Not switched on"}</span>
      </div>
      <p className="muted browser-note">For tasks with no app to connect: reading a page, checking a price, filling a form.</p>
      {on ? (
        <div className="table-scroll">
          <table>
            <tbody>
              <tr><td>Price</td><td>Your own browser: about ${(( s.browser?.microPerDecision || 0) / 1_000_000).toFixed(4)} per page action (the decision only). The server’s browser: about ${per.toFixed(4)}. Charged from your AI credit.</td></tr>
              {s.browser.models?.length > 0 && <tr><td>Decision model</td><td>{s.browser.models.map((m: Data) => m.name).join(", then ")}</td></tr>}
              <tr><td>Limits</td><td>Up to {s.browser.maxSteps} actions per run. The server’s browser opens public pages only; your own browser can use sites you’re signed in to.</td></tr>
              <tr><td>Credit</td><td>${((s.ai?.balance || 0) / 1_000_000).toFixed(2)} available</td></tr>
            </tbody>
          </table>
        </div>
      ) : (
        <Empty icon={LayoutGrid} title="The browser isn’t available yet">Check back later.</Empty>
      )}
    </section>
  );
}
// Views of the catalog: MCP servers (with apps coming soon), APIs, and AI models with their prices.
function CatalogPage({ state: s, canConfigure, search, setSearch, onConnect, onApi, onModel, onRefresh, initialView = "mcp" }: any) {
  const [view, setView] = useState<CatalogView>(initialView);
  const [segment, setSegment] = useState("All");
  const q = search.toLowerCase();
  const switchView = (v: CatalogView) => {
    setView(v);
    setSegment("All");
    history.replaceState(null, "", viewHash[v]);
  };
  const viewSwitch = (
    <div className="segmented catalog-view" role="radiogroup" aria-label="Catalog">
      {([["mcp", "MCP servers"], ["api", "APIs"], ["models", "AI models"], ["instant", "Instant"], ["scraper", "Scraper"]] as const).map(([v, label]) => (
        <button type="button" role="radio" aria-checked={view === v} className={view === v ? "active" : ""} key={v} onClick={() => switchView(v)}>{label}</button>
      ))}
    </div>
  );
  if (view === "instant")
    return (
      <>
        {viewSwitch}
        <InstantView state={s} search={search} setSearch={setSearch} segment={segment} setSegment={setSegment} />
      </>
    );
  if (view === "scraper")
    return (
      <>
        {viewSwitch}
        <ScraperView state={s} />
        <YourBrowsers state={s} onRefresh={onRefresh} />
        <BrowserView state={s} />
      </>
    );
  if (view === "models")
    return (
      <>
        {viewSwitch}
        <ModelsView search={search} setSearch={setSearch} segment={segment} setSegment={setSegment} onOpen={onModel} />
      </>
    );
  if (view === "api") {
    const apisShown = apiPresets.filter((p) => (segment === "All" || p.category === segment) && `${p.name} ${p.description} ${p.category}`.toLowerCase().includes(q));
    const added = (p: ApiPreset) => s.apis.some((a: Data) => presetForApi(a)?.id === p.id);
    const channelsShown: Data[] = (s.channels || []).filter((c: Data) => (segment === "All" || segment === sectionOf(c.id)) && `${c.name} ${sectionOf(c.id)} ${c.note}`.toLowerCase().includes(q));
    return (
      <>
        {viewSwitch}
        <Toolbar
          search={search}
          setSearch={setSearch}
          placeholder="Search APIs…"
          count={`${apisShown.length + channelsShown.length} APIs`}
          control={(
            <div className="catalog-select-wrap">
              <label className="sr-only" htmlFor="api-category">Filter APIs by category</label>
              <select id="api-category" value={segment} onChange={(event) => setSegment(event.target.value)}>
                <option value="All">All APIs</option>
                {channelSections.map((c) => <option key={c} value={c}>{c}</option>)}
                {apiCategories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <ChevronDown size={16} />
            </div>
          )}
        />
        {channelSections.map((name) => {
          const shown = channelsShown.filter((c) => sectionOf(c.id) === name);
          return shown.length > 0 && <SocialView key={name} channels={shown} canConfigure={canConfigure} heading={segment === "All"} title={name} />;
        })}
        {apiCategories.map((cat) => {
          const items = apisShown.filter((p) => p.category === cat);
          if (!items.length) return null;
          return (
            <section className="catalog-segment" key={cat} aria-label={cat}>
              {segment === "All" && <h2>{cat}</h2>}
              <div className="catalog-grid">
                {items.map((p) => {
                  const on = added(p);
                  return (
                    <button
                      type="button"
                      className="catalog-card"
                      key={p.id}
                      aria-label={on ? `Open ${p.name}` : `Connect ${p.name}`}
                      title={!on && !canConfigure ? "Only admins can add APIs" : undefined}
                      disabled={!on && !canConfigure}
                      onClick={() => (on ? (location.hash = "#connections") : onApi(p))}
                    >
                      <BrandTile id={`api-${p.id}`} name={p.name} />
                      <span className="catalog-body"><span className="catalog-name">{p.name}</span></span>
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
        {!apisShown.length && !channelsShown.length && <section className="panel"><Empty icon={LayoutGrid} title="No APIs found">Try another search, or add any HTTPS API yourself from Connections.</Empty></section>}
      </>
    );
  }
  const listed = catalog.filter((p) => !p.hidden);
  const shown = listed.filter(
    (p) => (segment === "All" || p.segment === segment) && `${p.name} ${p.description} ${p.segment}`.toLowerCase().includes(q),
  );
  const present = segments.filter((seg) => listed.some((p) => p.segment === seg));
  // Apps we know about but cannot connect yet. Shown last, never as a connect action.
  const soon = segment === "All" || segment === SOON ? moreApps.filter((a) => !Object.values(socialLogo).includes(a.id || "") && `${a.name} ${a.segment}`.toLowerCase().includes(q)) : [];
  const soonGroups = [...new Set(soon.map((a) => a.segment))].sort();
  const existing = (p: Preset) => (p.endpoint ? s.connections.find((c: Data) => c.endpoint === p.endpoint) : undefined);
  return (
    <>
      {viewSwitch}
      <Toolbar
        search={search}
        setSearch={setSearch}
        placeholder="Search apps…"
        count={`${(segment === SOON ? 0 : shown.length) + soon.length} apps`}
        control={(
          <div className="catalog-select-wrap">
            <label className="sr-only" htmlFor="catalog-category">Filter apps by category</label>
            <select id="catalog-category" value={segment} onChange={(event) => setSegment(event.target.value)}>
              <option value="All">All apps</option>
              {present.map((seg) => <option key={seg} value={seg}>{seg}</option>)}
              <option value={SOON}>{SOON}</option>
            </select>
            <ChevronDown size={16} />
          </div>
        )}
      />
      {present.map((seg) => {
        const items = segment === SOON ? [] : shown.filter((p) => p.segment === seg);
        if (!items.length) return null;
        return (
          <section className="catalog-segment" key={seg} aria-label={seg}>
            {segment === "All" && <h2>{seg}</h2>}
            <div className="catalog-grid">
              {items.map((p) => {
                const added = existing(p),
                  on = !!added;
                // The whole card is the action: connect it, or open it if it is already connected.
                return (
                  <button
                    type="button"
                    className="catalog-card"
                    key={p.id}
                    aria-label={on ? `Open ${p.name}` : `Connect ${p.name}`}
                    title={!on && !canConfigure ? "Only admins can connect apps" : undefined}
                    disabled={!on && !canConfigure}
                    onClick={() => (on ? (location.hash = "#connections") : onConnect(p))}
                  >
                    <AppLogo preset={p} kind="mcp" />
                    <span className="catalog-body">
                      <span className="catalog-name">
                        {p.name}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
      {soonGroups.length > 0 && (
        <section className="catalog-segment" aria-label={SOON}>
          <h2>{SOON} · not connectable yet</h2>
          <p className="catalog-note">Not verified yet. You can still add them as a custom connection.</p>
          <div className="catalog-grid">
            {soon.map((a) => (
              <div className="catalog-card soon" key={a.id} aria-label={`${a.name}, coming soon`}>
                <ListedTile app={a} />
                <span className="catalog-body">
                  <span className="catalog-name">{a.name}</span>
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
      {!shown.length && !soon.length && <section className="panel"><Empty icon={LayoutGrid} title="No apps found">Try another search, or add any MCP server or API yourself from Connections.</Empty></section>}
    </>
  );
}
// AI models and their prices, from the server's model catalog (a database the operator keeps).
// The list is fetched only when this view opens.
const modelPrice = (r: [string, string] | null, from?: boolean) =>
  r ? <><span>{from ? "From " : ""}${Number(r[0]).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}</span><small>/ {r[1]}</small></> : <span className="muted">—</span>;
function ModelsView({ search, setSearch, segment, setSegment, onOpen }: any) {
  const [data, setData] = useState<{ updatedAt: string; models: ModelRow[] } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    api("/models").then((m) => live && setData(m), () => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);
  const q = search.toLowerCase();
  const models = data?.models || [];
  const categories = [...new Set(models.map((m) => m.category))];
  const shown = models.filter((m) => (segment === "All" || m.category === segment) && `${m.name} ${m.provider} ${m.id} ${m.category}`.toLowerCase().includes(q));
  return (
    <>
      <Toolbar
        search={search}
        setSearch={setSearch}
        placeholder="Search models…"
        count={data ? `${shown.length} models` : ""}
        control={(
          <div className="catalog-select-wrap">
            <label className="sr-only" htmlFor="model-category">Filter models by type</label>
            <select id="model-category" value={segment} onChange={(event) => setSegment(event.target.value)}>
              <option value="All">All models</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <ChevronDown size={16} />
          </div>
        )}
      />
      <section className="panel">
        <div className="section-heading">
          <h2>AI models</h2>
          {data && <span className="count">Prices in USD · as of {data.updatedAt}</span>}
        </div>
        {failed ? (
          <Empty icon={LayoutGrid} title="Models could not be loaded">Reload the page to try again.</Empty>
        ) : !data ? (
          <p className="muted models-loading"><LoaderCircle size={15} className="spin" /> Loading models…</p>
        ) : shown.length ? (
          <div className="table-scroll">
            <table className="models-table">
              <thead><tr><th>Model</th><th>Type</th><th>Context</th><th>Input</th><th>Output</th></tr></thead>
              <tbody>
                {shown.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <button type="button" className="model-open" onClick={() => onOpen(m)} aria-label={`Open ${m.name}`}>{m.name}</button>
                      <small><code>{m.id}</code>{m.task ? ` · agents: task "${m.task}"` : m.decision ? " · decision model" : callable(m) ? "" : " · price list only"}</small>
                    </td>
                    <td className="muted">{m.category}</td>
                    <td className="muted">{m.context ? `${m.context.toLocaleString("en-US")} tokens` : "—"}</td>
                    <td className="model-price">{modelPrice(m.input, m.from)}</td>
                    <td className="model-price">{modelPrice(m.output, m.from)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={LayoutGrid} title="No models found">Try another search or type.</Empty>
        )}
      </section>
    </>
  );
}
function ConnectionForm({ data: d, busy, onSave, onCancel, onOAuth, redirectUri, copy }: any) {
  const [kind, setKind] = useState(d?.kind || "auto"),
    [auth, setAuth] = useState(d?.auth || "none"),
    [operations, setOperations] = useState<Data[]>(d?.operations || []),
    [oauthMode, setOauthMode] = useState<string>(d?.oauth?.mode || "discover"),
    [error, setError] = useState("");
  const preset: Preset | undefined = d?._preset;
  const authParamText = Object.entries(d?.oauth?.authParams || {}).map(([k, v]) => `${k}=${v}`).join("\n");
  const headerText = Object.entries(d?.headers || {})
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
  const setOperation = (i: number, key: string, value: string) =>
    setOperations(
      operations.map((o, n) => (n === i ? { ...o, [key]: value } : o)),
    );
  return (
    <form
      className="form-body"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const headers: Data = {};
        for (const line of String(f.get("headers") || "").split("\n")) {
          if (!line.trim()) continue;
          const at = line.indexOf(":");
          if (at < 1) {
            setError(`Write each header as "Name: value" (${line.trim()})`);
            return;
          }
          headers[line.slice(0, at).trim()] = line.slice(at + 1).trim();
        }
        const authParams: Data = {};
        for (const line of String(f.get("authParams") || "").split("\n")) {
          if (!line.trim()) continue;
          const at = line.indexOf("=");
          if (at < 1) {
            setError(`Write each OAuth parameter as "name=value" (${line.trim()})`);
            return;
          }
          authParams[line.slice(0, at).trim()] = line.slice(at + 1).trim();
        }
        setError("");
        onSave({
          ...(auth === "oauth"
            ? {
                oauth: {
                  mode: oauthMode,
                  clientId: String(f.get("clientId") || "").trim(),
                  authorizationUrl: oauthMode === "manual" ? String(f.get("authorizationUrl") || "").trim() : "",
                  tokenUrl: oauthMode === "manual" ? String(f.get("tokenUrl") || "").trim() : "",
                  scopes: String(f.get("scopes") || "").split(/\s+/).filter(Boolean),
                  scopeParam: f.get("scopeParam") || "scope",
                  tokenAuth: f.get("tokenAuth") || "body",
                  authParams,
                },
                clientSecret: f.get("clientSecret") || undefined,
              }
            : {}),
          name: f.get("name"),
          description: f.get("description") || "",
          kind,
          endpoint: f.get("endpoint"),
          auth,
          authHeader: f.get("authHeader") || "X-API-Key",
          headers,
          operations: kind === "mcp" ? [] : operations,
          secret: f.get("secret") || undefined,
          enabled: f.get("enabled") === "on",
        });
      }}
    >
      {!preset && !d?.id && (
        <div className="info-row">
          <LayoutGrid size={17} />
          <p>Adding a custom connection. You can also <a className="text-button" href="#catalog" onClick={onCancel}>explore the catalog</a> for ready-made apps.</p>
        </div>
      )}
      {preset && (
        <div className="preset-notes">
          <div className="info-row">
            <LockKeyhole size={17} />
            <div>{preset.notes.map((n) => <p key={n}>{n}</p>)}</div>
          </div>
          <a className="text-button" href={preset.docs} target="_blank" rel="noopener noreferrer">Provider documentation <ArrowUpRight size={13} /></a>
        </div>
      )}
      <div className="form-grid">
        <Field label="Connection name">
          <input
            autoFocus
            name="name"
            defaultValue={d?.name || ""}
            required
            minLength={2}
            maxLength={80}
            placeholder="e.g. GitHub, CRM, internal API"
          />
        </Field>
        <Field label="What it’s for" hint="Optional. Shown next to its tools in Claude.">
          <input
            name="description"
            defaultValue={d?.description || ""}
            maxLength={300}
            placeholder="e.g. Finds companies and contacts"
          />
        </Field>
      </div>
      {/* Chosen as an MCP server from Add connection: the type is already decided. */}
      {!(d?.kind === "mcp" && !d?.id && !preset) && <div className="field">
        <span>Connection type</span>
        <div className="segmented" role="radiogroup" aria-label="Connection type">
          {[
            ["auto", "Auto-detect"],
            ["mcp", "MCP server"],
            ["api", "HTTP API"],
          ].map(([value, label]) => (
            <button
              type="button"
              role="radio"
              aria-checked={kind === value}
              className={kind === value ? "active" : ""}
              key={value}
              onClick={() => setKind(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <small>
          {kind === "auto"
            ? "MCP or plain HTTP is detected when you test."
            : kind === "mcp"
              ? "Tools are discovered from the server when you test."
              : "Name the API calls you want to expose below; each becomes a tool in Claude."}
        </small>
      </div>}
      <Field
        label="Endpoint"
        hint="Its HTTPS base URL, without keys."
      >
        <input
          name="endpoint"
          type="url"
          defaultValue={d?.endpoint || ""}
          placeholder={
            kind === "api"
              ? "https://api.your-service.example/v1"
              : "https://your-server.example/mcp"
          }
        />
      </Field>
      <div className="form-grid">
        <Field label="Authentication">
          <select value={auth} onChange={(e) => setAuth(e.target.value)}>
            <option value="none">No authentication</option>
            <option value="bearer">Bearer token</option>
            <option value="api-key">API key in a header</option>
            <option value="basic">Basic auth · user:password</option>
            <option value="oauth">OAuth sign-in</option>
          </select>
        </Field>
        {auth === "api-key" && (
          <Field label="Header name">
            <input
              name="authHeader"
              defaultValue={d?.authHeader || "X-API-Key"}
              pattern="[A-Za-z0-9!#$%&'*+.^_`|~\-]{1,64}"
              required
            />
          </Field>
        )}
      </div>
      {auth === "oauth" && (
        <div className="oauth-box">
          {d?.id && (
            <div className="info-row">
              <LockKeyhole size={17} />
              <p>{d.oauthState?.connected ? "Signed in. The gateway keeps encrypted tokens and refreshes them automatically." : "Not signed in yet."}</p>
              <button type="button" className="secondary compact" disabled={busy} onClick={() => onOAuth("connect")}>{d.oauthState?.connected ? "Reconnect" : "Connect"}</button>
              {d.oauthState?.connected && <button type="button" className="text-button" disabled={busy} onClick={() => onOAuth("disconnect")}>Disconnect</button>}
            </div>
          )}
          <Field label="Client setup" hint={oauthMode === "discover" ? "The server publishes its sign-in details and registers OrbytLink automatically." : "Use a client you registered with the provider. Its secret is encrypted on the server."}>
            <select value={oauthMode} onChange={(e) => setOauthMode(e.target.value)}>
              <option value="discover">Automatic registration</option>
              <option value="manual">My own OAuth client</option>
            </select>
          </Field>
          {oauthMode === "manual" && (
            <div className="form-grid">
              <Field label="Authorization URL"><input name="authorizationUrl" type="url" required defaultValue={d?.oauth?.authorizationUrl || ""} placeholder="https://accounts.example.com/oauth/authorize" /></Field>
              <Field label="Token URL"><input name="tokenUrl" type="url" required defaultValue={d?.oauth?.tokenUrl || ""} placeholder="https://accounts.example.com/oauth/token" /></Field>
            </div>
          )}
          <div className="form-grid">
            <Field label="Client ID" hint={oauthMode === "manual" ? undefined : "Only if the server needs a pre-registered client."}>
              <input name="clientId" required={oauthMode === "manual"} defaultValue={d?.oauth?.clientId || ""} maxLength={300} autoComplete="off" />
            </Field>
            <Field label={d?.hasClientSecret ? "Replace client secret" : "Client secret"} hint={d?.hasClientSecret ? "Leave blank to keep the saved secret." : "Optional for public clients."}>
              <input name="clientSecret" type="password" autoComplete="new-password" maxLength={4096} placeholder={d?.hasClientSecret ? "Leave blank to keep saved secret" : ""} />
            </Field>
          </div>
          <Field label="Scopes" hint="Separated by spaces or new lines. Leave empty to use the provider’s defaults.">
            <textarea name="scopes" rows={3} className="code-input" defaultValue={(d?.oauth?.scopes || []).join("\n")} />
          </Field>
          <div className="field">
            <span>Redirect URI</span>
            <CodeLine text={redirectUri} copy={copy} label="Redirect URI" />
            <small>Register exactly this address with the provider.</small>
          </div>
          <details className="advanced">
            <summary>OAuth advanced</summary>
            <div className="form-grid">
              <Field label="Scope parameter">
                <select name="scopeParam" defaultValue={d?.oauth?.scopeParam || "scope"}>
                  <option value="scope">scope</option>
                  <option value="user_scope">user_scope</option>
                </select>
              </Field>
              <Field label="Client authentication">
                <select name="tokenAuth" defaultValue={d?.oauth?.tokenAuth || "body"}>
                  <option value="body">Client ID and secret in the request body</option>
                  <option value="basic">HTTP Basic</option>
                </select>
              </Field>
            </div>
            <Field label="Extra authorization parameters" hint="One per line, as name=value, e.g. access_type=offline.">
              <textarea name="authParams" rows={2} className="code-input" defaultValue={authParamText} />
            </Field>
          </details>
        </div>
      )}
      {auth !== "none" && auth !== "oauth" && (
        <Field
          label={d?.hasSecret ? "Replace credential" : "Credential"}
          hint={
            d?.hasSecret
              ? "Saved. Leave blank to keep it."
              : auth === "basic"
                ? "Enter as user:password. Encrypted on the server."
                : "Encrypted on the server. Never saved in browser storage."
          }
        >
          <input
            name="secret"
            type="password"
            autoComplete="new-password"
            placeholder={
              d?.hasSecret
                ? "Leave blank to keep saved credential"
                : "Paste credential"
            }
            maxLength={4096}
          />
        </Field>
      )}
      {kind !== "mcp" && (
        <div className="field operations">
          <span>HTTP operations</span>
          <small>
            Paths are relative to the endpoint. Use {"{name}"} for values taken
            from tool inputs; other inputs become query parameters (GET,
            DELETE) or the JSON body. The endpoint itself is always available
            as GET.
          </small>
          {operations.map((o, i) => (
            <div className="operation-row" key={i}>
              <input
                aria-label="Operation name"
                value={o.name || ""}
                onChange={(e) => setOperation(i, "name", e.target.value)}
                placeholder="find_contacts"
                pattern="[A-Za-z0-9_.\-]{1,64}"
                required
              />
              <select
                aria-label="Method"
                value={o.method || "GET"}
                onChange={(e) => setOperation(i, "method", e.target.value)}
              >
                {methods.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
              <input
                aria-label="Path"
                className="code-input"
                value={o.path || ""}
                onChange={(e) => setOperation(i, "path", e.target.value)}
                placeholder="/contacts/{id}"
              />
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove operation ${o.name || i + 1}`}
                onClick={() =>
                  setOperations(operations.filter((_, n) => n !== i))
                }
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="secondary compact"
            disabled={operations.length >= 50}
            onClick={() =>
              setOperations([
                ...operations,
                { name: "", method: "GET", path: "", description: "" },
              ])
            }
          >
            <Plus size={14} /> Add operation
          </button>
        </div>
      )}
      <details className="advanced">
        <summary>Advanced</summary>
        <Field
          label="Extra headers"
          hint="One per line, as Name: value. No secrets here."
        >
          <textarea
            name="headers"
            rows={3}
            className="code-input"
            defaultValue={headerText}
            placeholder={"Accept: application/json\nX-Workspace: acme"}
          />
        </Field>
      </details>
      <label className="check-row">
        <input
          type="checkbox"
          name="enabled"
          defaultChecked={d?.enabled ?? true}
        />{" "}
        Enable connection
      </label>
      {(error || d?.error) && <div className="error">{error || d.error}</div>}
      <FormActions busy={busy} onCancel={onCancel} label="Save connection" />
    </form>
  );
}
const TOKEN_PLACEHOLDER = "<YOUR_GATEWAY_TOKEN>";
function CodeLine({ text, copy, label }: { text: string; copy: (t: string, l: string) => void; label: string }) {
  return (
    <div className="code-line">
      <code>{text}</code>
      <button className="icon-button" aria-label={`Copy ${label.toLowerCase()}`} onClick={() => copy(text, label)}><Copy size={16} /></button>
    </div>
  );
}
// The token as shown on screen: enough to recognise it, never the whole secret.
const maskToken = (t: string) => `${t.slice(0, 7)}••••••••${t.slice(-4)}`;
function CodeBlock({ code, copyText, copy, file }: { code: string; copyText: string; copy: (t: string, l: string) => void; file?: string }) {
  return (
    <div className="snippet">
      {file && <div className="snippet-file">{file}</div>}
      <pre>{code}</pre>
      <button className="icon-button snippet-copy" aria-label="Copy snippet" onClick={() => copy(copyText, "Snippet")}><Copy size={15} /></button>
    </div>
  );
}
// How a token's agent sees app tools. Mirrors ToolMode in server/gateway.ts.
const toolModes: [string, string][] = [
  ["auto", "Auto"],
  ["search", "Search first"],
  ["all", "List all"],
];
const toolModeHint = "Auto switches to search once there are more than 30 tools.";
const toolModeSaved: Record<string, string> = {
  auto: "Auto: the agent searches once there are more than 30 tools. Start a new chat to apply.",
  search: "The agent now finds tools before calling them. Start a new chat to apply.",
  all: "The agent now sees every tool. Start a new chat to apply.",
};
function AgentsPage({ state: s, busy, copy, freshToken, onQuickCreate, onCreate, onRevoke, onToolMode }: any) {
  const presets = agents.filter((a) => a.id !== "mcp"),
    generic = agents.find((a) => a.id === "mcp")!;
  // Nothing picked means "any client": the URL and token are all it needs.
  const [selected, setSelected] = useState<string | null>(() => {
    try {
      return localStorage.getItem("orbytlink:agent");
    } catch {
      return null;
    }
  });
  const agent = presets.find((a) => a.id === selected) || generic;
  const [methodId, setMethodId] = useState<string>(agent.methods[0].id);
  const method = agent.methods.find((m) => m.id === methodId) || agent.methods[0];
  const pick = (id: string | null) => {
    setSelected(id);
    setMethodId((presets.find((a) => a.id === id) || generic).methods[0].id);
    try {
      if (id) localStorage.setItem("orbytlink:agent", id);
      else localStorage.removeItem("orbytlink:agent");
    } catch {
      // Storage can be unavailable; the choice then lasts for this visit.
    }
  };
  const url = mcpUrl(),
    real = freshToken?.token || TOKEN_PLACEHOLDER,
    shown = freshToken ? maskToken(freshToken.token) : TOKEN_PLACEHOLDER;
  return (
    <div className="agents-experience">
      <header className="agents-hero">
        <BrandTile id="agent-mcp" name="MCP" />
        <h1>Connect any agent</h1>
        <p>Paste this address into your agent and sign in. No token needed.</p>
        <span className="agents-field-label">Gateway address</span>
        <div className="hero-url">
          <code id="gateway-mcp-url">{url}</code>
          <button className="primary compact" onClick={() => copy(url, "MCP URL")}><Copy size={14} /> Copy</button>
        </div>
        {/* One click: a token named after the chosen agent, valid 90 days. Custom names and expiry live in the tokens table. */}
        {freshToken ? (
          <div className="hero-token ready">
            <span className="token-pill">
              <KeyRound size={14} />
              <code>{shown}</code>
              <button className="icon-button" aria-label="Copy token" onClick={() => copy(freshToken.token, "Token")}><Copy size={14} /></button>
            </span>
            <small>{freshToken.name} · expires {new Date(freshToken.expiresAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })} · filled into every step below</small>
          </div>
        ) : (
          <div className="hero-token">
            <button className="token-cta" disabled={busy} onClick={() => onQuickCreate(`${agent === generic ? "Agent" : agent.name} · ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}`)}>
              {busy ? <LoaderCircle size={14} className="spin" /> : <KeyRound size={14} />}
              Generate a token{agent === generic ? "" : ` for ${agent.name}`}
            </button>
            <small>Only for agents that can’t sign in. Valid for 90 days. <button className="text-button" onClick={onCreate}>Custom name or expiry</button></small>
          </div>
        )}
      </header>

      <section className="agents-presets" aria-label="Choose your agent">
        <span className="agents-label">Choose your agent</span>
        <div className="agent-chips" role="radiogroup" aria-label="Agent">
          {presets.map((a) => (
            <button
              type="button"
              role="radio"
              aria-checked={a.id === selected}
              className={`agent-chip ${a.id === selected ? "active" : ""}`}
              key={a.id}
              onClick={() => pick(a.id === selected ? null : a.id)}
            >
              <BrandTile id={a.logo} name={a.name} />
              {a.name}
            </button>
          ))}
        </div>
      </section>

      <section className="agent-guide" aria-label={`Setup instructions for ${agent.name}`}>
        <div className="agent-guide-head">
          <div className="agent-heading">
            <BrandTile id={agent.logo} name={agent.name} />
            <div><h2>{agent === generic ? "Any MCP client" : agent.name}</h2><small>{agent === generic ? "Works with every client that supports Streamable HTTP" : agent.kind}</small></div>
          </div>
          {agent.methods.length > 1 && (
            <div className="segmented" role="radiogroup" aria-label="Setup method">
              {agent.methods.map((m) => (
                <button type="button" role="radio" aria-checked={m.id === method.id} className={m.id === method.id ? "active" : ""} key={m.id} onClick={() => setMethodId(m.id)}>{m.label}</button>
              ))}
            </div>
          )}
        </div>
        <ol className="setup-steps">
          {method.steps.map((step, i) => (
            <li key={i}>
              <p>{step.text}</p>
              {step.code && <CodeBlock code={step.code(url, shown)} copyText={step.code(url, real)} copy={copy} file={step.file} />}
            </li>
          ))}
        </ol>
        {(agent.note || agent.docs) && (
          <div className="agent-guide-foot">
            {agent.note && <p>{agent.note}</p>}
            {agent.docs && <a className="text-button docs-link" href={agent.docs} target="_blank" rel="noopener noreferrer">{agent.name} docs <ArrowUpRight size={13} /></a>}
          </div>
        )}
      </section>

      <section className="panel agents-tokens">
        <div className="section-heading"><h2>Agents and tokens</h2><span className="count">{s.tokens.length}</span></div>
        {s.tokens.length ? <div className="table-scroll">
          <table>
            <thead><tr><th>Name</th>{s.tokens.some((t: Data) => !t.mine) && <th>Owner</th>}<th title={toolModeHint}>App tools</th><th>Created</th><th>Last used</th><th>Expires</th><th /></tr></thead>
            <tbody>
              {s.tokens.map((t: Data) => (
                <tr key={t.id}>
                  <td><strong>{t.name}</strong>{t.signedIn && <small>Signed in · renews while in use{t.allWorkspaces ? (t.defaultHere ? " · all your workspaces, this one by default" : " · all your workspaces") : ""}</small>}</td>
                  {s.tokens.some((x: Data) => !x.mine) && <td className="muted">{t.mine ? "You" : t.owner}</td>}
                  <td>
                    <select className="table-select" aria-label={`App tools for ${t.name}`} value={t.toolMode || "auto"} disabled={busy} onChange={(e) => onToolMode(t, e.target.value)}>
                      {toolModes.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                    </select>
                  </td>
                  <td className="muted">{when(t.createdAt)}</td>
                  <td className="muted">{t.lastUsedAt ? when(t.lastUsedAt) : "Never"}</td>
                  <td className="muted">{when(t.expiresAt)}</td>
                  <td><button className="text-button" disabled={busy} onClick={() => onRevoke(t)}>{t.signedIn ? "Disconnect" : "Revoke"}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div> : <Empty icon={LockKeyhole} title="No agents connected" action={<button className="primary" onClick={onCreate}><Plus size={16} /> Create token</button>}>Agents you connect appear here.</Empty>}
      </section>
    </div>
  );
}
function ToolsForm({ data: c, busy, onSave, onCancel }: any) {
  const [off, setOff] = useState<Set<string>>(new Set(c.disabledTools || []));
  const [filter, setFilter] = useState("");
  const toggle = (name: string) => {
    const next = new Set(off);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setOff(next);
  };
  const tools = (c.tools as Data[]).filter((t) =>
    `${t.name} ${t.description || ""}`.toLowerCase().includes(filter.toLowerCase()),
  );
  return (
    <form className="form-body" onSubmit={(e) => { e.preventDefault(); onSave([...off]); }}>
      <div className="toolbar">
        <div className="search-box"><Search size={16} /><input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter tools…" aria-label="Filter tools" /></div>
        <span>{c.tools.length - off.size} of {c.tools.length} on</span>
        <button type="button" className="text-button" onClick={() => setOff(new Set())}>All on</button>
        <button type="button" className="text-button" onClick={() => setOff(new Set(c.tools.map((t: Data) => t.name)))}>All off</button>
      </div>
      <div className="tool-list">
        {tools.map((t) => (
          <label className="check-row" key={t.name}>
            <input type="checkbox" checked={!off.has(t.name)} onChange={() => toggle(t.name)} />
            <span><code>{t.name}</code>{t.annotations?.readOnlyHint && <span className="tag">read-only</span>}{t.annotations?.destructiveHint && <span className="tag danger-tag">destructive</span>}<small>{t.description}</small></span>
          </label>
        ))}
        {!tools.length && <p className="muted">No tools match.</p>}
      </div>
      <FormActions busy={busy} onCancel={onCancel} label="Save tool access" />
    </form>
  );
}
// A sign-in that brought several accounts (Search Console properties): connect only the chosen ones.
function ChannelChoose({ data, busy, onCancel, onSave }: { data: Data; busy: boolean; onCancel: () => void; onSave: (accounts: string[]) => void }) {
  const accounts = data.accounts as { id: string; name: string; note: string }[];
  const [on, setOn] = useState<Set<string>>(new Set());
  const toggle = (id: string) => {
    const next = new Set(on);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setOn(next);
  };
  return (
    <form className="form-body" onSubmit={(e) => { e.preventDefault(); onSave([...on]); }}>
      <div className="toolbar">
        <span>{on.size} of {accounts.length} selected</span>
        <button type="button" className="text-button" onClick={() => setOn(new Set(accounts.map((a) => a.id)))}>Select all</button>
        <button type="button" className="text-button" onClick={() => setOn(new Set())}>Clear</button>
      </div>
      <div className="tool-list">
        {accounts.map((a) => (
          <label className="check-row" key={a.id}>
            <input type="checkbox" checked={on.has(a.id)} onChange={() => toggle(a.id)} />
            <span><code>{a.name}</code><small>{a.note.split(". ")[0].replace(/\.$/, "")}</small></span>
          </label>
        ))}
      </div>
      <FormActions busy={busy || !on.size} onCancel={onCancel} label="Connect selected" />
    </form>
  );
}
// Mirrors v0's settings: tabs on the left, uppercase section labels, and bordered lists of
// rows with the label on the left and the control on the right. Changes apply in place.
function SettingSection({ heading, danger, children }: { heading: string; danger?: boolean; children: ReactNode }) {
  return (
    <section className="setting-section">
      <h3 className={danger ? "setting-danger" : ""}>{heading}</h3>
      <div className={`setting-list ${danger ? "setting-danger" : ""}`}>{children}</div>
    </section>
  );
}
function SettingRow({ label, hint, children }: { label: string; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="setting-row">
      <div className="setting-text"><div>{label}</div>{hint && <small>{hint}</small>}</div>
      {children && <div className="setting-control">{children}</div>}
    </div>
  );
}
function SettingsPage({ state: s, team, busy, canConfigure, appearance, copy, onDialog, onName, onTheme, onSignOut, onSignOutEverywhere, onRefresh }: any) {
  const tabs = [
    ["general", "General", Settings2],
    ["account", "Account", UserRound],
    ["team", "Team", Users],
    ["activity", "Activity", Activity],
    ["gateway", "Gateway", Zap],
    ...(s.billing?.enabled ? [["plan", "Plan", CreditCard]] : []),
    ["ai", "AI credit", Sparkles],
  ] as [string, string, any][];
  // Coming back from a payment (?pay_order=…, or ?cf_order=… from older orders) opens the AI credit tab, where the result is shown.
  const [tab, setTab] = useState(() => (/[?&](pay_order|cf_order)=/.test(window.location.search) ? "ai" : /[?&]plan_order=/.test(window.location.search) ? "plan" : settingsTabOfHash() || "general"));
  useEffect(() => {
    const follow = () => setTab((now) => settingsTabOfHash() ?? now);
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  const active = tabs.some(([id]) => id === tab) ? tab : "general";
  const settings = s.settings[0];
  const [name, setName] = useState(settings.name);
  return (
    <div className={`settings-layout ${active === "team" || active === "activity" ? "wide" : ""}`}>
      <nav className="settings-tabs" aria-label="Settings sections" role="tablist">
        {tabs.map(([id, label, Icon]) => (
          <button type="button" role="tab" aria-selected={active === id} className={active === id ? "active" : ""} key={id} onClick={() => { setTab(id); location.hash = settingsHashes[id]; }}>
            <Icon size={16} /> {label}
          </button>
        ))}
      </nav>
      <div className="settings-content" role="tabpanel">
        {active === "ai" && <AiCredit call={api} canBuy={s.billing?.usable !== false} canConfigure={canConfigure} onSaved={onRefresh} />}
        {active === "plan" && <PlanSettings call={api} canConfigure={canConfigure} onChanged={onRefresh} />}
        {active === "general" && (
          <>
            <SettingSection heading="Workspace">
              <SettingRow label="Name" hint={s.org ? "The organization’s name, shown to every member." : "Shown in the sidebar and the browser tab."}>
                <form className="inline-edit" onSubmit={(e) => { e.preventDefault(); onName(name.trim()); }}>
                  <input aria-label="Workspace name" value={name} onChange={(e) => setName(e.target.value)} disabled={!canConfigure} minLength={2} maxLength={80} required />
                  {name.trim() !== settings.name && canConfigure && <button className="primary compact" disabled={busy || name.trim().length < 2}>Save</button>}
                </form>
              </SettingRow>
              <SettingRow label="Current workspace" hint={s.org ? `Organization · you are ${s.identity.role === "admin" ? "an admin" : "a member"}` : "Personal · only you"}>
                <button className="secondary compact" onClick={() => onDialog({ type: "workspaces" })}>Switch</button>
              </SettingRow>
            </SettingSection>
            <SettingSection heading="Appearance">
              <SettingRow label="Theme" hint={<>Ctrl+Shift+T switches between light and dark.</>}>
                <select aria-label="Theme" value={appearance} onChange={(e) => onTheme(e.target.value)}>
                  <option value="system">System</option>
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                </select>
              </SettingRow>
            </SettingSection>
            {!canConfigure && <p className="muted settings-note">Only organization admins can rename this workspace.</p>}
          </>
        )}
        {active === "account" && (
          <>
            <SettingSection heading="Profile">
              <SettingRow label="Name" hint={s.identity.displayName || s.identity.user} />
              <SettingRow label="Email" hint={s.identity.email || "Not set"} />
            </SettingSection>
            <SettingSection heading="Security">
              <SettingRow label="Password" hint="Signs out your other devices and agents.">
                <button className="secondary compact" onClick={() => onDialog({ type: "password" })}>Change</button>
              </SettingRow>
              <SettingRow label="This session" hint="Sessions end after an hour of inactivity, or eight hours after sign-in.">
                <button className="secondary compact" disabled={busy} onClick={onSignOut}>Sign out</button>
              </SettingRow>
            </SettingSection>
            <SettingSection heading="Danger zone" danger>
              <SettingRow label="Sign out everywhere" hint="Signs out everywhere and disconnects your agents.">
                <button className="danger compact" disabled={busy} onClick={onSignOutEverywhere}>Sign out everywhere</button>
              </SettingRow>
            </SettingSection>
          </>
        )}
        {active === "team" && team}
        {active === "activity" && <ActivityLog state={s} />}
        {active === "gateway" && (
          <>
            <SettingSection heading="Endpoints">
              <SettingRow label="MCP URL" hint={<code>{mcpUrl()}</code>}>
                <button className="icon-button" aria-label="Copy MCP URL" onClick={() => copy(mcpUrl(), "MCP URL")}><Copy size={15} /></button>
              </SettingRow>
              <SettingRow label="OAuth redirect URI" hint={<><code>{s.oauthRedirectUri}</code><br />For apps connected with your own OAuth client.</>}>
                <button className="icon-button" aria-label="Copy redirect URI" onClick={() => copy(s.oauthRedirectUri, "Redirect URI")}><Copy size={15} /></button>
              </SettingRow>
            </SettingSection>
            <SettingSection heading="Security">
              <SettingRow label="Credential vault" hint="Encrypted. Never shown to the browser or agents." />
              <SettingRow label="Gateway tokens" hint={`${s.tokens.length} active`}>
                <a className="secondary compact button-link" href="#connect-agents">Manage</a>
              </SettingRow>
            </SettingSection>
          </>
        )}
      </div>
    </div>
  );
}
// Tool calls, API requests and configuration changes: a tab of Settings.
function ActivityLog({ state: s }: { state: Data }) {
  return (
    <>
      <section className="panel">
        <div className="section-heading"><h2>Tool calls</h2><span className="count">{s.calls.length}</span></div>
        {s.calls.length ? <div className="table-scroll">
          <table>
            <thead><tr><th>Tool</th><th>Connection</th><th>Result</th><th>Duration</th><th>When</th></tr></thead>
            <tbody>
              {s.calls.map((c: Data) => (
                <tr key={c.id}><td><code>{c.tool}</code></td><td>{c.connection}</td><td><Status value={c.status === "ok" ? "succeeded" : "failed"} /></td><td className="muted">{c.ms} ms</td><td className="muted">{when(c.createdAt)}</td></tr>
              ))}
            </tbody>
          </table>
        </div> : <Empty icon={Activity} title="No tool calls yet">Tool calls from your agents appear here.</Empty>}
      </section>
      {s.apiCalls.length > 0 && (
        <section className="panel">
          <div className="section-heading"><h2>API requests</h2><span className="count">{s.apiCalls.length}</span></div>
          <div className="table-scroll">
            <table>
              <thead><tr><th>API</th><th>Request</th><th>Status</th><th>Time</th><th>When</th></tr></thead>
              <tbody>
                {s.apiCalls.map((c: Data) => (
                  <tr key={c.id}>
                    <td><strong>{c.api}</strong></td>
                    <td><code className="api-req"><b>{c.method}</b> {c.path}</code></td>
                    <td><span className={`http ${c.status < 300 ? "ok" : c.status < 500 ? "warn" : "bad"}`}>{c.status}</span></td>
                    <td className="muted">{c.ms} ms</td>
                    <td className="muted">{when(c.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <section className="panel">
        <div className="section-heading"><h2>Audit trail</h2><span className="count">{s.audit.length}</span></div>
        <div className="audit-list">
          {s.audit.map((a: Data) => (
            <div key={a.id}><Activity size={14} /><strong>{a.action}</strong><span>{a.target}</span><small>{when(a.createdAt)}</small></div>
          ))}
          {!s.audit.length && <p className="muted">Configuration changes are recorded here.</p>}
        </div>
      </section>
    </>
  );
}
function TeamPage({ state: s, busy, isAdmin, onDialog, onRole, onRevokeInvite, onResendInvite }: any) {
  if (!s.org)
    return (
      <section className="panel">
        <Empty icon={Users} title="Create an organization" action={<button className="primary" onClick={() => onDialog({ type: "new-org" })}><Plus size={16} /> Create organization</button>}>
          Share apps with teammates. You’ll be its admin.
        </Empty>
      </section>
    );
  const members: Data[] = s.org.members;
  return (
    <>
      <section className="panel">
        <div className="section-heading"><h2>Members of {s.org.name}<span className="count">{members.length}</span></h2>{isAdmin && <button className="primary compact" onClick={() => onDialog({ type: "invite" })}><Plus size={14} /> Invite member</button>}</div>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Member</th><th>Role</th><th>Joined</th><th>Actions</th></tr></thead>
            <tbody>
              {members.map((m) => (
                <tr key={m.id}>
                  <td><div className="table-name"><span className="avatar">{(m.name || m.email).slice(0, 1).toUpperCase()}</span><div><strong>{m.name}{m.you && <span className="tag you-tag">You</span>}</strong><small>{m.email}</small></div></div></td>
                  <td><span className="tag">{m.role}</span></td>
                  <td className="muted">{when(m.joinedAt)}</td>
                  <td>
                    <div className="row-actions">
                      {isAdmin && <button className="text-button" disabled={busy} onClick={() => onRole(m, m.role === "admin" ? "member" : "admin")}>{m.role === "admin" ? "Make member" : "Make admin"}</button>}
                      {(isAdmin || m.you) && <button className="text-button" disabled={busy} onClick={() => onDialog({ type: "remove-member", data: m })}>{m.you ? "Leave" : "Remove"}</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {isAdmin && (
        <section className="panel">
          <div className="section-heading"><h2>Pending invites</h2><span className="count">{s.org.invites.length}</span></div>
          {s.org.invites.length ? (
            <div className="table-scroll">
              <table>
                <thead><tr><th>Sent to</th><th>Role</th><th>Created</th><th>Expires</th><th>Actions</th></tr></thead>
                <tbody>
                  {s.org.invites.map((i: Data) => (
                    <tr key={i.id}>
                      <td>{i.email ? <strong>{i.email}</strong> : <span className="muted">Link only</span>}</td>
                      <td><span className="tag">{i.role}</span></td>
                      <td className="muted">{when(i.createdAt)}</td>
                      <td className="muted">{when(i.expiresAt)}</td>
                      <td>
                        <div className="row-actions">
                          {i.email && s.org.inviteEmails && <button className="text-button" disabled={busy} onClick={() => onResendInvite(i)}>Resend</button>}
                          <button className="text-button" disabled={busy} onClick={() => onRevokeInvite(i)}>Revoke</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty icon={Users} title="No pending invites">
              {s.org.inviteEmails ? "Invite someone by email or link. Invites are single use and expire after 7 days." : "Invite links are single use and expire after 7 days."}
            </Empty>
          )}
        </section>
      )}
      {isAdmin && (
        <section className="panel">
          <div className="section-heading"><h2>Delete organization</h2></div>
          <div className="settings-body">
            <p className="muted">Deletes its connections and removes all members.</p>
            <button className="danger" onClick={() => onDialog({ type: "delete-org" })}><Trash2 size={15} /> Delete organization</button>
          </div>
        </section>
      )}
    </>
  );
}

// ── Skills ────────────────────────────────────────────────────────────────────
const compact = (n: number) => new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n);
const parseCount = (v: string | null) => {
  if (!v) return 0;
  const m = /^([\d.]+)([KM]?)$/.exec(v);
  return m ? Number(m[1]) * (m[2] === "M" ? 1e6 : m[2] === "K" ? 1e3 : 1) : 0;
};
function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={`switch ${checked ? "on" : ""}`} onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}
// One honest signal per skill: installs where skills.sh lists the skill, otherwise repository stars.
function SkillSignal({ skill }: { skill: Data }) {
  return skill.installs ? (
    <span className="signal"><span><strong>{skill.installs}</strong> installs</span><small>skills.sh</small></span>
  ) : (
    <span className="signal"><span><strong>{compact(skill.repoStars)}</strong> stars</span><small>GitHub repo</small></span>
  );
}
function SkillsPage({ state: s, busy, canConfigure, search, setSearch, onOpen, onToggle, onChanged, notify }: any) {
  const [view, setView] = useState<"mine" | "library">("mine");
  const [category, setCategory] = useState("All");
  const skills: Data[] = s.skills;
  const categories = [...new Set(skills.map((k) => k.category))];
  const q = search.toLowerCase();
  const shown = skills
    .filter((k) => (category === "All" || (category === "On" ? k.enabled : k.category === category)) && `${k.title} ${k.id} ${k.description}`.toLowerCase().includes(q))
    .sort((a, b) => parseCount(b.installs) - parseCount(a.installs) || (b.repoStars || 0) - (a.repoStars || 0) || a.title.localeCompare(b.title));
  const on = skills.filter((k) => k.enabled).length;
  const viewSwitch = (
    <div className="segmented skills-view" role="radiogroup" aria-label="Skills">
      {([["mine", "Your skills"], ["library", "Library"]] as const).map(([v, label]) => (
        <button type="button" role="radio" aria-checked={view === v} className={view === v ? "active" : ""} key={v} onClick={() => setView(v)}>{label}</button>
      ))}
    </div>
  );
  if (view === "library")
    return (
      <>
        {viewSwitch}
        <LibraryView call={api} canConfigure={canConfigure} onOpen={onOpen} onChanged={onChanged} notify={notify} />
      </>
    );
  return (
    <>
      {viewSwitch}
      <Toolbar search={search} setSearch={setSearch} placeholder="Search skills…" count={`${on} of ${skills.length} on`} />
      <div className="catalog-filters" role="radiogroup" aria-label="Category">
        {["All", ...categories, ...(on ? ["On"] : [])].map((c) => (
          <button type="button" role="radio" aria-checked={category === c} className={category === c ? "active" : ""} key={c} onClick={() => setCategory(c)}>{c === "On" ? `Turned on · ${on}` : c}</button>
        ))}
      </div>
      <section className="panel">
        {shown.length ? (
          <div className="skill-list">
            {shown.map((k) => (
              <div className={`skill-row ${k.enabled ? "on" : ""}`} key={k.id}>
                <div className="skill-main">
                  <button type="button" className="skill-name" onClick={() => onOpen(k)}>{k.title}</button>
                  <span className="skill-meta"><code>{k.id}</code> · {k.category} · {k.source.repo} · {k.source.license}</span>
                  <p>{k.description}</p>
                </div>
                <SkillSignal skill={k} />
                <Switch checked={k.enabled} label={`Use ${k.title}`} disabled={busy || !canConfigure} onChange={(v) => onToggle(k, v)} />
              </div>
            ))}
          </div>
        ) : (
          <Empty icon={BookOpen} title="No skills found">Try another search or category.</Empty>
        )}
      </section>
      <p className="footnote">
        Install counts are from skills.sh and stars from GitHub, as of {new Date(skills[0]?.signalsAsOf || Date.now()).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}.
      </p>
    </>
  );
}
function SkillDetail({ skill, busy, canConfigure, onToggle, onRemove, onEdit, onDelete }: any) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    api(`/skills/${skill.id}`).then((d) => setText(d.text), (e) => setError((e as Error).message));
  }, [skill.id]);
  return (
    <div className="form-body skill-detail">
      <div className="skill-facts">
        {skill.origin === "authored" ? (
          <>
            <div><small>Written by</small><span>{skill.mine ? "You" : skill.owner}</span></div>
            <div><small>Who can use it</small><span>{({ private: "Only the author", shared: "People and organizations chosen by the author", public: "Everyone on OrbytLink" } as Data)[skill.visibility]}</span></div>
          </>
        ) : (
          <>
            <div><small>Source</small>{skill.url ? <a href={skill.url} target="_blank" rel="noopener noreferrer">{skill.source.repo} <ArrowUpRight size={12} /></a> : <span>{skill.source.repo}</span>}</div>
            <div><small>Licence</small><span>{skill.source.license}</span></div>
            <div><small>Version</small><code>{skill.source.commit.slice(0, 7)}</code></div>
          </>
        )}
        <div><small>Popularity</small><SkillSignal skill={skill} /></div>
        <div className="skill-toggle">
          <small>{skill.enabled ? "On for your agents" : "Off"}</small>
          <Switch checked={skill.enabled} label={`Use ${skill.title}`} disabled={busy || !canConfigure} onChange={onToggle} />
        </div>
      </div>
      <p className="muted">
        Agents load it as the <code>{skill.id}</code> prompt, or through the <code>orbytlink__use_skill</code> tool.
        {skill.library && <> From OrbytLink’s shared library, added on {new Date(skill.library.addedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}. Any agent can load it on request.</>}
      </p>
      {skill.mine && (
        <div className="skill-remove">
          <button type="button" className="secondary compact" onClick={onEdit}>Edit skill</button>
          <button type="button" className="secondary compact" onClick={onDelete}><Trash2 size={14} /> Delete skill</button>
        </div>
      )}
      {skill.library && canConfigure && onRemove && (
        <div className="skill-remove">
          <button type="button" className="secondary compact" disabled={busy} onClick={onRemove}><Trash2 size={14} /> Remove from this workspace</button>
        </div>
      )}
      <div className="skill-doc">{error ? <p className="error">{error}</p> : text ? <Markdown text={text} /> : <LoaderCircle className="spin" size={18} />}</div>
    </div>
  );
}
// A small, safe Markdown renderer for skill documents: no HTML is ever injected.
function inline(text: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)\s]+\))/g).map((part, i) => {
    if (/^`[^`]+`$/.test(part)) return <code key={i}>{part.slice(1, -1)}</code>;
    if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={i}>{part.slice(2, -2)}</strong>;
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
    if (link) return /^https:\/\//.test(link[2]) ? <a key={i} href={link[2]} target="_blank" rel="noopener noreferrer">{link[1]}</a> : <span key={i}>{link[1]}</span>;
    return part;
  });
}
function Markdown({ text }: { text: string }) {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  const special = /^(#{1,4}\s|```|\s*([-*]|\d+\.)\s|---+\s*$|>|\|)/;
  for (let i = 0; i < lines.length; ) {
    const l = lines[i];
    if (l.startsWith("```")) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].startsWith("```"); i++) code.push(lines[i]);
      i++;
      blocks.push(<pre key={i}>{code.join("\n")}</pre>);
    } else if (/^#{1,4}\s/.test(l)) {
      const level = l.indexOf(" ");
      const Tag = (["h2", "h3", "h4", "h5"] as const)[Math.min(level, 4) - 1];
      blocks.push(<Tag key={i}>{inline(l.slice(level + 1))}</Tag>);
      i++;
    } else if (/^\s*([-*]|\d+\.)\s/.test(l)) {
      const ordered = /^\s*\d+\./.test(l);
      const items: string[] = [];
      for (; i < lines.length && /^\s*([-*]|\d+\.)\s/.test(lines[i]); i++) items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, ""));
      const List = ordered ? "ol" : "ul";
      blocks.push(<List key={i}>{items.map((t, n) => <li key={n}>{inline(t)}</li>)}</List>);
    } else if (/^---+\s*$/.test(l)) {
      blocks.push(<hr key={i} />);
      i++;
    } else if (l.startsWith(">")) {
      const quote: string[] = [];
      for (; i < lines.length && lines[i].startsWith(">"); i++) quote.push(lines[i].replace(/^>\s?/, ""));
      blocks.push(<blockquote key={i}>{inline(quote.join(" "))}</blockquote>);
    } else if (l.startsWith("|")) {
      const rows: string[] = [];
      for (; i < lines.length && lines[i].startsWith("|"); i++) rows.push(lines[i]);
      blocks.push(<pre key={i}>{rows.join("\n")}</pre>);
    } else if (!l.trim()) {
      i++;
    } else {
      const para: string[] = [];
      for (; i < lines.length && lines[i].trim() && !special.test(lines[i]); i++) para.push(lines[i]);
      blocks.push(<p key={i}>{inline(para.join(" "))}</p>);
    }
  }
  return <div className="markdown">{blocks}</div>;
}

// ── Workflows ─────────────────────────────────────────────────────────────────
type ToolInfo = { name: string; app: string; connection?: Data; def: Data };
function toolIndex(s: Data): ToolInfo[] {
  const apps = s.gatewayTools.map((t: Data) => {
    const connection = s.connections.find((c: Data) => c.id === t.connectionId);
    return { name: t.name, app: connection?.name || "", connection, def: connection?.tools?.find((x: Data) => x.name === t.tool) || { name: t.tool } };
  });
  // Stored APIs and other workflows can be steps too.
  const own = (s.workflowStepTools || []).map((t: Data) => ({
    name: t.name,
    app: t.app,
    def: { name: t.name, title: t.title, inputSchema: { properties: Object.fromEntries(t.args.map((a: string) => [a, { type: "string", description: a === "api" ? `One of: ${t.apis.join(", ")}` : a === "body" ? "JSON, e.g. {\"text\": \"{{steps.a.text}}\"}" : undefined }])), required: t.name === "orbytlink__api_request" ? ["api", "method", "path"] : [] } },
  }));
  // A decision step: made by an AI model or by whoever runs the workflow.
  const judge = {
    name: "judge",
    app: "Decisions",
    def: { name: "judge", title: "Make a decision", inputSchema: { properties: { prompt: { type: "string", description: "What to decide, e.g. Which of {{steps.list.text}} is most urgent?" }, returns: { type: "string", description: 'The answer\'s shape, e.g. JSON {"id": string}' } }, required: ["prompt"] } },
  };
  return [...apps, ...own, judge];
}
// How the flow diagram names a step: the tool's title, its app and mark.
const describeFor = (tools: ToolInfo[]): Describe => (tool) => {
  const t = tools.find((x) => x.name === tool);
  return { title: t?.def.title || t?.def.name || tool.split("__").pop()!.replace(/_/g, " "), app: t?.app, mark: t?.connection ? <AppLogo preset={presetFor(t.connection)} kind="mcp" logo={t.connection.logo} name={t.connection.name} /> : undefined };
};
const blankWorkflow = (shared = true) => ({ name: "", description: "", inputs: [], steps: [{ id: "step_1", tool: "", args: {} }], enabled: false, visibility: shared ? "workspace" : "private", keepLastResult: false, logData: true, schedule: null });
const cleanWorkflow = (wf: Data) => ({
  name: wf.name,
  description: wf.description || "",
  inputs: (wf.inputs || []).map((i: Data) => ({ name: i.name, description: i.description || "", required: i.required !== false })),
  steps: (wf.steps || []).map((st: Data) => ({
    id: st.id,
    tool: st.tool,
    args: Object.fromEntries(Object.entries(st.args || {}).filter(([, v]) => String(v).trim() !== "")),
    ...(st.forEach?.trim() ? { forEach: st.forEach.trim() } : {}),
    ...(st.when?.value?.trim() ? { when: { value: st.when.value, op: st.when.op || "truthy", to: st.when.to || "" } } : {}),
    retries: st.retries || 0,
    ...(st.retries && st.repeatable ? { repeatable: true } : {}),
    onError: st.onError || "stop",
    ...(st.cache && st.tool !== "judge" ? { cache: st.cache } : {}),
    ...(st.tool !== "judge" && Object.keys(st.remember || {}).length ? { remember: Object.fromEntries(Object.entries(st.remember).filter(([k, v]) => k && String(v).trim())) } : {}),
    ...(st.tool === "judge" && st.mode ? { mode: st.mode } : {}),
  })),
  judgment: wf.judgment || "agent",
  judgeModel: wf.judgeModel || "anthropic/claude-haiku-4.5",
  notes: wf.notes || "",
  enabled: !!wf.enabled,
  visibility: wf.visibility || "workspace",
  keepLastResult: !!wf.keepLastResult,
  logData: wf.logData !== false,
  schedule: wf.schedule || null,
  // Drop run-screen settings for inputs that no longer exist, and a "from" step that was removed.
  ...(wf.ui
    ? {
        ui: {
          inputs: Object.fromEntries(Object.entries(wf.ui.inputs || {}).filter(([k]) => (wf.inputs || []).some((i: Data) => i.name === k))),
          output: { ...wf.ui.output, from: (wf.steps || []).some((st: Data) => st.id === wf.ui.output?.from) ? wf.ui.output.from : undefined },
        },
      }
    : {}),
});
function AppMarks({ tools, steps }: { tools: ToolInfo[]; steps: Data[] }) {
  const apps: ToolInfo[] = [];
  for (const st of steps) {
    const t = tools.find((x) => x.name === st.tool);
    if (t && !apps.some((a) => a.app === t.app)) apps.push(t);
  }
  if (!apps.length) return null;
  return (
    <span className="app-marks">
      {apps.slice(0, 4).map((a) => <AppLogo key={a.app} preset={a.connection && presetFor(a.connection)} kind="mcp" logo={a.connection?.logo} name={a.app} />)}
    </span>
  );
}
function WorkflowsPage({ state: s, busy, canConfigure, onEdit, onReviewFix, onTemplate, onRun, onRunDetail, onToggle, onDelete, onShare, onRunInstall, onInstallSettings, onRemoveInstall, onChanged, notify }: any) {
  const tools = toolIndex(s);
  const me = s.identity.user;
  const mine = (wf: Data) => canConfigure || (wf.visibility === "private" && wf.createdBy === me);
  const canCreate = s.identity.permissions.includes("call");
  const workflows: Data[] = s.workflows;
  const drafts = workflows.filter((w) => !w.enabled && w.source === "agent").length;
  const runs: Data[] = s.workflowRuns;
  const fixes = workflows.filter((w) => w.proposal && mine(w)).length;
  const saved = workflows.reduce((t, w) => ({ runs: t.runs + (w.stats?.succeeded || 0), calls: t.calls + (w.stats?.calls || 0), tokens: t.tokens + (w.stats?.tokens || 0) }), { runs: 0, calls: 0, tokens: 0 });
  return (
    <>
      {drafts > 0 && canConfigure && (
        <div className="info-row"><Workflow size={17} /><p><strong>{drafts} {drafts === 1 ? "draft" : "drafts"} from agents</strong> {drafts === 1 ? "needs" : "need"} review. Open it, check each step, then enable it.</p></div>
      )}
      {fixes > 0 && (
        <div className="info-row"><Workflow size={17} /><p><strong>{fixes === 1 ? "A workflow has a proposed fix" : `${fixes} workflows have proposed fixes`}.</strong> An agent finished the task after a run failed and rebuilt the steps from its own calls. Review the fix before it replaces the current version.</p></div>
      )}
      {saved.runs > 0 && (
        <section className="panel">
          <div className="section-heading"><h2>What workflows saved</h2></div>
          <div className="settings-body">
            <div className="wf-stats">
              <div className="wf-stat"><small>Successful runs</small><strong>{compact(saved.runs)}</strong></div>
              <div className="wf-stat"><small>Tool calls made for agents</small><strong>{compact(saved.calls)}</strong></div>
              <div className="wf-stat"><small>Tokens kept out of agent context</small><strong>≈{compact(saved.tokens)}</strong></div>
            </div>
          </div>
        </section>
      )}
      <Suggestions canCreate={canCreate} onChanged={onChanged} notify={notify} />
      <section className="panel">
        <div className="section-heading">
          <h2>Your workflows</h2>
          <span className="wf-heading-actions">
            {canCreate && <ImportWorkflow onChanged={onChanged} notify={notify} />}
            <span className="count">{workflows.length}</span>
          </span>
        </div>
        {workflows.length ? (
          <div className="table-scroll">
            <table className="wf-table">
              <thead><tr><th>Workflow</th><th>Apps</th><th>Status</th><th>Last run</th><th>Saved</th><th>Actions</th></tr></thead>
              <tbody>
                {workflows.map((wf) => (
                  <tr key={wf.id}>
                    <td>
                      <div className="wf-name">
                        <strong>{wf.name}</strong>
                        {wf.source === "agent" && <span className="tag">by agent</span>}
                        {wf.visibility === "private" && <span className="tag">{wf.createdBy === me ? "Only you" : `Private · ${wf.createdBy}`}</span>}
                        {(wf.sharedWith?.length > 0 || wf.link?.on || wf.listing === "listed") && <span className="tag">{wf.listing === "listed" ? "In the gallery" : wf.link?.on ? "Shared by link" : `Shared with ${wf.sharedWith.length}`}</span>}
                      </div>
                      <small>{[wf.description || `${wf.steps.length} ${wf.steps.length === 1 ? "step" : "steps"}`, describeSchedule(wf.schedule)].filter(Boolean).join(" · ")}</small>
                    </td>
                    <td><div className="wf-apps"><AppMarks tools={tools} steps={wf.steps} /><small>{wf.steps.length} {wf.steps.length === 1 ? "step" : "steps"}</small></div></td>
                    <td>
                      <div className="wf-last">
                        <Status value={wf.enabled && wf.stats?.failStreak >= 3 ? "Failing" : wf.enabled ? "Enabled" : "Draft"} />
                        {wf.proposal ? <small>Fix proposed</small> : wf.enabled && wf.stats?.failStreak >= 3 ? <small>Failed {wf.stats.failStreak} runs in a row</small> : null}
                      </div>
                    </td>
                    <td>{wf.lastRunAt ? <div className="wf-last"><Status value={wf.lastStatus} /><small>{when(wf.lastRunAt)}</small></div> : <small>Never</small>}</td>
                    <td>{wf.stats?.calls ? <div className="wf-last"><span>≈{compact(wf.stats.tokens)} tokens</span><small>{compact(wf.stats.calls)} calls</small></div> : <small>None yet</small>}</td>
                    <td>
                      <div className="row-actions">
                        <button className="secondary compact" disabled={busy || (!wf.enabled && !mine(wf)) || (wf.visibility === "private" && wf.createdBy !== me)} onClick={() => onRun(wf)}><Play size={12} /> Run</button>
                        {mine(wf) && wf.proposal && <button className="text-button" onClick={() => onReviewFix(wf)}>Review fix</button>}
                        {mine(wf) && <button className="text-button" onClick={() => onEdit(wf)}>{wf.source === "agent" && !wf.enabled ? "Review" : "Edit"}</button>}
                        {mine(wf) && <button className="text-button" disabled={busy} onClick={() => onToggle(wf)}>{wf.enabled ? "Disable" : "Enable"}</button>}
                        {mine(wf) && wf.enabled && <button className="icon-button" aria-label={`Share ${wf.name}`} title="Share" onClick={() => onShare(wf)}><Users size={15} /></button>}
                        <a className="icon-button" href={`/api/workflows/${wf.id}/markdown`} aria-label={`Download ${wf.name} as a file`} title="Download workflow_<name>.md"><Download size={15} /></a>
                        {mine(wf) && <button className="icon-button" aria-label={`Delete ${wf.name}`} onClick={() => onDelete(wf)}><Trash2 size={15} /></button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={Workflow} title="No workflows yet">Start from a template below, build one step by step, or ask your agent to draft one.</Empty>
        )}
      </section>
      <AddedWorkflows installs={s.workflowInstalls || []} busy={busy} onRun={onRunInstall} onSettings={onInstallSettings} onRemove={onRemoveInstall} />
      <SharedWithYou version={(s.workflowInstalls || []).length} onAdded={onChanged} notify={notify} />
      <section className="catalog-segment" aria-label="Templates">
        <h2>Start from a template</h2>
        <div className="tpl-grid">
          {workflowTemplates.map((t) => {
            const missing = missingApps(t, tools);
            const decides = t.steps.some((st) => st.judge);
            return (
              <button type="button" className="tpl-card" key={t.id} disabled={!canCreate} onClick={() => onTemplate(t)} aria-label={`Use template: ${t.name}`}>
                {templateLogos(t).length > 0 && (
                  <span className="tpl-top">
                    <span className="template-marks">{templateLogos(t).map((l) => <BrandTile key={l} id={l} name={l} />)}</span>
                  </span>
                )}
                <span className="tpl-name">{t.name}</span>
                <span className="tpl-desc">{t.description}</span>
                <span className="tpl-foot">
                  <span>{missing.length > 0 ? `Needs ${missing.join(" and ")}` : `${t.steps.length} ${t.steps.length === 1 ? "step" : "steps"}${decides ? " · includes a decision" : ""}`}</span>
                  <ArrowUpRight size={16} />
                </span>
              </button>
            );
          })}
        </div>
      </section>
      <div className="info-row">
        <Workflow size={17} />
        <p>Tip: do a task with your agent, then say <em>“save this as a workflow.”</em></p>
      </div>
      <section className="panel">
        <div className="section-heading"><h2>Recent runs</h2><span className="count">{runs.length}</span></div>
        {runs.length ? (
          <div className="table-scroll">
            <table>
              <thead><tr><th>Workflow</th><th>Result</th><th>Steps</th><th>Started by</th><th>When</th><th><span className="sr-only">Details</span></th></tr></thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.workflow}</strong></td>
                    <td><Status value={r.status} /></td>
                    <td className="muted">{r.steps.filter((x: Data) => x.status === "ok").length}/{r.steps.length} · {r.steps.reduce((n: number, x: Data) => n + x.ms, 0)} ms</td>
                    <td className="muted">{({ agent: "Agent", schedule: "Schedule", workflow: "Workflow" } as Data)[r.trigger] || "Console"} · {r.user}</td>
                    <td className="muted">{when(r.createdAt)}</td>
                    <td><button className="compact secondary" onClick={() => onRunDetail(r)}>{r.status === "interrupted" && r.resumable ? "Continue" : "Details"}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={Activity} title="No runs yet">Runs appear here.</Empty>
        )}
      </section>
    </>
  );
}
// Tasks done the same way three times through an agent, offered as workflows.
function Suggestions({ canCreate, onChanged, notify }: { canCreate: boolean; onChanged: () => void; notify: (m: string) => void }) {
  const [items, setItems] = useState<Data[]>([]);
  const [busy, setBusy] = useState("");
  const load = () => api("/workflows/suggestions").then(setItems, () => setItems([]));
  useEffect(() => {
    if (canCreate) void load();
  }, [canCreate]);
  if (!items.length) return null;
  const label = (tools: string[]) => tools.map((t) => t.split("__").pop()!.replace(/_/g, " ")).join(" → ");
  return (
    <section className="panel">
      <div className="section-heading"><h2>Suggested from your work</h2><span className="count">Done the same way {items[0].count}+ times</span></div>
      <div className="skill-list">
        {items.map((p) => {
          const key = p.tools.join(">");
          return (
            <div className="skill-row lib" key={key}>
              <div className="skill-main">
                <strong>{label(p.tools)}</strong>
                <span className="skill-meta">{p.tools.join(" → ")} · {p.count} times, last {when(p.lastAt)}</span>
              </div>
              <span className="row-actions">
                <button
                  className="secondary compact"
                  disabled={!!busy}
                  onClick={async () => {
                    setBusy(key);
                    try {
                      await api("/workflows/suggestions/draft", { tools: p.tools, name: label(p.tools).replace(/^./, (c) => c.toUpperCase()).slice(0, 80) });
                      notify("Draft created. Open it to name its inputs, then enable it.");
                      onChanged();
                      await load();
                    } catch (e) {
                      notify((e as Error).message);
                    } finally {
                      setBusy("");
                    }
                  }}
                >
                  {busy === key ? <LoaderCircle size={13} className="spin" /> : <Plus size={13} />} Create draft
                </button>
                <button className="text-button" disabled={!!busy} onClick={async () => { await api("/workflows/suggestions/dismiss", { tools: p.tools }); await load(); }}>Dismiss</button>
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
// Import a workflow_<name>.md as a draft.
function ImportWorkflow({ onChanged, notify }: { onChanged: () => void; notify: (m: string) => void }) {
  return (
    <label className="text-button wf-import">
      Import file
      <input
        type="file"
        accept=".md,text/markdown"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          try {
            const wf = await api("/workflows/import", { markdown: await f.text() });
            notify(`Imported ${wf.name} as a draft`);
            onChanged();
          } catch (err) {
            notify((err as Error).message);
          }
        }}
      />
    </label>
  );
}
function WorkflowEditor({ state: s, data, busy, copy, onSave, onCancel, onDiscardFix, canConfigure }: any) {
  const tools = toolIndex(s);
  // Members keep private workflows only; sharing with the workspace takes an admin.
  const [wf, setWf] = useState<Data>(() => ({ ...JSON.parse(JSON.stringify(data.draft)), ...(canConfigure ? {} : { visibility: "private" }) }));
  const [error, setError] = useState("");
  const set = (patch: Data) => setWf((w) => ({ ...w, ...patch }));
  const setStep = (i: number, patch: Data) => set({ steps: wf.steps.map((st: Data, n: number) => (n === i ? { ...st, ...patch } : st)) });
  const setInput = (i: number, patch: Data) => set({ inputs: wf.inputs.map((x: Data, n: number) => (n === i ? { ...x, ...patch } : x)) });
  const apps = [...new Set(tools.map((t) => t.app))];
  // Turn a fixed argument into a run input: a value captured once that should change each run.
  const makeInput = (i: number, key: string, value: string) => {
    const base = key.toLowerCase().replace(/[^a-z0-9_]/g, "_").replace(/^[^a-z]+/, "").slice(0, 36) || "value";
    let name = base;
    for (let n = 2; wf.inputs.some((x: Data) => x.name === name); n++) name = `${base}_${n}`;
    set({ inputs: [...wf.inputs, { name, description: `e.g. ${value}`.slice(0, 200), required: true }] });
    setStep(i, { args: { ...wf.steps[i].args, [key]: `{{input.${name}}}` } });
  };
  const fromAgent = !!data.proposal || (wf.source === "agent" && !wf.enabled);
  return (
    <form
      className="form-body wf-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (wf.steps.some((st: Data) => !st.tool)) return setError("Choose a tool for every step.");
        setError("");
        onSave(cleanWorkflow(wf));
      }}
    >
      {data.proposal && (
        <div className="info-row">
          <Workflow size={17} />
          <p>An agent proposed this after a run failed ({data.draft.stats?.lastError || "see the latest run"}). It finished the task with these calls; saving applies them to the workflow. Proposed by {data.proposal.proposedBy}, {when(data.proposal.proposedAt)}.</p>
          <button type="button" className="secondary compact" disabled={busy} onClick={onDiscardFix}>Turn down fix</button>
        </div>
      )}
      {fromAgent && (
        <div className="info-row">
          <LockKeyhole size={17} />
          <p>Check what each argument is. A <strong>fixed</strong> value is used on every run; if it should change from run to run, make it an input.</p>
        </div>
      )}
      <div className="form-grid">
        <Field label="Name"><input value={wf.name} onChange={(e) => set({ name: e.target.value })} required minLength={2} maxLength={80} placeholder="e.g. File and announce a bug" /></Field>
        <Field label="Description" hint="Shown to agents next to the workflow’s tool."><input value={wf.description} onChange={(e) => set({ description: e.target.value })} maxLength={300} /></Field>
      </div>

      <div className="wf-section">
        <div className="wf-section-head"><h3>Inputs</h3><small>Values given at each run. Use them in steps as <code>{"{{input.name}}"}</code>.</small></div>
        {wf.inputs.map((input: Data, i: number) => (
          <div className="wf-input" key={i}>
            <input aria-label="Input name" className="code-input" value={input.name} onChange={(e) => setInput(i, { name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} placeholder="name" required />
            <input aria-label="Input description" value={input.description} onChange={(e) => setInput(i, { description: e.target.value })} placeholder="What it is" />
            <label className="check-row"><input type="checkbox" checked={input.required !== false} onChange={(e) => setInput(i, { required: e.target.checked })} /> Required</label>
            <button type="button" className="icon-button" aria-label="Remove input" onClick={() => set({ inputs: wf.inputs.filter((_: Data, n: number) => n !== i) })}><Trash2 size={15} /></button>
          </div>
        ))}
        <button type="button" className="text-button add-row" disabled={wf.inputs.length >= 10} onClick={() => set({ inputs: [...wf.inputs, { name: `input_${wf.inputs.length + 1}`, description: "", required: true }] })}><Plus size={14} /> Add input</button>
      </div>

      <div className="wf-section">
        <div className="wf-section-head"><h3>Flow</h3><small>What this workflow does, drawn from the steps below. It updates as you edit.</small></div>
        <FlowDiagram workflow={wf} describe={describeFor(tools)} />
      </div>

      <div className="wf-section">
        <div className="wf-section-head"><h3>Steps</h3><small>Run in order. A failed step stops the run.</small></div>
        {!tools.some((t) => t.name !== "judge") && <div className="info-row"><LockKeyhole size={17} /><p>No tools are available yet. Connect an app and pass its test first.</p></div>}
        <ol className="wf-steps">
          {wf.steps.map((st: Data, i: number) => {
            const tool = tools.find((t) => t.name === st.tool);
            const props: Record<string, Data> = tool?.def.inputSchema?.properties || {};
            const required: string[] = tool?.def.inputSchema?.required || [];
            const keys = [...new Set([...Object.keys(props), ...Object.keys(st.args || {})])];
            const refs = [...wf.inputs.map((x: Data) => `{{input.${x.name}}}`), ...wf.steps.slice(0, i).map((p: Data) => `{{steps.${p.id}.text}}`), ...(st.forEach ? ["{{item}}"] : [])];
            return (
              <li className="wf-step" key={i}>
                <div className="wf-step-head">
                  <span className="wf-step-n">{i + 1}</span>
                  <input aria-label="Step id" className="code-input wf-step-id" value={st.id} onChange={(e) => setStep(i, { id: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} required />
                  <select aria-label="Tool" value={st.tool} onChange={(e) => setStep(i, { tool: e.target.value, args: {}, hint: undefined })} required>
                    <option value="">{st.hint ? `Choose a ${st.hint.app} tool…` : "Choose a tool…"}</option>
                    {apps.map((app) => (
                      <optgroup label={app} key={app}>
                        {tools.filter((t) => t.app === app).map((t) => <option value={t.name} key={t.name}>{t.def.title || t.def.name}</option>)}
                      </optgroup>
                    ))}
                  </select>
                  <button type="button" className="icon-button" aria-label={`Remove step ${i + 1}`} disabled={wf.steps.length === 1} onClick={() => set({ steps: wf.steps.filter((_: Data, n: number) => n !== i) })}><Trash2 size={15} /></button>
                </div>
                {st.hint && !st.tool && <p className="wf-hint">This template step needs {st.hint.app} ({st.hint.label.toLowerCase()}). Connect {st.hint.app} and test it, or choose another tool.</p>}
                {tool && (
                  <div className="wf-args">
                    {keys.length === 0 && <p className="muted">This tool takes no arguments.</p>}
                    {keys.map((key) => {
                      const value = st.args?.[key] ?? "";
                      const source = argSource(value);
                      return (
                        <div className="wf-arg" key={key}>
                          <span><code>{key}</code>{required.includes(key) && <em>required</em>}</span>
                          <div className="wf-arg-value">
                            <input aria-label={`${st.id} ${key}`} value={value} onChange={(e) => setStep(i, { args: { ...st.args, [key]: e.target.value } })} placeholder={props[key]?.description || props[key]?.type || ""} />
                            {source.kind !== "empty" && (
                              <small className={`wf-source is-${source.kind}`}>
                                {source.label}
                                {source.kind === "fixed" && wf.inputs.length < 10 && <button type="button" className="text-button" onClick={() => makeInput(i, key, String(value))}>Make it an input</button>}
                              </small>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {refs.length > 0 && (
                      <div className="wf-refs">
                        <small>Insert:</small>
                        {refs.map((r: string) => <button type="button" key={r} className="ref-chip" onClick={() => copy(r, "Reference")}>{r}</button>)}
                      </div>
                    )}
                  </div>
                )}
                {st.tool && <StepOptions step={st} writes={stepChanges(st, tool?.def)} onChange={(patch) => setStep(i, patch)} />}
              </li>
            );
          })}
        </ol>
        <button type="button" className="text-button add-row" disabled={wf.steps.length >= 20} onClick={() => set({ steps: [...wf.steps, { id: `step_${wf.steps.length + 1}`, tool: "", args: {} }] })}><Plus size={14} /> Add step</button>
      </div>

      <WorkflowSettings wf={wf} set={set} canConfigure={canConfigure} />

      <label className="check-row"><input type="checkbox" checked={!!wf.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Enable: agents can call it as <code>workflow__…</code>{wf.visibility === "private" ? " (only yours)" : " and members can run it"}{wf.schedule ? ", and the schedule starts" : ""}</label>
      {error && <div className="error">{error}</div>}
      <FormActions busy={busy} onCancel={onCancel} label="Save workflow" />
    </form>
  );
}
// One finished run: the flow with each step coloured, what went in and came out of it, what the
// workflow remembers, and, for a run a restart interrupted, a way to carry on.
function RunDetail({ run, workflow, describe, me, canConfigure, onDone }: { run: Data; workflow?: Data; describe: Describe; me: string; canConfigure: boolean; onDone: () => void }) {
  const [logs, setLogs] = useState<Data[] | null>(null);
  const [saved, setSaved] = useState<Data[]>([]);
  const [shown, setShown] = useState<Data>(run);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = () => {
    api(`/workflows/runs/${shown.id}/steps`).then(setLogs, () => setLogs([]));
    if (workflow) api(`/workflows/${workflow.id}/state`).then(setSaved, () => setSaved([]));
  };
  useEffect(load, [shown.id]);
  const notes: Record<string, StepNote> = {};
  (shown.steps || []).forEach((st: Data, i: number) => {
    const l = logs?.find((x) => x.idx === i);
    notes[st.id] = { status: st.status, ms: st.ms, note: st.note, cached: st.cached, items: st.items, error: st.error, input: l?.input || undefined, output: l?.output || undefined };
  });
  const shape = workflow || { inputs: [], steps: (shown.steps || []).map((st: Data) => ({ id: st.id, tool: st.tool })) };
  const canResume = shown.status === "interrupted" && shown.resumable && shown.user === me;
  const canCancel = ["queued", "running", "waiting"].includes(shown.status) && (shown.user === me || canConfigure);
  const manage = !!workflow && (canConfigure || (workflow.visibility === "private" && workflow.createdBy === me));
  const forget = async () => {
    await api(`/workflows/${workflow!.id}/state`, {}, "DELETE");
    setSaved([]);
  };
  const memory = saved.length > 0 && (
    <>
      <small>Saved now</small>
      {saved.map((x) => <div className="flow-mem-row" key={x.key}><code>{x.key}</code><small>{x.preview}{x.size > 300 ? "…" : ""}</small></div>)}
      {manage && <button className="compact secondary" onClick={() => void forget()}>Forget these</button>}
    </>
  );
  return (
    <div className="form-body">
      <div className="wf-section-head"><Status value={shown.status} /><small>{({ agent: "Agent", schedule: "Schedule", workflow: "Workflow" } as Data)[shown.trigger] || "Console"} · {shown.user} · {when(shown.createdAt)}{shown.saved ? ` · ${shown.saved.calls} calls, ≈${compact(shown.saved.tokens)} tokens kept out of agent context` : ""}</small></div>
      {canCancel && (
        <div className="info-row">
          <Clock3 size={17} />
          <p>{shown.status === "waiting" ? "Waiting for a decision (up to a day)." : shown.status === "queued" ? "Waiting for a free slot. Each workspace runs a few workflows at a time." : "Running."}{shown.durable ? " It carries on by itself, even across restarts." : ""}</p>
          <button className="text-button" disabled={busy} onClick={async () => {
            setBusy(true);
            try {
              await api(`/workflows/runs/${shown.id}/cancel`, {});
              setShown({ ...shown, status: "cancelled" });
              onDone();
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}>Stop this run</button>
        </div>
      )}
      {shown.status === "failed" && shown.error && !(shown.steps || []).some((st: Data) => st.error) && <div className="info-row"><X size={17} /><p>{shown.error}</p></div>}
      {shown.status === "interrupted" && <div className="info-row"><LockKeyhole size={17} /><p>{canResume ? "The server restarted during this run. Continue picks it up from the step it had reached; the step that was running starts again, so check it didn’t already take effect." : "The server restarted during this run, and there is nothing to continue from. Start the workflow again."}</p></div>}
      <FlowDiagram workflow={shape} describe={describe} notes={notes} memory={memory || undefined} />
      {logs && !logs.length && shown.steps?.length > 0 && <p className="muted">No step data was kept for this run: the workflow keeps none, or this run is older than its latest ten.</p>}
      {error && <div className="error">{error}</div>}
      {canResume && (
        <div className="form-footer">
          <button className="primary" disabled={busy} onClick={async () => {
            setBusy(true);
            setError("");
            try {
              const out = await api(`/workflows/runs/${shown.id}/continue`, {});
              setShown({ ...shown, status: out.status, resumable: false, steps: out.steps });
              onDone();
              load();
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}>{busy ? "Continuing…" : "Continue this run"}</button>
        </div>
      )}
    </div>
  );
}
function RunWorkflow({ workflow, onDone, runPath, initial }: { workflow: Data; onDone: () => void; runPath?: string; initial?: Record<string, string> }) {
  const [values, setValues] = useState<Record<string, string>>(() => ({ ...(initial || {}) }));
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<Data | null>(null);
  const [kept, setKept] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [answer, setAnswer] = useState("");
  // The latest kept result (for example from a scheduled run), loaded only when asked to keep one.
  useEffect(() => {
    if (!workflow.keepLastResult || runPath) return;
    let live = true;
    api(`/workflows/${workflow.id}/result`).then((r) => live && setKept(r), () => undefined);
    return () => {
      live = false;
    };
  }, [workflow.id, workflow.keepLastResult]);
  // What this run may cost, kept up to date as the inputs are filled in.
  const [cost, setCost] = useState("");
  useEffect(() => {
    if (runPath || !workflow.id) return;
    let live = true;
    const timer = setTimeout(() => void api(`/workflows/${workflow.id}/estimate`, { inputs: values }).then((r) => live && setCost(r.text), () => undefined), 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [workflow.id, JSON.stringify(values)]);
  const shown = result || kept;
  return (
    <form
      className="form-body"
      onSubmit={async (e) => {
        e.preventDefault();
        setRunning(true);
        setError("");
        setResult(null);
        try {
          setResult(await api(runPath || `/workflows/${workflow.id}/run`, { inputs: values }));
          onDone();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setRunning(false);
        }
      }}
    >
      {!workflow.enabled && <div className="info-row"><LockKeyhole size={17} /><p>Draft. Run it here to test it.</p></div>}
      {workflow.description && <p className="muted">{workflow.description}</p>}
      <RunFields workflow={workflow} values={values} setValues={setValues} />
      {cost && !result && <p className="muted">{cost}</p>}
      {error && <div className="error">{error}</div>}
      {result && (
        <div className="run-result">
          <ol>
            {result.steps.map((st: Data) => (
              <li key={st.id} className={`run-${st.status}`}>
                <span className="run-dot" />
                <code>{st.id}</code>
                <span className="muted">{st.tool}{st.items !== undefined ? ` · ${st.items} items` : ""}</span>
                <span className="run-ms">{st.status === "skipped" ? st.note || "skipped" : st.note || `${st.ms} ms`}</span>
                {st.error && <p>{st.error}</p>}
              </li>
            ))}
          </ol>
        </div>
      )}
      {result?.status === "running" && (
        <div className="info-row">
          <LoaderCircle size={17} className="spin" />
          <p>Still running. It carries on by itself, even if you close this or the server restarts, and appears under Recent runs when it finishes.</p>
          <button type="button" className="secondary compact" disabled={running} onClick={async () => {
            try {
              const next = await api(`/workflows/runs/${result.runId}`);
              if (next.status !== "running" && next.status !== "queued") setResult({ ...result, ...next });
            } catch (err) {
              setError((err as Error).message);
            }
          }}>Check now</button>
          <button type="button" className="text-button" onClick={async () => {
            try {
              await api(`/workflows/runs/${result.runId}/cancel`, {});
              setResult({ ...result, status: "cancelled" });
              onDone();
            } catch (err) {
              setError((err as Error).message);
            }
          }}>Stop it</button>
        </div>
      )}
      {result?.status === "cancelled" && <div className="info-row"><X size={17} /><p>Stopped. Steps that had already run stay done.</p></div>}
      {result?.status === "waiting" && (
        <div className="wf-section wf-decision">
          <div className="wf-section-head"><h3>Your decision</h3><small>The workflow paused here and goes on with your answer.</small></div>
          <pre className="code-block wf-text">{result.question}</pre>
          {result.returns && <small className="muted">Answer with {result.returns}.</small>}
          <textarea aria-label="Your answer" value={answer} onChange={(e) => setAnswer(e.target.value)} rows={3} />
          <div>
            <button
              type="button"
              className="secondary"
              disabled={running || !answer.trim()}
              onClick={async () => {
                setRunning(true);
                setError("");
                try {
                  setResult(await api(`/workflows/runs/${result.runId}/resume`, { answer }));
                  setAnswer("");
                  onDone();
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setRunning(false);
                }
              }}
            >
              Continue
            </button>
          </div>
        </div>
      )}
      {shown && shown.status !== "waiting" && (shown.data != null || shown.output) && (
        <div className="wf-section">
          <div className="wf-section-head"><h3>Result</h3>{!result && kept && <small>Kept from {when(kept.createdAt)}</small>}</div>
          <ResultView workflow={workflow} data={shown.data ?? undefined} text={shown.output} />
        </div>
      )}
      <div className="form-footer">
        <button className="primary" disabled={running}>{running ? <LoaderCircle size={15} className="spin" /> : <Play size={13} />} {result ? "Run again" : "Run workflow"}</button>
      </div>
    </form>
  );
}

// ── APIs ──────────────────────────────────────────────────────────────────────
const authLabels: Record<string, string> = { bearer: "Bearer token", header: "Header", query: "Query parameter", basic: "Basic auth", none: "No key" };
const presetApiDraft = (p: ApiPreset): Data => ({
  _preset: p,
  name: p.name,
  description: p.description,
  baseUrl: p.baseUrl,
  docsUrl: p.docsUrl,
  auth: p.auth,
  authName: p.authName,
  headers: p.headers || {},
  bodyFormat: p.bodyFormat || "json",
  access: "read",
  enabled: true,
});
const hostOf = (url: string) => {
  try {
    return new URL(url.replace(/\{[^}]+\}/g, "x")).hostname;
  } catch {
    return "";
  }
};
// A saved API takes its preset's look when it is on the preset's host ({placeholders} match one label).
const presetForApi = (a: Data) => {
  const host = hostOf(a.baseUrl);
  return apiPresets.find((p) => {
    const pattern = p.baseUrl.split("/")[2].split(/\{[^}]+\}/).map((part) => part.replace(/[.*+?^$()|[\]\\]/g, "\\$&")).join("[^.]+");
    return new RegExp(`^${pattern}$`, "i").test(host);
  });
};
// Brand mark first, then the logo fetched from the API's site, then a monogram.
function ApiLogo({ a }: { a: Data }) {
  if (a.channel) return <SocialLogo id={a.channel.provider} name={a.name} />;
  const preset = presetForApi(a);
  if (preset && brands[`api-${preset.id}`]) return <BrandTile id={`api-${preset.id}`} name={a.name} />;
  if (a.logo)
    return (
      <div className="app-icon logo" title={a.name}>
        <img src={a.logo} alt={`${a.name} logo`} width={22} height={22} />
      </div>
    );
  return <BrandTile id={`api-${preset?.id || a.id}`} name={a.name} />;
}
function KeyState({ a }: { a: Data }) {
  if (a.auth === "none") return <span className="api-chip">No key needed</span>;
  return a.hasKey ? <span className="api-chip"><KeyRound size={12} />{a.keyHint ? `••••${a.keyHint}` : "Key saved"}</span> : <span className="api-chip warn">No key</span>;
}
function ApiForm({ data: d, busy, onSave, onCancel }: any) {
  const preset: ApiPreset | undefined = d?._preset;
  const [auth, setAuth] = useState(d?.auth || "bearer");
  const headerText = Object.entries(d?.headers || {}).map(([k, v]) => `${k}: ${v}`).join("\n");
  const [error, setError] = useState("");
  const [docsMode, setDocsMode] = useState(d?.docsSource === "pasted" ? "paste" : "url");
  const [access, setAccess] = useState(d?.access || "read");
  const [baseUrl, setBaseUrl] = useState(d?.baseUrl || "");
  const sameHost = (() => {
    try {
      return !d?.baseUrl || new URL(baseUrl).origin === new URL(d.baseUrl).origin;
    } catch {
      return true;
    }
  })();
  return (
    <form
      className="form-body"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        if (/[{}]/.test(baseUrl)) return setError("Replace the {placeholders} in the base URL with your account’s values.");
        const headers: Data = {};
        for (const line of String(f.get("headers") || "").split("\n")) {
          if (!line.trim()) continue;
          const at = line.indexOf(":");
          if (at < 1) return setError(`Write each header as "Name: value" (${line.trim()})`);
          headers[line.slice(0, at).trim()] = line.slice(at + 1).trim();
        }
        setError("");
        onSave({
          headers,
          bodyFormat: f.get("bodyFormat") || "json",
          name: f.get("name"),
          description: f.get("description") || "",
          baseUrl,
          docsUrl: docsMode === "url" ? f.get("docsUrl") || "" : d?.docsUrl || "",
          ...(docsMode === "paste" && String(f.get("docsText") || "").trim() ? { docsText: f.get("docsText") } : {}),
          auth,
          authName: f.get("authName") || "X-API-Key",
          ...(f.get("key") ? { key: f.get("key") } : {}),
          access,
          enabled: f.get("enabled") === "on",
        });
      }}
    >
      {preset && (
        <div className="preset-notes">
          <div className="info-row">
            <KeyRound size={17} />
            <div>
              <p>{preset.keyHint}</p>
              {preset.note && <p>{preset.note}</p>}
            </div>
          </div>
        </div>
      )}
      <div className="form-grid">
        <Field label="Name"><input name="name" defaultValue={d?.name || ""} required minLength={2} maxLength={80} autoFocus={!preset} placeholder="e.g. Stripe, Billing API" /></Field>
        <Field label="What it’s for" hint="Optional. Agents see it."><input name="description" defaultValue={d?.description || ""} maxLength={300} placeholder="e.g. Invoices and customers" /></Field>
      </div>
      <Field label="Base URL" hint={/[{}]/.test(baseUrl) ? "Replace the parts in {braces} with your account’s values." : "HTTPS. Requests stay under this address."}>
        <input type="url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} required placeholder="https://api.example.com/v1" className="code-input" />
      </Field>
      <div className="field">
        <span>Documentation</span>
        <div className="segmented" role="radiogroup" aria-label="Documentation source">
          {[["url", "Docs URL"], ["paste", "Paste docs"]].map(([v, l]) => (
            <button type="button" role="radio" aria-checked={docsMode === v} className={docsMode === v ? "active" : ""} key={v} onClick={() => setDocsMode(v)}>{l}</button>
          ))}
        </div>
        {docsMode === "url" ? (
          <input name="docsUrl" type="url" defaultValue={d?.docsUrl || ""} placeholder="https://api.example.com/openapi.json" className="code-input" />
        ) : (
          <textarea name="docsText" rows={6} className="code-input" placeholder="Paste an OpenAPI spec (JSON or YAML) or the docs as text" />
        )}
        <small>{docsMode === "url" ? "An OpenAPI spec works best; any docs page is fine." : "For private APIs. Up to 200 KB."}</small>
      </div>
      <div className="form-grid">
        <Field label="Authentication">
          <select value={auth} onChange={(e) => setAuth(e.target.value)}>
            {Object.entries(authLabels).map(([v, l]) => <option value={v} key={v}>{v === "none" ? "No key" : l}</option>)}
          </select>
        </Field>
        {(auth === "header" || auth === "query") && (
          <Field label={auth === "header" ? "Header name" : "Parameter name"}>
            <input name="authName" defaultValue={d?.authName || (auth === "header" ? "X-API-Key" : "api_key")} required pattern="[A-Za-z0-9!#$%&'*+.^_`|~\-]{1,64}" className="code-input" />
          </Field>
        )}
      </div>
      {auth !== "none" && (
        <Field
          label={d?.hasKey && sameHost ? "Replace key" : "Key"}
          hint={
            d?.hasKey && !sameHost
              ? "This moves the API to another host, so the saved key will be discarded. Enter the key for the new host."
              : d?.hasKey
                ? `A key ending ${d.keyHint || "…"} is saved. Leave blank to keep it.`
                : auth === "basic"
                  ? "Enter as user:password. Encrypted on the server and never shown again."
                  : "Encrypted on the server and never shown again."
          }
        >
          <input name="key" type="password" autoComplete="new-password" maxLength={4096} required={!d?.hasKey || !sameHost} autoFocus={!!preset} placeholder={d?.hasKey && sameHost ? "Leave blank to keep the saved key" : "Paste the key"} />
        </Field>
      )}
      <div className="field">
        <span>Agent access</span>
        <div className="access-options" role="radiogroup" aria-label="Agent access">
          {[
            ["read", "Read only", "GET and HEAD requests."],
            ["write", "Read and write", "Also POST, PUT, PATCH and DELETE. Agents can change data."],
          ].map(([v, l, h]) => (
            <button type="button" role="radio" aria-checked={access === v} className={`access-option ${access === v ? "active" : ""}`} key={v} onClick={() => setAccess(v)}>
              <strong>{l}</strong><small>{h}</small>
            </button>
          ))}
        </div>
      </div>
      <details className="advanced">
        <summary>Advanced{Object.keys(d?.headers || {}).length ? ` · ${Object.keys(d.headers).length} fixed ${Object.keys(d.headers).length === 1 ? "header" : "headers"}` : ""}{d?.bodyFormat === "form" ? " · form bodies" : ""}</summary>
        <Field label="Fixed headers" hint="One per line, as Name: value. No secrets here.">
          <textarea name="headers" rows={2} className="code-input" defaultValue={headerText} placeholder="Notion-Version: 2022-06-28" />
        </Field>
        <Field label="Request body format">
          <select name="bodyFormat" defaultValue={d?.bodyFormat || "json"}>
            <option value="json">JSON</option>
            <option value="form">Form-encoded (Stripe, Twilio)</option>
          </select>
        </Field>
      </details>
      <label className="check-row"><input type="checkbox" name="enabled" defaultChecked={d?.enabled ?? true} /> Available to agents</label>
      {error && <div className="error">{error}</div>}
      <FormActions busy={busy} onCancel={onCancel} label={d?.id ? "Save API" : preset ? `Connect ${preset.name}` : "Add API"} />
    </form>
  );
}
function ApiDetail({ api: a, busy, canConfigure, onEdit, onDelete, onRefreshDocs, onReconnect }: any) {
  const [tab, setTab] = useState(a.endpointCount ? "endpoints" : "try");
  const [docs, setDocs] = useState<Data | null>(null);
  const [filter, setFilter] = useState("");
  const methods = a.access === "write" ? ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] : ["GET", "HEAD"];
  const [method, setMethod] = useState("GET");
  const [path, setPath] = useState("/");
  const [query, setQuery] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Data | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api(`/apis/${a.id}/docs`).then(setDocs, () => setDocs({ endpoints: [], docs: "" }));
  }, [a.id, a.docsFetchedAt]);
  const endpoints: Data[] = (docs?.endpoints || []).filter((e: Data) => `${e.method} ${e.path} ${e.summary}`.toLowerCase().includes(filter.toLowerCase()));
  const send = async () => {
    setSending(true);
    setError("");
    setResult(null);
    try {
      const q: Data = {};
      for (const line of query.split("\n")) {
        const at = line.indexOf("=");
        if (line.trim() && at > 0) q[line.slice(0, at).trim()] = line.slice(at + 1).trim();
      }
      let parsed: unknown;
      if (body.trim() && !["GET", "HEAD"].includes(method)) {
        try {
          parsed = JSON.parse(body);
        } catch {
          throw new Error("The body must be valid JSON.");
        }
      }
      setResult(await api(`/apis/${a.id}/request`, { method, path, query: q, ...(parsed !== undefined ? { body: parsed } : {}) }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="form-body api-detail">
      <div className="skill-facts">
        <ApiLogo a={a} />
        <div><small>Base URL</small><code>{a.baseUrl}</code></div>
        <div><small>{a.channel ? "Account" : "Key"}</small><span>{a.channel ? (a.channel.error ? "Reconnect needed" : a.channel.handle || a.channel.account) : <>{authLabels[a.auth]} · <KeyState a={a} /></>}</span></div>
        <div><small>Agents</small><span>{a.enabled ? (a.access === "write" ? "Read and write" : "Read only") : "Off"}</span></div>
        <div><small>Docs</small><span>{a.docsFormat ? `${a.docsFormat}${a.docsFetchedAt ? ` · ${when(a.docsFetchedAt)}` : ""}` : "None"}</span></div>
        {canConfigure && (
          <div className="api-actions">
            {a.channel ? <button className="secondary compact" disabled={busy} onClick={() => onReconnect(a.channel.provider)}>Reconnect</button> : <>
              {a.docsUrl && <button className="secondary compact" disabled={busy} onClick={onRefreshDocs}>Refresh docs</button>}
              <button className="secondary compact" onClick={onEdit}>Edit</button>
            </>}
            <button className="icon-button" aria-label={`Remove ${a.name}`} onClick={onDelete}><Trash2 size={15} /></button>
          </div>
        )}
      </div>
      {a.docsError && <div className="error">{a.docsError}</div>}
      <div className="segmented" role="tablist" aria-label="API sections">
        {[["endpoints", `Endpoints${a.endpointCount ? ` · ${a.endpointCount}` : ""}`], ["docs", "Docs"], ["try", "Try a request"]].map(([v, l]) => (
          <button type="button" role="tab" aria-selected={tab === v} className={tab === v ? "active" : ""} key={v} onClick={() => setTab(v)}>{l}</button>
        ))}
      </div>
      {tab === "endpoints" && (
        <div className="api-endpoints">
          {docs?.endpoints?.length ? (
            <>
              <div className="search-box"><Search size={16} /><input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter endpoints…" aria-label="Filter endpoints" /></div>
              <div className="endpoint-list">
                {endpoints.slice(0, 300).map((e, i) => (
                  <button type="button" key={i} className="endpoint" disabled={!methods.includes(e.method)} title={methods.includes(e.method) ? "Try this request" : "Writes are not allowed for this API"} onClick={() => { setMethod(e.method); setPath(e.path); setTab("try"); }}>
                    <b className={`verb ${e.method.toLowerCase()}`}>{e.method}</b>
                    <code>{e.path}</code>
                    <span>{e.summary}</span>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="muted">Add an OpenAPI spec to list endpoints here.</p>
          )}
        </div>
      )}
      {tab === "docs" && <div className="skill-doc">{docs?.docs ? <pre className="api-docs">{docs.docs}</pre> : <p className="muted">No documentation stored.</p>}</div>}
      {tab === "try" && (
        <div className="api-try">
          <div className="api-line">
            <select aria-label="Method" value={method} onChange={(e) => setMethod(e.target.value)}>{methods.map((m) => <option key={m}>{m}</option>)}</select>
            <div className="api-path"><span>{a.baseUrl.replace(/\/$/, "")}</span><input aria-label="Path" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/resource" /></div>
            <button className="primary" disabled={sending || !a.enabled} onClick={send}>{sending ? <LoaderCircle size={15} className="spin" /> : "Send"}</button>
          </div>
          <div className="form-grid">
            <label className="field"><span>Query</span><textarea rows={3} className="code-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={"limit=10\nstatus=open"} /></label>
            <label className="field"><span>JSON body</span><textarea rows={3} className="code-input" value={body} onChange={(e) => setBody(e.target.value)} disabled={["GET", "HEAD"].includes(method)} placeholder={["GET", "HEAD"].includes(method) ? "Not sent with GET or HEAD" : '{ "amount": 500 }'} /></label>
          </div>
          <p className="muted">Sent from the server with your saved key.</p>
          {error && <div className="error">{error}</div>}
          {result && (
            <div className="api-response">
              <div className="api-response-head"><span className={`http ${result.status < 300 ? "ok" : result.status < 500 ? "warn" : "bad"}`}>{result.status}</span><span className="muted">{result.ms} ms{result.contentType ? ` · ${result.contentType.split(";")[0]}` : ""}{result.truncated ? " · truncated" : ""}</span></div>
              <pre>{typeof result.body === "string" ? result.body : JSON.stringify(result.body, null, 2)}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
