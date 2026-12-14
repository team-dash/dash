import { cassandraSession } from "@dash/adapter-cassandra";
import {
  assertIdentifier,
  type CassandraConnectionConfig,
  type ExportProgress,
  type ExportResult,
  type ExportValueType,
} from "@dash/core";
import { Client, types, type ClientOptions } from "cassandra-driver";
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
 * Cassandra export writes one table in the saved keyspace.
 * The first column that does not accept null is the partition key.
 * A later row with the same key replaces the earlier row.
 * Replace writes a new table, drops the old table, and copies the rows.
 * Cassandra cannot rename a table.
 * The writer does not change a system keyspace.
 */

const DEFAULT_BATCH_ROWS = 500;
const MAX_BATCH_ROWS = 500;
const MAX_KEYSPACE = 48;
const MAX_TABLE = 48;
const MAX_COLUMN = 128;

const INT64_MIN = -9223372036854775808n;
const INT64_MAX = 9223372036854775807n;

const STORAGE: Record<ExportValueType, string> = {
  string: "text",
  integer: "bigint",
  decimal: "decimal",
  boolean: "boolean",
  date: "date",
  timestamp: "timestamp",
  json: "text",
};

interface BoundQuery {
  query: string;
  params: unknown[];
}

interface CassandraHandle {
  client: Client;
  keyspace?: string;
  secrets: string[];
  execute(cql: string, params: unknown[], prepare: boolean): Promise<types.ResultSet>;
  batch(queries: BoundQuery[]): Promise<void>;
}

export function openCassandraExporter(config: CassandraConnectionConfig): DatasetExporter {
  const secrets = uniqueSecrets([config.password ?? "", config.connectionString ?? ""]);
  let session: ReturnType<typeof cassandraSession>;
  try {
    session = cassandraSession(config);
  } catch (cause) {
    throw asExportError(cause, secrets);
  }
  if (session.keyspace && isSystemKeyspace(session.keyspace)) {
    throw new ExportSchemaError("Dash cannot export into a system keyspace.");
  }
  const client = new Client(clientOptions(session));
  const handle: CassandraHandle = {
    client,
    ...(session.keyspace ? { keyspace: session.keyspace } : {}),
    secrets,
    execute(cql, params, prepare) {
      return client.execute(cql, params, { prepare, isIdempotent: prepare });
    },
    async batch(queries) {
      if (queries.length === 0) {
        return;
      }
      await client.batch(queries, { prepare: true, logged: false, isIdempotent: true });
    },
  };
  return {
    kind: "cassandra",
    exportDataset: (request, options) => exportCassandra(handle, request, options ?? {}),
    close: () => client.shutdown(),
  };
}

function clientOptions(session: ReturnType<typeof cassandraSession>): ClientOptions {
  const options: ClientOptions = {
    contactPoints: session.contactPoints,
    localDataCenter: session.localDataCenter,
    protocolOptions: { port: session.port },
    socketOptions: { connectTimeout: 10_000, readTimeout: 120_000 },
    queryOptions: { prepare: false, isIdempotent: false },
  };
  if (session.keyspace) {
    options.keyspace = session.keyspace;
  }
  if (session.user) {
    options.credentials = { username: session.user, password: session.password ?? "" };
  }
  if (session.ssl) {
    options.sslOptions = { rejectUnauthorized: true };
  }
  return options;
}

async function exportCassandra(
  handle: CassandraHandle,
  request: ExportRequest,
  options: ExportOptions,
): Promise<ExportResult> {
  const prepared = prepareDataset(request.dataset);
  const keyspace = assertKeyspace(request.target.namespace ?? handle.keyspace ?? "");
  const table = assertTable(request.target.name);
  prepared.columns.forEach((column, index) => {
    assertColumn(column.name);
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
  const partition = partitionColumn(prepared.columns);
  const partitionIndex = prepared.columns.indexOf(partition);
  assertUniqueKeys(partition, prepared.rows, partitionIndex);
  const label = targetLabel({ name: table, namespace: keyspace });
  const report = (phase: ExportProgress["phase"], rowsWritten: number, message: string) => {
    options.onProgress?.({ phase, rowsWritten, rowsTotal: prepared.rows.length, message });
  };
  throwIfAborted(options.signal);
  report("inspect", 0, "Dash checks the destination.");

  try {
    await ensureKeyspace(handle, keyspace, options.signal);
  } catch (cause) {
    throw mapCause(cause, handle.secrets);
  }

  let exists = false;
  try {
    exists = await tableExists(handle, keyspace, table);
  } catch (cause) {
    throw mapCause(cause, handle.secrets);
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
      actual = await destinationColumns(handle, keyspace, table);
    } catch (cause) {
      throw mapCause(cause, handle.secrets);
    }
    const mismatch = columnMismatch(prepared.columns, actual, { stringAcceptsJson: true });
    if (mismatch) {
      throw new ExportSchemaError(mismatch);
    }
  }

  const appending = request.mode === "append" && exists;
  const replacing = request.mode === "replace" && exists;
  const staging = replacing ? stagingName() : null;
  const writeName = staging ?? table;
  report(
    "prepare",
    0,
    appending ? "Dash appends the rows." : replacing ? "Dash replaces the table." : "Dash creates the table.",
  );

  let created = false;
  let originalDropped = false;
  let copied = false;
  try {
    if (!appending) {
      await execute(handle, createTableCql(keyspace, writeName, prepared.columns, partition.name), [], false);
      created = true;
    }
    const batches = await insertRows(handle, keyspace, writeName, prepared, options, report);
    if (staging) {
      await execute(handle, `DROP TABLE IF EXISTS ${qualify(keyspace, table)}`, [], false);
      originalDropped = true;
      await execute(handle, createTableCql(keyspace, table, prepared.columns, partition.name), [], false);
      await insertRows(handle, keyspace, table, prepared, options, () => undefined);
      copied = true;
      await execute(handle, `DROP TABLE IF EXISTS ${qualify(keyspace, staging)}`, [], false);
    }
    report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
    return {
      provider: "cassandra",
      mode: request.mode,
      target: label,
      rowsWritten: prepared.rows.length,
      batches,
      created: !appending,
      replaced: staging !== null,
    };
  } catch (cause) {
    if (created && !originalDropped && !copied) {
      await execute(handle, `DROP TABLE IF EXISTS ${qualify(keyspace, writeName)}`, [], false).catch(() => undefined);
    }
    if (originalDropped && !copied && staging) {
      throw new ExportFailedError(
        `Dash saved the new rows in ${staging}. The table ${table} was removed, and the copy failed.`,
      );
    }
    throw mapCause(cause, handle.secrets);
  }
}

/** The same rule as the Cassandra adapter. */
function isSystemKeyspace(name: string): boolean {
  const keyspace = name.toLowerCase();
  return keyspace === "system" || keyspace.startsWith("system_");
}

async function ensureKeyspace(handle: CassandraHandle, keyspace: string, signal: AbortSignal | undefined): Promise<void> {
  throwIfAborted(signal);
  const current = await replicationOf(handle, keyspace);
  if (current) {
    return;
  }
  if (!handle.keyspace) {
    throw new ExportSchemaError("Create the Cassandra keyspace before the export.");
  }
  const template = await replicationOf(handle, handle.keyspace);
  if (!template) {
    throw new ExportSchemaError("Create the Cassandra keyspace before the export.");
  }
  await execute(
    handle,
    `CREATE KEYSPACE IF NOT EXISTS ${quoteIdent(keyspace)} WITH replication = ${cqlMap(template)}`,
    [],
    false,
  );
}

async function replicationOf(handle: CassandraHandle, keyspace: string): Promise<Array<[string, string]> | null> {
  const result = await execute(
    handle,
    "SELECT replication FROM system_schema.keyspaces WHERE keyspace_name = ?",
    [keyspace],
    true,
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return replicationEntries(row.get("replication"));
}

function replicationEntries(value: unknown): Array<[string, string]> {
  if (value instanceof Map) {
    return [...value.entries()].map(([key, entry]) => [String(key), String(entry)]);
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, String(entry)]);
  }
  return [];
}

function cqlMap(entries: Array<[string, string]>): string {
  if (entries.length === 0) {
    throw new ExportSchemaError("Dash cannot copy the Cassandra replication map.");
  }
  const parts = entries.map(([key, value]) => {
    if (!/^[A-Za-z0-9_-]+$/.test(key) || !/^[A-Za-z0-9_.-]+$/.test(value)) {
      throw new ExportSchemaError("Dash cannot copy the Cassandra replication map.");
    }
    return `'${key}': '${value}'`;
  });
  return `{${parts.join(", ")}}`;
}

async function tableExists(handle: CassandraHandle, keyspace: string, table: string): Promise<boolean> {
  const result = await execute(
    handle,
    "SELECT table_name FROM system_schema.tables WHERE keyspace_name = ? AND table_name = ?",
    [keyspace, table],
    true,
  );
  return result.rows.length > 0;
}

async function destinationColumns(handle: CassandraHandle, keyspace: string, table: string) {
  const result = await execute(
    handle,
    "SELECT column_name, type, kind FROM system_schema.columns WHERE keyspace_name = ? AND table_name = ?",
    [keyspace, table],
    true,
  );
  return result.rows.map((row) => {
    const dataType = String(row.get("type") ?? "");
    const kind = String(row.get("kind") ?? "");
    return {
      name: String(row.get("column_name") ?? ""),
      type: readDestinationType(dataType, dataType, null),
      nullable: kind !== "partition_key" && kind !== "clustering",
    };
  });
}

async function insertRows(
  handle: CassandraHandle,
  keyspace: string,
  table: string,
  prepared: PreparedDataset,
  options: ExportOptions,
  report: (phase: ExportProgress["phase"], rowsWritten: number, message: string) => void,
): Promise<number> {
  const size = batchRowCap(options.batchRows);
  if (prepared.rows.length === 0) {
    return 0;
  }
  const cql = insertCql(keyspace, table, prepared.columns);
  let written = 0;
  let batches = 0;
  for (let offset = 0; offset < prepared.rows.length; offset += size) {
    throwIfAborted(options.signal);
    const slice = prepared.rows.slice(offset, offset + size);
    await handle.batch(
      slice.map((row) => ({
        query: cql,
        params: prepared.columns.map((column, index) => bindValue(column, row[index])),
      })),
    );
    written += slice.length;
    batches += 1;
    report("write", written, `Dash wrote ${written} of ${prepared.rows.length} rows.`);
  }
  return batches;
}

function createTableCql(
  keyspace: string,
  table: string,
  columns: readonly PreparedColumn[],
  partition: string,
): string {
  const fields = columns.map((column) => `${quoteIdent(column.name)} ${STORAGE[column.type]}`);
  return `CREATE TABLE ${qualify(keyspace, table)} (${fields.join(", ")}, PRIMARY KEY (${quoteIdent(partition)}))`;
}

function insertCql(keyspace: string, table: string, columns: readonly PreparedColumn[]): string {
  const names = columns.map((column) => quoteIdent(column.name)).join(", ");
  const marks = columns.map(() => "?").join(", ");
  return `INSERT INTO ${qualify(keyspace, table)} (${names}) VALUES (${marks})`;
}

function bindValue(column: PreparedColumn, value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  switch (column.type) {
    case "string":
      return value;
    case "integer":
      return types.Long.fromString(assertInt64(column.name, value));
    case "decimal":
      return types.BigDecimal.fromString(String(value));
    case "boolean":
      return value;
    case "date":
      return types.LocalDate.fromString(String(value));
    case "timestamp":
      return new Date(String(value));
    case "json": {
      const encoded = JSON.stringify(value);
      if (encoded === undefined) {
        throw new ExportSchemaError(`Column ${column.name} is not JSON.`);
      }
      return encoded;
    }
  }
}

function partitionColumn(columns: readonly PreparedColumn[]): PreparedColumn {
  const column = columns.find((entry) => !entry.nullable);
  if (!column) {
    throw new ExportSchemaError(
      "Cassandra needs one column that does not accept null. That column is the partition key.",
    );
  }
  return column;
}

function assertUniqueKeys(column: PreparedColumn, rows: readonly unknown[][], index: number): void {
  const seen = new Set<string>();
  for (const row of rows) {
    const key = column.type === "json" ? JSON.stringify(row[index]) : String(row[index]);
    if (seen.has(key)) {
      throw new ExportSchemaError(`Two rows use the same Cassandra key in column ${column.name}.`);
    }
    seen.add(key);
  }
}

function qualify(keyspace: string, table: string): string {
  return `${quoteIdent(keyspace)}.${quoteIdent(table)}`;
}

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function assertKeyspace(name: string): string {
  if (!name) {
    throw new ExportSchemaError("Set a Cassandra keyspace for the export.");
  }
  const safe = assertLimit(name, "keyspace", MAX_KEYSPACE);
  if (isSystemKeyspace(safe)) {
    throw new ExportSchemaError("Dash cannot export into a system keyspace.");
  }
  return safe;
}

function assertTable(name: string): string {
  return assertLimit(name, "table", MAX_TABLE);
}

function assertColumn(name: string): string {
  return assertLimit(name, "column", MAX_COLUMN);
}

function assertLimit(name: string, label: string, max: number): string {
  const safe = assertIdentifier(name, label);
  if (safe.length > max) {
    throw new ExportSchemaError(`The ${label} name is too long.`);
  }
  return safe;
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

async function execute(
  handle: CassandraHandle,
  cql: string,
  params: unknown[],
  prepare: boolean,
): Promise<types.ResultSet> {
  return handle.execute(cql, params, prepare);
}

function uniqueSecrets(values: readonly string[]): string[] {
  const secrets = values.filter((value) => value.length >= 4);
  return [...new Set(secrets)].sort((left, right) => right.length - left.length);
}

function mapCause(cause: unknown, secrets: readonly string[]): Error {
  if (isExportError(cause) || (cause instanceof Error && cause.name === "QueryValidationError")) {
    return cause;
  }
  return asExportError(cause, secrets);
}
