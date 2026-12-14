import type { MysqlConnectionConfig } from "@dash/core";
import { mysqlPoolConfig } from "@dash/adapter-mysql";
import { createPool, type RowDataPacket } from "mysql2/promise";
import { SEED_NAME, SEED_VERSION } from "../company.ts";
import { sqlNamespace } from "../plan.ts";
import { IDENTIFIER, type SeedColumn, type SeedDomain, type SeedDomainKey, type SeedTable } from "../table.ts";
import {
  ForeignNamespaceError,
  MANIFEST,
  OWNER_NOTE,
  RowCountError,
  isNullable,
  manifestRow,
  throwIfAborted,
  type InspectResult,
  type SeedRemoveOptions,
  type SeedWriter,
  type TableResult,
  type WriteOptions,
} from "./types.ts";

/** Rows in one multi-row INSERT. MySQL sends the batch in one round trip. */
export const MYSQL_INSERT_BATCH = 400;

/** Placeholders in one statement stay under the server limit. */
const MAX_PLACEHOLDERS = 60_000;

/** A key or an index cannot use a longer VARCHAR. utf8mb4 needs 4 bytes. */
const VARCHAR_INDEX_MAX = 768;

/** A longer value that is not a key uses TEXT, so the row stays small. */
const VARCHAR_INLINE_MAX = 512;

const IDENT_MAX = 64;

/** Schemas the writer must not change. HeatWave often connects through `mysql`. */
export const MYSQL_SYSTEM_SCHEMAS = ["mysql", "sys", "information_schema", "performance_schema"] as const;

export function isMysqlSystemSchema(name: string): boolean {
  return (MYSQL_SYSTEM_SCHEMAS as readonly string[]).includes(name.toLowerCase());
}

export function quoteMysqlIdent(identifier: string): string {
  if (!IDENTIFIER.test(identifier) || identifier.length > IDENT_MAX) {
    throw new Error(`Unsafe identifier: ${identifier}`);
  }
  return `\`${identifier}\``;
}

/** Database for one domain. The name is `fernway_<domain>`. */
export function mysqlDatabaseName(domain: SeedDomainKey): string {
  const name = sqlNamespace(domain);
  if (!name.startsWith("fernway_") || isMysqlSystemSchema(name)) {
    throw new Error(`Refusing to write in the ${name} database.`);
  }
  quoteMysqlIdent(name);
  return name;
}

export type MysqlStringKind = "varchar" | "text";

/** MySQL type for one seed column. */
export function mysqlSqlType(column: SeedColumn, stringKind: MysqlStringKind = "varchar", varcharLength = 255): string {
  switch (column.type) {
    case "string":
      if (stringKind === "text") return "TEXT";
      if (!Number.isInteger(varcharLength) || varcharLength < 1 || varcharLength > VARCHAR_INDEX_MAX) {
        throw new Error(`Unsafe string length: ${column.name}`);
      }
      return `VARCHAR(${varcharLength})`;
    case "integer":
      return "INT";
    case "decimal": {
      const scale = column.scale ?? 2;
      if (!Number.isInteger(scale) || scale < 0 || scale > 9) throw new Error(`Unsafe decimal scale: ${column.name}`);
      return `DECIMAL(18, ${scale})`;
    }
    case "boolean":
      return "TINYINT(1)";
    case "date":
      return "DATE";
    case "timestamp":
      return "DATETIME(3)";
    case "json":
      return "JSON";
  }
}

interface StringPlan {
  kind: MysqlStringKind;
  length: number;
}

interface Ownership extends InspectResult {
  /** Logical table names from the manifest. The writer drops only these. */
  tables: string[];
}

interface SqlConnection {
  query(sql: string, values?: unknown[]): Promise<[unknown, unknown]>;
  release(): void;
}

interface SqlPool {
  getConnection(): Promise<SqlConnection>;
  end(): Promise<void>;
}

function literal(text: string): string {
  return `'${text.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
}

function commentSql(text: string): string {
  if (text.length === 0 || text.length > 1024) return "";
  return ` COMMENT ${literal(text)}`;
}

function qualified(database: string, table: string): string {
  if (isMysqlSystemSchema(database) || !database.startsWith("fernway_")) {
    throw new Error(`Refusing to write in the ${database} database.`);
  }
  return `${quoteMysqlIdent(database)}.${quoteMysqlIdent(table)}`;
}

function cell(row: Record<string, unknown> | undefined, name: string): unknown {
  if (!row) return undefined;
  if (Object.prototype.hasOwnProperty.call(row, name)) return row[name];
  const match = Object.keys(row).find((key) => key.toLowerCase() === name.toLowerCase());
  return match ? row[match] : undefined;
}

function tableList(raw: unknown): string[] {
  const parsed = typeof raw === "string" ? parseJson(raw) : raw;
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === "string");
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function isMissingTable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const errno = "errno" in error && typeof error.errno === "number" ? error.errno : 0;
  const code = "code" in error && typeof error.code === "string" ? error.code : "";
  if (errno === 1146 || code === "ER_NO_SUCH_TABLE") return true;
  return error instanceof Error && error.message.includes("ER_NO_SUCH_TABLE");
}

function scrub(error: unknown, secrets: readonly string[]): Error {
  const message = error instanceof Error ? error.message : "MySQL seed failed";
  const ordered = [...new Set(secrets.filter((secret) => secret.length >= 3))].sort((left, right) => right.length - left.length);
  let text = message;
  for (const secret of ordered) text = text.split(secret).join("[redacted]");
  const next = new Error(text);
  next.name = error instanceof Error ? error.name : "Error";
  return next;
}

function stringPlans(domain: SeedDomain): Map<string, StringPlan> {
  const plans = new Map<string, StringPlan>();
  for (const table of domain.tables) {
    for (const column of table.columns) {
      if (column.type !== "string") continue;
      let max = 0;
      for (const row of table.rows) {
        const value = row[column.name];
        if (typeof value === "string" && value.length > max) max = value.length;
      }
      const keyed =
        (table.primaryKey ?? []).includes(column.name) ||
        (table.indexes ?? []).some((columns) => columns.includes(column.name));
      const length = Math.max(1, max);
      if (keyed && length > VARCHAR_INDEX_MAX) {
        throw new Error(`${domain.key}.${table.name}.${column.name} is longer than ${VARCHAR_INDEX_MAX} characters`);
      }
      if (!keyed && length > VARCHAR_INLINE_MAX) {
        plans.set(`${table.name}.${column.name}`, { kind: "text", length });
        continue;
      }
      plans.set(`${table.name}.${column.name}`, { kind: "varchar", length });
    }
  }
  return plans;
}

function bindValue(column: SeedColumn, raw: unknown): string | number | null {
  if (raw === null || raw === undefined) return null;
  switch (column.type) {
    case "string":
      if (typeof raw !== "string") throw new Error(`Unsafe string value: ${column.name}`);
      return raw;
    case "integer":
    case "decimal":
      if (typeof raw !== "number" || !Number.isFinite(raw)) throw new Error(`Unsafe number value: ${column.name}`);
      return raw;
    case "boolean":
      if (typeof raw !== "boolean") throw new Error(`Unsafe boolean value: ${column.name}`);
      return raw ? 1 : 0;
    case "date":
      if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new Error(`Unsafe date value: ${column.name}`);
      return raw;
    case "timestamp":
      if (!(raw instanceof Date) || Number.isNaN(raw.getTime())) throw new Error(`Unsafe timestamp value: ${column.name}`);
      return raw.toISOString().slice(0, 23).replace("T", " ");
    case "json":
      return JSON.stringify(raw);
  }
}

function asRows(value: unknown): RowDataPacket[] {
  return Array.isArray(value) ? (value as RowDataPacket[]) : [];
}

/**
 * Writes each Fernway domain into its own database `fernway_<domain>`.
 * The manifest table `dash_seed_manifest` is in that database.
 * The writer does not create tables in mysql, sys, information_schema, or performance_schema.
 */
export class MysqlSeedWriter implements SeedWriter {
  readonly kind = "mysql" as const;
  readonly #pool: SqlPool;
  readonly #secrets: string[];

  constructor(config: MysqlConnectionConfig) {
    this.#secrets = [config.password ?? "", config.sslCa ?? "", config.connectionString ?? ""].filter((secret) => secret.length >= 3);
    const options = { ...mysqlPoolConfig(config) };
    if (typeof options.database === "string" && isMysqlSystemSchema(options.database)) {
      delete options.database;
    }
    this.#pool = createPool({ ...options, connectionLimit: 2, multipleStatements: false });
  }

  namespace(domain: SeedDomainKey): string {
    return mysqlDatabaseName(domain);
  }

  async #connection(): Promise<SqlConnection> {
    let connection: SqlConnection | undefined;
    try {
      connection = await this.#pool.getConnection();
      await this.#query(connection, "SET time_zone = '+00:00'");
      return connection;
    } catch (error) {
      connection?.release();
      throw scrub(error, this.#secrets);
    }
  }

  async #query(connection: SqlConnection, sql: string, values?: unknown[]): Promise<RowDataPacket[]> {
    try {
      const [rows] = await connection.query(sql, values);
      return asRows(rows);
    } catch (error) {
      if (error instanceof ForeignNamespaceError || error instanceof RowCountError) throw error;
      throw scrub(error, this.#secrets);
    }
  }

  async #lock(connection: SqlConnection, database: string): Promise<void> {
    const rows = await this.#query(connection, "SELECT GET_LOCK(?, 30) AS locked", [`dash-seed:${database}`]);
    if (Number(cell(rows[0], "locked")) !== 1) {
      throw new Error(`Another seed holds the ${database} database.`);
    }
  }

  async #unlock(connection: SqlConnection, database: string): Promise<void> {
    await this.#query(connection, "SELECT RELEASE_LOCK(?) AS released", [`dash-seed:${database}`]).catch(() => undefined);
  }

  async #schemaExists(connection: SqlConnection, database: string): Promise<boolean> {
    const rows = await this.#query(connection, "SELECT SCHEMA_NAME AS schema_name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?", [
      database,
    ]);
    return rows.length > 0;
  }

  async #listTables(connection: SqlConnection, database: string): Promise<string[]> {
    const rows = await this.#query(
      connection,
      "SELECT TABLE_NAME AS table_name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'",
      [database],
    );
    return rows.map((row) => String(cell(row, "table_name") ?? "")).filter((name) => name.length > 0);
  }

  async #ownership(connection: SqlConnection, domain: SeedDomainKey, names: readonly string[]): Promise<Ownership> {
    const database = mysqlDatabaseName(domain);
    if (!(await this.#schemaExists(connection, database))) return { state: "absent", conflicts: [], tables: [] };
    const present = await this.#listTables(connection, database);
    if (!present.includes(MANIFEST)) {
      if (present.length === 0) return { state: "absent", conflicts: [], tables: [] };
      const conflicts = names.filter((name) => present.includes(name)).map((name) => `${database}.${name}`);
      return { state: "foreign", conflicts: conflicts.length > 0 ? conflicts : [database], tables: [] };
    }
    let row: Record<string, unknown> | undefined;
    try {
      const rows = await this.#query(connection, `SELECT seed, tables FROM ${qualified(database, MANIFEST)} LIMIT 1`);
      row = rows[0];
    } catch (error) {
      if (!isMissingTable(error)) throw error;
    }
    const seed = row ? String(cell(row, "seed") ?? "") : "";
    if (!row || seed !== SEED_NAME) return { state: "foreign", conflicts: [`${database}.${MANIFEST}`], tables: [] };
    const tables = tableList(cell(row, "tables"));
    const conflicts = names.filter((name) => present.includes(name) && !tables.includes(name)).map((name) => `${database}.${name}`);
    if (conflicts.length > 0) return { state: "foreign", conflicts, tables };
    return { state: "owned", conflicts: [], tables };
  }

  async inspect(domain: Pick<SeedDomain, "key" | "tables">): Promise<InspectResult> {
    const connection = await this.#connection();
    try {
      const { state, conflicts } = await this.#ownership(connection, domain.key, domain.tables.map((table) => table.name));
      return { state, conflicts };
    } finally {
      connection.release();
    }
  }

  async #createManifest(connection: SqlConnection, database: string): Promise<void> {
    const columns = [
      `${quoteMysqlIdent("seed")} VARCHAR(64) NOT NULL`,
      `${quoteMysqlIdent("version")} INT NOT NULL`,
      `${quoteMysqlIdent("domain")} VARCHAR(32) NOT NULL`,
      `${quoteMysqlIdent("tables")} JSON NOT NULL`,
      `${quoteMysqlIdent("size")} VARCHAR(32) NOT NULL`,
      `${quoteMysqlIdent("as_of")} DATE NOT NULL`,
      `${quoteMysqlIdent("written_at")} DATETIME(3) NOT NULL`,
    ];
    await this.#query(
      connection,
      `CREATE TABLE ${qualified(database, MANIFEST)} (${columns.join(", ")})${commentSql(OWNER_NOTE)}`,
    );
  }

  async #writeManifest(connection: SqlConnection, domain: SeedDomain, options: WriteOptions): Promise<void> {
    const database = mysqlDatabaseName(domain.key);
    const manifest = manifestRow(domain, options, SEED_VERSION, SEED_NAME);
    const target = qualified(database, MANIFEST);
    await this.#query(connection, `DELETE FROM ${target}`);
    await this.#query(
      connection,
      `INSERT INTO ${target} (${quoteMysqlIdent("seed")}, ${quoteMysqlIdent("version")}, ${quoteMysqlIdent("domain")}, ${quoteMysqlIdent("tables")}, ${quoteMysqlIdent("size")}, ${quoteMysqlIdent("as_of")}, ${quoteMysqlIdent("written_at")}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        manifest.seed,
        manifest.version,
        manifest.domain,
        JSON.stringify(manifest.tables),
        manifest.size,
        manifest.as_of,
        manifest.written_at.toISOString().slice(0, 23).replace("T", " "),
      ],
    );
  }

  async #createTable(connection: SqlConnection, database: string, table: SeedTable, plans: Map<string, StringPlan>): Promise<void> {
    const columns = table.columns.map((column) => {
      const plan = plans.get(`${table.name}.${column.name}`);
      const type = mysqlSqlType(column, plan?.kind ?? "varchar", plan?.length ?? 255);
      const nullSql = isNullable(column) ? " NULL" : " NOT NULL";
      return `${quoteMysqlIdent(column.name)} ${type}${nullSql}${commentSql(column.description)}`;
    });
    if (table.primaryKey?.length) {
      columns.push(`PRIMARY KEY (${table.primaryKey.map((name) => quoteMysqlIdent(name)).join(", ")})`);
    }
    for (const [index, columnsOfIndex] of (table.indexes ?? []).entries()) {
      const indexName = `${table.name}_idx_${index + 1}`;
      quoteMysqlIdent(indexName);
      columns.push(`INDEX ${quoteMysqlIdent(indexName)} (${columnsOfIndex.map((name) => quoteMysqlIdent(name)).join(", ")})`);
    }
    await this.#query(
      connection,
      `CREATE TABLE ${qualified(database, table.name)} (${columns.join(", ")})${commentSql(table.description)}`,
    );
  }

  async #insertRows(
    connection: SqlConnection,
    database: string,
    table: SeedTable,
    signal: AbortSignal | undefined,
    onBatch?: (rows: number) => void,
  ): Promise<void> {
    if (table.rows.length === 0) return;
    const names = table.columns.map((column) => quoteMysqlIdent(column.name)).join(", ");
    const width = table.columns.length;
    const batch = Math.max(1, Math.min(MYSQL_INSERT_BATCH, Math.floor(MAX_PLACEHOLDERS / Math.max(1, width))));
    const target = qualified(database, table.name);
    for (let start = 0; start < table.rows.length; start += batch) {
      throwIfAborted(signal);
      const slice = table.rows.slice(start, start + batch);
      const values: Array<string | number | null> = [];
      const tuples = slice.map((row) => {
        const slots = table.columns.map((column) => {
          values.push(bindValue(column, row[column.name]));
          return "?";
        });
        return `(${slots.join(", ")})`;
      });
      await this.#query(connection, `INSERT INTO ${target} (${names}) VALUES ${tuples.join(", ")}`, values);
      onBatch?.(slice.length);
    }
  }

  async #count(connection: SqlConnection, database: string, table: string): Promise<number> {
    const rows = await this.#query(connection, `SELECT COUNT(*) AS n FROM ${qualified(database, table)}`);
    return Number(cell(rows[0], "n"));
  }

  async #dropTable(connection: SqlConnection, database: string, table: string): Promise<void> {
    await this.#query(connection, `DROP TABLE IF EXISTS ${qualified(database, table)}`);
  }

  async replace(domain: SeedDomain, options: WriteOptions): Promise<TableResult[]> {
    const plans = stringPlans(domain);
    const database = mysqlDatabaseName(domain.key);
    const connection = await this.#connection();
    try {
      await this.#lock(connection, database);
      const state = await this.#ownership(connection, domain.key, domain.tables.map((table) => table.name));
      if (state.state === "foreign") throw new ForeignNamespaceError(`Database ${database}`, state.conflicts);
      if (state.state === "owned") {
        for (const name of state.tables) await this.#dropTable(connection, database, name);
      } else {
        await this.#query(
          connection,
          `CREATE DATABASE IF NOT EXISTS ${quoteMysqlIdent(database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`,
        );
        await this.#createManifest(connection, database);
      }
      // The manifest is written before the load. A failed load can then run again.
      await this.#writeManifest(connection, domain, options);
      const results: TableResult[] = [];
      for (const table of domain.tables) {
        throwIfAborted(options.signal);
        await this.#createTable(connection, database, table, plans);
        await this.#insertRows(connection, database, table, options.signal, options.onBatch);
        const actual = await this.#count(connection, database, table.name);
        if (actual !== table.rows.length) throw new RowCountError(`${database}.${table.name}`, table.rows.length, actual);
        results.push({ table: table.name, rows: actual });
        options.onTable?.(table.name, actual);
      }
      return results;
    } finally {
      await this.#unlock(connection, database);
      connection.release();
    }
  }

  async remove(domain: SeedDomainKey, options?: SeedRemoveOptions): Promise<boolean> {
    const database = mysqlDatabaseName(domain);
    const connection = await this.#connection();
    try {
      await this.#lock(connection, database);
      const state = await this.#ownership(connection, domain, []);
      if (state.state === "absent") return false;
      if (state.state === "foreign") throw new ForeignNamespaceError(`Database ${database}`, state.conflicts);
      for (const name of state.tables) await this.#dropTable(connection, database, name);
      await this.#dropTable(connection, database, MANIFEST);
      const left = await this.#query(connection, "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?", [database]);
      if (Number(cell(left[0], "n")) === 0) {
        await this.#query(connection, `DROP DATABASE IF EXISTS ${quoteMysqlIdent(database)}`);
      } else if (options?.retainOwnership) {
        await this.#writeEmptyManifest(connection, database, domain);
      }
      return true;
    } finally {
      await this.#unlock(connection, database);
      connection.release();
    }
  }

  /** Write a marker that lists no tables. User tables stay in the database. */
  async #writeEmptyManifest(connection: SqlConnection, database: string, domain: SeedDomainKey): Promise<void> {
    await this.#createManifest(connection, database);
    const target = qualified(database, MANIFEST);
    const written = new Date().toISOString().slice(0, 23).replace("T", " ");
    await this.#query(
      connection,
      `INSERT INTO ${target} (${quoteMysqlIdent("seed")}, ${quoteMysqlIdent("version")}, ${quoteMysqlIdent("domain")}, ${quoteMysqlIdent("tables")}, ${quoteMysqlIdent("size")}, ${quoteMysqlIdent("as_of")}, ${quoteMysqlIdent("written_at")}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [SEED_NAME, SEED_VERSION, domain, "[]", "", "1970-01-01", written],
    );
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }
}
