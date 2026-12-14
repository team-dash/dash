import type { ExportProgress, HanaConnectionConfig } from "@dash/core";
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
  options: undefined as Record<string, unknown> | undefined,
  exists: false,
  columns: [] as Record<string, unknown>[],
  fail: undefined as ((sql: string) => string | undefined) | undefined,
  connects: 0,
  closed: 0,
}));

vi.mock("@sap/hana-client", () => ({
  createConnection() {
    return {
      connect(options: Record<string, unknown>, callback: (error: Error | null) => void) {
        state.connects += 1;
        state.options = options;
        callback(null);
      },
      setAutoCommit(flag: boolean) {
        state.trace.push(flag ? "AUTOCOMMIT ON" : "AUTOCOMMIT OFF");
      },
      prepare(sql: string, callback: (error: Error | null, statement?: unknown) => void) {
        callback(null, {
          setTimeout() {},
          exec(params: unknown[], execCallback: (error: Error | null, rows?: unknown) => void) {
            state.sql.push(sql);
            state.trace.push(sql);
            state.binds.push(params);
            const message = state.fail?.(sql);
            if (message) {
              execCallback(new Error(message));
              return;
            }
            if (sql.includes('AS "present"')) {
              execCallback(null, state.exists ? [{ present: 1 }] : []);
              return;
            }
            if (sql.includes('"column_name"')) {
              execCallback(null, state.columns);
              return;
            }
            execCallback(null, 0);
          },
          drop(dropCallback?: (error: Error | null) => void) {
            dropCallback?.(null);
          },
        });
      },
      disconnect(callback: (error: Error | null) => void) {
        state.closed += 1;
        callback(null);
      },
    };
  },
}));

function config(patch: Partial<HanaConnectionConfig> = {}): HanaConnectionConfig {
  return {
    kind: "hana",
    host: "127.0.0.1",
    port: 30015,
    database: "HXE",
    user: "dash",
    password: PASSWORD,
    schema: "ANALYTICS",
    encrypt: false,
    sslValidateCertificate: false,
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
    column("order-id", "NCLOB", "NO"),
    column("seats", "BIGINT", "NO"),
    column("price", "DECIMAL", "YES"),
    column("annual", "BOOLEAN", "NO"),
    column("start_on", "DATE", "NO"),
    column("created_at", "TIMESTAMP", "NO"),
    column("meta", "NCLOB", "YES", "dash:json"),
  ];
}

beforeEach(() => {
  state.sql = [];
  state.binds = [];
  state.trace = [];
  state.options = undefined;
  state.exists = false;
  state.columns = [];
  state.fail = undefined;
  state.connects = 0;
  state.closed = 0;
});

describe("SAP HANA export", () => {
  it("creates a table and writes each cell type", async () => {
    const progress: ExportProgress[] = [];
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset(richRequest("create", false), {
      onProgress: (event) => progress.push(event),
    });
    await exporter.close();

    expect(result).toEqual({
      provider: "hana",
      mode: "create",
      target: "exports.orders",
      rowsWritten: 2,
      batches: 1,
      created: true,
      replaced: false,
    });
    expect(state.trace[0]).toBe("AUTOCOMMIT OFF");
    expect(state.options).toMatchObject({
      serverNode: "127.0.0.1:30015",
      uid: "dash",
      databaseName: "HXE",
      currentSchema: "ANALYTICS",
      encrypt: "false",
      sslValidateCertificate: "false",
    });
    expect(state.sql.some((sql) => sql.startsWith("BEGIN") || sql.startsWith("SET SCHEMA"))).toBe(false);
    expect(state.sql).toContain(
      'CREATE TABLE "exports"."orders" ("order-id" NCLOB NOT NULL, "seats" BIGINT NOT NULL, "price" DECIMAL(38, 9), "annual" BOOLEAN NOT NULL, "start_on" DATE NOT NULL, "created_at" TIMESTAMP NOT NULL, "meta" NCLOB)',
    );
    expect(state.sql).toContain('COMMENT ON COLUMN "exports"."orders"."meta" IS \'dash:json\'');
    const insertAt = state.sql.findIndex((sql) => sql.startsWith("INSERT"));
    const insert = state.sql[insertAt];
    expect(insert).toContain('INSERT INTO "exports"."orders"');
    expect(insert).not.toContain("O'Brien");
    expect(insert?.match(/\?/g)?.length).toBe(14);
    expect(state.binds[insertAt]?.[5]).toBe("2024-01-02 03:04:05.000");
    expect(state.binds[insertAt]?.[7]).toBe("");
    expect(state.sql).toContain("COMMIT");
    expect(state.sql.join("\n")).not.toContain(PASSWORD);
    expect(progress.map((event) => event.phase)).toEqual(["inspect", "prepare", "write", "done"]);
    expect(state.closed).toBeGreaterThan(0);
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

    expect(result).toMatchObject({ rowsWritten: 0, batches: 0, created: true, target: "orders" });
    expect(state.options).not.toHaveProperty("currentSchema");
    expect(state.sql.some((sql) => sql.includes("SCHEMA_NAME = CURRENT_SCHEMA"))).toBe(true);
    expect(state.sql).toContain('CREATE TABLE "orders" ("label" NCLOB NOT NULL)');
    expect(state.sql.some((sql) => sql.startsWith("INSERT") || sql === "COMMIT")).toBe(false);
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
    const dropAt = state.sql.indexOf('DROP TABLE "exports"."orders"');
    const renameAt = state.sql.indexOf(`RENAME TABLE "exports"."${staging}" TO "orders"`);
    expect(dropAt).toBeGreaterThan(state.sql.indexOf("COMMIT"));
    expect(renameAt).toBeGreaterThan(dropAt);
    expect(state.sql.some((sql) => sql === `DROP TABLE "exports"."${staging}"`)).toBe(false);
    expect(result).toMatchObject({ replaced: true, rowsWritten: 1 });
  });

  it("appends rows when the columns match and refuses a mismatch", async () => {
    state.exists = true;
    state.columns = matchingColumns();
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset(richRequest("append", false));
    expect(result).toMatchObject({ mode: "append", created: false, rowsWritten: 2 });
    expect(state.sql.some((sql) => sql.includes("SYS.TABLE_COLUMNS") && sql.includes("UPPER(IS_NULLABLE)") && sql.includes("COMMENTS"))).toBe(true);
    expect(state.sql.some((sql) => sql.startsWith("CREATE TABLE"))).toBe(false);

    state.sql = [];
    state.columns = matchingColumns().map((entry) =>
      entry.column_name === "meta" ? column("meta", "NCLOB", "YES") : entry,
    );
    await expect(exporter.exportDataset(richRequest("append", false))).rejects.toThrow(/meta is json/);
    expect(state.sql.some((sql) => sql.startsWith("INSERT"))).toBe(false);
    await exporter.close();
  });

  it("drops a new table when the load fails and scrubs the password", async () => {
    state.fail = (sql) => (sql.startsWith("INSERT") ? `insert ${PASSWORD}` : undefined);
    const exporter = createDatasetExporter(config());
    try {
      await exporter.exportDataset(labels(["Ada"]));
      expect.fail("The export should fail");
    } catch (error) {
      expect(error).toBeInstanceOf(ExportFailedError);
      expect((error as Error).message).toContain("[redacted]");
      expect((error as Error).message).not.toContain(PASSWORD);
    }
    expect(state.sql).toContain("ROLLBACK");
    expect(state.sql).not.toContain("COMMIT");
    expect(state.sql).toContain('DROP TABLE "exports"."orders"');
    await exporter.close();
  });

  it("scrubs a session error and does not create a table", async () => {
    state.fail = (sql) =>
      sql.includes('AS "present"')
        ? `session ${PASSWORD} hana://dash:${PASSWORD}@127.0.0.1:30015/HXE`
        : undefined;
    const exporter = createDatasetExporter(config());
    try {
      await exporter.exportDataset(labels(["Ada"]));
      expect.fail("The export should fail");
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      expect(message).toMatch(/session \[redacted\]/);
      expect(message).not.toContain(PASSWORD);
      expect(message).not.toContain("dash:");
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
    expect(state.sql).toContain('DROP TABLE "exports"."orders"');
    expect(state.sql.some((sql) => sql === `DROP TABLE "exports"."${staging}"`)).toBe(false);
  });

  it("rejects a destination before it opens a connection", async () => {
    expect(() => createDatasetExporter(config({ host: "bad host" }))).toThrow(/host/i);
    expect(() => createDatasetExporter(config({ schema: "SYS" }))).toThrow(/SYS/);
    expect(() => createDatasetExporter(config({ schema: "_SYS_BIC" }))).toThrow(/_SYS_BIC/);
    expect(state.connects).toBe(0);

    const exporter = createDatasetExporter(config());
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { namespace: "SYS_REPO", name: "orders" } }),
    ).rejects.toThrow(ExportSchemaError);
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { name: "1bad" } }),
    ).rejects.toThrow(QueryValidationError);
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { name: "a".repeat(128) } }),
    ).rejects.toThrow(/identifier/i);
    const controller = new AbortController();
    controller.abort();
    await expect(exporter.exportDataset(labels(["Ada"]), { signal: controller.signal })).rejects.toThrow();
    expect(state.connects).toBe(0);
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
      kind: "hana",
      connectionString:
        "hana://reader:example-password@127.0.0.1:30015/HXE?schema=ANALYTICS&encrypt=false&sslValidateCertificate=false",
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
    expect(state.options).toMatchObject({
      serverNode: "127.0.0.1:30015",
      uid: "reader",
      databaseName: "HXE",
      currentSchema: "ANALYTICS",
      encrypt: "false",
    });
    expect(state.options?.pwd).toBe(PASSWORD);
    expect(state.sql.join("\n")).not.toContain(PASSWORD);
  });
});
