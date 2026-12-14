import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CassandraConnectionConfig, ExportProgress } from "@dash/core";
import { QueryValidationError } from "@dash/core";
import { types } from "cassandra-driver";
import { createDatasetExporter } from "./exporter.ts";
import type { ExportRequest } from "./job.ts";
import {
  ExportConflictError,
  ExportConfirmationError,
  ExportFailedError,
  ExportSchemaError,
} from "./errors.ts";

const Client = vi.hoisted(() => vi.fn());

vi.mock("cassandra-driver", async () => {
  const actual = await vi.importActual<typeof import("cassandra-driver")>("cassandra-driver");
  return { ...actual, Client };
});

const PASSWORD = "example-password";

class FakeCassandra {
  readonly calls: { cql: string; params?: unknown[] }[] = [];
  readonly batches: { query: string; params?: unknown[] }[][] = [];
  readonly tables = new Set<string>();
  columns: { column_name: string; type: string; kind: string }[] = [];
  readonly keyspaces = new Map<string, Map<string, string>>();
  fail: ((cql: string) => string | undefined) | undefined;
  onBatch: (() => void) | undefined;
  closed = false;

  async execute(cql: string, params?: unknown[]): Promise<{ rows: { get(name: string): unknown }[] }> {
    this.calls.push({ cql, params });
    const message = this.fail?.(cql);
    if (message) {
      throw new Error(message);
    }
    if (cql.includes("system_schema.keyspaces")) {
      const replication = this.keyspaces.get(String(params?.[0] ?? ""));
      return { rows: replication ? [{ get: (name) => (name === "replication" ? replication : undefined) }] : [] };
    }
    if (cql.includes("system_schema.tables")) {
      return { rows: this.tables.has(String(params?.[1] ?? "")) ? [{ get: () => params?.[1] }] : [] };
    }
    if (cql.includes("system_schema.columns")) {
      return {
        rows: this.columns.map((column) => ({
          get: (name: string) => column[name as keyof typeof column],
        })),
      };
    }
    return { rows: [] };
  }

  async batch(queries: { query: string; params?: unknown[] }[]): Promise<void> {
    this.batches.push(queries);
    this.onBatch?.();
    const message = this.fail?.("BATCH");
    if (message) {
      throw new Error(message);
    }
  }

  async shutdown(): Promise<void> {
    this.closed = true;
  }
}

let fake: FakeCassandra;

function savedReplication(): Map<string, string> {
  return new Map([
    ["class", "org.apache.cassandra.locator.SimpleStrategy"],
    ["replication_factor", "1"],
  ]);
}

function config(patch: Partial<CassandraConnectionConfig> = {}): CassandraConnectionConfig {
  return {
    kind: "cassandra",
    host: "127.0.0.1",
    port: 9042,
    keyspace: "dash",
    localDataCenter: "datacenter1",
    user: "analyst",
    password: PASSWORD,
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
          "order-id": "Bea",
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
      columns: [
        { name: "id", type: "integer", nullable: false },
        { name: "label", type: "string", nullable: false },
      ],
      rows: values.map((label, index) => ({ id: index + 1, label })),
    },
    target: { namespace: "exports", name: "orders" },
    mode,
    confirmReplace,
  };
}

function columnRow(name: string, type: string, kind: string): FakeCassandra["columns"][number] {
  return { column_name: name, type, kind };
}

function matchingColumns(): FakeCassandra["columns"] {
  return [
    columnRow("order-id", "text", "partition_key"),
    columnRow("seats", "bigint", "regular"),
    columnRow("price", "decimal", "regular"),
    columnRow("annual", "boolean", "regular"),
    columnRow("start_on", "date", "regular"),
    columnRow("created_at", "timestamp", "regular"),
    columnRow("meta", "text", "regular"),
  ];
}

beforeEach(() => {
  fake = new FakeCassandra();
  fake.keyspaces.set("dash", savedReplication());
  Client.mockReset();
  Client.mockImplementation(function MockClient() {
    return fake;
  });
});

describe("Cassandra export", () => {
  it("creates a table and binds each cell type", async () => {
    const progress: ExportProgress[] = [];
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset(richRequest("create", false), {
      onProgress: (event) => progress.push(event),
    });
    await exporter.close();

    expect(result).toEqual({
      provider: "cassandra",
      mode: "create",
      target: "exports.orders",
      rowsWritten: 2,
      batches: 1,
      created: true,
      replaced: false,
    });
    expect(Client).toHaveBeenCalledWith(
      expect.objectContaining({
        contactPoints: ["127.0.0.1"],
        localDataCenter: "datacenter1",
        keyspace: "dash",
        credentials: { username: "analyst", password: PASSWORD },
        protocolOptions: { port: 9042 },
      }),
    );
    expect(fake.closed).toBe(true);
    expect(fake.calls.map((call) => call.cql)).toContain(
      "CREATE KEYSPACE IF NOT EXISTS \"exports\" WITH replication = {'class': 'org.apache.cassandra.locator.SimpleStrategy', 'replication_factor': '1'}",
    );
    expect(fake.calls.map((call) => call.cql)).toContain(
      'CREATE TABLE "exports"."orders" ("order-id" text, "seats" bigint, "price" decimal, "annual" boolean, "start_on" date, "created_at" timestamp, "meta" text, PRIMARY KEY ("order-id"))',
    );
    const batch = fake.batches[0];
    expect(batch).toHaveLength(2);
    expect(batch?.[0]?.query).toBe(
      'INSERT INTO "exports"."orders" ("order-id", "seats", "price", "annual", "start_on", "created_at", "meta") VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    const params = batch?.[0]?.params ?? [];
    expect(params[0]).toBe("O'Brien");
    expect(types.Long.isLong(params[1])).toBe(true);
    expect(String(params[1])).toBe("9007199254740993");
    expect(String(params[2])).toBe("1.50");
    expect(params[3]).toBe(false);
    expect(String(params[4])).toBe("2024-01-02");
    expect(params[5]).toBeInstanceOf(Date);
    expect((params[5] as Date).toISOString()).toBe("2024-01-02T03:04:05.000Z");
    expect(params[6]).toBe(JSON.stringify({ name: "O'Brien" }));
    expect(batch?.[1]?.params?.[2]).toBeNull();
    expect(batch?.[1]?.params?.[6]).toBeNull();
    expect(JSON.stringify(fake.calls)).not.toContain(PASSWORD);
    expect(progress.map((event) => event.phase)).toEqual(["inspect", "prepare", "write", "done"]);
  });

  it("creates an empty table in the saved keyspace", async () => {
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

    expect(result).toMatchObject({
      rowsWritten: 0,
      batches: 0,
      created: true,
      replaced: false,
      target: "dash.orders",
    });
    expect(fake.calls.map((call) => call.cql)).toContain(
      'CREATE TABLE "dash"."orders" ("label" text, PRIMARY KEY ("label"))',
    );
    expect(fake.calls.some((call) => call.cql.startsWith("CREATE KEYSPACE"))).toBe(false);
    expect(fake.batches).toEqual([]);
  });

  it("does not write when the table already exists", async () => {
    fake.tables.add("orders");
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]))).rejects.toBeInstanceOf(ExportConflictError);
    await exporter.close();
    expect(fake.calls.some((call) => call.cql.startsWith("CREATE TABLE") || call.cql.startsWith("DROP"))).toBe(false);
    expect(fake.batches).toEqual([]);
  });

  it("copies a safe replication map and rejects an unsafe map", async () => {
    const exporter = createDatasetExporter(config());
    await exporter.exportDataset(labels(["Ada"]));
    expect(fake.calls.some((call) => call.cql.startsWith("CREATE KEYSPACE"))).toBe(true);

    fake.calls.length = 0;
    fake.batches.length = 0;
    fake.keyspaces.set("exports", savedReplication());
    await exporter.exportDataset({
      ...labels(["Bea"]),
      target: { namespace: "exports", name: "fresh" },
    });
    expect(fake.calls.some((call) => call.cql.startsWith("CREATE KEYSPACE"))).toBe(false);

    fake.calls.length = 0;
    fake.keyspaces.set(
      "dash",
      new Map([
        ["class", "bad'class"],
        ["replication_factor", "1"],
      ]),
    );
    fake.keyspaces.delete("exports");
    await expect(
      exporter.exportDataset({
        ...labels(["No"]),
        target: { namespace: "other", name: "orders" },
      }),
    ).rejects.toThrow(/replication map/);
    expect(fake.calls.some((call) => call.cql.startsWith("CREATE KEYSPACE") || call.cql.startsWith("CREATE TABLE"))).toBe(
      false,
    );
    await exporter.close();
  });

  it("rejects a dataset that Cassandra cannot store", async () => {
    const exporter = createDatasetExporter(config());
    await expect(
      exporter.exportDataset({
        dataset: {
          name: "Orders",
          columns: [{ name: "label", type: "string", nullable: true }],
          rows: [{ label: "Ada" }],
        },
        target: { name: "orders" },
        mode: "create",
        confirmReplace: false,
      }),
    ).rejects.toThrow(/does not accept null/);
    await expect(
      exporter.exportDataset({
        dataset: {
          name: "Orders",
          columns: [{ name: "id", type: "integer", nullable: false }],
          rows: [{ id: 1 }, { id: 1 }],
        },
        target: { name: "orders" },
        mode: "create",
        confirmReplace: false,
      }),
    ).rejects.toThrow(/same Cassandra key/);
    await expect(
      exporter.exportDataset({
        dataset: {
          name: "Orders",
          columns: [{ name: "seats", type: "integer", nullable: false }],
          rows: [{ seats: "999999999999999999999" }],
        },
        target: { name: "orders" },
        mode: "create",
        confirmReplace: false,
      }),
    ).rejects.toThrow(/64-bit integer/);
    expect(fake.calls).toEqual([]);
    expect(fake.batches).toEqual([]);
    await exporter.close();
  });

  it("replaces a table only after confirmation", async () => {
    fake.tables.add("orders");
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["next"], "replace", false))).rejects.toBeInstanceOf(
      ExportConfirmationError,
    );
    expect(fake.calls.some((call) => call.cql.startsWith("CREATE TABLE") || call.cql.startsWith("DROP"))).toBe(false);

    const result = await exporter.exportDataset(labels(["next"], "replace", true));
    await exporter.close();
    const created = fake.calls.map((call) => call.cql).filter((cql) => cql.startsWith("CREATE TABLE"));
    const staging = /CREATE TABLE "exports"\."(z[0-9a-f]{8})"/.exec(created[0] ?? "")?.[1];
    expect(staging).toMatch(/^z[0-9a-f]{8}$/);
    expect(created[1]).toBe(
      'CREATE TABLE "exports"."orders" ("id" bigint, "label" text, PRIMARY KEY ("id"))',
    );
    const statements = fake.calls.map((call) => call.cql);
    const dropOriginal = statements.indexOf('DROP TABLE IF EXISTS "exports"."orders"');
    const dropStaging = statements.indexOf(`DROP TABLE IF EXISTS "exports"."${staging}"`);
    expect(dropOriginal).toBeGreaterThan(-1);
    expect(dropStaging).toBeGreaterThan(dropOriginal);
    expect(fake.batches).toHaveLength(2);
    expect(result).toMatchObject({ replaced: true, created: true, rowsWritten: 1, target: "exports.orders" });
  });

  it("keeps the loaded table when the copy fails", async () => {
    fake.tables.add("orders");
    let creates = 0;
    fake.fail = (cql) => {
      if (cql.startsWith("CREATE TABLE")) {
        creates += 1;
        if (creates === 2) {
          return "coordinator offline";
        }
      }
      return undefined;
    };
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
    expect(message).toMatch(/was removed, and the copy failed/);
    expect(message).not.toContain("coordinator offline");
    expect(message).not.toContain(PASSWORD);
    expect(fake.calls.some((call) => call.cql === `DROP TABLE IF EXISTS "exports"."${staging}"`)).toBe(false);
  });

  it("appends rows when the destination columns match", async () => {
    fake.tables.add("orders");
    fake.columns = matchingColumns();
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset(richRequest("append", false));
    expect(result).toMatchObject({ mode: "append", created: false, replaced: false, rowsWritten: 2, batches: 1 });
    expect(fake.calls.some((call) => call.cql.startsWith("CREATE TABLE") || call.cql.startsWith("DROP"))).toBe(false);
    expect(fake.batches).toHaveLength(1);
    await exporter.close();
  });

  it("does not insert when the destination columns do not match", async () => {
    fake.tables.add("orders");
    const exporter = createDatasetExporter(config());
    const cases: Array<[FakeCassandra["columns"], RegExp]> = [
      [matchingColumns().map((column) => (column.column_name === "seats" ? columnRow("seats", "text", "regular") : column)), /seats is integer/],
      [matchingColumns().map((column) => (column.column_name === "price" ? columnRow("price", "decimal", "partition_key") : column)), /price accepts null/],
      [matchingColumns().slice(0, 6), /same columns/],
    ];
    for (const [columns, pattern] of cases) {
      fake.batches.length = 0;
      fake.columns = columns;
      await expect(exporter.exportDataset(richRequest("append", false))).rejects.toThrow(pattern);
      expect(fake.batches).toEqual([]);
    }
    await exporter.close();
  });

  it("drops a new table when the load fails and scrubs the password", async () => {
    fake.fail = (cql) => (cql === "BATCH" ? `insert ${PASSWORD}` : undefined);
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]))).rejects.toThrow(/insert \[redacted\]/);
    expect(fake.calls.some((call) => call.cql === 'DROP TABLE IF EXISTS "exports"."orders"')).toBe(true);
    await exporter.close();
  });

  it("does not query Cassandra when the export is already stopped", async () => {
    const controller = new AbortController();
    controller.abort();
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]), { signal: controller.signal })).rejects.toThrow();
    expect(fake.calls).toEqual([]);
    expect(fake.batches).toEqual([]);
    await exporter.close();
  });

  it("drops a new table when the caller stops the export during the load", async () => {
    const controller = new AbortController();
    fake.onBatch = () => controller.abort();
    const exporter = createDatasetExporter(config());
    await expect(
      exporter.exportDataset(labels(["Ada", "Bea"]), { signal: controller.signal, batchRows: 1 }),
    ).rejects.toBeInstanceOf(ExportFailedError);
    expect(fake.batches).toHaveLength(1);
    expect(fake.calls.some((call) => call.cql.startsWith("DROP TABLE"))).toBe(true);
    await exporter.close();
  });

  it("rejects a system keyspace before it opens a session", () => {
    expect(() => createDatasetExporter(config({ keyspace: "system" }))).toThrow(/system keyspace/);
    expect(() => createDatasetExporter(config({ keyspace: "system_auth" }))).toThrow(/system keyspace/);
    expect(Client).not.toHaveBeenCalled();
  });

  it("rejects a target before it sends a query", async () => {
    const exporter = createDatasetExporter(config());
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { namespace: "system_schema", name: "orders" } }),
    ).rejects.toThrow(/system keyspace/);
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { name: "a".repeat(49) } }),
    ).rejects.toThrow(/too long/);
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { name: "1bad" } }),
    ).rejects.toThrow(QueryValidationError);
    const bare = createDatasetExporter({
      kind: "cassandra",
      host: "127.0.0.1",
      localDataCenter: "datacenter1",
    });
    await expect(bare.exportDataset({ ...labels(["Ada"]), target: { name: "orders" } })).rejects.toThrow(
      /Set a Cassandra keyspace/,
    );
    expect(fake.calls).toEqual([]);
    await exporter.close();
    await bare.close();
  });

  it("asks for a keyspace when the connection has none", async () => {
    const exporter = createDatasetExporter({
      kind: "cassandra",
      host: "127.0.0.1",
      localDataCenter: "datacenter1",
    });
    await expect(exporter.exportDataset(labels(["Ada"]))).rejects.toThrow(/Create the Cassandra keyspace/);
    expect(fake.calls.some((call) => call.cql.startsWith("CREATE"))).toBe(false);
    await exporter.close();
  });

  it("opens a session from a connection string", async () => {
    const exporter = createDatasetExporter({
      kind: "cassandra",
      connectionString: `cassandra://analyst:${PASSWORD}@127.0.0.1:9042/analytics?dc=dc1`,
    });
    expect(exporter.kind).toBe("cassandra");
    expect(Client).toHaveBeenCalledWith(
      expect.objectContaining({
        contactPoints: ["127.0.0.1"],
        localDataCenter: "dc1",
        keyspace: "analytics",
        credentials: { username: "analyst", password: PASSWORD },
        protocolOptions: { port: 9042 },
      }),
    );
    await exporter.close();
    expect(fake.closed).toBe(true);
  });
});
