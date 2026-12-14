import { createDatabricksClient, toConnectionOptions } from "@dash/adapter-databricks";
import type { DatabricksConnectionConfig, ExportTarget } from "@dash/core";
import { afterAll, beforeAll, describe } from "vitest";
import { registerExportContract, type ExportFixture } from "./contract.ts";
import { createDatasetExporter } from "./exporter.ts";

/**
 * This test runs only when Databricks environment variables are set.
 * It needs DATABRICKS_HOST, DATABRICKS_HTTP_PATH, DATABRICKS_TOKEN, DATABRICKS_CATALOG, and DATABRICKS_SCHEMA.
 * The token needs CAN USE on the SQL warehouse.
 * The token needs USE CATALOG and USE SCHEMA.
 * The token needs CREATE TABLE, SELECT, MODIFY, and DROP on the schema.
 * The test creates tables in that schema and then drops them.
 */

const REQUIRED = [
  "DATABRICKS_HOST",
  "DATABRICKS_HTTP_PATH",
  "DATABRICKS_TOKEN",
  "DATABRICKS_CATALOG",
  "DATABRICKS_SCHEMA",
] as const;

function databricksReady(): boolean {
  return REQUIRED.every((name) => (process.env[name] ?? "").trim().length > 0);
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Set ${name} for the Databricks export test.`);
  }
  return value;
}

function databricksConfig(): DatabricksConnectionConfig {
  const endpoint = process.env.DATABRICKS_API_ENDPOINT?.trim();
  return {
    kind: "databricks",
    host: required("DATABRICKS_HOST"),
    httpPath: required("DATABRICKS_HTTP_PATH"),
    token: required("DATABRICKS_TOKEN"),
    catalog: required("DATABRICKS_CATALOG"),
    schema: required("DATABRICKS_SCHEMA"),
    ...(endpoint ? { apiEndpoint: endpoint } : {}),
  };
}

function quoteIdent(name: string): string {
  return "`" + name.replaceAll("`", "``") + "`";
}

function missingTable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return /does not exist|TABLE_OR_VIEW_NOT_FOUND|not found/i.test(message);
}

describe.skipIf(!databricksReady())("Databricks export integration", () => {
  let source!: DatabricksConnectionConfig;
  let catalog = "";
  let schema = "";
  let client!: ReturnType<typeof createDatabricksClient>;

  beforeAll(() => {
    source = databricksConfig();
    const session = toConnectionOptions(source);
    catalog = session.catalog ?? "";
    schema = session.schema ?? "";
    client = createDatabricksClient({
      host: session.host,
      warehouseId: session.warehouseId,
      token: session.token,
      origin: session.origin,
      ...(session.catalog ? { catalog: session.catalog } : {}),
      ...(session.schema ? { schema: session.schema } : {}),
    });
  });

  afterAll(async () => {
    await client?.end();
  });

  const fixture: ExportFixture = {
    open: () => createDatasetExporter(source),
    target: (table) => ({ name: table }),
    async rows(target: ExportTarget) {
      const qualified = `${quoteIdent(catalog)}.${quoteIdent(schema)}.${quoteIdent(target.name)}`;
      try {
        const result = await client.query(
          `SELECT ${quoteIdent("id")} AS ${quoteIdent("id")}, ${quoteIdent("label")} AS ${quoteIdent("label")}, ${quoteIdent("amount")} AS ${quoteIdent("amount")}, ${quoteIdent("active")} AS ${quoteIdent("active")}, ${quoteIdent("meta")} AS ${quoteIdent("meta")} FROM ${qualified} ORDER BY ${quoteIdent("id")}`,
          [],
          120_000,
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
      const qualified = `${quoteIdent(catalog)}.${quoteIdent(schema)}.${quoteIdent(target.name)}`;
      await client.query(`DROP TABLE IF EXISTS ${qualified}`, [], 120_000).catch(() => undefined);
    },
  };

  registerExportContract(fixture);
});
