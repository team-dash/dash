import { cockroachPoolConfig } from "@dash/adapter-cockroachdb";
import { mariadbPoolConfig } from "@dash/adapter-mariadb";
import { mysqlPoolConfig } from "@dash/adapter-mysql";
import { postgresPoolConfig } from "@dash/adapter-postgres";
import { redshiftPoolConfig } from "@dash/adapter-redshift";
import type { ConnectionConfig, MariadbConnectionConfig, MysqlConnectionConfig } from "@dash/core";
import { createPool as createMariadbPool, type Pool as MariadbPool } from "mariadb";
import { createPool as createMysqlPool, type Pool as MysqlPool } from "mysql2/promise";
import pg from "pg";
import {
  cockroachDialect,
  mariadbDialect,
  mysqlDialect,
  postgresDialect,
  redshiftDialect,
  type SqlDialect,
} from "./dialect.ts";
import type { DatasetExporter } from "./job.ts";
import { runSqlExport, type SqlBatch } from "./sql-export.ts";

interface SqlSource {
  dialect: SqlDialect;
  connect(): Promise<SqlBatch & { release(): void }>;
  close(): Promise<void>;
  secrets: string[];
}

export function openSqlExporter(config: ConnectionConfig): DatasetExporter | undefined {
  const source = sqlSource(config);
  if (!source) {
    return undefined;
  }
  return {
    kind: source.dialect.kind,
    async exportDataset(request, options) {
      const session = await source.connect();
      try {
        return await runSqlExport(source.dialect, session, request, options ?? {}, source.secrets);
      } finally {
        session.release();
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

function secretsOf(config: {
  password?: string;
  connectionString?: string;
}): string[] {
  return [config.password, config.connectionString].filter(
    (value): value is string => typeof value === "string" && value.length >= 4,
  );
}

