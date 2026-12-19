import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { evaluate, parse } from "../server/apps/expr";
import { compileFilter, filterIssue, registerFilterFunctions } from "../server/apps/filter";

// Filters run in SQLite now. Whatever a filter says, it must pick exactly the rows the expression
// language would pick in JavaScript: same types, same nulls, same coercions.
const VALUES: unknown[] = [undefined, null, true, false, 0, 1, 2.5, -3, 5, 10, "", "0", "5", "10", "abc", "Abc", "b", [1, 2], ["a", "b"], { x: 1 }];
const rows = VALUES.flatMap((v, i) =>
  VALUES.filter((_, j) => j % 4 === i % 4).map((w, j) => ({
    id: `r${i}-${j}`,
    created_at: 1000 + i,
    updated_at: 2000 + j,
    data: { ...(v === undefined ? {} : { v }), ...(w === undefined ? {} : { w }), list: [i, j], addr: { city: i % 2 ? "Paris" : "Rome" }, s: typeof v === "string" ? v : `x${i}` },
  })),
);
const scope = { min: 2, list: [1, 2], name: "abc", id: "r3-1", none: null };
const FILTERS = [
  "item.v == 5",
  "item.v != 5",
  "item.v == '5'",
  "item.v == null",
  "item.v != null",
  "item.v == true",
  "item.v == false",
  "item.v",
  "!item.v",
  "item.v > 1",
  "item.v >= '5'",
  "5 < item.v",
  "item.v < true",
  "item.v > scope.none",
  "item.v ?? item.w",
  "(item.v ?? 0) > 1",
  "contains(item.s, 'b')",
  "contains(item.list, 1)",
  "starts_with(item.v, 'a')",
  "starts_with(item.missing, '')",
  "ends_with(item.v, '0')",
  "ends_with(item.v, '')",
  "item.v > scope.min && item.w == null",
  "item.v > scope.min || item.w == 'b'",
  "item.v == scope.list",
  "lower(item.s) == scope.name",
  "some(item.list, t => t == scope.min)",
  "item.addr.city == 'Paris'",
  "item.id == scope.id",
  "item.created_at > 1005",
  "item.v ? item.w : !item.w",
  "len(item.s) > 1",
  "item['v'] == 5",
  "item.v == item.w",
  "scope.min > 1",
];

function db() {
  const d = new DatabaseSync(":memory:");
  registerFilterFunctions(d);
  d.exec("CREATE TABLE app_rows(id TEXT, data TEXT, created_at INTEGER, updated_at INTEGER)");
  const put = d.prepare("INSERT INTO app_rows VALUES (?,?,?,?)");
  for (const r of rows) put.run(r.id, JSON.stringify(r.data), r.created_at, r.updated_at);
  return d;
}
const inJs = (src: string) => rows.filter((r) => !!evaluate(parse(src), { vars: { scope, item: { ...r.data, id: r.id, created_at: r.created_at, updated_at: r.updated_at } } })).map((r) => r.id);
const inSql = (d: DatabaseSync, src: string) => {
  const f = compileFilter(parse(src), (a) => evaluate(a, { vars: { scope } }));
  return (d.prepare(`SELECT id FROM app_rows WHERE ${f.sql} ORDER BY rowid`).all(...f.vals) as { id: string }[]).map((r) => r.id);
};

describe("query filters in SQLite", () => {
  const d = db();
  for (const src of FILTERS) it(`picks the same rows as the expression language: ${src}`, () => expect(inSql(d, src)).toEqual(inJs(src)));

  it("compiles plain comparisons to SQL, and only the rest goes to the evaluator", () => {
    const fold = (a: any) => evaluate(a, { vars: { scope } });
    expect(compileFilter(parse("item.thread_id != null && item.score >= scope.min"), fold).sql).not.toContain("app_expr");
    expect(compileFilter(parse("item.v > 1 && lower(item.s) == 'abc'"), fold).sql).toMatch(/^\(COALESCE.*AND app_expr/);
  });

  it("refuses app functions on the row's values when a manifest is saved, but allows them on the rest", () => {
    expect(filterIssue(parse("item.at > now() - days(7)"))).toBeUndefined();
    expect(filterIssue(parse("count('x', {id: item.id}) > 0"))).toContain("count()");
    expect(filterIssue(parse("some(item.tags, t => t == today())"))).toContain("today()");
  });
});
