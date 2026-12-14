import { cassandraSession, createCassandraAdapter, type CassandraAdapter } from "@dash/adapter-cassandra";
import type { CassandraConnectionConfig, ExportTarget } from "@dash/core";
import { Client } from "cassandra-driver";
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

function cassandraConfig(keyspace = process.env.DASH_TEST_CASSANDRA_KEYSPACE ?? "dash"): CassandraConnectionConfig {
  return {
    kind: "cassandra",
    host: process.env.DASH_TEST_CASSANDRA_HOST ?? "127.0.0.1",
    port: port("DASH_TEST_CASSANDRA_PORT", 39042),
    keyspace,
    localDataCenter: process.env.DASH_TEST_CASSANDRA_LOCAL_DC ?? "datacenter1",
    user: process.env.DASH_TEST_CASSANDRA_USER ?? "dash",
    password: process.env.DASH_TEST_CASSANDRA_PASSWORD ?? "dash",
  };
}

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function missingTable(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  return message.includes("does not exist") || message.includes("unconfigured table") || message.includes("unknown table");
}

function idOrder(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

describe("Cassandra export", () => {
  const source = cassandraConfig();
  const session = cassandraSession(source);
  const client = new Client({
    contactPoints: session.contactPoints,
    localDataCenter: session.localDataCenter,
    protocolOptions: { port: session.port },
    keyspace: session.keyspace,
    credentials: { username: session.user ?? "", password: session.password ?? "" },
    socketOptions: { connectTimeout: 10_000, readTimeout: 30_000 },
  });
  let adapter: CassandraAdapter;

  beforeAll(async () => {
    adapter = createCassandraAdapter(source);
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
    await client.shutdown();
  });

  const fixture: ExportFixture = {
    open: () => createDatasetExporter(source),
    target: (table) => ({ name: table }),
    async rows(target: ExportTarget) {
      try {
        const result = await adapter.query({
          resource: target.name,
          columns: ["id", "label", "amount", "active", "meta"],
          limit: 100,
        });
        return [...result.rows].sort((left, right) => idOrder(left.id) - idOrder(right.id));
      } catch (error) {
        if (missingTable(error)) {
          return [];
        }
        throw error;
      }
    },
    async drop(target: ExportTarget) {
      const keyspace = session.keyspace ?? "dash";
      await client.execute(`DROP TABLE IF EXISTS ${quoteIdent(keyspace)}.${quoteIdent(target.name)}`).catch(() => undefined);
    },
  };

  registerExportContract(fixture);

  it("returns each value through the Cassandra adapter", async () => {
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
        limit: 10,
      });
      const rows = [...result.rows].sort((left, right) => idOrder(left.id) - idOrder(right.id));
      expect(rows).toHaveLength(2);
      const first = rows[0];
      const second = rows[1];
      expect(String(first?.id)).toBe("7");
      expect(first?.label).toBe("Ada");
      expect(Number(first?.amount)).toBeCloseTo(1.5);
      expect(first?.active).toBe(false);
      expect(String(first?.day)).toBe("2024-01-02");
      expect(String(first?.at)).toBe("2024-01-02T03:04:05.000Z");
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

  it("creates a keyspace and the adapter reads that keyspace", async () => {
    const keyspace = `k${exportTableName().slice(4)}`;
    const table = exportTableName();
    const exporter = fixture.open();
    const reader = createCassandraAdapter(cassandraConfig(keyspace));
    try {
      await exporter.exportDataset({
        dataset: {
          name: "Orders",
          columns: [{ name: "label", type: "string", nullable: false }],
          rows: [{ label: "alpha" }],
        },
        target: { namespace: keyspace, name: table },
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
      await client.execute(`DROP KEYSPACE IF EXISTS ${quoteIdent(keyspace)}`).catch(() => undefined);
    }
  });
});
