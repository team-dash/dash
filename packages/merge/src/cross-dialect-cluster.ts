import { createClient, type ClickHouseClient } from "@clickhouse/client";
import type { DataAdapter } from "@dash/core";
import { createClickHouseAdapter } from "@dash/adapter-clickhouse";
import { createMongoAdapter } from "@dash/adapter-mongodb";
import { createMysqlAdapter } from "@dash/adapter-mysql";
import { createPostgresAdapter } from "@dash/adapter-postgres";
import { MongoClient, type Collection, type Document } from "mongodb";
import { createConnection, type Connection } from "mysql2/promise";
import pg from "pg";

/** Database for merge rows. Adapter fixture tests keep the `dash` database. */
const MERGE_DATABASE = "merge_cross";

export interface MergeCluster {
  postgres: DataAdapter;
  mysql: DataAdapter;
  mongodb: DataAdapter;
  clickhouse: DataAdapter;
  postgresQuery(text: string, values?: unknown[]): Promise<void>;
  mysqlQuery(text: string, values?: unknown[]): Promise<void>;
  clickhouseCommand(text: string): Promise<void>;
  clickhouseInsert(table: string, values: readonly Record<string, unknown>[]): Promise<void>;
  mongoInsert(collection: string, documents: readonly Record<string, unknown>[]): Promise<void>;
  close(): Promise<void>;
}

interface Endpoint {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

function port(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = Number(raw ?? fallback);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid ${name}: ${raw}`);
  }
  return value;
}

function endpoint(prefix: string, fallbackPort: number, fallbackDatabase = "dash"): Endpoint {
  return {
    host: process.env[`${prefix}_HOST`] ?? "127.0.0.1",
    port: port(`${prefix}_PORT`, fallbackPort),
    database: process.env[`${prefix}_DATABASE`] ?? fallbackDatabase,
    user: process.env[`${prefix}_USER`] ?? "dash",
    password: process.env[`${prefix}_PASSWORD`] ?? "dash",
  };
}

function mongoAuthSource(): string {
  return process.env.DASH_TEST_MONGODB_AUTH_SOURCE ?? "admin";
}

/** Identifiers in DDL are local constants or the cluster user. Reject anything else. */
function sqlName(value: string, label: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

function mongoUri(database: string): string {
  const point = endpoint("DASH_TEST_MONGODB", 27029);
  const user = encodeURIComponent(point.user);
  const password = encodeURIComponent(point.password);
  const authSource = encodeURIComponent(mongoAuthSource());
  return `mongodb://${user}:${password}@${point.host}:${point.port}/${database}?authSource=${authSource}`;
}

async function requireReady(adapter: DataAdapter, label: string): Promise<void> {
  const result = await adapter.testConnection();
  if (!result.ok) {
    throw new Error(
      `${label} test cluster is not ready. Start it with \`pnpm test:services:start\`. ${result.message}`,
    );
  }
}

/**
 * Open the four local clusters and create `merge_cross` on each one.
 * The caller drops that database in `close`.
 */
export async function openMergeCluster(): Promise<MergeCluster> {
  const postgresPoint = endpoint("DASH_TEST_POSTGRES", 54329);
  const mysqlPoint = endpoint("DASH_TEST_MYSQL", 33029);
  const mongoPoint = endpoint("DASH_TEST_MONGODB", 27029);
  const clickhousePoint = endpoint("DASH_TEST_CLICKHOUSE", 18123);

  const postgresAdmin = new pg.Client({
    host: postgresPoint.host,
    port: postgresPoint.port,
    database: postgresPoint.database,
    user: postgresPoint.user,
    password: postgresPoint.password,
  });
  const mysqlAdmin = await createConnection({
    host: mysqlPoint.host,
    port: mysqlPoint.port,
    database: mysqlPoint.database,
    user: mysqlPoint.user,
    password: mysqlPoint.password,
  });
  const mongoAdmin = new MongoClient(mongoUri(mongoPoint.database));
  const clickhouseAdmin = createClient({
    url: `http://${clickhousePoint.host}:${clickhousePoint.port}`,
    username: clickhousePoint.user,
    password: clickhousePoint.password,
    database: clickhousePoint.database,
    request_timeout: 20_000,
  });

  let postgresData: pg.Client | undefined;
  let mysqlData: Connection | undefined;
  let mongoData: MongoClient | undefined;
  let clickhouseData: ClickHouseClient | undefined;
  let postgres: DataAdapter | undefined;
  let mysql: DataAdapter | undefined;
  let mongodb: DataAdapter | undefined;
  let clickhouse: DataAdapter | undefined;

  async function closeQuietly(): Promise<void> {
    await Promise.allSettled([
      postgres?.close(),
      mysql?.close(),
      mongodb?.close(),
      clickhouse?.close(),
      postgresData?.end(),
      mysqlData?.end(),
      mongoData?.close(),
      clickhouseData?.close(),
      postgresAdmin.end(),
      mysqlAdmin.end(),
      mongoAdmin.close(),
      clickhouseAdmin.close(),
    ]);
  }

  try {
    await postgresAdmin.connect();
    await mongoAdmin.connect();
    await postgresAdmin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [MERGE_DATABASE],
    );
    const database = sqlName(MERGE_DATABASE, "merge database");
    const postgresUser = sqlName(postgresPoint.user, "Postgres user");
    await postgresAdmin.query(`DROP DATABASE IF EXISTS ${database}`);
    await postgresAdmin.query(`CREATE DATABASE ${database} OWNER ${postgresUser}`);
    await mysqlAdmin.query(`DROP DATABASE IF EXISTS ${database}`);
    await mysqlAdmin.query(`CREATE DATABASE ${database}`);
    await mongoAdmin.db(database).dropDatabase();
    await clickhouseAdmin.command({ query: `DROP DATABASE IF EXISTS ${database}` });
    await clickhouseAdmin.command({ query: `CREATE DATABASE ${database}` });

    postgresData = new pg.Client({
      host: postgresPoint.host,
      port: postgresPoint.port,
      database: MERGE_DATABASE,
      user: postgresPoint.user,
      password: postgresPoint.password,
    });
    await postgresData.connect();
    mysqlData = await createConnection({
      host: mysqlPoint.host,
      port: mysqlPoint.port,
      database: MERGE_DATABASE,
      user: mysqlPoint.user,
      password: mysqlPoint.password,
      dateStrings: true,
      supportBigNumbers: true,
    });
    mongoData = new MongoClient(mongoUri(MERGE_DATABASE));
    await mongoData.connect();
    clickhouseData = createClient({
      url: `http://${clickhousePoint.host}:${clickhousePoint.port}`,
      username: clickhousePoint.user,
      password: clickhousePoint.password,
      database: MERGE_DATABASE,
      request_timeout: 20_000,
    });

    postgres = createPostgresAdapter({
      kind: "postgres",
      host: postgresPoint.host,
      port: postgresPoint.port,
      database: MERGE_DATABASE,
      user: postgresPoint.user,
      password: postgresPoint.password,
    });
    mysql = createMysqlAdapter({
      kind: "mysql",
      host: mysqlPoint.host,
      port: mysqlPoint.port,
      database: MERGE_DATABASE,
      user: mysqlPoint.user,
      password: mysqlPoint.password,
    });
    mongodb = createMongoAdapter({
      kind: "mongodb",
      host: mongoPoint.host,
      port: mongoPoint.port,
      database: MERGE_DATABASE,
      user: mongoPoint.user,
      password: mongoPoint.password,
      authSource: mongoAuthSource(),
    });
    clickhouse = createClickHouseAdapter({
      kind: "clickhouse",
      host: clickhousePoint.host,
      port: clickhousePoint.port,
      database: MERGE_DATABASE,
      user: clickhousePoint.user,
      password: clickhousePoint.password,
      ssl: false,
    });

    await requireReady(postgres, "PostgreSQL");
    await requireReady(mysql, "MySQL");
    await requireReady(mongodb, "MongoDB");
    await requireReady(clickhouse, "ClickHouse");

    const postgresSeed = postgresData;
    const mysqlSeed = mysqlData;
    const mongoSeed = mongoData;
    const clickhouseSeed = clickhouseData;
    const adapters = { postgres, mysql, mongodb, clickhouse };

    return {
      ...adapters,
      async postgresQuery(text, values) {
        await postgresSeed.query(text, values);
      },
      async mysqlQuery(text, values) {
        await mysqlSeed.query(text, values);
      },
      async clickhouseCommand(text) {
        await clickhouseSeed.command({ query: text });
      },
      async clickhouseInsert(table, values) {
        const name = sqlName(table, "ClickHouse table");
        await clickhouseSeed.insert({
          table: `${database}.${name}`,
          values: [...values],
          format: "JSONEachRow",
        });
      },
      async mongoInsert(collection, documents) {
        const name = sqlName(collection, "MongoDB collection");
        const target: Collection<Document> = mongoSeed.db(database).collection(name);
        await target.insertMany(documents as Document[]);
      },
      async close() {
        await Promise.allSettled([
          adapters.postgres.close(),
          adapters.mysql.close(),
          adapters.mongodb.close(),
          adapters.clickhouse.close(),
          postgresSeed.end(),
          mysqlSeed.end(),
          mongoSeed.close(),
          clickhouseSeed.close(),
        ]);
        await postgresAdmin.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [MERGE_DATABASE],
        );
        await postgresAdmin.query(`DROP DATABASE IF EXISTS ${database}`);
        await mysqlAdmin.query(`DROP DATABASE IF EXISTS ${database}`);
        await mongoAdmin.db(database).dropDatabase();
        await clickhouseAdmin.command({ query: `DROP DATABASE IF EXISTS ${database}` });
        await Promise.allSettled([
          postgresAdmin.end(),
          mysqlAdmin.end(),
          mongoAdmin.close(),
          clickhouseAdmin.close(),
        ]);
      },
    };
  } catch (error) {
    await closeQuietly();
    throw error;
  }
}
