import { db2ConnectionString, db2Session } from "@dash/adapter-db2";
import { QueryValidationError, type Db2ConnectionConfig, type ExportTarget, type ExportValueType } from "@dash/core";
import type { SqlDialect, SqlStatement } from "./dialect.ts";
import { asExportError, ExportFailedError, ExportSchemaError, throwIfAborted } from "./errors.ts";

/**
 * Db2 decimal precision stops at 31.
 * A JSON value is text. The column comment is dash:json.
 * The adapter quotes each name and keeps the case.
 */
const db2Types: Record<ExportValueType, string> = {
  string: "CLOB",
  integer: "BIGINT",
  decimal: "DECIMAL(31, 9)",
  boolean: "BOOLEAN",
  date: "DATE",
  timestamp: "TIMESTAMP",
  json: "CLOB",
};

const DB2_IDENT = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const DB2_IDENT_MAX = 128;

const BLOCKED = new Set([
  "SYSIBM",
  "SYSCAT",
  "SYSSTAT",
  "SYSIBMADM",
  "SYSTOOLS",
  "SYSPUBLIC",
  "SYSIBMTS",
  "SQLJ",
  "SYSFUN",
  "SYSPROC",
  "SYSIBMINTERNAL",
]);

const AUTOCOMMIT_OFF = 0;

interface Db2Statement {
  execute(params?: unknown[]): Promise<unknown>;
  close(): Promise<unknown>;
}

interface Db2Result {
  fetchAll(): Promise<unknown>;
  close?: () => Promise<unknown>;
}

interface Db2Connection {
  setAttrSync(attribute: number, value: number): unknown;
  prepare(sql: string): Promise<Db2Statement>;
  close(): Promise<unknown>;
}

interface Db2Pool {
  setMaxPoolSize(size: number): void;
  open(connectionString: string): Promise<Db2Connection>;
  close(): Promise<unknown>;
}

interface Db2Api {
  Pool: new () => Db2Pool;
  SQL_ATTR_AUTOCOMMIT?: number;
}

export interface SqlEngineSource {
  dialect: SqlDialect;
  secrets: string[];
  prepare(request: { target: ExportTarget }, options: { signal?: AbortSignal }): void;
  connect(): Promise<{
    query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
    release(): Promise<void>;
  }>;
  close(): Promise<void>;
}

function assertDb2Identifier(name: string): string {
  if (!DB2_IDENT.test(name) || name.length > DB2_IDENT_MAX) {
    throw new QueryValidationError("Invalid Db2 identifier");
  }
  return name;
}

export function blockedDb2Schema(name: string): boolean {
  return BLOCKED.has(name.toUpperCase());
}

/** Reject a system schema and a name the adapter cannot quote. */
export function assertDb2ExportNames(namespace: string | undefined, table: string): void {
  if (namespace) {
    assertDb2Identifier(namespace);
    if (blockedDb2Schema(namespace)) {
      throw new ExportSchemaError(`Dash cannot export into the ${namespace} schema.`);
    }
  }
  assertDb2Identifier(table);
}

function quoteDb2(name: string): string {
  return `"${assertDb2Identifier(name)}"`;
}

function db2Exists(namespace: string | undefined, table: string): SqlStatement {
  assertDb2ExportNames(namespace, table);
  if (namespace) {
    return {
      text: `SELECT 1 AS "present" FROM SYSCAT.TABLES WHERE TABSCHEMA = ? AND TABNAME = ? AND TYPE = 'T' FETCH FIRST 1 ROW ONLY`,
      values: [namespace, table],
    };
  }
  return {
    text: `SELECT 1 AS "present" FROM SYSCAT.TABLES WHERE TABSCHEMA = CURRENT SCHEMA AND TABNAME = ? AND TYPE = 'T' FETCH FIRST 1 ROW ONLY`,
    values: [table],
  };
}

function db2Columns(namespace: string | undefined, table: string): SqlStatement {
  assertDb2ExportNames(namespace, table);
  const schema = namespace ? "C.TABSCHEMA = ?" : "C.TABSCHEMA = CURRENT SCHEMA";
  return {
    text: `SELECT C.COLNAME AS "column_name", C.TYPENAME AS "data_type", C.TYPENAME AS "column_type", CASE WHEN C.NULLS = 'Y' THEN 'YES' ELSE 'NO' END AS "is_nullable", C.REMARKS AS "column_comment" FROM SYSCAT.COLUMNS C WHERE ${schema} AND C.TABNAME = ? ORDER BY C.COLNO`,
    values: namespace ? [namespace, table] : [table],
  };
}

/** Db2 rejects a timestamp that ends with Z. The value is UTC and has no zone. */
function db2Timestamp(iso: string): string {
  return iso.slice(0, 23).replace("T", " ");
}

export const db2Dialect: SqlDialect = {
  kind: "db2",
  maxParameters: 30_000,
  markJson: true,
  explicitTransaction: false,
  foldNames: "none",
  quote: quoteDb2,
  placeholder: () => "?",
  storageType: (type) => db2Types[type],
  exists: db2Exists,
  columns: db2Columns,
  rename: (fromQualified, _toQualified, toTable) => `RENAME TABLE ${fromQualified} TO ${quoteDb2(toTable)}`,
  timestamp: db2Timestamp,
  drop: (qualified) => `DROP TABLE IF EXISTS ${qualified}`,
};

function driverError(cause: unknown): Error {
  if (cause instanceof Error && cause.message) {
    return cause;
  }
  if (cause && typeof cause === "object" && "message" in cause) {
    const message = (cause as { message?: unknown }).message;
    if (typeof message === "string" && message) {
      return new Error(message);
    }
  }
  return new Error("The export failed.");
}

function textSecrets(...values: Array<string | undefined>): string[] {
  return values.filter((value): value is string => typeof value === "string" && value.length >= 4);
}

async function closeQuiet(resource: { close?: () => Promise<unknown> } | undefined): Promise<void> {
  if (!resource || typeof resource.close !== "function") {
    return;
  }
  try {
    await resource.close();
  } catch {
    // Keep the query error. A close error is secondary.
  }
}

function asRows(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw new Error("Db2 query failed");
    }
    return row as Record<string, unknown>;
  });
}

async function loadDb2(): Promise<Db2Api> {
  const loaded = (await import("ibm_db")) as unknown as { default?: Db2Api };
  const api = loaded.default;
  if (!api || typeof api.Pool !== "function") {
    throw new Error("Db2 driver did not load");
  }
  return api;
}

async function db2Query(conn: Db2Connection, text: string, values: unknown[] | undefined): Promise<{ rows: Record<string, unknown>[] }> {
  const stmt = await conn.prepare(text);
  let result: Db2Result | undefined;
  const select = /^\s*select\b/i.test(text);
  try {
    const executed = values && values.length > 0 ? await stmt.execute(values) : await stmt.execute();
    if (!executed || typeof (executed as Db2Result).fetchAll !== "function") {
      await closeQuiet(executed as Db2Result | undefined);
      return { rows: [] };
    }
    result = executed as Db2Result;
    try {
      return { rows: asRows(await result.fetchAll()) };
    } catch (cause) {
      if (!select) {
        return { rows: [] };
      }
      throw driverError(cause);
    }
  } finally {
    await closeQuiet(result);
    await closeQuiet(stmt);
  }
}

export function db2SqlSource(config: Db2ConnectionConfig): SqlEngineSource {
  let session: ReturnType<typeof db2Session>;
  try {
    session = db2Session(config);
  } catch (cause) {
    throw asExportError(cause, textSecrets(config.password, config.connectionString));
  }
  if (session.schema && blockedDb2Schema(session.schema)) {
    throw new ExportSchemaError(`Dash cannot export into the ${session.schema} schema.`);
  }
  const connectionString = db2ConnectionString(session);
  const secrets = textSecrets(config.password, config.connectionString, session.password, connectionString);
  let pool: Db2Pool | undefined;
  let api: Db2Api | undefined;
  let closed = false;

  return {
    dialect: db2Dialect,
    secrets,
    prepare(request, options) {
      throwIfAborted(options.signal);
      assertDb2ExportNames(request.target.namespace, request.target.name);
    },
    async connect() {
      if (closed) {
        throw new ExportFailedError("Db2 connection is closed.");
      }
      let current: Db2Pool;
      try {
        api ??= await loadDb2();
        if (!pool) {
          pool = new api.Pool();
          pool.setMaxPoolSize(2);
        }
        current = pool;
      } catch (cause) {
        throw asExportError(driverError(cause), secrets);
      }
      let conn: Db2Connection | undefined;
      try {
        conn = await current.open(connectionString);
        const attribute = api.SQL_ATTR_AUTOCOMMIT ?? 102;
        conn.setAttrSync(attribute, AUTOCOMMIT_OFF);
        if (session.schema) {
          await db2Query(conn, `SET CURRENT SCHEMA = ${quoteDb2(session.schema)}`, undefined);
        }
      } catch (cause) {
        await closeQuiet(conn);
        throw asExportError(driverError(cause), secrets);
      }
      const active = conn;
      return {
        query(text, values) {
          return db2Query(active, text, values);
        },
        async release() {
          await closeQuiet(active);
        },
      };
    },
    async close() {
      closed = true;
      const current = pool;
      pool = undefined;
      if (current) {
        await current.close();
      }
    },
  };
}
