import { createClient, type ClickHouseClient } from "@clickhouse/client";
import {
  clickhouseEndpoint,
  clickhouseSession,
  createClickHouseAdapter,
  type ClickHouseAdapter,
} from "@dash/adapter-clickhouse";
import type { ClickHouseConnectionConfig, ExportTarget } from "@dash/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerExportContract, exportTableName, type ExportFixture } from "./contract.ts";
import { createDatasetExporter } from "./exporter.ts";

const NOT_READY = "Test cluster is not ready. Start it with `pnpm test:services:start`.";

function port(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid ${name}`);
  }
  return value;
}

function clickHouseConfig(database = process.env.DASH_TEST_CLICKHOUSE_DATABASE ?? "dash"): ClickHouseConnectionConfig {
  return {
    kind: "clickhouse",
    host: process.env.DASH_TEST_CLICKHOUSE_HOST ?? "127.0.0.1",
    port: port("DASH_TEST_CLICKHOUSE_PORT", 18123),
    database,
    user: process.env.DASH_TEST_CLICKHOUSE_USER ?? "dash",
    password: process.env.DASH_TEST_CLICKHOUSE_PASSWORD ?? "dash",
    ssl: false,
  };
}

function quoteIdent(name: string): string {
  return `\`${name.replaceAll("`", "``")}\``;
}

function missingTable(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  return message.includes("does not exist") || message.includes("doesn't exist") || message.includes("unknown table") || message.includes("code: 60");
}

describe("ClickHouse export", () => {
  const source = clickHouseConfig();
  const session = clickhouseSession(source);
  const writer: ClickHouseClient = createClient({
    url: clickhouseEndpoint(session),
    username: session.user,
    password: session.password ?? "",
    database: session.database,
    application: "dash-export-test",
    request_timeout: 30_000,
  });
  let adapter: ClickHouseAdapter;

  beforeAll(async () => {
    adapter = createClickHouseAdapter(source);
    try {
      const result = await adapter.testConnection();
      if (!result.ok) {
        throw new Error(result.message);
      }
    } catch (error) {
      throw new Error(`${NOT_READY} ${error instanceof Error ? error.message : ""}`);
    }
  });

  afterAll(async () => {
    await adapter?.close();
    await writer.close();
  });

  const fixture: ExportFixture = {
    open: () => createDatasetExporter(source),
    target: (table) => ({ name: table }),
    async rows(target: ExportTarget) {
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
      }
    },
    async drop(target: ExportTarget) {
      await writer
        .command({ query: `DROP TABLE IF EXISTS ${quoteIdent(session.database)}.${quoteIdent(target.name)}` })
        .catch(() => undefined);
    },
  };

  registerExportContract(fixture);

  it("returns each value through the ClickHouse adapter", async () => {
    const target = fixture.target(exportTableName());
    const exporter = fixture.open();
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
              id: 7,
              label: "Ada",
              amount: "1.50",
              active: false,
              day: "2024-01-02",
              at: "2024-01-02T03:04:05.000Z",
              meta: { ok: true },
            },
            {
              id: 8,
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
      expect(result.rows).toHaveLength(2);
      const first = result.rows[0];
      const second = result.rows[1];
      expect(first?.id).toBe(7);
      expect(first?.label).toBe("Ada");
      expect(Number(first?.amount)).toBeCloseTo(1.5);
      expect(first?.active).toBe(false);
      expect(first?.day).toBe("2024-01-02");
      expect(String(first?.at)).toContain("03:04:05");
      expect(String(first?.meta)).toContain("ok");
      expect(second?.label).toBe("Bea");
      expect(second?.amount).toBeNull();
      expect(second?.active).toBe(true);
      expect(second?.meta).toBeNull();
    } finally {
      await exporter.close();
      await fixture.drop(target);
    }
  });

  it("creates a database and the adapter reads that database", async () => {
    const database = `d${exportTableName().slice(4)}`;
    const table = exportTableName();
    const exporter = fixture.open();
    const reader = createClickHouseAdapter(clickHouseConfig(database));
    try {
      await exporter.exportDataset({
        dataset: {
          name: "Orders",
          columns: [{ name: "label", type: "string", nullable: false }],
          rows: [{ label: "alpha" }],
        },
        target: { namespace: database, name: table },
        mode: "create",
        confirmReplace: false,
      });
      const result = await reader.query({
        resource: table,
        columns: ["label"],
        limit: 10,
      });
      expect(result.rows).toEqual([{ label: "alpha" }]);
    } finally {
      await exporter.close();
      await reader.close();
      await writer.command({ query: `DROP DATABASE IF EXISTS ${quoteIdent(database)}` }).catch(() => undefined);
    }
  });
});
