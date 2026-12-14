import { createSnowflakeHttpClient, toConnectionOptions, type SqlClient } from "@dash/adapter-snowflake";
import type { ExportTarget, SnowflakeConnectionConfig } from "@dash/core";
import { afterAll, beforeAll, describe } from "vitest";
import { registerExportContract, type ExportFixture } from "./contract.ts";
import { createDatasetExporter } from "./exporter.ts";

/**
 * This test runs only when Snowflake environment variables are set.
 * It needs SNOWFLAKE_ACCOUNT, SNOWFLAKE_USER, SNOWFLAKE_PASSWORD, SNOWFLAKE_WAREHOUSE, and SNOWFLAKE_DATABASE.
 * SNOWFLAKE_SCHEMA and SNOWFLAKE_ROLE are optional.
 * The role needs USAGE on the warehouse and the database.
 * The role needs CREATE TABLE, INSERT, SELECT, and DROP on the schema.
 * The test creates tables in the session schema and then drops them.
 */

const REQUIRED = [
  "SNOWFLAKE_ACCOUNT",
  "SNOWFLAKE_USER",
  "SNOWFLAKE_PASSWORD",
  "SNOWFLAKE_WAREHOUSE",
  "SNOWFLAKE_DATABASE",
] as const;

function snowflakeReady(): boolean {
  return REQUIRED.every((name) => (process.env[name] ?? "").trim().length > 0);
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Set ${name} for the Snowflake export test.`);
  }
  return value;
}

function snowflakeConfig(): SnowflakeConnectionConfig {
  const schema = process.env.SNOWFLAKE_SCHEMA?.trim();
  const role = process.env.SNOWFLAKE_ROLE?.trim();
  return {
    kind: "snowflake",
    account: required("SNOWFLAKE_ACCOUNT"),
    user: required("SNOWFLAKE_USER"),
    password: required("SNOWFLAKE_PASSWORD"),
    warehouse: required("SNOWFLAKE_WAREHOUSE"),
    database: required("SNOWFLAKE_DATABASE"),
    ...(schema ? { schema } : {}),
    ...(role ? { role } : {}),
  };
}

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function missingTable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return /does not exist|002003/i.test(message);
}

describe.skipIf(!snowflakeReady())("Snowflake export integration", () => {
  let source!: SnowflakeConnectionConfig;
  let client!: SqlClient;

  beforeAll(() => {
    source = snowflakeConfig();
    const session = toConnectionOptions(source);
    client = createSnowflakeHttpClient({
      account: session.account,
      username: session.username,
      ...(session.password ? { password: session.password } : {}),
      ...(session.warehouse ? { warehouse: session.warehouse } : {}),
      ...(session.database ? { database: session.database } : {}),
      ...(session.schema ? { schema: session.schema } : {}),
      ...(session.role ? { role: session.role } : {}),
      timeoutMs: 120_000,
    });
  });

  afterAll(async () => {
    await client?.end();
  });

  const fixture: ExportFixture = {
    open: () => createDatasetExporter(source),
    target: (table) => ({ name: table }),
    async rows(target: ExportTarget) {
      const qualified = quoteIdent(target.name);
      try {
        const result = await client.query(
          `SELECT "id" AS "id", "label" AS "label", "amount" AS "amount", "active" AS "active", "meta" AS "meta" FROM ${qualified} ORDER BY "id"`,
        );
        return result.rows;
      } catch (error) {
        if (missingTable(error)) {
          return [];
        }
        throw error;
      }
    },
    async drop(target: ExportTarget) {
      await client.query(`DROP TABLE IF EXISTS ${quoteIdent(target.name)}`).catch(() => undefined);
    },
  };

  registerExportContract(fixture);
});
