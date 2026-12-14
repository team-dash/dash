import { cockroachPoolConfig } from "@dash/adapter-cockroachdb";
import { mariadbPoolConfig } from "@dash/adapter-mariadb";
import { mysqlPoolConfig } from "@dash/adapter-mysql";
import { oracleDriverConfig, oracleSession } from "@dash/adapter-oracle";
import { postgresPoolConfig } from "@dash/adapter-postgres";
import { redshiftPoolConfig } from "@dash/adapter-redshift";
import type {
  ConnectionConfig,
  ExportTarget,
  MariadbConnectionConfig,
  MysqlConnectionConfig,
  OracleConnectionConfig,
} from "@dash/core";
import { createPool as createMariadbPool, type Pool as MariadbPool } from "mariadb";
import { createPool as createMysqlPool, type Pool as MysqlPool } from "mysql2/promise";
import oracledb from "oracledb";
import pg from "pg";
import {
  cockroachDialect,
  mariadbDialect,
  mysqlDialect,
  postgresDialect,
  redshiftDialect,
  type SqlDialect,
} from "./dialect.ts";
import { db2SqlSource } from "./db2-sql.ts";
import { hanaSqlSource } from "./hana-sql.ts";
import { isOracleClob, oracleDialect } from "./oracle-sql.ts";
import type { DatasetExporter } from "./job.ts";
import { runSqlExport, type SqlBatch } from "./sql-export.ts";

interface SqlSource {
  dialect: SqlDialect;
  connect(): Promise<SqlBatch & { release(): void }>;
  close(): Promise<void>;
  secrets: string[];
  prepare?(request: { target: ExportTarget }, options: { signal?: AbortSignal }): void;
}

export function openSqlExporter(config: ConnectionConfig): DatasetExporter | undefined {
  const source = sqlSource(config);
  if (!source) {
    return undefined;
  }
  return {
    kind: source.dialect.kind,
    async exportDataset(request, options) {
      source.prepare?.(request, options ?? {});
      const session = await source.connect();
      try {
        return await runSqlExport(source.dialect, session, request, options ?? {}, source.secrets);
      } finally {
        await session.release();
      }
    },
    close: () => source.close(),
  };
}

function sqlSource(config: ConnectionConfig): SqlSource | undefined {
  switch (config.kind) {
    case "postgres":
      return pgSource(postgresDialect, { ...postgresPoolConfig(config), max: 2, application_name: "dash-export" }, secretsOf(config));
    case "cockroachdb":
      return pgSource(cockroachDialect, { ...cockroachPoolConfig(config), max: 2, application_name: "dash-export" }, secretsOf(config));
    case "redshift":
      return pgSource(redshiftDialect, { ...redshiftPoolConfig(config), max: 2, application_name: "dash-export" }, secretsOf(config));
    case "mysql":
      return mysqlSource(config);
    case "mariadb":
      return mariadbSource(config);
    case "oracle":
      return oracleSource(config);
    case "db2":
      return db2SqlSource(config);
    case "hana":
      return hanaSqlSource(config);
    default:
      return undefined;
  }
}

function pgSource(dialect: SqlDialect, config: pg.PoolConfig, secrets: string[]): SqlSource {
  const pool = new pg.Pool(config);
  pool.on("error", () => undefined);
  return {
    dialect,
    secrets,
    async connect() {
      const client = await pool.connect();
      const batch: SqlBatch & { release(): void } = {
        async query(text, values) {
          const result = await client.query(text, values);
          return { rows: result.rows as Record<string, unknown>[] };
        },
        release() {
          client.release();
        },
      };
      return batch;
    },
    async close() {
      await pool.end();
    },
  };
}

function mysqlSource(config: MysqlConnectionConfig): SqlSource {
  const pool: MysqlPool = createMysqlPool(mysqlPoolConfig(config));
  return {
    dialect: mysqlDialect,
    secrets: secretsOf(config),
    async connect() {
      const connection = await pool.getConnection();
      return {
        async query(text, values) {
          const [rows] = await connection.query(text, values ?? []);
          return { rows: Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [] };
        },
        release() {
          connection.release();
        },
      };
    },
    async close() {
      await pool.end();
    },
  };
}

function mariadbSource(config: MariadbConnectionConfig): SqlSource {
  const pool: MariadbPool = createMariadbPool(mariadbPoolConfig(config));
  return {
    dialect: mariadbDialect,
    secrets: secretsOf(config),
    async connect() {
      const connection = await pool.getConnection();
      return {
        async query(text, values) {
          const rows: unknown = await connection.query(text, values ?? []);
          return { rows: Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [] };
        },
        release() {
          connection.release();
        },
      };
    },
    async close() {
      await pool.end();
    },
  };
}

const ORACLE_SESSION_SQL = "ALTER SESSION SET TIME_ZONE = 'UTC' NLS_DATE_FORMAT = 'YYYY-MM-DD'";

function oracleSource(config: OracleConnectionConfig): SqlSource {
  const session = oracleSession(config);
  const attributes = { ...oracleDriverConfig(session), poolMin: 0, poolMax: 2, connectTimeout: 30 };
  let poolPromise: Promise<oracledb.Pool> | undefined;
  const secrets = [
    session.password,
    config.connectionString,
    session.walletPassword,
    session.walletPem,
  ].filter((value): value is string => typeof value === "string" && value.length >= 4);
  const openOraclePool = (): Promise<oracledb.Pool> => {
    poolPromise ??= oracledb.createPool(attributes).catch((error: unknown) => {
      poolPromise = undefined;
      throw error;
    });
    return poolPromise;
  };
  return {
    dialect: oracleDialect,
    secrets,
    async connect() {
      const pool = await openOraclePool();
      const connection = await pool.getConnection();
      try {
        connection.callTimeout = 60_000;
        await connection.execute(ORACLE_SESSION_SQL);
      } catch (error) {
        await connection.close().catch(() => undefined);
        throw error;
      }
      return {
        async query(text, values) {
          const binds: oracledb.BindParameters = {};
          for (const [index, value] of (values ?? []).entries()) {
            binds[`p${index}`] = isOracleClob(value)
              ? { type: oracledb.DB_TYPE_CLOB, val: value.clob }
              : (value as oracledb.BindParameter);
          }
          const result = await connection.execute(text, binds, {
            outFormat: oracledb.OUT_FORMAT_OBJECT,
            autoCommit: false,
            fetchTypeHandler(metaData) {
              if (
                metaData.dbType === oracledb.DB_TYPE_CLOB ||
                metaData.dbType === oracledb.DB_TYPE_NCLOB
              ) {
                return { type: oracledb.DB_TYPE_VARCHAR };
              }
              return undefined;
            },
          });
          const rows = Array.isArray(result.rows) ? (result.rows as Record<string, unknown>[]) : [];
          return { rows };
        },
        release() {
          return connection.close();
        },
      };
    },
    async close() {
      const pending = poolPromise;
      poolPromise = undefined;
      if (!pending) {
        return;
      }
      const pool = await pending.catch(() => undefined);
      await pool?.close(0);
    },
  };
}

function secretsOf(config: {
  password?: string;
  connectionString?: string;
}): string[] {
  return [config.password, config.connectionString].filter(
    (value): value is string => typeof value === "string" && value.length >= 4,
  );
}

