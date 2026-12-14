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
    expect(both.assignments.filter((item) => item.sourceId === "pg")).toHaveLength(7);
    expect(both.sources.find((item) => item.id === "ora")).toMatchObject({ status: "target", domains: ["app"] });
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

  function domainsBySource(plan: ReturnType<typeof planSeed>): Record<string, string[]> {
    return Object.fromEntries(plan.sources.map((item) => [item.id, item.domains]));
  }

  it("gives mysql crm and gives oracle and neo4j their best domain", () => {
    const sources = [
      source("pg", "postgres", "2026-01-01T00:00:00Z"),
      source("sql", "mysql", "2026-01-02T00:00:00Z"),
      source("mongo", "mongodb", "2026-01-03T00:00:00Z"),
      source("bq", "bigquery", "2026-01-04T00:00:00Z"),
      source("graph", "neo4j", "2026-01-05T00:00:00Z"),
      source("ora", "oracle", "2026-01-06T00:00:00Z"),
    ];
    const plan = planSeed(sources, "small");
    const byDomain = new Map<string, string[]>();
    for (const item of plan.assignments) {
      const list = byDomain.get(item.domain) ?? [];
      list.push(item.sourceId);
      byDomain.set(item.domain, list);
    }
    expect(Object.fromEntries(byDomain)).toEqual({
      app: ["pg", "graph", "ora"],
      billing: ["pg"],
      crm: ["sql"],
      finance: ["bq"],
      product: ["bq"],
      marketing: ["bq"],
      support: ["mongo"],
    });
    expect(domainsBySource(plan)).toEqual({
      pg: ["app", "billing"],
      sql: ["crm"],
      mongo: ["support"],
      bq: ["finance", "product", "marketing"],
      graph: ["app"],
      ora: ["app"],
    });
    expect(plan.sources.filter((item) => item.status === "target").map((item) => item.id)).toEqual([
      "pg",
      "sql",
      "mongo",
      "bq",
      "graph",
      "ora",
    ]);
    expect(plan.sources.find((item) => item.id === "ora")?.reason).toBe("This is the best fit for this kind.");
    expect(plan.sources.find((item) => item.id === "graph")?.reason).toBe("This is the best fit for this kind.");
    expect(plan.sources.find((item) => item.id === "sql")?.reason).toBeNull();
    expect(plan.assignments.find((item) => item.sourceId === "ora")).toMatchObject({
      domain: "app",
      kind: "oracle",
      namespace: "fernway_app_* tables",
    });
    expect(plan.assignments.find((item) => item.sourceId === "graph")).toMatchObject({
      domain: "app",
      kind: "neo4j",
      namespace: "app_* nodes",
    });
    const withoutOracle = planSeed(sources.filter((item) => item.id !== "ora"), "small");
    expect(withoutOracle.planId).not.toBe(plan.planId);
    const bumped = sources.map((item) => (item.id === "ora" ? { ...item, updatedAt: "2026-08-01T00:00:00Z" } : item));
    expect(planSeed(bumped, "small").planId).not.toBe(plan.planId);
    expect(planSeed([...sources].reverse(), "small").planId).toBe(plan.planId);
  });

  it("keeps the preferred domains when one source of each seedable kind exists", () => {
    const plan = planSeed(
      [
        source("pg", "postgres", "2026-01-01T00:00:00Z"),
        source("sql", "mysql", "2026-01-02T00:00:00Z"),
        source("mongo", "mongodb", "2026-01-03T00:00:00Z"),
        source("bq", "bigquery", "2026-01-04T00:00:00Z"),
        source("graph", "neo4j", "2026-01-05T00:00:00Z"),
        source("ora", "oracle", "2026-01-06T00:00:00Z"),
        source("sf", "snowflake", "2026-01-07T00:00:00Z"),
        source("blocked", "oracle", "2026-01-08T00:00:00Z", { refusal: "This is the Dash app database." }),
        source("stripe", "stripe", "2026-01-09T00:00:00Z"),
      ],
      "small",
    );
    expect(domainsBySource(plan)).toEqual({
      pg: ["app", "billing"],
      sql: ["crm"],
      mongo: ["support"],
      bq: ["product", "marketing"],
      graph: ["app"],
      ora: ["app"],
      sf: ["finance"],
      blocked: [],
      stripe: [],
    });
    expect(plan.sources.find((item) => item.id === "sf")).toMatchObject({ status: "target", reason: null, domains: ["finance"] });
    expect(plan.sources.find((item) => item.id === "blocked")).toMatchObject({
      status: "refused",
      reason: "This is the Dash app database.",
      domains: [],
    });
    expect(plan.sources.find((item) => item.id === "stripe")?.status).toBe("unsupported");
    expect(plan.assignments.filter((item) => item.domain === "app").map((item) => item.sourceId)).toEqual(["pg", "graph", "ora"]);
    expect(plan.assignments.filter((item) => item.domain === "finance").map((item) => item.sourceId)).toEqual(["sf"]);
  });

  it("breaks a best-fit tie by domain order and gives that domain to every source of the kind", () => {
    // Oracle has index 2 for app and for crm. app comes first in DOMAIN_KEYS.
    // Neo4j has index 5 for app, crm, marketing, and support. app comes first.
    const sources = [
      source("pg", "postgres", "2026-01-01T00:00:00Z"),
      source("ora-new", "oracle", "2026-04-01T00:00:00Z"),
      source("graph", "neo4j", "2026-03-01T00:00:00Z"),
      source("ora-old", "oracle", "2026-02-01T00:00:00Z"),
      source("blocked", "oracle", "2026-01-02T00:00:00Z", { refusal: "This is the Dash app database." }),
    ];
    const plan = planSeed(sources, "small");
    expect(plan.assignments.filter((item) => item.sourceId === "pg").map((item) => item.domain)).toEqual([
      "app",
      "billing",
      "crm",
      "finance",
      "product",
      "marketing",
      "support",
    ]);
    expect(plan.assignments.filter((item) => item.kind === "oracle").map((item) => [item.sourceId, item.domain])).toEqual([
      ["ora-old", "app"],
      ["ora-new", "app"],
    ]);
    expect(plan.sources.find((item) => item.id === "graph")).toMatchObject({
      status: "target",
      domains: ["app"],
      reason: "This is the best fit for this kind.",
    });
    expect(plan.sources.find((item) => item.id === "blocked")).toMatchObject({ status: "refused", domains: [] });
    expect(plan.assignments.filter((item) => item.domain === "app").map((item) => item.sourceId)).toEqual([
      "pg",
      "ora-old",
      "graph",
      "ora-new",
    ]);
    expect(planSeed([...sources].reverse(), "small").planId).toBe(plan.planId);
  });

  it("leaves other sources unused when one source is selected", () => {
    const sources = [
      source("pg", "postgres", "2026-01-01T00:00:00Z"),
      source("ora", "oracle", "2026-01-05T00:00:00Z"),
      source("graph", "neo4j", "2026-01-04T00:00:00Z"),
      source("sf", "snowflake", "2026-01-07T00:00:00Z"),
    ];
    const selected = planSeed(sources, "small", "pg");
    const automatic = planSeed(sources, "small");
    expect(selected.assignments.map((item) => item.domain)).toEqual([
      "app",
      "billing",
      "crm",
      "finance",
      "product",
      "marketing",
      "support",
    ]);
    expect(new Set(selected.assignments.map((item) => item.sourceId))).toEqual(new Set(["pg"]));
    expect(selected.sources.find((item) => item.id === "ora")).toMatchObject({
      status: "unused",
      domains: [],
      reason: "The selected source receives every domain.",
    });
    expect(selected.sources.find((item) => item.id === "graph")?.status).toBe("unused");
    expect(selected.sources.find((item) => item.id === "sf")?.domains).toEqual([]);
    expect(selected.planId).not.toBe(automatic.planId);
    expect(automatic.sources.find((item) => item.id === "ora")?.domains).toEqual(["app"]);
    expect(automatic.sources.find((item) => item.id === "sf")?.domains).toEqual(["finance"]);
  });
});
