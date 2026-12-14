import type { Db2ConnectionConfig, ExportProgress } from "@dash/core";
import { QueryValidationError } from "@dash/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDatasetExporter } from "./exporter.ts";
import {
  ExportConflictError,
  ExportConfirmationError,
  ExportFailedError,
  ExportSchemaError,
} from "./errors.ts";
import type { ExportRequest } from "./job.ts";

const PASSWORD = "example-password";

const state = vi.hoisted(() => ({
  sql: [] as string[],
  binds: [] as unknown[][],
  trace: [] as string[],
  opened: [] as string[],
  exists: false,
  columns: [] as Record<string, unknown>[],
  fail: undefined as ((sql: string) => string | undefined) | undefined,
  pools: 0,
  closedPools: 0,
}));

vi.mock("ibm_db", () => {
  class Pool {
    constructor() {
      state.pools += 1;
    }
    setMaxPoolSize() {}
    async open(connectionString: string) {
      state.opened.push(connectionString);
      return {
        setAttrSync(attribute: number, value: number) {
          state.trace.push(`ATTR ${attribute}=${value}`);
          return true;
        },
        async prepare(sql: string) {
          return {
            async execute(params?: unknown[]) {
              state.sql.push(sql);
              state.trace.push(sql);
              state.binds.push(params ?? []);
              const message = state.fail?.(sql);
              if (message) {
                throw new Error(message);
              }
              const rows = sql.includes('AS "present"')
                ? state.exists
                  ? [{ present: 1 }]
                  : []
                : sql.includes('"column_name"')
                  ? state.columns
                  : [];
              return {
                async fetchAll() {
                  return rows;
                },
                async close() {},
              };
            },
            async close() {},
          };
        },
        async close() {},
      };
    }
    async close() {
      state.closedPools += 1;
    }
  }
  const api = { SQL_ATTR_AUTOCOMMIT: 102, Pool };
  return { default: api, ...api };
});

function config(patch: Partial<Db2ConnectionConfig> = {}): Db2ConnectionConfig {
  return {
    kind: "db2",
    host: "127.0.0.1",
    port: 50000,
    database: "DASH",
    user: "db2inst1",
    password: PASSWORD,
    schema: "ANALYTICS",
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

function column(
  name: string,
  dataType: string,
  nullable: "YES" | "NO",
  comment: string | null = null,
): Record<string, unknown> {
  return {
    column_name: name,
    data_type: dataType,
    column_type: dataType,
    is_nullable: nullable,
    column_comment: comment,
  };
}

function matchingColumns(): Record<string, unknown>[] {
  return [
    column("order-id", "CLOB", "NO"),
    column("seats", "BIGINT", "NO"),
    column("price", "DECIMAL", "YES"),
    column("annual", "BOOLEAN", "NO"),
    column("start_on", "DATE", "NO"),
    column("created_at", "TIMESTAMP", "NO"),
    column("meta", "CLOB", "YES", "dash:json"),
  ];
}

beforeEach(() => {
  state.sql = [];
  state.binds = [];
  state.trace = [];
  state.opened = [];
  state.exists = false;
  state.columns = [];
  state.fail = undefined;
  state.pools = 0;
  state.closedPools = 0;
});

describe("Db2 export", () => {
  it("creates a table and writes each cell type", async () => {
    const progress: ExportProgress[] = [];
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset(richRequest("create", false), {
      onProgress: (event) => progress.push(event),
    });
    await exporter.close();

    expect(result).toEqual({
      provider: "db2",
      mode: "create",
      target: "exports.orders",
      rowsWritten: 2,
      batches: 1,
      created: true,
      replaced: false,
    });
    expect(state.trace[0]).toBe("ATTR 102=0");
    expect(state.sql[0]).toBe('SET CURRENT SCHEMA = "ANALYTICS"');
    expect(state.sql.some((sql) => sql.startsWith("BEGIN"))).toBe(false);
    expect(state.sql).toContain(
      'CREATE TABLE "exports"."orders" ("order-id" CLOB NOT NULL, "seats" BIGINT NOT NULL, "price" DECIMAL(31, 9), "annual" BOOLEAN NOT NULL, "start_on" DATE NOT NULL, "created_at" TIMESTAMP NOT NULL, "meta" CLOB)',
    );
    expect(state.sql).toContain('COMMENT ON COLUMN "exports"."orders"."meta" IS \'dash:json\'');
    const insert = state.sql.find((sql) => sql.startsWith("INSERT"));
    expect(insert).toContain('INSERT INTO "exports"."orders" ("order-id", "seats", "price", "annual", "start_on", "created_at", "meta")');
    expect(insert).toContain("?");
    expect(insert).not.toContain("O'Brien");
    expect(insert?.match(/\?/g)?.length).toBe(14);
    const insertAt = state.sql.findIndex((sql) => sql.startsWith("INSERT"));
    expect(state.binds[insertAt]).toEqual([
      "O'Brien",
      "9007199254740993",
      "1.50",
      false,
      "2024-01-02",
      "2024-01-02 03:04:05.000",
      '{"name":"O\'Brien"}',
      "",
      0,
      null,
      true,
      "2024-02-03",
      "2024-02-03 00:00:00.000",
      null,
    ]);
    const createAt = state.sql.findIndex((sql) => sql.startsWith("CREATE TABLE"));
    const commentAt = state.sql.findIndex((sql) => sql.startsWith("COMMENT"));
    const commitAt = state.sql.indexOf("COMMIT");
    expect(createAt).toBeLessThan(commentAt);
    expect(commentAt).toBeLessThan(insertAt);
    expect(insertAt).toBeLessThan(commitAt);
    expect(state.sql.join("\n")).not.toContain(PASSWORD);
    expect(progress.map((event) => event.phase)).toEqual(["inspect", "prepare", "write", "done"]);
    expect(state.closedPools).toBe(1);
  });

  it("creates an empty table in the current schema", async () => {
    const exporter = createDatasetExporter(config({ schema: undefined }));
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
    expect(state.sql.some((sql) => sql.startsWith("SET CURRENT SCHEMA"))).toBe(false);
    expect(state.sql.some((sql) => sql.includes("TABSCHEMA = CURRENT SCHEMA"))).toBe(true);
    expect(state.sql).toContain('CREATE TABLE "orders" ("label" CLOB NOT NULL)');
    expect(state.sql.some((sql) => sql.startsWith("INSERT") || sql === "COMMIT" || sql.startsWith("CREATE SCHEMA"))).toBe(
      false,
    );
    expect(state.binds.find((values) => values.length > 0)).toEqual(["orders"]);
  });

  it("does not write when the table already exists", async () => {
    state.exists = true;
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]))).rejects.toBeInstanceOf(ExportConflictError);
    await exporter.close();
    expect(state.sql.some((sql) => sql.startsWith("CREATE") || sql.startsWith("INSERT") || sql.startsWith("DROP"))).toBe(
      false,
    );
  });

  it("creates a missing table for append and for replace", async () => {
    const exporter = createDatasetExporter(config());
    const appended = await exporter.exportDataset(labels(["Ada"], "append", false));
    expect(appended).toMatchObject({ mode: "append", created: true, replaced: false, rowsWritten: 1 });
    expect(state.sql.some((sql) => sql.startsWith('CREATE TABLE "exports"."orders"'))).toBe(true);

    state.sql = [];
    state.exists = false;
    const replaced = await exporter.exportDataset({
      ...labels(["Bea"], "replace", false),
      target: { namespace: "exports", name: "other" },
    });
    expect(replaced).toMatchObject({ mode: "replace", created: true, replaced: false });
    expect(state.sql.some((sql) => sql.includes("RENAME") || sql.startsWith("DROP"))).toBe(false);
    await exporter.close();
  });

  it("replaces a table only after confirmation", async () => {
    state.exists = true;
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["next"], "replace", false))).rejects.toBeInstanceOf(
      ExportConfirmationError,
    );
    expect(state.sql.some((sql) => sql.startsWith("CREATE") || sql.startsWith("DROP") || sql.startsWith("INSERT"))).toBe(
      false,
    );

    const result = await exporter.exportDataset(labels(["next"], "replace", true));
    await exporter.close();
    const created = state.sql.find((sql) => sql.startsWith("CREATE TABLE"));
    const staging = /CREATE TABLE "exports"\."(z[0-9a-f]{8})"/.exec(created ?? "")?.[1];
    expect(staging).toMatch(/^z[0-9a-f]{8}$/);
    const dropAt = state.sql.indexOf('DROP TABLE IF EXISTS "exports"."orders"');
    const renameAt = state.sql.indexOf(`RENAME TABLE "exports"."${staging}" TO "orders"`);
    expect(dropAt).toBeGreaterThan(state.sql.indexOf("COMMIT"));
    expect(renameAt).toBeGreaterThan(dropAt);
    expect(state.sql.some((sql) => sql.includes(`"exports"."${staging}"`) && sql.startsWith("DROP"))).toBe(false);
    expect(result).toMatchObject({ replaced: true, created: true, rowsWritten: 1, target: "exports.orders" });
  });

  it("appends rows when the columns match and refuses a mismatch", async () => {
    state.exists = true;
    state.columns = matchingColumns();
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset(richRequest("append", false));
    expect(result).toMatchObject({ mode: "append", created: false, replaced: false, rowsWritten: 2, batches: 1 });
    expect(state.sql.some((sql) => sql.includes("SYSCAT.COLUMNS") && sql.includes("REMARKS"))).toBe(true);
    expect(state.sql.some((sql) => sql.startsWith("CREATE TABLE") || sql.startsWith("DROP"))).toBe(false);
    expect(state.sql.some((sql) => sql.startsWith('INSERT INTO "exports"."orders"'))).toBe(true);

    const cases: Array<[Record<string, unknown>[], RegExp]> = [
      [matchingColumns().map((entry) => (entry.column_name === "meta" ? column("meta", "CLOB", "YES") : entry)), /meta is json/],
      [matchingColumns().map((entry) => (entry.column_name === "seats" ? column("seats", "DECIMAL", "NO") : entry)), /seats is integer/],
      [matchingColumns().map((entry) => (entry.column_name === "price" ? column("price", "DECIMAL", "NO") : entry)), /price accepts null/],
      [matchingColumns().slice(0, 6), /same columns/],
    ];
    for (const [columns, pattern] of cases) {
      state.sql = [];
      state.columns = columns;
      await expect(exporter.exportDataset(richRequest("append", false))).rejects.toThrow(pattern);
      expect(state.sql.some((sql) => sql.startsWith("INSERT") || sql.startsWith("CREATE TABLE"))).toBe(false);
    }
    await exporter.close();
  });

  it("drops a new table when the load fails and scrubs the password", async () => {
    state.fail = (sql) => {
      if (sql.startsWith("INSERT")) {
        return `insert ${PASSWORD}`;
      }
      if (sql.startsWith("DROP")) {
        return "drop failed";
      }
      return undefined;
    };
    const exporter = createDatasetExporter(config());
    try {
      await exporter.exportDataset(labels(["Ada"]));
      expect.fail("The export should fail");
    } catch (error) {
      expect(error).toBeInstanceOf(ExportFailedError);
      expect((error as Error).message).toContain("insert [redacted]");
      expect((error as Error).message).not.toContain(PASSWORD);
      expect((error as Error).message).not.toContain("drop failed");
    }
    expect(state.sql).toContain("ROLLBACK");
    expect(state.sql).not.toContain("COMMIT");
    expect(state.sql.some((sql) => sql.startsWith("DROP TABLE"))).toBe(true);
    await exporter.close();
  });

  it("scrubs a session error and does not create a table", async () => {
    state.fail = (sql) =>
      sql.startsWith("SET CURRENT SCHEMA")
        ? `session ${PASSWORD} db2://db2inst1:${PASSWORD}@127.0.0.1:50000/DASH`
        : undefined;
    const exporter = createDatasetExporter(config());
    try {
      await exporter.exportDataset(labels(["Ada"]));
      expect.fail("The export should fail");
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      expect(message).toMatch(/session \[redacted\]/);
      expect(message).not.toContain(PASSWORD);
      expect(message).not.toContain("db2inst1:");
    }
    expect(state.sql.some((sql) => sql.startsWith("CREATE") || sql.startsWith("INSERT"))).toBe(false);
    await exporter.close();
  });

  it("keeps the loaded table when the rename fails", async () => {
    state.exists = true;
    state.fail = (sql) => (sql.includes("RENAME") ? "warehouse offline" : undefined);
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
    expect(state.sql).toContain('DROP TABLE IF EXISTS "exports"."orders"');
    expect(state.sql.some((sql) => sql.includes(`DROP TABLE IF EXISTS "exports"."${staging}"`))).toBe(false);
  });

  it("rejects a destination before it opens a connection", async () => {
    expect(() => createDatasetExporter(config({ database: "TOO LONG" }))).toThrow(/database/i);
    expect(() => createDatasetExporter(config({ schema: "SYSCAT" }))).toThrow(ExportSchemaError);
    expect(state.pools).toBe(0);

    const exporter = createDatasetExporter(config());
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { namespace: "syscat", name: "orders" } }),
    ).rejects.toThrow(/syscat/);
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { name: "1bad" } }),
    ).rejects.toThrow(QueryValidationError);
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { name: "a".repeat(129) } }),
    ).rejects.toThrow(/identifier/i);
    const controller = new AbortController();
    controller.abort();
    await expect(exporter.exportDataset(labels(["Ada"]), { signal: controller.signal })).rejects.toThrow();
    expect(state.opened).toEqual([]);
    await exporter.close();
  });

  it("rolls back when the caller stops the export during the load", async () => {
    const controller = new AbortController();
    state.fail = (sql) => {
      if (sql.startsWith("INSERT")) {
        controller.abort();
      }
      return undefined;
    };
    const exporter = createDatasetExporter(config());
    await expect(
      exporter.exportDataset(labels(["Ada", "Bea"]), { signal: controller.signal, batchRows: 1 }),
    ).rejects.toBeInstanceOf(ExportFailedError);
    expect(state.sql.filter((sql) => sql.startsWith("INSERT"))).toHaveLength(1);
    expect(state.sql).toContain("ROLLBACK");
    expect(state.sql).not.toContain("COMMIT");
    expect(state.sql.some((sql) => sql.startsWith("DROP TABLE"))).toBe(true);
    await exporter.close();
  });

  it("opens a session from a connection string", async () => {
    const exporter = createDatasetExporter({
      kind: "db2",
      connectionString: "db2://db2inst1:example-password@127.0.0.1:50000/DASH?schema=ANALYTICS&ssl=true",
    });
    await exporter.exportDataset({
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
    expect(state.opened[0]).toContain("DATABASE=DASH");
    expect(state.opened[0]).toContain("HOSTNAME=127.0.0.1");
    expect(state.opened[0]).toContain("UID=db2inst1");
    expect(state.opened[0]).toContain("Security=SSL");
    expect(state.sql[0]).toBe('SET CURRENT SCHEMA = "ANALYTICS"');
    expect(state.sql.join("\n")).not.toContain(PASSWORD);
  });
});
