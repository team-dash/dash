import { describe, expect, it } from "vitest";
import { DatasetError, parseMergedDatasetInput } from "./datasets.ts";

const schema = [
  { name: "account_id", type: "text", nullable: false },
  { name: "revenue", type: "numeric", nullable: true },
];

function payload(specPatch: Record<string, unknown> = {}) {
  return {
    name: "Revenue and tickets",
    schema,
    rows: [{ account_id: "a1", revenue: 10 }],
    spec: {
      sourceA: { dataSourceId: "left", resource: "mart_revenue" },
      sourceB: { dataSourceId: "right", resource: "tickets" },
      joinType: "inner",
      keys: [{ left: "account_id", right: "account_id" }],
      columns: [
        { output: "account_id", source: "a", column: "account_id" },
        { output: "revenue", source: "a", column: "revenue" },
      ],
      filters: [],
      dedupe: "all",
      keyCoercion: "strict",
      outputSchema: schema,
      ...specPatch,
    },
  };
}

describe("merge spec fan-out guard", () => {
  it("keeps a fan-out limit on an imported spec", () => {
    const parsed = parseMergedDatasetInput(payload({ guard: { maxRatio: 2 } }));
    const spec = parsed.spec;
    expect(spec && "guard" in spec ? spec.guard : undefined).toEqual({ maxRatio: 2 });
  });

  it("keeps trim and lower case on an imported spec", () => {
    const parsed = parseMergedDatasetInput(payload({ keyNormalize: { trim: true, lower: true } }));
    expect(parsed.spec && "keyNormalize" in parsed.spec ? parsed.spec.keyNormalize : undefined).toEqual({
      trim: true,
      lower: true,
    });
    expect(() => parseMergedDatasetInput(payload({ keyNormalize: { trim: "yes" } }))).toThrow(/trim/);
    expect(() => parseMergedDatasetInput(payload({ keyNormalize: { case: true } }))).toThrow(/unknown field/);
  });

  it("keeps an engine name on an imported spec", () => {
    const parsed = parseMergedDatasetInput(payload({ engine: "duckdb" }));
    expect(parsed.spec && "engine" in parsed.spec ? parsed.spec.engine : undefined).toBe("duckdb");
    expect(() => parseMergedDatasetInput(payload({ engine: "cloud" }))).toThrow(/engine/);
  });

  it("rejects a fan-out limit that is not positive", () => {
    expect(() => parseMergedDatasetInput(payload({ guard: { maxRatio: 0 } }))).toThrow(DatasetError);
    expect(() => parseMergedDatasetInput(payload({ guard: { maxRatio: 0 } }))).toThrow(/fan-out limit/);
    expect(() => parseMergedDatasetInput(payload({ guard: { extra: true } }))).toThrow(/unknown field/);
  });
});
