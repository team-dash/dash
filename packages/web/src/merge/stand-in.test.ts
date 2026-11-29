import type { AdapterSchema, DataAdapter } from "@dash/core";
import { describe, expect, it } from "vitest";
import type { MergeSpecInput } from "./contracts.ts";
import { MergeSpecError } from "./errors.ts";
import { executeMerge, validateMergeSpec } from "./stand-in.ts";

function schema(name: string, columns: Array<{ name: string; type: string }>, extra?: string): AdapterSchema {
  return {
    kind: "postgres",
    resources: [
      {
        name,
        kind: "table",
        columns: columns.map((column) => ({ name: column.name, type: column.type, nullable: false })),
      },
      ...(extra
        ? [
            {
              name: extra,
              kind: "table" as const,
              columns: columns.map((column) => ({ name: column.name, type: column.type, nullable: false })),
            },
          ]
        : []),
    ],
  };
}

function input(): MergeSpecInput {
  return {
    sourceA: { dataSourceId: "pg", resource: "customers" },
    sourceB: { dataSourceId: "bq", resource: "orders" },
    joinType: "inner",
    keys: [{ left: "email", right: "email" }],
    columns: [
      { output: "email", source: "a", column: "email" },
      { output: "total", source: "b", column: "total" },
    ],
  };
}

const leftSchema = schema("customers", [
  { name: "email", type: "text" },
  { name: "name", type: "text" },
]);
const rightSchema = schema("orders", [
  { name: "email", type: "string" },
  { name: "total", type: "integer" },
]);

function adapter(rows: Record<string, unknown>[]): DataAdapter {
  return {
    kind: "postgres",
    async testConnection() {
      return { ok: true, latencyMs: 0, message: "ok" };
    },
    async introspectSchema() {
      return leftSchema;
    },
    async query() {
      return { columns: [], rows, rowCount: rows.length, truncated: false };
    },
    async close() {},
  };
}

describe("validateMergeSpec", () => {
  it("fills defaults and the output schema", () => {
    const spec = validateMergeSpec(input(), { a: leftSchema, b: rightSchema });
    expect(spec.dedupe).toBe("all");
    expect(spec.keyCoercion).toBe("strict");
    expect(spec.outputSchema.map((column) => column.name)).toEqual(["email", "total"]);
    expect(spec.outputSchema[1]).toMatchObject({ type: "integer", nullable: false });
  });

  it("rejects a column that is not on the resource", () => {
    expect(() =>
      validateMergeSpec(
        { ...input(), columns: [{ output: "missing", source: "a", column: "missing" }] },
        { a: leftSchema, b: rightSchema },
      ),
    ).toThrow(MergeSpecError);
  });

  it("rejects two resources with the same short name", () => {
    const ambiguous = schema("orders", [{ name: "email", type: "text" }], "orders");
    expect(() => validateMergeSpec(input(), { a: leftSchema, b: ambiguous })).toThrow(
      expect.objectContaining({ code: "ambiguous" }),
    );
  });

  it("rejects a strict key whose types differ", () => {
    const numeric = schema("orders", [
      { name: "email", type: "integer" },
      { name: "total", type: "integer" },
    ]);
    expect(() => validateMergeSpec(input(), { a: leftSchema, b: numeric })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
  });
});

describe("executeMerge", () => {
  it("keeps matching rows and does not match a null key", async () => {
    const result = await executeMerge(
      validateMergeSpec(input(), { a: leftSchema, b: rightSchema }),
      {
        a: adapter([
          { email: "a@x", name: "Ada" },
          { email: null, name: "No address" },
        ]),
        b: adapter([
          { email: "a@x", total: 5 },
          { email: null, total: 1 },
        ]),
      },
    );
    expect(result.rows).toEqual([{ email: "a@x", total: 5 }]);
    expect(result.schema.map((column) => column.name)).toEqual(["email", "total"]);
  });
});
