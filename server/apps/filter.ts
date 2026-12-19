import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { compareValues, evaluate, ExprError, namesIn, PURE, type Ast } from "./expr.js";

// ── Query filters, run by SQLite ─────────────────────────────────────────────
// A query step's filter is an expression over `item` (each row), like
//   item.thread_id != null && item.score >= settings.min
// It used to run in JavaScript over rows already loaded, which loaded every row of a big table
// and stopped at 100,000. Now it becomes the WHERE clause of the query, so LIMIT and ORDER apply
// in the database and no row is loaded that isn't returned.
//
// How the filter becomes SQL:
//   - A part that doesn't read item (settings.min, now() - days(7)) is computed first, in the
//     step, and sent as a parameter.
//   - Comparisons of a row field with such a value, &&, ||, !, ?:, ?? and contains/starts_with/
//     ends_with become plain SQL on json_extract/json_type, typed so they agree with the
//     expression language (1 never equals '1', null is below nothing).
//   - Where a value's type makes JavaScript coerce (a text field compared with a number), that
//     row is decided by app_js(), which applies the expression language's own comparison.
//   - Anything else (lower(item.email) == 'x', some(item.tags, t => …)) is decided row by row by
//     app_expr(), the expression evaluator itself, inside SQLite.
// So a filter gives the same rows it would have in JavaScript, whatever it says. The one known
// difference: text is ordered by UTF-8 bytes in SQLite and by UTF-16 units in JavaScript, which
// only differ between characters above U+FFFF and those from U+E000 to U+FFFF.

export type SqlFilter = { sql: string; vals: SQLInputValue[] };
type Frag = { sql: string; vals: SQLInputValue[] };
type Field = { kind: "json"; path: string } | { kind: "col"; col: "id" | "created_at" | "updated_at" };

const ITEM = "item";
const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BLOCKED = new Set(["__proto__", "constructor", "prototype", "length"]);
class Unsupported extends Error {}

const frag = (sql: string, ...vals: SQLInputValue[]): Frag => ({ sql, vals });
function cat(...parts: (string | Frag)[]): Frag {
  const out: Frag = { sql: "", vals: [] };
  for (const p of parts) {
    if (typeof p === "string") out.sql += p;
    else {
      out.sql += p.sql;
      out.vals.push(...p.vals);
    }
  }
  return out;
}

const readsItem = (ast: Ast) => namesIn(ast).vars.has(ITEM);

// A row field: item.name, item.address.city, or one of the row's own columns.
function fieldOf(ast: Ast, fold: (a: Ast) => unknown): Field | undefined {
  if (ast.t !== "get") return undefined;
  if (readsItem(ast.key)) return undefined;
  const key = fold(ast.key);
  if (typeof key !== "string" || !KEY.test(key)) return undefined;
  if (BLOCKED.has(key)) return undefined;
  if (ast.obj.t === "id" && ast.obj.name === ITEM) {
    if (key === "id" || key === "created_at" || key === "updated_at") return { kind: "col", col: key };
    return { kind: "json", path: `$.${key}` };
  }
  const parent = fieldOf(ast.obj, fold);
  return parent?.kind === "json" ? { kind: "json", path: `${parent.path}.${key}` } : undefined;
}
const typeOf = (f: Field): Frag => (f.kind === "col" ? frag(f.col === "id" ? "'text'" : "'integer'") : frag("json_type(data, ?)", f.path));
const valueOf = (f: Field): Frag => (f.kind === "col" ? frag(f.col) : frag("json_extract(data, ?)", f.path));
const isNull = (f: Field): Frag => (f.kind === "col" ? frag("0") : cat("(", typeOf(f), " IS NULL OR ", typeOf(f), " = 'null')"));
// The expression language's truthiness: null, false, 0 and '' are false; lists and objects true.
const truthy = (f: Field): Frag =>
  cat("(CASE ", typeOf(f), " WHEN 'true' THEN 1 WHEN 'integer' THEN ", valueOf(f), " <> 0 WHEN 'real' THEN ", valueOf(f), " <> 0 WHEN 'text' THEN ", valueOf(f), " <> '' WHEN 'array' THEN 1 WHEN 'object' THEN 1 ELSE 0 END)");
// One row decided by the expression language: app_js(op, type, value, the other side as JSON).
const byJs = (op: string, f: Field, c: unknown): Frag => cat("app_js(", frag("?", op), ", ", typeOf(f), ", ", valueOf(f), ", ", frag("?", JSON.stringify(c)), ")");

function equals(f: Field, c: unknown): Frag {
  if (c === null) return isNull(f);
  if (typeof c === "boolean") return cat("COALESCE(", typeOf(f), ` = '${c}', 0)`);
  if (typeof c === "number" && Number.isFinite(c)) return cat("COALESCE(", typeOf(f), " IN ('integer','real') AND ", valueOf(f), " = ", frag("?", c), ", 0)");
  if (typeof c === "string") return cat("COALESCE(", typeOf(f), " = 'text' AND ", valueOf(f), " = ", frag("?", c), ", 0)");
  throw new Unsupported();
}
const FLIP: Record<string, string> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" };
function compares(op: string, f: Field, c: unknown): Frag {
  if (c === null) return frag("0");
  // A field of the same type compares natively; one that JavaScript would coerce goes to app_js.
  if ((typeof c === "number" && Number.isFinite(c)) || typeof c === "string") {
    const same = typeof c === "number" ? cat(typeOf(f), " IN ('integer','real')") : cat(typeOf(f), " = 'text'");
    return cat("COALESCE(CASE WHEN ", same, " THEN ", valueOf(f), ` ${op} `, frag("?", c), " WHEN ", isNull(f), " THEN 0 ELSE ", byJs(op, f, c), " END, 0)");
  }
  if (typeof c === "boolean") return cat("(CASE WHEN ", isNull(f), " THEN 0 ELSE ", byJs(op, f, c), " END)");
  throw new Unsupported();
}
function textFn(name: "contains" | "starts_with" | "ends_with", f: Field, c: unknown): Frag {
  if (c !== null && typeof c === "object") throw new Unsupported();
  const s = c === null || c === undefined ? "" : String(c);
  const native =
    name === "contains"
      ? cat("instr(", valueOf(f), ", ", frag("?", s), ") > 0")
      : name === "starts_with"
        ? cat("substr(", valueOf(f), ", 1, length(", frag("?", s), ")) = ", frag("?", s))
        : cat("(length(", frag("?", s), ") = 0 OR substr(", valueOf(f), ", -length(", frag("?", s), ")) = ", frag("?", s), ")");
  // A missing field is '' to starts_with/ends_with, and nothing contains anything in it.
  const missing = name === "contains" ? frag("0") : frag(s === "" ? "1" : "0");
  return cat("COALESCE(CASE WHEN ", typeOf(f), " = 'text' THEN ", native, " WHEN ", isNull(f), " THEN ", missing, " ELSE ", byJs(name, f, c), " END, 0)");
}

// Only these functions can run on a row's values inside the database.
const ROW_FNS = new Set(Object.keys(PURE));
// The part of a filter app_expr() decides: what doesn't read item is computed now (outside the
// lambdas, whose bodies may use their own names), and what's left may only call pure functions.
function forRows(ast: Ast, fold: (a: Ast) => unknown): Ast {
  if (ast.t !== "fn" && !readsItem(ast)) return { t: "lit", v: plain(fold(ast)) };
  switch (ast.t) {
    case "arr":
      return { ...ast, items: ast.items.map((x) => forRows(x, fold)) };
    case "obj":
      return { ...ast, entries: ast.entries.map(([k, v]) => [k, forRows(v, fold)] as [string, Ast]) };
    case "get":
      return { ...ast, obj: forRows(ast.obj, fold), key: forRows(ast.key, fold) };
    case "call":
      if (!ROW_FNS.has(ast.name)) throw new ExprError(`A filter can't call ${ast.name}() on item; work it out with set first and use the variable`);
      return { ...ast, args: ast.args.map((x) => forRows(x, fold)) };
    case "un":
      return { ...ast, a: forRows(ast.a, fold) };
    case "bin":
      return { ...ast, a: forRows(ast.a, fold), b: forRows(ast.b, fold) };
    case "cond":
      return { ...ast, c: forRows(ast.c, fold), a: forRows(ast.a, fold), b: forRows(ast.b, fold) };
    case "fn": {
      const bad = [...namesIn(ast.body).fns].find((n) => !ROW_FNS.has(n));
      if (bad) throw new ExprError(`A filter can't call ${bad}() on item; work it out with set first and use the variable`);
      return ast;
    }
    default:
      return ast;
  }
}
// Values sent to SQLite as JSON: lambdas and undefined can't go.
function plain(v: unknown): unknown {
  if (v && typeof v === "object" && (v as any).__lambda) throw new ExprError("A filter can't use a function as a value");
  return v === undefined ? null : v;
}
function byEvaluator(ast: Ast, fold: (a: Ast) => unknown): Frag {
  const tree = forRows(ast, fold);
  // Names lambdas read from outside (settings, a variable) go along as values.
  const vars = Object.fromEntries([...namesIn(tree).vars].filter((n) => n !== ITEM).map((n) => [n, plain(fold({ t: "id", name: n }))]));
  return frag("app_expr(?, ?, data, id, created_at, updated_at)", JSON.stringify(tree), JSON.stringify(vars));
}

function bool(ast: Ast, fold: (a: Ast) => unknown): Frag {
  if (!readsItem(ast)) return frag(fold(ast) ? "1" : "0");
  try {
    return native(ast, fold);
  } catch (error) {
    if (error instanceof Unsupported) return byEvaluator(ast, fold);
    throw error;
  }
}
function native(ast: Ast, fold: (a: Ast) => unknown): Frag {
  const field = fieldOf(ast, fold);
  if (field) return truthy(field);
  // One side a row field, the other computed now.
  const sides = (a: Ast, b: Ast): [Field, unknown, boolean] => {
    const fa = fieldOf(a, fold);
    if (fa && !readsItem(b)) return [fa, plain(fold(b)), false];
    const fb = fieldOf(b, fold);
    if (fb && !readsItem(a)) return [fb, plain(fold(a)), true];
    throw new Unsupported();
  };
  switch (ast.t) {
    case "un":
      if (ast.op !== "!") throw new Unsupported();
      return cat("(NOT ", bool(ast.a, fold), ")");
    case "cond":
      return cat("(CASE WHEN ", bool(ast.c, fold), " THEN ", bool(ast.a, fold), " ELSE ", bool(ast.b, fold), " END)");
    case "bin": {
      const { op } = ast;
      if (op === "&&") return cat("(", bool(ast.a, fold), " AND ", bool(ast.b, fold), ")");
      if (op === "||") return cat("(", bool(ast.a, fold), " OR ", bool(ast.b, fold), ")");
      if (op === "??") {
        const f = fieldOf(ast.a, fold);
        if (!f) throw new Unsupported();
        return cat("(CASE WHEN ", isNull(f), " THEN ", bool(ast.b, fold), " ELSE ", truthy(f), " END)");
      }
      if (op === "==" || op === "!=") {
        const [f, c] = sides(ast.a, ast.b);
        const eq = equals(f, c);
        return op === "==" ? eq : cat("(NOT ", eq, ")");
      }
      if (op in FLIP) {
        const [f, c, flipped] = sides(ast.a, ast.b);
        return compares(flipped ? FLIP[op] : op, f, c);
      }
      throw new Unsupported();
    }
    case "call": {
      if ((ast.name === "contains" || ast.name === "starts_with" || ast.name === "ends_with") && ast.args.length === 2) {
        const f = fieldOf(ast.args[0], fold);
        if (f && !readsItem(ast.args[1])) return textFn(ast.name, f, plain(fold(ast.args[1])));
      }
      throw new Unsupported();
    }
    default:
      throw new Unsupported();
  }
}

// Checked when a manifest is saved: the parts of a filter that read item may only call pure
// functions (app functions like now() or count() go in the parts that don't, or in a set step).
export function filterIssue(ast: Ast): string | undefined {
  if (!readsItem(ast)) return undefined;
  const walk = (a: Ast, inLambda: boolean): string | undefined => {
    if (!inLambda && a.t !== "fn" && !readsItem(a)) return undefined;
    switch (a.t) {
      case "call":
        if (!ROW_FNS.has(a.name)) return `A filter can't call ${a.name}() on item; work it out with set first and use the variable`;
        return a.args.map((x) => walk(x, inLambda)).find(Boolean);
      case "arr":
        return a.items.map((x) => walk(x, inLambda)).find(Boolean);
      case "obj":
        return a.entries.map(([, v]) => walk(v, inLambda)).find(Boolean);
      case "get":
        return walk(a.obj, inLambda) ?? walk(a.key, inLambda);
      case "un":
        return walk(a.a, inLambda);
      case "bin":
        return walk(a.a, inLambda) ?? walk(a.b, inLambda);
      case "cond":
        return walk(a.c, inLambda) ?? walk(a.a, inLambda) ?? walk(a.b, inLambda);
      case "fn":
        return walk(a.body, true);
      default:
        return undefined;
    }
  };
  return walk(ast, false);
}

// The WHERE condition for a filter. `fold` evaluates a part that doesn't read item, in the step's
// scope (so an impure part like now() is checkpointed with the step).
export function compileFilter(ast: Ast, fold: (a: Ast) => unknown): SqlFilter {
  return bool(ast, fold);
}

// ── The SQL functions filters use ────────────────────────────────────────────
const asts = new Map<string, Ast>();
let lastVars: { json: string; value: Record<string, unknown> } = { json: "", value: {} };
const fromSql = (type: unknown, v: unknown): unknown => {
  switch (type) {
    case "true":
      return true;
    case "false":
      return false;
    case "integer":
    case "real":
      return Number(v);
    case "text":
      return String(v);
    case "array":
    case "object":
      return JSON.parse(String(v));
    default:
      return null;
  }
};
export function registerFilterFunctions(db: DatabaseSync) {
  db.function("app_js", { deterministic: true }, (op, type, v, other) => {
    const a = fromSql(type, v),
      b = JSON.parse(String(other));
    const name = String(op);
    if (name in FLIP) return compareValues(name, a, b) ? 1 : 0;
    const fn = PURE[name];
    if (!fn) throw new ExprError(`Unknown filter function ${name}`);
    return fn(a, b) ? 1 : 0;
  });
  db.function("app_expr", { deterministic: true }, (astJson, varsJson, data, id, createdAt, updatedAt) => {
    const key = String(astJson);
    let ast = asts.get(key);
    if (!ast) {
      ast = JSON.parse(key) as Ast;
      if (asts.size > 500) asts.clear();
      asts.set(key, ast);
    }
    if (lastVars.json !== varsJson) lastVars = { json: String(varsJson), value: JSON.parse(String(varsJson)) };
    const item = { ...JSON.parse(String(data)), id, created_at: createdAt, updated_at: updatedAt };
    return evaluate(ast, { vars: { ...lastVars.value, [ITEM]: item } }) ? 1 : 0;
  });
}
