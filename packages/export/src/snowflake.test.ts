import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExportProgress, SnowflakeConnectionConfig } from "@dash/core";
import { QueryValidationError } from "@dash/core";
import { createDatasetExporter } from "./exporter.ts";
import type { ExportRequest } from "./job.ts";
import {
  ExportConflictError,
  ExportConfirmationError,
  ExportFailedError,
  ExportSchemaError,
} from "./errors.ts";

const createSnowflakeHttpClient = vi.hoisted(() => vi.fn());

vi.mock("@dash/adapter-snowflake", async () => {
  const actual = await vi.importActual<typeof import("@dash/adapter-snowflake")>("@dash/adapter-snowflake");
  return { ...actual, createSnowflakeHttpClient };
});

const PASSWORD = "example-password";

class FakeSnowflake {
  readonly sql: string[] = [];
  exists = false;
  columns: Record<string, unknown>[] = [];
  fail: ((sql: string) => string | undefined) | undefined;
  closed = false;

  async query(sql: string): Promise<{ rows: Record<string, unknown>[] }> {
    this.sql.push(sql);
    const message = this.fail?.(sql);
    if (message) {
      throw new Error(message);
    }
    if (sql.includes('AS "present"')) {
      return { rows: this.exists ? [{ PRESENT: 1 }] : [] };
    }
    if (sql.includes("information_schema.columns")) {
      return { rows: this.columns };
    }
    return { rows: [] };
  }

  async end(): Promise<void> {
    this.closed = true;
  }
}

let fake: FakeSnowflake;

function config(patch: Partial<SnowflakeConnectionConfig> = {}): SnowflakeConnectionConfig {
  return {
    kind: "snowflake",
    account: "xy12345",
    user: "analyst",
    password: PASSWORD,
    warehouse: "COMPUTE_WH",
    database: "ANALYTICS",
    schema: "PUBLIC",
    role: "DASH_ROLE",
    ...patch,
  };
}

const richColumns = [
  { name: "order-id", type: "string", nullable: false },
  { name: "seats", type: "integer", nullable: false },
  { name: "price", type: "decimal", nullable: true },
  { name: "annual", type: "boolean", nullable: false },
  { name: "start_on", type: "date", nullable: false },
  { name: "created_at", type: "timestamp", nullable: false },
  { name: "meta", type: "json", nullable: true },
];

function richRequest(mode: ExportRequest["mode"], confirmReplace: boolean): ExportRequest {
  return {
    dataset: {
      name: "Orders",
      columns: richColumns,
      rows: [
        {
          "order-id": "O'Brien",
          seats: "9007199254740993",
          price: "1.50",
          annual: false,
          start_on: "2024-01-02",
          created_at: "2024-01-02T03:04:05.000Z",
          meta: { name: "O'Brien" },
        },
        {
          "order-id": "",
          seats: 0,
          price: null,
          annual: true,
          start_on: "2024-02-03",
          created_at: "2024-02-03T00:00:00.000Z",
          meta: null,
        },
      ],
    },
    target: { namespace: "exports", name: "orders" },
    mode,
    confirmReplace,
  };
}

function labels(values: string[], mode: ExportRequest["mode"] = "create", confirmReplace = false): ExportRequest {
  return {
    dataset: {
      name: "Orders",
      columns: [{ name: "label", type: "string", nullable: false }],
      rows: values.map((label) => ({ label })),
    },
    target: { namespace: "exports", name: "orders" },
    mode,
    confirmReplace,
  };
}

function columnInfo(
  name: string,
  dataType: string,
  scale: string | null,
  nullable: "YES" | "NO",
  comment: string | null = null,
): Record<string, unknown> {
  return {
    COLUMN_NAME: name,
    DATA_TYPE: dataType,
    NUMERIC_SCALE: scale,
    IS_NULLABLE: nullable,
    COMMENT: comment,
  };
}

function matchingColumns(): Record<string, unknown>[] {
  return [
    columnInfo("order-id", "varchar", null, "NO"),
    columnInfo("seats", "number", "0", "NO"),
    columnInfo("price", "number", "9", "YES"),
    columnInfo("annual", "boolean", null, "NO"),
    columnInfo("start_on", "date", null, "NO"),
    columnInfo("created_at", "timestamp_tz", null, "NO"),
    columnInfo("meta", "variant", null, "YES"),
  ];
}

function insertSizes(sql: readonly string[]): number[] {
  return sql.filter((item) => item.startsWith("INSERT")).map((item) => item.split("), (").length);
}

beforeEach(() => {
  fake = new FakeSnowflake();
  createSnowflakeHttpClient.mockReset();
  createSnowflakeHttpClient.mockReturnValue(fake);
});

describe("Snowflake export", () => {
  it("creates a table and writes each cell type", async () => {
    const progress: ExportProgress[] = [];
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset(richRequest("create", false), {
      onProgress: (event) => progress.push(event),
    });
    await exporter.close();

    expect(result).toEqual({
      provider: "snowflake",
      mode: "create",
      target: "exports.orders",
      rowsWritten: 2,
      batches: 1,
      created: true,
      replaced: false,
    });
    expect(createSnowflakeHttpClient).toHaveBeenCalledTimes(1);
    expect(fake.closed).toBe(true);
    expect(fake.sql.filter((sql) => sql.startsWith("ALTER SESSION"))).toHaveLength(1);
    expect(fake.sql).toContain('CREATE SCHEMA IF NOT EXISTS "exports"');
    expect(fake.sql).toContain(
      'CREATE TABLE "exports"."orders" ("order-id" VARCHAR NOT NULL, "seats" NUMBER(38, 0) NOT NULL, "price" NUMBER(38, 9), "annual" BOOLEAN NOT NULL, "start_on" DATE NOT NULL, "created_at" TIMESTAMP_NTZ NOT NULL, "meta" VARIANT)',
    );
    expect(fake.sql).toContain(
      `INSERT INTO "exports"."orders" ("order-id", "seats", "price", "annual", "start_on", "created_at", "meta") VALUES ('O''Brien', 9007199254740993, 1.50, FALSE, DATE '2024-01-02', TO_TIMESTAMP_NTZ('2024-01-02 03:04:05.000'), PARSE_JSON('{"name":"O''Brien"}')), ('', 0, NULL, TRUE, DATE '2024-02-03', TO_TIMESTAMP_NTZ('2024-02-03 00:00:00.000'), NULL)`,
    );
    expect(fake.sql.join("\n")).not.toContain(PASSWORD);
    expect(fake.sql.indexOf("BEGIN TRANSACTION")).toBeLessThan(fake.sql.findIndex((sql) => sql.startsWith("INSERT")));
    expect(fake.sql.some((sql) => sql === "COMMIT")).toBe(true);
    expect(progress.map((event) => event.phase)).toEqual(["inspect", "prepare", "write", "done"]);
    expect(progress.find((event) => event.phase === "write")?.rowsWritten).toBe(2);
  });

  it("creates an empty table in the current schema", async () => {
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset({
      dataset: {
        name: "Orders",
        columns: [{ name: "label", type: "string", nullable: false }],
        rows: [],
      },
      target: { name: "orders" },
      mode: "create",
      confirmReplace: false,
    });
    await exporter.close();

    expect(result).toMatchObject({ rowsWritten: 0, batches: 0, created: true, replaced: false, target: "orders" });
    expect(fake.sql.some((sql) => sql.includes("table_schema = CURRENT_SCHEMA()"))).toBe(true);
    expect(fake.sql).toContain('CREATE TABLE "orders" ("label" VARCHAR NOT NULL)');
    expect(fake.sql.some((sql) => sql.startsWith("CREATE SCHEMA") || sql.startsWith("INSERT"))).toBe(false);
  });

  it("does not write when the table already exists", async () => {
    fake.exists = true;
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]))).rejects.toBeInstanceOf(ExportConflictError);
    await exporter.close();
    expect(fake.sql.some((sql) => sql.startsWith("CREATE") || sql.startsWith("INSERT") || sql.startsWith("DROP"))).toBe(
      false,
    );
  });

  it("creates a missing table for append and for replace", async () => {
    const exporter = createDatasetExporter(config());
    const appended = await exporter.exportDataset(labels(["Ada"], "append", false));
    expect(appended).toMatchObject({ mode: "append", created: true, replaced: false, rowsWritten: 1 });
    expect(fake.sql.some((sql) => sql.startsWith('CREATE TABLE "exports"."orders"'))).toBe(true);

    fake.sql.length = 0;
    fake.exists = false;
    const replaced = await exporter.exportDataset({
      ...labels(["Bea"], "replace", false),
      target: { namespace: "exports", name: "other" },
    });
    expect(replaced).toMatchObject({ mode: "replace", created: true, replaced: false });
    expect(fake.sql.some((sql) => sql.includes("RENAME") || sql.startsWith("DROP"))).toBe(false);
    await exporter.close();
  });

  it("replaces a table only after confirmation", async () => {
    fake.exists = true;
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["next"], "replace", false))).rejects.toBeInstanceOf(
      ExportConfirmationError,
    );
    expect(fake.sql.some((sql) => sql.startsWith("CREATE") || sql.startsWith("DROP") || sql.startsWith("INSERT"))).toBe(
      false,
    );

    const result = await exporter.exportDataset(labels(["next"], "replace", true));
    await exporter.close();
    const created = fake.sql.find((sql) => sql.startsWith("CREATE TABLE"));
    const staging = /CREATE TABLE "exports"\."(z[0-9a-f]{8})"/.exec(created ?? "")?.[1];
    expect(staging).toMatch(/^z[0-9a-f]{8}$/);
    const dropAt = fake.sql.indexOf('DROP TABLE IF EXISTS "exports"."orders"');
    const renameAt = fake.sql.indexOf(`ALTER TABLE "exports"."${staging}" RENAME TO "orders"`);
    expect(dropAt).toBeGreaterThan(-1);
    expect(renameAt).toBeGreaterThan(dropAt);
    expect(fake.sql.some((sql) => sql.includes(`DROP TABLE IF EXISTS "exports"."${staging}"`))).toBe(false);
    expect(result).toMatchObject({ replaced: true, created: true, rowsWritten: 1, target: "exports.orders" });
  });

  it("appends rows when the destination columns match", async () => {
    fake.exists = true;
    fake.columns = matchingColumns();
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset(richRequest("append", false));
    expect(result).toMatchObject({ mode: "append", created: false, replaced: false, rowsWritten: 2, batches: 1 });
    expect(fake.sql.some((sql) => sql.startsWith("CREATE TABLE") || sql.startsWith("DROP"))).toBe(false);
    expect(fake.sql.some((sql) => sql.startsWith('INSERT INTO "exports"."orders"'))).toBe(true);

    fake.sql.length = 0;
    fake.columns = matchingColumns().map((column) =>
      column.COLUMN_NAME === "price" ? columnInfo("price", "float", null, "YES") : column,
    );
    await exporter.exportDataset(richRequest("append", false));
    expect(fake.sql.some((sql) => sql.startsWith("INSERT"))).toBe(true);

    fake.sql.length = 0;
    fake.columns = matchingColumns().map((column) =>
      column.COLUMN_NAME === "meta" ? columnInfo("meta", "text", null, "YES", "dash:json") : column,
    );
    await exporter.exportDataset(richRequest("append", false));
    expect(fake.sql.some((sql) => sql.startsWith("INSERT"))).toBe(true);

    fake.sql.length = 0;
    fake.columns = matchingColumns().map((column) =>
      column.COLUMN_NAME === "seats" ? columnInfo("seats", "integer", null, "NO") : column,
    );
    await exporter.exportDataset(richRequest("append", false));
    expect(fake.sql.some((sql) => sql.startsWith("INSERT"))).toBe(true);
    await exporter.close();
  });

  it("does not insert when the destination columns do not match", async () => {
    fake.exists = true;
    const exporter = createDatasetExporter(config());
    const cases: Array<[Record<string, unknown>[], RegExp]> = [
      [matchingColumns().map((column) => (column.COLUMN_NAME === "meta" ? columnInfo("meta", "text", null, "YES") : column)), /meta is json/],
      [matchingColumns().map((column) => (column.COLUMN_NAME === "seats" ? columnInfo("seats", "number", null, "NO") : column)), /seats is integer/],
      [matchingColumns().map((column) => (column.COLUMN_NAME === "meta" ? columnInfo("meta", "geography", null, "YES") : column)), /unknown/],
      [matchingColumns().map((column) => (column.COLUMN_NAME === "price" ? columnInfo("price", "number", "9", "NO") : column)), /price accepts null/],
      [matchingColumns().slice(0, 6), /same columns/],
    ];
    for (const [columns, pattern] of cases) {
      fake.sql.length = 0;
      fake.columns = columns;
      await expect(exporter.exportDataset(richRequest("append", false))).rejects.toThrow(pattern);
      expect(fake.sql.some((sql) => sql.startsWith("INSERT") || sql.startsWith("CREATE TABLE"))).toBe(false);
    }
    await exporter.close();
  });

  it("splits inserts on the row cap, the expression cap, and the statement size", async () => {
    const exporter = createDatasetExporter(config());
    await exporter.exportDataset(labels(["a", "b", "c", "d", "e"]), { batchRows: 2 });
    expect(insertSizes(fake.sql)).toEqual([2, 2, 1]);
    expect(fake.sql.filter((sql) => sql.startsWith("ALTER SESSION"))).toHaveLength(1);

    fake.sql.length = 0;
    const wideColumns = Array.from({ length: 64 }, (_, index) => ({
      name: `c${index}`,
      type: "string",
      nullable: false,
    }));
    await exporter.exportDataset({
      dataset: {
        name: "Wide",
        columns: wideColumns,
        rows: Array.from({ length: 251 }, () => Object.fromEntries(wideColumns.map((column) => [column.name, "x"]))),
      },
      target: { name: "wide" },
      mode: "create",
      confirmReplace: false,
    });
    expect(insertSizes(fake.sql)).toEqual([250, 1]);

    fake.sql.length = 0;
    const bulky = "a".repeat(200_000);
    await exporter.exportDataset(labels([bulky, bulky, bulky, bulky]), { batchRows: 1_000 });
    expect(insertSizes(fake.sql)).toEqual([3, 1]);
    expect(fake.sql.filter((sql) => sql.startsWith("INSERT")).every((sql) => sql.length <= 700_000)).toBe(true);

    fake.sql.length = 0;
    await expect(exporter.exportDataset(labels(["a".repeat(700_000)]))).rejects.toBeInstanceOf(ExportSchemaError);
    expect(fake.sql.some((sql) => sql.startsWith("CREATE TABLE") || sql.startsWith("INSERT"))).toBe(false);
    await exporter.close();
  });

  it("drops a new table when the load fails and scrubs the password", async () => {
    fake.fail = (sql) => {
      if (sql.startsWith("INSERT")) {
        return `insert ${PASSWORD}`;
      }
      if (sql.startsWith("DROP")) {
        return "drop failed";
      }
      return undefined;
    };
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]))).rejects.toThrow(ExportFailedError);
    try {
      await exporter.exportDataset(labels(["Ada"]));
    } catch (error) {
      expect(error).toBeInstanceOf(ExportFailedError);
      expect((error as Error).message).toContain("insert [redacted]");
      expect((error as Error).message).not.toContain(PASSWORD);
      expect((error as Error).message).not.toContain("drop failed");
    }
    expect(fake.sql.some((sql) => sql === "ROLLBACK")).toBe(true);
    expect(fake.sql.some((sql) => sql === "COMMIT")).toBe(false);
    expect(fake.sql.some((sql) => sql.startsWith("DROP TABLE"))).toBe(true);
    await exporter.close();
  });

  it("scrubs a session error and does not create a table", async () => {
    fake.fail = (sql) => (sql.startsWith("ALTER SESSION") ? `session ${PASSWORD} snowflake://analyst:${PASSWORD}@xy12345/ANALYTICS` : undefined);
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]))).rejects.toThrow(/session \[redacted\]/);
    try {
      await exporter.exportDataset(labels(["Ada"]));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      expect(message).not.toContain(PASSWORD);
      expect(message).not.toContain("analyst:");
    }
    expect(fake.sql.some((sql) => sql.startsWith("CREATE") || sql.startsWith("INSERT"))).toBe(false);
    await exporter.close();
  });

  it("keeps the loaded table when the rename fails", async () => {
    fake.exists = true;
    fake.fail = (sql) => (sql.includes("RENAME") ? "warehouse offline" : undefined);
    const exporter = createDatasetExporter(config());
    let message = "";
    try {
      await exporter.exportDataset(labels(["next"], "replace", true));
    } catch (error) {
      expect(error).toBeInstanceOf(ExportFailedError);
      message = error instanceof Error ? error.message : "";
    }
    await exporter.close();
    const staging = /saved the new rows in (z[0-9a-f]{8})/.exec(message)?.[1];
    expect(staging).toMatch(/^z/);
    expect(message).toMatch(/was removed, and the rename failed/);
    expect(message).not.toContain("warehouse offline");
    expect(fake.sql).toContain('DROP TABLE IF EXISTS "exports"."orders"');
    expect(fake.sql.some((sql) => sql.includes(`DROP TABLE IF EXISTS "exports"."${staging}"`))).toBe(false);
  });

  it("does not query Snowflake when the export is already stopped", async () => {
    const controller = new AbortController();
    controller.abort();
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]), { signal: controller.signal })).rejects.toThrow();
    expect(fake.sql).toEqual([]);
    await exporter.close();
  });

  it("rolls back when the caller stops the export during the load", async () => {
    const controller = new AbortController();
    fake.fail = (sql) => {
      if (sql.startsWith("INSERT")) {
        controller.abort();
      }
      return undefined;
    };
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada", "Bea"]), { signal: controller.signal, batchRows: 1 })).rejects.toBeInstanceOf(
      ExportFailedError,
    );
    expect(insertSizes(fake.sql)).toEqual([1]);
    expect(fake.sql.some((sql) => sql === "COMMIT")).toBe(false);
    expect(fake.sql.some((sql) => sql === "ROLLBACK")).toBe(true);
    expect(fake.sql.some((sql) => sql.startsWith("DROP TABLE"))).toBe(true);
    await exporter.close();
  });

  it("rejects a destination before it opens a session", () => {
    expect(() => createDatasetExporter(config({ database: "SNOWFLAKE" }))).toThrow(/SNOWFLAKE database/);
    expect(() => createDatasetExporter(config({ database: "snowflake_sample_data" }))).toThrow(/SNOWFLAKE_SAMPLE_DATA/);
    expect(() => createDatasetExporter(config({ database: "INFORMATION_SCHEMA" }))).toThrow(/INFORMATION_SCHEMA database/);
    expect(() => createDatasetExporter(config({ password: "" }))).toThrow(/password/);
    expect(() => createDatasetExporter(config({ warehouse: "  " }))).toThrow(/warehouse/);
    expect(() => createDatasetExporter(config({ database: "" }))).toThrow(/database/);
    expect(() => createDatasetExporter(config({ account: "bad account" }))).toThrow(ExportFailedError);
    expect(() => createDatasetExporter(config({ schema: "information_schema" }))).toThrow(/INFORMATION_SCHEMA/);
    expect(createSnowflakeHttpClient).not.toHaveBeenCalled();
  });

  it("rejects a target before it sends a query", async () => {
    const exporter = createDatasetExporter(config());
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { namespace: "information_schema", name: "orders" } }),
    ).rejects.toThrow(/INFORMATION_SCHEMA/);
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { name: "a".repeat(256) } }),
    ).rejects.toThrow(/too long/);
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { name: "1bad" } }),
    ).rejects.toThrow(QueryValidationError);
    expect(fake.sql).toEqual([]);
    await exporter.close();
  });

  it("opens a session from a connection string", async () => {
    const exporter = createDatasetExporter({
      kind: "snowflake",
      connectionString:
        "snowflake://analyst:example-password@xy12345.us-east-1/ANALYTICS/PUBLIC?warehouse=COMPUTE_WH&role=DASH_ROLE",
    });
    expect(exporter.kind).toBe("snowflake");
    expect(createSnowflakeHttpClient).toHaveBeenCalledWith({
      account: "xy12345.us-east-1",
      username: "analyst",
      password: PASSWORD,
      warehouse: "COMPUTE_WH",
      database: "ANALYTICS",
      schema: "PUBLIC",
      role: "DASH_ROLE",
      timeoutMs: 120_000,
    });
    await exporter.close();
    expect(fake.closed).toBe(true);
  });
});
