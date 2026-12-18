import type { AdapterSchema } from "@dash/core";
import { describe, expect, it } from "vitest";
import { executeMerge } from "./execute.ts";
import { memoryAdapter } from "./memory-adapter.ts";
import { MergeSpecError } from "./errors.ts";
import type { MergePlanInput } from "./plan.ts";
import { validateMergeSpec, type MergeSpecInput } from "./spec.ts";

const people = {
  name: "people",
  kind: "table" as const,
  columns: [
    { name: "id", type: "integer", nullable: false },
    { name: "name", type: "text", nullable: false },
    { name: "city", type: "text", nullable: true },
  ],
};

const accounts = {
  name: "accounts",
  kind: "collection" as const,
  columns: [
    { name: "id", type: "string", nullable: false },
    { name: "name", type: "string", nullable: false },
    { name: "mail", type: "string", nullable: false },
  ],
};

const flags = {
  name: "flags",
  kind: "table" as const,
  columns: [{ name: "flag", type: "boolean", nullable: false }],
};

const numbers = {
  name: "numbers",
  kind: "collection" as const,
  columns: [{ name: "flag", type: "int", nullable: false }],
};

function adapter(
  kind: "postgres" | "mongodb" | "mysql",
  resource: { name: string; kind: "table" | "collection"; columns: { name: string; type: string; nullable: boolean }[] },
  rows: Record<string, unknown>[],
) {
  return memoryAdapter(kind, [{ resource, rows }]);
}

function pairSpec(): MergeSpecInput {
  return {
    sourceA: { dataSourceId: "src_pg", resource: "people" },
    sourceB: { dataSourceId: "src_mongo", resource: "accounts" },
    joinType: "inner",
    keys: [{ left: "id", right: "id" }],
    columns: [
      { output: "id", source: "a", column: "id" },
      { output: "name", source: "a", column: "name" },
    ],
    keyCoercion: "string",
    filters: [],
    dedupe: "all",
    outputSchema: [
      { name: "id", type: "number", nullable: false },
      { name: "name", type: "string", nullable: false },
    ],
  };
}

const pairSchemas: { a: AdapterSchema; b: AdapterSchema } = {
  a: { kind: "postgres", resources: [people] },
  b: { kind: "mongodb", resources: [accounts] },
};

describe("two-source specs", () => {
  it("keeps a stored spec valid without a version field", () => {
    const spec = validateMergeSpec(pairSpec(), pairSchemas);
    expect(spec).not.toHaveProperty("version");
    expect(spec.sourceA.resource).toBe("people");
    expect(spec.dedupe).toBe("all");
    expect(spec.outputSchema.map((column) => column.name)).toEqual(["id", "name"]);
  });

  it("does not attach step reports to a two-source merge", async () => {
    const result = await executeMerge(pairSpec(), {
      a: adapter("postgres", people, [{ id: 1, name: "Ada", city: "Paris" }]),
      b: adapter("mongodb", accounts, [{ id: "1", name: "Ada", mail: "a@x" }]),
    });
    expect(result.rows).toEqual([{ id: 1, name: "Ada" }]);
    expect(result.quality.steps).toBeUndefined();
    expect(result.quality.guard.blocked).toBe(false);
  });

  it("asks for version 2 when the spec names sources", () => {
    expect(() => validateMergeSpec({ sources: [], steps: [] })).toThrow(MergeSpecError);
    expect(() => validateMergeSpec({ sources: [], steps: [] })).toThrow(/Set version to 2/);
  });
});

describe("union", () => {
  it("aligns columns by name, casts conflicting types, and drops a duplicate row", async () => {
    const spec: MergePlanInput = {
      version: 2,
      sources: [
        { alias: "a", dataSourceId: "src_a", resource: "people" },
        { alias: "b", dataSourceId: "src_b", resource: "accounts" },
        { alias: "c", dataSourceId: "src_c", resource: "people" },
      ],
      steps: [
        {
          op: "union",
          inputs: ["a", "b", "c"],
          dedupe: "first",
        },
      ],
    };
    const result = await executeMerge(spec, {
      sources: {
        a: adapter("postgres", people, [{ id: 1, name: "Ada", city: null }]),
        b: adapter("mongodb", accounts, [{ id: "2", name: "Bea", mail: "b@x" }]),
        c: adapter("mysql", people, [{ id: 1, name: "Ada", city: null }]),
      },
    });
    expect(result.rows).toEqual([
      { _source: "a", id: "1", name: "Ada", city: null, mail: null },
      { _source: "b", id: "2", name: "Bea", mail: "b@x", city: null },
    ]);
    expect(result.schema).toEqual([
      { name: "_source", type: "string", nullable: false },
      { name: "id", type: "string", nullable: false },
      { name: "name", type: "string", nullable: false },
      { name: "city", type: "string", nullable: true },
      { name: "mail", type: "string", nullable: true },
    ]);
    expect(result.quality.steps?.[0]).toMatchObject({
      op: "union",
      union: { outputRows: 2, droppedRows: 1 },
    });
  });

  it("keeps a shared number type as a number", async () => {
    const numeric = {
      name: "metrics",
      kind: "table" as const,
      columns: [{ name: "n", type: "integer", nullable: false }],
    };
    const spec: MergePlanInput = {
      version: 2,
      sources: [
        { alias: "a", dataSourceId: "src_a", resource: "metrics" },
        { alias: "b", dataSourceId: "src_b", resource: "metrics" },
      ],
      steps: [{ op: "union", inputs: ["a", "b"], provenance: false }],
    };
    const result = await executeMerge(spec, {
      sources: {
        a: memoryAdapter("postgres", [{ resource: numeric, rows: [{ n: 1 }] }]),
        b: memoryAdapter("mysql", [{ resource: numeric, rows: [{ n: 2 }] }]),
      },
    });
    expect(result.rows).toEqual([{ n: 1 }, { n: 2 }]);
    expect(result.schema).toEqual([{ name: "n", type: "number", nullable: false }]);
  });

  it("uses the ClickHouse type families when it aligns columns", async () => {
    const left = {
      name: "left_types",
      kind: "table" as const,
      columns: [
        { name: "n", type: "Nullable(Int32)", nullable: true },
        { name: "when", type: "DateTime64(3, 'UTC')", nullable: false },
      ],
    };
    const right = {
      name: "right_types",
      kind: "table" as const,
      columns: [
        { name: "n", type: "Int32", nullable: false },
        { name: "when", type: "Nullable(DateTime64(3))", nullable: true },
      ],
    };
    const spec: MergePlanInput = {
      version: 2,
      sources: [
        { alias: "a", dataSourceId: "src_a", resource: "left_types" },
        { alias: "b", dataSourceId: "src_b", resource: "right_types" },
      ],
      steps: [{ op: "union", inputs: ["a", "b"], provenance: false }],
    };
    const result = await executeMerge(spec, {
      sources: {
        a: memoryAdapter("clickhouse", [{ resource: left, rows: [{ n: 1, when: "2026-06-15 13:45:30.000" }] }]),
        b: memoryAdapter("clickhouse", [{ resource: right, rows: [{ n: 2, when: "2026-06-15 13:45:30.000" }] }]),
      },
    });
    expect(result.schema).toEqual([
      { name: "n", type: "number", nullable: true },
      { name: "when", type: "date", nullable: true },
    ]);
    expect(result.rows).toEqual([
      { n: 1, when: "2026-06-15T13:45:30.000Z" },
      { n: 2, when: "2026-06-15T13:45:30.000Z" },
    ]);
  });

  it("casts boolean and number to text when the families differ", async () => {
    const spec: MergePlanInput = {
      version: 2,
      sources: [
        { alias: "a", dataSourceId: "src_a", resource: "flags" },
        { alias: "b", dataSourceId: "src_b", resource: "numbers" },
      ],
      steps: [{ op: "union", inputs: ["a", "b"], provenance: false }],
    };
    const result = await executeMerge(spec, {
      sources: {
        a: memoryAdapter("postgres", [{ resource: flags, rows: [{ flag: true }] }]),
        b: memoryAdapter("mongodb", [{ resource: numbers, rows: [{ flag: 1 }] }]),
      },
    });
    expect(result.rows).toEqual([{ flag: "true" }, { flag: "1" }]);
    expect(result.schema[0]).toEqual({ name: "flag", type: "string", nullable: false });
  });

  it("uses an explicit column map and a renamed provenance column", async () => {
    const spec: MergePlanInput = {
      version: 2,
      sources: [
        { alias: "a", dataSourceId: "src_a", resource: "people" },
        { alias: "b", dataSourceId: "src_b", resource: "accounts" },
      ],
      steps: [
        {
          op: "union",
          inputs: ["a", "b"],
          provenance: "origin",
          mapping: [
            {
              output: "email",
              from: [
                { input: "a", column: "name" },
                { input: "b", column: "mail" },
              ],
            },
          ],
        },
      ],
    };
    const result = await executeMerge(spec, {
      sources: {
        a: adapter("postgres", people, [{ id: 1, name: "Ada", city: "Paris" }]),
        b: adapter("mongodb", accounts, [{ id: "2", name: "Bea", mail: "b@x" }]),
      },
    });
    expect(result.rows).toEqual([
      { origin: "a", email: "Ada" },
      { origin: "b", email: "b@x" },
    ]);
    expect(result.rows[0]).not.toHaveProperty("city");
  });
});

describe("join plans", () => {
  it("joins three sources in order", async () => {
    const orders = {
      name: "orders",
      kind: "table" as const,
      columns: [
        { name: "id", type: "text", nullable: false },
        { name: "customer_id", type: "text", nullable: false },
        { name: "region_id", type: "text", nullable: false },
      ],
    };
    const customers = {
      name: "customers",
      kind: "collection" as const,
      columns: [
        { name: "id", type: "string", nullable: false },
        { name: "name", type: "string", nullable: false },
      ],
    };
    const regions = {
      name: "regions",
      kind: "table" as const,
      columns: [
        { name: "id", type: "varchar", nullable: false },
        { name: "city", type: "varchar", nullable: false },
      ],
    };
    const spec: MergePlanInput = {
      version: 2,
      sources: [
        { alias: "orders", dataSourceId: "src_orders", resource: "orders" },
        { alias: "customers", dataSourceId: "src_customers", resource: "customers" },
        { alias: "regions", dataSourceId: "src_regions", resource: "regions" },
      ],
      steps: [
        {
          op: "join",
          as: "oc",
          left: "orders",
          right: "customers",
          joinType: "inner",
          keys: [{ left: "customer_id", right: "id" }],
          columns: [
            { output: "id", from: "orders", column: "id" },
            { output: "region_id", from: "orders", column: "region_id" },
            { output: "name", from: "customers", column: "name" },
          ],
        },
        {
          op: "join",
          left: "oc",
          right: "regions",
          joinType: "left",
          keys: [{ left: "region_id", right: "id" }],
          columns: [
            { output: "id", from: "oc", column: "id" },
            { output: "name", from: "oc", column: "name" },
            { output: "city", from: "regions", column: "city" },
          ],
        },
      ],
    };
    const result = await executeMerge(spec, {
      sources: {
        orders: memoryAdapter("postgres", [
          { resource: orders, rows: [{ id: "o1", customer_id: "c1", region_id: "r1" }] },
        ]),
        customers: memoryAdapter("mongodb", [{ resource: customers, rows: [{ id: "c1", name: "Ada" }] }]),
        regions: memoryAdapter("mysql", [{ resource: regions, rows: [{ id: "r1", city: "Paris" }] }]),
      },
    });
    expect(result.rows).toEqual([{ id: "o1", name: "Ada", city: "Paris" }]);
    expect(result.quality.steps).toHaveLength(2);
    expect(result.quality.steps?.every((step) => step.op === "join" && step.join?.guard.blocked === false)).toBe(true);
  });

  it("reports the fan-out guard for each join step", async () => {
    const ids = {
      name: "ids",
      kind: "table" as const,
      columns: [{ name: "id", type: "text", nullable: false }],
    };
    const spec: MergePlanInput = {
      version: 2,
      sources: [
        { alias: "a", dataSourceId: "src_a", resource: "ids" },
        { alias: "b", dataSourceId: "src_b", resource: "ids" },
        { alias: "c", dataSourceId: "src_c", resource: "ids" },
      ],
      steps: [
        {
          op: "join",
          as: "ab",
          left: "a",
          right: "b",
          joinType: "inner",
          keys: [{ left: "id", right: "id" }],
          columns: [{ output: "id", from: "a", column: "id" }],
        },
        {
          op: "join",
          left: "ab",
          right: "c",
          joinType: "inner",
          keys: [{ left: "id", right: "id" }],
          columns: [{ output: "id", from: "ab", column: "id" }],
        },
      ],
    };
    const rows = [{ id: "1" }, { id: "1" }];
    const result = await executeMerge(spec, {
      sources: {
        a: memoryAdapter("postgres", [{ resource: ids, rows }]),
        b: memoryAdapter("mongodb", [{ resource: ids, rows }]),
        c: memoryAdapter("mysql", [{ resource: ids, rows: [{ id: "1" }] }]),
      },
    });
    expect(result.rowCount).toBe(4);
    expect(result.quality.guard.blocked).toBe(true);
    expect(result.quality.steps?.[0]?.join?.guard.blocked).toBe(true);
    expect(result.quality.steps?.[1]?.join?.guard.blocked).toBe(false);
    expect(result.quality.guard.reasons[0]).toContain("ab:");
  });

  it("matches a two-source join when the plan has one join step", async () => {
    const leftRows = [{ id: 1, name: "Ada", city: "Paris" }];
    const rightRows = [{ id: "1", name: "Ada", mail: "a@x" }];
    const legacy = await executeMerge(pairSpec(), {
      a: adapter("postgres", people, leftRows),
      b: adapter("mongodb", accounts, rightRows),
    });
    const plan: MergePlanInput = {
      version: 2,
      sources: [
        { alias: "a", dataSourceId: "src_pg", resource: "people" },
        { alias: "b", dataSourceId: "src_mongo", resource: "accounts" },
      ],
      steps: [
        {
          op: "join",
          left: "a",
          right: "b",
          joinType: "inner",
          keys: [{ left: "id", right: "id" }],
          keyCoercion: "string",
          columns: [
            { output: "id", from: "a", column: "id" },
            { output: "name", from: "a", column: "name" },
          ],
        },
      ],
    };
    const next = await executeMerge(plan, {
      sources: {
        a: adapter("postgres", people, leftRows),
        b: adapter("mongodb", accounts, rightRows),
      },
    });
    expect(next.rows).toEqual(legacy.rows);
  });
});

describe("plan collisions", () => {
  function schemas(): Record<string, AdapterSchema> {
    return {
      a: { kind: "postgres", resources: [people] },
      b: { kind: "mongodb", resources: [{ ...accounts, columns: [...accounts.columns, { name: "Email", type: "string", nullable: false }] }] },
    };
  }

  it("rejects two join outputs that share a name", () => {
    const spec: MergePlanInput = {
      version: 2,
      sources: [
        { alias: "a", dataSourceId: "src_a", resource: "people" },
        { alias: "b", dataSourceId: "src_b", resource: "accounts" },
      ],
      steps: [
        {
          op: "join",
          left: "a",
          right: "b",
          joinType: "inner",
          keys: [{ left: "id", right: "id" }],
          keyCoercion: "string",
          columns: [
            { output: "id", from: "a", column: "id" },
            { output: "id", from: "b", column: "id" },
          ],
        },
      ],
    };
    expect(() => validateMergeSpec(spec, schemas())).toThrow(/Column name collision on `id`/);
  });

  it("rejects union names that differ only by case", () => {
    const spec: MergePlanInput = {
      version: 2,
      sources: [
        { alias: "a", dataSourceId: "src_a", resource: "people" },
        { alias: "b", dataSourceId: "src_b", resource: "accounts" },
      ],
      steps: [{ op: "union", inputs: ["a", "b"] }],
    };
    const pair = schemas();
    pair.a = {
      kind: "postgres",
      resources: [{ ...people, columns: [{ name: "email", type: "text", nullable: false }] }],
    };
    pair.b = {
      kind: "mongodb",
      resources: [{ ...accounts, columns: [{ name: "Email", type: "string", nullable: false }] }],
    };
    expect(() => validateMergeSpec(spec, pair)).toThrow(MergeSpecError);
    expect(() => validateMergeSpec(spec, pair)).toThrow(/differ only by case/);
  });

  it("rejects a provenance column that matches an aligned name", () => {
    const spec: MergePlanInput = {
      version: 2,
      sources: [
        { alias: "a", dataSourceId: "src_a", resource: "people" },
        { alias: "b", dataSourceId: "src_b", resource: "accounts" },
      ],
      steps: [{ op: "union", inputs: ["a", "b"], provenance: "id" }],
    };
    expect(() => validateMergeSpec(spec, schemas())).toThrow(/provenance column `id`/);
  });
});
