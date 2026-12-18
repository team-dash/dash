import type { AdapterQueryResult, AdapterSchema, DataAdapter } from "@dash/core";
import { describe, expect, it } from "vitest";
import { MergeExecutionError, MergeSpecError } from "./errors.ts";
import { executeMerge, streamMerge } from "./execute.ts";
import { memoryAdapter } from "./memory-adapter.ts";
import type { MergeSpecInput } from "./spec.ts";

const customers = {
  name: "customers",
  namespace: "public",
  kind: "table" as const,
  columns: [
    { name: "id", type: "integer", nullable: false },
    { name: "email", type: "text", nullable: false },
    { name: "plan", type: "text", nullable: false },
  ],
};

const accounts = {
  name: "accounts",
  kind: "collection" as const,
  columns: [
    { name: "customer_id", type: "string", nullable: false },
    { name: "email", type: "string", nullable: false },
    { name: "region", type: "string", nullable: true },
  ],
};

const postgresRows: Record<string, unknown>[] = [
  { id: 1, email: "a@x.com", plan: "pro" },
  { id: 2, email: "b@x.com", plan: "free" },
  { id: 3, email: "c@x.com", plan: "pro" },
  { id: 4, email: "d@x.com", plan: "pro" },
];

const mongoRows: Record<string, unknown>[] = [
  { customer_id: "1", email: "a@x.com", region: "us" },
  { customer_id: "2", email: "other@x.com", region: "eu" },
  { customer_id: "9", email: "z@x.com", region: "us" },
];

function spec(joinType: MergeSpecInput["joinType"] = "inner"): MergeSpecInput {
  return {
    sourceA: { dataSourceId: "src_pg", resource: "public.customers" },
    sourceB: { dataSourceId: "src_mongo", resource: "accounts" },
    joinType,
    keys: [{ left: "id", right: "customer_id" }],
    columns: [
      { output: "customer_id", source: "a", column: "id" },
      { output: "customer_email", source: "a", column: "email" },
      { output: "account_email", source: "b", column: "email" },
      { output: "region", source: "b", column: "region" },
    ],
    keyCoercion: "string",
  };
}

function pair(leftRows: Record<string, unknown>[] = postgresRows, rightRows: Record<string, unknown>[] = mongoRows) {
  const postgres = memoryAdapter("postgres", [{ resource: customers, rows: leftRows }]);
  const mongodb = memoryAdapter("mongodb", [{ resource: accounts, rows: rightRows }]);
  return { postgres, mongodb, adapters: { a: postgres, b: mongodb } };
}

describe("executeMerge", () => {
  it("joins a postgres fixture to a mongodb fixture on a string key", async () => {
    const { postgres, mongodb, adapters } = pair();
    const result = await executeMerge(spec("inner"), adapters);
    expect(postgres.kind).toBe("postgres");
    expect(mongodb.kind).toBe("mongodb");
    expect(result.rowCount).toBe(2);
    expect(result.rows).toEqual([
      { customer_id: 1, customer_email: "a@x.com", account_email: "a@x.com", region: "us" },
      { customer_id: 2, customer_email: "b@x.com", account_email: "other@x.com", region: "eu" },
    ]);
    expect(result.schema.find((column) => column.name === "region")).toEqual({
      name: "region",
      type: "string",
      nullable: true,
    });
  });

  it("keeps unmatched postgres rows on a left join", async () => {
    const { adapters } = pair();
    const result = await executeMerge(spec("left"), adapters);
    expect(result.rows.map((row) => row.customer_id)).toEqual([1, 2, 3, 4]);
    expect(result.rows[2]).toEqual({
      customer_id: 3,
      customer_email: "c@x.com",
      account_email: null,
      region: null,
    });
    expect(result.schema.find((column) => column.name === "account_email")?.nullable).toBe(true);
  });

  it("marks a column nullable when a row holds null that the source schema does not allow", async () => {
    const rows = [...postgresRows.slice(0, 3), { id: 4, email: "d@x.com", plan: null }];
    const { adapters } = pair(rows, [...mongoRows, { customer_id: "4", email: "d@x.com", region: "us" }]);
    const result = await executeMerge(
      { ...spec("inner"), columns: [...spec().columns, { output: "plan", source: "a", column: "plan" }] },
      adapters,
    );
    expect(result.rows.at(-1)).toMatchObject({ customer_id: 4, plan: null });
    expect(result.schema.find((column) => column.name === "plan")?.nullable).toBe(true);
    expect(result.schema.find((column) => column.name === "customer_email")?.nullable).toBe(false);
  });

  it("keeps unmatched rows from both sources on a full join", async () => {
    const { adapters } = pair();
    const stream = await streamMerge(spec("full"), adapters);
    const rows = [];
    for await (const row of stream.rows) rows.push(row);
    expect(rows.map((row) => [row.customer_id, row.account_email])).toEqual([
      [1, "a@x.com"],
      [2, "other@x.com"],
      [3, null],
      [4, null],
      [null, "z@x.com"],
    ]);
    expect(stream.schema.every((column) => column.nullable)).toBe(true);
  });

  it("applies the dedupe rule to many right rows", async () => {
    const right = [
      { customer_id: "1", email: "first@x.com", region: "eu" },
      { customer_id: "1", email: "last@x.com", region: "us" },
    ];
    const left = [{ id: 1, email: "a@x.com", plan: "pro" }];
    for (const dedupe of ["all", "first", "last"] as const) {
      const { adapters } = pair(left, right);
      const result = await executeMerge({ ...spec("inner"), dedupe }, adapters);
      const emails = result.rows.map((row) => row.account_email);
      if (dedupe === "all") expect(emails).toEqual(["first@x.com", "last@x.com"]);
      if (dedupe === "first") expect(emails).toEqual(["first@x.com"]);
      if (dedupe === "last") expect(emails).toEqual(["last@x.com"]);
    }
  });

  it("collapses unmatched right rows with the dedupe rule", async () => {
    const { adapters } = pair(
      [{ id: 1, email: "a@x.com", plan: "pro" }],
      [
        { customer_id: "2", email: "first@x.com", region: "eu" },
        { customer_id: "2", email: "last@x.com", region: "us" },
      ],
    );
    const result = await executeMerge({ ...spec("full"), dedupe: "first" }, adapters);
    expect(result.rows).toEqual([
      { customer_id: 1, customer_email: "a@x.com", account_email: null, region: null },
      { customer_id: null, customer_email: null, account_email: "first@x.com", region: "eu" },
    ]);
  });

  it("reads a large source in batches", async () => {
    const count = 2_500;
    const left = Array.from({ length: count }, (_, index) => ({
      id: index + 1,
      email: `a${index}@x.com`,
      plan: "pro",
    }));
    const right = Array.from({ length: count }, (_, index) => ({
      customer_id: String(index + 1),
      email: `b${index}@x.com`,
      region: "us",
    }));
    const { postgres, mongodb, adapters } = pair(left, right);
    const result = await executeMerge(spec("inner"), adapters, { batchSize: 1_000 });
    expect(result.rowCount).toBe(count);
    expect(result.rows[0]?.customer_id).toBe(1);
    expect(result.rows[2499]?.customer_email).toBe("a2499@x.com");
    expect(postgres.queries.map((query) => query.offset)).toEqual([0, 1000, 2000]);
    expect(mongodb.queries.map((query) => query.offset)).toEqual([0, 1000, 2000]);
    expect(postgres.queries[0]?.limit).toBe(1000);
  });

  it("pushes filters to the source query", async () => {
    const { postgres, adapters } = pair();
    const result = await executeMerge(
      {
        ...spec("inner"),
        filters: [{ source: "a", column: "plan", op: "in", value: ["pro"] }],
      },
      adapters,
    );
    expect(result.rows.map((row) => row.customer_id)).toEqual([1]);
    expect(postgres.queries[0]?.filters).toEqual([{ column: "plan", op: "in", value: ["pro"] }]);
  });

  it("stops before the read when key types differ", async () => {
    const { postgres, adapters } = pair();
    await expect(executeMerge({ ...spec("inner"), keyCoercion: "strict" }, adapters)).rejects.toBeInstanceOf(
      MergeSpecError,
    );
    expect(postgres.queries).toHaveLength(0);
    expect(postgres.introspections).toBe(1);
  });

  it("joins decimal text to a number in strict mode and keeps a large value exact", async () => {
    const amounts = {
      name: "amounts",
      kind: "table" as const,
      columns: [
        { name: "amt", type: "numeric", nullable: false },
        { name: "tag", type: "text", nullable: false },
      ],
    };
    const other = {
      ...amounts,
      columns: [
        { name: "amt", type: "decimal", nullable: false },
        { name: "tag", type: "text", nullable: false },
      ],
    };
    const postgres = memoryAdapter("postgres", [
      {
        resource: amounts,
        rows: [
          { amt: "10.50", tag: "a" },
          { amt: "9007199254740993.50", tag: "big" },
        ],
      },
    ]);
    const mysql = memoryAdapter("mysql", [
      {
        resource: other,
        rows: [
          { amt: 10.5, tag: "n" },
          { amt: "9007199254740993.5", tag: "exact" },
          { amt: "9007199254740993.6", tag: "near" },
        ],
      },
    ]);
    const result = await executeMerge(
      {
        sourceA: { dataSourceId: "src_pg", resource: "amounts" },
        sourceB: { dataSourceId: "src_my", resource: "amounts" },
        joinType: "inner",
        keys: [{ left: "amt", right: "amt" }],
        columns: [
          { output: "left_tag", source: "a", column: "tag" },
          { output: "right_tag", source: "b", column: "tag" },
        ],
        keyCoercion: "strict",
      },
      { a: postgres, b: mysql },
    );
    expect(result.rows).toEqual([
      { left_tag: "a", right_tag: "n" },
      { left_tag: "big", right_tag: "exact" },
    ]);
  });

  it("rejects text that is not a number when the schema type is number", async () => {
    const amounts = {
      name: "amounts",
      kind: "table" as const,
      columns: [{ name: "amt", type: "numeric", nullable: false }],
    };
    const postgres = memoryAdapter("postgres", [{ resource: amounts, rows: [{ amt: "abc" }] }]);
    const mysql = memoryAdapter("mysql", [{ resource: amounts, rows: [{ amt: 1 }] }]);
    await expect(
      executeMerge(
        {
          sourceA: { dataSourceId: "src_pg", resource: "amounts" },
          sourceB: { dataSourceId: "src_my", resource: "amounts" },
          joinType: "inner",
          keys: [{ left: "amt", right: "amt" }],
          columns: [{ output: "amt", source: "a", column: "amt" }],
          keyCoercion: "strict",
        },
        { a: postgres, b: mysql },
      ),
    ).rejects.toThrow(/schema type is number/);
  });

  it("rejects a runtime value whose type does not match the schema", async () => {
    const textCustomers = {
      ...customers,
      columns: customers.columns.map((column) => (column.name === "id" ? { ...column, type: "text" } : column)),
    };
    const postgres = memoryAdapter("postgres", [{ resource: textCustomers, rows: [{ id: 1, email: "a@x.com", plan: "pro" }] }]);
    const mongodb = memoryAdapter("mongodb", [{ resource: accounts, rows: [{ customer_id: "1", email: "a@x.com", region: "us" }] }]);
    await expect(
      executeMerge({ ...spec("inner"), keyCoercion: "strict" }, { a: postgres, b: mongodb }),
    ).rejects.toThrow(/schema type is string/);
  });

  it("does not match a null key to another null key", async () => {
    const { adapters } = pair(
      [
        { id: null, email: "n@x.com", plan: "pro" },
        { id: 1, email: "a@x.com", plan: "pro" },
      ],
      [
        { customer_id: null, email: "null@x.com", region: "us" },
        { customer_id: "1", email: "a@x.com", region: "eu" },
      ],
    );
    const result = await executeMerge(spec("full"), adapters);
    expect(result.rows).toEqual([
      { customer_id: 1, customer_email: "a@x.com", account_email: "a@x.com", region: "eu" },
      { customer_id: null, customer_email: "n@x.com", account_email: null, region: null },
      { customer_id: null, customer_email: null, account_email: "null@x.com", region: "us" },
    ]);
  });

  it("coerces numeric text for the join and for output values", async () => {
    const { adapters } = pair(
      [{ id: 1, email: "true", plan: "pro" }],
      [{ customer_id: "1.0", email: "a@x.com", region: "us" }],
    );
    const result = await executeMerge(
      {
        ...spec("inner"),
        keyCoercion: "number",
        columns: [
          { output: "qty", source: "b", column: "customer_id", coerce: "number" },
          { output: "active", source: "a", column: "email", coerce: "boolean" },
        ],
      },
      adapters,
    );
    expect(result.rows).toEqual([{ qty: 1, active: true }]);
    expect(result.schema.map((column) => column.type)).toEqual(["number", "boolean"]);
  });

  it("joins on two keys together", async () => {
    const { adapters } = pair(
      [
        { id: 1, email: "a@x.com", plan: "us" },
        { id: 1, email: "b@x.com", plan: "eu" },
      ],
      [
        { customer_id: "1", email: "a@x.com", region: "us" },
        { customer_id: "1", email: "b@x.com", region: "eu" },
      ],
    );
    const result = await executeMerge(
      {
        ...spec("inner"),
        keys: [
          { left: "id", right: "customer_id" },
          { left: "plan", right: "region" },
        ],
        columns: [
          { output: "customer_email", source: "a", column: "email" },
          { output: "region", source: "b", column: "region" },
        ],
      },
      adapters,
    );
    expect(result.rows).toEqual([
      { customer_email: "b@x.com", region: "eu" },
      { customer_email: "a@x.com", region: "us" },
    ]);
  });

  it("rejects a bigint that does not fit a number", async () => {
    const resource = {
      name: "ids",
      kind: "table" as const,
      columns: [{ name: "id", type: "integer", nullable: false }],
    };
    const postgres = memoryAdapter("postgres", [
      { resource: { ...resource, namespace: "public" }, rows: [{ id: BigInt(Number.MAX_SAFE_INTEGER) + 2n }] },
    ]);
    const mongodb = memoryAdapter("mongodb", [{ resource, rows: [{ id: 1 }] }]);
    await expect(
      executeMerge(
        {
          sourceA: { dataSourceId: "src_pg", resource: "public.ids" },
          sourceB: { dataSourceId: "src_mongo", resource: "ids" },
          joinType: "inner",
          keyCoercion: "number",
          keys: [{ left: "id", right: "id" }],
          columns: [{ output: "id", source: "a", column: "id" }],
        },
        { a: postgres, b: mongodb },
      ),
    ).rejects.toThrow(/too large for a number/);
  });

  it("matches a date value to date text and coerces the output", async () => {
    const created = new Date("2024-01-02T03:04:05.000Z");
    const leftResource = {
      name: "customers",
      namespace: "public",
      kind: "table" as const,
      columns: [{ name: "created", type: "timestamp", nullable: false }],
    };
    const rightResource = {
      name: "accounts",
      kind: "collection" as const,
      columns: [{ name: "created", type: "timestamp", nullable: false }],
    };
    const postgres = memoryAdapter("postgres", [{ resource: leftResource, rows: [{ created }] }]);
    const mongodb = memoryAdapter("mongodb", [
      { resource: rightResource, rows: [{ created: "2024-01-02T03:04:05.000Z" }] },
    ]);
    const result = await executeMerge(
      {
        sourceA: { dataSourceId: "src_pg", resource: "public.customers" },
        sourceB: { dataSourceId: "src_mongo", resource: "accounts" },
        joinType: "inner",
        keys: [{ left: "created", right: "created" }],
        columns: [{ output: "created_at", source: "a", column: "created", coerce: "date" }],
        keyCoercion: "strict",
      },
      { a: postgres, b: mongodb },
    );
    expect(result.rows).toEqual([{ created_at: "2024-01-02T03:04:05.000Z" }]);
    expect(result.schema[0]).toEqual({ name: "created_at", type: "date", nullable: false });
  });

  it("matches a bigint key to a number key", async () => {
    const resource = {
      name: "ids",
      kind: "table" as const,
      columns: [{ name: "id", type: "integer", nullable: false }],
    };
    const postgres = memoryAdapter("postgres", [{ resource: { ...resource, namespace: "public" }, rows: [{ id: 1n }] }]);
    const mongodb = memoryAdapter("mongodb", [{ resource, rows: [{ id: 1 }] }]);
    const result = await executeMerge(
      {
        sourceA: { dataSourceId: "src_pg", resource: "public.ids" },
        sourceB: { dataSourceId: "src_mongo", resource: "ids" },
        joinType: "inner",
        keys: [{ left: "id", right: "id" }],
        columns: [{ output: "id", source: "b", column: "id" }],
      },
      { a: postgres, b: mongodb },
    );
    expect(result.rows).toEqual([{ id: 1 }]);
  });

  it("rejects a value that cannot be coerced", async () => {
    const cases: Array<{ coerce: "number" | "boolean" | "date"; value: unknown; message: RegExp }> = [
      { coerce: "number", value: "abc", message: /not a number/ },
      { coerce: "boolean", value: "yes", message: /not a boolean/ },
      { coerce: "date", value: "nope", message: /not a date/ },
    ];
    for (const item of cases) {
      const { adapters } = pair(
        [{ id: 1, email: item.value, plan: "pro" }],
        [{ customer_id: "1", email: "a@x.com", region: "us" }],
      );
      await expect(
        executeMerge(
          {
            ...spec("inner"),
            columns: [{ output: "label", source: "a", column: "email", coerce: item.coerce }],
          },
          adapters,
        ),
      ).rejects.toThrow(item.message);
    }
  });

  it("rejects an object join key", async () => {
    const { adapters } = pair(
      [{ id: { bad: true }, email: "a@x.com", plan: "pro" }],
      [{ customer_id: "1", email: "a@x.com", region: "us" }],
    );
    await expect(executeMerge(spec("inner"), adapters)).rejects.toThrow(/not a scalar/);
  });

  it("stops when the output cap is reached", async () => {
    const { adapters } = pair();
    await expect(executeMerge(spec("left"), adapters, { maxOutputRows: 2 })).rejects.toThrow(
      /more than 2 rows/,
    );
  });

  it("stops when a source page does not end", async () => {
    const schema: AdapterSchema = {
      kind: "postgres",
      resources: [customers],
    };
    const looping = (kind: "postgres" | "mongodb"): DataAdapter => ({
      kind,
      async testConnection() {
        return { ok: true, latencyMs: 0, message: "Connected" };
      },
      async introspectSchema() {
        return schema.kind === kind
          ? schema
          : { kind, resources: [accounts] };
      },
      async query(): Promise<AdapterQueryResult> {
        return {
          columns: [],
          rows: [{ id: 1, email: "a@x.com", plan: "pro", customer_id: "1", region: "us" }],
          rowCount: 1,
          truncated: true,
        };
      },
      async close() {},
    });
    await expect(
      executeMerge(spec("inner"), { a: looping("postgres"), b: looping("mongodb") }, { maxSourceRows: 3, batchSize: 2 }),
    ).rejects.toBeInstanceOf(MergeExecutionError);
  });

  it("rejects a batch size the adapter contract does not allow", async () => {
    const { postgres, adapters } = pair();
    await expect(executeMerge(spec("inner"), adapters, { batchSize: 0 })).rejects.toThrow(/batchSize/);
    expect(postgres.introspections).toBe(0);
  });
});
