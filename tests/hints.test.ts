import { describe, expect, it } from "vitest";
import { hinted, hintsFor } from "../server/hints.js";

const complete = (a: Record<string, unknown>) => ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"].every((k) => typeof a[k] === "boolean");

describe("tool hints", () => {
  it("states every hint on our own tools, and the generic runners may delete", () => {
    for (const n of ["find_tools", "list_apps", "call_tool", "api_request", "browse", "write_skill", "ai_generate"]) {
      expect(complete(hintsFor(`orbytlink__${n}`))).toBe(true);
    }
    expect(hintsFor("orbytlink__call_tool")).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(hintsFor("orbytlink__api_request")).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(hintsFor("orbytlink__find_tools")).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });
  it("treats an unknown orbytlink tool and every workflow as able to change data", () => {
    expect(hintsFor("orbytlink__brand_new")).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(hintsFor("workflow__weekly_digest")).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });
  it("keeps what an app declared", () => {
    expect(hintsFor("x__send", { readOnlyHint: true })).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(hintsFor("x__edit", { destructiveHint: false, openWorldHint: false })).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
  });
  it("guesses for an app that declared nothing: reads by name, everything else may delete", () => {
    expect(hintsFor("x__list_campaigns")).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(hintsFor("x__send_email")).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });
  it("adds hints without dropping other annotations", () => {
    const t = hinted({ name: "x__get_a", annotations: { title: "A" } as Record<string, unknown> });
    expect(t.annotations).toMatchObject({ title: "A", readOnlyHint: true });
    expect(complete(t.annotations)).toBe(true);
  });
});
