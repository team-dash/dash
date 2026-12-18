import { describe, expect, it } from "vitest";
import { MergeSpecError } from "./errors.ts";
import { MAX_MERGE_KEYS, MERGE_SPEC_JSON_SCHEMA, columnTypeFamily, validateMergeSpec, type MergeSchemaPair } from "./spec.ts";

const sourceA = { dataSourceId: "src_a", resource: "public.customers" };
const sourceB = { dataSourceId: "src_b", resource: "accounts" };

function schemas(): MergeSchemaPair {
  return {
    a: {
      kind: "postgres",
      resources: [
        {
          name: "customers",
          namespace: "public",
          kind: "table",
          columns: [
            { name: "id", type: "integer", nullable: false },
            { name: "email", type: "text", nullable: false },
            { name: "plan", type: "text", nullable: false },
          ],
        },
      ],
    },
    b: {
      kind: "mongodb",
      resources: [
        {
          name: "accounts",
          kind: "collection",
          columns: [
            { name: "customer_id", type: "string", nullable: false },
            { name: "email", type: "string", nullable: false },
            { name: "region", type: "string", nullable: true },
          ],
        },
      ],
    },
  };
}

function validInput() {
  return {
    sourceA,
    sourceB,
    joinType: "inner" as const,
    keys: [{ left: "id", right: "customer_id" }],
    columns: [
      { output: "customer_id", source: "a" as const, column: "id" },
      { output: "customer_email", source: "a" as const, column: "email" },
      { output: "account_email", source: "b" as const, column: "email" },
      { output: "region", source: "b" as const, column: "region" },
    ],
    keyCoercion: "string" as const,
  };
}

describe("validateMergeSpec", () => {
  it("stores trim and lower case and drops flags that are off", () => {
    const kept = validateMergeSpec({ ...validInput(), keyNormalize: { trim: true, lower: false } }, schemas());
    if (!("sourceA" in kept)) throw new Error("expected a two-source spec");
    expect(kept.keyNormalize).toEqual({ trim: true });
    const plain = validateMergeSpec(validInput(), schemas());
    if (!("sourceA" in plain)) throw new Error("expected a two-source spec");
    expect(plain.keyNormalize).toBeUndefined();
    expect(() => validateMergeSpec({ ...validInput(), keyNormalize: { trim: "yes" } })).toThrow(/boolean/);
    expect(() => validateMergeSpec({ ...validInput(), keyNormalize: { trim: true, extra: true } })).toThrow(/extra|unrecognized|Unexpected/i);
  });

  it("accepts a spec and derives the output schema", () => {
    const spec = validateMergeSpec(validInput(), schemas());
    if (!("sourceA" in spec)) throw new Error("expected a two-source spec");
    expect(spec.dedupe).toBe("all");
    expect(spec.filters).toEqual([]);
    expect(spec.outputSchema).toEqual([
      { name: "customer_id", type: "number", nullable: false },
      { name: "customer_email", type: "string", nullable: false },
      { name: "account_email", type: "string", nullable: false },
      { name: "region", type: "string", nullable: true },
    ]);
  });

  it("marks source B columns nullable on a left join", () => {
    const spec = validateMergeSpec({ ...validInput(), joinType: "left" }, schemas());
    expect(spec.outputSchema.find((column) => column.name === "account_email")?.nullable).toBe(true);
    expect(spec.outputSchema.find((column) => column.name === "customer_email")?.nullable).toBe(false);
  });

  it("rejects a spec that is not the merge shape", () => {
    expect(() => validateMergeSpec({ ...validInput(), extra: true }, schemas())).toThrow(MergeSpecError);
    expect(() => validateMergeSpec({ ...validInput(), joinType: "right" }, schemas())).toThrow(
      /joinType must be inner, left, or full/,
    );
    expect(() => validateMergeSpec({ ...validInput(), keys: [] }, schemas())).toThrow(/at least one join key/);
    const tooManyKeys = Array.from({ length: MAX_MERGE_KEYS + 1 }, () => ({ left: "id", right: "customer_id" }));
    expect(() => validateMergeSpec({ ...validInput(), keys: tooManyKeys }, schemas())).toThrow(/join keys/);
  });

  it("rejects a prototype key as a column name", () => {
    expect(() =>
      validateMergeSpec(
        {
          ...validInput(),
          columns: [{ output: "__proto__", source: "a", column: "id" }],
        },
        schemas(),
      ),
    ).toThrow(/reserved/);
    expect(() =>
      validateMergeSpec(
        {
          ...validInput(),
          keys: [{ left: "constructor", right: "customer_id" }],
        },
        schemas(),
      ),
    ).toThrow(/reserved/);
  });

  it("rejects a repeated output name and a repeated join key", () => {
    const collision = validateError({
      ...validInput(),
      columns: [
        { output: "email", source: "a", column: "email" },
        { output: "email", source: "b", column: "email" },
      ],
    });
    expect(collision.code).toBe("invalid");
    expect(collision.message).toMatch(/Column name collision on `email`/);

    const caseNames = validateError({
      ...validInput(),
      columns: [
        { output: "Email", source: "a", column: "email" },
        { output: "email", source: "b", column: "email" },
      ],
    });
    expect(caseNames.code).toBe("ambiguous");
    expect(caseNames.message).toMatch(/differ only by case/);

    const repeated = validateError({
      ...validInput(),
      keys: [
        { left: "id", right: "customer_id" },
        { left: "id", right: "customer_id" },
      ],
    });
    expect(repeated.message).toMatch(/repeated/);
  });

  it("rejects a column or resource that is not in the schema", () => {
    const missing = validateError({
      ...validInput(),
      columns: [{ output: "nickname", source: "a", column: "nickname" }],
    });
    expect(missing.code).toBe("invalid");
    expect(missing.message).toMatch(/Column `nickname` is not in source A/);
    expect(missing.issues[0]?.path).toBe("columns.0.column");

    const missingResource = validateError({
      ...validInput(),
      sourceA: { dataSourceId: "src_a", resource: "public.missing" },
    });
    expect(missingResource.message).toMatch(/not in source A/);
  });

  it("rejects strict keys when the type families differ", () => {
    const error = validateError({ ...validInput(), keyCoercion: "strict" });
    expect(error.code).toBe("invalid");
    expect(error.message).toMatch(/Join key types differ/);
    expect(error.message).toMatch(/integer/);
    expect(error.message).toMatch(/string/);
    expect(error.message).toMatch(/Set keyCoercion to string or number/);
  });

  it("rejects an unqualified name when two resources share it", () => {
    const pair = schemas();
    pair.a.resources.push({
      name: "customers",
      namespace: "archive",
      kind: "table",
      columns: [{ name: "id", type: "integer", nullable: false }],
    });
    const error = validateError(
      { ...validInput(), sourceA: { dataSourceId: "src_a", resource: "customers" } },
      pair,
    );
    expect(error.code).toBe("ambiguous");
    expect(error.message).toMatch(/qualified name/);
  });

  it("rejects a schema column that is not unique", () => {
    const pair = schemas();
    pair.b.resources[0]?.columns.push({ name: "email", type: "string", nullable: true });
    const error = validateError(validInput(), pair);
    expect(error.code).toBe("ambiguous");
    expect(error.message).toMatch(/Column `email` is not unique on source B/);
  });

  it("rejects an output schema that does not match the columns", () => {
    const error = validateError({
      ...validInput(),
      outputSchema: [{ name: "customer_id", type: "string", nullable: false }],
    });
    expect(error.message).toMatch(/output schema/i);
  });

  it("rejects filter values that do not match the operator", () => {
    expect(() =>
      validateMergeSpec(
        {
          ...validInput(),
          filters: [{ source: "a", column: "plan", op: "eq", value: ["pro"] }],
        },
        schemas(),
      ),
    ).toThrow(/Only the in operator accepts a list/);
    expect(() =>
      validateMergeSpec(
        {
          ...validInput(),
          filters: [{ source: "a", column: "plan", op: "in", value: "pro" }],
        },
        schemas(),
      ),
    ).toThrow(/in operator needs a list/);
    expect(() =>
      validateMergeSpec(
        {
          ...validInput(),
          filters: [{ source: "a", column: "plan", op: "like", value: 1 }],
        },
        schemas(),
      ),
    ).toThrow(/like and ilike/);
  });

  it("accepts a fan-out limit and rejects a limit that is not positive", () => {
    const spec = validateMergeSpec({ ...validInput(), guard: { maxRatio: 2 } }, schemas());
    expect(spec.guard).toEqual({ maxRatio: 2 });
    expect(() => validateMergeSpec({ ...validInput(), guard: { maxRatio: 0 } }, schemas())).toThrow(/fan-out limit/);
    expect(() => validateMergeSpec({ ...validInput(), guard: { maxRatio: -1 } }, schemas())).toThrow(/fan-out limit/);
    expect(() => validateMergeSpec({ ...validInput(), guard: { extra: true } }, schemas())).toThrow(MergeSpecError);
  });

  it("checks output names when schemas are absent", () => {
    const spec = validateMergeSpec(validInput());
    expect(spec.outputSchema[0]).toEqual({ name: "customer_id", type: "unknown", nullable: false });
    expect(() =>
      validateMergeSpec({
        ...validInput(),
        outputSchema: [{ name: "other", type: "string", nullable: false }],
      }),
    ).toThrow(/does not match the column list/);
  });
});

describe("MERGE_SPEC_JSON_SCHEMA", () => {
  it("names the fields a model must send", () => {
    const schema = MERGE_SPEC_JSON_SCHEMA as { oneOf: Record<string, unknown>[] };
    expect(schema.oneOf[0]).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: expect.arrayContaining(["sourceA", "sourceB", "joinType", "keys", "columns"]),
    });
    expect(JSON.stringify(schema.oneOf[1])).toContain("\"version\"");
    expect(JSON.stringify(schema.oneOf[1])).toContain("union");
    const text = JSON.stringify(schema);
    expect(text).toContain("\"engine\"");
    expect(text).toContain("\"keyCoercion\"");
    expect(text).toContain("\"keyNormalize\"");
    expect(text).toContain("\"lower\"");
    expect(text).toContain("\"trim\"");
    expect(text).toContain("lower case");
    expect(text).toContain("\"guard\"");
    expect(text).toContain("10000");
    expect(text).toContain("100000");
    expect(text).toContain("engineFallback");
    expect(text).toContain("10.50");
  });
});

describe("columnTypeFamily", () => {
  it("maps adapter type names to one family", () => {
    expect(columnTypeFamily("integer")).toBe("number");
    expect(columnTypeFamily("varchar(32)")).toBe("string");
    expect(columnTypeFamily("character varying")).toBe("string");
    expect(columnTypeFamily("double precision")).toBe("number");
    expect(columnTypeFamily("timestamp with time zone")).toBe("date");
    expect(columnTypeFamily("boolean")).toBe("boolean");
    expect(columnTypeFamily("object")).toBe("unknown");
    expect(columnTypeFamily("Int8")).toBe("number");
    expect(columnTypeFamily("Int16")).toBe("number");
    expect(columnTypeFamily("Int32")).toBe("number");
    expect(columnTypeFamily("Int64")).toBe("number");
    expect(columnTypeFamily("UInt8")).toBe("number");
    expect(columnTypeFamily("UInt32")).toBe("number");
    expect(columnTypeFamily("UInt64")).toBe("number");
    expect(columnTypeFamily("Float32")).toBe("number");
    expect(columnTypeFamily("Float64")).toBe("number");
    expect(columnTypeFamily("Decimal(12, 2)")).toBe("number");
    expect(columnTypeFamily("Decimal128(4)")).toBe("number");
    expect(columnTypeFamily("Date")).toBe("date");
    expect(columnTypeFamily("Date32")).toBe("date");
    expect(columnTypeFamily("DateTime")).toBe("date");
    expect(columnTypeFamily("DateTime('UTC')")).toBe("date");
    expect(columnTypeFamily("DateTime64(3, 'UTC')")).toBe("date");
  });

  it("unwraps Nullable and LowCardinality before it maps the family", () => {
    expect(columnTypeFamily("Nullable(String)")).toBe("string");
    expect(columnTypeFamily("LowCardinality(String)")).toBe("string");
    expect(columnTypeFamily("LowCardinality(Nullable(Int32))")).toBe("number");
    expect(columnTypeFamily("Nullable(DateTime64(3, 'UTC'))")).toBe("date");
    expect(columnTypeFamily("Nullable(Decimal(12, 2))")).toBe("number");
  });
});

function validateError(input: unknown, pair: MergeSchemaPair = schemas()): MergeSpecError {
  try {
    validateMergeSpec(input, pair);
  } catch (error) {
    if (error instanceof MergeSpecError) return error;
    throw error;
  }
  throw new Error("expected a merge spec error");
}
