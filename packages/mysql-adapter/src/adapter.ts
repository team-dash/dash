import {
  type AdapterQuery,
  type AdapterQueryResult,
  type AdapterSchema,
  type ConnectionTestResult,
  type DataAdapter,
  type MysqlConnectionConfig,
  type MysqlUriVerify,
  type ParsedMysqlUri,
  QueryValidationError,
  mysqlSslFromUri,
  parseMysqlConnectionString,
} from "@dash/core";
import { createPool, type Pool, type PoolOptions, type RowDataPacket } from "mysql2/promise";
import { INTROSPECT_SQL, compileCount, compileMaxWatermark, compileSelect } from "./sql.ts";
import { assertMysqlCa, mysqlTls, type MysqlVerify } from "./tls.ts";

export interface SqlQueryResult {
  rows: Record<string, unknown>[];
  fields?: Array<{ name: string }>;
}

export interface SqlClient {
  query(text: string, values?: unknown[]): Promise<SqlQueryResult>;
  end(): Promise<void>;
}

export type { MysqlUriVerify, ParsedMysqlUri };
export { mysqlSslFromUri, parseMysqlConnectionString };

function resolveVerify(config: MysqlConnectionConfig, parsed?: ParsedMysqlUri): MysqlVerify {
  if (config.sslAcceptSelfSigned === true) {
    return "none";
  }
  if (config.sslAcceptSelfSigned === false) {
    return parsed?.verify === "verify-ca" ? "ca" : "identity";
  }
  if (parsed?.verify === "required") {
    return "none";
  }
  if (parsed?.verify === "verify-ca") {
    return "ca";
  }
  return "identity";
}

function sslOptions(config: MysqlConnectionConfig, parsed?: ParsedMysqlUri): PoolOptions["ssl"] {
  if (!config.ssl && !parsed?.ssl) {
    return undefined;
  }
  const verify = resolveVerify(config, parsed);
  const raw = config.sslCa?.trim();
  const ca = raw ? assertMysqlCa(raw) : undefined;
  return mysqlTls({
    enabled: true,
    verify,
    ca: verify === "none" ? undefined : ca,
  });
}

/** Pool settings for a connection config. Dataset export reuses them. */
export function mysqlPoolConfig(config: MysqlConnectionConfig): PoolOptions {
  const parsed = config.connectionString
    ? parseMysqlConnectionString(config.connectionString)
    : undefined;
  return {
    host: parsed?.host ?? config.host,
    port: parsed?.port ?? config.port ?? 3306,
    database: parsed?.database ?? config.database,
    user: parsed?.user ?? config.user,
    password: parsed?.password ?? config.password,
    connectionLimit: 5,
    connectTimeout: 10_000,
    waitForConnections: true,
    dateStrings: true,
    supportBigNumbers: true,
    flags: ["-LOCAL_FILES"],
    ssl: sslOptions(config, parsed),
  };
}

function wrapPool(pool: Pool): SqlClient {
  return {
    async query(text, values) {
      // Bind values on the server rather than interpolating them with client-side escaping.
      const binds = (values ?? []).map((value) => {
        if (
          value === null ||
          typeof value === "string" ||
          typeof value === "boolean" ||
          typeof value === "bigint" ||
          (typeof value === "number" && Number.isFinite(value)) ||
          value instanceof Date ||
          value instanceof Uint8Array
        ) {
          return value;
        }
        throw new QueryValidationError("MySQL filter values must be scalar values, dates, or binary data");
      });
      const [rows, fields] = await pool.execute<RowDataPacket[]>(text, binds);
      return {
        rows: rows as Record<string, unknown>[],
        fields: Array.isArray(fields)
          ? fields.map((field) => ({ name: field.name }))
          : undefined,
      };
    },
    async end() {
      await pool.end();
    },
  };
}

export class MysqlAdapter implements DataAdapter {
  readonly kind = "mysql" as const;
  #client: SqlClient;

  constructor(client: SqlClient) {
    this.#client = client;
  }

  static fromConfig(config: MysqlConnectionConfig): MysqlAdapter {
    return new MysqlAdapter(wrapPool(createPool(mysqlPoolConfig(config))));
  }

  async testConnection(): Promise<ConnectionTestResult> {
    const started = Date.now();
    try {
      await this.#client.query("SELECT 1 AS ok");
      return {
        ok: true,
        latencyMs: Date.now() - started,
        message: "Connected to MySQL",
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: error instanceof Error ? error.message : "Connection failed",
      };
    }
  }

  async introspectSchema(): Promise<AdapterSchema> {
    const result = await this.#client.query(INTROSPECT_SQL);
    const resources = new Map<string, AdapterSchema["resources"][number]>();
    for (const row of result.rows) {
      const namespace = String(row.namespace);
      const name = String(row.name);
      const key = `${namespace}.${name}`;
      let resource = resources.get(key);
      if (!resource) {
        const tableType = String(row.table_type ?? "BASE TABLE");
        resource = {
          name,
          namespace,
          kind: tableType.includes("VIEW") ? "view" : "table",
          columns: [],
        };
        resources.set(key, resource);
      }
      resource.columns.push({
        name: String(row.column_name),
        type: String(row.data_type),
        nullable: String(row.is_nullable).toUpperCase() === "YES",
      });
    }
    return { kind: "mysql", resources: [...resources.values()] };
  }

  async query(input: AdapterQuery): Promise<AdapterQueryResult> {
    const compiled = compileSelect(input);
    const result = await this.#client.query(compiled.text, compiled.values);
    const columns =
      result.fields?.map((field) => ({
        name: field.name,
        type: "unknown",
        nullable: true,
      })) ??
      (result.rows[0]
        ? Object.keys(result.rows[0]).map((name) => ({
            name,
            type: "unknown",
            nullable: true,
          }))
        : []);
    return {
      columns,
      rows: result.rows,
      rowCount: result.rows.length,
      truncated: result.rows.length === (input.limit ?? 1000),
    };
  }


  async countRows(resource: string): Promise<number> {
    const compiled = compileCount(resource);
    const result = await this.#client.query(compiled.text, compiled.values);
    return Number(result.rows[0]?.n ?? 0);
  }

  async maxWatermark(resource: string, column: string): Promise<string | null> {
    const compiled = compileMaxWatermark(resource, column);
    const result = await this.#client.query(compiled.text, compiled.values);
    const value = result.rows[0]?.m;
    return value == null ? null : String(value);
  }

  async close(): Promise<void> {
    await this.#client.end();
  }
}

export function createMysqlAdapter(config: MysqlConnectionConfig): MysqlAdapter {
  return MysqlAdapter.fromConfig(config);
}
