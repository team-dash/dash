import type { SnowflakeConnectionConfig } from "@dash/core";
import { createSnowflakeHttpClient, toConnectionOptions, type SqlClient } from "@dash/adapter-snowflake";
import { SEED_NAME, SEED_VERSION } from "../company.ts";
import { sqlNamespace } from "../plan.ts";
import { type SeedColumn, type SeedDomain, type SeedDomainKey, type SeedRow, type SeedTable } from "../table.ts";
import {
  ForeignNamespaceError,
  MANIFEST,
  OWNER_NOTE,
  RowCountError,
  isNullable,
  manifestRow,
  throwIfAborted,
  type InspectResult,
  type SeedWriter,
  type TableResult,
  type WriteOptions,
} from "./types.ts";

/**
 * Each Fernway domain is a schema named `fernway_<domain>` in the saved database.
 * The Snowflake adapter lists table_schema and table_name. It queries schema.table.
 * Tables keep the Fernway names. The manifest table is `dash_seed_manifest`.
 * The SQL API has no PUT command. Each table loads with multi-row INSERT statements.
 * The writer does not create a warehouse. It does not change the warehouse size.
 */

/** Rows in one INSERT. A wider table uses a smaller batch. */
export const SNOWFLAKE_INSERT_ROW_CAP = 1_000;

/** Snowflake rejects a list with more expressions than this. */
export const SNOWFLAKE_MAX_EXPRESSIONS = 16_000;

/** Stay under the SQL API text limit of 1 MB. */
export const SNOWFLAKE_MAX_SQL_CHARS = 700_000;

/** Each HTTP call and each statement stop after two minutes. */
export const SNOWFLAKE_STATEMENT_TIMEOUT_MS = 120_000;

const OBJECT_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const BLOCKED_DATABASES = new Set(["SNOWFLAKE", "SNOWFLAKE_SAMPLE_DATA", "INFORMATION_SCHEMA"]);

const SESSION_SQL =
  "ALTER SESSION SET STATEMENT_TIMEOUT_IN_SECONDS = 120, LOCK_TIMEOUT = 30, ABORT_DETACHED_QUERY = TRUE, QUERY_TAG = 'dash-seed'";

interface Ownership extends InspectResult {
  /** Logical table names from the manifest. The writer drops only these. */
  tables: string[];
}

export interface SnowflakeInsert {
  sql: string;
  rows: number;
}

export function snowflakeObject(identifier: string): string {
  if (!OBJECT_NAME.test(identifier) || identifier.length > 255) {
    throw new Error(`Unsafe identifier: ${identifier}`);
  }
  return identifier;
}

/** Database name from the saved source. System databases are refused. */
export function snowflakeDatabaseName(name: string): string {
  const trimmed = name.trim();
  snowflakeObject(trimmed);
  const upper = trimmed.toUpperCase();
  if (BLOCKED_DATABASES.has(upper)) {
    throw new Error(`Refusing to write in the ${upper} database.`);
  }
  return trimmed;
}

/** Schema for one domain. The name is `fernway_<domain>`. */
export function snowflakeSchemaName(domain: SeedDomainKey): string {
  return assertFernwaySchema(sqlNamespace(domain));
}

export function assertFernwaySchema(name: string): string {
  const safe = snowflakeObject(name);
  if (!safe.toLowerCase().startsWith("fernway_")) {
    throw new Error(`Refusing to write in the ${safe} schema.`);
  }
  return safe;
}

/** Snowflake type for one seed column. Names stay unquoted, so IDENTIFIER resolves them. */
export function snowflakeSqlType(column: SeedColumn): string {
  switch (column.type) {
    case "string":
      return "VARCHAR";
    case "integer":
      return "NUMBER(10, 0)";
    case "decimal": {
      const scale = column.scale ?? 2;
      if (!Number.isInteger(scale) || scale < 0 || scale > 9) throw new Error(`Unsafe decimal scale: ${column.name}`);
      return `NUMBER(18, ${scale})`;
    }
    case "boolean":
      return "BOOLEAN";
    case "date":
      return "DATE";
    case "timestamp":
      return "TIMESTAMP_NTZ";
    case "json":
      return "VARIANT";
  }
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function commentClause(text: string): string {
  if (text.length === 0 || text.length > 2000) return "";
  return ` COMMENT ${sqlString(text)}`;
}

/** One SQL literal. NULL stays NULL. An empty string stays an empty string. */
export function snowflakeLiteral(column: SeedColumn, raw: unknown): string {
  if (raw === null || raw === undefined) return "NULL";
  switch (column.type) {
    case "string":
      if (typeof raw !== "string") throw new Error(`Unsafe string value: ${column.name}`);
      return sqlString(raw);
    case "integer":
    case "decimal":
      if (typeof raw !== "number" || !Number.isFinite(raw)) throw new Error(`Unsafe number value: ${column.name}`);
      return String(raw);
    case "boolean":
      if (typeof raw !== "boolean") throw new Error(`Unsafe boolean value: ${column.name}`);
      return raw ? "TRUE" : "FALSE";
    case "date":
      if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new Error(`Unsafe date value: ${column.name}`);
      return `DATE '${raw}'`;
    case "timestamp":
      if (!(raw instanceof Date) || Number.isNaN(raw.getTime())) throw new Error(`Unsafe timestamp value: ${column.name}`);
      return `TO_TIMESTAMP_NTZ('${raw.toISOString().slice(0, 23).replace("T", " ")}')`;
    case "json":
      return `PARSE_JSON(${sqlString(JSON.stringify(raw))})`;
  }
}

function qualified(database: string, schema: string, table: string): string {
  return `${snowflakeDatabaseName(database)}.${assertFernwaySchema(schema)}.${snowflakeObject(table)}`;
}

export function snowflakeCreateTableSql(database: string, schema: string, table: SeedTable): string {
  const columns = table.columns.map((column) => {
    const nullSql = isNullable(column) ? " NULL" : " NOT NULL";
    return `${snowflakeObject(column.name)} ${snowflakeSqlType(column)}${nullSql}${commentClause(column.description)}`;
  });
  if (table.primaryKey?.length) {
    columns.push(`PRIMARY KEY (${table.primaryKey.map((name) => snowflakeObject(name)).join(", ")})`);
  }
  const comment = table.description.length > 0 && table.description.length <= 2000 ? ` COMMENT = ${sqlString(table.description)}` : "";
  return `CREATE TABLE ${qualified(database, schema, table.name)} (${columns.join(", ")})${comment}`;
}

function tuple(table: SeedTable, row: SeedRow): string {
  return `(${table.columns.map((column) => snowflakeLiteral(column, row[column.name])).join(", ")})`;
}

/** One multi-row INSERT per batch. No statement inserts a single row unless the batch has one row. */
export function snowflakeInserts(database: string, schema: string, table: SeedTable): SnowflakeInsert[] {
  if (table.rows.length === 0) return [];
  const names = table.columns.map((column) => snowflakeObject(column.name)).join(", ");
  const header = `INSERT INTO ${qualified(database, schema, table.name)} (${names}) VALUES `;
  const statements: SnowflakeInsert[] = [];
  let tuples: string[] = [];
  let chars = header.length;
  const width = Math.max(1, table.columns.length);
  const flush = () => {
    if (tuples.length === 0) return;
    statements.push({ sql: header + tuples.join(", "), rows: tuples.length });
    tuples = [];
    chars = header.length;
  };
  for (const row of table.rows) {
    const next = tuple(table, row);
    const expressions = (tuples.length + 1) * width;
    const nextChars = chars + next.length + 2;
    if (tuples.length >= SNOWFLAKE_INSERT_ROW_CAP || expressions > SNOWFLAKE_MAX_EXPRESSIONS || nextChars > SNOWFLAKE_MAX_SQL_CHARS) {
      flush();
    }
    tuples.push(next);
    chars += next.length + 2;
  }
  flush();
  return statements;
}

function cell(row: Record<string, unknown> | undefined, name: string): unknown {
  if (!row) return undefined;
  const match = Object.keys(row).find((key) => key.toLowerCase() === name.toLowerCase());
  return match ? row[match] : undefined;
}

function tableList(raw: unknown): string[] {
  if (raw == null) return [];
  const text = typeof raw === "string" ? raw : JSON.stringify(raw);
  if (text.length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

function isMissingTable(error: unknown): boolean {
  return error instanceof Error && /does not exist|002003/i.test(error.message);
}

function scrub(error: unknown, secrets: readonly string[]): Error {
  const message = error instanceof Error ? error.message : "Snowflake seed failed";
  const ordered = [...new Set(secrets.filter((secret) => secret.length >= 3))].sort((left, right) => right.length - left.length);
  let text = message;
  for (const secret of ordered) text = text.split(secret).join("[redacted]");
  const next = new Error(text);
  next.name = error instanceof Error ? error.name : "Error";
  return next;
}

function isSeedError(error: unknown): boolean {
  return error instanceof ForeignNamespaceError || error instanceof RowCountError;
}

export class SnowflakeSeedWriter implements SeedWriter {
  readonly kind = "snowflake" as const;
  readonly #config: SnowflakeConnectionConfig;
  #client: SqlClient | undefined;
  #database = "";
  #secrets: string[] = [];
  #sessionReady = false;

  constructor(config: SnowflakeConnectionConfig) {
    this.#config = config;
  }

  namespace(domain: SeedDomainKey): string {
    return snowflakeSchemaName(domain);
  }

  async #connect(): Promise<SqlClient> {
    if (this.#client) return this.#client;
    const early = [this.#config.password ?? "", this.#config.connectionString ?? ""].filter((secret) => secret.length >= 3);
    let session: ReturnType<typeof toConnectionOptions>;
    try {
      session = toConnectionOptions(this.#config);
    } catch (error) {
      throw scrub(error, early);
    }
    this.#secrets = [session.password ?? "", this.#config.connectionString ?? ""].filter((secret) => secret.length >= 3);
    if (!session.password) throw new Error("Snowflake password is required.");
    if (!session.warehouse) throw new Error("Snowflake warehouse is required.");
    if (!session.database) throw new Error("Snowflake database is required.");
    this.#database = snowflakeDatabaseName(session.database);
    this.#client = createSnowflakeHttpClient({
      account: session.account,
      username: session.username,
      password: session.password,
      warehouse: session.warehouse,
      database: session.database,
      schema: session.schema,
      role: session.role,
      timeoutMs: SNOWFLAKE_STATEMENT_TIMEOUT_MS,
    });
    return this.#client;
  }

  async #run(sql: string): Promise<Record<string, unknown>[]> {
    const client = await this.#connect();
    try {
      if (!this.#sessionReady) {
        await client.query(SESSION_SQL);
        this.#sessionReady = true;
      }
      const result = await client.query(sql);
      return result.rows;
    } catch (error) {
      if (isSeedError(error)) throw error;
      throw scrub(error, this.#secrets);
    }
  }

  async #listTables(schema: string): Promise<string[]> {
    await this.#connect();
    const database = this.#database;
    const rows = await this.#run(
      `SELECT table_name AS table_name FROM ${database}.information_schema.tables WHERE table_schema = ${sqlString(assertFernwaySchema(schema).toUpperCase())} AND table_type = 'BASE TABLE'`,
    );
    return rows.map((row) => String(cell(row, "table_name") ?? "")).filter((name) => name.length > 0);
  }

  async #ownership(domain: SeedDomainKey, names: readonly string[]): Promise<Ownership> {
    const schema = snowflakeSchemaName(domain);
    const present = await this.#listTables(schema);
    const presentUpper = new Set(present.map((name) => name.toUpperCase()));
    if (!presentUpper.has(MANIFEST.toUpperCase())) {
      if (present.length === 0) return { state: "absent", conflicts: [], tables: [] };
      const conflicts = names.filter((name) => presentUpper.has(name.toUpperCase())).map((name) => `${schema}.${name}`);
      return { state: "foreign", conflicts: conflicts.length > 0 ? conflicts : [schema], tables: [] };
    }
    let row: Record<string, unknown> | undefined;
    try {
      const rows = await this.#run(`SELECT seed, tables FROM ${qualified(this.#database, schema, MANIFEST)} LIMIT 1`);
      row = rows[0];
    } catch (error) {
      if (!isMissingTable(error)) throw error;
    }
    const seed = row ? String(cell(row, "seed") ?? "") : "";
    if (row && seed !== SEED_NAME) return { state: "foreign", conflicts: [`${schema}.${MANIFEST}`], tables: [] };
    const tables = tableList(cell(row, "tables"));
    const owned = new Set(tables);
    const conflicts = names
      .filter((name) => presentUpper.has(name.toUpperCase()) && !owned.has(name))
      .map((name) => `${schema}.${name}`);
    if (conflicts.length > 0) return { state: "foreign", conflicts, tables };
    return { state: "owned", conflicts: [], tables };
  }

  async inspect(domain: Pick<SeedDomain, "key" | "tables">): Promise<InspectResult> {
    const { state, conflicts } = await this.#ownership(domain.key, domain.tables.map((table) => table.name));
    return { state, conflicts };
  }

  async #createManifest(schema: string): Promise<void> {
    const columns = [
      "seed VARCHAR NOT NULL",
      "version NUMBER(10, 0) NOT NULL",
      "domain VARCHAR NOT NULL",
      "tables VARCHAR NOT NULL",
      "size VARCHAR NOT NULL",
      "as_of DATE NOT NULL",
      "written_at TIMESTAMP_NTZ NOT NULL",
    ];
    await this.#run(`CREATE TABLE ${qualified(this.#database, schema, MANIFEST)} (${columns.join(", ")}) COMMENT = ${sqlString(OWNER_NOTE)}`);
  }

  async #writeManifest(domain: SeedDomain, options: WriteOptions): Promise<void> {
    const schema = snowflakeSchemaName(domain.key);
    const target = qualified(this.#database, schema, MANIFEST);
    const manifest = manifestRow(domain, options, SEED_VERSION, SEED_NAME);
    const written = manifest.written_at.toISOString().slice(0, 23).replace("T", " ");
    await this.#run(`DELETE FROM ${target}`);
    await this.#run(
      `INSERT INTO ${target} (seed, version, domain, tables, size, as_of, written_at) VALUES (${sqlString(manifest.seed)}, ${manifest.version}, ${sqlString(manifest.domain)}, ${sqlString(JSON.stringify(manifest.tables))}, ${sqlString(manifest.size)}, DATE '${manifest.as_of}', TO_TIMESTAMP_NTZ('${written}'))`,
    );
  }

  async #dropTable(schema: string, table: string): Promise<void> {
    await this.#run(`DROP TABLE IF EXISTS ${qualified(this.#database, schema, table)}`);
  }

  async replace(domain: SeedDomain, options: WriteOptions): Promise<TableResult[]> {
    throwIfAborted(options.signal);
    const schema = snowflakeSchemaName(domain.key);
    const state = await this.#ownership(domain.key, domain.tables.map((table) => table.name));
    if (state.state === "foreign") throw new ForeignNamespaceError(`Schema ${schema}`, state.conflicts);
    if (state.state === "owned") {
      for (const name of state.tables) await this.#dropTable(schema, name);
    } else {
      await this.#run(
        `CREATE SCHEMA IF NOT EXISTS ${snowflakeDatabaseName(this.#database)}.${schema} COMMENT = ${sqlString(OWNER_NOTE)}`,
      );
      await this.#createManifest(schema);
    }
    // The manifest is written before the load. A failed load can then run again.
    await this.#writeManifest(domain, options);
    const results: TableResult[] = [];
    for (const table of domain.tables) {
      throwIfAborted(options.signal);
      await this.#run(snowflakeCreateTableSql(this.#database, schema, table));
      for (const batch of snowflakeInserts(this.#database, schema, table)) {
        throwIfAborted(options.signal);
        await this.#run(batch.sql);
        options.onBatch?.(batch.rows);
      }
      const count = await this.#run(`SELECT COUNT(*) AS n FROM ${qualified(this.#database, schema, table.name)}`);
      const actual = Number(cell(count[0], "n"));
      if (actual !== table.rows.length) throw new RowCountError(`${schema}.${table.name}`, table.rows.length, actual);
      results.push({ table: table.name, rows: actual });
      options.onTable?.(table.name, actual);
    }
    return results;
  }

  async remove(domain: SeedDomainKey): Promise<boolean> {
    const schema = snowflakeSchemaName(domain);
    const state = await this.#ownership(domain, []);
    if (state.state === "absent") return false;
    if (state.state === "foreign") throw new ForeignNamespaceError(`Schema ${schema}`, state.conflicts);
    for (const name of state.tables) await this.#dropTable(schema, name);
    await this.#dropTable(schema, MANIFEST);
    const left = await this.#listTables(schema);
    if (left.length === 0) {
      await this.#run(`DROP SCHEMA IF EXISTS ${snowflakeDatabaseName(this.#database)}.${schema}`);
    }
    return true;
  }

  async close(): Promise<void> {
    const client = this.#client;
    this.#client = undefined;
    this.#sessionReady = false;
    if (!client) return;
    await client.end();
  }
}
