import { describe, expect, it } from "vitest";
import { ExportConflictError, ExportSchemaError } from "./errors.ts";
import type { ExportRequest } from "./job.ts";
import {
  assertSearchIndex,
  exportSearchIndex,
  searchDocument,
  searchProperties,
  type SearchIndexApi,
} from "./search-index.ts";
import type { PreparedColumn } from "./values.ts";

const columns: PreparedColumn[] = [
  { name: "id", type: "integer", nullable: false },
  { name: "label", type: "string", nullable: false },
  { name: "amount", type: "decimal", nullable: true },
  { name: "active", type: "boolean", nullable: false },
  { name: "day", type: "date", nullable: false },
  { name: "at", type: "timestamp", nullable: false },
  { name: "meta", type: "json", nullable: true },
];

function request(mode: ExportRequest["mode"], confirmReplace: boolean, namespace?: string): ExportRequest {
  return {
    dataset: {
      name: "Orders",
      columns: [
        { name: "id", type: "integer", nullable: false },
        { name: "label", type: "string", nullable: false },
        { name: "amount", type: "decimal", nullable: true },
        { name: "meta", type: "json", nullable: true },
      ],
      rows: [{ id: 1, label: "alpha", amount: "1.50", meta: { ok: true } }, { id: 2, label: "beta", amount: null, meta: null }],
    },
    target: namespace ? { name: "orders", namespace } : { name: "orders" },
    mode,
    confirmReplace,
  };
}

function recording(present: string[]): { api: SearchIndexApi; events: string[]; documents: Record<string, unknown>[] } {
  const names = new Set(present);
  const events: string[] = [];
  const documents: Record<string, unknown>[] = [];
  const api: SearchIndexApi = {
    async exists(index) {
      events.push(`exists:${index}`);
      return names.has(index);
    },
    async create(index) {
      events.push(`create:${index}`);
      names.add(index);
    },
    async fieldNames() {
      return ["id", "label", "amount", "meta"];
    },
    async write(index, batch) {
      events.push(`write:${index}`);
      documents.push(...batch);
    },
    async remove(index) {
      events.push(`remove:${index}`);
      names.delete(index);
    },
    async copy(from, to) {
      events.push(`copy:${from}:${to}`);
    },
  };
  return { api, events, documents };
}

describe("search index export", () => {
  it("maps each column and omits null", () => {
    expect(searchProperties(columns)).toEqual({
      id: { type: "long" },
      label: { type: "keyword" },
      amount: { type: "double" },
      active: { type: "boolean" },
      day: { type: "date", format: "strict_date" },
      at: { type: "date", format: "strict_date_time" },
      meta: { type: "keyword" },
    });
    const document = searchDocument(columns, [4, "Ada", "1.50", true, "2024-01-02", "2024-01-02T03:04:05.000Z", { ok: true }]);
    expect(document).toEqual({
      id: 4,
      label: "Ada",
      amount: 1.5,
      active: true,
      day: "2024-01-02",
      at: "2024-01-02T03:04:05.000Z",
      meta: '{"ok":true}',
    });
    const sparse = searchDocument(columns, [4, "Ada", null, false, "2024-01-02", "2024-01-02T03:04:05.000Z", null]);
    expect(sparse).not.toHaveProperty("amount");
    expect(sparse).not.toHaveProperty("meta");
    expect(() => searchDocument(columns, ["9999999999999999999", "Ada", null, false, "2024-01-02", "2024-01-02T03:04:05.000Z", null])).toThrow(
      ExportSchemaError,
    );
  });

  it("rejects a schema or a bad index name before it calls the cluster", async () => {
    const { api, events } = recording([]);
    await expect(exportSearchIndex("elasticsearch", api, request("create", false, "exports"), {})).rejects.toThrow(
      ExportSchemaError,
    );
    await expect(
      exportSearchIndex("opensearch", api, { ...request("create", false), target: { name: "Orders" } }, {}),
    ).rejects.toThrow(/index name is invalid/i);
    expect(events).toEqual([]);
    expect(assertSearchIndex({ name: "orders" })).toBe("orders");
  });

  it("does not write when create finds the index", async () => {
    const { api, events } = recording(["orders"]);
    await expect(exportSearchIndex("elasticsearch", api, request("create", false), {})).rejects.toBeInstanceOf(
      ExportConflictError,
    );
    expect(events.some((event) => event.startsWith("write:"))).toBe(false);
    expect(events.some((event) => event.startsWith("remove:"))).toBe(false);
  });

  it("writes the new index before it deletes the old index", async () => {
    const { api, events, documents } = recording(["orders"]);
    const result = await exportSearchIndex("opensearch", api, request("replace", true), { batchRows: 1 });
    expect(result.replaced).toBe(true);
    expect(result.batches).toBe(2);
    const wrote = events.findIndex((event) => event.startsWith("write:z"));
    const removed = events.indexOf("remove:orders");
    expect(wrote).toBeGreaterThanOrEqual(0);
    expect(removed).toBeGreaterThan(wrote);
    expect(events.at(-2)).toMatch(/^copy:z[0-9a-f]+:orders$/);
    expect(events.at(-1)).toMatch(/^remove:z[0-9a-f]+$/);
    expect(documents[1]).not.toHaveProperty("amount");
    expect(documents[0]?.meta).toBe('{"ok":true}');
  });
});
