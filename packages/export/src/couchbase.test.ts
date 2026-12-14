import { describe, expect, it } from "vitest";
import {
  assertCouchbaseExportTarget,
  couchbaseDocument,
  couchbaseKeyspace,
  exportCouchbase,
  type CouchbaseExportOps,
} from "./couchbase.ts";
import { ExportSchemaError } from "./errors.ts";
import type { ExportRequest } from "./job.ts";
import type { PreparedColumn } from "./values.ts";

const columns: PreparedColumn[] = [
  { name: "id", type: "integer", nullable: false },
  { name: "label", type: "string", nullable: false },
  { name: "amount", type: "decimal", nullable: true },
  { name: "meta", type: "json", nullable: true },
];

function request(mode: ExportRequest["mode"], confirmReplace: boolean): ExportRequest {
  return {
    dataset: {
      name: "Orders",
      columns: columns.map((column) => ({ ...column })),
      rows: [{ id: 1, label: "alpha", amount: "1.50", meta: { ok: true } }],
    },
    target: { name: "orders" },
    mode,
    confirmReplace,
  };
}

function recording(present: string[]): { ops: CouchbaseExportOps; events: string[] } {
  const names = new Set(present);
  const events: string[] = [];
  const ops: CouchbaseExportOps = {
    async exists(_scope, name) {
      events.push(`exists:${name}`);
      return names.has(name);
    },
    async create(_scope, name) {
      events.push(`create:${name}`);
      names.add(name);
    },
    async drop(_scope, name) {
      events.push(`drop:${name}`);
      names.delete(name);
    },
    async sample() {
      return ["id", "label", "amount", "meta"];
    },
    async write(_scope, name) {
      events.push(`write:${name}`);
    },
    async count() {
      return 0;
    },
    async sync(_scope, name) {
      events.push(`sync:${name}`);
    },
  };
  return { ops, events };
}

describe("Couchbase export", () => {
  it("quotes the keyspace and keeps null", () => {
    expect(couchbaseKeyspace("dash", "analytics", "orders")).toBe("`dash`.`analytics`.`orders`");
    expect(assertCouchbaseExportTarget({ name: "orders" }, "analytics")).toEqual({
      scope: "analytics",
      name: "orders",
    });
    expect(assertCouchbaseExportTarget({ name: "orders", namespace: "reports" }, "analytics")).toEqual({
      scope: "reports",
      name: "orders",
    });
    expect(() => assertCouchbaseExportTarget({ name: "bad name" }, "analytics")).toThrow(ExportSchemaError);
    const document = couchbaseDocument(columns, [4, "Ada", null, { ok: true }]);
    expect(document.amount).toBeNull();
    expect(document.meta).toEqual({ ok: true });
    expect(document.label).toBe("Ada");
  });

  it("writes the new collection before it drops the old collection", async () => {
    const { ops, events } = recording(["orders"]);
    const result = await exportCouchbase(ops, "analytics", request("replace", true), {}, []);
    expect(result.replaced).toBe(true);
    expect(result.provider).toBe("couchbase");
    const wrote = events.findIndex((event) => event.startsWith("write:z"));
    const dropped = events.indexOf("drop:orders");
    expect(wrote).toBeGreaterThanOrEqual(0);
    expect(dropped).toBeGreaterThan(wrote);
    expect(events).toContain("sync:orders");
    expect(events.at(-1)).toMatch(/^drop:z[0-9a-f]+$/);
  });
});
