import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClickHouseConnectionConfig, ExportProgress } from "@dash/core";
import { QueryValidationError } from "@dash/core";
import { createDatasetExporter } from "./exporter.ts";
import type { ExportRequest } from "./job.ts";
import {
  ExportConflictError,
  ExportConfirmationError,
  ExportFailedError,
  ExportSchemaError,
} from "./errors.ts";

const createClient = vi.hoisted(() => vi.fn());

vi.mock("@clickhouse/client", () => ({
  createClient,
}));

const PASSWORD = "example-password";

class FakeClickHouse {
  readonly commands: string[] = [];
  readonly queries: string[] = [];
  readonly inserts: { table: string; values: Record<string, unknown>[] }[] = [];
  exists = false;
  columns: Record<string, unknown>[] = [];
  fail: ((kind: "command" | "query" | "insert", sql: string) => string | undefined) | undefined;
  closed = false;

  async command(params: { query: string }): Promise<void> {
    this.commands.push(params.query);
    const message = this.fail?.("command", params.query);
    if (message) {
      throw new Error(message);
    }
  }

  async query(params: { query: string }): Promise<{ json: () => Promise<{ data: Record<string, unknown>[] }> }> {
    this.queries.push(params.query);
    const message = this.fail?.("query", params.query);
    if (message) {
      throw new Error(message);
    }
    const data = params.query.includes("system.tables")
      ? this.exists
        ? [{ present: 1 }]
        : []
      : params.query.includes("system.columns")
        ? this.columns
        : [];
    return { json: async () => ({ data }) };
  }

  async insert(params: { table: string; values: Record<string, unknown>[] }): Promise<void> {
    this.inserts.push({ table: params.table, values: params.values });
    const message = this.fail?.("insert", params.table);
    if (message) {
      throw new Error(message);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

let fake: FakeClickHouse;

function config(patch: Partial<ClickHouseConnectionConfig> = {}): ClickHouseConnectionConfig {
  return {
    kind: "clickhouse",
    host: "127.0.0.1",
    port: 8123,
    database: "analytics",
    user: "analyst",
    password: PASSWORD,
    ssl: false,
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

function columnInfo(name: string, dataType: string, comment = ""): Record<string, unknown> {
  return { column_name: name, data_type: dataType, column_comment: comment };
}

function matchingColumns(): Record<string, unknown>[] {
  return [
    columnInfo("order-id", "String"),
    columnInfo("seats", "Int64"),
    columnInfo("price", "Nullable(Decimal(38, 9))"),
    columnInfo("annual", "Bool"),
    columnInfo("start_on", "Date"),
    columnInfo("created_at", "DateTime64(3, 'UTC')"),
    columnInfo("meta", "Nullable(String)", "dash:json"),
  ];
}

beforeEach(() => {
  fake = new FakeClickHouse();
  createClient.mockReset();
  createClient.mockReturnValue(fake);
});

describe("ClickHouse export", () => {
  it("creates a table and writes each cell type", async () => {
    const progress: ExportProgress[] = [];
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset(richRequest("create", false), {
      onProgress: (event) => progress.push(event),
    });
    await exporter.close();

    expect(result).toEqual({
      provider: "clickhouse",
      mode: "create",
      target: "exports.orders",
      rowsWritten: 2,
      batches: 1,
      created: true,
      replaced: false,
    });
    expect(createClient).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "http://127.0.0.1:8123",
        username: "analyst",
        password: PASSWORD,
        database: "analytics",
        application: "dash-export",
      }),
    );
    const settings = createClient.mock.calls[0]?.[0] as { clickhouse_settings?: { readonly?: unknown } };
    expect(settings.clickhouse_settings?.readonly).toBeUndefined();
    expect(fake.closed).toBe(true);
    expect(fake.commands).toContain("CREATE DATABASE IF NOT EXISTS `exports`");
    expect(fake.commands).toContain(
      "CREATE TABLE `exports`.`orders` (`order-id` String, `seats` Int64, `price` Nullable(Decimal(38, 9)), `annual` Bool, `start_on` Date, `created_at` DateTime64(3, 'UTC'), `meta` Nullable(String) COMMENT 'dash:json') ENGINE = MergeTree ORDER BY tuple()",
    );
    expect(fake.inserts[0]).toEqual({
      table: "`exports`.`orders`",
      values: [
        {
          "order-id": "O'Brien",
          seats: "9007199254740993",
          price: "1.50",
          annual: false,
          start_on: "2024-01-02",
          created_at: "2024-01-02 03:04:05.000",
          meta: JSON.stringify({ name: "O'Brien" }),
        },
        {
          "order-id": "",
          seats: "0",
          price: null,
          annual: true,
          start_on: "2024-02-03",
          created_at: "2024-02-03 00:00:00.000",
          meta: null,
        },
      ],
    });
    expect(JSON.stringify(fake.inserts)).not.toContain(PASSWORD);
    expect(fake.commands.join("\n")).not.toContain(PASSWORD);
    expect(progress.map((event) => event.phase)).toEqual(["inspect", "prepare", "write", "done"]);
  });

  it("creates an empty table in the saved database", async () => {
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
    expect(fake.commands).toContain("CREATE TABLE `analytics`.`orders` (`label` String) ENGINE = MergeTree ORDER BY tuple()");
    expect(fake.commands.some((sql) => sql.startsWith("CREATE DATABASE"))).toBe(false);
    expect(fake.inserts).toEqual([]);
  });

  it("does not write when the table already exists", async () => {
    fake.exists = true;
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]))).rejects.toBeInstanceOf(ExportConflictError);
    await exporter.close();
    expect(fake.commands.some((sql) => sql.startsWith("CREATE") || sql.startsWith("DROP") || sql.startsWith("EXCHANGE"))).toBe(
      false,
    );
    expect(fake.inserts).toEqual([]);
  });

  it("creates a missing table for append and for replace", async () => {
    const exporter = createDatasetExporter(config());
    const appended = await exporter.exportDataset(labels(["Ada"], "append", false));
    expect(appended).toMatchObject({ mode: "append", created: true, replaced: false, rowsWritten: 1 });
    expect(fake.commands.some((sql) => sql.startsWith("CREATE TABLE `exports`.`orders`"))).toBe(true);

    fake.commands.length = 0;
    fake.inserts.length = 0;
    fake.exists = false;
    const replaced = await exporter.exportDataset({
      ...labels(["Bea"], "replace", false),
      target: { namespace: "exports", name: "other" },
    });
    expect(replaced).toMatchObject({ mode: "replace", created: true, replaced: false });
    expect(fake.commands.some((sql) => sql.startsWith("EXCHANGE") || sql.startsWith("DROP"))).toBe(false);
    await exporter.close();
  });

  it("replaces a table only after confirmation", async () => {
    fake.exists = true;
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["next"], "replace", false))).rejects.toBeInstanceOf(
      ExportConfirmationError,
    );
    expect(fake.commands.some((sql) => sql.startsWith("CREATE") || sql.startsWith("DROP") || sql.startsWith("EXCHANGE"))).toBe(
      false,
    );

    const result = await exporter.exportDataset(labels(["next"], "replace", true));
    await exporter.close();
    const created = fake.commands.find((sql) => sql.startsWith("CREATE TABLE"));
    const staging = /CREATE TABLE `exports`\.`(z[0-9a-f]{8})`/.exec(created ?? "")?.[1];
    expect(staging).toMatch(/^z[0-9a-f]{8}$/);
    const exchangeAt = fake.commands.findIndex((sql) => sql.startsWith("EXCHANGE TABLES"));
    const dropAt = fake.commands.findIndex((sql) => sql === `DROP TABLE IF EXISTS \`exports\`.\`${staging}\``);
    expect(fake.commands[exchangeAt]).toBe(
      `EXCHANGE TABLES \`exports\`.\`${staging}\` AND \`exports\`.\`orders\``,
    );
    expect(dropAt).toBeGreaterThan(exchangeAt);
    expect(result).toMatchObject({ replaced: true, created: true, rowsWritten: 1, target: "exports.orders" });
  });

  it("appends rows when the destination columns match", async () => {
    fake.exists = true;
    fake.columns = matchingColumns();
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset(richRequest("append", false));
    expect(result).toMatchObject({ mode: "append", created: false, replaced: false, rowsWritten: 2, batches: 1 });
    expect(fake.commands.some((sql) => sql.startsWith("CREATE TABLE") || sql.startsWith("DROP"))).toBe(false);
    expect(fake.inserts[0]?.table).toBe("`exports`.`orders`");

    fake.inserts.length = 0;
    fake.columns = matchingColumns().map((column) =>
      column.column_name === "price" ? columnInfo("price", "Nullable(Float64)") : column,
    );
    await exporter.exportDataset(richRequest("append", false));
    expect(fake.inserts).toHaveLength(1);
    await exporter.close();
  });

  it("does not insert when the destination columns do not match", async () => {
    fake.exists = true;
    const exporter = createDatasetExporter(config());
    const cases: Array<[Record<string, unknown>[], RegExp]> = [
      [matchingColumns().map((column) => (column.column_name === "meta" ? columnInfo("meta", "Nullable(String)") : column)), /meta is json/],
      [matchingColumns().map((column) => (column.column_name === "seats" ? columnInfo("seats", "String") : column)), /seats is integer/],
      [matchingColumns().map((column) => (column.column_name === "annual" ? columnInfo("annual", "UInt8") : column)), /annual is boolean/],
      [matchingColumns().map((column) => (column.column_name === "price" ? columnInfo("price", "Decimal(38, 9)") : column)), /price accepts null/],
      [matchingColumns().slice(0, 6), /same columns/],
    ];
    for (const [columns, pattern] of cases) {
      fake.inserts.length = 0;
      fake.commands.length = 0;
      fake.columns = columns;
      await expect(exporter.exportDataset(richRequest("append", false))).rejects.toThrow(pattern);
      expect(fake.inserts).toEqual([]);
      expect(fake.commands.some((sql) => sql.startsWith("CREATE TABLE"))).toBe(false);
    }
    await exporter.close();
  });

  it("splits inserts on the row cap", async () => {
    const exporter = createDatasetExporter(config());
    await exporter.exportDataset(labels(["a", "b", "c", "d", "e"]), { batchRows: 2 });
    expect(fake.inserts.map((insert) => insert.values.length)).toEqual([2, 2, 1]);
    await exporter.close();
  });

  it("drops a new table when the load fails and scrubs the password", async () => {
    fake.fail = (kind) => (kind === "insert" ? `insert ${PASSWORD}` : undefined);
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]))).rejects.toThrow(/insert \[redacted\]/);
    expect(fake.commands.some((sql) => sql.startsWith("DROP TABLE IF EXISTS `exports`.`orders`"))).toBe(true);
    expect(fake.commands.some((sql) => sql.startsWith("EXCHANGE"))).toBe(false);
    await exporter.close();
  });

  it("keeps the new table when the old-row drop fails", async () => {
    fake.exists = true;
    fake.fail = (_kind, sql) => (sql.startsWith("DROP TABLE") ? "drop old" : undefined);
    const exporter = createDatasetExporter(config());
    let message = "";
    try {
      await exporter.exportDataset(labels(["next"], "replace", true));
    } catch (error) {
      expect(error).toBeInstanceOf(ExportFailedError);
      message = error instanceof Error ? error.message : "";
    }
    await exporter.close();
    expect(message).toMatch(/Dash replaced orders\. The previous rows remain in z[0-9a-f]{8}\./);
    expect(message).not.toContain("drop old");
    expect(message).not.toContain(PASSWORD);
  });

  it("does not query ClickHouse when the export is already stopped", async () => {
    const controller = new AbortController();
    controller.abort();
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]), { signal: controller.signal })).rejects.toThrow();
    expect(fake.queries).toEqual([]);
    expect(fake.commands).toEqual([]);
    expect(fake.inserts).toEqual([]);
    await exporter.close();
  });

  it("drops a new table when the caller stops the export during the load", async () => {
    const controller = new AbortController();
    fake.fail = (kind) => {
      if (kind === "insert") {
        controller.abort();
      }
      return undefined;
    };
    const exporter = createDatasetExporter(config());
    await expect(
      exporter.exportDataset(labels(["Ada", "Bea"]), { signal: controller.signal, batchRows: 1 }),
    ).rejects.toBeInstanceOf(ExportFailedError);
    expect(fake.inserts).toHaveLength(1);
    expect(fake.commands.some((sql) => sql.startsWith("DROP TABLE"))).toBe(true);
    await exporter.close();
  });

  it("rejects a system database before it opens a session", () => {
    expect(() => createDatasetExporter(config({ database: "system" }))).toThrow(/system database/);
    expect(() => createDatasetExporter(config({ database: "INFORMATION_SCHEMA" }))).toThrow(/system database/);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("rejects a target before it sends a query", async () => {
    const exporter = createDatasetExporter(config());
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { namespace: "system", name: "orders" } }),
    ).rejects.toThrow(/system database/);
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { name: "a".repeat(256) } }),
    ).rejects.toThrow(/too long/);
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { namespace: "a".repeat(128), name: "orders" } }),
    ).rejects.toThrow(/too long/);
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { name: "1bad" } }),
    ).rejects.toThrow(QueryValidationError);
    await expect(
      exporter.exportDataset({
        ...labels(["Ada"]),
        dataset: {
          name: "Orders",
          columns: [{ name: "seats", type: "integer", nullable: false }],
          rows: [{ seats: "999999999999999999999" }],
        },
      }),
    ).rejects.toThrow(/64-bit integer/);
    expect(fake.queries).toEqual([]);
    expect(fake.commands).toEqual([]);
    await exporter.close();
  });

  it("opens a session from a connection string", async () => {
    const exporter = createDatasetExporter({
      kind: "clickhouse",
      connectionString: `http://analyst:${PASSWORD}@127.0.0.1:8123/analytics`,
    });
    expect(exporter.kind).toBe("clickhouse");
    expect(createClient).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "http://127.0.0.1:8123",
        username: "analyst",
        password: PASSWORD,
        database: "analytics",
      }),
    );
    await exporter.close();
    expect(fake.closed).toBe(true);
  });
});
