import { hanaDriverOptions, hanaSession } from "@dash/adapter-hana";
import type { ExportTarget, HanaConnectionConfig } from "@dash/core";
import { beforeAll, describe } from "vitest";
import { registerExportContract, type ExportFixture } from "./contract.ts";
import { createDatasetExporter } from "./exporter.ts";

/**
 * This test runs only when SAP HANA environment variables are set.
 * It needs HANA_HOST, HANA_USER, and HANA_PASSWORD.
 * HANA_PORT, HANA_DATABASE, HANA_SCHEMA, HANA_ENCRYPT, and HANA_VALIDATE_CERTIFICATE are optional.
 * Encrypt defaults to on. Set HANA_ENCRYPT to false for a server that has no TLS.
 * The user needs CREATE TABLE, INSERT, SELECT, DROP, RENAME, and COMMENT on the schema.
 * The user needs SELECT on SYS.TABLES and SYS.TABLE_COLUMNS.
 * The test creates tables in that schema and then drops them.
 * CI does not run this test. SAP HANA Express does not fit the CI job.
 */

const REQUIRED = ["HANA_HOST", "HANA_USER", "HANA_PASSWORD"] as const;

function hanaReady(): boolean {
  return REQUIRED.every((name) => (process.env[name] ?? "").trim().length > 0);
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Set ${name} for the SAP HANA export test.`);
  }
  return value;
}

function optionalFlag(name: string): boolean | undefined {
  const value = process.env[name]?.trim().toLowerCase();
  if (!value) {
    return undefined;
  }
  return value === "true" || value === "1";
}

function hanaConfig(): HanaConnectionConfig {
  const database = process.env.HANA_DATABASE?.trim();
  const schema = process.env.HANA_SCHEMA?.trim();
  const port = process.env.HANA_PORT?.trim();
  const encrypt = optionalFlag("HANA_ENCRYPT");
  const validate = optionalFlag("HANA_VALIDATE_CERTIFICATE");
  return {
    kind: "hana",
    host: required("HANA_HOST"),
    ...(port ? { port: Number(port) } : {}),
    ...(database ? { database } : {}),
    user: required("HANA_USER"),
    password: required("HANA_PASSWORD"),
    ...(schema ? { schema } : {}),
    ...(encrypt !== undefined ? { encrypt } : {}),
    ...(validate !== undefined ? { sslValidateCertificate: validate } : {}),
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
  return /invalid table name|could not find table|259/i.test(message);
}

function lowerKeys(row: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    output[key.toLowerCase()] = value;
  }
  return output;
}

interface HanaConn {
  connect(options: unknown, callback: (error: Error | null) => void): void;
  exec(sql: string, callback: (error: Error | null) => void): void;
  disconnect(callback: () => void): void;
}

describe.skipIf(!hanaReady())("SAP HANA export integration", () => {
  let source!: HanaConnectionConfig;
  let run!: (sql: string) => Promise<void>;

  beforeAll(async () => {
    const loaded = (await import("@sap/hana-client")) as {
      createConnection?: () => HanaConn;
      default?: { createConnection?: () => HanaConn };
    };
    const createConnection = loaded.createConnection ?? loaded.default?.createConnection;
    if (!createConnection) {
      throw new Error("SAP HANA driver did not load");
    }
    source = hanaConfig();
    const options = hanaDriverOptions(hanaSession(source));
    run = async (sql: string) => {
      const conn = createConnection();
      await new Promise<void>((resolve, reject) => {
        conn.connect(options, (error: Error | null) => (error ? reject(error) : resolve()));
      });
      try {
        await new Promise<void>((resolve, reject) => {
          conn.exec(sql, (error: Error | null) => (error ? reject(error) : resolve()));
        });
      } finally {
        await new Promise<void>((resolve) => {
          conn.disconnect(() => resolve());
        });
      }
    };
    try {
      await run('SELECT 1 AS "ok" FROM DUMMY');
    } catch (error) {
      const message = error instanceof Error ? error.message : "SAP HANA export test cannot connect.";
      const password = source.password ?? "";
      throw new Error(password.length >= 4 ? message.split(password).join("[redacted]") : message);
    }
  });

  const fixture: ExportFixture = {
    open: () => createDatasetExporter(source),
    target: (table) => ({ name: table }),
    async rows(target: ExportTarget) {
      const { createHanaAdapter } = await import("@dash/adapter-hana");
      const adapter = createHanaAdapter(source);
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
      await run(`DROP TABLE ${qualify(source.schema, target.name)}`).catch(() => undefined);
    },
  };

  registerExportContract(fixture);
});
