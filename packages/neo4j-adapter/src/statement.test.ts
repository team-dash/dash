import { QueryValidationError } from "@dash/core";
import neo4j, { type Driver, type Integer } from "neo4j-driver";
import { describe, expect, it } from "vitest";
import { Neo4jAdapter } from "./adapter.ts";
import { CYPHER_QUERY_TIMEOUT_MS } from "./read-cypher.ts";

interface SessionCall {
  config: {
    database?: string;
    defaultAccessMode?: string;
    fetchSize?: number;
  };
  timeout?: number;
  queries: string[];
}

function plan(operatorType: string) {
  return { operatorType, children: [] as Array<{ operatorType: string; children: [] }> };
}

function fakeDriver(options: {
  records?: Array<Record<string, unknown>>;
  plan?: { operatorType: string; children?: unknown[] } | false;
  onSession?: () => void;
}): { driver: Driver; calls: SessionCall[] } {
  const calls: SessionCall[] = [];
  const driver = {
    session(config: SessionCall["config"]) {
      options.onSession?.();
      const call: SessionCall = { config, queries: [] };
      calls.push(call);
      return {
        async executeRead(
          work: (tx: {
            run: (text: string, parameters: Record<string, unknown>) => unknown;
          }) => Promise<unknown>,
          txConfig?: { timeout?: number },
        ) {
          call.timeout = txConfig?.timeout;
          return work({
            run(text: string, parameters: Record<string, unknown>) {
              call.queries.push(text);
              if (text.startsWith("EXPLAIN\n")) {
                return {
                  async summary() {
                    return { plan: options.plan === undefined ? plan("ProduceResults") : options.plan };
                  },
                };
              }
              const rows = options.records ?? [];
              return {
                parameters,
                async *[Symbol.asyncIterator]() {
                  for (const row of rows) {
                    yield { keys: Object.keys(row), get: (key: string) => row[key] };
                  }
                },
              };
            },
          });
        },
        async close() {},
      };
    },
    async close() {},
  };
  return { driver: driver as unknown as Driver, calls };
}

describe("Neo4j read-only Cypher", () => {
  it("uses a read session, a 60 second timeout, and the row cap", async () => {
    const { driver, calls } = fakeDriver({
      records: [{ month: "2026-01" }, { month: "2026-02" }, { month: "2026-03" }],
    });
    const adapter = new Neo4jAdapter(driver, "neo4j");
    try {
      const page = await adapter.query({
        resource: "cypher",
        statement: "MATCH (n:revenue) RETURN n.month AS month",
        limit: 2,
        parameters: { min: 2, label: "open" },
      });
      expect(page.rows).toEqual([{ month: "2026-01" }, { month: "2026-02" }]);
      expect(page.rowCount).toBe(2);
      expect(page.truncated).toBe(true);
      expect(page.columns.map((column) => column.name)).toEqual(["month"]);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.config).toMatchObject({
        database: "neo4j",
        defaultAccessMode: neo4j.session.READ,
        fetchSize: 3,
      });
      expect(calls[0]?.timeout).toBe(CYPHER_QUERY_TIMEOUT_MS);
      expect(calls[0]?.timeout).toBe(60_000);
      expect(calls[0]?.queries).toEqual([
        "EXPLAIN\nMATCH (n:revenue) RETURN n.month AS month",
        "MATCH (n:revenue) RETURN n.month AS month",
      ]);
    } finally {
      await adapter.close();
    }
  });

  it("uses the default limit of 1000 when the query omits limit", async () => {
    const { driver, calls } = fakeDriver({ records: [] });
    const adapter = new Neo4jAdapter(driver, "neo4j");
    try {
      const result = await adapter.query({
        resource: "cypher",
        statement: "MATCH (n) RETURN n",
      });
      expect(result.rows).toEqual([]);
      expect(result.truncated).toBe(false);
      expect(calls[0]?.config.fetchSize).toBe(1_001);
    } finally {
      await adapter.close();
    }
  });

  it("rejects a write plan and does not run the statement", async () => {
    const { driver, calls } = fakeDriver({
      plan: { operatorType: "ProduceResults", children: [plan("Create")] },
      records: [{ id: 1 }],
    });
    const adapter = new Neo4jAdapter(driver, "neo4j");
    try {
      await expect(
        adapter.query({ resource: "cypher", statement: "MATCH (n) RETURN n" }),
      ).rejects.toThrow(/write operator: Create/);
      expect(calls[0]?.queries).toEqual(["EXPLAIN\nMATCH (n) RETURN n"]);
    } finally {
      await adapter.close();
    }
  });

  it("rejects a write clause before it opens a session", async () => {
    const { driver } = fakeDriver({
      onSession() {
        throw new Error("session opened");
      },
    });
    const adapter = new Neo4jAdapter(driver, "neo4j");
    try {
      await expect(
        adapter.query({ resource: "cypher", statement: "CREATE (n:orders {id: 1}) RETURN n" }),
      ).rejects.toBeInstanceOf(QueryValidationError);
      await expect(
        adapter.query({
          resource: "cypher",
          statement: "MATCH (n) RETURN n",
          filters: [{ column: "id", op: "eq", value: 1 }],
        }),
      ).rejects.toThrow(/filters, order, and offset/);
      await expect(
        adapter.query({ resource: "cypher", statement: "MATCH (n) RETURN n", limit: 10_001 }),
      ).rejects.toThrow(/10000/);
    } finally {
      await adapter.close();
    }
  });

  it("binds an integer parameter as a Neo4j integer", async () => {
    let seen: Record<string, unknown> = {};
    const calls: SessionCall[] = [];
    const driver = {
      session(config: SessionCall["config"]) {
        const call: SessionCall = { config, queries: [] };
        calls.push(call);
        return {
          async executeRead(
            work: (tx: { run: (text: string, parameters: Record<string, unknown>) => unknown }) => Promise<unknown>,
          ) {
            return work({
              run(text: string, parameters: Record<string, unknown>) {
                call.queries.push(text);
                seen = parameters;
                if (text.startsWith("EXPLAIN\n")) {
                  return { async summary() { return { plan: plan("ProduceResults") }; } };
                }
                return { async *[Symbol.asyncIterator]() {} };
              },
            });
          },
          async close() {},
        };
      },
      async close() {},
    };
    const adapter = new Neo4jAdapter(driver as unknown as Driver, "neo4j");
    try {
      await adapter.query({
        resource: "cypher",
        statement: "MATCH (n) WHERE n.total > $min RETURN n.id AS id",
        parameters: { min: 2, ids: [1, 2] },
        limit: 5,
      });
      expect(neo4j.isInt(seen.min)).toBe(true);
      expect((seen.min as Integer).toNumber()).toBe(2);
      expect(Array.isArray(seen.ids)).toBe(true);
      expect((seen.ids as Integer[]).map((value) => value.toNumber())).toEqual([1, 2]);
    } finally {
      await adapter.close();
    }
  });
});
