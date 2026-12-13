import { describe, expect, it } from "vitest";
import { seedTargetOptions } from "./dev-seed-panel.tsx";

describe("seedTargetOptions", () => {
  it("offers All sources and one entry for each seedable source", () => {
    const options = seedTargetOptions([
      { id: "pg", name: "Warehouse", kind: "postgres", status: "target" },
      { id: "sql", name: "HeatWave", kind: "mysql", status: "unused" },
      { id: "ora", name: "Oracle", kind: "oracle", status: "unused" },
      { id: "graph", name: "Graph", kind: "neo4j", status: "unused" },
      { id: "stripe", name: "Billing", kind: "stripe", status: "unsupported" },
      { id: "app", name: "App", kind: "mongodb", status: "refused" },
    ]);
    expect(options.map((option) => [option.value, option.label])).toEqual([
      ["", "All sources"],
      ["pg", "Warehouse"],
      ["sql", "HeatWave"],
      ["ora", "Oracle"],
      ["graph", "Graph"],
    ]);
    expect(options[0]?.description).toBe("Dash picks a source for each domain.");
  });
});
