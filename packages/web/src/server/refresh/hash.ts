import { createHash } from "node:crypto";
import type { AdapterSchema, DashboardWidget, DatasetRecord, MergeOutputColumn } from "@dash/core";

const SAMPLE_KINDS = new Set(["mongodb", "documentdb", "dynamodb", "couchbase", "elasticsearch", "opensearch"]);

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function normalizeType(type: string): string {
  return type.trim().toLowerCase();
}

/** Canonical schema text. Volatile fields stay out of the hash input. */
export function canonicalSchema(schema: AdapterSchema): string {
  const resources = [...schema.resources]
    .map((resource) => ({
      name: resource.name,
      namespace: resource.namespace ?? "",
      kind: resource.kind,
      columns: [...resource.columns]
        .map((column) => ({
          name: column.name,
          type: normalizeType(column.type),
          nullable: Boolean(column.nullable),
        }))
        .sort((left, right) => left.name.localeCompare(right.name)),
    }))
    .sort((left, right) => {
      const ns = left.namespace.localeCompare(right.namespace);
      return ns !== 0 ? ns : left.name.localeCompare(right.name);
    });
  return JSON.stringify({
    kind: schema.kind,
    truncated: schema.truncated === true,
    resources,
  });
}

export function hashAdapterSchema(schema: AdapterSchema): {
  hash: string;
  canonical: string;
  sampleBased: boolean;
  truncated: boolean;
} {
  const canonical = canonicalSchema(schema);
  return {
    hash: sha256Hex(canonical),
    canonical,
    sampleBased: SAMPLE_KINDS.has(schema.kind),
    truncated: schema.truncated === true,
  };
}

export function canonicalDatasetSchema(schema: readonly MergeOutputColumn[]): string {
  const columns = [...schema]
    .map((column) => ({
      name: column.name,
      type: normalizeType(column.type),
      nullable: Boolean(column.nullable),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
  return JSON.stringify({ columns });
}

export function hashDatasetSchema(schema: readonly MergeOutputColumn[]): string {
  return sha256Hex(canonicalDatasetSchema(schema));
}

export function canonicalDatasetDefinition(dataset: Pick<DatasetRecord, "schema" | "provenance">): string {
  const sources = [...dataset.provenance.sources]
    .map((source) => ({
      role: source.role,
      dataSourceId: source.dataSourceId,
      resource: source.resource,
      kind: source.kind,
    }))
    .sort((left, right) => left.role.localeCompare(right.role) || left.dataSourceId.localeCompare(right.dataSourceId));
  return JSON.stringify({
    schema: JSON.parse(canonicalDatasetSchema(dataset.schema)) as unknown,
    sources,
    spec: dataset.provenance.spec,
  });
}

export function hashDatasetDefinition(dataset: Pick<DatasetRecord, "schema" | "provenance">): string {
  return sha256Hex(canonicalDatasetDefinition(dataset));
}

export function canonicalChartConfig(widget: DashboardWidget): string {
  const materialization = "materialization" in widget ? (widget as { materialization?: unknown }).materialization ?? null : null;
  return JSON.stringify({
    type: widget.type,
    title: widget.title,
    chart: widget.chart ?? null,
    kpi: widget.kpi ?? null,
    dataSourceId: "dataSourceId" in widget ? widget.dataSourceId ?? null : null,
    query: "query" in widget ? widget.query ?? null : null,
    snapshot: widget.snapshot ? { rowCount: widget.snapshot.rows.length } : null,
    materialization,
  });
}

export function hashChartConfig(widget: DashboardWidget): string {
  return sha256Hex(canonicalChartConfig(widget));
}

export function hashRows(rows: readonly Record<string, unknown>[]): string {
  const canonical = rows.map((row) => {
    const keys = Object.keys(row).sort();
    const ordered: Record<string, unknown> = {};
    for (const key of keys) ordered[key] = row[key];
    return ordered;
  });
  return sha256Hex(JSON.stringify(canonical));
}
