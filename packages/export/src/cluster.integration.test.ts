import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createBigQueryClient, type BigQueryAdminClient } from "@dash/adapter-bigquery";
import { cockroachPoolConfig } from "@dash/adapter-cockroachdb";
import { resolveDocumentDbTarget } from "@dash/adapter-documentdb";
import { mariadbPoolConfig } from "@dash/adapter-mariadb";
import { resolveMongoTarget } from "@dash/adapter-mongodb";
import { mysqlPoolConfig } from "@dash/adapter-mysql";
import { postgresPoolConfig } from "@dash/adapter-postgres";
import { redshiftPoolConfig } from "@dash/adapter-redshift";
import type {
  BigQueryConnectionConfig,
  CockroachConnectionConfig,
  ConnectionConfig,
  DocumentDbConnectionConfig,
  ExportTarget,
  MariadbConnectionConfig,
  MongoConnectionConfig,
  MysqlConnectionConfig,
  PostgresConnectionConfig,
  RedshiftConnectionConfig,
} from "@dash/core";
import { createPool as createMariadbPool } from "mariadb";
import { MongoClient } from "mongodb";
import { createPool as createMysqlPool } from "mysql2/promise";
import pg from "pg";
import { afterAll, beforeAll, describe } from "vitest";
import { registerExportContract, type ExportFixture } from "./contract.ts";
import { createDatasetExporter } from "./exporter.ts";

const NOT_READY = "Test cluster is not ready. Start it with `pnpm test:services:start`.";

function port(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid ${name}`);
  }
  return value;
}

function postgresConfig(): PostgresConnectionConfig {
  return {
    kind: "postgres",
    host: process.env.DASH_TEST_POSTGRES_HOST ?? "127.0.0.1",
    port: port("DASH_TEST_POSTGRES_PORT", 54329),
    database: process.env.DASH_TEST_POSTGRES_DATABASE ?? "dash",
    user: process.env.DASH_TEST_POSTGRES_USER ?? "dash",
    password: process.env.DASH_TEST_POSTGRES_PASSWORD ?? "dash",
  };
}

function mysqlConfig(): MysqlConnectionConfig {
  return {
    kind: "mysql",
    host: process.env.DASH_TEST_MYSQL_HOST ?? "127.0.0.1",
    port: port("DASH_TEST_MYSQL_PORT", 33029),
    database: process.env.DASH_TEST_MYSQL_DATABASE ?? "dash",
    user: process.env.DASH_TEST_MYSQL_USER ?? "dash",
    password: process.env.DASH_TEST_MYSQL_PASSWORD ?? "dash",
  };
}

function mariadbConfig(): MariadbConnectionConfig {
  return {
    kind: "mariadb",
    host: process.env.DASH_TEST_MARIADB_HOST ?? "127.0.0.1",
    port: port("DASH_TEST_MARIADB_PORT", 33039),
    database: process.env.DASH_TEST_MARIADB_DATABASE ?? "dash",
    user: process.env.DASH_TEST_MARIADB_USER ?? "dash",
    password: process.env.DASH_TEST_MARIADB_PASSWORD ?? "dash",
  };
}

function redshiftConfig(): RedshiftConnectionConfig {
  return {
    kind: "redshift",
    host: process.env.DASH_TEST_REDSHIFT_HOST ?? "127.0.0.1",
    port: port("DASH_TEST_REDSHIFT_PORT", 54399),
    database: process.env.DASH_TEST_REDSHIFT_DATABASE ?? "dash",
    user: process.env.DASH_TEST_REDSHIFT_USER ?? "dash",
    password: process.env.DASH_TEST_REDSHIFT_PASSWORD ?? "dash",
    ssl: false,
  };
}

function cockroachConfig(): CockroachConnectionConfig {
  const caPath = process.env.DASH_TEST_COCKROACHDB_CA ?? "/tmp/dash-test-cockroach-certs/ca.crt";
  let sslCa: string;
  try {
    sslCa = readFileSync(caPath, "utf8");
  } catch {
    throw new Error(`${NOT_READY} CA file not found at ${caPath}.`);
  }
  return {
    kind: "cockroachdb",
    host: process.env.DASH_TEST_COCKROACHDB_HOST ?? "127.0.0.1",
    port: port("DASH_TEST_COCKROACHDB_PORT", 26229),
    database: process.env.DASH_TEST_COCKROACHDB_DATABASE ?? "dash",
    user: process.env.DASH_TEST_COCKROACHDB_USER ?? "dash",
    password: process.env.DASH_TEST_COCKROACHDB_PASSWORD ?? "dash",
    ssl: true,
    sslCa,
  };
}

function mongoConfig(): MongoConnectionConfig {
  return {
    kind: "mongodb",
    host: process.env.DASH_TEST_MONGODB_HOST ?? "127.0.0.1",
    port: port("DASH_TEST_MONGODB_PORT", 27029),
    database: process.env.DASH_TEST_MONGODB_DATABASE ?? "dash",
    user: process.env.DASH_TEST_MONGODB_USER ?? "dash",
    password: process.env.DASH_TEST_MONGODB_PASSWORD ?? "dash",
    authSource: process.env.DASH_TEST_MONGODB_AUTH_SOURCE ?? "admin",
  };
}

function documentDbConfig(): DocumentDbConnectionConfig {
  const file =
    process.env.DASH_TEST_DOCUMENTDB_CA_FILE ??
    resolve(import.meta.dirname, "../../../docker/documentdb/runtime/ca.pem");
  let caBundle: string;
  try {
    caBundle = readFileSync(file, "utf8");
  } catch {
    throw new Error(`${NOT_READY} The CA file is missing.`);
  }
  return {
    kind: "documentdb",
    host: process.env.DASH_TEST_DOCUMENTDB_HOST ?? "127.0.0.1",
    port: port("DASH_TEST_DOCUMENTDB_PORT", 27099),
    database: process.env.DASH_TEST_DOCUMENTDB_DATABASE ?? "dash",
    user: process.env.DASH_TEST_DOCUMENTDB_USER ?? "dash",
    password: process.env.DASH_TEST_DOCUMENTDB_PASSWORD ?? "dash",
    authSource: process.env.DASH_TEST_DOCUMENTDB_AUTH_SOURCE ?? "admin",
    caBundle,
  };
}

function bigQueryConfig(): BigQueryConnectionConfig {
  const host = process.env.DASH_TEST_BIGQUERY_HOST ?? "127.0.0.1";
  return {
    kind: "bigquery",
    projectId: process.env.DASH_TEST_BIGQUERY_PROJECT ?? "dash",
    dataset: "dash_export",
    apiEndpoint: `http://${host}:${port("DASH_TEST_BIGQUERY_PORT", 9059)}`,
  };
}

function missingTable(error: unknown): boolean {
  const code =
    typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
  if (code === "42P01" || code === "ER_NO_SUCH_TABLE" || code === "1146") {
    return true;
  }
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  return message.includes("does not exist") || message.includes("doesn't exist") || message.includes("unknown table");
}

function quotePg(name: string): string {
  return `"${name}"`;
}

function quoteMysql(name: string): string {
  return `\`${name}\``;
}

function sqlFixture(
  config: ConnectionConfig,
  query: (text: string) => Promise<Record<string, unknown>[]>,
  quote: (name: string) => string,
): ExportFixture {
  return {
    open: () => createDatasetExporter(config),
    target: (table) => ({ name: table }),
    async rows(target: ExportTarget) {
      try {
        return await query(
          `SELECT id, label, amount, active, meta FROM ${quote(target.name)} ORDER BY id`,
        );
      } catch (error) {
        if (missingTable(error)) {
          return [];
        }
        throw error;
      }
    },
    async drop(target: ExportTarget) {
      await query(`DROP TABLE IF EXISTS ${quote(target.name)}`).catch(() => undefined);
    },
  };
}

describe("PostgreSQL export", () => {
  const config = postgresConfig();
  const pool = new pg.Pool(postgresPoolConfig(config));
  beforeAll(async () => {
    try {
      await pool.query("SELECT 1 AS ok");
    } catch (error) {
      throw new Error(`${NOT_READY} ${error instanceof Error ? error.message : ""}`);
    }
  });
  afterAll(async () => {
    await pool.end();
  });
  registerExportContract(
    sqlFixture(config, async (text) => (await pool.query(text)).rows as Record<string, unknown>[], quotePg),
  );
});

describe("CockroachDB export", () => {
  let config: CockroachConnectionConfig;
  let pool: pg.Pool;
  beforeAll(async () => {
    try {
      config = cockroachConfig();
      pool = new pg.Pool(cockroachPoolConfig(config));
      pool.on("error", () => undefined);
      await pool.query("SELECT 1 AS ok");
    } catch (error) {
      throw new Error(`${NOT_READY} ${error instanceof Error ? error.message : ""}`);
    }
  });
  afterAll(async () => {
    await pool?.end();
  });
  registerExportContract({
    open: () => createDatasetExporter(config),
    target: (table) => ({ name: table }),
    async rows(target) {
      try {
        const result = await pool.query(`SELECT id, label, amount, active, meta FROM ${quotePg(target.name)} ORDER BY id`);
        return result.rows as Record<string, unknown>[];
      } catch (error) {
        if (missingTable(error)) {
          return [];
        }
        throw error;
      }
    },
    async drop(target) {
      await pool.query(`DROP TABLE IF EXISTS ${quotePg(target.name)}`).catch(() => undefined);
    },
  });
});

describe("Redshift export", () => {
  const config = redshiftConfig();
  const pool = new pg.Pool(redshiftPoolConfig(config));
  beforeAll(async () => {
    pool.on("error", () => undefined);
    try {
      await pool.query("SELECT 1 AS ok");
    } catch (error) {
      throw new Error(`${NOT_READY} ${error instanceof Error ? error.message : ""}`);
    }
  });
  afterAll(async () => {
    await pool.end();
  });
  registerExportContract(
    sqlFixture(config, async (text) => (await pool.query(text)).rows as Record<string, unknown>[], quotePg),
  );
});

describe("MySQL export", () => {
  const config = mysqlConfig();
  const pool = createMysqlPool(mysqlPoolConfig(config));
  beforeAll(async () => {
    try {
      await pool.query("SELECT 1 AS ok");
    } catch (error) {
      throw new Error(`${NOT_READY} ${error instanceof Error ? error.message : ""}`);
    }
  });
  afterAll(async () => {
    await pool.end();
  });
  registerExportContract(
    sqlFixture(
      config,
      async (text) => {
        const [rows] = await pool.query(text);
        return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
      },
      quoteMysql,
    ),
  );
});

describe("MariaDB export", () => {
  const config = mariadbConfig();
  const pool = createMariadbPool(mariadbPoolConfig(config));
  beforeAll(async () => {
    try {
      await pool.query("SELECT 1 AS ok");
    } catch (error) {
      throw new Error(`${NOT_READY} ${error instanceof Error ? error.message : ""}`);
    }
  });
  afterAll(async () => {
    await pool.end();
  });
  registerExportContract(
    sqlFixture(
      config,
      async (text) => {
        const rows: unknown = await pool.query(text);
        return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
      },
      quoteMysql,
    ),
  );
});

describe("BigQuery export", () => {
  const config = bigQueryConfig();
  let client: BigQueryAdminClient;
  beforeAll(async () => {
    client = createBigQueryClient({ projectId: config.projectId, apiEndpoint: config.apiEndpoint });
    try {
      await client.query("SELECT 1 AS ok", [], 15_000);
    } catch (error) {
      throw new Error(`${NOT_READY} ${error instanceof Error ? error.message : ""}`);
    }
  });
  afterAll(async () => {
    await client?.end();
  });
  registerExportContract({
    open: () => createDatasetExporter(config),
    target: (table) => ({ name: table, namespace: "dash_export" }),
    async rows(target) {
      const dataset = target.namespace ?? "dash_export";
      if (!(await client.getTable(dataset, target.name))) {
        return [];
      }
      const result = await client.query(
        `SELECT id, label, amount, active, meta FROM \`${config.projectId}.${dataset}.${target.name}\` ORDER BY id`,
        [],
        30_000,
      );
      return result.rows;
    },
    async drop(target) {
      await client.deleteTable(target.namespace ?? "dash_export", target.name).catch(() => undefined);
    },
  });
});

describe("MongoDB export", () => {
  const config = mongoConfig();
  const target = resolveMongoTarget(config);
  const client = new MongoClient(target.uri, target.options);
  beforeAll(async () => {
    try {
      await client.connect();
      await client.db(target.database).command({ ping: 1 });
    } catch (error) {
      throw new Error(`${NOT_READY} ${error instanceof Error ? error.message : ""}`);
    }
  });
  afterAll(async () => {
    await client.close();
  });
  registerExportContract(mongoFixture(config, client, target.database));
});

describe("DocumentDB export", () => {
  let config: DocumentDbConnectionConfig;
  let client: MongoClient;
  let database = "dash";
  beforeAll(async () => {
    try {
      config = documentDbConfig();
      const target = resolveDocumentDbTarget(config);
      database = target.database;
      client = new MongoClient(target.uri, target.options);
      await client.connect();
      await client.db(database).command({ ping: 1 });
    } catch (error) {
      throw new Error(`${NOT_READY} ${error instanceof Error ? error.message : ""}`);
    }
  });
  afterAll(async () => {
    await client?.close();
  });
  registerExportContract({
    open: () => createDatasetExporter(config),
    target: (table) => ({ name: table }),
    async rows(table) {
      const found = await client.db(database).listCollections({ name: table.name }, { nameOnly: true }).toArray();
      if (found.length === 0) {
        return [];
      }
      return client.db(database).collection(table.name).find({}, { projection: { _id: 0 } }).sort({ id: 1 }).toArray();
    },
    async drop(table) {
      await client.db(database).collection(table.name).drop().catch(() => undefined);
    },
  });
});

function mongoFixture(config: ConnectionConfig, client: MongoClient, database: string): ExportFixture {
  return {
    open: () => createDatasetExporter(config),
    target: (table) => ({ name: table }),
    async rows(table) {
      const found = await client
        .db(database)
        .listCollections({ name: table.name }, { nameOnly: true })
        .toArray();
      if (found.length === 0) {
        return [];
      }
      return client
        .db(database)
        .collection(table.name)
        .find({}, { projection: { _id: 0 } })
        .sort({ id: 1 })
        .toArray();
    },
    async drop(table) {
      await client.db(database).collection(table.name).drop().catch(() => undefined);
    },
  };
}
