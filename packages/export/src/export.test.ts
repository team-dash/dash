import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DATA_SOURCE_KINDS, type ConnectionConfig, type DataSourceKind } from "@dash/core";
import { createDatasetExporter } from "./exporter.ts";
import { ExportSchemaError, ExportUnsupportedError, scrubMessage } from "./errors.ts";
import { assertTargetPattern, resolveTargetName, sanitizeIdentifier } from "./names.ts";
import { planExport, resolveExportPlan } from "./plan.ts";
import { exportSupport, exportSupportMatrix } from "./support.ts";
import { batchSizes, canonicalType, columnMismatch, datasetFromMerge, prepareDataset, readDestinationType } from "./values.ts";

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
  "neo4j",
  "oracle",
  "databricks",
  "dynamodb",
  "elasticsearch",
  "opensearch",
  "couchbase",
  "db2",
  "hana",
  "clickhouse",
  "cassandra",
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
    expect(exportSupport("neo4j").object).toBe("node");
    expect(exportSupport("oracle").object).toBe("table");
    expect(exportSupport("elasticsearch").object).toBe("index");
    expect(exportSupport("opensearch").object).toBe("index");
    expect(exportSupport("couchbase").object).toBe("collection");
    expect(exportSupport("clickhouse").object).toBe("table");
    expect(exportSupport("cassandra").object).toBe("table");
    expect(exportSupport("stripe").reason).toMatch(/read-only/);
    const unknown = exportSupport("not-a-kind" as DataSourceKind);
    expect(unknown.supported).toBe(false);
    expect(unknown.reason.length).toBeGreaterThan(10);
  });

  it("gives every supported kind a writer branch", async () => {
    const source = [
      readFileSync(new URL("./exporter.ts", import.meta.url), "utf8"),
      readFileSync(new URL("./sql-open.ts", import.meta.url), "utf8"),
    ].join("\n");
    const branches = new Set<string>();
    for (const match of source.matchAll(/\bcase "([a-z0-9]+)":|\bkind === "([a-z0-9]+)"/g)) {
      const kind = match[1] ?? match[2];
      if (kind) {
        branches.add(kind);
      }
    }
    const supported = DATA_SOURCE_KINDS.filter((kind) => exportSupport(kind).supported);
    expect([...branches].sort()).toEqual([...supported].sort());
    const opened = [];
    try {
      for (const kind of supported) {
        const exporter = createDatasetExporter(writerConfig(kind));
        opened.push(exporter);
        expect(exporter.kind).toBe(kind);
      }
    } finally {
      await Promise.all(opened.map((exporter) => exporter.close()));
    }
  });

  it("refuses an unsupported provider before it opens a connection", () => {
    expect(() => createDatasetExporter({ kind: "stripe", apiKey: "sk_test_example" })).toThrow(
      ExportUnsupportedError,
    );
    expect(() => createDatasetExporter({ kind: "not-a-kind" } as unknown as ConnectionConfig)).toThrow(
      ExportUnsupportedError,
    );
    try {
      createDatasetExporter({ kind: "stripe", apiKey: "sk_test_example" });
    } catch (error) {
      expect(error).toBeInstanceOf(ExportUnsupportedError);
      expect((error as ExportUnsupportedError).kind).toBe("stripe");
      expect((error as ExportUnsupportedError).message).toMatch(/read-only/);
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

  it("maps Oracle column types", () => {
    expect(readDestinationType("NUMBER", "number(38,0)", null)).toBe("integer");
    expect(readDestinationType("NUMBER", "number", null)).toBe("decimal");
    expect(readDestinationType("CLOB", "clob", null)).toBe("string");
    expect(readDestinationType("CLOB", "clob", "dash:json")).toBe("json");
    expect(readDestinationType("VARCHAR2", "varchar2", null)).toBe("string");
    expect(readDestinationType("BOOLEAN", "boolean", null)).toBe("boolean");
    expect(readDestinationType("DATE", "date", null)).toBe("date");
    expect(readDestinationType("TIMESTAMP(6) WITH TIME ZONE", "timestamp(6) with time zone", null)).toBe(
      "timestamp",
    );
  });

  it("splits batches on the parameter limit", () => {
    expect(batchSizes(10, 3, { maxParameters: 10, maxRows: 100 })).toEqual([3, 3, 3, 1]);
    expect(batchSizes(5, 1, { maxParameters: 100, maxRows: 2 })).toEqual([2, 2, 1]);
    expect(batchSizes(0, 2, { maxParameters: 10, maxRows: 2 })).toEqual([]);
  });
});

function writerConfig(kind: DataSourceKind): ConnectionConfig {
  const sql = {
    host: "127.0.0.1",
    port: 1,
    database: "dash",
    user: "dash",
    password: "dash",
  };
  switch (kind) {
    case "postgres":
      return { kind, ...sql };
    case "cockroachdb":
      return { kind, ...sql, ssl: false };
    case "redshift":
      return { kind, ...sql, ssl: false };
    case "mysql":
    case "mariadb":
      return { kind, ...sql };
    case "bigquery":
      return { kind, projectId: "dash", apiEndpoint: "http://127.0.0.1:9" };
    case "mongodb":
      return { kind, ...sql };
    case "documentdb":
      return { kind, ...sql };
    case "neo4j":
      return { kind, host: "127.0.0.1", port: 1, database: "neo4j", user: "neo4j", password: "dash" };
    case "oracle":
      return { kind, ...sql, database: "FREEPDB1", password: "Dash_test1", ssl: false };
    case "elasticsearch":
      return { kind, host: "127.0.0.1", port: 1, user: "dash", password: "dash", tls: false };
    case "opensearch":
      return { kind, node: "http://127.0.0.1:9" };
    case "couchbase":
      return { kind, host: "127.0.0.1", port: 1, user: "dash", password: "dashdash", bucket: "dash" };
    case "db2":
      return { kind, host: "127.0.0.1", port: 50000, database: "DASH", user: "db2inst1", password: "dash", ssl: false };
    case "hana":
      return {
        kind,
        host: "127.0.0.1",
        port: 30015,
        user: "dash",
        password: "dash",
        encrypt: false,
        sslValidateCertificate: false,
      };
    case "clickhouse":
      return { kind, host: "127.0.0.1", port: 1, database: "dash", user: "dash", password: "dash", ssl: false };
    case "cassandra":
      return {
        kind,
        host: "127.0.0.1",
        port: 1,
        keyspace: "dash",
        localDataCenter: "datacenter1",
        user: "dash",
        password: "dash",
      };
    case "snowflake":
      return {
        kind,
        account: "xy12345",
        user: "analyst",
        password: "dash-secret",
        warehouse: "COMPUTE_WH",
        database: "ANALYTICS",
      };
    case "databricks":
      return {
        kind,
        host: "adb-1.12.azuredatabricks.net",
        httpPath: "/sql/1.0/warehouses/abc",
        token: "dapi-example",
        catalog: "main",
        schema: "default",
      };
    case "dynamodb":
      return {
        kind,
        region: "us-east-1",
        accessKeyId: "dashkey1",
        secretAccessKey: "dashsecret",
      };
    default:
      throw new Error(`No writer config for ${kind}`);
  }
}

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
