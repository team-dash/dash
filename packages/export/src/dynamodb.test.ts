import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DynamoDbConnectionConfig, ExportProgress } from "@dash/core";
import { QueryValidationError } from "@dash/core";
import { DynamoDbError } from "@dash/adapter-dynamodb";
import { createDatasetExporter } from "./exporter.ts";
import type { ExportRequest } from "./job.ts";
import {
  ExportConflictError,
  ExportConfirmationError,
  ExportFailedError,
  ExportSchemaError,
} from "./errors.ts";

const dynamoCall = vi.hoisted(() => vi.fn());

vi.mock("@dash/adapter-dynamodb", async () => {
  const actual = await vi.importActual<typeof import("@dash/adapter-dynamodb")>("@dash/adapter-dynamodb");
  return { ...actual, dynamoCall };
});

const SECRET = "example-secret-key";

interface Call {
  target: string;
  body: Record<string, unknown>;
}

class FakeDynamo {
  readonly calls: Call[] = [];
  readonly tables = new Set<string>();
  readonly items = new Map<string, Record<string, unknown>[]>();
  fail: ((target: string, body: Record<string, unknown>) => string | undefined) | undefined;
  unprocessedLeft = 0;
  repeatKey = false;
  splitScan = false;

  async call(target: string, body: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ target, body: JSON.parse(JSON.stringify(body)) as Record<string, unknown> });
    const message = this.fail?.(target, body);
    if (message) {
      throw new Error(message);
    }
    if (target === "DescribeTable") {
      const name = String(body.TableName);
      if (!this.tables.has(name)) {
        throw new DynamoDbError(400, "ResourceNotFoundException", "Requested resource not found");
      }
      return { Table: { TableName: name, TableStatus: "ACTIVE" } };
    }
    if (target === "CreateTable") {
      const name = String(body.TableName);
      if (this.tables.has(name)) {
        throw new DynamoDbError(400, "ResourceInUseException", "Table already exists");
      }
      this.tables.add(name);
      this.items.set(name, []);
      return {};
    }
    if (target === "DeleteTable") {
      const name = String(body.TableName);
      if (!this.tables.has(name)) {
        throw new DynamoDbError(400, "ResourceNotFoundException", "Requested resource not found");
      }
      this.tables.delete(name);
      this.items.delete(name);
      return {};
    }
    if (target === "Scan") {
      return this.scan(body);
    }
    if (target === "BatchWriteItem") {
      return this.write(body);
    }
    return {};
  }

  private scan(body: Record<string, unknown>): Record<string, unknown> {
    const stored = this.items.get(String(body.TableName)) ?? [];
    if (body.Limit === 1) {
      return { Items: stored.slice(0, 1) };
    }
    if (this.repeatKey) {
      return { Items: stored.slice(0, 1), LastEvaluatedKey: { dash_key: { S: "same" } } };
    }
    if (this.splitScan && !body.ExclusiveStartKey && stored.length > 1) {
      return { Items: stored.slice(0, 1), LastEvaluatedKey: { dash_key: { S: "next" } } };
    }
    if (this.splitScan && body.ExclusiveStartKey) {
      return { Items: stored.slice(1) };
    }
    return { Items: stored };
  }

  private write(body: Record<string, unknown>): Record<string, unknown> {
    const requests = body.RequestItems as Record<string, Array<{ PutRequest: { Item: Record<string, unknown> } }>>;
    if (this.unprocessedLeft > 0) {
      this.unprocessedLeft -= 1;
      return { UnprocessedItems: requests };
    }
    for (const [table, batch] of Object.entries(requests)) {
      const list = this.items.get(table) ?? [];
      for (const entry of batch) {
        list.push(entry.PutRequest.Item);
      }
      this.items.set(table, list);
    }
    return {};
  }
}

let fake: FakeDynamo;

function config(patch: Partial<DynamoDbConnectionConfig> = {}): DynamoDbConnectionConfig {
  return {
    kind: "dynamodb",
    region: "us-east-1",
    accessKeyId: "AKIAexample",
    secretAccessKey: SECRET,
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
          meta: { name: "O'Brien", tags: ["a"] },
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
    target: { name: "orders" },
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
    target: { name: "orders" },
    mode,
    confirmReplace,
  };
}

function writes(table?: string): Call[] {
  return fake.calls.filter((call) => {
    if (call.target !== "BatchWriteItem") {
      return false;
    }
    if (!table) {
      return true;
    }
    return Object.hasOwn(call.body.RequestItems as object, table);
  });
}

beforeEach(() => {
  fake = new FakeDynamo();
  dynamoCall.mockReset();
  dynamoCall.mockImplementation((_session: unknown, target: string, body: Record<string, unknown>) =>
    fake.call(target, body),
  );
});

describe("DynamoDB export", () => {
  it("creates a table and writes each cell type", async () => {
    const progress: ExportProgress[] = [];
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset(richRequest("create", false), {
      onProgress: (event) => progress.push(event),
    });
    await exporter.close();

    expect(result).toEqual({
      provider: "dynamodb",
      mode: "create",
      target: "orders",
      rowsWritten: 2,
      batches: 1,
      created: true,
      replaced: false,
    });
    const created = fake.calls.find((call) => call.target === "CreateTable");
    expect(created?.body).toMatchObject({
      TableName: "orders",
      BillingMode: "PAY_PER_REQUEST",
      AttributeDefinitions: [{ AttributeName: "dash_key", AttributeType: "S" }],
      KeySchema: [{ AttributeName: "dash_key", KeyType: "HASH" }],
    });
    const item = (writes("orders")[0]?.body.RequestItems as {
      orders: Array<{ PutRequest: { Item: Record<string, { S?: string; N?: string; BOOL?: boolean; NULL?: boolean; M?: unknown; L?: unknown }> } }>;
    }).orders[0]?.PutRequest.Item;
    expect(item?.["order-id"]).toEqual({ S: "O'Brien" });
    expect(item?.seats).toEqual({ N: "9007199254740993" });
    expect(item?.price).toEqual({ N: "1.50" });
    expect(item?.annual).toEqual({ BOOL: false });
    expect(item?.start_on).toEqual({ S: "2024-01-02" });
    expect(item?.created_at).toEqual({ S: "2024-01-02T03:04:05.000Z" });
    expect(item?.meta).toEqual({
      M: { name: { S: "O'Brien" }, tags: { L: [{ S: "a" }] } },
    });
    expect(item?.dash_key?.S).toMatch(/^[0-9a-f]+$/);
    expect(JSON.parse(item?.dash_schema?.S ?? "[]")).toEqual(
      richColumns.map((column) => ({ name: column.name, type: column.type, nullable: column.nullable })),
    );
    const second = (writes("orders")[0]?.body.RequestItems as {
      orders: Array<{ PutRequest: { Item: Record<string, { NULL?: boolean; BOOL?: boolean }> } }>;
    }).orders[1]?.PutRequest.Item;
    expect(second?.price).toEqual({ NULL: true });
    expect(second?.meta).toEqual({ NULL: true });
    expect(second?.annual).toEqual({ BOOL: true });
    expect(JSON.stringify(fake.calls)).not.toContain(SECRET);
    expect(progress.map((event) => event.phase)).toEqual(["inspect", "prepare", "write", "done"]);
  });

  it("creates an empty table and does not write items", async () => {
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
    expect(fake.tables.has("orders")).toBe(true);
    expect(writes()).toEqual([]);
  });

  it("does not write when the table already exists", async () => {
    fake.tables.add("orders");
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]))).rejects.toBeInstanceOf(ExportConflictError);
    await exporter.close();
    expect(fake.calls.some((call) => call.target === "CreateTable" || call.target === "BatchWriteItem")).toBe(false);
  });

  it("creates a missing table for append and for replace", async () => {
    const exporter = createDatasetExporter(config());
    const appended = await exporter.exportDataset(labels(["Ada"], "append", false));
    expect(appended).toMatchObject({ mode: "append", created: true, replaced: false, rowsWritten: 1 });
    expect(fake.tables.has("orders")).toBe(true);

    const replaced = await exporter.exportDataset({
      ...labels(["Bea"], "replace", false),
      target: { name: "other" },
    });
    expect(replaced).toMatchObject({ mode: "replace", created: true, replaced: false });
    expect(fake.calls.some((call) => call.target === "DeleteTable")).toBe(false);
    await exporter.close();
  });

  it("replaces a table only after confirmation and copies every page", async () => {
    fake.tables.add("orders");
    fake.splitScan = true;
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["next"], "replace", false))).rejects.toBeInstanceOf(
      ExportConfirmationError,
    );
    expect(fake.calls.some((call) => call.target === "CreateTable" || call.target === "DeleteTable")).toBe(false);

    const result = await exporter.exportDataset(labels(["one", "two"], "replace", true), { batchRows: 1 });
    await exporter.close();
    const staging = [...fake.calls].find(
      (call) => call.target === "CreateTable" && call.body.TableName !== "orders",
    )?.body.TableName;
    expect(staging).toMatch(/^z[0-9a-f]{8}$/);
    const dropAt = fake.calls.findIndex((call) => call.target === "DeleteTable" && call.body.TableName === "orders");
    const copyAt = fake.calls.findIndex(
      (call) => call.target === "BatchWriteItem" && Object.hasOwn(call.body.RequestItems as object, "orders"),
    );
    expect(dropAt).toBeGreaterThan(-1);
    expect(copyAt).toBeGreaterThan(dropAt);
    const copied = (
      fake.calls[copyAt]?.body.RequestItems as { orders: unknown[] }
    ).orders;
    expect(copied).toHaveLength(2);
    expect(fake.tables.has(String(staging))).toBe(false);
    expect(result).toMatchObject({ replaced: true, created: true, rowsWritten: 2, batches: 2 });
  });

  it("appends rows when the stored schema matches and rejects a mismatch", async () => {
    const exporter = createDatasetExporter(config());
    await exporter.exportDataset(richRequest("create", false));
    fake.calls.length = 0;
    const appended = await exporter.exportDataset(richRequest("append", false));
    expect(appended).toMatchObject({ mode: "append", created: false, replaced: false, rowsWritten: 2 });
    expect(fake.calls.some((call) => call.target === "CreateTable")).toBe(false);
    expect(writes("orders")).toHaveLength(1);

    const stored = fake.items.get("orders") ?? [];
    const first = stored[0] ?? {};
    first.dash_schema = { S: JSON.stringify([{ name: "order-id", type: "string", nullable: false }]) };
    fake.calls.length = 0;
    await expect(exporter.exportDataset(richRequest("append", false))).rejects.toThrow(/same columns/);
    expect(writes()).toEqual([]);

    first.dash_schema = { S: "not-json" };
    await expect(exporter.exportDataset(richRequest("append", false))).rejects.toThrow(/not valid/);
    delete first.dash_schema;
    await expect(exporter.exportDataset(richRequest("append", false))).rejects.toThrow(/no Dash column schema/);
    await exporter.close();
  });

  it("appends to an empty table", async () => {
    fake.tables.add("orders");
    fake.items.set("orders", []);
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset(labels(["Ada"], "append", false));
    expect(result).toMatchObject({ created: false, rowsWritten: 1 });
    expect(fake.calls.some((call) => call.target === "CreateTable")).toBe(false);
    expect(writes("orders")).toHaveLength(1);
    await exporter.close();
  });

  it("splits batches and rejects one row that is too large", async () => {
    const exporter = createDatasetExporter(config());
    await exporter.exportDataset({ ...labels(["a", "b", "c", "d", "e"]), target: { name: "batch" } }, { batchRows: 2 });
    expect(writes("batch").map((call) => (call.body.RequestItems as { batch: unknown[] }).batch.length)).toEqual([
      2, 2, 1,
    ]);

    const bulky = "a".repeat(300_000);
    await exporter.exportDataset({ ...labels([bulky, bulky]), target: { name: "wide" } }, { batchRows: 25 });
    expect(writes("wide")).toHaveLength(2);

    fake.calls.length = 0;
    await expect(
      exporter.exportDataset({ ...labels(["a".repeat(360_000)]), target: { name: "huge" } }),
    ).rejects.toBeInstanceOf(ExportSchemaError);
    expect(fake.calls.some((call) => call.target === "CreateTable" || call.target === "BatchWriteItem")).toBe(false);
    await exporter.close();
  });

  it("retries items that DynamoDB does not accept", async () => {
    fake.unprocessedLeft = 1;
    const exporter = createDatasetExporter(config());
    const result = await exporter.exportDataset(labels(["Ada"]));
    expect(result.rowsWritten).toBe(1);
    expect(writes("orders")).toHaveLength(2);
    expect(fake.items.get("orders")).toHaveLength(1);

    fake.unprocessedLeft = 10;
    fake.calls.length = 0;
    await expect(
      exporter.exportDataset({ ...labels(["Bea"]), target: { name: "retry" } }),
    ).rejects.toBeInstanceOf(ExportFailedError);
    expect(writes()).toHaveLength(6);
    await exporter.close();
  });

  it("drops a new table when the load fails and scrubs the secret", async () => {
    fake.fail = (target) => (target === "BatchWriteItem" ? `insert ${SECRET}` : undefined);
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]))).rejects.toThrow(/insert \[redacted\]/);
    expect(JSON.stringify(fake.calls)).not.toContain(SECRET);
    expect(fake.calls.some((call) => call.target === "DeleteTable" && call.body.TableName === "orders")).toBe(true);
    expect(fake.tables.has("orders")).toBe(false);
    await exporter.close();
  });

  it("keeps the staging table when the copy fails", async () => {
    fake.tables.add("orders");
    fake.fail = (target, body) => {
      if (target === "BatchWriteItem" && Object.hasOwn((body.RequestItems ?? {}) as object, "orders")) {
        return `copy ${SECRET}`;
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
    expect(message).not.toContain(SECRET);
    expect(fake.tables.has(staging ?? "")).toBe(true);
  });

  it("stops when DynamoDB repeats a page", async () => {
    fake.tables.add("orders");
    fake.repeatKey = true;
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["next"], "replace", true))).rejects.toThrow(/copy failed/);
    expect(fake.calls.filter((call) => call.target === "Scan").length).toBe(2);
    await exporter.close();
  });

  it("does not call DynamoDB when the export is already stopped", async () => {
    const controller = new AbortController();
    controller.abort();
    const exporter = createDatasetExporter(config());
    await expect(exporter.exportDataset(labels(["Ada"]), { signal: controller.signal })).rejects.toThrow();
    expect(fake.calls).toEqual([]);
    await exporter.close();
  });

  it("does not create a table when a cell is invalid", async () => {
    const exporter = createDatasetExporter(config());
    await expect(
      exporter.exportDataset({
        dataset: {
          name: "Orders",
          columns: [{ name: "label", type: "string", nullable: false }],
          rows: [{ label: null }],
        },
        target: { name: "orders" },
        mode: "create",
        confirmReplace: false,
      }),
    ).rejects.toBeInstanceOf(ExportSchemaError);
    expect(fake.calls).toEqual([]);
    await exporter.close();
  });

  it("rejects a destination before it sends a request", async () => {
    expect(() => createDatasetExporter(config({ region: "bad region" }))).toThrow(ExportFailedError);
    expect(() => createDatasetExporter(config({ secretAccessKey: "" }))).toThrow(ExportFailedError);
    const exporter = createDatasetExporter(config());
    await expect(
      exporter.exportDataset({ ...labels(["Ada"]), target: { namespace: "exports", name: "orders" } }),
    ).rejects.toThrow(/no schema/);
    await expect(exporter.exportDataset({ ...labels(["Ada"]), target: { name: "ab" } })).rejects.toThrow(/too short/);
    await expect(exporter.exportDataset({ ...labels(["Ada"]), target: { name: "a".repeat(256) } })).rejects.toThrow(
      /too long/,
    );
    await expect(exporter.exportDataset({ ...labels(["Ada"]), target: { name: "1bad" } })).rejects.toThrow(
      QueryValidationError,
    );
    await expect(
      exporter.exportDataset({
        dataset: {
          name: "Orders",
          columns: [{ name: "dash_key", type: "string", nullable: false }],
          rows: [{ dash_key: "x" }],
        },
        target: { name: "orders" },
        mode: "create",
        confirmReplace: false,
      }),
    ).rejects.toThrow(/reserved/);
    expect(fake.calls).toEqual([]);
    await exporter.close();
  });

  it("opens a session from a connection string", async () => {
    const exporter = createDatasetExporter({
      kind: "dynamodb",
      connectionString: `dynamodb://AKIAexample:${SECRET}@us-east-1`,
    });
    await exporter.exportDataset(labels(["Ada"]));
    await exporter.close();
    expect(dynamoCall).toHaveBeenCalled();
    const session = dynamoCall.mock.calls[0]?.[0] as { region?: string; secretAccessKey?: string };
    expect(session.region).toBe("us-east-1");
    expect(session.secretAccessKey).toBe(SECRET);
    expect(JSON.stringify(fake.calls)).not.toContain(SECRET);
  });
});
