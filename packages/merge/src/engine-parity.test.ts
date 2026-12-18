import { describe, expect, it } from "vitest";
import { chooseEngineName } from "./engine.ts";
import { executeMerge, type MergeResult } from "./execute.ts";
import { memoryAdapter } from "./memory-adapter.ts";
import type { MergePlanInput } from "./plan.ts";
import type { MergeExecuteOptions } from "./source-read.ts";
import type { MergeSpecInput } from "./spec.ts";

type Row = Record<string, unknown>;

const people = {
  name: "people",
  kind: "table" as const,
  columns: [
    { name: "id", type: "text", nullable: true },
    { name: "tag", type: "text", nullable: true },
    { name: "city", type: "text", nullable: true },
    { name: "amt", type: "numeric", nullable: true },
    { name: "at", type: "timestamptz", nullable: true },
  ],
};

const accounts = {
  name: "accounts",
  kind: "collection" as const,
  columns: [
    { name: "id", type: "text", nullable: true },
    { name: "tag", type: "text", nullable: true },
    { name: "city", type: "text", nullable: true },
    { name: "amt", type: "double", nullable: true },
    { name: "at", type: "timestamp", nullable: true },
  ],
};

const regions = {
  name: "regions",
  kind: "table" as const,
  columns: [
    { name: "city", type: "text", nullable: true },
    { name: "zone", type: "text", nullable: false },
  ],
};

function pair(left: Row[], right: Row[]) {
  return {
    a: memoryAdapter("postgres", [{ resource: people, rows: left }]),
    b: memoryAdapter("mongodb", [{ resource: accounts, rows: right }]),
  };
}

function spec(patch: Partial<MergeSpecInput> = {}): MergeSpecInput {
  return {
    sourceA: { dataSourceId: "a", resource: "people" },
    sourceB: { dataSourceId: "b", resource: "accounts" },
    joinType: "inner",
    keys: [{ left: "id", right: "id" }],
    columns: [
      { output: "left_id", source: "a", column: "id" },
      { output: "left_tag", source: "a", column: "tag" },
      { output: "right_id", source: "b", column: "id" },
      { output: "right_tag", source: "b", column: "tag" },
    ],
    ...patch,
  };
}

function body(result: MergeResult): Omit<MergeResult, "engine" | "engineFallback"> {
  return {
    schema: result.schema,
    rows: result.rows,
    rowCount: result.rowCount,
    truncated: result.truncated,
    outputLimit: result.outputLimit,
    quality: result.quality,
  };
}

async function both(input: MergeSpecInput | MergePlanInput, adapters: Parameters<typeof executeMerge>[1], options?: MergeExecuteOptions) {
  const memory = await executeMerge(input, adapters, { ...options, engine: "memory" });
  const duck = await executeMerge(input, adapters, { ...options, engine: "duckdb" });
  expect(memory.engine).toBe("memory");
  expect(duck.engine).toBe("duckdb");
  expect(duck.engineFallback).toBe(false);
  expect(body(duck)).toEqual(body(memory));
  return { memory, duck };
}

const LEFT: Row[] = [
  { id: "a", tag: "Ada", city: "Paris", amt: "10.50", at: new Date("2026-06-15T13:45:30.000Z") },
  { id: "a", tag: "Ada", city: "Paris", amt: "10.50", at: new Date("2026-06-15T13:45:30.000Z") },
  { id: "b", tag: "Bea", city: "Lima", amt: "2.00", at: new Date("2026-01-01T00:00:00.000Z") },
  { id: null, tag: "Nia", city: "Oslo", amt: null, at: null },
  { id: "", tag: "blank", city: "Oslo", amt: "0", at: null },
];

const RIGHT: Row[] = [
  { id: "a", tag: "us", city: "Paris", amt: 10.5, at: "2026-06-15T15:45:30+02:00" },
  { id: "a", tag: "eu", city: "Paris", amt: 10.5, at: "2026-06-15T13:45:30.000Z" },
  { id: "c", tag: "only", city: "Lima", amt: 3, at: "2026-02-02T00:00:00.000Z" },
  { id: null, tag: "none", city: "Quito", amt: null, at: null },
  { id: "", tag: "empty", city: "Oslo", amt: 0, at: null },
];

describe("engine parity", () => {
  it("matches inner, left, and full joins with null keys and duplicates", async () => {
    for (const joinType of ["inner", "left", "full"] as const) {
      for (const dedupe of ["all", "first", "last"] as const) {
        const result = await both(spec({ joinType, dedupe }), pair(LEFT, RIGHT));
        expect(result.memory.quality.guard.manyToMany).toBe(true);
        expect(result.memory.rows.length).toBeGreaterThan(0);
      }
    }
  });

  it("matches decimal keys and date keys across time zones", async () => {
    await both(
      spec({
        keys: [{ left: "amt", right: "amt" }],
        columns: [
          { output: "left_amt", source: "a", column: "amt" },
          { output: "right_amt", source: "b", column: "amt" },
        ],
      }),
      pair(LEFT, RIGHT),
    );
    await both(
      spec({
        keys: [{ left: "at", right: "at" }],
        columns: [
          { output: "left_tag", source: "a", column: "tag" },
          { output: "right_tag", source: "b", column: "tag" },
        ],
      }),
      pair(LEFT, RIGHT),
    );
    const text = await both(
      spec({ keyCoercion: "string", keys: [{ left: "amt", right: "amt" }] }),
      pair([{ id: "1", tag: "Ada", amt: "10.50" }], [{ id: "1", tag: "us", amt: 10.5 }]),
    );
    expect(text.memory.rowCount).toBe(0);
    const numeric = await both(
      spec({ keyCoercion: "number", keys: [{ left: "amt", right: "amt" }] }),
      pair([{ id: "1", tag: "Ada", amt: "1.0" }], [{ id: "1", tag: "us", amt: 1 }]),
    );
    expect(numeric.memory.rowCount).toBe(1);
  });

  it("matches a union and a three-source chain", async () => {
    const sources = {
      a: memoryAdapter("postgres", [{ resource: people, rows: LEFT }]),
      b: memoryAdapter("mongodb", [{ resource: accounts, rows: RIGHT }]),
      c: memoryAdapter("mysql", [
        {
          resource: regions,
          rows: [
            { city: "Paris", zone: "eu" },
            { city: "Lima", zone: "sa" },
          ],
        },
      ]),
    };
    const unionPlan: MergePlanInput = {
      version: 2,
      sources: [
        { alias: "a", dataSourceId: "a", resource: "people" },
        { alias: "b", dataSourceId: "b", resource: "accounts" },
      ],
      steps: [{ op: "union", inputs: ["a", "b"], dedupe: "last" }],
    };
    const union = await both(unionPlan, { sources });
    expect(union.memory.quality.steps?.[0]?.op).toBe("union");
    expect(union.memory.rowCount).toBeGreaterThan(0);

    const chain: MergePlanInput = {
      version: 2,
      engine: "duckdb",
      sources: [
        { alias: "a", dataSourceId: "a", resource: "people" },
        { alias: "b", dataSourceId: "b", resource: "accounts" },
        { alias: "c", dataSourceId: "c", resource: "regions" },
      ],
      steps: [
        {
          op: "join",
          as: "ab",
          left: "a",
          right: "b",
          joinType: "left",
          keys: [{ left: "id", right: "id" }],
          columns: [
            { output: "id", from: "a", column: "id" },
            { output: "tag", from: "a", column: "tag" },
            { output: "city", from: "a", column: "city" },
            { output: "right_tag", from: "b", column: "tag" },
          ],
        },
        {
          op: "join",
          left: "ab",
          right: "c",
          joinType: "left",
          keys: [{ left: "city", right: "city" }],
          columns: [
            { output: "id", from: "ab", column: "id" },
            { output: "tag", from: "ab", column: "tag" },
            { output: "city", from: "ab", column: "city" },
            { output: "zone", from: "c", column: "zone" },
          ],
        },
      ],
    };
    const joined = await both(chain, { sources }, { engine: "memory" });
    expect(joined.memory.engine).toBe("memory");
    const forced = await executeMerge(chain, { sources });
    expect(forced.engine).toBe("duckdb");
    expect(body(forced)).toEqual(body(joined.memory));
  });

  it("matches trim and lower case on join keys", async () => {
    const mixed = pair([{ id: "1", tag: " Ada " }], [{ id: "1", tag: "ada" }]);
    const normalized = await both(spec({ keyNormalize: { trim: true, lower: true }, keys: [{ left: "tag", right: "tag" }] }), mixed);
    expect(normalized.memory.rowCount).toBe(1);
    const plain = await both(spec({ keys: [{ left: "tag", right: "tag" }] }), mixed);
    expect(plain.memory.rowCount).toBe(0);

    const plan: MergePlanInput = {
      version: 2,
      sources: [
        { alias: "a", dataSourceId: "a", resource: "people" },
        { alias: "b", dataSourceId: "b", resource: "accounts" },
      ],
      steps: [
        {
          op: "join",
          left: "a",
          right: "b",
          joinType: "inner",
          keys: [{ left: "tag", right: "tag" }],
          keyNormalize: { trim: true, lower: true },
          columns: [
            { output: "left_tag", from: "a", column: "tag" },
            { output: "right_tag", from: "b", column: "tag" },
          ],
        },
      ],
    };
    const adapters = pair([{ id: "1", tag: " Ada " }], [{ id: "1", tag: "ada" }]);
    const planned = await both(plan, { sources: { a: adapters.a, b: adapters.b } });
    expect(planned.memory.rowCount).toBe(1);
    expect(planned.memory.rows[0]).toEqual({ left_tag: " Ada ", right_tag: "ada" });
  });

  it("matches the fan-out guard and stops at the same output cap", async () => {
    const guarded = await both(spec({ joinType: "inner" }), pair([{ id: "a", tag: "Ada" }], [{ id: "a", tag: "us" }, { id: "a", tag: "eu" }]));
    expect(guarded.memory.quality.guard.blocked).toBe(true);
    await expect(executeMerge(spec({ joinType: "left" }), pair(LEFT, RIGHT), { engine: "memory", maxOutputRows: 1 })).rejects.toThrow(/more than 1 rows/);
    await expect(executeMerge(spec({ joinType: "left" }), pair(LEFT, RIGHT), { engine: "duckdb", maxOutputRows: 1 })).rejects.toThrow(/more than 1 rows/);
  });
});

describe("engine selection", () => {
  it("uses memory for a small auto merge and DuckDB above the threshold", async () => {
    const small = await executeMerge(spec(), pair([{ id: "a", tag: "Ada" }], [{ id: "a", tag: "us" }]));
    expect(small.engine).toBe("memory");
    expect(small.engineFallback).toBe(false);
    const large = await executeMerge(spec(), pair([{ id: "a", tag: "Ada" }], [{ id: "a", tag: "us" }]), {
      engine: "auto",
      duckdbRowThreshold: 0,
    });
    expect(large.engine).toBe("duckdb");
  });

  it("lets the call options override the spec", async () => {
    const result = await executeMerge(spec({ engine: "duckdb" }), pair([{ id: "a", tag: "Ada" }], [{ id: "a", tag: "us" }]), {
      engine: "memory",
    });
    expect(result.engine).toBe("memory");
  });

  it("uses the in-memory engine when DuckDB cannot open", async () => {
    const result = await executeMerge(spec(), pair([{ id: "a", tag: "Ada" }], [{ id: "a", tag: "us" }]), {
      engine: "duckdb",
      duckdbTempDirectory: "/dev/null/dash-merge-spill",
    });
    expect(result.engine).toBe("memory");
    expect(result.engineFallback).toBe(true);
    expect(result.rowCount).toBe(1);
  });

  it("chooses the engine from the row count", () => {
    expect(chooseEngineName("auto", 10, 10)).toBe("memory");
    expect(chooseEngineName("auto", 11, 10)).toBe("duckdb");
    expect(chooseEngineName("memory", 100, 1)).toBe("memory");
    expect(chooseEngineName("duckdb", 1, 100)).toBe("duckdb");
  });
});
