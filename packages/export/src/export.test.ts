import { describe, expect, it } from "vitest";
import { DATA_SOURCE_KINDS } from "@dash/core";
import { createDatasetExporter } from "./exporter.ts";
import { ExportSchemaError, ExportUnsupportedError, scrubMessage } from "./errors.ts";
import { assertTargetPattern, resolveTargetName, sanitizeIdentifier } from "./names.ts";
import { planExport, resolveExportPlan } from "./plan.ts";
import { exportSupport, exportSupportMatrix } from "./support.ts";
import { batchSizes, canonicalType, columnMismatch, datasetFromMerge, prepareDataset } from "./values.ts";

const SUPPORTED = [
  "postgres",
  "mysql",
  "mariadb",
  "bigquery",
  "redshift",
  "cockroachdb",
  "snowflake",
  "mongodb",
  "documentdb",
] as const;

describe("export support", () => {
  it("classifies every adapter and names each unsupported provider", () => {
    expect(exportSupportMatrix().map((row) => row.kind)).toEqual([...DATA_SOURCE_KINDS]);
    for (const kind of DATA_SOURCE_KINDS) {
      const row = exportSupport(kind);
      if ((SUPPORTED as readonly string[]).includes(kind)) {
        expect(row.supported).toBe(true);
        expect(row.reason).toBe("");
      } else {
        expect(row.supported).toBe(false);
        expect(row.reason.length).toBeGreaterThan(10);
        expect(row.reason).not.toMatch(/not available for this provider/i);
      }
    }
    expect(exportSupport("mongodb").object).toBe("collection");
    expect(exportSupport("postgres").object).toBe("table");
    expect(exportSupport("stripe").reason).toMatch(/read-only/);
  });

  it("refuses an unsupported provider before it opens a connection", () => {
    expect(() => createDatasetExporter({ kind: "stripe", apiKey: "sk_test_example" })).toThrow(
      ExportUnsupportedError,
    );
    try {
      createDatasetExporter({ kind: "clickhouse", host: "127.0.0.1" });
    } catch (error) {
      expect(error).toBeInstanceOf(ExportUnsupportedError);
      expect((error as ExportUnsupportedError).kind).toBe("clickhouse");
      expect((error as ExportUnsupportedError).message).toMatch(/ClickHouse/);
    }
  });
});

describe("target names", () => {
  it("sanitizes a dataset name and applies the pattern", () => {
    expect(sanitizeIdentifier(" Quarterly Orders ")).toBe("quarterly_orders");
    expect(sanitizeIdentifier("12 months")).toBe("t_12_months");
    expect(sanitizeIdentifier("***")).toBe("dataset");
    expect(resolveTargetName("exports.{name}", "Quarterly Orders")).toEqual({
      namespace: "exports",
      name: "quarterly_orders",
    });
    expect(resolveTargetName("{name}_v2", "orders")).toEqual({ name: "orders_v2" });
  });

  it("rejects injection and a second placeholder", () => {
    expect(() => assertTargetPattern("public.{name};drop")).toThrow(ExportSchemaError);
    expect(() => assertTargetPattern("{name}.{name}")).toThrow(/only once/);
    expect(() => assertTargetPattern("a.b.{name}")).toThrow(/one schema/);
    expect(resolveTargetName("{name}", "x")).toEqual({ name: "x" });
  });
});

describe("export plan", () => {
  const preference = {
    dataSourceId: "src_1",
    provider: "postgres" as const,
    targetName: "exports.{name}",
  };

  it("uses the preference and still requires confirmation for replace", () => {
    expect(
      planExport({
        datasetName: "Orders",
        preference,
        mode: "append",
        confirmReplace: false,
      }),
    ).toEqual({
      dataSourceId: "src_1",
      target: { namespace: "exports", name: "orders" },
      mode: "append",
      confirmReplace: false,
    });
    expect(() =>
      planExport({
        datasetName: "Orders",
        preference,
        mode: "replace",
        confirmReplace: false,
      }),
    ).toThrow(/only after the user agrees/);
  });

  it("lets the caller override the data source and the table", () => {
    expect(
      planExport({
        datasetName: "Orders",
        preference,
        dataSourceId: "src_2",
        targetName: "daily",
        namespace: "analytics",
        mode: "create",
        confirmReplace: false,
      }),
    ).toMatchObject({
      dataSourceId: "src_2",
      target: { namespace: "analytics", name: "daily" },
    });
  });

  it("defaults to create and does not treat a missing flag as confirmation", () => {
    expect(
      planExport({
        datasetName: "Orders",
        preference,
        mode: "create",
        confirmReplace: false,
      }).mode,
    ).toBe("create");
    const planned = resolveExportPlan({ datasetName: "Orders", preference });
    expect(planned.mode).toBe("create");
    expect(planned.confirmReplace).toBe(false);
    expect(planned.target).toEqual({ namespace: "exports", name: "orders" });
  });

  it("requires a destination when the user has no preference", () => {
    expect(() =>
      planExport({
        datasetName: "Orders",
        preference: null,
        mode: "create",
        confirmReplace: false,
      }),
    ).toThrow(/destination data source/);
  });
});

describe("values", () => {
  const columns = [
    { name: "id", type: "integer", nullable: false },
    { name: "label", type: "text", nullable: false },
    { name: "amount", type: "numeric", nullable: true },
    { name: "active", type: "bool", nullable: false },
    { name: "meta", type: "jsonb", nullable: true },
  ];

  it("maps source types and coerces cells before a write", () => {
    expect(canonicalType("timestamp with time zone")).toBe("timestamp");
    expect(canonicalType("varchar(255)")).toBe("string");
    expect(() => canonicalType("blob")).toThrow(/cannot map/);
    expect(() => canonicalType("constructor")).toThrow(/cannot map/);
    expect(() => canonicalType("__proto__")).toThrow(/cannot map/);
    const prepared = prepareDataset({
      columns,
      rows: [{ id: "4", label: "Ada", amount: null, active: 1, meta: { ok: true } }],
    });
    expect(prepared.columns.map((column) => column.type)).toEqual([
      "integer",
      "string",
      "decimal",
      "boolean",
      "json",
    ]);
    expect(prepared.rows).toEqual([[4, "Ada", null, true, { ok: true }]]);
  });

  it("accepts a merge result with number and date columns", () => {
    const dataset = datasetFromMerge("Orders", {
      schema: [
        { name: "order-id", type: "number", nullable: false },
        { name: "label", type: "string", nullable: false },
        { name: "day", type: "date", nullable: false },
        { name: "at", type: "date", nullable: true },
        { name: "active", type: "boolean", nullable: false },
      ],
      rows: [
        {
          "order-id": 1,
          label: "Ada",
          day: "2024-01-02",
          at: "2024-01-02T03:04:05.000Z",
          active: true,
        },
        { "order-id": 2, label: "Bea", day: "2024-02-03", at: null, active: false },
      ],
      rowCount: 2,
    });
    const prepared = prepareDataset(dataset);
    expect(prepared.columns.map((column) => [column.name, column.type])).toEqual([
      ["order-id", "decimal"],
      ["label", "string"],
      ["day", "date"],
      ["at", "timestamp"],
      ["active", "boolean"],
    ]);
    expect(prepared.rows[0]?.[3]).toBe("2024-01-02T03:04:05.000Z");
    expect(prepared.rows[1]?.[3]).toBeNull();
  });

  it("rejects a null in a required column and does not invent a value", () => {
    expect(() => prepareDataset({ columns, rows: [{ id: null, label: "A", active: true }] })).toThrow(
      /cannot be null/,
    );
    expect(() => prepareDataset({ columns, rows: [{ id: "nope", label: "A", active: true }] })).toThrow(
      /not an integer/,
    );
  });

  it("compares destination columns by name and type", () => {
    const expected = prepareDataset({ columns, rows: [] }).columns;
    expect(
      columnMismatch(expected, [
        { name: "id", type: "integer", nullable: false },
        { name: "label", type: "string", nullable: false },
        { name: "amount", type: "decimal", nullable: true },
        { name: "active", type: "boolean", nullable: false },
        { name: "meta", type: "json", nullable: true },
      ]),
    ).toBeNull();
    expect(
      columnMismatch(expected, [
        { name: "id", type: "string", nullable: false },
        { name: "label", type: "string", nullable: false },
        { name: "amount", type: "decimal", nullable: true },
        { name: "active", type: "boolean", nullable: false },
        { name: "meta", type: "json", nullable: true },
      ]),
    ).toMatch(/id is integer/);
    expect(columnMismatch(expected, expected.map((column) => ({ ...column, name: column.name === "meta" ? "other" : column.name, type: column.type })))).toMatch(
      /same columns|no column meta/,
    );
    expect(
      columnMismatch(
        [{ name: "meta", type: "json", nullable: true }],
        [{ name: "meta", type: "string", nullable: true }],
        { stringAcceptsJson: true },
      ),
    ).toBeNull();
  });

  it("splits batches on the parameter limit", () => {
    expect(batchSizes(10, 3, { maxParameters: 10, maxRows: 100 })).toEqual([3, 3, 3, 1]);
    expect(batchSizes(5, 1, { maxParameters: 100, maxRows: 2 })).toEqual([2, 2, 1]);
    expect(batchSizes(0, 2, { maxParameters: 10, maxRows: 2 })).toEqual([]);
  });
});

describe("secret scrub", () => {
  it("removes a password and a user info segment", () => {
    const message = scrubMessage(
      "connect failed for postgres://dash:s3cret@db.internal/dash using s3cret",
      ["s3cret"],
    );
    expect(message).not.toContain("s3cret");
    expect(message).toContain("[redacted]");
  });
});
