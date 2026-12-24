import type { AdapterSchema, DashboardWidget, DataAdapter, DatasetRecord } from "@dash/core";
import { MAX_MERGED_DATASET_ROWS } from "@dash/core";
import { hashAdapterSchema, hashChartConfig, hashDatasetDefinition, hashRows } from "./hash.ts";

export interface DetectResult {
  ok: true;
  kind: "schema" | "data" | "definition" | "chart";
  changed: boolean;
  previousHash: string | null;
  currentHash: string | null;
  method: "schema_hash" | "count" | "watermark" | "checksum" | "content_hash" | "definition_hash" | "chart_hash";
  detail: Record<string, unknown>;
}

export function detectSchemaChange(previous: AdapterSchema | null, current: AdapterSchema): DetectResult {
  const currentHash = hashAdapterSchema(current).hash;
  const previousHash = previous ? hashAdapterSchema(previous).hash : null;
  return {
    ok: true,
    kind: "schema",
    changed: previousHash !== null && previousHash !== currentHash,
    previousHash,
    currentHash,
    method: "schema_hash",
    detail: { sampleBased: hashAdapterSchema(current).sampleBased, truncated: current.truncated === true },
  };
}

export function detectSchemaHashChange(previousHash: string | null, currentHash: string): DetectResult {
  return {
    ok: true,
    kind: "schema",
    changed: previousHash !== null && previousHash !== currentHash,
    previousHash,
    currentHash,
    method: "schema_hash",
    detail: {},
  };
}

const PAGE = 10_000;

async function readAllRows(adapter: DataAdapter, resource: string): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  let offset = 0;
  while (rows.length < MAX_MERGED_DATASET_ROWS) {
    const page = await adapter.query({ resource, limit: PAGE, offset });
    rows.push(...page.rows);
    if (!page.truncated || page.rows.length === 0) break;
    offset += page.rows.length;
  }
  return rows.slice(0, MAX_MERGED_DATASET_ROWS);
}

export async function detectDataChange(input: {
  adapter: DataAdapter;
  resource: string;
  watermarkColumn?: string | null;
  previousCount?: number | null;
  previousWatermark?: string | null;
  previousChecksum?: string | null;
  previousContentHash?: string | null;
}): Promise<DetectResult> {
  const { adapter, resource } = input;
  if (typeof adapter.countRows === "function") {
    const count = await adapter.countRows(resource);
    let watermark: string | null | undefined;
    if (input.watermarkColumn && typeof adapter.maxWatermark === "function") {
      watermark = await adapter.maxWatermark(resource, input.watermarkColumn);
    }
    let checksum: string | undefined;
    if (typeof adapter.checksum === "function") {
      checksum = await adapter.checksum(resource);
    }
    const countChanged = input.previousCount != null && input.previousCount !== count;
    const watermarkChanged =
      watermark !== undefined && input.previousWatermark != null && input.previousWatermark !== watermark;
    const checksumChanged = checksum !== undefined && input.previousChecksum != null && input.previousChecksum !== checksum;
    const method = checksum !== undefined ? "checksum" : watermark !== undefined ? "watermark" : "count";
    const currentHash = checksum ?? `${count}:${watermark ?? ""}`;
    const previousHash =
      input.previousChecksum ??
      (input.previousCount != null ? `${input.previousCount}:${input.previousWatermark ?? ""}` : null);
    return {
      ok: true,
      kind: "data",
      changed: countChanged || watermarkChanged || checksumChanged,
      previousHash,
      currentHash,
      method,
      detail: { count, watermark: watermark ?? null, checksum: checksum ?? null },
    };
  }
  const rows = await readAllRows(adapter, resource);
  const currentHash = hashRows(rows);
  return {
    ok: true,
    kind: "data",
    changed: input.previousContentHash != null && input.previousContentHash !== currentHash,
    previousHash: input.previousContentHash ?? null,
    currentHash,
    method: "content_hash",
    detail: { rowCount: rows.length, fallback: true },
  };
}

export function detectDefinitionChange(previousHash: string | null, dataset: Pick<DatasetRecord, "schema" | "provenance">): DetectResult {
  const currentHash = hashDatasetDefinition(dataset);
  return {
    ok: true,
    kind: "definition",
    changed: previousHash !== null && previousHash !== currentHash,
    previousHash,
    currentHash,
    method: "definition_hash",
    detail: {},
  };
}

export function detectChartChange(previousHash: string | null, widget: DashboardWidget): DetectResult {
  const currentHash = hashChartConfig(widget);
  return {
    ok: true,
    kind: "chart",
    changed: previousHash !== null && previousHash !== currentHash,
    previousHash,
    currentHash,
    method: "chart_hash",
    detail: { widgetId: widget.id },
  };
}
