// ── Expressions in app manifests ─────────────────────────────────────────────
// Manifests decide things with small expressions: `row.step >= len(settings.steps)`,
// `t.bounced ? 'bounced' : 'replied'`, `filter(rows, r => r.position > 10)`. This is a tiny
// language of our own, parsed and evaluated here, never JavaScript: it can read the values it is
// given and call the functions listed below, and nothing else. No assignment, no globals, no
// prototype access, no loops except the bounded list functions, and a budget on work per evaluation.
//
// Text with {{ expression }} placeholders is a template (templateOf / renderTemplate).

export type Ast =
  | { t: "lit"; v: unknown }
  | { t: "arr"; items: Ast[] }
  | { t: "obj"; entries: [string, Ast][] }
  | { t: "id"; name: string }
  | { t: "get"; obj: Ast; key: Ast }
  | { t: "call"; name: string; args: Ast[] }
  | { t: "un"; op: string; a: Ast }
  | { t: "bin"; op: string; a: Ast; b: Ast }
  | { t: "cond"; c: Ast; a: Ast; b: Ast }
  | { t: "fn"; params: string[]; body: Ast };

export class ExprError extends Error {}

type Tok = { k: "num" | "str" | "id" | "op" | "end"; v: string; at: number };
const OPS = ["=>", "??", "&&", "||", "==", "!=", "<=", ">=", "(", ")", "[", "]", "{", "}", ",", ":", ".", "?", "!", "-", "+", "*", "/", "%", "<", ">"];
const MAX_SOURCE = 4000;

function tokenize(src: string, start = 0, stopAtClose = false): { toks: Tok[]; end: number } {
  const toks: Tok[] = [];
  let i = start,
    depth = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // In a template, `}}` at brace depth 0 ends the expression.
    if (stopAtClose && depth === 0 && src.startsWith("}}", i)) return { toks: [...toks, { k: "end", v: "", at: i }], end: i + 2 };
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i))!;
      toks.push({ k: "num", v: m[0], at: i });
      i += m[0].length;
      continue;
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1,
        out = "";
      for (; j < src.length && src[j] !== ch; j++) {
        if (src[j] === "\\" && j + 1 < src.length) {
          const n = src[++j];
          out += n === "n" ? "\n" : n === "t" ? "\t" : n;
        } else out += src[j];
      }
      if (j >= src.length) throw new ExprError(`Unclosed string at ${i}`);
      toks.push({ k: "str", v: out, at: i });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i))!;
      toks.push({ k: "id", v: m[0], at: i });
      i += m[0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new ExprError(`Unexpected "${ch}" at ${i}`);
    if (op === "{") depth++;
    if (op === "}") depth--;
    toks.push({ k: "op", v: op, at: i });
    i += op.length;
  }
  if (stopAtClose) throw new ExprError("A {{ placeholder }} is not closed");
  return { toks: [...toks, { k: "end", v: "", at: i }], end: i };
}

const BINARY: Record<string, number> = { "??": 2, "||": 3, "&&": 4, "==": 5, "!=": 5, "<": 6, "<=": 6, ">": 6, ">=": 6, "+": 7, "-": 7, "*": 8, "/": 8, "%": 8 };
const LITERALS: Record<string, unknown> = { true: true, false: false, null: null };
const BLOCKED = new Set(["__proto__", "constructor", "prototype"]);

function parseTokens(toks: Tok[]): Ast {
  let p = 0,
    depth = 0;
  const peek = (o = 0) => toks[p + o];
  const is = (v: string, o = 0) => peek(o).k === "op" && peek(o).v === v;
  const take = (v: string) => {
    if (!is(v)) throw new ExprError(`Expected "${v}" at ${peek().at}${peek().k === "end" ? " (end of expression)" : ` but found "${peek().v}"`}`);
    p++;
  };
  function expr(minBp = 0): Ast {
    if (++depth > 60) throw new ExprError("Expression nests too deeply");
    let left = prefix();
    for (;;) {
      const t = peek();
      if (t.k !== "op") break;
      if (t.v === "?" && minBp <= 1) {
        p++;
        const a = expr(0);
        take(":");
        const b = expr(1);
        left = { t: "cond", c: left, a, b };
        continue;
      }
      const bp = BINARY[t.v];
      if (bp === undefined || bp < minBp) break;
      p++;
      left = { t: "bin", op: t.v, a: left, b: expr(bp + (t.v === "??" ? 0 : 1)) };
    }
    depth--;
    return left;
  }
  function postfix(node: Ast): Ast {
    for (;;) {
      if (is(".")) {
        p++;
        const t = peek();
        if (t.k !== "id") throw new ExprError(`Expected a name after "." at ${t.at}`);
        p++;
        node = { t: "get", obj: node, key: { t: "lit", v: t.v } };
      } else if (is("[")) {
        p++;
        const key = expr(0);
        take("]");
        node = { t: "get", obj: node, key };
      } else return node;
    }
  }
  function lambda(): Ast | undefined {
    // x => body   or   (a, b) => body
    if (peek().k === "id" && is("=>", 1)) {
      const name = peek().v;
      p += 2;
      return { t: "fn", params: [name], body: expr(1) };
    }
    if (is("(")) {
      let q = 1;
      const params: string[] = [];
      while (toks[p + q]?.k === "id") {
        params.push(toks[p + q].v);
        q++;
        if (toks[p + q]?.k === "op" && toks[p + q].v === ",") q++;
        else break;
      }
      if (toks[p + q]?.v === ")" && toks[p + q + 1]?.v === "=>") {
        p += q + 2;
        return { t: "fn", params, body: expr(1) };
      }
    }
    return undefined;
  }
  function prefix(): Ast {
    const fn = lambda();
    if (fn) return fn;
    const t = peek();
    p++;
    if (t.k === "num") return postfix({ t: "lit", v: Number(t.v) });
    if (t.k === "str") return postfix({ t: "lit", v: t.v });
    if (t.k === "id") {
      if (Object.hasOwn(LITERALS, t.v)) return postfix({ t: "lit", v: LITERALS[t.v] });
      if (is("(")) {
        p++;
        const args: Ast[] = [];
        while (!is(")")) {
          args.push(expr(0));
          if (!is(")")) take(",");
        }
        take(")");
        return postfix({ t: "call", name: t.v, args });
      }
      return postfix({ t: "id", name: t.v });
    }
    if (t.k === "op") {
      if (t.v === "!" || t.v === "-") return { t: "un", op: t.v, a: expr(9) };
      if (t.v === "(") {
        const inner = expr(0);
        take(")");
        return postfix(inner);
      }
      if (t.v === "[") {
        const items: Ast[] = [];
        while (!is("]")) {
          items.push(expr(0));
          if (!is("]")) take(",");
        }
        take("]");
        return postfix({ t: "arr", items });
      }
      if (t.v === "{") {
        const entries: [string, Ast][] = [];
        while (!is("}")) {
          const k = peek();
          if (k.k !== "id" && k.k !== "str") throw new ExprError(`Expected a key at ${k.at}`);
          if (BLOCKED.has(k.v)) throw new ExprError(`"${k.v}" can't be a key`);
          p++;
          take(":");
          entries.push([k.v, expr(0)]);
          if (!is("}")) take(",");
        }
        take("}");
        return postfix({ t: "obj", entries });
      }
    }
    throw new ExprError(t.k === "end" ? "The expression ends too early" : `Unexpected "${t.v}" at ${t.at}`);
  }
  const ast = expr(0);
  if (peek().k !== "end") throw new ExprError(`Unexpected "${peek().v}" at ${peek().at}`);
  return ast;
}

const cache = new Map<string, Ast>();
export function parse(src: string): Ast {
  if (typeof src !== "string") throw new ExprError("An expression must be text");
  if (src.length > MAX_SOURCE) throw new ExprError(`An expression is at most ${MAX_SOURCE} characters`);
  let ast = cache.get(src);
  if (!ast) {
    ast = parseTokens(tokenize(src).toks);
    if (cache.size > 5000) cache.clear();
    cache.set(src, ast);
  }
  return ast;
}

// ── Templates ────────────────────────────────────────────────────────────────
export type Template = (string | Ast)[];
const templateCache = new Map<string, Template>();
export function templateOf(src: string): Template {
  let t = templateCache.get(src);
  if (t) return t;
  t = [];
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf("{{", i);
    if (open < 0) {
      t.push(src.slice(i));
      break;
    }
    if (open > i) t.push(src.slice(i, open));
    const { toks, end } = tokenize(src, open + 2, true);
    if (toks.length === 1) throw new ExprError("An empty {{ }} placeholder");
    t.push(parseTokens(toks));
    i = end;
  }
  if (templateCache.size > 5000) templateCache.clear();
  templateCache.set(src, t);
  return t;
}

// ── Evaluation ───────────────────────────────────────────────────────────────
export type Fn = (...args: unknown[]) => unknown;
export type Scope = { vars: Record<string, unknown>; fns?: Record<string, Fn> };
type Lambda = { __lambda: true; call: (...args: unknown[]) => unknown };
const isLambda = (v: unknown): v is Lambda => !!v && typeof v === "object" && (v as Lambda).__lambda === true;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v) && !isLambda(v);
const norm = (v: unknown) => (v === undefined ? null : v);
const list = (v: unknown, name: string): unknown[] => {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) throw new ExprError(`${name}() takes a list`);
  return v;
};
const fnArg = (v: unknown, name: string) => {
  if (!isLambda(v)) throw new ExprError(`${name}() takes a function like x => x.name`);
  return v.call;
};
const str = (v: unknown): string => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
const MAX_LIST = 100_000;

// Placeholders like {{first_name}} in user-written text (email bodies). Plain names only.
const VARIABLE = /\{\{\s*([a-z][a-z0-9_]{0,39})\s*\}\}/gi;
const ISO_DAY = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// Functions that read the outside world (the database, the clock) are given by the caller; these
// are pure. A durable workflow runs an expression that calls an impure one inside a checkpointed
// step, so replay gets the same answer.
export const PURE: Record<string, Fn> = {
  len: (v) => (typeof v === "string" || Array.isArray(v) ? v.length : isObj(v) ? Object.keys(v).length : 0),
  lower: (v) => str(v).toLowerCase(),
  upper: (v) => str(v).toUpperCase(),
  trim: (v) => str(v).trim(),
  string: (v) => str(v),
  number: (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  },
  round: (v, d = 0) => {
    const f = 10 ** Math.max(0, Math.min(10, Number(d) || 0));
    return Math.round(Number(v) * f) / f;
  },
  floor: (v) => Math.floor(Number(v)),
  abs: (v) => Math.abs(Number(v)),
  min: (...v) => Math.min(...(v.length === 1 && Array.isArray(v[0]) ? v[0] : v).map(Number)),
  max: (...v) => Math.max(...(v.length === 1 && Array.isArray(v[0]) ? v[0] : v).map(Number)),
  contains: (hay, needle) => (typeof hay === "string" ? hay.includes(str(needle)) : list(hay, "contains").some((x) => norm(x) === norm(needle))),
  starts_with: (s, p) => str(s).startsWith(str(p)),
  ends_with: (s, p) => str(s).endsWith(str(p)),
  replace: (s, a, b) => str(s).split(str(a)).join(str(b)),
  split: (s, sep) => str(s).split(str(sep)).slice(0, MAX_LIST),
  join: (l, sep = ", ") => list(l, "join").map(str).join(str(sep)),
  slice: (v, a, b) => (typeof v === "string" ? v.slice(Number(a) || 0, b === undefined ? undefined : Number(b)) : list(v, "slice").slice(Number(a) || 0, b === undefined ? undefined : Number(b))),
  first_word: (s) => str(s).trim().split(/\s+/)[0] || "",
  coalesce: (...v) => v.find((x) => x !== null && x !== undefined && x !== "") ?? null,
  keys: (o) => (isObj(o) ? Object.keys(o) : []),
  merge: (...objs) => Object.assign({}, ...objs.filter(isObj).map((o) => Object.fromEntries(Object.entries(o).filter(([k]) => !BLOCKED.has(k))))),
  unique: (l) => [...new Set(list(l, "unique").map((x) => (typeof x === "object" ? JSON.stringify(x) : x)))],
  flat: (l) => list(l, "flat").flat(),
  map: (l, f) => list(l, "map").map((x, i) => norm(fnArg(f, "map")(x, i))),
  filter: (l, f) => list(l, "filter").filter((x, i) => !!fnArg(f, "filter")(x, i)),
  find: (l, f) => norm(list(l, "find").find((x, i) => !!fnArg(f, "find")(x, i))),
  some: (l, f) => list(l, "some").some((x, i) => !!fnArg(f, "some")(x, i)),
  every: (l, f) => list(l, "every").every((x, i) => !!fnArg(f, "every")(x, i)),
  sum: (l, f) => list(l, "sum").reduce((s: number, x, i) => s + (Number(f === undefined ? x : fnArg(f, "sum")(x, i)) || 0), 0),
  sort_by: (l, f) => [...list(l, "sort_by")].sort((a, b) => {
    const x = fnArg(f, "sort_by")(a) as any,
      y = fnArg(f, "sort_by")(b) as any;
    return x === y ? 0 : x === null || x === undefined ? -1 : y === null || y === undefined ? 1 : x < y ? -1 : 1;
  }),
  json: (v) => JSON.stringify(v ?? null),
  parse_json: (s) => {
    try {
      return JSON.parse(str(s));
    } catch {
      return null;
    }
  },
  date: (ms) => (Number.isFinite(Number(ms)) ? new Date(Number(ms)).toISOString() : null),
  day_of: (ms) => (Number.isFinite(Number(ms)) ? ISO_DAY(Number(ms)) : null),
  // {{name}} placeholders in text a person wrote, filled from an object; missing ones are empty.
  render: (text, values) => {
    const v = isObj(values) ? Object.fromEntries(Object.entries(values).map(([k, x]) => [k.toLowerCase(), x])) : {};
    return str(text).replace(VARIABLE, (_m, key: string) => (Object.hasOwn(v, key.toLowerCase()) ? str(v[key.toLowerCase()]) : ""));
  },
  // The {{name}} placeholders a text uses.
  vars: (text) => [...new Set([...str(text).matchAll(VARIABLE)].map((m) => m[1].toLowerCase()))],
};
// Given by the runtime: they read the clock, the app's data or its configuration.
export const IMPURE = new Set(["now", "today", "count", "lookup", "count_events", "running"]);
export const CONTEXT_FNS = new Set([...IMPURE, "days", "hours", "minutes", "link"]);
export const KNOWN_FNS = new Set([...Object.keys(PURE), ...CONTEXT_FNS]);

// Whether evaluating this reads the outside world (so a workflow must checkpoint it).
export function isImpure(ast: Ast | Template): boolean {
  if (Array.isArray(ast)) return ast.some((p) => typeof p !== "string" && isImpure(p));
  switch (ast.t) {
    case "lit":
    case "id":
      return false;
    case "arr":
      return ast.items.some(isImpure);
    case "obj":
      return ast.entries.some(([, v]) => isImpure(v));
    case "get":
      return isImpure(ast.obj) || isImpure(ast.key);
    case "call":
      return IMPURE.has(ast.name) || ast.args.some(isImpure);
    case "un":
      return isImpure(ast.a);
    case "bin":
      return isImpure(ast.a) || isImpure(ast.b);
    case "cond":
      return isImpure(ast.c) || isImpure(ast.a) || isImpure(ast.b);
    case "fn":
      return isImpure(ast.body);
  }
}
// Names of the functions and top-level variables an expression uses (for manifest checks).
export function namesIn(ast: Ast | Template, out = { fns: new Set<string>(), vars: new Set<string>() }, bound = new Set<string>()) {
  if (Array.isArray(ast)) {
    for (const p of ast) if (typeof p !== "string") namesIn(p, out, bound);
    return out;
  }
  const walk = (a: Ast) => namesIn(a, out, bound);
  switch (ast.t) {
    case "id":
      if (!bound.has(ast.name)) out.vars.add(ast.name);
      break;
    case "arr":
      ast.items.forEach(walk);
      break;
    case "obj":
      ast.entries.forEach(([, v]) => walk(v));
      break;
    case "get":
      walk(ast.obj);
      walk(ast.key);
      break;
    case "call":
      out.fns.add(ast.name);
      ast.args.forEach(walk);
      break;
    case "un":
      walk(ast.a);
      break;
    case "bin":
      walk(ast.a);
      walk(ast.b);
      break;
    case "cond":
      walk(ast.c);
      walk(ast.a);
      walk(ast.b);
      break;
    case "fn":
      namesIn(ast.body, out, new Set([...bound, ...ast.params]));
      break;
  }
  return out;
}

// == and the ordering operators, shared with filters compiled to SQL (filter.ts) so both agree.
export const equalValues = (a: unknown, b: unknown) =>
  a === b || (typeof a === "object" && typeof b === "object" && a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b));
export function compareValues(op: string, a: unknown, b: unknown): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return false;
  const x = a as any,
    y = b as any;
  return op === "<" ? x < y : op === "<=" ? x <= y : op === ">" ? x > y : op === ">=" ? x >= y : false;
}

export function evaluate(ast: Ast, scope: Scope, budget = { left: 200_000 }): unknown {
  if (--budget.left < 0) throw new ExprError("The expression did too much work");
  const ev = (a: Ast) => evaluate(a, scope, budget);
  switch (ast.t) {
    case "lit":
      return ast.v;
    case "arr":
      return ast.items.map((x) => norm(ev(x)));
    case "obj":
      return Object.fromEntries(ast.entries.map(([k, v]) => [k, norm(ev(v))]));
    case "id":
      return Object.hasOwn(scope.vars, ast.name) ? norm(scope.vars[ast.name]) : null;
    case "get": {
      const obj = ev(ast.obj);
      const key = ev(ast.key);
      if (obj === null || obj === undefined) return null;
      if (Array.isArray(obj) || typeof obj === "string") {
        if (key === "length") return obj.length;
        const i = Number(key);
        return Number.isInteger(i) ? norm((obj as any)[i < 0 ? obj.length + i : i]) : null;
      }
      if (!isObj(obj)) return null;
      const k = str(key);
      if (BLOCKED.has(k)) throw new ExprError(`"${k}" can't be read`);
      return Object.hasOwn(obj, k) ? norm(obj[k]) : null;
    }
    case "call": {
      const f = (Object.hasOwn(PURE, ast.name) ? PURE[ast.name] : undefined) ?? (scope.fns && Object.hasOwn(scope.fns, ast.name) ? scope.fns[ast.name] : undefined);
      if (!f) throw new ExprError(`Unknown function ${ast.name}()`);
      return norm(f(...ast.args.map(ev)));
    }
    case "un": {
      const v = ev(ast.a);
      return ast.op === "!" ? !v : -Number(v);
    }
    case "bin": {
      const op = ast.op;
      if (op === "&&") return ev(ast.a) ? ev(ast.b) : ev(ast.a);
      if (op === "||") return ev(ast.a) || ev(ast.b);
      if (op === "??") return norm(ev(ast.a)) ?? ev(ast.b);
      const a = norm(ev(ast.a)),
        b = norm(ev(ast.b));
      switch (op) {
        case "==":
          return equalValues(a, b);
        case "!=":
          return !equalValues(a, b);
        case "+":
          if (typeof a === "string" || typeof b === "string") return str(a) + str(b);
          if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
          return Number(a) + Number(b);
        case "-":
          return Number(a) - Number(b);
        case "*":
          return Number(a) * Number(b);
        case "/":
          return Number(b) === 0 ? null : Number(a) / Number(b);
        case "%":
          return Number(b) === 0 ? null : Number(a) % Number(b);
        case "<":
        case "<=":
        case ">":
        case ">=":
          return compareValues(op, a, b);
      }
      throw new ExprError(`Unknown operator ${op}`);
    }
    case "cond":
      return ev(ast.c) ? ev(ast.a) : ev(ast.b);
    case "fn": {
      const lambda: Lambda = {
        __lambda: true,
        call: (...args: unknown[]) => evaluate(ast.body, { vars: { ...scope.vars, ...Object.fromEntries(ast.params.map((p, i) => [p, norm(args[i])])) }, fns: scope.fns }, budget),
      };
      return lambda;
    }
  }
}

export const run = (src: string, scope: Scope) => {
  const v = evaluate(parse(src), scope);
  if (isLambda(v)) throw new ExprError("An expression can't end as a function");
  return v;
};
export function renderTemplate(src: string, scope: Scope): unknown {
  const t = templateOf(src);
  // A lone {{ placeholder }} keeps its value's type (a number stays a number).
  if (t.length === 1 && typeof t[0] !== "string") return evaluate(t[0], scope);
  return t.map((p) => (typeof p === "string" ? p : str(evaluate(p, scope)))).join("");
}
export const textOf = (v: unknown) => str(v);
