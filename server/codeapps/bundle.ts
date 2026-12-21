import { build, type Plugin } from "esbuild";
import { posix } from "node:path";
import type { Files } from "./service.js";

// ── npm packages ─────────────────────────────────────────────────────────────
// An app may import packages by name (import { format } from "date-fns", or "date-fns@3.6.0").
// When it saves, they are fetched from esm.sh (and only from there) and bundled with the app's own
// files into one module, which the runner loads instead of the files. The runner never fetches.
// An app with no package imports is left as it is.

const BARE = /(?:\bimport\s*(?:[\w*{}\s,]+\s*from\s*)?|\bexport\s*[\w*{}\s,]*\s*from\s*|\bimport\s*\(\s*)["']([^"'./][^"']*)["']/g;
const PKG_HOST = "esm.sh";
const MAX_FETCHED = 20_000_000;
const MAX_MODULES = 2000;
export const MAX_BUNDLE = 10_000_000;

// Tests swap this out; in production it is fetch with a timeout.
let fetchPackage = async (url: string) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { "user-agent": "OrbytLink-bundler" } });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return { url: r.url || url, text: await r.text() };
};
export const setPackageFetch = (f: typeof fetchPackage) => (fetchPackage = f);
const cache = new Map<string, Promise<{ url: string; text: string }>>();

const LOADERS: Record<string, "js" | "json" | "text"> = { js: "js", mjs: "js", json: "json" };

export function packageImports(files: Files) {
  const found = new Set<string>();
  for (const [path, content] of Object.entries(files)) {
    if (!/\.(m?js)$/.test(path)) continue;
    for (const m of content.matchAll(BARE)) if (!m[1].startsWith("cloudflare:")) found.add(m[1]);
  }
  return [...found];
}

export async function bundleApp(files: Files): Promise<string | undefined> {
  const packages = packageImports(files);
  if (!packages.length) return;
  for (const p of packages) if (p.startsWith("node:")) throw bundleError(`${p}: Node's own modules aren't available to apps. Use Web APIs, or an npm package that works in browsers.`);
  let fetched = 0,
    modules = 0;
  const plugin: Plugin = {
    name: "orbytlink-app",
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === "entry-point") return { path: "app.js", namespace: "app" };
        if (args.path.startsWith("cloudflare:")) return { path: args.path, external: true };
        // Inside a package: relative and absolute paths are on esm.sh.
        if (args.namespace === "pkg") return pkgPath(new URL(args.path, args.importer).toString());
        if (/^https?:\/\//.test(args.path)) return pkgPath(args.path);
        if (args.path.startsWith(".")) {
          const path = posix.normalize(posix.join(posix.dirname(args.importer), args.path));
          if (!(path in files)) return { errors: [{ text: `${args.importer} imports ${args.path}, but the app has no ${path}` }] };
          return { path, namespace: "app" };
        }
        if (args.path.startsWith("/")) return { errors: [{ text: `${args.importer}: import app files with a relative path (./${args.path.slice(1)})` }] };
        return pkgPath(`https://${PKG_HOST}/${args.path}?target=es2022`);
      });
      b.onLoad({ filter: /.*/, namespace: "app" }, (args) => ({ contents: files[args.path], loader: LOADERS[args.path.split(".").pop()!.toLowerCase()] ?? "text", resolveDir: "/" }));
      b.onLoad({ filter: /.*/, namespace: "pkg" }, async (args) => {
        if (++modules > MAX_MODULES) return { errors: [{ text: `The packages need more than ${MAX_MODULES} modules` }] };
        let got = cache.get(args.path);
        if (!got) {
          got = fetchPackage(args.path);
          cache.set(args.path, got);
          got.catch(() => cache.delete(args.path));
        }
        try {
          const { text } = await got;
          fetched += text.length;
          if (fetched > MAX_FETCHED) return { errors: [{ text: "The packages are too large (over 20 MB)" }] };
          return { contents: text, loader: /\.json(\?|$)/.test(args.path) ? "json" : "js" };
        } catch (error) {
          return { errors: [{ text: `Could not fetch ${args.path}: ${(error as Error).message}` }] };
        }
      });
    },
  };
  try {
    const out = await build({
      entryPoints: ["app.js"],
      bundle: true,
      write: false,
      format: "esm",
      platform: "neutral",
      target: "es2022",
      mainFields: ["browser", "module", "main"],
      conditions: ["workerd", "worker", "browser"],
      minifyWhitespace: true,
      logLevel: "silent",
      plugins: [plugin],
    });
    const code = out.outputFiles[0].text;
    if (code.length > MAX_BUNDLE) throw bundleError(`With its packages the app is ${(code.length / 1e6).toFixed(1)} MB; at most ${MAX_BUNDLE / 1e6} MB`);
    return code;
  } catch (error) {
    if ((error as any).safe) throw error;
    const errors = (error as any).errors as { text: string; location?: { file: string; line: number } }[] | undefined;
    throw bundleError(`Bundling the app's packages failed: ${errors?.length ? errors.slice(0, 5).map((e) => `${e.location ? `${e.location.file}:${e.location.line}: ` : ""}${e.text}`).join("; ") : (error as Error).message}`);
  }
}

function pkgPath(url: string) {
  const u = new URL(url);
  if (u.protocol !== "https:" || u.hostname !== PKG_HOST) return { errors: [{ text: `Packages load only from ${PKG_HOST}: ${url}` }] };
  return { path: u.toString(), namespace: "pkg" };
}
function bundleError(message: string) {
  return Object.assign(new Error(message), { status: 400, safe: true });
}
