import { describe, expect, it } from "vitest";
import { ExportSchemaError } from "./errors.ts";
import { ORACLE_TIMESTAMP_FORMAT, asOracleClob, oracleDialect, oracleInsert } from "./oracle-sql.ts";
import type { PreparedColumn } from "./values.ts";

const columns: PreparedColumn[] = [
  { name: "id", type: "integer", nullable: false },
  { name: "label", type: "string", nullable: false },
  { name: "amount", type: "decimal", nullable: true },
  { name: "day", type: "date", nullable: false },
  { name: "at", type: "timestamp", nullable: false },
  { name: "meta", type: "json", nullable: true },
];

describe("Oracle export SQL", () => {
  it("folds names to uppercase and binds the timestamp format", () => {
    expect(oracleDialect.quote("orders")).toBe('"ORDERS"');
    expect(oracleDialect.storageType("integer")).toBe("NUMBER(38, 0)");
    expect(oracleDialect.storageType("boolean")).toBe("BOOLEAN");
    expect(oracleDialect.storageType("json")).toBe("CLOB");
    expect(oracleDialect.explicitTransaction).toBe(false);
    const exists = oracleDialect.exists("sales", "orders");
    expect(exists.text).toContain("all_tables");
    expect(exists.values).toEqual(["SALES", "ORDERS"]);

    const statement = oracleInsert('"ORDERS"', columns, [
      [1, "alpha", "1.50", "2024-01-02", "2024-01-02T03:04:05.000Z", { ok: true }],
      [2, "beta", null, "2024-02-03", "2024-02-03T00:00:00.000Z", null],
    ]);
    expect(statement.text).toContain('INSERT INTO "ORDERS" ("ID", "LABEL", "AMOUNT", "DAY", "AT", "META")');
    expect(statement.text).toContain("UNION ALL");
    expect(statement.text).toContain("TO_DATE(:p");
    expect(statement.text).toContain("TO_TIMESTAMP_TZ(");
    expect(statement.text).not.toMatch(/HH24:MI/);
    expect(statement.values).toContain(ORACLE_TIMESTAMP_FORMAT);
    expect(statement.values).toContain('{"ok":true}');
    expect(statement.values).toContain("1.50");
  });

  it("rejects an empty string and sends a long string as CLOB", () => {
    expect(() => oracleInsert('"ORDERS"', [{ name: "label", type: "string", nullable: false }], [[""]])).toThrow(
      ExportSchemaError,
    );
    const long = "x".repeat(32_001);
    const statement = oracleInsert('"ORDERS"', [{ name: "label", type: "string", nullable: false }], [[long]]);
    expect(statement.values[0]).toEqual(asOracleClob(long));
    expect(statement.text).toContain("TO_CLOB(");
  });
});
