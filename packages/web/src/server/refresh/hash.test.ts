import { describe, expect, it } from "vitest";
import type { AdapterSchema, DashboardWidget } from "@dash/core";
import {
  canonicalSchema,
  hashAdapterSchema,
  hashChartConfig,
  hashDatasetDefinition,
  hashDatasetSchema,
  hashRows,
} from "./hash.ts";

const schema = (resources: AdapterSchema["resources"], truncated?: boolean): AdapterSchema => ({
  kind: "postgres",
  resources,
  ...(truncated ? { truncated: true } : {}),
});

describe("schema hash", () => {
  it("is the same when tables and columns arrive in a different order", () => {
    const left = schema([
      {
        name: "orders",
        namespace: "public",
        kind: "table",
        columns: [
          { name: "id", type: "INTEGER", nullable: false },
          { name: "total", type: "Numeric", nullable: true },
        ],
      },
      {
        name: "customers",
        namespace: "public",
        kind: "table",
        columns: [{ name: "id", type: "integer", nullable: false }],
      },
    ]);
    const right = schema([
      {
        name: "customers",
        namespace: "public",
        kind: "table",
        columns: [{ name: "id", type: "INTEGER", nullable: false }],
      },
      {
        name: "orders",
        namespace: "public",
        kind: "table",
        columns: [
          { name: "total", type: "numeric", nullable: true },
          { name: "id", type: "integer", nullable: false },
        ],
      },
    ]);
    expect(hashAdapterSchema(left).hash).toBe(hashAdapterSchema(right).hash);
    expect(canonicalSchema(left)).toBe(canonicalSchema(right));
  });

  it("changes when a column type or the truncated flag changes", () => {
    const base = schema([
      { name: "orders", kind: "table", columns: [{ name: "id", type: "integer", nullable: false }] },
    ]);
    const typed = schema([
      { name: "orders", kind: "table", columns: [{ name: "id", type: "text", nullable: false }] },
    ]);
    expect(hashAdapterSchema(base).hash).not.toBe(hashAdapterSchema(typed).hash);
    expect(hashAdapterSchema(base).hash).not.toBe(hashAdapterSchema({ ...base, truncated: true }).hash);
  });

  it("marks a sample-based kind", () => {
    const mongo: AdapterSchema = {
      kind: "mongodb",
      resources: [{ name: "orders", kind: "collection", columns: [{ name: "id", type: "string", nullable: true }] }],
    };
    expect(hashAdapterSchema(mongo).sampleBased).toBe(true);
    expect(hashAdapterSchema(schema([])).sampleBased).toBe(false);
  });
});

describe("dataset and chart hashes", () => {
  it("hashes a dataset schema and a definition", () => {
    const schemaCols = [
      { name: "b", type: "Text", nullable: true },
      { name: "a", type: "integer", nullable: false },
    ];
    expect(hashDatasetSchema(schemaCols)).toBe(
      hashDatasetSchema([
        { name: "a", type: "INTEGER", nullable: false },
        { name: "b", type: "text", nullable: true },
      ]),
    );
    const definition = hashDatasetDefinition({
      schema: schemaCols,
      provenance: {
        prompt: null,
        spec: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        sources: [{ role: "a", dataSourceId: "pg", name: "PG", kind: "postgres", resource: "public.orders" }],
      },
    });
    expect(definition).toHaveLength(64);
  });

  it("hashes a chart config without layout", () => {
    const widget: DashboardWidget = {
      id: "w1",
      type: "chart",
      title: "Sales",
      layout: { x: 0, y: 0, w: 12, h: 5 },
      dataSourceId: "pg",
      query: { resource: "public.orders" },
      chart: { type: "bar", encode: { x: "id", y: "total" } },
    };
    const moved = { ...widget, layout: { x: 1, y: 2, w: 6, h: 4 } };
    expect(hashChartConfig(widget)).toBe(hashChartConfig(moved));
    expect(hashChartConfig(widget)).not.toBe(hashChartConfig({ ...widget, title: "Other" }));
  });

  it("hashes rows with stable key order", () => {
    expect(hashRows([{ b: 2, a: 1 }])).toBe(hashRows([{ a: 1, b: 2 }]));
  });
});
