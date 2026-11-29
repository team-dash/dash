import type { AdapterQuery, AdapterQueryResult, AdapterSchema, DataAdapter } from "@dash/core";
import { describe, expect, it } from "vitest";
import { inspectMergeSources, mergeData } from "./merge-mcp.ts";

const postgresSchema: AdapterSchema = {
  kind: "postgres",
  resources: [
    {
      name: "customers",
      namespace: "public",
      kind: "table",
      columns: [
        { name: "id", type: "integer", nullable: false },
        { name: "email", type: "text", nullable: false },
      ],
    },
  ],
};

const mongoSchema: AdapterSchema = {
  kind: "mongodb",
  resources: [
    {
      name: "accounts",
      kind: "collection",
      columns: [
        { name: "customer_id", type: "string", nullable: false },
        { name: "region", type: "string", nullable: true },
      ],
    },
  ],
};

function adapter(kind: "postgres" | "mongodb", schema: AdapterSchema, rows: Record<string, unknown>[]): DataAdapter {
  return {
    kind,
    async testConnection() {
      return { ok: true, latencyMs: 0, message: "Connected" };
    },
    async introspectSchema() {
      return schema;
    },
    async query(query: AdapterQuery): Promise<AdapterQueryResult> {
      const start = query.offset ?? 0;
      const page = rows.slice(start, start + (query.limit ?? rows.length));
      return { columns: schema.resources[0]!.columns, rows: page, rowCount: page.length, truncated: false };
    },
    async close() {},
  };
}

describe("merge MCP tools", () => {
  it("returns both schemas, sample rows, and the spec schema", async () => {
    const result = await inspectMergeSources(
      {
        sourceA: { dataSourceId: "src_pg", resource: "public.customers" },
        sourceB: { dataSourceId: "src_mongo", resource: "accounts" },
        sampleSize: 1,
      },
      {
        async schema(id) {
          return id === "src_pg" ? postgresSchema : mongoSchema;
        },
        async sample(id) {
          return {
            columns: [],
            rows: id === "src_pg" ? [{ id: 1, email: "a@x.com" }] : [{ customer_id: "1", region: "us" }],
            rowCount: 1,
            truncated: false,
          };
        },
      },
    );
    expect(result.isError).toBe(false);
    if (result.isError) return;
    const body = result.value as {
      sourceA: { schema: { kind: string } };
      sourceB: { sample: { rows: unknown[] } };
      mergeSpecSchema: { required: string[] };
    };
    expect(body.sourceA.schema.kind).toBe("postgres");
    expect(body.sourceB.sample.rows).toEqual([{ customer_id: "1", region: "us" }]);
    expect(body.mergeSpecSchema.required).toEqual(expect.arrayContaining(["joinType", "keys", "columns"]));
  });

  it("returns a fix list when the model spec is not valid", async () => {
    const result = await mergeData({ joinType: "right", sourceA: { dataSourceId: "src_pg", resource: "customers" } }, async () => {
      throw new Error("password=secret");
    });
    expect(result.isError).toBe(true);
    if (!result.isError) return;
    expect(result.text).toMatch(/try again/);
    expect(result.text).not.toMatch(/secret/);
  });

  it("returns merged rows from a postgres adapter and a mongodb adapter", async () => {
    const postgres = adapter("postgres", postgresSchema, [{ id: 1, email: "a@x.com" }]);
    const mongodb = adapter("mongodb", mongoSchema, [{ customer_id: "1", region: "us" }]);
    const result = await mergeData(
      {
        sourceA: { dataSourceId: "src_pg", resource: "public.customers" },
        sourceB: { dataSourceId: "src_mongo", resource: "accounts" },
        joinType: "inner",
        keys: [{ left: "id", right: "customer_id" }],
        columns: [
          { output: "customer_id", source: "a", column: "id" },
          { output: "region", source: "b", column: "region" },
        ],
        keyCoercion: "string",
      },
      async (id) => (id === "src_pg" ? postgres : mongodb),
    );
    expect(result.isError).toBe(false);
    if (result.isError) return;
    expect(result.value).toMatchObject({ rows: [{ customer_id: 1, region: "us" }] });
  });
});
