import { describe, expect, it } from "vitest";
import neo4j from "neo4j-driver";
import { ExportSchemaError } from "./errors.ts";
import {
  assertNeo4jExportTarget,
  createNodesCypher,
  deleteLabelCypher,
  labelExistsCypher,
  neo4jProperties,
  quoteNeo4jLabel,
  relabelCypher,
} from "./neo4j.ts";
import type { PreparedColumn } from "./values.ts";

const columns: PreparedColumn[] = [
  { name: "id", type: "integer", nullable: false },
  { name: "label", type: "string", nullable: false },
  { name: "amount", type: "decimal", nullable: true },
  { name: "active", type: "boolean", nullable: false },
  { name: "meta", type: "json", nullable: true },
];

describe("Neo4j export mapping", () => {
  it("uses the target name as a label and keeps values in parameters", () => {
    expect(quoteNeo4jLabel("orders")).toBe("`orders`");
    expect(createNodesCypher("orders")).toBe("UNWIND $rows AS row CREATE (n:`orders`) SET n = row");
    expect(createNodesCypher("orders")).not.toContain("alpha");
    expect(labelExistsCypher("orders")).toContain("MATCH (n:`orders`)");
    expect(deleteLabelCypher("orders")).toContain("DETACH DELETE n");
    expect(relabelCypher("ztemp", "orders")).toBe(
      "MATCH (n:`ztemp`) SET n:`orders` REMOVE n:`ztemp`",
    );
    expect(assertNeo4jExportTarget({ name: "orders" })).toBe("orders");
    expect(() => assertNeo4jExportTarget({ name: "orders", namespace: "exports" })).toThrow(ExportSchemaError);
    expect(() => quoteNeo4jLabel("bad name")).toThrow(/invalid label/i);
  });

  it("stores a safe integer as an integer and omits null", () => {
    const properties = neo4jProperties(columns, [4, "Ada", "1.50", true, { ok: true }]);
    expect(neo4j.isInt(properties.id)).toBe(true);
    expect(properties.label).toBe("Ada");
    expect(properties.amount).toBe("1.50");
    expect(properties.active).toBe(true);
    expect(properties.meta).toBe('{"ok":true}');
    const sparse = neo4jProperties(columns, [4, "Ada", null, false, null]);
    expect(sparse).not.toHaveProperty("amount");
    expect(sparse).not.toHaveProperty("meta");
    expect(sparse.active).toBe(false);
  });
});
