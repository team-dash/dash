import { describe, expect, it } from "vitest";
import { seedTarget } from "./target.ts";

describe("seedTarget", () => {
  it("names the engine, host, and database without credentials", () => {
    const targets = [
      seedTarget({ kind: "postgres", connectionString: "postgres://dash:s3cret@DB.example.com:6543/fernway" }),
      seedTarget({ kind: "postgres", host: "db.example.com", port: 6543, database: "fernway", user: "dash", password: "s3cret" }),
      seedTarget({ kind: "mongodb", connectionString: "mongodb://dash:s3cret@b.example.com:27017,a.example.com:27017/fernway?authSource=admin" }),
      seedTarget({ kind: "bigquery", projectId: "acme", apiEndpoint: "http://127.0.0.1:9059" }),
      seedTarget({ kind: "neo4j", host: "DB.example.com", port: 7687, database: "analytics", user: "neo4j", password: "s3cret" }),
      seedTarget({ kind: "neo4j", connectionString: "bolt://neo4j:s3cret@db.example.com:7687/analytics" }),
      seedTarget({
        kind: "oracle",
        host: "DB.adb.example.oraclecloud.com",
        database: "demo_high",
        user: "ADMIN",
        password: "s3cret",
        walletPem: "-----BEGIN CERTIFICATE-----\nQ0VSVElGSUNBVEVCT0RZ\n-----END CERTIFICATE-----",
        walletPassword: "wallet-secret",
      }),
      seedTarget({
        kind: "mysql",
        host: "DB.example.com",
        port: 3307,
        database: "analytics",
        user: "dash",
        password: "s3cret",
        ssl: true,
        sslAcceptSelfSigned: true,
      }),
      seedTarget({
        kind: "snowflake",
        account: "XY12345.us-east-1",
        user: "analyst",
        password: "s3cret",
        warehouse: "DASH_WH",
        database: "dash_demo",
        schema: "PUBLIC",
        role: "DASH_ROLE",
      }),
    ];
    expect(targets).toEqual([
      "postgres://db.example.com:6543/fernway",
      "postgres://db.example.com:6543/fernway",
      "mongodb://a.example.com:27017,b.example.com:27017/fernway",
      "bigquery://127.0.0.1:9059/acme",
      "bolt://DB.example.com:7687/analytics",
      "bolt://db.example.com:7687/analytics",
      "oracle://db.adb.example.oraclecloud.com:1522/demo_high",
      "mysql://db.example.com:3307/analytics",
      "snowflake://xy12345.us-east-1/DASH_DEMO",
    ]);
    for (const target of targets) {
      expect(target).not.toContain("s3cret");
      expect(target).not.toContain("wallet-secret");
      expect(target).not.toContain("CERTIFICATE");
    }
  });

  it("changes when a source points at another database or project", () => {
    expect(seedTarget({ kind: "mongodb", host: "127.0.0.1", port: 27029, database: "fernway" })).not.toBe(
      seedTarget({ kind: "mongodb", host: "127.0.0.1", port: 27029, database: "other" }),
    );
    expect(seedTarget({ kind: "bigquery", projectId: "acme" })).not.toBe(seedTarget({ kind: "bigquery", projectId: "other" }));
    expect(seedTarget({ kind: "mysql", host: "127.0.0.1", database: "analytics" })).not.toBe(
      seedTarget({ kind: "mysql", host: "127.0.0.1", database: "other" }),
    );
    expect(seedTarget({ kind: "snowflake", account: "xy12345", user: "analyst", database: "dash_demo", password: "s3cret" })).not.toBe(
      seedTarget({ kind: "snowflake", account: "xy12345", user: "analyst", database: "other", password: "s3cret" }),
    );
    expect(
      seedTarget({
        kind: "snowflake",
        connectionString: "snowflake://analyst:s3cret@XY12345.us-east-1/Dash_Demo/PUBLIC?warehouse=OTHER_WH&role=OTHER",
      }),
    ).toBe("snowflake://xy12345.us-east-1/DASH_DEMO");
    expect(seedTarget({ kind: "snowflake", user: "analyst" })).toBeNull();
    expect(seedTarget({ kind: "stripe" })).toBeNull();
  });
});
