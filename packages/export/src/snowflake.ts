import {
  createSnowflakeHttpClient,
  toConnectionOptions,
  type SqlClient,
} from "@dash/adapter-snowflake";
import {
  QueryValidationError,
  assertIdentifier,
  type ExportProgress,
  type ExportResult,
  type ExportValueType,
  type SnowflakeConnectionConfig,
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
  type PreparedColumn,
  type PreparedDataset,
} from "./values.ts";

/**
 * Snowflake export writes one table in the saved database.
 * The SQL API has no file upload. Each batch is an INSERT statement.
 * Replace loads a new table, drops the old table, and then renames the new table.
 * The writer does not create a warehouse. The writer does not change the warehouse size.
 */

/** Rows in one INSERT when the caller does not set a batch size. */
const DEFAULT_BATCH_ROWS = 500;

/** The caller cannot ask for a larger batch than this. */
const MAX_BATCH_ROWS = 1_000;

/** Snowflake rejects a list with more expressions than this. */
const MAX_EXPRESSIONS = 16_000;

/** Stay under the SQL API text limit of 1 MB. */
const MAX_SQL_CHARS = 700_000;

/** Each HTTP call stops after two minutes. */
const STATEMENT_TIMEOUT_MS = 120_000;

const MAX_IDENTIFIER = 255;

const BLOCKED_DATABASES = new Set(["SNOWFLAKE", "SNOWFLAKE_SAMPLE_DATA", "INFORMATION_SCHEMA"]);

const SESSION_SQL =
  "ALTER SESSION SET STATEMENT_TIMEOUT_IN_SECONDS = 120, LOCK_TIMEOUT = 30, ABORT_DETACHED_QUERY = TRUE, QUERY_TAG = 'dash-export'";

const STORAGE: Record<ExportValueType, string> = {
  string: "VARCHAR",
  integer: "NUMBER(38, 0)",
  decimal: "NUMBER(38, 9)",
  boolean: "BOOLEAN",
  date: "DATE",
  timestamp: "TIMESTAMP_NTZ",
  json: "VARIANT",
};

interface SqlStatement {
  sql: string;
  rows: number;
}

interface SnowflakeSession {
  client: SqlClient;
  secrets: string[];
  run(sql: string): Promise<Record<string, unknown>[]>;
  close(): Promise<void>;
}

export function openSnowflakeExporter(config: SnowflakeConnectionConfig): DatasetExporter {
  const session = openSession(config);
  return {
    kind: "snowflake",
    exportDataset: (request, options) => exportSnowflake(session, request, options ?? {}),
    close: () => session.close(),
  };
}

function openSession(config: SnowflakeConnectionConfig): SnowflakeSession {
  const early = secretsOf(config);
  let parsed: ReturnType<typeof toConnectionOptions>;
  try {
    parsed = toConnectionOptions(config);
  } catch (cause) {
    throw asExportError(cause, early);
  }
  const secrets = uniqueSecrets([...early, parsed.password ?? ""]);
  if (!parsed.password?.trim()) {
    throw new ExportSchemaError("Set a Snowflake password for the export.");
  }
  if (!parsed.warehouse?.trim()) {
    throw new ExportSchemaError("Set a Snowflake warehouse for the export.");
  }
  if (!parsed.database?.trim()) {
    throw new ExportSchemaError("Set a Snowflake database for the export.");
  }
  if (BLOCKED_DATABASES.has(parsed.database.trim().toUpperCase())) {
    throw new ExportSchemaError(`Dash cannot export into the ${parsed.database.trim().toUpperCase()} database.`);
  }
  if (parsed.schema) {
    assertWritableSchema(parsed.schema);
  }
  const client = createSnowflakeHttpClient({
    account: parsed.account,
    username: parsed.username,
    password: parsed.password,
    warehouse: parsed.warehouse,
    database: parsed.database,
    ...(parsed.schema ? { schema: parsed.schema } : {}),
    ...(parsed.role ? { role: parsed.role } : {}),
    timeoutMs: STATEMENT_TIMEOUT_MS,
  });
  let ready = false;
  return {
    client,
    secrets,
    async run(sql) {
      try {
        if (!ready) {
          await client.query(SESSION_SQL);
          ready = true;
        }
        const result = await client.query(sql);
        return result.rows;
      } catch (cause) {
        throw mapCause(cause, secrets);
      }
    },
    async close() {
      ready = false;
      await client.end();
    },
  };
}

async function exportSnowflake(
  session: SnowflakeSession,
  request: ExportRequest,
  options: ExportOptions,
): Promise<ExportResult> {
  const prepared = prepareDataset(request.dataset);
  const namespace = request.target.namespace;
  if (namespace) {
    assertWritableSchema(namespace);
    assertName(namespace, "schema");
  }
  const table = assertName(request.target.name, "table");
  for (const column of prepared.columns) {
    assertName(column.name, "column");
  }
  const label = targetLabel({ name: table, ...(namespace ? { namespace } : {}) });
  const report = (phase: ExportProgress["phase"], rowsWritten: number, message: string) => {
    options.onProgress?.({ phase, rowsWritten, rowsTotal: prepared.rows.length, message });
  };
  throwIfAborted(options.signal);
  report("inspect", 0, "Dash checks the destination.");

  let exists = false;
  try {
    const found = await session.run(existsSql(namespace, table));
    exists = found.length > 0;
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
    const actual = await destinationColumns(session, namespace, table);
    const mismatch = columnMismatch(prepared.columns, actual);
    if (mismatch) {
      throw new ExportSchemaError(mismatch);
    }
  }

  const appending = request.mode === "append" && exists;
  const replacing = request.mode === "replace" && exists;
  const staging = replacing ? stagingName() : null;
  const writeName = staging ?? table;
  const qualified = qualify(namespace, table);
  const writeQualified = qualify(namespace, writeName);
  const statements = insertStatements(writeQualified, prepared, batchRowCap(options.batchRows));
  report(
    "prepare",
    0,
    appending ? "Dash appends the rows." : replacing ? "Dash replaces the table." : "Dash creates the table.",
  );

  let created = false;
  let originalDropped = false;
  try {
    if (namespace && !appending) {
      await session.run(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(namespace, "schema")}`);
    }
    if (!appending) {
      await session.run(createTableSql(writeQualified, prepared.columns));
      created = true;
    }
    const batches = await insertStatementsInOrder(session, statements, prepared.rows.length, options, report);
    if (staging) {
      await session.run(`DROP TABLE IF EXISTS ${qualified}`);
      originalDropped = true;
      await session.run(`ALTER TABLE ${writeQualified} RENAME TO ${quoteIdent(table, "table")}`);
    }
    report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
    return {
      provider: "snowflake",
      mode: request.mode,
      target: label,
      rowsWritten: prepared.rows.length,
      batches,
      created: !appending,
      replaced: staging !== null,
    };
  } catch (cause) {
    if (created && !originalDropped) {
      await session.run(`DROP TABLE IF EXISTS ${writeQualified}`).catch(() => undefined);
    }
    if (originalDropped) {
      throw new ExportFailedError(
        `Dash saved the new rows in ${writeName}. The table ${table} was removed, and the rename failed.`,
      );
    }
    throw mapCause(cause, session.secrets);
  }
}

async function destinationColumns(
  session: SnowflakeSession,
  namespace: string | undefined,
  table: string,
): Promise<{ name: string; type: ExportValueType | null; nullable: boolean }[]> {
  const rows = await session.run(
    `SELECT "COLUMN_NAME" AS "column_name", "DATA_TYPE" AS "data_type", "NUMERIC_SCALE" AS "numeric_scale", "IS_NULLABLE" AS "is_nullable", "COMMENT" AS "comment" FROM information_schema.columns WHERE table_catalog = CURRENT_DATABASE() AND ${schemaPredicate(namespace)} AND table_name = ${sqlString(table)} ORDER BY "ORDINAL_POSITION"`,
  );
  return rows.map((row) => ({
    name: textCell(row, "column_name"),
    type: snowflakeColumnType(textCell(row, "data_type"), cell(row, "numeric_scale"), cell(row, "comment")),
    nullable: textCell(row, "is_nullable").toUpperCase() === "YES",
  }));
}

async function insertStatementsInOrder(
  session: SnowflakeSession,
  statements: readonly SqlStatement[],
  total: number,
  options: ExportOptions,
  report: (phase: ExportProgress["phase"], rowsWritten: number, message: string) => void,
): Promise<number> {
  if (statements.length === 0) {
    return 0;
  }
  await session.run("BEGIN TRANSACTION");
  let written = 0;
  try {
    for (const statement of statements) {
      throwIfAborted(options.signal);
      await session.run(statement.sql);
      written += statement.rows;
      report("write", written, `Dash wrote ${written} of ${total} rows.`);
    }
    await session.run("COMMIT");
    return statements.length;
  } catch (cause) {
    await session.run("ROLLBACK").catch(() => undefined);
    throw cause;
  }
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
  const width = prepared.columns.length;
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
    const expressions = (tuples.length + 1) * width;
    const nextChars = chars + next.length + 2;
    if (tuples.length >= maxRows || expressions > MAX_EXPRESSIONS || nextChars > MAX_SQL_CHARS) {
      flush();
    }
    if (header.length + next.length > MAX_SQL_CHARS) {
      throw new ExportSchemaError("One row is too large for a Snowflake INSERT.");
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
    return `${quoteIdent(column.name, "column")} ${STORAGE[column.type]}${nullSql}`;
  });
  return `CREATE TABLE ${qualified} (${fields.join(", ")})`;
}

function existsSql(namespace: string | undefined, table: string): string {
  return `SELECT 1 AS "present" FROM information_schema.tables WHERE table_catalog = CURRENT_DATABASE() AND ${schemaPredicate(namespace)} AND table_name = ${sqlString(table)} LIMIT 1`;
}

function schemaPredicate(namespace: string | undefined): string {
  if (!namespace) {
    return "table_schema = CURRENT_SCHEMA()";
  }
  return `table_schema = ${sqlString(namespace)}`;
}

function qualify(namespace: string | undefined, table: string): string {
  const name = quoteIdent(table, "table");
  if (!namespace) {
    return name;
  }
  return `${quoteIdent(namespace, "schema")}.${name}`;
}

function literal(column: PreparedColumn, value: unknown): string {
  if (value === null) {
    return "NULL";
  }
  switch (column.type) {
    case "string":
      if (typeof value !== "string") {
        throw new ExportSchemaError(`Column ${column.name} is not text.`);
      }
      return sqlString(value);
    case "integer":
    case "decimal":
      return numericLiteral(column.name, value);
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
      return `TO_TIMESTAMP_NTZ('${value.slice(0, 23).replace("T", " ")}')`;
    case "json": {
      const encoded = JSON.stringify(value);
      if (encoded === undefined) {
        throw new ExportSchemaError(`Column ${column.name} is not JSON.`);
      }
      return `PARSE_JSON(${sqlString(encoded)})`;
    }
  }
}

function numericLiteral(column: string, value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "string" && /^-?(?:\d+\.\d+|\d+)$/.test(value)) {
    return value;
  }
  throw new ExportSchemaError(`Column ${column} is not a number.`);
}

function snowflakeColumnType(dataType: string, scale: unknown, comment: unknown): ExportValueType | null {
  if (comment === "dash:json") {
    return "json";
  }
  switch (dataType.trim().toUpperCase()) {
    case "TEXT":
    case "VARCHAR":
    case "STRING":
    case "CHAR":
    case "CHARACTER":
      return "string";
    case "INT":
    case "INTEGER":
    case "BIGINT":
    case "SMALLINT":
    case "TINYINT":
    case "BYTEINT":
      return "integer";
    case "NUMBER":
    case "DECIMAL":
    case "NUMERIC": {
      const parsed = numericScale(scale);
      if (parsed === 0) {
        return "integer";
      }
      if (parsed !== null) {
        return "decimal";
      }
      return null;
    }
    case "FLOAT":
    case "FLOAT4":
    case "FLOAT8":
    case "DOUBLE":
    case "DOUBLE PRECISION":
    case "REAL":
      return "decimal";
    case "BOOLEAN":
      return "boolean";
    case "DATE":
      return "date";
    case "TIMESTAMP":
    case "TIMESTAMP_NTZ":
    case "TIMESTAMP_LTZ":
    case "TIMESTAMP_TZ":
    case "DATETIME":
      return "timestamp";
    case "VARIANT":
    case "OBJECT":
    case "ARRAY":
      return "json";
    default:
      return null;
  }
}

function numericScale(scale: unknown): number | null {
  if (typeof scale === "number" && Number.isFinite(scale)) {
    return scale;
  }
  if (typeof scale === "string" && scale.trim() !== "") {
    const parsed = Number(scale);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function quoteIdent(name: string, label: string): string {
  const safe = assertName(name, label);
  return `"${safe.replaceAll('"', '""')}"`;
}

function assertName(name: string, label: string): string {
  const safe = assertIdentifier(name, label);
  if (safe.length > MAX_IDENTIFIER) {
    throw new ExportSchemaError(`The ${label} name is too long.`);
  }
  return safe;
}

function assertWritableSchema(name: string): void {
  if (name.trim().toUpperCase() === "INFORMATION_SCHEMA") {
    throw new ExportSchemaError("Dash cannot export into INFORMATION_SCHEMA.");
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

function secretsOf(config: SnowflakeConnectionConfig): string[] {
  return uniqueSecrets([config.password ?? "", config.connectionString ?? ""]);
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
