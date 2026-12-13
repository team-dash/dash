import { createConnection, type Connection } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MysqlAdapter } from "@dash/adapter-mysql";
import { generateDataset } from "../generate.ts";
import { NOT_READY, mysqlSeedConfig } from "../test-clusters.ts";
import { MysqlSeedWriter } from "./mysql.ts";
import { ForeignNamespaceError } from "./types.ts";

const AS_OF = new Date("2026-11-01T00:00:00.000Z");
const dataset = generateDataset({ asOf: AS_OF, size: "small" });
const options = { size: "small", asOf: AS_OF };
const config = mysqlSeedConfig();
let admin: Connection;
let writer: MysqlSeedWriter;
let mysqlTablesBefore = 0;
let dashOrdersBefore = 0;

async function connect(): Promise<Connection> {
  return createConnection({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: "dash",
    multipleStatements: false,
  });
}

async function count(sql: string, values: unknown[] = []): Promise<number> {
  const [rows] = await admin.query(sql, values);
  const row = Array.isArray(rows) ? (rows[0] as { n?: number } | undefined) : undefined;
  return Number(row?.n ?? 0);
}

async function fernwayDatabases(): Promise<string[]> {
  const [rows] = await admin.query(
    "SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME REGEXP '^fernway_[a-z0-9_]+$' ORDER BY SCHEMA_NAME",
  );
  return (rows as Array<{ name: string }>).map((row) => row.name);
}

async function dropFernwayDatabases(): Promise<void> {
  for (const name of await fernwayDatabases()) {
    if (!/^fernway_[a-z0-9_]+$/.test(name)) continue;
    await admin.query(`DROP DATABASE \`${name}\``);
  }
}

beforeAll(async () => {
  try {
    admin = await connect();
    await admin.query("SELECT 1 AS ok");
  } catch (error) {
    throw new Error(NOT_READY("MySQL"), { cause: error });
  }
  await dropFernwayDatabases();
  mysqlTablesBefore = await count("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'mysql'");
  dashOrdersBefore = await count("SELECT COUNT(*) AS n FROM dash.orders");
  writer = new MysqlSeedWriter(config);
});

afterAll(async () => {
  await writer?.close();
  if (admin) {
    await dropFernwayDatabases().catch(() => undefined);
    await admin.end();
  }
});

describe("MysqlSeedWriter integration", () => {
  it("writes every domain outside the system schemas, and Dash can read a table", async () => {
    for (const domain of dataset.domains) {
      expect(await writer.inspect(domain)).toEqual({ state: "absent", conflicts: [] });
      const results = await writer.replace(domain, options);
      expect(results).toEqual(domain.tables.map((table) => ({ table: table.name, rows: table.rows.length })));
      expect((await writer.inspect(domain)).state).toBe("owned");
    }
    expect(await fernwayDatabases()).toEqual(dataset.domains.map((domain) => `fernway_${domain.key}`).sort());
    const [manifest] = await admin.query("SELECT seed, JSON_LENGTH(tables) AS n FROM fernway_app.dash_seed_manifest");
    expect(manifest).toEqual([expect.objectContaining({ seed: "fernway" })]);
    const [types] = await admin.query(
      `SELECT COLUMN_NAME AS name, DATA_TYPE AS data_type
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = 'fernway_app' AND TABLE_NAME = 'plans'
         AND COLUMN_NAME IN ('plan_id', 'tier', 'seat_price_usd', 'annual_only')`,
    );
    expect(Object.fromEntries((types as Array<{ name: string; data_type: string }>).map((row) => [row.name, row.data_type]))).toEqual({
      plan_id: "varchar",
      tier: "int",
      seat_price_usd: "decimal",
      annual_only: "tinyint",
    });
    const seededInMysql = await count(
      "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA IN ('mysql', 'sys', 'performance_schema') AND (TABLE_NAME = 'dash_seed_manifest' OR TABLE_NAME LIKE 'fernway%')",
    );
    expect(seededInMysql).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'mysql'")).toBe(mysqlTablesBefore);
    expect(await count("SELECT COUNT(*) AS n FROM dash.orders")).toBe(dashOrdersBefore);

    const adapter = MysqlAdapter.fromConfig({ ...config, database: "dash" });
    try {
      const plans = dataset.domains.find((domain) => domain.key === "app")!.tables.find((table) => table.name === "plans")!;
      const result = await adapter.query({
        resource: "fernway_app.plans",
        columns: ["plan_id"],
        limit: 1,
      });
      expect(plans.rows.map((row) => row.plan_id)).toContain(result.rows[0]?.plan_id);
    } finally {
      await adapter.close();
    }
  });

  it("replaces an owned domain without a second copy of the rows", async () => {
    const crm = dataset.domains.find((domain) => domain.key === "crm")!;
    await writer.replace(crm, options);
    expect(await count("SELECT COUNT(*) AS n FROM fernway_crm.opportunities")).toBe(
      crm.tables.find((table) => table.name === "opportunities")!.rows.length,
    );
  });

  it("refuses a domain database that it did not create and leaves the extra table", async () => {
    await writer.remove("marketing");
    await admin.query("CREATE DATABASE fernway_marketing");
    await admin.query("CREATE TABLE fernway_marketing.budget (id INT)");
    await admin.query("INSERT INTO fernway_marketing.budget VALUES (1)");
    const marketing = dataset.domains.find((domain) => domain.key === "marketing")!;
    await expect(writer.replace(marketing, options)).rejects.toBeInstanceOf(ForeignNamespaceError);
    expect(await count("SELECT COUNT(*) AS n FROM fernway_marketing.budget")).toBe(1);
  });

  it("drops only the owned domain database", async () => {
    expect(await writer.remove("app")).toBe(true);
    const left = await fernwayDatabases();
    expect(left).not.toContain("fernway_app");
    expect(left).toContain("fernway_crm");
    expect(await count("SELECT COUNT(*) AS n FROM fernway_crm.dash_seed_manifest")).toBe(1);
  });
});
