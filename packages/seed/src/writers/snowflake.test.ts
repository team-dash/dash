import { beforeEach, describe, expect, it, vi } from "vitest";
import { compileSelect } from "@dash/adapter-snowflake";
import type { SnowflakeConnectionConfig } from "@dash/core";
import { resourceName } from "../plan.ts";
import { column, type SeedColumn, type SeedDomain, type SeedTable } from "../table.ts";
import { createSeedWriter } from "./index.ts";
import {
  SNOWFLAKE_INSERT_ROW_CAP,
  SnowflakeSeedWriter,
  assertFernwaySchema,
  snowflakeCreateTableSql,
  snowflakeDatabaseName,
  snowflakeInserts,
  snowflakeLiteral,
  snowflakeObject,
  snowflakeSqlType,
} from "./snowflake.ts";
import { ForeignNamespaceError, MANIFEST, RowCountError } from "./types.ts";

const createSnowflakeHttpClient = vi.hoisted(() => vi.fn());

vi.mock("@dash/adapter-snowflake", async () => {
  const actual = await vi.importActual<typeof import("@dash/adapter-snowflake")>("@dash/adapter-snowflake");
  return { ...actual, createSnowflakeHttpClient };
});

const AS_OF = new Date("2026-11-01T00:00:00.000Z");
const OPTIONS = { size: "small", asOf: AS_OF };
const SESSION_SQL =
  "ALTER SESSION SET STATEMENT_TIMEOUT_IN_SECONDS = 120, LOCK_TIMEOUT = 30, ABORT_DETACHED_QUERY = TRUE, QUERY_TAG = 'dash-seed'";

interface TableState {
  rows: number;
  manifest: { seed: string; tables: string } | null;
}

class FakeSnowflake {
  readonly sql: string[] = [];
  readonly schemas = new Map<string, Map<string, TableState>>();
  failMessage: string | undefined;
  closed = false;
  /** When set, SELECT of the manifest throws this message. */
  missingManifest = false;
  /** Add this number to every COUNT result. */
  countOffset = 0;

  async query(sql: string): Promise<{ rows: Record<string, unknown>[] }> {
    this.sql.push(sql);
    if (sql.startsWith("ALTER SESSION")) return { rows: [] };
    if (sql.includes("information_schema.tables")) {
      const schema = /table_schema = '([A-Z0-9_]+)'/.exec(sql)?.[1] ?? "";
      const tables = this.schemas.get(schema);
      const names = tables ? [...tables.keys()] : [];
      return { rows: names.map((name) => ({ TABLE_NAME: name })) };
    }
    if (sql.startsWith("CREATE SCHEMA")) {
      const name = schemaFrom(sql, "CREATE SCHEMA IF NOT EXISTS");
      if (!this.schemas.has(name)) this.schemas.set(name, new Map());
      return { rows: [] };
    }
    if (sql.startsWith("DROP SCHEMA")) {
      this.schemas.delete(schemaFrom(sql, "DROP SCHEMA IF EXISTS"));
      return { rows: [] };
    }
    const parts = qualified(sql);
    if (!parts) throw new Error(`Unexpected SQL: ${sql}`);
    const tables = this.#tables(parts.schema);
    if (sql.startsWith("CREATE TABLE")) {
      if (tables.has(parts.table)) throw new Error(`Object ${parts.table} already exists`);
      tables.set(parts.table, { rows: 0, manifest: null });
      return { rows: [] };
    }
    if (sql.startsWith("DROP TABLE")) {
      tables.delete(parts.table);
      return { rows: [] };
    }
    if (sql.startsWith("DELETE FROM")) {
      const current = tables.get(parts.table);
      if (current) current.manifest = null;
      return { rows: [] };
    }
    if (sql.startsWith("INSERT INTO")) {
      if (this.failMessage && parts.table !== "DASH_SEED_MANIFEST") throw new Error(this.failMessage);
      const current = tables.get(parts.table) ?? { rows: 0, manifest: null };
      if (parts.table === "DASH_SEED_MANIFEST") {
        current.manifest = manifestValues(sql);
        current.rows = 1;
      } else {
        current.rows += tupleCount(sql);
      }
      tables.set(parts.table, current);
      return { rows: [] };
    }
    if (sql.startsWith("SELECT COUNT(*)")) {
      const rows = tables.get(parts.table)?.rows ?? 0;
      return { rows: [{ N: String(rows + this.countOffset) }] };
    }
    if (sql.startsWith("SELECT seed, tables")) {
      if (this.missingManifest) throw new Error("SQL compilation error: Object does not exist or not authorized.");
      const current = tables.get(parts.table);
      if (!current?.manifest) return { rows: [] };
      return { rows: [{ SEED: current.manifest.seed, TABLES: current.manifest.tables }] };
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  }

  async end(): Promise<void> {
    this.closed = true;
  }

  #tables(schema: string): Map<string, TableState> {
    const tables = this.schemas.get(schema);
    if (!tables) throw new Error(`Missing schema ${schema}`);
    return tables;
  }
}

function schemaFrom(sql: string, prefix: string): string {
  const match = new RegExp(`${prefix} [A-Za-z0-9_]+\\.([A-Za-z0-9_]+)`).exec(sql);
  return (match?.[1] ?? "").toUpperCase();
}

function qualified(sql: string): { schema: string; table: string } | undefined {
  const match = /([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)/.exec(sql);
  if (!match || match[2]?.toUpperCase() === "INFORMATION_SCHEMA") return undefined;
  return { schema: match[2]!.toUpperCase(), table: match[3]!.toUpperCase() };
}

function tupleCount(sql: string): number {
  const values = sql.split(" VALUES ")[1] ?? "";
  if (values.length === 0) return 0;
  return values.split("), (").length;
}

function manifestValues(sql: string): { seed: string; tables: string } {
  return {
    seed: /VALUES \('([^']+)'/.exec(sql)?.[1] ?? "",
    tables: /(\[[^\]]*\])/.exec(sql)?.[1] ?? "[]",
  };
}

function baseConfig(patch: Partial<SnowflakeConnectionConfig> = {}): SnowflakeConnectionConfig {
  return {
    kind: "snowflake",
    account: "xy12345.us-east-1",
    user: "analyst",
    password: "secret-value",
    warehouse: "DASH_WH",
    database: "DASH_DEMO",
    schema: "PUBLIC",
    role: "DASH_ROLE",
    ...patch,
  };
}

function writerFor(fake: FakeSnowflake, config: SnowflakeConnectionConfig = baseConfig()): SnowflakeSeedWriter {
  createSnowflakeHttpClient.mockReturnValue(fake);
  return new SnowflakeSeedWriter(config);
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
    ],
    rows: Array.from({ length: rows }, (_, index) => ({
      plan_id: `p${index}`,
      name: index === 0 ? "O'Brien" : "Pro",
      seats: index,
      price: 12.5,
      annual_only: index % 2 === 0,
      start_on: "2026-01-02",
      created_at: new Date("2026-11-01T03:04:05.006Z"),
      meta: index % 2 === 0 ? null : { n: index },
    })),
    ...extra,
  };
  return { key: "app", label: "Product database", description: "Product.", tables: [table] };
}

function writesOutsideFernway(sql: readonly string[]): boolean {
  return sql.some((statement) => {
    if (statement.startsWith("ALTER SESSION") || statement.includes("information_schema")) return false;
    return /^(CREATE |DROP |INSERT |DELETE )/.test(statement) && !statement.includes("fernway_");
  });
}

describe("snowflake SQL", () => {
  const cases: Array<[SeedColumn, string]> = [
    [column("name", "string", "Name."), "VARCHAR"],
    [column("seats", "integer", "Seats."), "NUMBER(10, 0)"],
    [column("price", "decimal", "Price.", { scale: 2 }), "NUMBER(18, 2)"],
    [column("rate", "decimal", "Rate.", { scale: 4 }), "NUMBER(18, 4)"],
    [column("annual_only", "boolean", "Flag."), "BOOLEAN"],
    [column("start_on", "date", "Start."), "DATE"],
    [column("created_at", "timestamp", "Time."), "TIMESTAMP_NTZ"],
    [column("meta", "json", "Meta."), "VARIANT"],
  ];

  it.each(cases)("maps %s", (seedColumn, typeName) => {
    expect(snowflakeSqlType(seedColumn)).toBe(typeName);
  });

  it("builds unquoted names, literals, and one multi-row INSERT", () => {
    const domain = tiny(2);
    const table = domain.tables[0]!;
    expect(snowflakeObject("fernway_app")).toBe("fernway_app");
    expect(snowflakeDatabaseName(" dash_demo ")).toBe("dash_demo");
    expect(assertFernwaySchema("fernway_finance")).toBe("fernway_finance");
    expect(() => snowflakeObject("fernway-app")).toThrow(/Unsafe identifier/);
    expect(() => snowflakeDatabaseName("SNOWFLAKE")).toThrow(/Refusing to write in the SNOWFLAKE database/);
    expect(() => assertFernwaySchema("PUBLIC")).toThrow(/Refusing to write in the PUBLIC schema/);
    expect(() => snowflakeSqlType(column("price", "decimal", "Price.", { scale: 12 }))).toThrow(/Unsafe decimal scale/);
    expect(snowflakeLiteral(column("name", "string", "Name."), null)).toBe("NULL");
    expect(snowflakeLiteral(column("name", "string", "Name."), "O'Brien")).toBe("'O''Brien'");
    expect(snowflakeLiteral(column("annual_only", "boolean", "Flag."), false)).toBe("FALSE");
    expect(snowflakeLiteral(column("start_on", "date", "Start."), "2026-01-02")).toBe("DATE '2026-01-02'");
    expect(snowflakeLiteral(column("created_at", "timestamp", "Time."), new Date("2026-11-01T03:04:05.006Z"))).toBe(
      "TO_TIMESTAMP_NTZ('2026-11-01 03:04:05.006')",
    );
    expect(snowflakeLiteral(column("meta", "json", "Meta."), { note: "a'b" })).toBe(`PARSE_JSON('{"note":"a''b"}')`);
    const created = snowflakeCreateTableSql("DASH_DEMO", "fernway_app", table);
    expect(created).toContain("CREATE TABLE DASH_DEMO.fernway_app.plans");
    expect(created).toContain("plan_id VARCHAR NOT NULL");
    expect(created).toContain("price NUMBER(18, 2) NOT NULL");
    expect(created).toContain("annual_only BOOLEAN NOT NULL");
    expect(created).toContain("meta VARIANT NULL");
    expect(created).toContain("PRIMARY KEY (plan_id)");
    expect(created).not.toContain("INDEX");
    const inserts = snowflakeInserts("DASH_DEMO", "fernway_app", table);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.rows).toBe(2);
    expect(inserts[0]?.sql.startsWith("INSERT INTO DASH_DEMO.fernway_app.plans")).toBe(true);
    expect(inserts[0]?.sql).toContain("'O''Brien'");
    expect(inserts[0]?.sql).toContain("NULL");
    expect(inserts[0]?.sql.split("), (").length).toBe(2);
    expect(snowflakeInserts("DASH_DEMO", "fernway_app", { ...table, rows: [] })).toEqual([]);
  });

  it("splits a large table into batches under the row cap and the text cap", () => {
    const wide = tiny(SNOWFLAKE_INSERT_ROW_CAP + 1);
    const batches = snowflakeInserts("DASH_DEMO", "fernway_app", wide.tables[0]!);
    expect(batches.map((item) => item.rows)).toEqual([SNOWFLAKE_INSERT_ROW_CAP, 1]);
    const heavy = tiny(2);
    heavy.tables[0]!.rows = [
      { ...heavy.tables[0]!.rows[0]!, name: "a".repeat(400_000) },
      { ...heavy.tables[0]!.rows[1]!, name: "b".repeat(400_000) },
    ];
    expect(snowflakeInserts("DASH_DEMO", "fernway_app", heavy.tables[0]!).map((item) => item.rows)).toEqual([1, 1]);
    const columns = Array.from({ length: 20 }, (_, index) => column(`c_${index}`, "integer", "Value."));
    const wideTable: SeedTable = {
      name: "wide",
      description: "Wide.",
      columns,
      rows: Array.from({ length: 900 }, () => Object.fromEntries(columns.map((item) => [item.name, 1]))),
    };
    const wideBatches = snowflakeInserts("DASH_DEMO", "fernway_app", wideTable);
    expect(wideBatches.map((item) => item.rows)).toEqual([800, 100]);
    expect(wideBatches.every((item) => item.rows * columns.length <= 16_000)).toBe(true);
  });

  it("uses the schema.table name that the adapter queries", () => {
    const resource = resourceName("snowflake", "finance", "kpi_monthly");
    expect(resource).toBe("fernway_finance.kpi_monthly");
    const compiled = compileSelect({ resource, columns: ["month"], limit: 10 });
    expect(compiled.text).toContain('IDENTIFIER(?) AS "month"');
    expect(compiled.text).toContain("FROM IDENTIFIER(?).IDENTIFIER(?)");
    expect(compiled.values).toEqual(["month", "fernway_finance", "kpi_monthly", 10, 0]);
  });
});

describe("SnowflakeSeedWriter", () => {
  let fake: FakeSnowflake;

  beforeEach(() => {
    fake = new FakeSnowflake();
    createSnowflakeHttpClient.mockReset();
    createSnowflakeHttpClient.mockReturnValue(fake);
  });

  it("opens the saved session and loads each table in batches", async () => {
    const writer = writerFor(fake);
    const domain = tiny(SNOWFLAKE_INSERT_ROW_CAP + 1);
    expect(await writer.inspect(domain)).toEqual({ state: "absent", conflicts: [] });
    const batches: number[] = [];
    const results = await writer.replace(domain, { ...OPTIONS, onBatch: (rows) => batches.push(rows) });
    expect(results).toEqual([{ table: "plans", rows: SNOWFLAKE_INSERT_ROW_CAP + 1 }]);
    expect(batches).toEqual([SNOWFLAKE_INSERT_ROW_CAP, 1]);
    expect(fake.sql[0]).toBe(SESSION_SQL);
    expect(fake.sql.filter((sql) => sql === SESSION_SQL)).toHaveLength(1);
    const create = fake.sql.find((sql) => sql.startsWith("CREATE TABLE DASH_DEMO.fernway_app.plans"));
    expect(create).toBe(snowflakeCreateTableSql("DASH_DEMO", "fernway_app", domain.tables[0]!));
    expect(fake.sql.some((sql) => sql.startsWith("CREATE SCHEMA IF NOT EXISTS DASH_DEMO.fernway_app"))).toBe(true);
    expect(fake.sql.some((sql) => sql.startsWith("CREATE TABLE DASH_DEMO.fernway_app.dash_seed_manifest"))).toBe(true);
    const manifestAt = fake.sql.findIndex((sql) => sql.startsWith("INSERT INTO DASH_DEMO.fernway_app.dash_seed_manifest"));
    const dataAt = fake.sql.findIndex((sql) => sql.startsWith("INSERT INTO DASH_DEMO.fernway_app.plans"));
    expect(manifestAt).toBeGreaterThan(-1);
    expect(dataAt).toBeGreaterThan(manifestAt);
    expect(fake.sql.some((sql) => /CREATE WAREHOUSE|ALTER WAREHOUSE|PUT |COPY INTO/i.test(sql))).toBe(false);
    expect(writesOutsideFernway(fake.sql)).toBe(false);
    expect((await writer.inspect(domain)).state).toBe("owned");
    const passed = createSnowflakeHttpClient.mock.calls[0]?.[0] as {
      account: string;
      username: string;
      password: string;
      warehouse: string;
      database: string;
      schema: string;
      role: string;
      timeoutMs: number;
    };
    expect(passed).toMatchObject({
      account: "xy12345.us-east-1",
      username: "analyst",
      password: "secret-value",
      warehouse: "DASH_WH",
      database: "DASH_DEMO",
      schema: "PUBLIC",
      role: "DASH_ROLE",
      timeoutMs: 120_000,
    });
    expect(createSnowflakeHttpClient).toHaveBeenCalledTimes(1);
    expect(await writer.remove("app")).toBe(true);
    expect(fake.schemas.has("FERNWAY_APP")).toBe(false);
    expect(await writer.remove("app")).toBe(false);
    await writer.close();
    expect(fake.closed).toBe(true);
  });

  it("reads a connection string and does not duplicate rows on a second run", async () => {
    const writer = writerFor(
      fake,
      baseConfig({
        connectionString: "snowflake://analyst:secret-value@xy12345.us-east-1/DASH_DEMO/PUBLIC?warehouse=DASH_WH&role=DASH_ROLE",
        password: undefined,
        account: undefined,
        user: undefined,
        warehouse: undefined,
        database: undefined,
      }),
    );
    const domain = tiny(2);
    await writer.replace(domain, OPTIONS);
    await writer.replace(domain, OPTIONS);
    expect(fake.schemas.get("FERNWAY_APP")?.get("PLANS")?.rows).toBe(2);
    expect(fake.sql.filter((sql) => sql === SESSION_SQL)).toHaveLength(1);
    expect(createSnowflakeHttpClient).toHaveBeenCalledTimes(1);
    fake.schemas.get("FERNWAY_APP")?.set("BUDGET", { rows: 1, manifest: null });
    await writer.replace(domain, OPTIONS);
    expect(fake.schemas.get("FERNWAY_APP")?.get("PLANS")?.rows).toBe(2);
    expect(fake.schemas.get("FERNWAY_APP")?.get("BUDGET")?.rows).toBe(1);
    expect(await writer.remove("app")).toBe(true);
    expect([...(fake.schemas.get("FERNWAY_APP")?.keys() ?? [])]).toEqual(["BUDGET"]);
    fake.schemas.get("FERNWAY_APP")?.delete("BUDGET");
    expect(await writer.remove("app")).toBe(false);
  });

  it("does not drop a schema it does not own", async () => {
    fake.schemas.set("FERNWAY_APP", new Map([["PLANS", { rows: 4, manifest: null }]]));
    const writer = writerFor(fake);
    await expect(writer.remove("app")).rejects.toBeInstanceOf(ForeignNamespaceError);
    expect(fake.schemas.get("FERNWAY_APP")?.get("PLANS")?.rows).toBe(4);
    expect(fake.sql.some((sql) => sql.startsWith("DROP"))).toBe(false);
  });

  it("refuses a schema that holds a seed table it did not create", async () => {
    const writer = writerFor(fake);
    fake.schemas.set("FERNWAY_APP", new Map([["PLANS", { rows: 4, manifest: null }]]));
    const domain = tiny(1);
    await expect(writer.replace(domain, OPTIONS)).rejects.toBeInstanceOf(ForeignNamespaceError);
    expect(fake.schemas.get("FERNWAY_APP")?.get("PLANS")?.rows).toBe(4);
    expect(fake.sql.some((sql) => sql.startsWith("INSERT INTO"))).toBe(false);
    fake.missingManifest = true;
    fake.schemas.set("FERNWAY_APP", new Map([
      ["PLANS", { rows: 4, manifest: null }],
      ["DASH_SEED_MANIFEST", { rows: 0, manifest: null }],
    ]));
    await expect(writer.inspect(domain)).resolves.toMatchObject({ state: "foreign" });
  });

  it("stops when the row count does not match", async () => {
    fake.countOffset = 1;
    const writer = writerFor(fake);
    await expect(writer.replace(tiny(1), OPTIONS)).rejects.toBeInstanceOf(RowCountError);
  });

  it("stops before the first statement when the run is aborted", async () => {
    const writer = writerFor(fake);
    const controller = new AbortController();
    controller.abort();
    await expect(writer.replace(tiny(1), { ...OPTIONS, signal: controller.signal })).rejects.toThrow(/aborted|stopped/);
    expect(fake.sql).toEqual([]);
  });

  it("hides the password when the driver reports it", async () => {
    fake.failMessage = "access denied for secret-value";
    const writer = writerFor(fake);
    await expect(writer.replace(tiny(1), OPTIONS)).rejects.toThrow("access denied for [redacted]");
  });

  it("requires a warehouse, a database, and a password before it connects", async () => {
    const writer = writerFor(fake, baseConfig({ warehouse: undefined }));
    await expect(writer.replace(tiny(1), OPTIONS)).rejects.toThrow(/warehouse is required/);
    expect(createSnowflakeHttpClient).not.toHaveBeenCalled();
    await expect(writerFor(fake, baseConfig({ database: "SNOWFLAKE" })).replace(tiny(1), OPTIONS)).rejects.toThrow(
      /SNOWFLAKE database/,
    );
    await expect(writerFor(fake, baseConfig({ password: undefined })).replace(tiny(1), OPTIONS)).rejects.toThrow(/password is required/);
    await expect(writerFor(fake, baseConfig({ database: undefined })).replace(tiny(1), OPTIONS)).rejects.toThrow(/database is required/);
    expect(createSnowflakeHttpClient).not.toHaveBeenCalled();
  });

  it("registers a writer for a snowflake source", async () => {
    const writer = createSeedWriter(baseConfig());
    expect(writer?.kind).toBe("snowflake");
    await writer?.close();
  });
});
