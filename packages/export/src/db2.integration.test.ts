import { createDb2Adapter, db2ConnectionString, db2Session } from "@dash/adapter-db2";
import type { Db2ConnectionConfig, ExportTarget } from "@dash/core";
import { afterAll, beforeAll, describe } from "vitest";
import { registerExportContract, type ExportFixture } from "./contract.ts";
import { createDatasetExporter } from "./exporter.ts";

/**
 * This test runs only when Db2 environment variables are set.
 * It needs DB2_HOST, DB2_DATABASE, DB2_USER, and DB2_PASSWORD.
 * DB2_PORT, DB2_SCHEMA, and DB2_SSL are optional.
 * The user needs CREATE TABLE, INSERT, SELECT, DROP, RENAME, and COMMENT on the schema.
 * The user needs SELECT on SYSCAT.TABLES and SYSCAT.COLUMNS.
 * The test creates tables in that schema and then drops them.
 * CI does not run this test. The community image does not fit the CI job.
 */

const REQUIRED = ["DB2_HOST", "DB2_DATABASE", "DB2_USER", "DB2_PASSWORD"] as const;

function db2Ready(): boolean {
  return REQUIRED.every((name) => (process.env[name] ?? "").trim().length > 0);
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Set ${name} for the Db2 export test.`);
  }
  return value;
}

function flag(name: string): boolean {
  const value = (process.env[name] ?? "").trim().toLowerCase();
  return value === "true" || value === "1";
}

function db2Config(): Db2ConnectionConfig {
  const schema = process.env.DB2_SCHEMA?.trim();
  const port = process.env.DB2_PORT?.trim();
  return {
    kind: "db2",
    host: required("DB2_HOST"),
    ...(port ? { port: Number(port) } : {}),
    database: required("DB2_DATABASE"),
    user: required("DB2_USER"),
    password: required("DB2_PASSWORD"),
    ...(schema ? { schema } : {}),
    ssl: flag("DB2_SSL"),
  };
}

function quote(name: string): string {
  return `"${name}"`;
}

function qualify(schema: string | undefined, name: string): string {
  return schema ? `${quote(schema)}.${quote(name)}` : quote(name);
}

function missingTable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return /SQL0204N|42704|undefined name/i.test(message);
}

function lowerKeys(row: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    output[key.toLowerCase()] = value;
  }
  return output;
}

describe.skipIf(!db2Ready())("Db2 export integration", () => {
  let source!: Db2ConnectionConfig;
  let run!: (sql: string) => Promise<void>;
  let closePool: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    source = db2Config();
    const ibm = (await import("ibm_db")) as unknown as {
      default?: {
        Pool: new () => {
          setMaxPoolSize(size: number): void;
          open(value: string): Promise<Db2Conn>;
          close(): Promise<unknown>;
        };
      };
    };
    const api = ibm.default;
    if (!api?.Pool) {
      throw new Error("Db2 driver did not load");
    }
    const pool = new api.Pool();
    pool.setMaxPoolSize(1);
    closePool = () => pool.close().then(() => undefined);
    const connectionString = db2ConnectionString(db2Session(source));
    run = async (sql: string) => {
      const conn = await pool.open(connectionString);
      try {
        const stmt = await conn.prepare(sql);
        try {
          const result = await stmt.execute();
          await result?.close?.();
        } finally {
          await stmt.close();
        }
      } finally {
        await conn.close();
      }
    };
    try {
      await run('SELECT 1 AS "ok" FROM SYSIBM.SYSDUMMY1');
    } catch (error) {
      const message = error instanceof Error ? error.message : "Db2 export test cannot connect.";
      const password = source.password ?? "";
      throw new Error(password.length >= 4 ? message.split(password).join("[redacted]") : message);
    }
  });

  afterAll(async () => {
    await closePool?.();
  });

  const fixture: ExportFixture = {
    open: () => createDatasetExporter(source),
    target: (table) => ({ name: table }),
    async rows(target: ExportTarget) {
      const adapter = createDb2Adapter(source);
      try {
        const result = await adapter.query({
          resource: target.name,
          columns: ["id", "label", "amount", "active", "meta"],
          orderBy: [{ column: "id", direction: "asc" }],
          limit: 100,
        });
        return result.rows.map((row) => lowerKeys(row));
      } catch (error) {
        if (missingTable(error)) {
          return [];
        }
        throw error;
      } finally {
        await adapter.close();
      }
    },
    async drop(target: ExportTarget) {
      const schema = source.schema;
      await run(`DROP TABLE IF EXISTS ${qualify(schema, target.name)}`).catch(() => undefined);
    },
  };

  registerExportContract(fixture);
});

interface Db2Conn {
  prepare(sql: string): Promise<{ execute(): Promise<{ close?: () => Promise<unknown> } | undefined>; close(): Promise<unknown> }>;
  close(): Promise<unknown>;
}
