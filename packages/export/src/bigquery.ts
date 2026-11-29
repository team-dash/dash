import { randomBytes } from "node:crypto";
import {
  assertBigQueryConfig,
  BigQueryUploadUnsupportedError,
  bigQueryEndpoint,
  createBigQueryClient,
  isGoogleApiHost,
  type BigQueryAdminClient,
  type BigQueryTableField,
} from "@dash/adapter-bigquery";
import {
  assertIdentifier,
  type BigQueryConnectionConfig,
  type ExportProgress,
  type ExportResult,
  type ExportValueType,
} from "@dash/core";
import {
  asExportError,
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

const INSERT_BATCH = 500;

const FIELD_TYPES: Record<ExportValueType, string> = {
  string: "STRING",
  json: "STRING",
  integer: "INT64",
  decimal: "NUMERIC",
  boolean: "BOOL",
  date: "DATE",
  timestamp: "TIMESTAMP",
};

export function openBigQueryExporter(config: BigQueryConnectionConfig): DatasetExporter {
  assertBigQueryConfig(config);
  const client = createBigQueryClient({
    projectId: config.projectId,
    ...(config.location ? { location: config.location } : {}),
    ...(config.apiEndpoint ? { apiEndpoint: config.apiEndpoint } : {}),
    ...(config.credentials ? { credentials: config.credentials } : {}),
  });
  const google = isGoogleApiHost(bigQueryEndpoint(config.apiEndpoint));
  const secrets = [config.credentials?.private_key].filter(
    (value): value is string => typeof value === "string" && value.length >= 4,
  );
  return {
    kind: "bigquery",
    exportDataset: (request, options) => exportBigQuery(client, config, google, request, options ?? {}, secrets),
    close: () => client.end(),
  };
}

async function exportBigQuery(
  client: BigQueryAdminClient,
  config: BigQueryConnectionConfig,
  google: boolean,
  request: ExportRequest,
  options: ExportOptions,
  secrets: string[],
): Promise<ExportResult> {
  const prepared = prepareDataset(request.dataset);
  const dataset = request.target.namespace ?? config.dataset;
  if (!dataset) {
    throw new ExportSchemaError("Set a BigQuery dataset for the export.");
  }
  assertIdentifier(dataset, "dataset");
  const table = assertIdentifier(request.target.name, "table");
  const label = targetLabel({ name: table, namespace: dataset });
  const report = (phase: ExportProgress["phase"], rowsWritten: number, message: string) => {
    options.onProgress?.({ phase, rowsWritten, rowsTotal: prepared.rows.length, message });
  };
  throwIfAborted(options.signal);
  report("inspect", 0, "Dash checks the destination.");

  let exists = false;
  try {
    exists = (await client.getTable(dataset, table)) !== null;
  } catch (cause) {
    throw asExportError(cause, secrets);
  }
  if (request.mode === "create" && exists) {
    throw new ExportConflictError("The table already exists. Choose append or replace.");
  }
  if (request.mode === "replace" && exists && !request.confirmReplace) {
    throw new ExportConfirmationError();
  }
  if (request.mode === "append" && exists) {
    const actual = await bigQueryColumns(client, config.projectId, dataset, table, secrets);
    const mismatch = columnMismatch(prepared.columns, actual, { stringAcceptsJson: true });
    if (mismatch) {
      throw new ExportSchemaError(mismatch);
    }
  }

  const replacing = request.mode === "replace" && exists;
  report("prepare", 0, replacing ? "Dash replaces the table." : "Dash creates the table.");
  try {
    await ensureDataset(client, dataset);
    if (replacing && google) {
      try {
        await client.loadRows(dataset, table, {
          schema: fieldsOf(prepared.columns),
          rows: toRecords(prepared),
        });
        report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
        return done(label, request.mode, prepared.rows.length, 1, false, true);
      } catch (cause) {
        if (!(cause instanceof BigQueryUploadUnsupportedError)) {
          throw cause;
        }
      }
    }
    if (replacing) {
      await replaceWithCopy(client, dataset, table, prepared, options, secrets);
      report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
      return done(label, request.mode, prepared.rows.length, batchCount(prepared.rows.length), true, true);
    }
    if (!exists) {
      await client.createTable(dataset, table, { schema: fieldsOf(prepared.columns) });
    }
    try {
      const batches = await insertTable(client, dataset, table, prepared, options);
      report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
      return done(label, request.mode, prepared.rows.length, batches, !exists, false);
    } catch (cause) {
      if (!exists) {
        await client.deleteTable(dataset, table).catch(() => undefined);
      }
      throw cause;
    }
  } catch (cause) {
    if (isExportError(cause)) {
      throw cause;
    }
    throw asExportError(cause, secrets);
  }
}

async function replaceWithCopy(
  client: BigQueryAdminClient,
  dataset: string,
  table: string,
  prepared: PreparedDataset,
  options: ExportOptions,
  secrets: string[],
): Promise<void> {
  const temp = `z${randomBytes(4).toString("hex")}`;
  await client.createTable(dataset, temp, { schema: fieldsOf(prepared.columns) });
  try {
    await insertTable(client, dataset, temp, prepared, options);
  } catch (cause) {
    await client.deleteTable(dataset, temp).catch(() => undefined);
    throw cause;
  }
  try {
    await client.deleteTable(dataset, table);
    await client.createTable(dataset, table, { schema: fieldsOf(prepared.columns) });
    await insertTable(client, dataset, table, prepared, options);
    await client.deleteTable(dataset, temp);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : "The copy failed.";
    throw new ExportFailedError(asExportError(new Error(`Dash saved the new rows in ${temp}. ${detail}`), secrets).message);
  }
}

async function ensureDataset(client: BigQueryAdminClient, dataset: string): Promise<void> {
  if (await client.getDataset(dataset)) {
    return;
  }
  await client.createDataset(dataset, { description: "Dataset export from Dash." });
}

async function insertTable(
  client: BigQueryAdminClient,
  dataset: string,
  table: string,
  prepared: PreparedDataset,
  options: ExportOptions,
): Promise<number> {
  const sizes = batchSizes(prepared.rows.length, Math.max(prepared.columns.length, 1), {
    maxParameters: 1_000_000,
    maxRows: options.batchRows && options.batchRows > 0 ? Math.min(options.batchRows, INSERT_BATCH) : INSERT_BATCH,
  });
  let offset = 0;
  const stamp = randomBytes(4).toString("hex");
  for (const [index, size] of sizes.entries()) {
    throwIfAborted(options.signal);
    const slice = prepared.rows.slice(offset, offset + size);
    await client.insertRows(
      dataset,
      table,
      slice.map((row) => bigQueryRow(prepared.columns, row)),
      `${stamp}_${index}`,
    );
    offset += size;
    options.onProgress?.({
      phase: "write",
      rowsWritten: offset,
      rowsTotal: prepared.rows.length,
      message: `Dash wrote ${offset} of ${prepared.rows.length} rows.`,
    });
  }
  return sizes.length;
}

async function bigQueryColumns(
  client: BigQueryAdminClient,
  projectId: string,
  dataset: string,
  table: string,
  secrets: string[],
) {
  try {
    const probe = await client.query(`SELECT * FROM ${quotePath(projectId, dataset, table)} WHERE FALSE`, [], 30_000);
    return probe.fields.map((field) => ({
      name: field.name,
      type: readBigQueryType(field.type),
      nullable: field.mode !== "REQUIRED",
    }));
  } catch (cause) {
    throw asExportError(cause, secrets);
  }
}

function readBigQueryType(type: string): PreparedColumn["type"] | null {
  switch (type.toUpperCase()) {
    case "STRING":
      return "string";
    case "INT64":
    case "INTEGER":
      return "integer";
    case "NUMERIC":
    case "BIGNUMERIC":
    case "FLOAT":
    case "FLOAT64":
      return "decimal";
    case "BOOL":
    case "BOOLEAN":
      return "boolean";
    case "DATE":
      return "date";
    case "TIMESTAMP":
    case "DATETIME":
      return "timestamp";
    case "JSON":
      return "json";
    default:
      return null;
  }
}

function fieldsOf(columns: readonly PreparedColumn[]): BigQueryTableField[] {
  return columns.map((column) => ({
    name: column.name,
    type: FIELD_TYPES[column.type],
    mode: column.nullable ? "NULLABLE" : "REQUIRED",
  }));
}

function toRecords(prepared: PreparedDataset): Record<string, unknown>[] {
  return prepared.rows.map((row) => bigQueryRow(prepared.columns, row));
}

function bigQueryRow(columns: readonly PreparedColumn[], row: unknown[]): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  columns.forEach((column, index) => {
    const value = row[index];
    if (value === null || value === undefined) {
      record[column.name] = null;
      return;
    }
    if (column.type === "json") {
      record[column.name] = JSON.stringify(value);
      return;
    }
    if (column.type === "decimal" || column.type === "integer") {
      record[column.name] = String(value);
      return;
    }
    record[column.name] = value;
  });
  return record;
}

function quotePath(projectId: string, dataset: string, table: string): string {
  const part = (value: string) => `\`${value.replaceAll("`", "")}\``;
  return `${part(projectId)}.${part(dataset)}.${part(table)}`;
}

function batchCount(rows: number): number {
  return rows === 0 ? 0 : Math.ceil(rows / INSERT_BATCH);
}

function done(
  target: string,
  mode: ExportRequest["mode"],
  rowsWritten: number,
  batches: number,
  created: boolean,
  replaced: boolean,
): ExportResult {
  return { provider: "bigquery", mode, target, rowsWritten, batches, created, replaced };
}
