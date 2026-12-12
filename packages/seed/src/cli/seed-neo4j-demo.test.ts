import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateDataset } from "../generate.ts";
import { DOMAIN_KEYS, type SeedDomain, type SeedDomainKey } from "../table.ts";
import { Neo4jSeedWriter } from "../writers/neo4j.ts";
import type { InspectResult, SeedWriter, TableResult, WriteOptions } from "../writers/types.ts";
import type { Neo4jConnectionConfig } from "@dash/core";
import { DEMO_SEED_AS_OF, DEMO_SEED_SIZE, demoAsOf, openDemoWriter, rejectDemoArgs, runNeo4jDemoSeed } from "./seed-neo4j-demo.ts";

const URI_PASSWORD = "uri-super-secret";
const ENV_PASSWORD = "env-super-secret";
const HOST = "abcd.databases.neo4j.io";

function demoEnv(): Record<string, string> {
  return {
    NEO4J_DEMO_URI: `neo4j+s://neo4j:${URI_PASSWORD}@${HOST}`,
    NEO4J_DEMO_USER: "env-user",
    NEO4J_DEMO_PASSWORD: ENV_PASSWORD,
    NEO4J_DEMO_SIZE: "standard",
    NEO4J_DEMO_AS_OF: "2020-01-01",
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
  readonly kind = "neo4j" as const;
  readonly events: string[] = [];
  readonly options: WriteOptions[] = [];
  readonly domains: SeedDomain[] = [];
  foreign: SeedDomainKey | null = null;
  failReplace: Error | null = null;

  namespace(domain: SeedDomainKey): string {
    return `${domain}_*`;
  }

  async inspect(domain: Pick<SeedDomain, "key" | "tables">): Promise<InspectResult> {
    this.events.push(`inspect:${domain.key}`);
    if (this.foreign === domain.key) return { state: "foreign", conflicts: [`${domain.key}_accounts`] };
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
  expect(text).not.toContain(URI_PASSWORD);
  expect(text).not.toContain(ENV_PASSWORD);
  expect(text).not.toContain("neo4j+s://");
  expect(text).not.toContain("@");
}

describe("runNeo4jDemoSeed", () => {
  it("writes the pinned small dataset for 2026-11-01 and logs only the host and the counts", async () => {
    expect(DEMO_SEED_SIZE).toBe("small");
    expect(DEMO_SEED_AS_OF).toBe("2026-11-01");
    const writer = new FakeWriter();
    const seen: Neo4jConnectionConfig[] = [];
    const lines: string[] = [];
    await runNeo4jDemoSeed({
      env: demoEnv(),
      log: (line) => lines.push(line),
      openWriter: (config) => {
        seen.push(config);
        return writer;
      },
    });

    expect(seen).toEqual([
      {
        kind: "neo4j",
        connectionString: `neo4j+s://${HOST}:7687`,
        user: "neo4j",
        password: URI_PASSWORD,
        database: "neo4j",
      },
    ]);
    expect(writer.events).toEqual([
      ...DOMAIN_KEYS.map((key) => `inspect:${key}`),
      ...DOMAIN_KEYS.map((key) => `replace:${key}`),
      "close",
    ]);
    expect(writer.options).toHaveLength(DOMAIN_KEYS.length);
    for (const options of writer.options) {
      expect(options.size).toBe("small");
      expect(options.asOf.toISOString()).toBe("2026-11-01T00:00:00.000Z");
    }
    const expected = generateDataset({ size: "small", asOf: demoAsOf() });
    expect(digest(writer.domains)).toBe(digest(expected.domains));
    expect(lines[0]).toBe(`host=${HOST} database=neo4j`);
    expect(lines.slice(1).map((line) => line.split("=")[0])).toEqual([...DOMAIN_KEYS]);
    for (const domain of writer.domains) {
      const rows = domain.tables.reduce((sum, table) => sum + table.rows.length, 0);
      expect(lines).toContain(`${domain.key}=${rows}`);
    }
    hidden(lines.join("\n"));
  });

  it("inspects every domain before a replace and closes after a foreign domain", async () => {
    const writer = new FakeWriter();
    writer.foreign = "billing";
    const lines: string[] = [];
    await expect(
      runNeo4jDemoSeed({
        env: demoEnv(),
        log: (line) => lines.push(line),
        openWriter: () => writer,
      }),
    ).rejects.toThrow(/billing_accounts/);
    expect(writer.events.filter((event) => event.startsWith("replace:"))).toEqual([]);
    expect(writer.events.at(-1)).toBe("close");
    expect(writer.events.filter((event) => event.startsWith("inspect:"))).toEqual(DOMAIN_KEYS.map((key) => `inspect:${key}`));
    hidden(lines.join("\n"));
  });

  it("removes the password and the credential URI from a writer error", async () => {
    const writer = new FakeWriter();
    writer.failReplace = new Error(`connect failed for neo4j+s://neo4j:${URI_PASSWORD}@${HOST} (${ENV_PASSWORD})`);
    try {
      await runNeo4jDemoSeed({ env: demoEnv(), openWriter: () => writer });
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
      runNeo4jDemoSeed({
        env: { NEO4J_DEMO_URI: `neo4j+s://${HOST}`, NEO4J_DEMO_USER: "demo-user" },
        openWriter: () => {
          opened += 1;
          return new FakeWriter();
        },
      }),
    ).rejects.toThrow("Set NEO4J_DEMO_PASSWORD.");
    expect(opened).toBe(0);
  });
});

describe("demo command guards", () => {
  it("rejects arguments so the size and the date stay pinned", () => {
    expect(() => rejectDemoArgs([])).not.toThrow();
    expect(() => rejectDemoArgs(["--size", "standard"])).toThrow(/no arguments/);
    expect(() => rejectDemoArgs(["--as-of", "2020-01-01"])).toThrow(/no arguments/);
  });

  it("opens Neo4jSeedWriter for a neo4j+s URI and closes it", async () => {
    const writer = openDemoWriter({
      kind: "neo4j",
      connectionString: `neo4j+s://${HOST}`,
      user: "neo4j",
      password: URI_PASSWORD,
      database: "neo4j",
    });
    expect(writer).toBeInstanceOf(Neo4jSeedWriter);
    await writer.close();
  });

  it("does not import Postgres, MongoDB, BigQuery, or the app database", () => {
    const files = ["neo4j-demo-env.ts", "seed-neo4j-demo.ts", "neo4j-demo-keepalive.ts"];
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
      expect(source, file).not.toContain("MongoSeedWriter");
    }
    const keep = readFileSync(new URL("./neo4j-demo-keepalive.ts", import.meta.url), "utf8");
    expect(keep).not.toContain("generate.ts");
    expect(keep).not.toContain("writers/neo4j");
  });
});
