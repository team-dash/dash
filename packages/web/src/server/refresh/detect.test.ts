import { describe, expect, it } from "vitest";
import type { AdapterQuery, AdapterQueryResult, AdapterSchema, DashboardWidget, DataAdapter } from "@dash/core";
import {
  detectChartChange,
  detectDataChange,
  detectDefinitionChange,
  detectSchemaChange,
} from "./detect.ts";
import { hashChartConfig, hashDatasetDefinition } from "./hash.ts";

const schema = (type: string): AdapterSchema => ({
  kind: "postgres",
  resources: [{ name: "orders", kind: "table", columns: [{ name: "id", type, nullable: false }] }],
});

function fakeAdapter( partial: Partial<DataAdapter> & { rows?: Record<string, unknown>[] }): DataAdapter {
  return {
    kind: "postgres",
    testConnection: async () => ({ ok: true, latencyMs: 1, message: "ok" }),
    introspectSchema: async () => schema("integer"),
    query: async (_query: AdapterQuery): Promise<AdapterQueryResult> => ({
      columns: [],
      rows: partial.rows ?? [],
      rowCount: (partial.rows ?? []).length,
      truncated: false,
    }),
    close: async () => undefined,
    ...partial,
  };
}

describe("change detectors", () => {
  it("reports a schema change from hashes", () => {
    const first = detectSchemaChange(null, schema("integer"));
    expect(first.changed).toBe(false);
    const second = detectSchemaChange(schema("integer"), schema("text"));
    expect(second.changed).toBe(true);
    expect(second.kind).toBe("schema");
  });

  it("uses countRows when the adapter has it", async () => {
    const adapter = fakeAdapter({ countRows: async () => 4 });
    const result = await detectDataChange({ adapter, resource: "orders", previousCount: 3 });
    expect(result.method).toBe("count");
    expect(result.changed).toBe(true);
    expect(result.detail.count).toBe(4);
  });

  it("uses a watermark when the adapter has it", async () => {
    const adapter = fakeAdapter({
      countRows: async () => 3,
      maxWatermark: async () => "2026-02-01",
    });
    const result = await detectDataChange({
      adapter,
      resource: "orders",
      watermarkColumn: "updated_at",
      previousCount: 3,
      previousWatermark: "2026-01-01",
    });
    expect(result.method).toBe("watermark");
    expect(result.changed).toBe(true);
  });

  it("falls back to a content hash when countRows is absent", async () => {
    const adapter = fakeAdapter({ rows: [{ id: 1 }] });
    const first = await detectDataChange({ adapter, resource: "orders" });
    expect(first.method).toBe("content_hash");
    expect(first.changed).toBe(false);
    const second = await detectDataChange({
      adapter: fakeAdapter({ rows: [{ id: 2 }] }),
      resource: "orders",
      previousContentHash: first.currentHash,
    });
    expect(second.changed).toBe(true);
  });

  it("detects a dataset definition change", () => {
    const dataset = {
      schema: [{ name: "id", type: "integer", nullable: false }],
      provenance: {
        prompt: null,
        spec: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        sources: [{ role: "a", dataSourceId: "pg", name: "PG", kind: "postgres" as const, resource: "orders" }],
      },
    };
    const hash = hashDatasetDefinition(dataset);
    expect(detectDefinitionChange(hash, dataset).changed).toBe(false);
    expect(
      detectDefinitionChange(hash, {
        ...dataset,
        provenance: {
          ...dataset.provenance,
          sources: [{ role: "a", dataSourceId: "pg", name: "PG", kind: "postgres", resource: "customers" }],
        },
      }).changed,
    ).toBe(true);
  });

  it("detects a chart config change", () => {
    const widget: DashboardWidget = {
      id: "w1",
      type: "chart",
      title: "Sales",
      layout: { x: 0, y: 0, w: 12, h: 5 },
      dataSourceId: "pg",
      query: { resource: "orders" },
    };
    const hash = hashChartConfig(widget);
    expect(detectChartChange(hash, widget).changed).toBe(false);
    expect(detectChartChange(hash, { ...widget, title: "Other" }).changed).toBe(true);
  });
});
