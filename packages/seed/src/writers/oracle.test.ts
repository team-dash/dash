import { beforeEach, describe, expect, it, vi } from "vitest";
import oracledb from "oracledb";
import { generateDataset } from "../generate.ts";
import { resourceName } from "../plan.ts";
import { column, type SeedColumn, type SeedDomain, type SeedTable } from "../table.ts";
import { ORACLE_INSERT_BATCH, OracleSeedWriter, quoteOracleIdent } from "./oracle.ts";
import { ForeignNamespaceError } from "./types.ts";

const getConnection = vi.hoisted(() => vi.fn());

vi.mock("oracledb", async () => {
  const actual = await vi.importActual<typeof import("oracledb") & { default: typeof import("oracledb") }>("oracledb");
  return {
    default: {
      ...actual.default,
      getConnection,
    },
  };
});

const AS_OF = new Date("2026-11-01T00:00:00.000Z");
const OPTIONS = { size: "small", asOf: AS_OF };
const WALLET_PEM = [
  "-----BEGIN ENCRYPTED PRIVATE KEY-----",
  "bm90LWEtcmVhbC13YWxsZXQ=",
  "-----END ENCRYPTED PRIVATE KEY-----",
  "-----BEGIN CERTIFICATE-----",
  "Q0VSVElGSUNBVEVCT0RZ",
  "-----END CERTIFICATE-----",
].join("\n");

interface InsertCall {
  table: string;
  rows: Array<Record<string, string | number | boolean | null>>;
  autoCommit: boolean;
}

class FakeOracle {
  readonly version: number;
  readonly sql: string[] = [];
  readonly inserts: InsertCall[] = [];
  readonly tables = new Map<string, Array<Record<string, unknown>>>();
  commits = 0;
  rollbacks = 0;
  failInsert = false;
  #pendingTable: string | undefined;
  #pending: Array<Record<string, unknown>> = [];

  constructor(version: number) {
    this.version = version;
  }

  get oracleServerVersion(): number {
    return this.version;
  }

  async execute(
    sql: string,
    binds?: Record<string, string | number | null>,
  ): Promise<{ rows?: Array<Record<string, unknown>> }> {
    this.sql.push(sql);
    if (sql.startsWith("ALTER SESSION")) return { rows: [] };
    if (sql.startsWith("SELECT table_name FROM user_tables")) {
      const pattern = String(binds?.prefix ?? "");
      const names = [...this.tables.keys()].filter((name) => like(name, pattern));
      return { rows: names.map((name) => ({ TABLE_NAME: name })) };
    }
    if (sql.startsWith("COMMENT") || sql.startsWith("ALTER TABLE") || sql.startsWith("CREATE INDEX")) {
      this.#commitPending();
      return { rows: [] };
    }
    const quoted = /"([A-Z0-9_]+)"/.exec(sql)?.[1];
    if (!quoted) throw new Error(`Unexpected SQL: ${sql}`);
    if (sql.startsWith("CREATE TABLE")) {
      this.#commitPending();
      if (this.tables.has(quoted)) throw new Error(`ORA-00955: name is already used by an existing object`);
      this.tables.set(quoted, []);
      return { rows: [] };
    }
    if (sql.startsWith("DROP TABLE")) {
      this.#commitPending();
      if (!this.tables.has(quoted)) throw new Error(`ORA-00942: table or view does not exist`);
      this.tables.delete(quoted);
      return { rows: [] };
    }
    if (sql.startsWith("DELETE FROM")) {
      if (!this.tables.has(quoted)) throw new Error(`ORA-00942: table or view does not exist`);
      this.tables.set(quoted, []);
      if (this.#pendingTable === quoted) this.#pending = [];
      return { rows: [] };
    }
    if (sql.startsWith("INSERT INTO")) {
      if (!this.tables.has(quoted)) throw new Error(`ORA-00942: table or view does not exist`);
      this.#queue(quoted, [binds ?? {}]);
      return { rows: [] };
    }
    if (sql.startsWith("SELECT COUNT(*)")) {
      return { rows: [{ N: this.#rows(quoted).length }] };
    }
    if (sql.startsWith("SELECT seed, tables")) {
      const row = this.tables.get(quoted)?.[0];
      if (!this.tables.has(quoted)) throw new Error(`ORA-00942: table or view does not exist`);
      return { rows: row ? [{ SEED: row.p_seed ?? row.seed, TABLES: row.p_tables ?? row.tables }] : [] };
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  }

  async executeMany(
    sql: string,
    binds: Array<Record<string, string | number | boolean | null>>,
    options?: { autoCommit?: boolean },
  ): Promise<unknown> {
    const quoted = /INSERT INTO "([A-Z0-9_]+)"/.exec(sql)?.[1];
    if (!quoted) throw new Error(`Unexpected SQL: ${sql}`);
    if (this.failInsert) throw new Error("ORA-00001: unique constraint violated");
    this.inserts.push({ table: quoted, rows: binds, autoCommit: options?.autoCommit === true });
    this.#queue(quoted, binds);
    return { rowsAffected: binds.length };
  }

  async commit(): Promise<void> {
    this.#commitPending();
    this.commits += 1;
  }

  async rollback(): Promise<void> {
    this.#pending = [];
    this.#pendingTable = undefined;
    this.rollbacks += 1;
  }

  async close(): Promise<void> {
    return undefined;
  }

  #queue(table: string, rows: Array<Record<string, unknown>>): void {
    if (this.#pendingTable && this.#pendingTable !== table) this.#commitPending();
    this.#pendingTable = table;
    this.#pending.push(...rows);
  }

  #commitPending(): void {
    if (!this.#pendingTable) return;
    const current = this.tables.get(this.#pendingTable) ?? [];
    current.push(...this.#pending);
    this.tables.set(this.#pendingTable, current);
    this.#pending = [];
    this.#pendingTable = undefined;
  }

  #rows(table: string): Array<Record<string, unknown>> {
    const committed = this.tables.get(table) ?? [];
    if (this.#pendingTable !== table) return committed;
    return [...committed, ...this.#pending];
  }
}

function like(name: string, pattern: string): boolean {
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index] ?? "";
    if (char === "\\" && index + 1 < pattern.length) {
      source += (pattern[index + 1] ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      index += 1;
    } else if (char === "%") source += ".*";
    else if (char === "_") source += ".";
    else source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`${source}$`).test(name);
}

function writerFor(fake: FakeOracle): OracleSeedWriter {
  getConnection.mockResolvedValue(fake);
  return new OracleSeedWriter({
    kind: "oracle",
    host: "db.internal",
    port: 1521,
    database: "FREEPDB1",
    user: "fernway",
    password: "test-password-value",
    ssl: false,
  });
}

function tiny(rows: number, extra?: Partial<SeedTable>): SeedDomain {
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
      column("rate", "decimal", "Rate.", { scale: 4 }),
      column("annual_only", "boolean", "Annual flag."),
      column("start_on", "date", "Start date."),
      column("created_at", "timestamp", "Create time."),
      column("meta", "json", "Extra fields.", { nullable: true }),
    ],
    rows: Array.from({ length: rows }, (_, index) => ({
      plan_id: `plan_${index}`,
      name: `Plan ${index}`,
      seats: index,
      price: index + 0.25,
      rate: 0.1234,
      annual_only: index % 2 === 0,
      start_on: "2026-01-02",
      created_at: new Date("2026-11-01T03:04:05.006Z"),
      meta: index % 2 === 0 ? null : { n: index },
    })),
    ...extra,
  };
  return { key: "app", label: "Product database", description: "Test domain.", tables: [table] };
}

function expectedValue(column: SeedColumn, raw: unknown, booleanNative: boolean): unknown {
  if (raw === null || raw === undefined) return null;
  switch (column.type) {
    case "boolean":
      return booleanNative ? raw : raw ? 1 : 0;
    case "timestamp":
      return raw instanceof Date ? raw.toISOString() : raw;
    case "json":
      return JSON.stringify(raw);
    default:
      return raw;
  }
}

describe("Oracle identifier and types", () => {
  it("quotes uppercase names that the adapter can query", () => {
    expect(quoteOracleIdent("fernway_app_accounts")).toBe('"FERNWAY_APP_ACCOUNTS"');
    expect(quoteOracleIdent(resourceName("oracle", "crm", "leads"))).toBe('"FERNWAY_CRM_LEADS"');
    expect(() => quoteOracleIdent("FERNWAY_APP_ACCOUNTS")).toThrow(/Unsafe identifier/);
    expect(() => quoteOracleIdent("accounts;drop")).toThrow(/Unsafe identifier/);
    expect(() => quoteOracleIdent(`a${"b".repeat(128)}`)).toThrow(/Unsafe identifier/);
  });
});

describe("OracleSeedWriter", () => {
  beforeEach(() => {
    getConnection.mockReset();
  });

  it("maps columns for 23ai and for 19c, and batches inserts", async () => {
    const modern = new FakeOracle(2301000000);
    const legacy = new FakeOracle(1903000000);
    const domain = tiny(ORACLE_INSERT_BATCH + 1);
    const modernWriter = writerFor(modern);
    await modernWriter.replace(domain, OPTIONS);
    await modernWriter.close();
    const legacyWriter = writerFor(legacy);
    await legacyWriter.replace(domain, OPTIONS);
    await legacyWriter.close();

    const modernCreate = modern.sql.find((sql) => sql.includes('"PLAN_ID"') && sql.startsWith("CREATE TABLE"));
    const legacyCreate = legacy.sql.find((sql) => sql.includes('"PLAN_ID"') && sql.startsWith("CREATE TABLE"));
    expect(modernCreate).toContain('"FERNWAY_APP_PLANS"');
    expect(modernCreate).toContain('"PLAN_ID" VARCHAR2(4000 CHAR) NOT NULL');
    expect(modernCreate).toContain('"SEATS" NUMBER(10) NOT NULL');
    expect(modernCreate).toContain('"PRICE" NUMBER(18, 2) NOT NULL');
    expect(modernCreate).toContain('"RATE" NUMBER(18, 4) NOT NULL');
    expect(modernCreate).toContain('"ANNUAL_ONLY" BOOLEAN NOT NULL');
    expect(modernCreate).toContain('"START_ON" DATE NOT NULL');
    expect(modernCreate).toContain('"CREATED_AT" TIMESTAMP WITH TIME ZONE NOT NULL');
    expect(modernCreate).toContain('"META" CLOB');
    expect(legacyCreate).toContain('"ANNUAL_ONLY" NUMBER(1) NOT NULL');
    expect(legacyCreate).not.toContain("BOOLEAN");

    const batches = modern.inserts.filter((call) => call.table === "FERNWAY_APP_PLANS");
    expect(batches.map((call) => call.rows.length)).toEqual([ORACLE_INSERT_BATCH, 1]);
    expect(batches.every((call) => call.autoCommit === false)).toBe(true);
    expect(modern.sql.some((sql) => sql.includes("DROP TABLE"))).toBe(false);
  });

  it("stores the same keys and values as the generated rows", async () => {
    const dataset = generateDataset({ asOf: AS_OF, size: "small" });
    const fake = new FakeOracle(2301000000);
    const writer = writerFor(fake);
    for (const domain of dataset.domains) {
      const results = await writer.replace(domain, OPTIONS);
      expect(results).toEqual(domain.tables.map((table) => ({ table: table.name, rows: table.rows.length })));
    }
    await writer.close();

    for (const domain of dataset.domains) {
      for (const table of domain.tables) {
        const physical = resourceName("oracle", domain.key, table.name).toUpperCase();
        const stored = fake.inserts.filter((call) => call.table === physical).flatMap((call) => call.rows);
        expect(stored, physical).toHaveLength(table.rows.length);
        const keys = table.primaryKey ?? [];
        stored.forEach((storedRow, index) => {
          const source = table.rows[index]!;
          for (const key of keys) expect(storedRow[`b_${key}`]).toEqual(source[key]);
          for (const column of table.columns) {
            expect(storedRow[`b_${column.name}`], `${physical}.${column.name}`).toEqual(expectedValue(column, source[column.name], true));
          }
        });
      }
    }
    expect(fake.rollbacks).toBe(0);
  });

  it("refuses an empty string and an overlong key before it writes", async () => {
    const empty = tiny(1);
    empty.tables[0]!.rows[0]!.name = "";
    const fake = new FakeOracle(2301000000);
    const writer = writerFor(fake);
    await expect(writer.replace(empty, OPTIONS)).rejects.toThrow(/empty string/);
    expect(getConnection).not.toHaveBeenCalled();

    const long = tiny(1);
    long.tables[0]!.rows[0]!.plan_id = "p".repeat(4001);
    await expect(writer.replace(long, OPTIONS)).rejects.toThrow(/longer than 4000/);
    expect(fake.sql).toEqual([]);
  });

  it("uses CLOB when a non-key string is longer than 4000 characters", async () => {
    const domain = tiny(1);
    domain.tables[0]!.columns.push(column("note", "string", "Note.", { nullable: true }));
    domain.tables[0]!.rows[0]!.note = "n".repeat(4001);
    const fake = new FakeOracle(2301000000);
    const writer = writerFor(fake);
    await writer.replace(domain, OPTIONS);
    const create = fake.sql.find((sql) => sql.includes('"NOTE"'));
    expect(create).toContain('"NOTE" CLOB');
    await writer.close();
  });

  it("replaces an owned domain and keeps tables it does not own", async () => {
    const fake = new FakeOracle(2301000000);
    fake.tables.set("KEEP_ME", [{ ID: 1 }]);
    fake.tables.set("FERNWAY_APP_NOTES", [{ ID: 7 }]);
    const writer = writerFor(fake);
    const domain = tiny(3);
    await writer.replace(domain, OPTIONS);
    await writer.replace(domain, OPTIONS);
    expect(fake.tables.get("FERNWAY_APP_PLANS")).toHaveLength(3);
    expect(fake.tables.get("KEEP_ME")).toEqual([{ ID: 1 }]);
    expect(fake.tables.get("FERNWAY_APP_NOTES")).toEqual([{ ID: 7 }]);
    expect(fake.sql.some((sql) => sql.includes('"KEEP_ME"') || sql.includes('"FERNWAY_APP_NOTES"'))).toBe(false);

    expect(await writer.remove("app")).toBe(true);
    expect(fake.tables.has("FERNWAY_APP_PLANS")).toBe(false);
    expect(fake.tables.has("FERNWAY_APP_DASH_SEED_MANIFEST")).toBe(false);
    expect(fake.tables.get("KEEP_ME")).toEqual([{ ID: 1 }]);
    expect(fake.tables.get("FERNWAY_APP_NOTES")).toEqual([{ ID: 7 }]);
    expect(await writer.remove("app")).toBe(false);
    await writer.close();
  });

  it("refuses a seed table that the manifest does not list", async () => {
    const fake = new FakeOracle(2301000000);
    fake.tables.set("FERNWAY_APP_PLANS", [{ PLAN_ID: "kept" }]);
    fake.tables.set("FERNWAY_APP_DASH_SEED_MANIFEST", [{ seed: "fernway", tables: "[]" }]);
    const writer = writerFor(fake);
    const domain = tiny(1);
    expect(await writer.inspect(domain)).toEqual({ state: "foreign", conflicts: ["fernway_app_plans"] });
    await expect(writer.replace(domain, OPTIONS)).rejects.toBeInstanceOf(ForeignNamespaceError);
    expect(fake.tables.get("FERNWAY_APP_PLANS")).toEqual([{ PLAN_ID: "kept" }]);
    expect(fake.sql.some((sql) => sql.startsWith("DROP TABLE"))).toBe(false);
    await writer.close();
  });

  it("rolls back a failed batch and does not drop an unrelated table", async () => {
    const fake = new FakeOracle(2301000000);
    fake.tables.set("KEEP_ME", [{ ID: 1 }]);
    fake.failInsert = true;
    const writer = writerFor(fake);
    await expect(writer.replace(tiny(2), OPTIONS)).rejects.toThrow(/ORA-00001/);
    expect(fake.rollbacks).toBe(1);
    expect(fake.tables.get("KEEP_ME")).toEqual([{ ID: 1 }]);
    expect(fake.sql.some((sql) => sql.includes("KEEP_ME"))).toBe(false);
    await writer.close();
  });

  it("passes walletContent and does not set a wallet path", async () => {
    const fake = new FakeOracle(2301000000);
    getConnection.mockResolvedValue(fake);
    const writer = new OracleSeedWriter({
      kind: "oracle",
      host: "db.adb.example.oraclecloud.com",
      database: "demo_high",
      user: "ADMIN",
      password: "test-password-value",
      walletPem: WALLET_PEM,
      walletPassword: "wallet-pass-marker",
    });
    expect(await writer.inspect(tiny(0))).toEqual({ state: "absent", conflicts: [] });
    expect(getConnection).toHaveBeenCalledTimes(1);
    const attributes = getConnection.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(attributes.walletContent).toBe(WALLET_PEM);
    expect(attributes.walletPassword).toBe("wallet-pass-marker");
    expect(attributes.connectString).toBe("tcps://db.adb.example.oraclecloud.com:1522/demo_high?ssl_server_dn_match=yes");
    expect(attributes).not.toHaveProperty("walletLocation");
    expect(oracledb.DB_TYPE_BOOLEAN).toBeDefined();
    await writer.close();
  });
});
