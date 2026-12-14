import { beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlPoolConfig } from "@dash/adapter-mysql";
import type { MysqlConnectionConfig } from "@dash/core";
import { column, type SeedColumn, type SeedDomain, type SeedTable } from "../table.ts";
import { MYSQL_INSERT_BATCH, MysqlSeedWriter, mysqlSqlType, quoteMysqlIdent } from "./mysql.ts";
import { ForeignNamespaceError, MANIFEST } from "./types.ts";

const createPool = vi.hoisted(() => vi.fn());

vi.mock("mysql2/promise", () => ({
  createPool,
}));

const AS_OF = new Date("2026-11-01T00:00:00.000Z");
const OPTIONS = { size: "small", asOf: AS_OF };

interface TableState {
  rows: number;
  manifest: { seed: string; tables: string } | null;
}

class FakeMysql {
  readonly sql: string[] = [];
  readonly batches: Array<{ table: string; count: number }> = [];
  readonly databases = new Map<string, Map<string, TableState>>();
  failMessage: string | undefined;

  async getConnection(): Promise<FakeMysql> {
    return this;
  }

  release(): void {
    return undefined;
  }

  async end(): Promise<void> {
    return undefined;
  }

  async query(sql: string, values: unknown[] = []): Promise<[unknown[], unknown[]]> {
    this.sql.push(sql);
    if (this.failMessage && sql.startsWith("SET ")) throw new Error(this.failMessage);
    if (sql.startsWith("SET ") || sql.startsWith("SELECT RELEASE_LOCK")) return [[], []];
    if (sql.startsWith("SELECT GET_LOCK")) return [[{ locked: 1 }], []];
    if (sql.startsWith("SELECT SCHEMA_NAME")) {
      const name = String(values[0] ?? "");
      return [this.databases.has(name) ? [{ schema_name: name }] : [], []];
    }
    if (sql.startsWith("SELECT TABLE_NAME")) {
      const tables = this.databases.get(String(values[0] ?? ""));
      const names = tables ? [...tables.keys()] : [];
      return [names.map((table_name) => ({ table_name })), []];
    }
    if (sql.startsWith("SELECT COUNT(*) AS n FROM information_schema")) {
      const tables = this.databases.get(String(values[0] ?? ""));
      return [[{ n: tables?.size ?? 0 }], []];
    }
    if (sql.startsWith("CREATE DATABASE")) {
      const name = quoted(sql);
      if (!this.databases.has(name)) this.databases.set(name, new Map());
      return [[], []];
    }
    if (sql.startsWith("DROP DATABASE")) {
      this.databases.delete(quoted(sql));
      return [[], []];
    }
    const [database, table] = qualified(sql);
    if (sql.startsWith("CREATE TABLE")) {
      this.#tables(database).set(table, { rows: 0, manifest: null });
      return [[], []];
    }
    if (sql.startsWith("DROP TABLE")) {
      this.#tables(database).delete(table);
      return [[], []];
    }
    if (sql.startsWith("DELETE FROM")) {
      const current = this.#tables(database).get(table);
      if (current) current.manifest = null;
      return [[], []];
    }
    if (sql.startsWith("INSERT INTO")) {
      if (this.failMessage && table !== MANIFEST) throw new Error(this.failMessage);
      const count = tupleCount(sql);
      this.batches.push({ table, count });
      const current = this.#tables(database).get(table) ?? { rows: 0, manifest: null };
      if (table === MANIFEST) {
        current.manifest = { seed: String(values[0] ?? ""), tables: String(values[3] ?? "") };
        current.rows = 1;
      } else {
        current.rows += count;
      }
      this.#tables(database).set(table, current);
      return [[], []];
    }
    if (sql.startsWith("SELECT COUNT(*)")) {
      return [[{ n: this.#tables(database).get(table)?.rows ?? 0 }], []];
    }
    if (sql.startsWith("SELECT seed, tables")) {
      const current = this.#tables(database).get(table);
      if (!current) {
        const error = new Error("ER_NO_SUCH_TABLE");
        Object.assign(error, { errno: 1146, code: "ER_NO_SUCH_TABLE" });
        throw error;
      }
      return [current.manifest ? [{ seed: current.manifest.seed, tables: current.manifest.tables }] : [], []];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  }

  #tables(database: string): Map<string, TableState> {
    const tables = this.databases.get(database);
    if (!tables) throw new Error(`Missing database ${database}`);
    return tables;
  }
}

function quoted(sql: string): string {
  return /`([a-z0-9_]+)`/.exec(sql)?.[1] ?? "";
}

function qualified(sql: string): [string, string] {
  const match = /`([a-z0-9_]+)`\.`([a-z0-9_]+)`/.exec(sql);
  return [match?.[1] ?? "", match?.[2] ?? ""];
}

function tupleCount(sql: string): number {
  const values = sql.split(" VALUES ")[1] ?? "";
  if (values.length === 0) return 0;
  return values.split("), (").length;
}

function writerFor(fake: FakeMysql, config: MysqlConnectionConfig = baseConfig()): MysqlSeedWriter {
  createPool.mockReturnValue(fake);
  return new MysqlSeedWriter(config);
}

function baseConfig(patch: Partial<MysqlConnectionConfig> = {}): MysqlConnectionConfig {
  return {
    kind: "mysql",
    host: "db.example.com",
    port: 3306,
    database: "mysql",
    user: "admin",
    password: "secret-value",
    ssl: true,
    sslAcceptSelfSigned: true,
    ...patch,
  };
}

function tiny(rows: number, extra: Partial<SeedTable> = {}): SeedDomain {
  const table: SeedTable = {
    name: "plans",
    description: "Plans.",
    primaryKey: ["plan_id"],
    indexes: [["name"]],
    columns: [
      column("plan_id", "string", "Plan id."),
      column("name", "string", "Plan name."),
      column("seats", "integer", "Seat count."),
      column("price", "decimal", "Seat price.", { scale: 2 }),
      column("annual_only", "boolean", "Annual flag."),
      column("start_on", "date", "Start date."),
      column("created_at", "timestamp", "Create time."),
      column("meta", "json", "Extra fields.", { nullable: true }),
      column("note", "string", "Long note.", { nullable: true }),
    ],
    rows: Array.from({ length: rows }, (_, index) => ({
      plan_id: `p${index}`,
      name: "Pro",
      seats: index,
      price: 12.5,
      annual_only: index % 2 === 0,
      start_on: "2026-01-01",
      created_at: AS_OF,
      meta: { tier: index },
      note: index === 0 ? "x".repeat(600) : null,
    })),
    ...extra,
  };
  return {
    key: "app",
    label: "Product database",
    description: "Product.",
    tables: [table],
  };
}

describe("mysqlSqlType", () => {
  const cases: Array<[SeedColumn, string]> = [
    [column("name", "string", "Name."), "VARCHAR(255)"],
    [column("seats", "integer", "Seats."), "INT"],
    [column("price", "decimal", "Price.", { scale: 2 }), "DECIMAL(18, 2)"],
    [column("rate", "decimal", "Rate.", { scale: 4 }), "DECIMAL(18, 4)"],
    [column("annual_only", "boolean", "Flag."), "TINYINT(1)"],
    [column("start_on", "date", "Start."), "DATE"],
    [column("created_at", "timestamp", "Time."), "DATETIME(3)"],
    [column("meta", "json", "Meta."), "JSON"],
  ];

  it.each(cases)("maps %s", (seedColumn, typeName) => {
    expect(mysqlSqlType(seedColumn)).toBe(typeName);
  });

  it("uses TEXT for a long string and VARCHAR for a short key", () => {
    expect(mysqlSqlType(column("note", "string", "Note."), "text")).toBe("TEXT");
    expect(mysqlSqlType(column("plan_id", "string", "Id."), "varchar", 8)).toBe("VARCHAR(8)");
    expect(quoteMysqlIdent("fernway_app")).toBe("`fernway_app`");
    expect(() => quoteMysqlIdent("fernway-app")).toThrow(/Unsafe identifier/);
    expect(() => mysqlSqlType(column("price", "decimal", "Price.", { scale: 12 }))).toThrow(/Unsafe decimal scale/);
  });
});

describe("MysqlSeedWriter", () => {
  let fake: FakeMysql;

  beforeEach(() => {
    fake = new FakeMysql();
    createPool.mockReset();
    createPool.mockReturnValue(fake);
  });

  it("reuses the adapter TLS settings and does not select a system database", () => {
    const config = baseConfig();
    writerFor(fake, config);
    const expected = mysqlPoolConfig(config);
    const passed = createPool.mock.calls[0]?.[0] as { database?: string; ssl?: { rejectUnauthorized?: boolean }; password?: string };
    expect(passed.database).toBeUndefined();
    expect(passed.ssl).toEqual(expected.ssl);
    expect(passed.ssl && typeof passed.ssl === "object" ? passed.ssl.rejectUnauthorized : undefined).toBe(false);
    expect(passed.password).toBe("secret-value");
  });

  it("creates the domain database, maps types, and inserts in batches of 400", async () => {
    const writer = writerFor(fake);
    const domain = tiny(MYSQL_INSERT_BATCH + 1);
    expect(await writer.inspect(domain)).toEqual({ state: "absent", conflicts: [] });
    const batches: number[] = [];
    const results = await writer.replace(domain, { ...OPTIONS, onBatch: (rows) => batches.push(rows) });
    expect(results).toEqual([{ table: "plans", rows: MYSQL_INSERT_BATCH + 1 }]);
    expect(batches).toEqual([MYSQL_INSERT_BATCH, 1]);
    expect(fake.batches.filter((item) => item.table === "plans").map((item) => item.count)).toEqual([MYSQL_INSERT_BATCH, 1]);
    const create = fake.sql.find((sql) => sql.startsWith("CREATE TABLE `fernway_app`.`plans`"));
    expect(create).toContain("`plan_id` VARCHAR(4) NOT NULL");
    expect(create).toContain("`name` VARCHAR(3) NOT NULL");
    expect(create).toContain("`seats` INT NOT NULL");
    expect(create).toContain("`price` DECIMAL(18, 2) NOT NULL");
    expect(create).toContain("`annual_only` TINYINT(1) NOT NULL");
    expect(create).toContain("`start_on` DATE NOT NULL");
    expect(create).toContain("`created_at` DATETIME(3) NOT NULL");
    expect(create).toContain("`meta` JSON NULL");
    expect(create).toContain("`note` TEXT NULL");
    expect(create).toContain("PRIMARY KEY (`plan_id`)");
    expect(create).toContain("INDEX `plans_idx_1` (`name`)");
    expect(fake.sql.some((sql) => sql.startsWith("CREATE DATABASE IF NOT EXISTS `fernway_app`"))).toBe(true);
    expect(fake.sql.some((sql) => sql.startsWith("CREATE TABLE `fernway_app`.`dash_seed_manifest`"))).toBe(true);
    const manifestAt = fake.sql.findIndex((sql) => sql.startsWith("INSERT INTO `fernway_app`.`dash_seed_manifest`"));
    const dataAt = fake.sql.findIndex((sql) => sql.startsWith("INSERT INTO `fernway_app`.`plans`"));
    expect(manifestAt).toBeGreaterThan(-1);
    expect(dataAt).toBeGreaterThan(manifestAt);
    const insert = fake.sql.find((sql) => sql.startsWith("INSERT INTO `fernway_app`.`plans`")) ?? "";
    expect(insert.startsWith("INSERT INTO `fernway_app`.`plans`")).toBe(true);
    expect(writerWritesSystem(fake)).toBe(false);
    expect((await writer.inspect(domain)).state).toBe("owned");
    await writer.close();
  });

  it("replaces an owned domain and keeps a table that it does not own", async () => {
    const writer = writerFor(fake);
    const domain = tiny(2);
    await writer.replace(domain, OPTIONS);
    fake.databases.get("fernway_app")?.set("budget", { rows: 1, manifest: null });
    await writer.replace(domain, OPTIONS);
    expect(fake.databases.get("fernway_app")?.get("plans")?.rows).toBe(2);
    expect(fake.databases.get("fernway_app")?.get("budget")?.rows).toBe(1);
    expect(await writer.remove("app")).toBe(true);
    expect(fake.databases.has("fernway_app")).toBe(true);
    expect([...(fake.databases.get("fernway_app")?.keys() ?? [])]).toEqual(["budget"]);
    fake.databases.get("fernway_app")?.delete("budget");
    expect(await writer.remove("app")).toBe(false);
  });

  it("keeps a user table and the ownership marker when a later seed must write", async () => {
    const writer = writerFor(fake);
    const domain = tiny(1);
    await writer.replace(domain, OPTIONS);
    fake.databases.get("fernway_app")?.set("budget", { rows: 1, manifest: null });
    expect(await writer.remove("app", { retainOwnership: true })).toBe(true);
    expect(fake.databases.get("fernway_app")?.get("budget")?.rows).toBe(1);
    expect((await writer.inspect(domain)).state).toBe("owned");
    await writer.replace(domain, OPTIONS);
    expect(fake.databases.get("fernway_app")?.get("budget")?.rows).toBe(1);
    expect(fake.databases.get("fernway_app")?.get("plans")?.rows).toBe(1);
    await writer.close();
  });

  it("refuses a database that holds a seed table it did not create", async () => {
    const writer = writerFor(fake);
    fake.databases.set("fernway_app", new Map([["plans", { rows: 1, manifest: null }]]));
    const domain = tiny(1);
    await expect(writer.replace(domain, OPTIONS)).rejects.toBeInstanceOf(ForeignNamespaceError);
    expect(fake.databases.get("fernway_app")?.get("plans")?.rows).toBe(1);
    expect(fake.sql.some((sql) => sql.startsWith("INSERT INTO"))).toBe(false);
  });

  it("hides the password when the driver reports it", async () => {
    fake.failMessage = "access denied for secret-value";
    const writer = writerFor(fake);
    await expect(writer.replace(tiny(1), OPTIONS)).rejects.toThrow("access denied for [redacted]");
  });
});

function writerWritesSystem(fake: FakeMysql): boolean {
  return fake.sql.some((sql) => /`(mysql|sys|information_schema|performance_schema)`/.test(sql));
}
