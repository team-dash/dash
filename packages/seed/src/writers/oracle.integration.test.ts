import { afterAll, beforeAll, describe, expect, it } from "vitest";
import oracledb from "oracledb";
import { OracleAdapter } from "@dash/adapter-oracle";
import { generateDataset } from "../generate.ts";
import { NOT_READY, oracleSeedConfig } from "../test-clusters.ts";
import { OracleSeedWriter } from "./oracle.ts";
import { ForeignNamespaceError } from "./types.ts";

const AS_OF = new Date("2026-11-01T00:00:00.000Z");
const dataset = generateDataset({ asOf: AS_OF, size: "small" });
const options = { size: "small", asOf: AS_OF };
const config = oracleSeedConfig();
let writer: OracleSeedWriter;

function connectString(): string {
  return `${config.host}:${config.port ?? 1521}/${config.database}`;
}

async function connect(user: string, password: string): Promise<oracledb.Connection> {
  return oracledb.getConnection({ user, password, connectString: connectString() });
}

async function seedConnection(): Promise<oracledb.Connection> {
  return connect(config.user ?? "fernway", config.password ?? "");
}

async function dropSeedTables(connection: oracledb.Connection): Promise<void> {
  const listed = await connection.execute(
    "SELECT table_name FROM user_tables WHERE table_name LIKE :prefix ESCAPE '\\'",
    { prefix: "FERNWAY\\_%" },
    { outFormat: oracledb.OUT_FORMAT_OBJECT },
  );
  for (const row of (listed.rows ?? []) as Array<Record<string, unknown>>) {
    const name = String(row.TABLE_NAME ?? "");
    if (!/^FERNWAY_[A-Z0-9_]+$/.test(name)) continue;
    await connection.execute(`DROP TABLE "${name}" PURGE`);
  }
}

async function columnType(
  connection: oracledb.Connection,
  table: string,
  column: string,
): Promise<{ data_type: string; precision: number | null; scale: number | null }> {
  const result = await connection.execute(
    `SELECT data_type, data_precision, data_scale
     FROM user_tab_columns
     WHERE table_name = :table_name AND column_name = :column_name`,
    { table_name: table, column_name: column },
    { outFormat: oracledb.OUT_FORMAT_OBJECT },
  );
  const row = (result.rows?.[0] ?? {}) as Record<string, unknown>;
  return {
    data_type: String(row.DATA_TYPE ?? ""),
    precision: row.DATA_PRECISION === null || row.DATA_PRECISION === undefined ? null : Number(row.DATA_PRECISION),
    scale: row.DATA_SCALE === null || row.DATA_SCALE === undefined ? null : Number(row.DATA_SCALE),
  };
}

async function countRows(connection: oracledb.Connection, table: string): Promise<number> {
  const result = await connection.execute(`SELECT COUNT(*) AS n FROM "${table}"`, [], { outFormat: oracledb.OUT_FORMAT_OBJECT });
  const row = (result.rows?.[0] ?? {}) as Record<string, unknown>;
  return Number(row.N);
}

beforeAll(async () => {
  let connection: oracledb.Connection | undefined;
  try {
    connection = await seedConnection();
  } catch (error) {
    throw new Error(NOT_READY("Oracle"), { cause: error });
  }
  try {
    await dropSeedTables(connection);
  } finally {
    await connection.close();
  }
  writer = new OracleSeedWriter(config);
});

afterAll(async () => {
  await writer?.close();
  const connection = await seedConnection().catch(() => undefined);
  if (!connection) return;
  try {
    await dropSeedTables(connection);
  } finally {
    await connection.close();
  }
});

describe("OracleSeedWriter on the test cluster", () => {
  it("writes every domain, and Dash reads a table through the adapter", async () => {
    for (const domain of dataset.domains) {
      expect(await writer.inspect(domain)).toEqual({ state: "absent", conflicts: [] });
      const results = await writer.replace(domain, options);
      expect(results).toEqual(domain.tables.map((table) => ({ table: table.name, rows: table.rows.length })));
      expect((await writer.inspect(domain)).state).toBe("owned");
    }

    const support = dataset.domains.find((domain) => domain.key === "support")!;
    const last = support.tables.at(-1)!;
    const committed = await seedConnection();
    try {
      expect(await countRows(committed, `FERNWAY_SUPPORT_${last.name.toUpperCase()}`)).toBe(last.rows.length);
    } finally {
      await committed.close();
    }

    const connection = await seedConnection();
    try {
      const money = await columnType(connection, "FERNWAY_APP_ACCOUNTS", "MRR_USD");
      expect(money).toMatchObject({ data_type: "NUMBER", precision: 18, scale: 2 });
      const flag = await columnType(connection, "FERNWAY_APP_ACCOUNTS", "SALES_LED");
      expect(flag.data_type).toBe("BOOLEAN");
      const created = await columnType(connection, "FERNWAY_APP_ACCOUNTS", "CREATED_AT");
      expect(created.data_type).toContain("TIMESTAMP");
      expect(created.data_type).toContain("TIME ZONE");
      const week = await columnType(connection, "FERNWAY_APP_MART_SIGNUPS_WEEKLY", "WEEK_START");
      expect(week.data_type).toBe("DATE");
      const seats = await columnType(connection, "FERNWAY_BILLING_INVOICES", "SUBTOTAL");
      expect(seats).toMatchObject({ data_type: "NUMBER", precision: 10 });
    } finally {
      await connection.close();
    }

    const adapter = OracleAdapter.fromConfig(config);
    try {
      const plans = dataset.domains.find((domain) => domain.key === "app")!.tables.find((table) => table.name === "plans")!;
      const result = await adapter.query({
        resource: "fernway_app_plans",
        columns: ["plan_id"],
        orderBy: [{ column: "plan_id", direction: "asc" }],
        limit: 10,
      });
      expect(result.rows.map((row) => row.PLAN_ID)).toEqual(plans.rows.map((row) => row.plan_id).sort());
      const schema = await adapter.introspectSchema();
      expect(schema.resources.some((resource) => resource.name === "FERNWAY_APP_PLANS")).toBe(true);
      expect(schema.resources.some((resource) => resource.name === "ORDERS")).toBe(false);
    } finally {
      await adapter.close();
    }

    const dash = await connect(process.env.DASH_TEST_ORACLE_USER ?? "dash", process.env.DASH_TEST_ORACLE_PASSWORD ?? "Dash_test1");
    try {
      expect(await countRows(dash, "ORDERS")).toBe(5);
    } finally {
      await dash.close();
    }
  }, 300_000);

  it("replaces an owned domain without duplicate rows", async () => {
    const crm = dataset.domains.find((domain) => domain.key === "crm")!;
    await writer.replace(crm, options);
    const connection = await seedConnection();
    try {
      const expected = crm.tables.find((table) => table.name === "opportunities")!.rows.length;
      expect(await countRows(connection, "FERNWAY_CRM_OPPORTUNITIES")).toBe(expected);
    } finally {
      await connection.close();
    }
  }, 180_000);

  it("keeps a table that someone added, and removal leaves that table", async () => {
    const connection = await seedConnection();
    try {
      await connection.execute("CREATE TABLE fernway_crm_territory_notes (id NUMBER(10))");
      await connection.execute("INSERT INTO fernway_crm_territory_notes (id) VALUES (7)");
      await connection.commit();
    } finally {
      await connection.close();
    }
    const crm = dataset.domains.find((domain) => domain.key === "crm")!;
    await writer.replace(crm, options);
    expect(await writer.remove("crm")).toBe(true);
    const check = await seedConnection();
    try {
      expect(await countRows(check, "FERNWAY_CRM_TERRITORY_NOTES")).toBe(1);
      const left = await check.execute(
        "SELECT table_name FROM user_tables WHERE table_name LIKE :prefix ESCAPE '\\'",
        { prefix: "FERNWAY\\_CRM\\_%" },
        { outFormat: oracledb.OUT_FORMAT_OBJECT },
      );
      const names = ((left.rows ?? []) as Array<Record<string, unknown>>).map((row) => String(row.TABLE_NAME));
      expect(names).toEqual(["FERNWAY_CRM_TERRITORY_NOTES"]);
    } finally {
      await check.close();
    }
    expect(await writer.inspect(crm)).toEqual({ state: "absent", conflicts: [] });
  }, 180_000);

  it("refuses a seed table that the manifest does not list", async () => {
    expect(await writer.remove("marketing")).toBe(true);
    const connection = await seedConnection();
    try {
      await connection.execute("CREATE TABLE fernway_marketing_campaigns (id NUMBER(10))");
      await connection.execute("INSERT INTO fernway_marketing_campaigns (id) VALUES (1)");
      await connection.commit();
    } finally {
      await connection.close();
    }
    const marketing = dataset.domains.find((domain) => domain.key === "marketing")!;
    expect(await writer.inspect(marketing)).toEqual({ state: "foreign", conflicts: ["fernway_marketing_campaigns"] });
    await expect(writer.replace(marketing, options)).rejects.toBeInstanceOf(ForeignNamespaceError);
    const check = await seedConnection();
    try {
      expect(await countRows(check, "FERNWAY_MARKETING_CAMPAIGNS")).toBe(1);
    } finally {
      await check.close();
    }
  });
});
