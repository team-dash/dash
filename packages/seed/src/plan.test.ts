import { describe, expect, it } from "vitest";
import { planSeed, type PlanSource } from "./plan.ts";

function source(id: string, kind: PlanSource["kind"], createdAt: string, extra: Partial<PlanSource> = {}): PlanSource {
  return { id, name: `${kind} ${id}`, kind, createdAt, updatedAt: createdAt, ...extra };
}

describe("planSeed", () => {
  it("puts each domain on the first configured kind of its preference list", () => {
    const plan = planSeed(
      [
        source("pg", "postgres", "2026-01-01T00:00:00Z"),
        source("mongo", "mongodb", "2026-01-02T00:00:00Z"),
        source("bq", "bigquery", "2026-01-03T00:00:00Z"),
      ],
      "standard",
    );
    expect(Object.fromEntries(plan.assignments.map((item) => [item.domain, item.sourceId]))).toEqual({
      app: "pg",
      billing: "pg",
      crm: "pg",
      finance: "bq",
      product: "bq",
      marketing: "bq",
      support: "mongo",
    });
    expect(plan.assignments.find((item) => item.domain === "support")?.namespace).toBe("support_* collections");
    expect(plan.assignments.find((item) => item.domain === "finance")?.namespace).toBe("fernway_finance");
  });

  it("falls back to any writable kind, so one source receives every domain", () => {
    const plan = planSeed([source("mongo", "mongodb", "2026-01-02T00:00:00Z")], "small");
    expect(plan.assignments).toHaveLength(7);
    expect(new Set(plan.assignments.map((item) => item.sourceId))).toEqual(new Set(["mongo"]));
  });

  it("gives every usable source of the chosen kind each domain", () => {
    const plan = planSeed(
      [
        source("new", "postgres", "2026-03-01T00:00:00Z"),
        source("old", "postgres", "2026-01-01T00:00:00Z"),
        source("mysql", "mysql", "2026-01-01T00:00:00Z"),
        source("app", "mongodb", "2026-01-01T00:00:00Z", { refusal: "This is the Dash app database." }),
      ],
      "standard",
    );
    const byDomain = new Map<string, string[]>();
    for (const item of plan.assignments) {
      const list = byDomain.get(item.domain) ?? [];
      list.push(item.sourceId);
      byDomain.set(item.domain, list);
    }
    expect(Object.fromEntries(byDomain)).toEqual({
      app: ["old", "new"],
      billing: ["old", "new"],
      crm: ["mysql"],
      finance: ["old", "new"],
      product: ["old", "new"],
      marketing: ["old", "new"],
      support: ["old", "new"],
    });
    const status = Object.fromEntries(plan.sources.map((item) => [item.id, item.status]));
    expect(status).toEqual({ old: "target", new: "target", mysql: "target", app: "refused" });
    expect(plan.sources.find((item) => item.id === "new")?.domains).toEqual(["app", "billing", "finance", "product", "marketing", "support"]);
    expect(plan.sources.find((item) => item.id === "app")?.reason).toBe("This is the Dash app database.");
    expect(plan.sources.find((item) => item.id === "app")?.domains).toEqual([]);
    const again = planSeed(
      [
        source("new", "postgres", "2026-03-01T00:00:00Z"),
        source("old", "postgres", "2026-01-01T00:00:00Z"),
      ],
      "standard",
    );
    expect(again.planId).toBe(
      planSeed(
        [
          source("old", "postgres", "2026-01-01T00:00:00Z"),
          source("new", "postgres", "2026-03-01T00:00:00Z"),
        ],
        "standard",
      ).planId,
    );
    expect(planSeed([source("old", "postgres", "2026-01-01T00:00:00Z")], "standard").planId).not.toBe(again.planId);
  });

  it("changes the plan id when a target source, the size, or the assignment changes", () => {
    const sources = [source("pg", "postgres", "2026-01-01T00:00:00Z")];
    const base = planSeed(sources, "standard").planId;
    expect(planSeed(sources, "standard").planId).toBe(base);
    expect(planSeed(sources, "small").planId).not.toBe(base);
    expect(planSeed([{ ...sources[0]!, updatedAt: "2026-02-01T00:00:00Z" }], "standard").planId).not.toBe(base);
    expect(planSeed([...sources, source("mongo", "mongodb", "2026-01-02T00:00:00Z")], "standard").planId).not.toBe(base);
    expect(planSeed(sources, "standard", "pg").planId).not.toBe(base);
    expect(planSeed(sources, "standard", "pg").planId).toBe(planSeed(sources, "standard", "pg").planId);
  });

  it("gives every domain to Oracle when Oracle is the only writer", () => {
    const plan = planSeed([source("ora", "oracle", "2026-01-05T00:00:00Z")], "small");
    expect(plan.assignments).toHaveLength(7);
    expect(new Set(plan.assignments.map((item) => item.kind))).toEqual(new Set(["oracle"]));
    expect(plan.assignments.find((item) => item.domain === "app")?.namespace).toBe("fernway_app_* tables");
    const both = planSeed(
      [source("pg", "postgres", "2026-01-01T00:00:00Z"), source("ora", "oracle", "2026-01-05T00:00:00Z")],
      "small",
    );
    expect(both.assignments.every((item) => item.kind === "postgres")).toBe(true);
    expect(both.sources.find((item) => item.id === "ora")?.status).toBe("unused");
  });

  it("gives every domain to Neo4j when Neo4j is the only writer", () => {
    const plan = planSeed([source("graph", "neo4j", "2026-01-04T00:00:00Z")], "small");
    expect(plan.assignments).toHaveLength(7);
    expect(new Set(plan.assignments.map((item) => item.kind))).toEqual(new Set(["neo4j"]));
    expect(plan.assignments.find((item) => item.domain === "app")?.namespace).toBe("app_* nodes");
  });

  it("has no assignments when no source has a writer", () => {
    const plan = planSeed([source("stripe", "stripe", "2026-01-01T00:00:00Z")], "standard");
    expect(plan.assignments).toEqual([]);
    expect(plan.sources[0]?.status).toBe("unsupported");
  });

  it("gives finance to Snowflake before BigQuery", () => {
    const plan = planSeed(
      [
        source("bq", "bigquery", "2026-01-03T00:00:00Z"),
        source("sf2", "snowflake", "2026-01-05T00:00:00Z"),
        source("sf", "snowflake", "2026-01-04T00:00:00Z"),
        source("pg", "postgres", "2026-01-01T00:00:00Z"),
      ],
      "small",
    );
    expect(plan.assignments.filter((item) => item.domain === "finance").map((item) => item.sourceId)).toEqual(["sf", "sf2"]);
    expect(plan.assignments.find((item) => item.domain === "finance")).toMatchObject({
      kind: "snowflake",
      namespace: "fernway_finance",
    });
    expect(plan.assignments.find((item) => item.domain === "product")?.sourceId).toBe("bq");
    expect(plan.assignments.find((item) => item.domain === "app")?.sourceId).toBe("pg");
  });

  it("sends every domain to a selected Snowflake source", () => {
    const only = planSeed([source("sf", "snowflake", "2026-01-07T00:00:00Z")], "small");
    expect(only.assignments.map((item) => item.domain)).toEqual(["finance"]);
    expect(only.assignments[0]?.namespace).toBe("fernway_finance");
    const selected = planSeed([source("sf", "snowflake", "2026-01-07T00:00:00Z")], "small", "sf");
    expect(selected.assignments).toHaveLength(7);
    expect(new Set(selected.assignments.map((item) => item.kind))).toEqual(new Set(["snowflake"]));
    expect(selected.assignments.find((item) => item.domain === "app")?.namespace).toBe("fernway_app");
  });

  it("gives every domain to MySQL when MySQL is the only writer", () => {
    const plan = planSeed([source("sql", "mysql", "2026-01-06T00:00:00Z")], "small");
    expect(plan.assignments).toHaveLength(7);
    expect(new Set(plan.assignments.map((item) => item.kind))).toEqual(new Set(["mysql"]));
    expect(plan.assignments.find((item) => item.domain === "app")?.namespace).toBe("fernway_app");
  });

  it("sends every domain to the selected source", () => {
    const sources = [
      source("pg", "postgres", "2026-01-01T00:00:00Z"),
      source("ora", "oracle", "2026-01-05T00:00:00Z"),
      source("sql", "mysql", "2026-01-06T00:00:00Z"),
    ];
    const oracle = planSeed(sources, "small", "ora");
    expect(oracle.assignments).toHaveLength(7);
    expect(new Set(oracle.assignments.map((item) => item.sourceId))).toEqual(new Set(["ora"]));
    expect(oracle.sources.find((item) => item.id === "pg")?.reason).toBe("The selected source receives every domain.");
    const mysql = planSeed(sources, "small", "sql");
    expect(new Set(mysql.assignments.map((item) => item.kind))).toEqual(new Set(["mysql"]));
    expect(mysql.planId).not.toBe(oracle.planId);
    expect(planSeed(sources, "small", "missing").assignments).toEqual([]);
    expect(planSeed(sources, "small", " ").assignments.map((item) => item.sourceId)).toEqual(
      planSeed(sources, "small").assignments.map((item) => item.sourceId),
    );
  });
});
