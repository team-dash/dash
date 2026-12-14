import { randomBytes } from "node:crypto";
import type { DataSourceKind, ExportResult, ExportTarget } from "@dash/core";
import {
  ExportConflictError,
  ExportConfirmationError,
  ExportFailedError,
  ExportSchemaError,
  isExportError,
  throwIfAborted,
} from "./errors.ts";
import type { DatasetExporter, ExportOptions, ExportRequest } from "./job.ts";
import { targetLabel } from "./names.ts";
import {
  batchSizes,
  columnMismatch,
  prepareDataset,
  type PreparedColumn,
  type PreparedDataset,
} from "./values.ts";

const INDEX_NAME = /^[a-z][a-z0-9_-]{0,254}$/;
const DEFAULT_BATCH_ROWS = 500;

/** One search cluster. Elasticsearch and OpenSearch use the same steps. */
export interface SearchIndexApi {
  exists(index: string): Promise<boolean>;
  create(index: string, properties: Record<string, unknown>): Promise<void>;
  fieldNames(index: string): Promise<string[]>;
  write(index: string, documents: readonly Record<string, unknown>[]): Promise<void>;
  remove(index: string): Promise<void>;
  copy(from: string, to: string): Promise<void>;
}

/**
 * The target name is the index name.
 * The adapter reads that index. A schema prefix is not an index.
 */
export function assertSearchIndex(target: ExportTarget): string {
  if (target.namespace) {
    throw new ExportSchemaError("Remove the schema from the target name.");
  }
  if (!INDEX_NAME.test(target.name)) {
    throw new ExportSchemaError("The index name is invalid.");
  }
  return target.name;
}

/** Field types the Elasticsearch and OpenSearch adapters can read. */
export function searchProperties(columns: readonly PreparedColumn[]): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const column of columns) {
    properties[column.name] = propertyFor(column.type);
  }
  return properties;
}

function propertyFor(column: PreparedColumn["type"]): Record<string, unknown> {
  switch (column) {
    case "string":
    case "json":
      return { type: "keyword" };
    case "integer":
      return { type: "long" };
    case "decimal":
      return { type: "double" };
    case "boolean":
      return { type: "boolean" };
    case "date":
      return { type: "date", format: "strict_date" };
    case "timestamp":
      return { type: "date", format: "strict_date_time" };
  }
}

/**
 * One document. A null field is omitted.
 * A search index does not store null. JSON is text. A decimal is a number.
 */
export function searchDocument(
  columns: readonly PreparedColumn[],
  row: readonly unknown[],
): Record<string, unknown> {
  const document: Record<string, unknown> = {};
  columns.forEach((column, index) => {
    const value = row[index];
    if (value === null || value === undefined) {
      return;
    }
    document[column.name] = searchValue(column, value);
  });
  return document;
}

function searchValue(column: PreparedColumn, value: unknown): unknown {
  if (column.type === "json") {
    return typeof value === "string" ? value : JSON.stringify(value);
  }
  if (column.type === "decimal" && typeof value === "string") {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      throw new ExportSchemaError(`Column ${column.name} is not a decimal.`);
    }
    return numeric;
  }
  if (column.type === "integer" && typeof value !== "number") {
    throw new ExportSchemaError(`Column ${column.name} is too large for a search index.`);
  }
  return value;
}

/** Append compares field names. The mapping stores the types. */
export function fieldNameMismatch(
  columns: readonly PreparedColumn[],
  names: readonly string[],
): string | null {
  const actual = names.map((name) => {
    const expected = columns.find((column) => column.name === name);
    return {
      name,
      type: expected?.type ?? null,
      nullable: expected?.nullable ?? true,
    };
  });
  return columnMismatch(columns, actual);
}

/** Property names from a get-mapping response. */
export function fieldNamesFromMapping(body: unknown): string[] {
  if (!body || typeof body !== "object") {
    return [];
  }
  const names = new Set<string>();
  for (const entry of Object.values(body as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const properties = (entry as { mappings?: { properties?: unknown } }).mappings?.properties;
    if (!properties || typeof properties !== "object" || Array.isArray(properties)) {
      continue;
    }
    for (const name of Object.keys(properties)) {
      names.add(name);
    }
  }
  return [...names];
}

export function openSearchIndexExporter(
  kind: DataSourceKind,
  api: SearchIndexApi,
  close: () => Promise<void>,
): DatasetExporter {
  return {
    kind,
    exportDataset: (request, options) => exportSearchIndex(kind, api, request, options ?? {}),
    close,
  };
}

/** Create, append, or replace one index. Replace writes the new index first. */
export async function exportSearchIndex(
  kind: DataSourceKind,
  api: SearchIndexApi,
  request: ExportRequest,
  options: ExportOptions,
): Promise<ExportResult> {
  const prepared = prepareDataset(request.dataset);
  const index = assertSearchIndex(request.target);
  const properties = searchProperties(prepared.columns);
  const report = (phase: "inspect" | "prepare" | "write" | "done", rowsWritten: number, message: string) => {
    options.onProgress?.({
      phase,
      rowsWritten,
      rowsTotal: prepared.rows.length,
      message,
    });
  };
  throwIfAborted(options.signal);
  report("inspect", 0, "Dash checks the destination.");
  const exists = await api.exists(index);
  if (request.mode === "create" && exists) {
    throw new ExportConflictError("The index already exists. Choose append or replace.");
  }
  if (request.mode === "replace" && exists && !request.confirmReplace) {
    throw new ExportConfirmationError();
  }
  if (request.mode === "append" && exists) {
    const mismatch = fieldNameMismatch(prepared.columns, await api.fieldNames(index));
    if (mismatch) {
      throw new ExportSchemaError(mismatch);
    }
  }

  const replacing = request.mode === "replace" && exists;
  report(
    "prepare",
    0,
    replacing ? "Dash replaces the index." : exists ? "Dash appends the documents." : "Dash creates the index.",
  );
  if (replacing) {
    return replaceIndex(kind, api, index, properties, prepared, request, options, report);
  }

  const created = !exists;
  if (created) {
    await api.create(index, properties);
  }
  try {
    const batches = await writeIndex(api, index, prepared, options, report);
    report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
    return done(kind, targetLabel(request.target), request.mode, prepared.rows.length, batches, created, false);
  } catch (cause) {
    if (created) {
      await api.remove(index).catch(() => undefined);
    }
    throw cause;
  }
}

async function replaceIndex(
  kind: DataSourceKind,
  api: SearchIndexApi,
  index: string,
  properties: Record<string, unknown>,
  prepared: PreparedDataset,
  request: ExportRequest,
  options: ExportOptions,
  report: (phase: "inspect" | "prepare" | "write" | "done", rowsWritten: number, message: string) => void,
): Promise<ExportResult> {
  const temp = `z${randomBytes(4).toString("hex")}`;
  await api.create(temp, properties);
  let batches = 0;
  try {
    batches = await writeIndex(api, temp, prepared, options, report);
  } catch (cause) {
    await api.remove(temp).catch(() => undefined);
    throw cause;
  }
  let removed = false;
  try {
    throwIfAborted(options.signal);
    await api.remove(index);
    removed = true;
    await api.create(index, properties);
    await api.copy(temp, index);
    await api.remove(temp);
  } catch (cause) {
    if (!removed) {
      await api.remove(temp).catch(() => undefined);
      if (isExportError(cause)) {
        throw cause;
      }
      const message = cause instanceof Error ? cause.message : "The copy failed.";
      throw new ExportFailedError(message);
    }
    const message = cause instanceof Error ? cause.message : "The copy failed.";
    throw new ExportFailedError(`Dash saved the new rows in ${temp}. The index ${index} was not restored. ${message}`);
  }
  report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
  return done(kind, targetLabel(request.target), request.mode, prepared.rows.length, batches, true, true);
}

async function writeIndex(
  api: SearchIndexApi,
  index: string,
  prepared: PreparedDataset,
  options: ExportOptions,
  report: (phase: "inspect" | "prepare" | "write" | "done", rowsWritten: number, message: string) => void,
): Promise<number> {
  const sizes = batchSizes(prepared.rows.length, 1, {
    maxParameters: 100_000,
    maxRows: normalizeBatchRows(options.batchRows),
  });
  let written = 0;
  for (const size of sizes) {
    throwIfAborted(options.signal);
    const slice = prepared.rows.slice(written, written + size);
    const documents = slice.map((row) => searchDocument(prepared.columns, row));
    await api.write(index, documents);
    written += size;
    report("write", written, `Dash wrote ${written} of ${prepared.rows.length} rows.`);
  }
  return sizes.length;
}

function normalizeBatchRows(value: number | undefined): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) {
    return DEFAULT_BATCH_ROWS;
  }
  return Math.min(value, DEFAULT_BATCH_ROWS);
}

function done(
  provider: DataSourceKind,
  target: string,
  mode: ExportRequest["mode"],
  rowsWritten: number,
  batches: number,
  created: boolean,
  replaced: boolean,
): ExportResult {
  return { provider, mode, target, rowsWritten, batches, created, replaced };
}
