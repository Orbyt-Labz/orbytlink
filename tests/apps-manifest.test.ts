import { describe, expect, it } from "vitest";
import { ExprError, isImpure, parse, renderTemplate, run } from "../server/apps/expr";
import { checkManifest, fieldValue, ManifestError } from "../server/apps/manifest";
import { TEMPLATES } from "../server/apps/store";

const ev = (src: string, vars: Record<string, unknown> = {}) => run(src, { vars });

describe("expressions", () => {
  it("evaluates operators, precedence, members and literals", () => {
    expect(ev("1 + 2 * 3")).toBe(7);
    expect(ev("(1 + 2) * 3")).toBe(9);
    expect(ev("10 - 4 - 3")).toBe(3);
    expect(ev("'a' + 1")).toBe("a1");
    expect(ev("a.b[1].c", { a: { b: [{}, { c: 5 }] } })).toBe(5);
    expect(ev("a.missing.deeper", { a: {} })).toBe(null);
    expect(ev("x ?? 'none'", {})).toBe("none");
    expect(ev("x ?? y ?? 3", {})).toBe(3);
    expect(ev("n > 2 ? 'big' : n > 0 ? 'small' : 'zero'", { n: 1 })).toBe("small");
    expect(ev("!true || false && true")).toBe(false);
    expect(ev("{a: 1, 'b c': [1, 2]}")).toEqual({ a: 1, "b c": [1, 2] });
    expect(ev("[1,2] == [1,2]")).toBe(true);
    expect(ev("null < 3")).toBe(false);
    expect(ev("s.length", { s: "abc" })).toBe(3);
    expect(ev("l[-1]", { l: [1, 2, 3] })).toBe(3);
    expect(ev("1 / 0")).toBe(null);
  });

  it("has list functions with lambdas", () => {
    const rows = [{ n: 3, ok: true }, { n: 1, ok: false }, { n: 2, ok: true }];
    expect(ev("map(filter(rows, r => r.ok), r => r.n)", { rows })).toEqual([3, 2]);
    expect(ev("sum(rows, r => r.n)", { rows })).toBe(6);
    expect(ev("find(rows, r => r.n == 1).ok", { rows })).toBe(false);
    expect(ev("map(sort_by(rows, r => r.n), r => r.n)", { rows })).toEqual([1, 2, 3]);
    expect(ev("some(rows, (r, i) => i == 2 && r.n == 2)", { rows })).toBe(true);
    expect(ev("join(unique(flat([[1, 2], [2, 3]])), '-')")).toBe("1-2-3");
  });

  it("renders people's {{variables}} and manifest templates", () => {
    expect(ev("render('Hi {{ First_Name }}, {{company}}{{missing}}!', {first_name: 'Ada', company: 'AE'})")).toBe("Hi Ada, AE!");
    expect(ev("vars('{{a}} {{ b }} {{a}}')")).toEqual(["a", "b"]);
    expect(renderTemplate("Email {{ n + 1 }} to {{ to }}", { vars: { n: 1, to: "x@y.z" } })).toBe("Email 2 to x@y.z");
    // A lone placeholder keeps its type; nested braces don't end it.
    expect(renderTemplate("{{ n * 2 }}", { vars: { n: 4 } })).toBe(8);
    expect(renderTemplate("{{ {a: {b: 1}}.a.b }}!", { vars: {} })).toBe("1!");
  });

  it("refuses what it shouldn't do", () => {
    expect(() => ev("a.__proto__", { a: {} })).toThrow(ExprError);
    expect(() => ev("a['constructor']", { a: {} })).toThrow(ExprError);
    expect(() => ev("{__proto__: 1}")).toThrow(ExprError);
    expect(() => ev("process.exit()")).toThrow();
    expect(() => ev("eval('1')")).toThrow(/Unknown function/);
    expect(() => ev("a = 1")).toThrow(ExprError);
    expect(() => ev("1 +")).toThrow(ExprError);
    expect(() => ev("'open")).toThrow(/Unclosed/);
    expect(() => ev("x => x")).toThrow(/function/);
    expect(ev("toString", {})).toBe(null);
    // Work is bounded.
    const big = Array.from({ length: 1000 }, (_, i) => i);
    expect(() => ev("map(l, a => map(l, b => a + b))", { l: big })).toThrow(/too much work/);
  });

  it("knows which expressions read the outside world", () => {
    expect(isImpure(parse("row.step + 1"))).toBe(false);
    expect(isImpure(parse("days(2)"))).toBe(false);
    expect(isImpure(parse("row.at ?? now()"))).toBe(true);
    expect(isImpure(parse("map(l, x => count('t', {a: x}))"))).toBe(true);
  });
});

const minimal = (over: Record<string, unknown> = {}) => ({
  key: "tiny",
  name: "Tiny app",
  tables: { items: { fields: { title: { type: "string", required: true }, done: { type: "boolean", input: false } } } },
  workflows: { each: { trigger: { insert: "items" }, steps: [{ update: { set: { done: "true" } } }, { log: { kind: "done", detail: "{{ row.title }}" } }] } },
  views: [{ type: "table", table: "items", columns: [{ field: "title", label: "Title" }] }],
  ...over,
});

describe("manifests", () => {
  it("accepts the built-in templates", () => {
    for (const t of TEMPLATES) expect(() => checkManifest(t), t.key).not.toThrow();
  });

  it("accepts a small manifest and fills defaults", () => {
    const m = checkManifest(minimal());
    expect(m.version).toBe(1);
    expect(m.tables.items.scope).toBe("instance");
  });

  it("says exactly what is wrong", () => {
    const issues = (raw: unknown) => {
      try {
        checkManifest(raw);
        return [];
      } catch (e) {
        expect(e).toBeInstanceOf(ManifestError);
        return (e as ManifestError).issues;
      }
    };
    expect(issues(minimal({ key: "Bad Key" }))[0]).toMatch(/^key:/);
    expect(issues(minimal({ workflows: { w: { trigger: { insert: "nope" }, steps: [] } } }))).toContain('workflows.w.trigger.insert: no table "nope"');
    expect(issues(minimal({ workflows: { w: { trigger: { insert: "items" }, steps: [{ update: { set: { colour: "1" } } }] } } }))).toContain('workflows.w.steps[0].update.set.colour: the table has no field "colour"');
    expect(issues(minimal({ workflows: { w: { trigger: { insert: "items" }, steps: [{ set: { a: "1 +" } }] } } }))[0]).toMatch(/steps\[0\]\.set\.a: The expression ends too early/);
    expect(issues(minimal({ workflows: { w: { trigger: { insert: "items" }, steps: [{ set: { a: "shell('ls')" } }] } } }))).toContain("workflows.w.steps[0].set.a: unknown function shell()");
    expect(issues(minimal({ workflows: { w: { trigger: { insert: "items" }, steps: [{ set: { a: "typo + 1" } }] } } }))[0]).toMatch(/"typo" is never set/);
    expect(issues(minimal({ workflows: { w: { trigger: { insert: "items" }, steps: [{ action: "gmail.send", args: { to: "row.title" } }] } } }))).toEqual(
      expect.arrayContaining(["workflows.w.steps[0].args.connection: required by gmail.send"]),
    );
    expect(issues(minimal({ workflows: { w: { trigger: { insert: "items" }, steps: [{ break: true }] } } }))).toContain("workflows.w.steps[0]: break outside a loop");
    expect(issues(minimal({ commands: { c: { table: "items", label: "C", steps: [{ wait: { for: "1000" } }] } } }))).toContain("commands.c.steps[0]: wait can only run in a workflow, not in a command or link");
    expect(issues(minimal({ routines: { a: { steps: [{ call: "b" }] }, b: { steps: [{ call: "a" }] } } })).some((i) => /calls itself/.test(i))).toBe(true);
    expect(issues(minimal({ workflows: { w: { trigger: { insert: "items" }, steps: [{ if: "true", set: {} }] } } }))[0]).toMatch(/exactly one of/);
  });

  it("checks values against fields", () => {
    expect(fieldValue({ type: "email" }, " ADA@Example.com ", "email")).toBe("ada@example.com");
    expect(() => fieldValue({ type: "email" }, "nope", "email")).toThrow(/Invalid email/);
    expect(fieldValue({ type: "integer", default: 50 }, undefined, "n")).toBe(50);
    expect(() => fieldValue({ type: "integer", max: 5 }, 9, "n")).toThrow(/at most 5/);
    expect(() => fieldValue({ type: "map" }, { "Bad Key": "x" }, "f")).toThrow(/lowercase/);
    expect(fieldValue({ type: "list", items: { a: { type: "string", default: "" } } }, [{}], "l")).toEqual([{ a: "" }]);
    expect(() => fieldValue({ type: "connection", connection: "gmail", required: true }, "c9", "c", () => ["c1"])).toThrow(/Gmail connections/);
  });
});
