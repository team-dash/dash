import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DatabricksConnectionConfig, ExportProgress } from "@dash/core";
import { QueryValidationError } from "@dash/core";
import { createDatasetExporter } from "./exporter.ts";
import type { ExportRequest } from "./job.ts";
import {
  ExportConflictError,
  ExportConfirmationError,
  ExportFailedError,
  ExportSchemaError,
} from "./errors.ts";

const createDatabricksClient = vi.hoisted(() => vi.fn());

vi.mock("@dash/adapter-databricks", async () => {
  const actual = await vi.importActual<typeof import("@dash/adapter-databricks")>("@dash/adapter-databricks");
  return { ...actual, createDatabricksClient };
});

const TOKEN = "dapi-example-token";

class FakeDatabricks {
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
    if (sql.includes("`information_schema`.`tables`")) {
      return { rows: this.exists ? [{ present: 1 }] : [] };
    }
    if (sql.includes("`information_schema`.`columns`")) {
      return { rows: this.columns };
    }
    return { rows: [] };
  }

  async end(): Promise<void> {
    this.closed = true;
  }
}

let fake: FakeDatabricks;

function config(patch: Partial<DatabricksConnectionConfig> = {}): DatabricksConnectionConfig {
  return {
    kind: "databricks",
    host: "adb-1.12.azuredatabricks.net",
    httpPath: "/sql/1.0/warehouses/abc",
    token: TOKEN,
    catalog: "main",
    schema: "analytics",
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
  nullable: "YES" | "NO",
  comment: string | null = null,
): Record<string, unknown> {
  return { column_name: name, data_type: dataType, is_nullable: nullable, comment };
}

function matchingColumns(): Record<string, unknown>[] {
  return [
    columnInfo("order-id", "STRING", "NO"),
    columnInfo("seats", "BIGINT", "NO"),
    columnInfo("price", "DECIMAL", "YES"),
    columnInfo("annual", "BOOLEAN", "NO"),
    columnInfo("start_on", "DATE", "NO"),
    columnInfo("created_at", "TIMESTAMP_NTZ", "NO"),
    columnInfo("meta", "STRING", "YES", "dash:json"),
  ];
}

function insertSizes(sql: readonly string[]): number[] {
  return sql.filter((item) => item.startsWith("INSERT")).map((item) => item.split("), (").length);
}

beforeEach(() => {
  fake = new FakeDatabricks();
  createDatabricksClient.mockReset();
  createDatabricksClient.mockReturnValue(fake);
});

describe("Databricks export", () => {
  it("creates a table and writes each cell type", async () => {
    const progress: ExportProgress[] = [];
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset(richRequest("create", false), {
      onProgress: (event) => progress.push(event),
    });
    await exporter.close();

    expect(result).toEqual({
      provider: "databricks",
      mode: "create",
      target: "exports.orders",
      rowsWritten: 2,
      batches: 1,
      created: true,
      replaced: false,
    });
    expect(createDatabricksClient).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "adb-1.12.azuredatabricks.net",
        warehouseId: "abc",
        token: TOKEN,
        catalog: "main",
        schema: "analytics",
      }),
    );
    expect(fake.closed).toBe(true);
    expect(fake.sql).toContain("CREATE SCHEMA IF NOT EXISTS `main`.`exports`");
    expect(fake.sql).toContain(
      "CREATE TABLE `main`.`exports`.`orders` (`order-id` STRING NOT NULL, `seats` BIGINT NOT NULL, `price` DECIMAL(38, 9), `annual` BOOLEAN NOT NULL, `start_on` DATE NOT NULL, `created_at` TIMESTAMP_NTZ NOT NULL, `meta` STRING COMMENT 'dash:json') USING DELTA",
    );
    expect(fake.sql).toContain(
      "INSERT INTO `main`.`exports`.`orders` (`order-id`, `seats`, `price`, `annual`, `start_on`, `created_at`, `meta`) VALUES ('O''Brien', 9007199254740993, 1.50, FALSE, DATE '2024-01-02', TIMESTAMP_NTZ '2024-01-02 03:04:05.000', '{\"name\":\"O''Brien\"}'), ('', 0, NULL, TRUE, DATE '2024-02-03', TIMESTAMP_NTZ '2024-02-03 00:00:00.000', NULL)",
    );
    expect(fake.sql.join("\n")).not.toContain(TOKEN);
    expect(progress.map((event) => event.phase)).toEqual(["inspect", "prepare", "write", "done"]);
  });

  it("creates an empty table in the saved schema", async () => {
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
    expect(result).toMatchObject({ rowsWritten: 0, batches: 0, created: true, replaced: false, target: "analytics.orders" });
    expect(fake.sql).toContain("CREATE TABLE `main`.`analytics`.`orders` (`label` STRING NOT NULL) USING DELTA");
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
    expect(fake.sql.some((sql) => sql.startsWith("CREATE TABLE `main`.`exports`.`orders`"))).toBe(true);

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
    const staging = /CREATE TABLE `main`\.`exports`\.`(z[0-9a-f]{8})`/.exec(created ?? "")?.[1];
    expect(staging).toMatch(/^z[0-9a-f]{8}$/);
    const dropAt = fake.sql.indexOf("DROP TABLE IF EXISTS `main`.`exports`.`orders`");
    const renameAt = fake.sql.indexOf(`ALTER TABLE \`main\`.\`exports\`.\`${staging}\` RENAME TO \`orders\``);
    expect(dropAt).toBeGreaterThan(-1);
    expect(renameAt).toBeGreaterThan(dropAt);
    expect(result).toMatchObject({ replaced: true, created: true, rowsWritten: 1, target: "exports.orders" });
  });

  it("appends rows when the destination columns match", async () => {
    fake.exists = true;
    fake.columns = matchingColumns();
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset(richRequest("append", false));
    expect(result).toMatchObject({ mode: "append", created: false, replaced: false, rowsWritten: 2, batches: 1 });
    expect(fake.sql.some((sql) => sql.startsWith("CREATE TABLE") || sql.startsWith("DROP"))).toBe(false);
    expect(fake.sql.some((sql) => sql.startsWith("INSERT INTO `main`.`exports`.`orders`"))).toBe(true);

    fake.sql.length = 0;
    fake.columns = matchingColumns().map((column) =>
      column.column_name === "price" ? columnInfo("price", "FLOAT", "YES") : column,
    );
    await exporter.exportDataset(richRequest("append", false));
    expect(fake.sql.some((sql) => sql.startsWith("INSERT"))).toBe(true);
    await exporter.close();
  });

  it("does not insert when the destination columns do not match", async () => {
    fake.exists = true;
    const exporter = createDatasetExporter(config());
    const cases: Array<[Record<string, unknown>[], RegExp]> = [
      [matchingColumns().map((column) => (column.column_name === "meta" ? columnInfo("meta", "STRING", "YES") : column)), /meta is json/],
      [matchingColumns().map((column) => (column.column_name === "seats" ? columnInfo("seats", "DECIMAL", "NO") : column)), /seats is integer/],
      [matchingColumns().map((column) => (column.column_name === "meta" ? columnInfo("meta", "GEOGRAPHY", "YES") : column)), /unknown/],
      [matchingColumns().map((column) => (column.column_name === "price" ? columnInfo("price", "DECIMAL", "NO") : column)), /price accepts null/],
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

  it("splits inserts on the row cap and the statement size", async () => {
    const exporter = createDatasetExporter(config());
    await exporter.exportDataset(labels(["a", "b", "c", "d", "e"]), { batchRows: 2 });
    expect(insertSizes(fake.sql)).toEqual([2, 2, 1]);

    fake.sql.length = 0;
    const bulky = "a".repeat(200_000);
    await exporter.exportDataset(labels([bulky, bulky, bulky, bulky]), { batchRows: 1_000 });
    const sizes = insertSizes(fake.sql);
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(4);
    expect(sizes.length).toBeGreaterThan(1);
    expect(fake.sql.filter((sql) => sql.startsWith("INSERT")).every((sql) => sql.length <= 700_000)).toBe(true);

    fake.sql.length = 0;
    await expect(exporter.exportDataset(labels(["a".repeat(700_000)]))).rejects.toBeInstanceOf(ExportSchemaError);
    expect(fake.sql.some((sql) => sql.startsWith("CREATE TABLE") || sql.startsWith("INSERT"))).toBe(false);
    await exporter.close();
  });

  it("rejects an integer outside BIGINT before it creates a table", async () => {
    const exporter = createDatasetExporter(config());
    await expect(
      exporter.exportDataset({
        dataset: {
          name: "Orders",
          columns: [{ name: "seats", type: "integer", nullable: false }],
          rows: [{ seats: "9223372036854775808" }],
        },
        target: { name: "orders" },
        mode: "create",
        confirmReplace: false,
      }),
    ).rejects.toThrow(/BIGINT/);
    expect(fake.sql.some((sql) => sql.startsWith("CREATE TABLE") || sql.startsWith("INSERT"))).toBe(false);
    await exporter.close();
  });

  it("drops a new table when the load fails and scrubs the token", async () => {
    fake.fail = (sql) => (sql.startsWith("INSERT") ? `insert ${TOKEN}` : undefined);
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]))).rejects.toThrow(/insert \[redacted\]/);
    expect(fake.sql.join("\n")).not.toContain(TOKEN);
    expect(fake.sql.some((sql) => sql.startsWith("DROP TABLE"))).toBe(true);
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
    expect(fake.sql).toContain("DROP TABLE IF EXISTS `main`.`exports`.`orders`");
    expect(fake.sql.some((sql) => sql.includes(`DROP TABLE IF EXISTS \`main\`.\`exports\`.\`${staging}\``))).toBe(false);
  });

  it("does not query Databricks when the export is already stopped", async () => {
    const controller = new AbortController();
    controller.abort();
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]), { signal: controller.signal })).rejects.toThrow();
    expect(fake.sql).toEqual([]);
    await exporter.close();
  });

  it("drops a new table when the caller stops the export during the load", async () => {
    const controller = new AbortController();
    fake.fail = (sql) => {
      if (sql.startsWith("INSERT")) {
        controller.abort();
      }
      return undefined;
    };
    const exporter = createDatasetExporter(config());
    await expect(
      exporter.exportDataset(labels(["Ada", "Bea"]), { signal: controller.signal, batchRows: 1 }),
    ).rejects.toBeInstanceOf(ExportFailedError);
    expect(insertSizes(fake.sql)).toEqual([1]);
    expect(fake.sql.some((sql) => sql.startsWith("DROP TABLE"))).toBe(true);
    await exporter.close();
  });

  it("rejects a destination before it opens a session", () => {
    expect(() => createDatasetExporter(config({ catalog: "system" }))).toThrow(/SYSTEM catalog/);
    expect(() => createDatasetExporter(config({ catalog: "samples" }))).toThrow(/SAMPLES catalog/);
    expect(() => createDatasetExporter(config({ schema: "information_schema" }))).toThrow(/INFORMATION_SCHEMA schema/);
    expect(() => createDatasetExporter(config({ catalog: undefined, connectionString: undefined }))).toThrow(/catalog/);
    expect(() => createDatasetExporter(config({ token: "" }))).toThrow(/token/);
    expect(() => createDatasetExporter(config({ host: "bad host" }))).toThrow(QueryValidationError);
    expect(createDatabricksClient).not.toHaveBeenCalled();
  });

  it("rejects a target before it sends a query", async () => {
    const exporter = createDatasetExporter(config());
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { namespace: "information_schema", name: "orders" } }),
    ).rejects.toThrow(/INFORMATION_SCHEMA/);
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { name: "a".repeat(256) } }),
    ).rejects.toThrow(/too long/);
    await expect(exporter.exportDataset({ ...labels(["Ada"]), target: { name: "1bad" } })).rejects.toThrow(
      QueryValidationError,
    );
    await expect(
      exporter.exportDataset({
        ...labels(["Ada"]),
        target: { name: "orders" },
      }),
    ).resolves.toMatchObject({ target: "analytics.orders" });
    fake.sql.length = 0;
    const bare = createDatasetExporter(config({ schema: undefined }));
    await expect(bare.exportDataset({ ...labels(["Ada"]), target: { name: "orders" } })).rejects.toThrow(/schema/);
    expect(fake.sql).toEqual([]);
    await exporter.close();
    await bare.close();
  });

  it("opens a session from a connection string", async () => {
    const exporter = createDatasetExporter({
      kind: "databricks",
      connectionString: `databricks://token:${TOKEN}@adb-1.12.azuredatabricks.net/sql/1.0/warehouses/abc?catalog=main&schema=analytics`,
    });
    expect(exporter.kind).toBe("databricks");
    expect(createDatabricksClient).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "adb-1.12.azuredatabricks.net",
        warehouseId: "abc",
        token: TOKEN,
        catalog: "main",
        schema: "analytics",
      }),
    );
    await exporter.close();
    expect(fake.closed).toBe(true);
  });
});
