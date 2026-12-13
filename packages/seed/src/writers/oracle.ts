import type { OracleConnectionConfig } from "@dash/core";
import { oracleDriverConfig, oracleSession } from "@dash/adapter-oracle";
import oracledb from "oracledb";
import { SEED_NAME, SEED_VERSION } from "../company.ts";
import { sqlNamespace } from "../plan.ts";
import {
  IDENTIFIER,
  type SeedColumn,
  type SeedDomain,
  type SeedDomainKey,
  type SeedRow,
  type SeedTable,
} from "../table.ts";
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

/** Rows in one executeMany call. Oracle sends the batch in one round trip. */
export const ORACLE_INSERT_BATCH = 400;

const IDENT_MAX = 128;
const VARCHAR_MAX = 4000;
/** Oracle Database 23ai is 23.0.0.0.0. BOOLEAN exists from that release. */
const ORACLE_23 = 2300000000;
const TIMESTAMP_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.FF3"Z"';

const LIST_TABLES = "SELECT table_name FROM user_tables WHERE table_name LIKE :prefix ESCAPE '\\'";

interface SeedConnection {
  readonly oracleServerVersion: number;
  execute(
    sql: string,
    bindsOrOptions?: Record<string, string | number | null> | oracledb.ExecuteOptions,
    options?: oracledb.ExecuteOptions,
  ): Promise<{ rows?: Array<Record<string, unknown>> | undefined }>;
  executeMany(
    sql: string,
    binds: Array<Record<string, string | number | boolean | null>>,
    options?: oracledb.ExecuteManyOptions,
  ): Promise<unknown>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  close(): Promise<void>;
}

interface Ownership extends InspectResult {
  /** Logical table names from the manifest. The writer drops only these. */
  tables: string[];
}

export function quoteOracleIdent(identifier: string): string {
  if (!IDENTIFIER.test(identifier) || identifier.length > IDENT_MAX) {
    throw new Error(`Unsafe identifier: ${identifier}`);
  }
  // The adapter quotes the uppercase form. An unquoted Oracle name is uppercase.
  return `"${identifier.toUpperCase()}"`;
}

/** Physical table in the connected schema. Dash queries this name with no schema. */
export function oraclePhysicalName(domain: SeedDomainKey, table: string): string {
  if (!IDENTIFIER.test(table)) throw new Error(`Unsafe identifier: ${table}`);
  const name = `${sqlNamespace(domain)}_${table}`;
  if (!IDENTIFIER.test(name) || name.length > IDENT_MAX || !name.startsWith(`${sqlNamespace(domain)}_`)) {
    throw new Error(`Unsafe identifier: ${name}`);
  }
  return name;
}

function manifestPhysical(domain: SeedDomainKey): string {
  return oraclePhysicalName(domain, MANIFEST);
}

function likePrefix(domain: SeedDomainKey): string {
  return `FERNWAY\\_${domain.toUpperCase()}\\_%`;
}

function literal(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

function cell(row: Record<string, unknown> | undefined, name: string): unknown {
  if (!row) return undefined;
  if (Object.prototype.hasOwnProperty.call(row, name)) return row[name];
  const upper = name.toUpperCase();
  if (Object.prototype.hasOwnProperty.call(row, upper)) return row[upper];
  const match = Object.keys(row).find((key) => key.toLowerCase() === name.toLowerCase());
  return match ? row[match] : undefined;
}

function isMissingTable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("errorNum" in error && error.errorNum === 942) return true;
  return error instanceof Error && error.message.includes("ORA-00942");
}

function tableList(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

function scrub(error: unknown, secrets: readonly string[]): Error {
  const message = error instanceof Error ? error.message : "Oracle seed failed";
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

type StringKind = "varchar" | "clob";

function stringKinds(domain: SeedDomain): Map<string, StringKind> {
  const kinds = new Map<string, StringKind>();
  for (const table of domain.tables) {
    for (const column of table.columns) {
      if (column.type !== "string") continue;
      let max = 0;
      for (const row of table.rows) {
        const value = row[column.name];
        if (value === "") {
          throw new Error(`${domain.key}.${table.name}.${column.name} is an empty string. Oracle stores that value as null.`);
        }
        if (typeof value === "string" && value.length > max) max = value.length;
      }
      const keyed =
        (table.primaryKey ?? []).includes(column.name) ||
        (table.indexes ?? []).some((columns) => columns.includes(column.name));
      if (max > VARCHAR_MAX && keyed) {
        throw new Error(`${domain.key}.${table.name}.${column.name} is longer than ${VARCHAR_MAX} characters`);
      }
      kinds.set(`${table.name}.${column.name}`, max > VARCHAR_MAX ? "clob" : "varchar");
    }
  }
  return kinds;
}

/** Oracle type for one seed column. `booleanNative` is true on Oracle 23ai. */
export function oracleSqlType(column: SeedColumn, booleanNative: boolean, stringKind: StringKind = "varchar"): string {
  switch (column.type) {
    case "string":
      return stringKind === "clob" ? "CLOB" : "VARCHAR2(4000 CHAR)";
    case "integer":
      return "NUMBER(10)";
    case "decimal": {
      const scale = column.scale ?? 2;
      if (!Number.isInteger(scale) || scale < 0 || scale > 9) throw new Error(`Unsafe decimal scale: ${column.name}`);
      return `NUMBER(18, ${scale})`;
    }
    case "boolean":
      return booleanNative ? "BOOLEAN" : "NUMBER(1)";
    case "date":
      return "DATE";
    case "timestamp":
      return "TIMESTAMP WITH TIME ZONE";
    case "json":
      return "CLOB";
  }
}

function bindValue(column: SeedColumn, raw: unknown, booleanNative: boolean): string | number | boolean | null {
  if (raw === null || raw === undefined) return null;
  switch (column.type) {
    case "string":
      if (typeof raw !== "string") throw new Error(`Unsafe string value: ${column.name}`);
      if (raw.length === 0) throw new Error(`${column.name} is an empty string. Oracle stores that value as null.`);
      return raw;
    case "integer":
    case "decimal":
      if (typeof raw !== "number" || !Number.isFinite(raw)) throw new Error(`Unsafe number value: ${column.name}`);
      return raw;
    case "boolean":
      if (typeof raw !== "boolean") throw new Error(`Unsafe boolean value: ${column.name}`);
      return booleanNative ? raw : raw ? 1 : 0;
    case "date":
      if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new Error(`Unsafe date value: ${column.name}`);
      return raw;
    case "timestamp":
      if (!(raw instanceof Date) || Number.isNaN(raw.getTime())) throw new Error(`Unsafe timestamp value: ${column.name}`);
      return raw.toISOString();
    case "json":
      return JSON.stringify(raw);
  }
}

function bindSql(column: SeedColumn): string {
  const name = `:b_${column.name}`;
  switch (column.type) {
    case "date":
      return `TO_DATE(${name}, :b_${column.name}_fmt)`;
    case "timestamp":
      // The format is a bind. A colon in the SQL text would be a bind name.
      return `TO_TIMESTAMP_TZ(${name}, :b_${column.name}_fmt)`;
    default:
      return name;
  }
}

function maxBytes(table: SeedTable, column: SeedColumn, booleanNative: boolean): number {
  let max = 1;
  for (const row of table.rows) {
    const value = bindValue(column, row[column.name], booleanNative);
    if (typeof value === "string") {
      const size = Buffer.byteLength(value);
      if (size > max) max = size;
    }
  }
  return max;
}

function bindDefinition(table: SeedTable, column: SeedColumn, booleanNative: boolean, stringKind: StringKind): oracledb.BindDefinition {
  switch (column.type) {
    case "string":
      if (stringKind === "clob") return { type: oracledb.DB_TYPE_CLOB };
      return { type: oracledb.DB_TYPE_VARCHAR, maxSize: maxBytes(table, column, booleanNative) };
    case "integer":
    case "decimal":
      return { type: oracledb.DB_TYPE_NUMBER };
    case "boolean":
      return { type: booleanNative ? oracledb.DB_TYPE_BOOLEAN : oracledb.DB_TYPE_NUMBER };
    case "date":
    case "timestamp":
      return { type: oracledb.DB_TYPE_VARCHAR, maxSize: maxBytes(table, column, booleanNative) };
    case "json":
      return { type: oracledb.DB_TYPE_CLOB };
  }
}

function queryOptions(): oracledb.ExecuteOptions {
  return {
    outFormat: oracledb.OUT_FORMAT_OBJECT,
    fetchTypeHandler(metaData) {
      if (metaData.dbType === oracledb.DB_TYPE_CLOB || metaData.dbType === oracledb.DB_TYPE_NCLOB) {
        return { type: oracledb.DB_TYPE_VARCHAR };
      }
      return undefined;
    },
  };
}

async function execute(
  connection: SeedConnection,
  secrets: readonly string[],
  sql: string,
  binds?: Record<string, string | number | null>,
): Promise<{ rows?: Array<Record<string, unknown>> | undefined }> {
  try {
    // The second argument is always the bind list. An empty object means no binds.
    return await connection.execute(sql, binds ?? {}, queryOptions());
  } catch (error) {
    if (isSeedError(error)) throw error;
    throw scrub(error, secrets);
  }
}

export class OracleSeedWriter implements SeedWriter {
  readonly kind = "oracle" as const;
  readonly #config: OracleConnectionConfig;
  #conn: SeedConnection | undefined;
  #secrets: string[] = [];
  #booleanNative = false;

  constructor(config: OracleConnectionConfig) {
    this.#config = config;
  }

  namespace(domain: SeedDomainKey): string {
    return sqlNamespace(domain);
  }

  async #connect(): Promise<SeedConnection> {
    if (this.#conn) return this.#conn;
    this.#secrets = [this.#config.password ?? "", this.#config.walletPassword ?? "", this.#config.walletPem ?? ""].filter(
      (secret) => secret.length >= 3,
    );
    let session: ReturnType<typeof oracleSession>;
    try {
      session = oracleSession(this.#config);
    } catch (error) {
      throw scrub(error, this.#secrets);
    }
    if (session.password.length >= 3) this.#secrets.push(session.password);
    if (session.walletPassword && session.walletPassword.length >= 3) this.#secrets.push(session.walletPassword);
    if (session.walletPem && session.walletPem.length >= 3) this.#secrets.push(session.walletPem);
    const driver = oracleDriverConfig(session);
    try {
      const connection = await oracledb.getConnection({
        user: driver.user,
        password: driver.password,
        connectString: driver.connectString,
        connectTimeout: 60,
        ...(driver.walletContent ? { walletContent: driver.walletContent } : {}),
        ...(driver.walletPassword ? { walletPassword: driver.walletPassword } : {}),
      });
      connection.callTimeout = 120_000;
      this.#booleanNative = connection.oracleServerVersion >= ORACLE_23;
      await connection.execute("ALTER SESSION SET TIME_ZONE = 'UTC'");
      this.#conn = connection as SeedConnection;
      return this.#conn;
    } catch (error) {
      throw scrub(error, this.#secrets);
    }
  }

  async #listTables(domain: SeedDomainKey): Promise<string[]> {
    const connection = await this.#connect();
    const result = await execute(connection, this.#secrets, LIST_TABLES, { prefix: likePrefix(domain) });
    return (result.rows ?? []).map((row) => String(cell(row, "table_name") ?? "")).filter((name) => name.length > 0);
  }

  async #ownership(domain: SeedDomainKey, names: readonly string[]): Promise<Ownership> {
    const present = await this.#listTables(domain);
    const manifest = manifestPhysical(domain).toUpperCase();
    const hasManifest = present.includes(manifest);
    if (!hasManifest) {
      const conflicts = names
        .filter((name) => present.includes(oraclePhysicalName(domain, name).toUpperCase()))
        .map((name) => oraclePhysicalName(domain, name));
      if (conflicts.length > 0) return { state: "foreign", conflicts, tables: [] };
      return { state: "absent", conflicts: [], tables: [] };
    }
    const connection = await this.#connect();
    let row: Record<string, unknown> | undefined;
    try {
      const result = await execute(
        connection,
        this.#secrets,
        `SELECT seed, tables FROM ${quoteOracleIdent(manifestPhysical(domain))} WHERE ROWNUM = 1`,
      );
      row = result.rows?.[0];
    } catch (error) {
      if (!isMissingTable(error)) throw error;
    }
    const seed = row ? String(cell(row, "seed") ?? "") : "";
    if (row && seed !== SEED_NAME) {
      return { state: "foreign", conflicts: [manifestPhysical(domain)], tables: [] };
    }
    const tables = tableList(cell(row, "tables"));
    const conflicts = names
      .filter((name) => present.includes(oraclePhysicalName(domain, name).toUpperCase()) && !tables.includes(name))
      .map((name) => oraclePhysicalName(domain, name));
    if (conflicts.length > 0) return { state: "foreign", conflicts, tables };
    return { state: "owned", conflicts: [], tables };
  }

  async inspect(domain: Pick<SeedDomain, "key" | "tables">): Promise<InspectResult> {
    const { state, conflicts } = await this.#ownership(domain.key, domain.tables.map((table) => table.name));
    return { state, conflicts };
  }

  async #dropTable(name: string): Promise<void> {
    const connection = await this.#connect();
    try {
      await execute(connection, this.#secrets, `DROP TABLE ${quoteOracleIdent(name)} PURGE`);
    } catch (error) {
      if (!isMissingTable(error)) throw error;
    }
  }

  async #createTable(table: SeedTable, physical: string, kinds: Map<string, StringKind>): Promise<void> {
    const connection = await this.#connect();
    const columns = table.columns.map((column) => {
      const kind = kinds.get(`${table.name}.${column.name}`) ?? "varchar";
      const nullSql = isNullable(column) ? "" : " NOT NULL";
      return `${quoteOracleIdent(column.name)} ${oracleSqlType(column, this.#booleanNative, kind)}${nullSql}`;
    });
    await execute(connection, this.#secrets, `CREATE TABLE ${quoteOracleIdent(physical)} (${columns.join(", ")})`);
    if (table.description.length > 0 && table.description.length <= 2000) {
      await execute(connection, this.#secrets, `COMMENT ON TABLE ${quoteOracleIdent(physical)} IS ${literal(table.description)}`);
    }
    if (table.primaryKey?.length) {
      const keys = table.primaryKey.map((name) => quoteOracleIdent(name)).join(", ");
      await execute(connection, this.#secrets, `ALTER TABLE ${quoteOracleIdent(physical)} ADD PRIMARY KEY (${keys})`);
    }
    for (const [index, columnsOfIndex] of (table.indexes ?? []).entries()) {
      const indexName = `${physical}_idx_${index + 1}`;
      if (!IDENTIFIER.test(indexName) || indexName.length > IDENT_MAX) throw new Error(`Unsafe identifier: ${indexName}`);
      const keys = columnsOfIndex.map((name) => quoteOracleIdent(name)).join(", ");
      await execute(
        connection,
        this.#secrets,
        `CREATE INDEX ${quoteOracleIdent(indexName)} ON ${quoteOracleIdent(physical)} (${keys})`,
      );
    }
  }

  async #insertRows(
    table: SeedTable,
    physical: string,
    kinds: Map<string, StringKind>,
    signal: AbortSignal | undefined,
    onBatch?: (rows: number) => void,
  ): Promise<void> {
    if (table.rows.length === 0) return;
    const connection = await this.#connect();
    const names = table.columns.map((column) => quoteOracleIdent(column.name)).join(", ");
    const values = table.columns.map((column) => bindSql(column)).join(", ");
    const sql = `INSERT INTO ${quoteOracleIdent(physical)} (${names}) VALUES (${values})`;
    const bindDefs: Record<string, oracledb.BindDefinition> = {};
    for (const column of table.columns) {
      const kind = kinds.get(`${table.name}.${column.name}`) ?? "varchar";
      bindDefs[`b_${column.name}`] = bindDefinition(table, column, this.#booleanNative, kind);
      if (column.type === "date" || column.type === "timestamp") {
        bindDefs[`b_${column.name}_fmt`] = { type: oracledb.DB_TYPE_VARCHAR, maxSize: 64 };
      }
    }
    for (let start = 0; start < table.rows.length; start += ORACLE_INSERT_BATCH) {
      throwIfAborted(signal);
      const slice = table.rows.slice(start, start + ORACLE_INSERT_BATCH);
      const binds = slice.map((row) => this.#bindRow(table, row));
      try {
        await connection.executeMany(sql, binds, { autoCommit: false, bindDefs });
        onBatch?.(slice.length);
      } catch (error) {
        throw scrub(error, this.#secrets);
      }
    }
  }

  #bindRow(table: SeedTable, row: SeedRow): Record<string, string | number | boolean | null> {
    const binds: Record<string, string | number | boolean | null> = {};
    for (const column of table.columns) {
      binds[`b_${column.name}`] = bindValue(column, row[column.name], this.#booleanNative);
      if (column.type === "date") binds[`b_${column.name}_fmt`] = "YYYY-MM-DD";
      if (column.type === "timestamp") binds[`b_${column.name}_fmt`] = TIMESTAMP_FORMAT;
    }
    return binds;
  }

  async #writeManifest(domain: SeedDomain, options: WriteOptions): Promise<void> {
    const connection = await this.#connect();
    const manifest = manifestRow(domain, options, SEED_VERSION, SEED_NAME);
    const target = quoteOracleIdent(manifestPhysical(domain.key));
    await execute(connection, this.#secrets, `DELETE FROM ${target}`);
    await execute(
      connection,
      this.#secrets,
      `INSERT INTO ${target} ("SEED", "VERSION", "DOMAIN", "TABLES", "SIZE", "AS_OF", "WRITTEN_AT") VALUES (:p_seed, :p_version, :p_domain, :p_tables, :p_size, TO_DATE(:p_as_of, 'YYYY-MM-DD'), TO_TIMESTAMP_TZ(:p_written_at, :p_written_fmt))`,
      {
        p_seed: manifest.seed,
        p_version: manifest.version,
        p_domain: manifest.domain,
        p_tables: JSON.stringify(manifest.tables),
        p_size: manifest.size,
        p_as_of: manifest.as_of,
        p_written_at: manifest.written_at.toISOString(),
        p_written_fmt: TIMESTAMP_FORMAT,
      },
    );
    await connection.commit();
  }

  async replace(domain: SeedDomain, options: WriteOptions): Promise<TableResult[]> {
    const kinds = stringKinds(domain);
    const connection = await this.#connect();
    const schema = sqlNamespace(domain.key);
    try {
      const state = await this.#ownership(domain.key, domain.tables.map((table) => table.name));
      if (state.state === "foreign") throw new ForeignNamespaceError(`Oracle prefix ${schema}`, state.conflicts);
      if (state.state === "owned") {
        for (const name of state.tables) {
          await this.#dropTable(oraclePhysicalName(domain.key, name));
        }
      } else {
        const columns = [
          '"SEED" VARCHAR2(64 CHAR) NOT NULL',
          '"VERSION" NUMBER(10) NOT NULL',
          '"DOMAIN" VARCHAR2(32 CHAR) NOT NULL',
          '"TABLES" CLOB NOT NULL',
          '"SIZE" VARCHAR2(32 CHAR) NOT NULL',
          '"AS_OF" DATE NOT NULL',
          '"WRITTEN_AT" TIMESTAMP WITH TIME ZONE NOT NULL',
        ];
        await execute(connection, this.#secrets, `CREATE TABLE ${quoteOracleIdent(manifestPhysical(domain.key))} (${columns.join(", ")})`);
        await execute(
          connection,
          this.#secrets,
          `COMMENT ON TABLE ${quoteOracleIdent(manifestPhysical(domain.key))} IS ${literal(OWNER_NOTE)}`,
        );
      }
      // Commit the manifest before the load. A failed load can then run again.
      await this.#writeManifest(domain, options);
      const results: TableResult[] = [];
      for (const table of domain.tables) {
        throwIfAborted(options.signal);
        const physical = oraclePhysicalName(domain.key, table.name);
        await this.#createTable(table, physical, kinds);
        await this.#insertRows(table, physical, kinds, options.signal, options.onBatch);
        const count = await execute(connection, this.#secrets, `SELECT COUNT(*) AS n FROM ${quoteOracleIdent(physical)}`);
        const actual = Number(cell(count.rows?.[0], "n"));
        if (actual !== table.rows.length) throw new RowCountError(`${schema}.${table.name}`, table.rows.length, actual);
        results.push({ table: table.name, rows: actual });
        options.onTable?.(table.name, actual);
      }
      await connection.commit();
      return results;
    } catch (error) {
      await connection.rollback().catch(() => undefined);
      if (isSeedError(error)) throw error;
      throw error;
    }
  }

  async remove(domain: SeedDomainKey): Promise<boolean> {
    const state = await this.#ownership(domain, []);
    if (state.state === "absent") return false;
    if (state.state === "foreign") throw new ForeignNamespaceError(`Oracle prefix ${sqlNamespace(domain)}`, state.conflicts);
    for (const name of state.tables) {
      await this.#dropTable(oraclePhysicalName(domain, name));
    }
    await this.#dropTable(manifestPhysical(domain));
    return true;
  }

  async close(): Promise<void> {
    const connection = this.#conn;
    this.#conn = undefined;
    if (!connection) return;
    await connection.close();
  }
}
