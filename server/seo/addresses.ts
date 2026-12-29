// Google wraps the links in its result pages in its own redirect (google.com/goto?url=<opaque id>), so
// a result's address reads "google.com". This puts the real one back, in one place: dfs.ts passes
// every answer through realAddresses() before it is cached or read, so search results, rank checks,
// competitors and AI sources all see the same thing.
//
//   1. DataForSEO is asked to resolve the redirects itself (askForAddresses; free, about half).
//   2. An older redirect that carries the address (google.com/url?q=https://…) is read directly.
//   3. Otherwise the site is taken from what Google shows beside the link: the breadcrumb
//      ("https://www.example.com › blog"), or a site name that the same page ties to one address.
//      The site is then known but not the exact page: `domain` is set and `url` is "".
//   4. Failing that the address is unknown: `domain` and `url` are "" and `unknownAddress` is true.
//      It is never recorded as google.com, and "not ranking" is never concluded from it.
const isGoogle = (host: string) => /^(www\.)?google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(host);
const parse = (v: unknown) => {
  try {
    return new URL(String(v));
  } catch {
    return undefined;
  }
};
export const isRedirect = (v: unknown) => {
  if (typeof v !== "string" || !v.includes("google.")) return false;
  const u = parse(v);
  return !!u && isGoogle(u.hostname) && (u.pathname === "/goto" || u.pathname === "/url");
};
function carried(v: string) {
  const u = parse(v)!;
  for (const k of ["url", "q"]) {
    const inner = u.searchParams.get(k);
    if (inner && /^https?:\/\//i.test(inner) && parse(inner) && !isRedirect(inner)) return inner;
  }
}
const HOST = /^(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+))(?=$|[\s/›>:])/i;
const hostIn = (v: unknown) => (typeof v === "string" ? HOST.exec(v.trim())?.[1].toLowerCase() : undefined);
// Names Google shows for sites everyone means the same thing by.
const KNOWN: Record<string, string> = {
  youtube: "youtube.com", reddit: "reddit.com", linkedin: "linkedin.com", facebook: "facebook.com", instagram: "instagram.com", tiktok: "tiktok.com",
  wikipedia: "wikipedia.org", quora: "quora.com", github: "github.com", medium: "medium.com", "stack overflow": "stackoverflow.com", g2: "g2.com", capterra: "capterra.com",
};
// "Reddit · r/CFP" and "YouTube · Some Channel" are pages of Reddit and YouTube.
const nameOf = (v: unknown) => (typeof v === "string" ? v.split("·")[0].trim().toLowerCase() : "");

function each(node: any, visit: (o: Record<string, any>) => void) {
  if (Array.isArray(node)) for (const x of node) each(x, visit);
  else if (node && typeof node === "object") {
    visit(node);
    for (const k in node) if (node[k] && typeof node[k] === "object") each(node[k], visit);
  }
}
// Links to a redirect inside text become their words alone, or the address when the redirect carries it.
const cleanText = (s: string) =>
  s.replace(/(!?)\[((?:[^[\]]|\[[^\]]*\])*)\]\((https?:\/\/(?:www\.)?google\.[^\s)]+)\)/g, (all, _bang, words, url) => {
    if (!isRedirect(url)) return all;
    const real = carried(url);
    return real ? `[${words}](${real})` : words;
  });

export function realAddresses<T extends { result?: any[] | null }>(tasks: T[]): T[] {
  for (const task of tasks) {
    if (!Array.isArray(task.result)) continue;
    // Which site each name on this page belongs to; a name used by two sites says nothing.
    const sites = new Map<string, string | null>();
    let wrapped = false;
    each(task.result, (o) => {
      if (isRedirect(o.url)) wrapped = true;
      const name = nameOf(o.website_name);
      const host = name && (hostIn(o.breadcrumb) ?? (o.url && !isRedirect(o.url) ? parse(o.url)?.hostname : undefined));
      if (host) sites.set(name, sites.has(name) && sites.get(name) !== host ? null : host);
    });
    each(task.result, (o) => {
      for (const k of ["markdown", "text"]) if (typeof o[k] === "string" && o[k].includes("google.")) o[k] = cleanText(o[k]);
      if (!wrapped || !isRedirect(o.url)) return;
      const url = carried(o.url);
      const name = nameOf(o.website_name ?? o.source);
      const host = url ? parse(url)!.hostname : (hostIn(o.breadcrumb) ?? hostIn(o.source) ?? sites.get(name) ?? KNOWN[name]);
      o.url = url ?? "";
      o.domain = host && !isGoogle(host) ? host : "";
      if (!o.domain) o.unknownAddress = true;
    });
  }
  return tasks;
}

// Google's result pages can be asked to come back with the redirects already resolved. Queued checks
// have it done for them.
export const askForAddresses = (path: string, body?: unknown[]) =>
  body && /^\/v3\/serp\/google\/organic\/live\//.test(path) ? body.map((b) => ({ ...(b as object), resolve_goto_urls: true })) : body;
