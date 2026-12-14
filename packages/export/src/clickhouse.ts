import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { clickhouseEndpoint, clickhouseSession } from "@dash/adapter-clickhouse";
import {
  assertIdentifier,
  type ClickHouseConnectionConfig,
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
import { columnMismatch, prepareDataset, type PreparedColumn, type PreparedDataset } from "./values.ts";

/**
 * ClickHouse export writes one MergeTree table through the HTTP interface.
 * The read adapter stays read-only. This client can write.
 * Replace writes a new table, swaps it with the old table, and drops the old table.
 * The writer does not change a system database.
 * An insert is not a transaction. A failed create drops the new table.
 */

const DEFAULT_BATCH_ROWS = 500;
const MAX_BATCH_ROWS = 1_000;
const MAX_DATABASE = 127;
const MAX_TABLE = 255;
const STATEMENT_TIMEOUT_SECONDS = 120;

const INT64_MIN = -9223372036854775808n;
const INT64_MAX = 9223372036854775807n;

const BLOCKED_DATABASES = new Set(["system", "information_schema"]);

const STORAGE: Record<ExportValueType, string> = {
  string: "String",
  integer: "Int64",
  decimal: "Decimal(38, 9)",
  boolean: "Bool",
  date: "Date",
  timestamp: "DateTime64(3, 'UTC')",
  json: "String",
};

interface ClickHouseSession {
  client: ClickHouseClient;
  database: string;
  secrets: string[];
}

export function openClickHouseExporter(config: ClickHouseConnectionConfig): DatasetExporter {
  const secrets = uniqueSecrets([config.password ?? "", config.connectionString ?? ""]);
  let parsed: ReturnType<typeof clickhouseSession>;
  try {
    parsed = clickhouseSession(config);
  } catch (cause) {
    throw asExportError(cause, secrets);
  }
  assertDatabase(parsed.database);
  const client = createClient({
    url: clickhouseEndpoint(parsed),
    username: parsed.user,
    password: parsed.password ?? "",
    database: parsed.database,
    application: "dash-export",
    request_timeout: STATEMENT_TIMEOUT_SECONDS * 1_000,
    clickhouse_settings: {
      max_execution_time: STATEMENT_TIMEOUT_SECONDS,
      date_time_input_format: "best_effort",
    },
  });
  const session: ClickHouseSession = { client, database: parsed.database, secrets };
  return {
    kind: "clickhouse",
    exportDataset: (request, options) => exportClickHouse(session, request, options ?? {}),
    close: () => client.close(),
  };
}

async function exportClickHouse(
  session: ClickHouseSession,
  request: ExportRequest,
  options: ExportOptions,
): Promise<ExportResult> {
  const prepared = prepareDataset(request.dataset);
  const database = request.target.namespace
    ? assertName(request.target.namespace, "database", MAX_DATABASE)
    : session.database;
  assertDatabase(database);
  const table = assertName(request.target.name, "table", MAX_TABLE);
  prepared.columns.forEach((column, index) => {
    assertName(column.name, "column", MAX_TABLE);
    if (column.type !== "integer") {
      return;
    }
    for (const row of prepared.rows) {
      const value = row[index];
      if (value !== null && value !== undefined) {
        assertInt64(column.name, value);
      }
    }
  });
  const label = targetLabel({ name: table, ...(request.target.namespace ? { namespace: database } : {}) });
  const report = (phase: ExportProgress["phase"], rowsWritten: number, message: string) => {
    options.onProgress?.({ phase, rowsWritten, rowsTotal: prepared.rows.length, message });
  };
  throwIfAborted(options.signal);
  report("inspect", 0, "Dash checks the destination.");

  let exists = false;
  try {
    exists = await tableExists(session, database, table, options.signal);
  } catch (cause) {
    throw mapCause(cause, session.secrets);
  }
  if (request.mode === "create" && exists) {
    throw new ExportConflictError("The table already exists. Choose append or replace.");
  }
  if (request.mode === "replace" && exists && !request.confirmReplace) {
    throw new ExportConfirmationError();
  }
  if (request.mode === "append" && exists) {
    let actual: Awaited<ReturnType<typeof destinationColumns>>;
    try {
      actual = await destinationColumns(session, database, table, options.signal);
    } catch (cause) {
      throw mapCause(cause, session.secrets);
    }
    const mismatch = columnMismatch(prepared.columns, actual);
    if (mismatch) {
      throw new ExportSchemaError(mismatch);
    }
  }

  const appending = request.mode === "append" && exists;
  const replacing = request.mode === "replace" && exists;
  const staging = replacing ? stagingName() : null;
  const writeName = staging ?? table;
  const qualified = qualify(database, table);
  const writeQualified = qualify(database, writeName);
  report(
    "prepare",
    0,
    appending ? "Dash appends the rows." : replacing ? "Dash replaces the table." : "Dash creates the table.",
  );

  let created = false;
  let exchanged = false;
  try {
    if (request.target.namespace && database !== session.database && !appending) {
      await command(session, `CREATE DATABASE IF NOT EXISTS ${quoteIdent(database)}`, options.signal);
    }
    if (!appending) {
      await command(session, createTableSql(writeQualified, prepared.columns), options.signal);
      created = true;
    }
    const batches = await insertRows(session, writeQualified, prepared, options, report);
    if (staging) {
      await command(session, `EXCHANGE TABLES ${writeQualified} AND ${qualified}`, options.signal);
      exchanged = true;
      await command(session, `DROP TABLE IF EXISTS ${writeQualified}`, options.signal);
    }
    report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
    return {
      provider: "clickhouse",
      mode: request.mode,
      target: label,
      rowsWritten: prepared.rows.length,
      batches,
      created: !appending,
      replaced: staging !== null,
    };
  } catch (cause) {
    if (created && !exchanged) {
      await command(session, `DROP TABLE IF EXISTS ${writeQualified}`, undefined).catch(() => undefined);
    }
    if (exchanged && staging) {
      throw new ExportFailedError(
        `Dash replaced ${table}. The previous rows remain in ${staging}.`,
      );
    }
    throw mapCause(cause, session.secrets);
  }
}

async function tableExists(
  session: ClickHouseSession,
  database: string,
  table: string,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  const rows = await query(
    session,
    "SELECT 1 AS present FROM system.tables WHERE database = {database:String} AND name = {name:String} LIMIT 1",
    { database, name: table },
    signal,
  );
  return rows.length > 0;
}

async function destinationColumns(
  session: ClickHouseSession,
  database: string,
  table: string,
  signal: AbortSignal | undefined,
) {
  const rows = await query(
    session,
    "SELECT name AS column_name, type AS data_type, comment AS column_comment FROM system.columns WHERE database = {database:String} AND `table` = {name:String} ORDER BY position",
    { database, name: table },
    signal,
  );
  return rows.map((row) => {
    const dataType = textCell(row, "data_type");
    return {
      name: textCell(row, "column_name"),
      type: clickHouseColumnType(dataType, textCell(row, "column_comment")),
      nullable: clickHouseNullable(dataType),
    };
  });
}

async function insertRows(
  session: ClickHouseSession,
  qualified: string,
  prepared: PreparedDataset,
  options: ExportOptions,
  report: (phase: ExportProgress["phase"], rowsWritten: number, message: string) => void,
): Promise<number> {
  const size = batchRowCap(options.batchRows);
  if (prepared.rows.length === 0) {
    return 0;
  }
  let written = 0;
  let batches = 0;
  for (let offset = 0; offset < prepared.rows.length; offset += size) {
    throwIfAborted(options.signal);
    const slice = prepared.rows.slice(offset, offset + size);
    const values = slice.map((row) => jsonRow(prepared.columns, row));
    try {
      await session.client.insert({
        table: qualified,
        values,
        format: "JSONEachRow",
        ...(options.signal ? { abort_signal: options.signal } : {}),
      });
    } catch (cause) {
      throw mapCause(cause, session.secrets);
    }
    written += slice.length;
    batches += 1;
    report("write", written, `Dash wrote ${written} of ${prepared.rows.length} rows.`);
  }
  return batches;
}

function jsonRow(columns: readonly PreparedColumn[], row: readonly unknown[]): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  columns.forEach((column, index) => {
    record[column.name] = jsonValue(column, row[index]);
  });
  return record;
}

function jsonValue(column: PreparedColumn, value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  switch (column.type) {
    case "string":
      return value;
    case "integer":
      return assertInt64(column.name, value);
    case "decimal":
      return String(value);
    case "boolean":
      return value;
    case "date":
      return value;
    case "timestamp":
      return String(value).slice(0, 23).replace("T", " ");
    case "json": {
      const encoded = JSON.stringify(value);
      if (encoded === undefined) {
        throw new ExportSchemaError(`Column ${column.name} is not JSON.`);
      }
      return encoded;
    }
  }
}

function createTableSql(qualified: string, columns: readonly PreparedColumn[]): string {
  const fields = columns.map((column) => {
    const stored = column.nullable ? `Nullable(${STORAGE[column.type]})` : STORAGE[column.type];
    const comment = column.type === "json" ? " COMMENT 'dash:json'" : "";
    return `${quoteIdent(column.name)} ${stored}${comment}`;
  });
  return `CREATE TABLE ${qualified} (${fields.join(", ")}) ENGINE = MergeTree ORDER BY tuple()`;
}

function clickHouseColumnType(dataType: string, comment: string): ExportValueType | null {
  if (comment.trim() === "dash:json") {
    return "json";
  }
  const base = unwrapType(dataType).base.toLowerCase();
  if (base === "string" || base.startsWith("fixedstring")) {
    return "string";
  }
  if (base === "bool" || base === "boolean") {
    return "boolean";
  }
  if (base === "date" || base === "date32") {
    return "date";
  }
  if (base.startsWith("datetime")) {
    return "timestamp";
  }
  if (base.startsWith("decimal") || base === "float32" || base === "float64") {
    return "decimal";
  }
  if (/^u?int\d+$/.test(base) || base === "integer" || base === "bigint") {
    return "integer";
  }
  if (base === "json" || base.startsWith("json(")) {
    return "json";
  }
  return null;
}

function clickHouseNullable(dataType: string): boolean {
  return unwrapType(dataType).nullable;
}

function unwrapType(dataType: string): { base: string; nullable: boolean } {
  let current = dataType.trim();
  let nullable = false;
  for (let depth = 0; depth < 4; depth += 1) {
    if (current.startsWith("LowCardinality(") && current.endsWith(")")) {
      current = current.slice("LowCardinality(".length, -1).trim();
      continue;
    }
    if (current.startsWith("Nullable(") && current.endsWith(")")) {
      nullable = true;
      current = current.slice("Nullable(".length, -1).trim();
      continue;
    }
    break;
  }
  return { base: current, nullable };
}

async function command(session: ClickHouseSession, sql: string, signal: AbortSignal | undefined): Promise<void> {
  try {
    await session.client.command({
      query: sql,
      ...(signal ? { abort_signal: signal } : {}),
    });
  } catch (cause) {
    throw mapCause(cause, session.secrets);
  }
}

async function query(
  session: ClickHouseSession,
  sql: string,
  params: Record<string, string>,
  signal: AbortSignal | undefined,
): Promise<Record<string, unknown>[]> {
  const result = await session.client.query({
    query: sql,
    query_params: params,
    format: "JSON",
    ...(signal ? { abort_signal: signal } : {}),
  });
  const payload = await result.json<Record<string, unknown>>();
  return payload.data;
}

function qualify(database: string, table: string): string {
  return `${quoteIdent(database)}.${quoteIdent(table)}`;
}

function quoteIdent(name: string): string {
  return `\`${name.replaceAll("`", "``")}\``;
}

function assertName(name: string, label: string, max: number): string {
  const safe = assertIdentifier(name, label);
  if (safe.length > max) {
    throw new ExportSchemaError(`The ${label} name is too long.`);
  }
  return safe;
}

function assertDatabase(name: string): void {
  if (BLOCKED_DATABASES.has(name.toLowerCase())) {
    throw new ExportSchemaError("Dash cannot export into a system database.");
  }
}

function assertInt64(column: string, value: unknown): string {
  const text = String(value);
  if (!/^-?\d+$/.test(text)) {
    throw new ExportSchemaError(`Column ${column} is not an integer.`);
  }
  const parsed = BigInt(text);
  if (parsed < INT64_MIN || parsed > INT64_MAX) {
    throw new ExportSchemaError(`Column ${column} does not fit in a 64-bit integer.`);
  }
  return text;
}

function stagingName(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return `z${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function batchRowCap(value: number | undefined): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) {
    return DEFAULT_BATCH_ROWS;
  }
  return Math.min(value, MAX_BATCH_ROWS);
}

function uniqueSecrets(values: readonly string[]): string[] {
  const secrets = values.filter((value) => value.length >= 4);
  return [...new Set(secrets)].sort((left, right) => right.length - left.length);
}

function textCell(row: Record<string, unknown>, name: string): string {
  const value = row[name];
  return value == null ? "" : String(value);
}

function mapCause(cause: unknown, secrets: readonly string[]): Error {
  if (isExportError(cause) || (cause instanceof Error && cause.name === "QueryValidationError")) {
    return cause;
  }
  return asExportError(cause, secrets);
}
