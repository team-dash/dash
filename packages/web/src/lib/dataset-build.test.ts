import { describe, expect, it } from "vitest";
import { buildMergeDraft, initialBuilderState, type DraftSource } from "./dataset-build.ts";

function source(alias: string, columns: string[]): DraftSource {
  return { alias, dataSourceId: alias, resource: `${alias}_rows`, columns };
}

describe("buildMergeDraft", () => {
  it("builds a two-source spec and keeps trim and lower case", () => {
    const state = initialBuilderState();
    const sources = [
      source("a", ["email", "name"]),
      source("b", ["email", "total"]),
    ];
    const step = state.steps[0];
    if (!step || step.op !== "join") throw new Error("expected a join");
    const draft = buildMergeDraft(sources, [
      { ...step, keys: [{ left: "email", right: "email" }], trim: true, lower: true },
    ]);
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    expect(draft.spec).toMatchObject({
      sourceA: { dataSourceId: "a", resource: "a_rows" },
      sourceB: { dataSourceId: "b", resource: "b_rows" },
      keys: [{ left: "email", right: "email" }],
      keyNormalize: { trim: true, lower: true },
    });
    expect(draft.spec).not.toHaveProperty("version");
  });

  it("builds a union plan when a step stacks rows", () => {
    const draft = buildMergeDraft(
      [source("a", ["email"]), source("b", ["email"]), source("c", ["email"])],
      [{ op: "union", inputs: ["a", "b", "c"] }],
    );
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    expect(draft.spec).toMatchObject({
      version: 2,
      steps: [{ op: "union", inputs: ["a", "b", "c"] }],
    });
  });

  it("asks for a join key before it builds a spec", () => {
    const state = initialBuilderState();
    const draft = buildMergeDraft([source("a", ["id"]), source("b", ["id"])], state.steps);
    expect(draft).toEqual({ ok: false, message: "Pick a join key." });
  });
});
