import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_MERGE_ROWS, executeMerge } from "./execute.ts";
import { memoryAdapter } from "./memory-adapter.ts";
import type { MergeExecuteOptions } from "./execute.ts";
import type { MergeSpecInput } from "./spec.ts";

const leftResource = {
  name: "left_rows",
  kind: "table" as const,
  columns: [{ name: "id", type: "text", nullable: true }],
};

const rightResource = {
  name: "right_rows",
  kind: "table" as const,
  columns: [{ name: "id", type: "text", nullable: true }],
};

function spec(patch: Partial<MergeSpecInput> = {}): MergeSpecInput {
  return {
    sourceA: { dataSourceId: "a", resource: "left_rows" },
    sourceB: { dataSourceId: "b", resource: "right_rows" },
    joinType: "inner",
    keys: [{ left: "id", right: "id" }],
    columns: [
      { output: "left_id", source: "a", column: "id" },
      { output: "right_id", source: "b", column: "id" },
    ],
    ...patch,
  };
}

function rows(ids: readonly unknown[]): Record<string, unknown>[] {
  return ids.map((id) => ({ id }));
}

function run(
  left: readonly unknown[],
  right: readonly unknown[],
  patch: Partial<MergeSpecInput> = {},
  options?: MergeExecuteOptions,
) {
  return executeMerge(
    spec(patch),
    {
      a: memoryAdapter("postgres", [{ resource: leftResource, rows: rows(left) }]),
      b: memoryAdapter("mongodb", [{ resource: rightResource, rows: rows(right) }]),
    },
    options,
  );
}

describe("merge quality", () => {
  it("reports a one-to-one join", async () => {
    const result = await run(["1", "2"], ["1", "2"]);
    expect(result.rowCount).toBe(2);
    expect(result.quality).toMatchObject({
      fanOut: 1,
      maxMatchesPerKey: 1,
      outputRows: 2,
      leftRows: 2,
      left: {
        rows: 2,
        matchedRows: 2,
        matchPercent: 100,
        unmatchedRows: 0,
        unmatchedKeys: [],
        distinctKeys: 2,
        duplicateKeys: 0,
        nullKeys: 0,
        emptyKeys: 0,
      },
      right: {
        rows: 2,
        matchedRows: 2,
        matchPercent: 100,
        unmatchedRows: 0,
        distinctKeys: 2,
        duplicateKeys: 0,
        nullKeys: 0,
        emptyKeys: 0,
      },
      guard: { blocked: false, maxRatio: 1.5, manyToMany: false, reasons: [] },
    });
    expect(result.truncated).toBe(false);
    expect(result.outputLimit).toBe(DEFAULT_MAX_MERGE_ROWS);
  });

  it("reports a one-to-many join and blocks a fan-out above the limit", async () => {
    const result = await run(["1", "2"], ["1", "1", "1", "1"]);
    expect(result.rowCount).toBe(4);
    expect(result.quality).toMatchObject({
      fanOut: 2,
      maxMatchesPerKey: 4,
      left: {
        matchPercent: 50,
        unmatchedRows: 1,
        unmatchedKeys: ["2"],
        distinctKeys: 2,
        duplicateKeys: 0,
        rows: 2,
      },
      right: {
        matchPercent: 100,
        unmatchedRows: 0,
        distinctKeys: 1,
        duplicateKeys: 1,
        rows: 4,
      },
      guard: {
        blocked: true,
        manyToMany: false,
        maxRatio: 1.5,
        reasons: ["The fan-out ratio is 2. The limit is 1.5."],
      },
    });
  });

  it("allows a fan-out ratio that equals the limit", async () => {
    const result = await run(["1", "2"], ["1", "1", "1"]);
    expect(result.rowCount).toBe(3);
    expect(result.quality.fanOut).toBe(1.5);
    expect(result.quality.guard.blocked).toBe(false);
    expect(result.quality.guard.manyToMany).toBe(false);
  });

  it("uses the fan-out limit from the spec", async () => {
    const allowed = await run(["1", "2"], ["1", "1", "1", "1"], { guard: { maxRatio: 2 } });
    expect(allowed.quality.fanOut).toBe(2);
    expect(allowed.quality.guard).toMatchObject({ blocked: false, maxRatio: 2, reasons: [] });

    const blocked = await run(["1", "2"], ["1", "1", "1", "1"], { guard: { maxRatio: 1.5 } });
    expect(blocked.quality.guard.blocked).toBe(true);
  });

  it("blocks a many-to-many key even when dedupe keeps the fan-out at 1", async () => {
    const open = await run(["1", "1"], ["1", "1"]);
    expect(open.rowCount).toBe(4);
    expect(open.quality).toMatchObject({
      fanOut: 2,
      maxMatchesPerKey: 4,
      left: { duplicateKeys: 1, distinctKeys: 1, rows: 2, matchPercent: 100 },
      right: { duplicateKeys: 1, distinctKeys: 1, rows: 2, matchPercent: 100 },
      guard: { blocked: true, manyToMany: true },
    });
    expect(open.quality.guard.reasons).toEqual([
      "The fan-out ratio is 2. The limit is 1.5.",
      "A key matches many rows on both sides.",
    ]);

    const collapsed = await run(["1", "1"], ["1", "1"], { dedupe: "first" });
    expect(collapsed.rowCount).toBe(2);
    expect(collapsed.quality.fanOut).toBe(1);
    expect(collapsed.quality.maxMatchesPerKey).toBe(2);
    expect(collapsed.quality.guard).toMatchObject({
      blocked: true,
      manyToMany: true,
      reasons: ["A key matches many rows on both sides."],
    });
  });

  it("counts null keys apart from unmatched key samples", async () => {
    const result = await run([null, "1", "2"], [null, "1", "9"]);
    expect(result.rowCount).toBe(1);
    expect(result.quality.left).toMatchObject({
      rows: 3,
      matchedRows: 1,
      matchPercent: 33.3,
      unmatchedRows: 2,
      unmatchedKeys: ["2"],
      nullKeys: 1,
      emptyKeys: 0,
      distinctKeys: 2,
    });
    expect(result.quality.right).toMatchObject({
      rows: 3,
      matchedRows: 1,
      matchPercent: 33.3,
      unmatchedRows: 2,
      unmatchedKeys: ["9"],
      nullKeys: 1,
      emptyKeys: 0,
    });
    expect(result.quality.guard.manyToMany).toBe(false);
    expect(result.quality.fanOut).toBeCloseTo(1 / 3, 5);
  });

  it("counts blank keys and does not treat them as null", async () => {
    const result = await run(["", "  ", "a"], [""]);
    expect(result.rowCount).toBe(1);
    expect(result.quality.left).toMatchObject({
      matchedRows: 1,
      unmatchedRows: 2,
      unmatchedKeys: ["empty", "a"],
      nullKeys: 0,
      emptyKeys: 2,
    });
    expect(result.quality.right).toMatchObject({
      matchedRows: 1,
      unmatchedRows: 0,
      nullKeys: 0,
      emptyKeys: 1,
      matchPercent: 100,
    });
  });

  it("keeps only a short sample of unmatched keys", async () => {
    const result = await run(["a", "b", "c", "d", "e", "f"], []);
    expect(result.quality.left.unmatchedRows).toBe(6);
    expect(result.quality.left.unmatchedKeys).toEqual(["a", "b", "c", "d", "e"]);
    expect(result.quality.right.matchPercent).toBeNull();
    expect(result.quality.fanOut).toBe(0);
    expect(result.quality.guard.blocked).toBe(false);
  });

  it("counts unmatched right rows on a full join", async () => {
    const result = await run(["1"], ["1", "2", "2"], { joinType: "full" });
    expect(result.rowCount).toBe(3);
    expect(result.quality.fanOut).toBe(3);
    expect(result.quality.maxMatchesPerKey).toBe(2);
    expect(result.quality.right).toMatchObject({
      matchedRows: 1,
      unmatchedRows: 2,
      unmatchedKeys: ["2"],
      matchPercent: 33.3,
      duplicateKeys: 1,
    });
    expect(result.quality.guard.blocked).toBe(true);
    expect(result.quality.guard.manyToMany).toBe(false);
  });

  it("includes unmatched left rows in the fan-out of a left join", async () => {
    const result = await run(["1", "2"], ["1"], { joinType: "left" });
    expect(result.rowCount).toBe(2);
    expect(result.quality.fanOut).toBe(1);
    expect(result.quality.maxMatchesPerKey).toBe(1);
    expect(result.quality.left).toMatchObject({ matchPercent: 50, unmatchedRows: 1, unmatchedKeys: ["2"] });
    expect(result.quality.guard.blocked).toBe(false);
  });

  it("does not divide by zero when both sides are empty", async () => {
    const result = await run([], []);
    expect(result.rowCount).toBe(0);
    expect(result.quality.left.matchPercent).toBeNull();
    expect(result.quality.right.matchPercent).toBeNull();
    expect(result.quality.fanOut).toBeNull();
    expect(result.quality.maxMatchesPerKey).toBe(0);
    expect(result.quality.guard.blocked).toBe(false);
  });

  it("sets truncated from the output cap of this run", async () => {
    const under = await run(["1", "2"], ["1", "2"], {}, { maxOutputRows: 10 });
    expect(under.rowCount).toBe(2);
    expect(under.truncated).toBe(false);
    expect(under.outputLimit).toBe(10);

    const full = await run(["1", "2"], ["1", "2"], {}, { maxOutputRows: 2 });
    expect(full.rowCount).toBe(2);
    expect(full.truncated).toBe(true);
    expect(full.outputLimit).toBe(2);
  });
});
