import { randomBytes } from "node:crypto";
import type { BigQueryConnectionConfig, MongoConnectionConfig, MysqlConnectionConfig, Neo4jConnectionConfig, OracleConnectionConfig, PostgresConnectionConfig } from "@dash/core";

/** Cluster settings for writer tests. The defaults match docker-compose.test.yml. */

function port(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1) throw new Error(`Invalid ${name}: ${process.env[name]}`);
  return value;
}

export function uniqueName(prefix: string): string {
  return `${prefix}_${randomBytes(4).toString("hex")}`;
}

export function postgresConfig(database: string): PostgresConnectionConfig {
  return {
    kind: "postgres",
    host: process.env.DASH_TEST_POSTGRES_HOST ?? "127.0.0.1",
    port: port("DASH_TEST_POSTGRES_PORT", 54329),
    database,
    user: process.env.DASH_TEST_POSTGRES_USER ?? "dash",
    password: process.env.DASH_TEST_POSTGRES_PASSWORD ?? "dash",
  };
}

export const POSTGRES_ADMIN_DATABASE = process.env.DASH_TEST_POSTGRES_DATABASE ?? "dash";

export function mongoConfig(database: string): MongoConnectionConfig {
  return {
    kind: "mongodb",
    host: process.env.DASH_TEST_MONGODB_HOST ?? "127.0.0.1",
    port: port("DASH_TEST_MONGODB_PORT", 27029),
    database,
    user: process.env.DASH_TEST_MONGODB_USER ?? "dash",
    password: process.env.DASH_TEST_MONGODB_PASSWORD ?? "dash",
    authSource: process.env.DASH_TEST_MONGODB_AUTH_SOURCE ?? "admin",
  };
}

export function neo4jConfig(): Neo4jConnectionConfig {
  return {
    kind: "neo4j",
    host: process.env.DASH_TEST_NEO4J_HOST ?? "127.0.0.1",
    port: port("DASH_TEST_NEO4J_PORT", 17687),
    database: process.env.DASH_TEST_NEO4J_DATABASE ?? "neo4j",
    user: process.env.DASH_TEST_NEO4J_USER ?? "neo4j",
    password: process.env.DASH_TEST_NEO4J_PASSWORD ?? "dash",
  };
}

/**
 * Seed tests use the Compose `dash` account.
 * The fixture grants that account the right to create a database.
 * The database field is `mysql`. The writer must not create tables there.
 */
export function mysqlSeedConfig(): MysqlConnectionConfig {
  return {
    kind: "mysql",
    host: process.env.DASH_TEST_MYSQL_HOST ?? "127.0.0.1",
    port: port("DASH_TEST_MYSQL_PORT", 33029),
    database: "mysql",
    user: process.env.DASH_TEST_MYSQL_USER ?? "dash",
    password: process.env.DASH_TEST_MYSQL_PASSWORD ?? "dash",
    ssl: false,
  };
}

/** Seed tests use the `fernway` user so they do not change the `dash` fixture tables. */
export function oracleSeedConfig(): OracleConnectionConfig {
  return {
    kind: "oracle",
    host: process.env.DASH_TEST_ORACLE_HOST ?? "127.0.0.1",
    port: port("DASH_TEST_ORACLE_PORT", 15219),
    database: process.env.DASH_TEST_ORACLE_DATABASE ?? "FREEPDB1",
    user: process.env.DASH_TEST_ORACLE_SEED_USER ?? "fernway",
    password: process.env.DASH_TEST_ORACLE_SEED_PASSWORD ?? "Dash_test1",
    ssl: false,
  };
}

export function bigQueryConfig(): BigQueryConnectionConfig {
  return {
    kind: "bigquery",
    projectId: process.env.DASH_TEST_BIGQUERY_PROJECT ?? "dash",
    apiEndpoint: `http://${process.env.DASH_TEST_BIGQUERY_HOST ?? "127.0.0.1"}:${port("DASH_TEST_BIGQUERY_PORT", 9059)}`,
  };
}

export const NOT_READY = (engine: string) =>
  `${engine} test cluster is not ready. Start it with \`pnpm test:services:start\`.`;
