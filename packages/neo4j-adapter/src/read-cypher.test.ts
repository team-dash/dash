import { readFileSync } from "node:fs";
import { QueryValidationError } from "@dash/core";
import { describe, expect, it } from "vitest";
import {
  READ_CYPHER_PROCEDURES,
  assertReadOnlyCypher,
  assertReadPlan,
  cypherRowLimit,
  normalizeCypherParameters,
} from "./read-cypher.ts";

const READ = "MATCH (n:orders) RETURN n.id AS id";

const REJECTED: Array<[string, string]> = [
  ["CREATE (n:orders {id: 1}) RETURN n", "create"],
  ["CrEaTe (n:orders {id: 1}) RETURN n", "create"],
  ["MERGE (n:orders {id: 1}) RETURN n", "merge"],
  ["MATCH (n) SET n.status = 'open' RETURN n", "set"],
  ["MATCH (n) DELETE n", "delete"],
  ["MATCH (n) DETACH DELETE n", "detach"],
  ["MATCH (n) REMOVE n:orders RETURN n", "remove"],
  ["DROP INDEX orders_id", "drop"],
  ["DROP CONSTRAINT orders_id", "drop"],
  ["DROP DATABASE extra", "drop"],
  ["DROP USER dave", "drop"],
  ["CREATE DATABASE extra", "create"],
  ["CREATE USER dave SET PASSWORD 'secret'", "create"],
  ["CREATE INDEX orders_id FOR (n:orders) ON (n.id)", "create"],
  ["CREATE CONSTRAINT orders_id FOR (n:orders) REQUIRE n.id IS UNIQUE", "create"],
  ["ALTER USER dave SET PASSWORD 'secret'", "alter"],
  ["ALTER DATABASE neo4j SET ACCESS READ ONLY", "alter"],
  ["GRANT ROLE reader TO dave", "grant"],
  ["REVOKE ROLE reader FROM dave", "revoke"],
  ["DENY ACCESS ON DATABASE * TO dave", "deny"],
  ["SHOW USERS", "show"],
  ["SHOW ROLES", "show"],
  ["SHOW DATABASES", "show"],
  ["SHOW INDEXES", "show"],
  ["SHOW CONSTRAINTS", "show"],
  ["START DATABASE neo4j", "start"],
  ["STOP DATABASE neo4j", "stop"],
  ["TERMINATE TRANSACTIONS 'query-1'", "terminate"],
  ["RENAME USER dave TO dana", "rename"],
  ["ENABLE SERVER 'server-1'", "enable"],
  ["DEALLOCATE DATABASES FROM 'server-1'", "deallocate"],
  ["LOAD CSV FROM 'file:///tmp/rows.csv' AS line CREATE (:orders)", "load"],
  ["FOREACH (x IN [1] | CREATE (:orders {id: x}))", "foreach"],
  ["FOREACH (x IN [1] | SET x.a = 1)", "foreach"],
  ["USE system SHOW DATABASES", "use"],
  ["USE neo4j MATCH (n) RETURN n", "use"],
  ["EXPLAIN MATCH (n) RETURN n", "explain"],
  ["PROFILE MATCH (n) RETURN n", "profile"],
  ["CALL { CREATE (:orders) }", "create"],
  ["CALL { MATCH (n) RETURN n } IN TRANSACTIONS", "IN TRANSACTIONS"],
  ["CALL { MATCH (n) RETURN n } IN TRANSACTIONS OF 10 ROWS", "IN TRANSACTIONS"],
  ["call { match (n) return n } in transactions", "IN TRANSACTIONS"],
  ["CALL dbms.security.listUsers()", "dbms.security.listusers"],
  ["CALL DBMS.security.listUsers()", "dbms.security.listusers"],
  ["CALL /* hide */ dbms.listConfig()", "dbms.listconfig"],
  ["CALL apoc.periodic.iterate('MATCH (n) RETURN n', 'DETACH DELETE n', {})", "apoc.periodic.iterate"],
  ["CALL apoc.cypher.run('CREATE (n)', {})", "apoc.cypher.run"],
  ["CALL apoc.load.csv('file:///tmp/rows.csv')", "apoc.load.csv"],
  ["CALL apoc.import.csv({})", "apoc.import.csv"],
  ["CALL apoc.create.node(['orders'], {})", "apoc.create.node"],
  ["MATCH (n) RETURN n; CREATE (m:orders)", "one query"],
  ["MATCH (n) RETURN n;", "one query"],
  ["MATCH (n) /* CREATE", "not closed"],
  ["RETURN 'CREATE", "not closed"],
];

const ALLOWED = [
  READ,
  "RETURN 'CREATE' AS verb",
  'RETURN "DELETE" AS verb',
  "RETURN 'MERGE' AS verb",
  "MATCH (n) WHERE n.note = 'CREATE (m:orders)' RETURN n",
  "MATCH (n) WHERE n.note = \"DETACH DELETE n\" RETURN n",
  "RETURN 'it''s fine' AS note",
  String.raw`RETURN 'foo\' CREATE (n)' AS note`,
  "MATCH (n) RETURN n // CREATE (m:orders)",
  "MATCH (n) /* DELETE */ RETURN n.id AS id",
  "MATCH (n) /* CREATE (m) */ RETURN n",
  "MATCH (n) RETURN n.`CREATE` AS value",
  "MATCH (n) RETURN n.`DELETE` AS value",
  "MATCH (n:`MERGE`) RETURN n",
  "MATCH (n:`CREATE`) RETURN n",
  "MATCH (n) WHERE n.name STARTS WITH 'A' RETURN n",
  "MATCH (n) RETURN n.profile AS value",
  "MATCH (n) RETURN n.set AS value",
  "MATCH (n) RETURN n.`profile` AS value",
  "MATCH (n) WHERE n.id IN transactions RETURN n",
  "MATCH (n) WHERE n.note = 'a; CREATE' RETURN n",
  "MATCH (n) WHERE n.name = 'café' RETURN n.name AS name",
  "CALL db.labels() YIELD label RETURN label",
  "CALL db.relationshipTypes() YIELD relationshipType RETURN relationshipType",
  "CALL db.propertyKeys() YIELD propertyKey RETURN propertyKey",
  "CALL db.schema.visualization()",
  "CALL db.schema.nodeTypeProperties() YIELD propertyName RETURN propertyName",
  "CALL db.schema.relTypeProperties() YIELD propertyName RETURN propertyName",
  "CALL DB.LABELS() YIELD label RETURN label",
  "CALL /* note */ db.labels() YIELD label RETURN label",
  "CALL `db.labels`() YIELD label RETURN label",
  "CALL { MATCH (n:orders) RETURN count(n) AS n } RETURN n",
  "CALL () { RETURN 1 AS n } RETURN n",
  "CRE/**/ATE (n:orders)",
  "MATCH (s:commerce_supplier)-[:SUPPLIES]->(comp:commerce_component)-[:USED_IN]->(p:commerce_product)\nMATCH (o:commerce_order {status: 'open'})-[:HAS_LINE]->(line:commerce_line)-[:FOR_PRODUCT]->(p)\nRETURN s.name AS supplier, comp.name AS component, sum(line.amount_usd) AS open_order_value",
];

describe("assertReadOnlyCypher", () => {
  it("rejects each write and admin form", () => {
    for (const [statement, fragment] of REJECTED) {
      expect(() => assertReadOnlyCypher(statement), statement).toThrow(QueryValidationError);
      try {
        assertReadOnlyCypher(statement);
      } catch (error) {
        expect(error, statement).toBeInstanceOf(QueryValidationError);
        if (fragment.length > 0) {
          expect((error as Error).message, statement).toContain(fragment);
        }
      }
    }
  });

  it("allows a read when the write word is in a string, a comment, or a backticked name", () => {
    for (const statement of ALLOWED) {
      expect(() => assertReadOnlyCypher(statement), statement).not.toThrow();
    }
  });

  it("rejects an empty statement, a long statement, and a non-ASCII clause", () => {
    expect(() => assertReadOnlyCypher("   ")).toThrow(/empty/);
    expect(() => assertReadOnlyCypher("a".repeat(20_001))).toThrow(/too long/);
    expect(() => assertReadOnlyCypher("MATCH (n:café) RETURN n")).toThrow(/ASCII/);
    expect(() => assertReadOnlyCypher("MATCH (n) RETURN n\u0000")).toThrow(/control character/);
  });

  it("names every allowed procedure in the adapter README", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    for (const name of READ_CYPHER_PROCEDURES) {
      expect(readme).toContain(`\`${name}\``);
    }
  });
});

describe("assertReadPlan", () => {
  const readPlan = {
    operatorType: "ProduceResults",
    children: [{ operatorType: "AllNodesScan", children: [] }],
  };

  it("rejects a write operator and a missing plan", () => {
    expect(() => assertReadPlan(readPlan)).not.toThrow();
    expect(() =>
      assertReadPlan({
        operatorType: "ProduceResults",
        children: [{ operatorType: "ProcedureCall", children: [] }],
      }),
    ).not.toThrow();
    for (const operatorType of ["Create", "Merge", "SetProperty", "DetachDelete", "DeleteNode", "RemoveLabels", "LoadCSV", "Foreach", "TransactionForeach", "DropIndex"]) {
      expect(() => assertReadPlan({ operatorType, children: [] }), operatorType).toThrow(/write operator/);
    }
    expect(() =>
      assertReadPlan({
        operatorType: "ProduceResults",
        children: [{ operatorType: "Create", children: [] }],
      }),
    ).toThrow(/Create/);
    expect(() => assertReadPlan(false)).toThrow(/missing/);
    expect(() => assertReadPlan(undefined)).toThrow(/missing/);
  });
});

describe("cypher parameters and limit", () => {
  it("keeps scalar parameters and applies the row cap", () => {
    expect(normalizeCypherParameters(undefined)).toEqual({});
    expect(normalizeCypherParameters({ month: "2026-01", min: 2, open: true, note: null, ids: [1, 2] })).toEqual({
      month: "2026-01",
      min: 2,
      open: true,
      note: null,
      ids: [1, 2],
    });
    expect(cypherRowLimit(undefined)).toBe(1_000);
    expect(cypherRowLimit(10_000)).toBe(10_000);
    expect(() => cypherRowLimit(0)).toThrow(QueryValidationError);
    expect(() => cypherRowLimit(10_001)).toThrow(/10000/);
    const banned = {};
    Object.defineProperty(banned, "__proto__", { value: "x", enumerable: true });
    expect(() => normalizeCypherParameters(banned)).toThrow(/parameter/);
    expect(() => normalizeCypherParameters({ constructor: "x" })).toThrow(/parameter/);
    expect(() => normalizeCypherParameters({ "bad name": 1 })).toThrow(/parameter/);
    expect(() => normalizeCypherParameters({ nested: { id: 1 } })).toThrow(/string, number, boolean/);
    expect(() => normalizeCypherParameters(["open"])).toThrow(/must be an object/);
    expect(() => normalizeCypherParameters(null)).toThrow(/must be an object/);
    expect(() => normalizeCypherParameters({ ids: [[1]] })).toThrow(/cannot contain a list/);
  });
});
