import { describe, expect, it } from "vitest";
import {
  NEO4J_UNWIND_BATCH,
  countSeededNodesCypher,
  deleteBatchFinished,
  deleteSeededNodesCypher,
  insertNodesCypher,
  markerEquals,
  unwindBatches,
} from "./neo4j-cypher.ts";

describe("Neo4j seed Cypher", () => {
  it("creates nodes with the seed marker and deletes only those nodes", () => {
    expect(insertNodesCypher("app_accounts")).toBe(
      "UNWIND $rows AS row CREATE (n:`app_accounts`) SET n = row SET n.`_dash_seed` = $seed",
    );
    expect(deleteSeededNodesCypher("app_accounts")).toBe(
      "MATCH (n:`app_accounts`) WHERE n.`_dash_seed` = $seed WITH n LIMIT 1000 DETACH DELETE n RETURN count(*) AS n",
    );
    expect(countSeededNodesCypher("billing_invoices")).toContain("WHERE n.`_dash_seed` = $seed");
    expect(markerEquals("a")).toBe("a.`_dash_seed` = $seed");
    expect(deleteSeededNodesCypher("app_accounts")).not.toContain("DETACH DELETE n RETURN count(*) AS n MATCH");
  });

  it("rejects an unsafe label", () => {
    expect(() => insertNodesCypher("app-accounts")).toThrow(/Unsafe identifier/);
    expect(() => deleteSeededNodesCypher("app accounts")).toThrow(/Unsafe identifier/);
  });

  it("stops a delete when the batch count is missing or zero", () => {
    expect(deleteBatchFinished(Number(undefined))).toBe(true);
    expect(deleteBatchFinished(0)).toBe(true);
    expect(deleteBatchFinished(1000)).toBe(false);
  });

  it("splits a load into batches of 500", () => {
    expect(NEO4J_UNWIND_BATCH).toBe(500);
    const rows = Array.from({ length: NEO4J_UNWIND_BATCH + 1 }, (_, index) => index);
    const groups = unwindBatches(rows);
    expect(groups.map((group) => group.length)).toEqual([NEO4J_UNWIND_BATCH, 1]);
    expect(groups[0]?.[0]).toBe(0);
    expect(groups[1]?.[0]).toBe(NEO4J_UNWIND_BATCH);
    expect(unwindBatches([])).toEqual([]);
    expect(unwindBatches([1, 2, 3], 2)).toEqual([[1, 2], [3]]);
  });
});
