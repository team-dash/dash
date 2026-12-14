import { createDynamoDbAdapter, dynamoCall, dynamoSession } from "@dash/adapter-dynamodb";
import type { DynamoDbConnectionConfig, ExportTarget } from "@dash/core";
import { beforeAll, describe, expect, it } from "vitest";
import { exportTableName, registerExportContract, type ExportFixture } from "./contract.ts";
import { createDatasetExporter } from "./exporter.ts";

/**
 * These tests use the DynamoDB Local cluster on port 8019.
 * The adapter tests use the cluster on port 8009.
 * A second cluster keeps export tables away from the fixture tables.
 */

const NOT_READY = "DynamoDB export cluster is not ready. Start it with `pnpm test:services:start`.";

function dynamoConfig(): DynamoDbConnectionConfig {
  const port = Number(process.env.DASH_TEST_DYNAMODB_EXPORT_PORT ?? 8019);
  if (!Number.isInteger(port) || port < 1) {
    throw new Error("Invalid DASH_TEST_DYNAMODB_EXPORT_PORT");
  }
  const host = process.env.DASH_TEST_DYNAMODB_EXPORT_HOST ?? "127.0.0.1";
  return {
    kind: "dynamodb",
    region: process.env.DASH_TEST_DYNAMODB_REGION ?? "us-east-1",
    accessKeyId: process.env.DASH_TEST_DYNAMODB_ACCESS_KEY_ID ?? "dash",
    secretAccessKey: process.env.DASH_TEST_DYNAMODB_SECRET_ACCESS_KEY ?? "dashsecret",
    endpoint: `http://${host}:${port}`,
  };
}

function missingTable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return /not found|non-existent|does not exist|resource not found/i.test(message);
}

describe("DynamoDB export integration", () => {
  const source = dynamoConfig();

  beforeAll(async () => {
    const adapter = createDynamoDbAdapter(source);
    try {
      const result = await adapter.testConnection();
      if (!result.ok) {
        throw new Error(`${NOT_READY} ${result.message}`);
      }
    } finally {
      await adapter.close();
    }
  });

  const fixture: ExportFixture = {
    open: () => createDatasetExporter(source),
    target: (table) => ({ name: table }),
    async rows(target: ExportTarget) {
      const adapter = createDynamoDbAdapter(source);
      try {
        const result = await adapter.query({
          resource: target.name,
          columns: ["id", "label", "amount", "active", "meta"],
          orderBy: [{ column: "id", direction: "asc" }],
          limit: 100,
        });
        return result.rows;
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
      const session = dynamoSession(source);
      await dynamoCall(session, "DeleteTable", { TableName: target.name }, AbortSignal.timeout(10_000)).catch(
        () => undefined,
      );
    },
  };

  registerExportContract(fixture);

  it("returns dataset values through the DynamoDB adapter", async () => {
    const target = { name: exportTableName() };
    const exporter = createDatasetExporter(source);
    const adapter = createDynamoDbAdapter(source);
    try {
      await exporter.exportDataset({
        dataset: {
          name: "Orders",
          columns: [
            { name: "id", type: "integer", nullable: false },
            { name: "label", type: "string", nullable: false },
            { name: "amount", type: "decimal", nullable: true },
            { name: "active", type: "boolean", nullable: false },
            { name: "day", type: "date", nullable: false },
            { name: "at", type: "timestamp", nullable: false },
            { name: "meta", type: "json", nullable: true },
          ],
          rows: [
            {
              id: 1,
              label: "O'Brien",
              amount: "1.50",
              active: false,
              day: "2024-01-02",
              at: "2024-01-02T03:04:05.000Z",
              meta: { name: "O'Brien" },
            },
            {
              id: 2,
              label: "Bea",
              amount: null,
              active: true,
              day: "2024-02-03",
              at: "2024-02-03T00:00:00.000Z",
              meta: null,
            },
          ],
        },
        target,
        mode: "create",
        confirmReplace: false,
      });
      const result = await adapter.query({
        resource: target.name,
        columns: ["id", "label", "amount", "active", "day", "at", "meta"],
        orderBy: [{ column: "id", direction: "asc" }],
        limit: 10,
      });
      expect(result.rows).toEqual([
        {
          id: 1,
          label: "O'Brien",
          amount: 1.5,
          active: false,
          day: "2024-01-02",
          at: "2024-01-02T03:04:05.000Z",
          meta: { name: "O'Brien" },
        },
        {
          id: 2,
          label: "Bea",
          amount: null,
          active: true,
          day: "2024-02-03",
          at: "2024-02-03T00:00:00.000Z",
          meta: null,
        },
      ]);
    } finally {
      await exporter.close();
      await adapter.close();
      await fixture.drop(target);
    }
  });
});
