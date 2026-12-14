import { createDatabricksClient, toConnectionOptions, type DatabricksClient } from "@dash/adapter-databricks";
import {
  QueryValidationError,
  assertIdentifier,
  type DatabricksConnectionConfig,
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
  columnMismatch,
  prepareDataset,
  readDestinationType,
  type PreparedColumn,
  type PreparedDataset,
} from "./values.ts";

/**
 * Databricks export writes one table in the saved catalog.
 * The writer sends SQL through the Statement Execution API.
 * Create makes a new table. Append adds rows when the columns match.
 * Replace writes a new table, drops the old table, and renames the new table.
 * The writer does not create a warehouse or a catalog.
 */

const DEFAULT_BATCH_ROWS = 500;
const MAX_BATCH_ROWS = 1_000;
const MAX_SQL_CHARS = 700_000;
const MAX_IDENTIFIER = 255;
const STATEMENT_TIMEOUT_MS = 120_000;

const BIGINT_MIN = -9223372036854775808n;
const BIGINT_MAX = 9223372036854775807n;

const BLOCKED_CATALOGS = new Set(["SYSTEM", "SAMPLES", "INFORMATION_SCHEMA"]);
const BLOCKED_SCHEMAS = new Set(["INFORMATION_SCHEMA", "SYSTEM"]);

const STORAGE: Record<ExportValueType, string> = {
  string: "STRING",
  integer: "BIGINT",
  decimal: "DECIMAL(38, 9)",
  boolean: "BOOLEAN",
  date: "DATE",
  timestamp: "TIMESTAMP_NTZ",
  json: "STRING",
};

interface SqlStatement {
  sql: string;
  rows: number;
}

type SessionOptions = ReturnType<typeof toConnectionOptions>;

export function openDatabricksExporter(config: DatabricksConnectionConfig): DatasetExporter {
  const early = secretsOf(config);
  let parsed: SessionOptions;
  try {
    parsed = toConnectionOptions(config);
  } catch (cause) {
    throw asExportError(cause, early);
  }
  const secrets = uniqueSecrets([...early, parsed.token]);
  if (!parsed.catalog) {
    throw new ExportSchemaError("Set a Databricks catalog for the export.");
  }
  assertWritableCatalog(parsed.catalog);
  if (parsed.schema) {
    assertWritableSchema(parsed.schema);
  }
  const client = createDatabricksClient({
    host: parsed.host,
    warehouseId: parsed.warehouseId,
    token: parsed.token,
    origin: parsed.origin,
    catalog: parsed.catalog,
    ...(parsed.schema ? { schema: parsed.schema } : {}),
  });
  return {
    kind: "databricks",
    exportDataset: (request, options) => exportDatabricks(client, parsed, secrets, request, options ?? {}),
    close: () => client.end(),
  };
}

async function exportDatabricks(
  client: DatabricksClient,
  parsed: SessionOptions,
  secrets: readonly string[],
  request: ExportRequest,
  options: ExportOptions,
): Promise<ExportResult> {
  const catalog = parsed.catalog;
  if (!catalog) {
    throw new ExportSchemaError("Set a Databricks catalog for the export.");
  }
  const prepared = prepareDataset(request.dataset);
  const namespace = request.target.namespace ?? parsed.schema;
  if (!namespace) {
    throw new ExportSchemaError("Set a Databricks schema for the export.");
  }
  assertWritableSchema(namespace);
  const schema = assertName(namespace, "schema");
  const table = assertName(request.target.name, "table");
  for (const column of prepared.columns) {
    assertName(column.name, "column");
  }
  const label = targetLabel({ name: table, namespace: schema });
  const report = (phase: ExportProgress["phase"], rowsWritten: number, message: string) => {
    options.onProgress?.({ phase, rowsWritten, rowsTotal: prepared.rows.length, message });
  };
  const run = async (sql: string, honorAbort = true): Promise<Record<string, unknown>[]> => {
    if (honorAbort) {
      throwIfAborted(options.signal);
    }
    try {
      const result = await client.query(sql, [], STATEMENT_TIMEOUT_MS);
      return result.rows;
    } catch (cause) {
      throw mapCause(cause, secrets);
    }
  };

  throwIfAborted(options.signal);
  report("inspect", 0, "Dash checks the destination.");
  let exists = false;
  try {
    const found = await run(existsSql(catalog, schema, table));
    exists = found.length > 0;
  } catch (cause) {
    throw mapCause(cause, secrets);
  }
  if (request.mode === "create" && exists) {
    throw new ExportConflictError("The table already exists. Choose append or replace.");
  }
  if (request.mode === "replace" && exists && !request.confirmReplace) {
    throw new ExportConfirmationError();
  }
  if (request.mode === "append" && exists) {
    const actual = await destinationColumns(run, catalog, schema, table);
    const mismatch = columnMismatch(prepared.columns, actual);
    if (mismatch) {
      throw new ExportSchemaError(mismatch);
    }
  }

  const appending = request.mode === "append" && exists;
  const replacing = request.mode === "replace" && exists;
  const staging = replacing ? stagingName() : null;
  const writeName = staging ?? table;
  const statements = insertStatements(
    qualify(catalog, schema, writeName),
    prepared,
    batchRowCap(options.batchRows),
  );
  report(
    "prepare",
    0,
    appending ? "Dash appends the rows." : replacing ? "Dash replaces the table." : "Dash creates the table.",
  );

  let created = false;
  let originalDropped = false;
  const qualified = qualify(catalog, schema, table);
  const writeQualified = qualify(catalog, schema, writeName);
  try {
    if (request.target.namespace && !appending) {
      await run(`CREATE SCHEMA IF NOT EXISTS ${qualify(catalog, schema)}`);
    }
    if (!appending) {
      await run(createTableSql(writeQualified, prepared.columns));
      created = true;
    }
    const batches = await insertInOrder(run, statements, prepared.rows.length, options, report);
    if (staging) {
      await run(`DROP TABLE IF EXISTS ${qualified}`);
      originalDropped = true;
      await run(`ALTER TABLE ${writeQualified} RENAME TO ${quoteIdent(table, "table")}`);
    }
    report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
    return {
      provider: "databricks",
      mode: request.mode,
      target: label,
      rowsWritten: prepared.rows.length,
      batches,
      created: !appending,
      replaced: staging !== null,
    };
  } catch (cause) {
    if (created && !originalDropped) {
      await run(`DROP TABLE IF EXISTS ${writeQualified}`, false).catch(() => undefined);
    }
    if (originalDropped) {
      throw new ExportFailedError(
        `Dash saved the new rows in ${writeName}. The table ${table} was removed, and the rename failed.`,
      );
    }
    throw mapCause(cause, secrets);
  }
}

async function destinationColumns(
  run: (sql: string) => Promise<Record<string, unknown>[]>,
  catalog: string,
  schema: string,
  table: string,
): Promise<{ name: string; type: ExportValueType | null; nullable: boolean }[]> {
  const rows = await run(columnsSql(catalog, schema, table));
  return rows.map((row) => {
    const dataType = textCell(row, "data_type");
    const comment = textCell(row, "comment");
    return {
      name: textCell(row, "column_name"),
      type: readDestinationType(dataType, dataType, comment || null),
      nullable: ["YES", "TRUE", "Y"].includes(textCell(row, "is_nullable").toUpperCase()),
    };
  });
}

async function insertInOrder(
  run: (sql: string) => Promise<Record<string, unknown>[]>,
  statements: readonly SqlStatement[],
  total: number,
  options: ExportOptions,
  report: (phase: ExportProgress["phase"], rowsWritten: number, message: string) => void,
): Promise<number> {
  let written = 0;
  for (const statement of statements) {
    throwIfAborted(options.signal);
    await run(statement.sql);
    written += statement.rows;
    report("write", written, `Dash wrote ${written} of ${total} rows.`);
  }
  return statements.length;
}

function insertStatements(qualified: string, prepared: PreparedDataset, maxRows: number): SqlStatement[] {
  if (prepared.rows.length === 0) {
    return [];
  }
  const names = prepared.columns.map((column) => quoteIdent(column.name, "column")).join(", ");
  const header = `INSERT INTO ${qualified} (${names}) VALUES `;
  const statements: SqlStatement[] = [];
  let tuples: string[] = [];
  let chars = header.length;
  const flush = () => {
    if (tuples.length === 0) {
      return;
    }
    statements.push({ sql: header + tuples.join(", "), rows: tuples.length });
    tuples = [];
    chars = header.length;
  };
  for (const row of prepared.rows) {
    const next = `(${prepared.columns.map((column, index) => literal(column, row[index])).join(", ")})`;
    const nextChars = chars + next.length + 2;
    if (tuples.length >= maxRows || nextChars > MAX_SQL_CHARS) {
      flush();
    }
    if (header.length + next.length > MAX_SQL_CHARS) {
      throw new ExportSchemaError("One row is too large for a Databricks INSERT.");
    }
    tuples.push(next);
    chars += next.length + 2;
  }
  flush();
  return statements;
}

function createTableSql(qualified: string, columns: readonly PreparedColumn[]): string {
  const fields = columns.map((column) => {
    const nullSql = column.nullable ? "" : " NOT NULL";
    const comment = column.type === "json" ? " COMMENT 'dash:json'" : "";
    return `${quoteIdent(column.name, "column")} ${STORAGE[column.type]}${nullSql}${comment}`;
  });
  return `CREATE TABLE ${qualified} (${fields.join(", ")}) USING DELTA`;
}

function existsSql(catalog: string, schema: string, table: string): string {
  const from = `${qualify(catalog, "information_schema")}.${quoteIdent("tables", "table")}`;
  return `SELECT 1 AS ${quoteIdent("present", "column")} FROM ${from} WHERE ${quoteIdent("table_schema", "column")} = ${sqlString(schema)} AND ${quoteIdent("table_name", "column")} = ${sqlString(table)} LIMIT 1`;
}

function columnsSql(catalog: string, schema: string, table: string): string {
  const from = `${qualify(catalog, "information_schema")}.${quoteIdent("columns", "table")}`;
  const select = ["column_name", "data_type", "is_nullable", "comment"]
    .map((name) => `${quoteIdent(name, "column")} AS ${quoteIdent(name, "column")}`)
    .join(", ");
  return `SELECT ${select} FROM ${from} WHERE ${quoteIdent("table_schema", "column")} = ${sqlString(schema)} AND ${quoteIdent("table_name", "column")} = ${sqlString(table)} ORDER BY ${quoteIdent("ordinal_position", "column")}`;
}

function qualify(catalog: string, schema: string, table?: string): string {
  const base = `${quoteIdent(catalog, "catalog")}.${quoteIdent(schema, "schema")}`;
  if (!table) {
    return base;
  }
  return `${base}.${quoteIdent(table, "table")}`;
}

function literal(column: PreparedColumn, value: unknown): string {
  if (value === null || value === undefined) {
    return "NULL";
  }
  switch (column.type) {
    case "string":
      if (typeof value !== "string") {
        throw new ExportSchemaError(`Column ${column.name} is not text.`);
      }
      return sqlString(value);
    case "integer":
      return bigintLiteral(column.name, value);
    case "decimal":
      return decimalLiteral(column.name, value);
    case "boolean":
      if (typeof value !== "boolean") {
        throw new ExportSchemaError(`Column ${column.name} is not a boolean.`);
      }
      return value ? "TRUE" : "FALSE";
    case "date":
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new ExportSchemaError(`Column ${column.name} is not a date.`);
      }
      return `DATE '${value}'`;
    case "timestamp":
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
        throw new ExportSchemaError(`Column ${column.name} is not a timestamp.`);
      }
      return `TIMESTAMP_NTZ '${value.slice(0, 23).replace("T", " ")}'`;
    case "json": {
      const encoded = JSON.stringify(value);
      if (encoded === undefined) {
        throw new ExportSchemaError(`Column ${column.name} is not JSON.`);
      }
      return sqlString(encoded);
    }
  }
}

function bigintLiteral(column: string, value: unknown): string {
  const text = typeof value === "number" || typeof value === "string" ? String(value) : "";
  if (!/^-?\d+$/.test(text)) {
    throw new ExportSchemaError(`Column ${column} is not an integer.`);
  }
  const big = BigInt(text);
  if (big < BIGINT_MIN || big > BIGINT_MAX) {
    throw new ExportSchemaError(`Column ${column} is outside BIGINT.`);
  }
  return text;
}

function decimalLiteral(column: string, value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "string" && /^-?(?:\d+\.\d+|\d+)$/.test(value)) {
    return value;
  }
  throw new ExportSchemaError(`Column ${column} is not a decimal.`);
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function quoteIdent(name: string, label: string): string {
  const safe = assertName(name, label);
  return "`" + safe + "`";
}

function assertName(name: string, label: string): string {
  const safe = assertIdentifier(name, label);
  if (safe.length > MAX_IDENTIFIER) {
    throw new ExportSchemaError(`The ${label} name is too long.`);
  }
  return safe;
}

function assertWritableCatalog(name: string): void {
  if (BLOCKED_CATALOGS.has(name.trim().toUpperCase())) {
    throw new ExportSchemaError(`Dash cannot export into the ${name.trim().toUpperCase()} catalog.`);
  }
}

function assertWritableSchema(name: string): void {
  if (BLOCKED_SCHEMAS.has(name.trim().toUpperCase())) {
    throw new ExportSchemaError(`Dash cannot export into the ${name.trim().toUpperCase()} schema.`);
  }
}

function stagingName(): string {
  return `z${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
}

function batchRowCap(value: number | undefined): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) {
    return DEFAULT_BATCH_ROWS;
  }
  return Math.min(value, MAX_BATCH_ROWS);
}

function secretsOf(config: DatabricksConnectionConfig): string[] {
  return uniqueSecrets([config.token ?? "", config.connectionString ?? ""]);
}

function uniqueSecrets(values: readonly string[]): string[] {
  const secrets = values.filter((value) => value.length >= 4);
  return [...new Set(secrets)].sort((left, right) => right.length - left.length);
}

function cell(row: Record<string, unknown>, name: string): unknown {
  if (Object.hasOwn(row, name)) {
    return row[name];
  }
  const upper = name.toUpperCase();
  if (Object.hasOwn(row, upper)) {
    return row[upper];
  }
  return undefined;
}

function textCell(row: Record<string, unknown>, name: string): string {
  const value = cell(row, name);
  return value == null ? "" : String(value);
}

function mapCause(cause: unknown, secrets: readonly string[]): Error {
  if (isExportError(cause) || cause instanceof QueryValidationError) {
    return cause;
  }
  return asExportError(cause, secrets);
}
