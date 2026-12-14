import { hanaDriverOptions, hanaSession } from "@dash/adapter-hana";
import { QueryValidationError, type ExportTarget, type ExportValueType, type HanaConnectionConfig } from "@dash/core";
import type { SqlDialect, SqlStatement } from "./dialect.ts";
import { asExportError, ExportFailedError, ExportSchemaError, throwIfAborted } from "./errors.ts";
import type { SqlEngineSource } from "./db2-sql.ts";

/**
 * A JSON value is text. The column comment is dash:json.
 * The adapter quotes each name and keeps the case.
 */
const hanaTypes: Record<ExportValueType, string> = {
  string: "NCLOB",
  integer: "BIGINT",
  decimal: "DECIMAL(38, 9)",
  boolean: "BOOLEAN",
  date: "DATE",
  timestamp: "TIMESTAMP",
  json: "NCLOB",
};

const IDENT = /^[A-Za-z_][A-Za-z0-9_-]{0,126}$/;
const STATEMENT_TIMEOUT_MS = 60_000;

interface HanaStatement {
  exec(params: unknown[], callback: (error: Error | null, rows?: unknown) => void): void;
  drop(callback?: (error?: Error | null) => void): void;
  setTimeout(timeout: number): void;
}

interface HanaConnection {
  connect(options: Record<string, unknown>, callback: (error: Error | null) => void): void;
  disconnect(callback?: (error: Error | null) => void): void;
  setAutoCommit(flag: boolean): void;
  prepare(sql: string, callback: (error: Error | null, statement?: HanaStatement) => void): void;
}

interface HanaModule {
  createConnection(): HanaConnection;
}

export function blockedHanaSchema(name: string): boolean {
  const upper = name.toUpperCase();
  return upper === "SYS" || upper === "SYSTEM" || upper.startsWith("_SYS") || upper.startsWith("SYS_");
}

function assertHanaIdentifier(name: string): string {
  if (!IDENT.test(name)) {
    throw new QueryValidationError("Invalid SAP HANA identifier");
  }
  return name;
}

/** Reject a system schema and a name the adapter cannot quote. */
export function assertHanaExportNames(namespace: string | undefined, table: string): void {
  if (namespace) {
    assertHanaIdentifier(namespace);
    if (blockedHanaSchema(namespace)) {
      throw new ExportSchemaError(`Dash cannot export into the ${namespace} schema.`);
    }
  }
  assertHanaIdentifier(table);
}

function quoteHana(name: string): string {
  return `"${assertHanaIdentifier(name)}"`;
}

function hanaExists(namespace: string | undefined, table: string): SqlStatement {
  assertHanaExportNames(namespace, table);
  if (namespace) {
    return {
      text: `SELECT 1 AS "present" FROM SYS.TABLES WHERE SCHEMA_NAME = ? AND TABLE_NAME = ? LIMIT 1`,
      values: [namespace, table],
    };
  }
  return {
    text: `SELECT 1 AS "present" FROM SYS.TABLES WHERE SCHEMA_NAME = CURRENT_SCHEMA AND TABLE_NAME = ? LIMIT 1`,
    values: [table],
  };
}

function hanaColumns(namespace: string | undefined, table: string): SqlStatement {
  assertHanaExportNames(namespace, table);
  const schema = namespace ? "SCHEMA_NAME = ?" : "SCHEMA_NAME = CURRENT_SCHEMA";
  return {
    text: `SELECT COLUMN_NAME AS "column_name", DATA_TYPE_NAME AS "data_type", DATA_TYPE_NAME AS "column_type", CASE WHEN UPPER(IS_NULLABLE) IN ('TRUE', 'YES', '1') THEN 'YES' ELSE 'NO' END AS "is_nullable", COMMENTS AS "column_comment" FROM SYS.TABLE_COLUMNS WHERE ${schema} AND TABLE_NAME = ? ORDER BY POSITION`,
    values: namespace ? [namespace, table] : [table],
  };
}

/** SAP HANA rejects a timestamp that ends with Z. The value is UTC and has no zone. */
function hanaTimestamp(iso: string): string {
  return iso.slice(0, 23).replace("T", " ");
}

export const hanaDialect: SqlDialect = {
  kind: "hana",
  maxParameters: 10_000,
  markJson: true,
  explicitTransaction: false,
  foldNames: "none",
  quote: quoteHana,
  placeholder: () => "?",
  storageType: (type) => hanaTypes[type],
  exists: hanaExists,
  columns: hanaColumns,
  rename: (fromQualified, _toQualified, toTable) => `RENAME TABLE ${fromQualified} TO ${quoteHana(toTable)}`,
  timestamp: hanaTimestamp,
  drop: (qualified) => `DROP TABLE ${qualified}`,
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

async function loadHana(): Promise<HanaModule> {
  const loaded = (await import("@sap/hana-client")) as HanaModule & { default?: HanaModule };
  const createConnection = loaded.createConnection ?? loaded.default?.createConnection;
  if (typeof createConnection !== "function") {
    throw new Error("SAP HANA driver did not load");
  }
  return { createConnection };
}

function prepare(conn: HanaConnection, sql: string): Promise<HanaStatement> {
  return new Promise((resolve, reject) => {
    conn.prepare(sql, (error, statement) => {
      if (error) {
        reject(error);
        return;
      }
      if (!statement) {
        reject(new Error("SAP HANA did not prepare the statement"));
        return;
      }
      resolve(statement);
    });
  });
}

function execStatement(statement: HanaStatement, values: unknown[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    statement.exec(values, (error, rows) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(rows);
    });
  });
}

function dropStatement(statement: HanaStatement): Promise<void> {
  return new Promise((resolve, reject) => {
    statement.drop((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

function hanaRows(result: unknown): Record<string, unknown>[] {
  if (result == null || typeof result === "number") {
    return [];
  }
  if (!Array.isArray(result)) {
    throw new Error("SAP HANA query did not return rows");
  }
  return result.map((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw new Error("SAP HANA query returned an invalid row");
    }
    return row as Record<string, unknown>;
  });
}

async function hanaQuery(conn: HanaConnection, text: string, values: unknown[] | undefined): Promise<{ rows: Record<string, unknown>[] }> {
  const statement = await prepare(conn, text);
  try {
    statement.setTimeout(STATEMENT_TIMEOUT_MS);
    return { rows: hanaRows(await execStatement(statement, values ?? [])) };
  } finally {
    await dropStatement(statement).catch(() => undefined);
  }
}

function openConnection(conn: HanaConnection, options: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    conn.connect(options, (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

function closeConnection(conn: HanaConnection): Promise<void> {
  return new Promise((resolve, reject) => {
    conn.disconnect((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

export function hanaSqlSource(config: HanaConnectionConfig): SqlEngineSource {
  let session: ReturnType<typeof hanaSession>;
  try {
    session = hanaSession(config);
  } catch (cause) {
    throw asExportError(cause, textSecrets(config.password, config.connectionString));
  }
  if (session.schema && blockedHanaSchema(session.schema)) {
    throw new ExportSchemaError(`Dash cannot export into the ${session.schema} schema.`);
  }
  const options = hanaDriverOptions(session) as unknown as Record<string, unknown>;
  const secrets = textSecrets(config.password, config.connectionString, session.password);
  const open = new Set<HanaConnection>();
  let closed = false;
  let module: HanaModule | undefined;

  return {
    dialect: hanaDialect,
    secrets,
    prepare(request, options) {
      throwIfAborted(options.signal);
      assertHanaExportNames(request.target.namespace, request.target.name);
    },
    async connect() {
      if (closed) {
        throw new ExportFailedError("SAP HANA connection is closed.");
      }
      let conn: HanaConnection | undefined;
      try {
        module ??= await loadHana();
        conn = module.createConnection();
        open.add(conn);
        await openConnection(conn, options);
        // Autocommit commits each insert. Rollback then has no effect.
        conn.setAutoCommit(false);
      } catch (cause) {
        if (conn) {
          open.delete(conn);
          await closeConnection(conn).catch(() => undefined);
        }
        throw asExportError(driverError(cause), secrets);
      }
      const active = conn;
      return {
        query(text, values) {
          return hanaQuery(active, text, values);
        },
        async release() {
          open.delete(active);
          await closeConnection(active);
        },
      };
    },
    async close() {
      closed = true;
      const pending = [...open];
      open.clear();
      await Promise.all(pending.map((conn) => closeConnection(conn).catch(() => undefined)));
    },
  };
}
