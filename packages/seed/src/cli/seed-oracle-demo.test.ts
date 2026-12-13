import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { OracleConnectionConfig } from "@dash/core";
import { generateDataset } from "../generate.ts";
import { DOMAIN_KEYS, type SeedDomain, type SeedDomainKey } from "../table.ts";
import { OracleSeedWriter } from "../writers/oracle.ts";
import type { InspectResult, SeedWriter, TableResult, WriteOptions } from "../writers/types.ts";
import { DEMO_SEED_AS_OF, DEMO_SEED_SIZE, demoAsOf, openDemoWriter, rejectDemoArgs, runOracleDemoSeed } from "./seed-oracle-demo.ts";

const PASSWORD = "env-super-secret";
const WALLET_PASSWORD = "wallet-pass-marker";
const PEM = [
  "-----BEGIN ENCRYPTED PRIVATE KEY-----",
  "bm90LWEtcmVhbC13YWxsZXQ=",
  "-----END ENCRYPTED PRIVATE KEY-----",
  "-----BEGIN CERTIFICATE-----",
  "Q0VSVElGSUNBVEVCT0RZ",
  "-----END CERTIFICATE-----",
].join("\n");
const HOST = "db.adb.example.oraclecloud.com";

function demoEnv(): Record<string, string> {
  return {
    ORACLE_DEMO_HOST: ` ${HOST.toUpperCase()} `,
    ORACLE_DEMO_SERVICE_NAME: "demo_high",
    ORACLE_DEMO_USER: "ADMIN",
    ORACLE_DEMO_PASSWORD: PASSWORD,
    ORACLE_DEMO_WALLET_PEM: PEM,
    ORACLE_DEMO_WALLET_PASSWORD: WALLET_PASSWORD,
    ORACLE_DEMO_SIZE: "standard",
    ORACLE_DEMO_AS_OF: "2020-01-01",
    DATABASE_URL: "postgres://dash:dash@127.0.0.1:5432/dash",
    MONGODB_URI: "mongodb://dash:dash@127.0.0.1:27017/dash",
  };
}

function digest(domains: readonly SeedDomain[]): string {
  return createHash("sha256")
    .update(JSON.stringify(domains, (_key, value: unknown) => (value instanceof Map ? [...value] : value)))
    .digest("hex");
}

class FakeWriter implements SeedWriter {
  readonly kind = "oracle" as const;
  readonly events: string[] = [];
  readonly options: WriteOptions[] = [];
  readonly domains: SeedDomain[] = [];
  foreign: SeedDomainKey | null = null;
  failReplace: Error | null = null;

  namespace(domain: SeedDomainKey): string {
    return `fernway_${domain}`;
  }

  async inspect(domain: Pick<SeedDomain, "key" | "tables">): Promise<InspectResult> {
    this.events.push(`inspect:${domain.key}`);
    if (this.foreign === domain.key) return { state: "foreign", conflicts: [`fernway_${domain.key}_accounts`] };
    return { state: "absent", conflicts: [] };
  }

  async replace(domain: SeedDomain, options: WriteOptions): Promise<TableResult[]> {
    this.events.push(`replace:${domain.key}`);
    this.options.push(options);
    this.domains.push(domain);
    if (this.failReplace) throw this.failReplace;
    return domain.tables.map((table) => ({ table: table.name, rows: table.rows.length }));
  }

  async remove(): Promise<boolean> {
    return false;
  }

  async close(): Promise<void> {
    this.events.push("close");
  }
}

function hidden(text: string): void {
  expect(text).not.toContain(PASSWORD);
  expect(text).not.toContain(WALLET_PASSWORD);
  expect(text).not.toContain("bm90LWEtcmVhbC13YWxsZXQ");
  expect(text).not.toContain("Q0VSVElGSUNBVEVCT0RZ");
  expect(text).not.toContain("BEGIN CERTIFICATE");
}

describe("runOracleDemoSeed", () => {
  it("writes the pinned small dataset for 2026-11-01 and logs only the host and the counts", async () => {
    expect(DEMO_SEED_SIZE).toBe("small");
    expect(DEMO_SEED_AS_OF).toBe("2026-11-01");
    const writer = new FakeWriter();
    const seen: OracleConnectionConfig[] = [];
    const lines: string[] = [];
    await runOracleDemoSeed({
      env: demoEnv(),
      log: (line) => lines.push(line),
      openWriter: (config) => {
        seen.push(config);
        return writer;
      },
    });

    expect(seen).toEqual([
      {
        kind: "oracle",
        host: HOST,
        port: 1522,
        database: "demo_high",
        user: "ADMIN",
        password: PASSWORD,
        ssl: true,
        walletPem: PEM,
        walletPassword: WALLET_PASSWORD,
      },
    ]);
    expect(writer.events).toEqual([...DOMAIN_KEYS.map((key) => `inspect:${key}`), ...DOMAIN_KEYS.map((key) => `replace:${key}`), "close"]);
    expect(writer.options).toHaveLength(DOMAIN_KEYS.length);
    for (const options of writer.options) {
      expect(options.size).toBe("small");
      expect(options.asOf.toISOString()).toBe("2026-11-01T00:00:00.000Z");
    }
    const expected = generateDataset({ size: "small", asOf: demoAsOf() });
    expect(digest(writer.domains)).toBe(digest(expected.domains));
    expect(lines[0]).toBe(`host=${HOST} service=demo_high`);
    expect(lines.slice(1).map((line) => line.split("=")[0])).toEqual([...DOMAIN_KEYS]);
    hidden(lines.join("\n"));
  });

  it("inspects every domain before a replace and closes after a foreign domain", async () => {
    const writer = new FakeWriter();
    writer.foreign = "billing";
    await expect(runOracleDemoSeed({ env: demoEnv(), openWriter: () => writer })).rejects.toThrow(/fernway_billing_accounts/);
    expect(writer.events.filter((event) => event.startsWith("replace:"))).toEqual([]);
    expect(writer.events.at(-1)).toBe("close");
    expect(writer.events.filter((event) => event.startsWith("inspect:"))).toEqual(DOMAIN_KEYS.map((key) => `inspect:${key}`));
  });

  it("removes the password and the wallet from a writer error", async () => {
    const writer = new FakeWriter();
    writer.failReplace = new Error(`connect failed for ${PASSWORD} wallet ${WALLET_PASSWORD} ${PEM}`);
    try {
      await runOracleDemoSeed({ env: demoEnv(), openWriter: () => writer });
      expect.fail("seed should throw");
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      hidden((error as Error).message);
      expect((error as Error).message).toContain("[redacted]");
    }
    expect(writer.events.at(-1)).toBe("close");
  });

  it("does not open a writer when a required variable is absent", async () => {
    let opened = 0;
    await expect(
      runOracleDemoSeed({
        env: { ORACLE_DEMO_HOST: HOST, ORACLE_DEMO_USER: "ADMIN" },
        openWriter: () => {
          opened += 1;
          return new FakeWriter();
        },
      }),
    ).rejects.toThrow(/ORACLE_DEMO_PASSWORD/);
    expect(opened).toBe(0);
  });
});

describe("demo command guards", () => {
  it("rejects arguments so the size and the date stay pinned", () => {
    expect(() => rejectDemoArgs([])).not.toThrow();
    expect(() => rejectDemoArgs(["--size", "standard"])).toThrow(/no arguments/);
  });

  it("opens OracleSeedWriter and closes it without a connection", async () => {
    const writer = openDemoWriter({
      kind: "oracle",
      host: HOST,
      port: 1522,
      database: "demo_high",
      user: "ADMIN",
      password: PASSWORD,
      ssl: true,
      walletPem: PEM,
      walletPassword: WALLET_PASSWORD,
    });
    expect(writer).toBeInstanceOf(OracleSeedWriter);
    await writer.close();
  });

  it("does not import Postgres, MongoDB, BigQuery, or the app database", () => {
    const files = ["oracle-demo-env.ts", "seed-oracle-demo.ts"];
    const forbidden = ["postgres", "mongodb", "mongoose", "bigquery", "writers/index", "app-state", 'from "pg"', "createSeedWriter"];
    for (const file of files) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      const imports = source
        .split("\n")
        .filter((line) => /^\s*import\b/.test(line) || /\bimport\s*\(/.test(line))
        .join("\n")
        .toLowerCase();
      for (const word of forbidden) expect(imports, `${file} imports ${word}`).not.toContain(word);
      expect(source, file).not.toContain("createSeedWriter");
      expect(source, file).not.toContain("PostgresSeedWriter");
      expect(source, file).not.toContain("initOracleClient");
    }
  });
});
