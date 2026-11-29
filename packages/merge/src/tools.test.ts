import type { AdapterQueryResult, AdapterSchema } from "@dash/core";
import { describe, expect, it } from "vitest";
import { memoryAdapter } from "./memory-adapter.ts";
import { MERGE_SPEC_JSON_SCHEMA } from "./spec.ts";
import { MERGE_TOOL_ROW_LIMIT, previewMergeSources, runMergeSpec } from "./tools.ts";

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

const sourceA = { dataSourceId: "src_pg", resource: "public.customers" };
const sourceB = { dataSourceId: "src_mongo", resource: "accounts" };

function spec(keyCoercion: "strict" | "string" = "string") {
  return {
    sourceA,
    sourceB,
    joinType: "inner" as const,
    keys: [{ left: "id", right: "customer_id" }],
    columns: [
      { output: "customer_id", source: "a" as const, column: "id" },
      { output: "region", source: "b" as const, column: "region" },
    ],
    keyCoercion,
  };
}

describe("MERGE_SPEC_JSON_SCHEMA", () => {
  it("names the fields a model must send", () => {
    expect(MERGE_SPEC_JSON_SCHEMA).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: expect.arrayContaining(["sourceA", "sourceB", "joinType", "keys", "columns"]),
    });
  });
});

describe("previewMergeSources", () => {
  it("returns both schemas, sample rows, and the merge spec schema", async () => {
    const samples: string[] = [];
    const result = await previewMergeSources(
      { sourceA, sourceB, sampleSize: 1 },
      {
        async schema(id) {
          return id === "src_pg" ? postgresSchema : mongoSchema;
        },
        async sample(id, resource, limit) {
          samples.push(`${id}:${resource}:${limit}`);
          const rows = id === "src_pg" ? [{ id: 1, email: "a@x.com" }] : [{ customer_id: "1", region: "us" }];
          const sample: AdapterQueryResult = {
            columns: [],
            rows,
            rowCount: rows.length,
            truncated: false,
          };
          return sample;
        },
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sourceA.schema.kind).toBe("postgres");
    expect(result.sourceB.schema.kind).toBe("mongodb");
    expect(result.sourceA.sample.rows).toEqual([{ id: 1, email: "a@x.com" }]);
    expect(result.sourceB.sample.rows).toEqual([{ customer_id: "1", region: "us" }]);
    expect(samples).toEqual(["src_pg:public.customers:1", "src_mongo:accounts:1"]);
    expect(result.mergeSpecSchema).toBe(MERGE_SPEC_JSON_SCHEMA);
  });

  it("rejects a bad sample size before it reads a source", async () => {
    let reads = 0;
    const result = await previewMergeSources(
      { sourceA, sourceB, sampleSize: 0 },
      {
        async schema() {
          reads += 1;
          return postgresSchema;
        },
        async sample() {
          reads += 1;
          throw new Error("should not read");
        },
      },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toMatch(/sampleSize/);
    expect(reads).toBe(0);
  });

  it("names the real resources when the model picks a missing one", async () => {
    const result = await previewMergeSources(
      { sourceA: { dataSourceId: "src_pg", resource: "missing" }, sourceB },
      {
        async schema() {
          return postgresSchema;
        },
        async sample() {
          throw new Error("postgres://user:secret@db");
        },
      },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toMatch(/public\.customers/);
    expect(result.message).not.toMatch(/secret/);
  });

  it("hides a driver error from the model", async () => {
    const result = await previewMergeSources(
      { sourceA, sourceB },
      {
        async schema() {
          throw new Error("password=secret host=db.internal");
        },
        async sample() {
          throw new Error("should not sample");
        },
      },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toMatch(/could not be read/);
    expect(result.message).not.toMatch(/secret/);
    expect(result.message).not.toMatch(/db\.internal/);
  });
});

describe("runMergeSpec", () => {
  it("runs a model spec on a postgres adapter and a mongodb adapter", async () => {
    const postgres = memoryAdapter("postgres", [
      {
        resource: postgresSchema.resources[0]!,
        rows: [
          { id: 1, email: "a@x.com" },
          { id: 2, email: "b@x.com" },
        ],
      },
    ]);
    const mongodb = memoryAdapter("mongodb", [
      {
        resource: mongoSchema.resources[0]!,
        rows: [
          { customer_id: "1", region: "us" },
          { customer_id: "9", region: "eu" },
        ],
      },
    ]);
    const result = await runMergeSpec(spec("string"), async (id) => (id === "src_pg" ? postgres : mongodb), {
      maxOutputRows: MERGE_TOOL_ROW_LIMIT,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toEqual([{ customer_id: 1, region: "us" }]);
  });

  it("returns a fix list and does not open adapters when the spec shape is wrong", async () => {
    let opened = 0;
    const result = await runMergeSpec({ ...spec(), joinType: "right" }, async () => {
      opened += 1;
      throw new Error("should not open");
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("invalid");
    expect(result.message).toMatch(/joinType must be inner, left, or full/);
    expect(result.message).toMatch(/try again/);
    expect(result.issues.length).toBeGreaterThan(0);
    expect(opened).toBe(0);
  });

  it("tells the model to set key coercion when the types differ", async () => {
    const postgres = memoryAdapter("postgres", [{ resource: postgresSchema.resources[0]!, rows: [{ id: 1, email: "a@x.com" }] }]);
    const mongodb = memoryAdapter("mongodb", [{ resource: mongoSchema.resources[0]!, rows: [{ customer_id: "1", region: "us" }] }]);
    const result = await runMergeSpec(spec("strict"), async (id) => (id === "src_pg" ? postgres : mongodb));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("invalid");
    expect(result.message).toMatch(/Join key types differ/);
    expect(result.message).toMatch(/integer/);
    expect(result.message).toMatch(/string/);
    expect(result.message).toMatch(/try again/);
    expect(result.issues.some((issue) => issue.path.startsWith("keys"))).toBe(true);
  });
});
