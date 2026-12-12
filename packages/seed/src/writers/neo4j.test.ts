import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import neo4j, { type Session } from "neo4j-driver";
import { Neo4jAdapter, resolveNeo4jTarget } from "@dash/adapter-neo4j";
import { generateDataset } from "../generate.ts";
import { NOT_READY, neo4jConfig } from "../test-clusters.ts";
import { commerceAnswers, linkedFernwayAccount, type AccountLinkRow } from "./neo4j-commerce.ts";
import { acquireNeo4jClusterLock } from "./neo4j-lock.ts";
import { SEED_QUESTIONS } from "./neo4j-questions.ts";
import { Neo4jSeedWriter, nodeLabel } from "./neo4j.ts";
import { ForeignNamespaceError, MANIFEST } from "./types.ts";

const AS_OF = new Date("2026-11-01T00:00:00.000Z");
const dataset = generateDataset({ asOf: AS_OF, size: "small" });
const options = { size: "small" as const, asOf: AS_OF };
const config = neo4jConfig();
const target = resolveNeo4jTarget(config);
const driver = neo4j.driver(target.uri, neo4j.auth.basic(target.user, target.password), {
  telemetryDisabled: true,
  userAgent: "dash-seed-test",
});
let writer: Neo4jSeedWriter;
let releaseLock: (() => Promise<void>) | undefined;
let fixtureBefore: Record<string, number> = {};

function plain(value: unknown): unknown {
  if (neo4j.isInt(value)) return value.toNumber();
  if (Array.isArray(value)) return value.map((item) => plain(item));
  if (value !== null && typeof value === "object") {
    const row: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) row[key] = plain(item);
    return row;
  }
  return value;
}

async function query(session: Session, text: string): Promise<Record<string, unknown>[]> {
  const result = await session.run(text);
  return result.records.map((record) => {
    const row: Record<string, unknown> = {};
    for (const key of record.keys) {
      if (typeof key !== "string") continue;
      row[key] = plain(record.get(key));
    }
    return row;
  });
}

async function countLabel(session: Session, label: string): Promise<number> {
  const rows = await query(session, `MATCH (n:\`${label}\`) RETURN count(n) AS n`);
  return Number(rows[0]?.n ?? 0);
}

function textOrder(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function table(domainKey: string, name: string) {
  const domain = dataset.domains.find((item) => item.key === domainKey);
  const found = domain?.tables.find((item) => item.name === name);
  if (!found) throw new Error(`Missing ${domainKey}.${name}`);
  return found;
}

function accountLink(): AccountLinkRow | null {
  return linkedFernwayAccount(table("app", "accounts").rows as unknown as AccountLinkRow[]);
}

describe("Neo4jSeedWriter", () => {
  beforeAll(async () => {
    releaseLock = await acquireNeo4jClusterLock();
    const session = driver.session({ database: target.database });
    try {
      await session.run("RETURN 1");
      for (const label of ["orders", "customers", "revenue"]) fixtureBefore[label] = await countLabel(session, label);
    } catch (error) {
      throw new Error(NOT_READY("Neo4j"), { cause: error });
    } finally {
      await session.close();
    }
    writer = new Neo4jSeedWriter(config);
  }, 180_000);

  afterAll(async () => {
    const session = driver.session({ database: target.database });
    try {
      if (writer) {
        for (const domain of dataset.domains) await writer.remove(domain.key).catch(() => undefined);
      }
      const labels = [
        ...dataset.domains.flatMap((domain) => domain.tables.map((item) => nodeLabel(domain.key, item.name))),
        "commerce_supplier",
        "commerce_component",
        "commerce_product",
        "commerce_customer",
        "commerce_order",
        "commerce_line",
        "crm_notes",
        MANIFEST,
      ];
      for (const label of labels) {
        await session.run(`DROP CONSTRAINT \`seed_pk_${label}\` IF EXISTS`).catch(() => undefined);
        await session.run(`MATCH (n:\`${label}\`) DETACH DELETE n`).catch(() => undefined);
      }
    } finally {
      await session.close();
      await writer?.close();
      await driver.close();
      await releaseLock?.();
    }
  });

  it("writes every domain, and Dash reads the nodes through the adapter", async () => {
    for (const domain of dataset.domains) {
      expect(await writer.inspect(domain)).toEqual({ state: "absent", conflicts: [] });
      const results = await writer.replace(domain, options);
      expect(results).toEqual(domain.tables.map((item) => ({ table: item.name, rows: item.rows.length })));
      expect((await writer.inspect(domain)).state).toBe("owned");
    }

    const adapter = Neo4jAdapter.fromConfig(config);
    try {
      const plans = table("app", "plans");
      const listed = await adapter.query({
        resource: "node.app_plans",
        columns: ["plan_id", "name"],
        orderBy: [{ column: "plan_id", direction: "asc" }],
        limit: 10,
      });
      expect(listed.rows).toEqual([...plans.rows].sort((left, right) => textOrder(String(left.plan_id), String(right.plan_id))).map((row) => ({
        plan_id: row.plan_id,
        name: row.name,
      })));
      const invoices = await adapter.query({
        resource: "node.billing_invoices",
        columns: ["invoice_id"],
        orderBy: [{ column: "invoice_id", direction: "asc" }],
        limit: 1000,
      });
      expect(invoices.rowCount).toBe(1000);
      expect(invoices.truncated).toBe(true);
      const wave = await adapter.query({
        resource: "node.commerce_customer",
        columns: ["customer_id", "name"],
        filters: [{ column: "name", op: "eq", value: "Wave Studios" }],
        limit: 5,
      });
      expect(wave.rows).toEqual([{ customer_id: "cust_wave", name: "Wave Studios" }]);
    } finally {
      await adapter.close();
    }
  });

  it("answers the published questions, and the question doc matches those answers", async () => {
    const doc = readFileSync(new URL("../../../../docs/neo4j-seed-questions.md", import.meta.url), "utf8");
    const derived = commerceAnswers(accountLink());
    const accounts = table("app", "accounts").rows;
    const activeEnterprise = accounts
      .filter((row) => row.segment === "Enterprise" && row.status === "active")
      .sort((left, right) => Number(right.mrr_usd) - Number(left.mrr_usd) || textOrder(String(left.account_id), String(right.account_id)))
      .slice(0, 3)
      .map((row) => ({ account_id: row.account_id, name: row.name }));
    const invoices = [...table("billing", "invoices").rows].sort((left, right) => textOrder(String(left.invoice_id), String(right.invoice_id)));
    const user = table("app", "users").rows.find((row) => row.user_id === "usr_000288000");
    const account = accounts.find((row) => row.account_id === user?.account_id);
    const plan = table("app", "plans").rows.find((row) => row.plan_id === account?.plan_id);
    const fromDataset: Record<string, Record<string, unknown>[]> = {
      q01: [{ plans: table("app", "plans").rows.length }],
      q02: [{ accounts: accounts.length }],
      q06: activeEnterprise,
      q07: [{ invoice_id: invoices[1000]?.invoice_id }],
      q11: [{ user_name: user?.full_name, account_id: account?.account_id, account_name: account?.name, plan_name: plan?.name }],
    };
    const fromCatalog: Record<string, Record<string, unknown>[]> = {
      q03: [{ suppliers: derived.counts.suppliers, components: derived.counts.components, products: derived.counts.products }],
      q04: [derived.wave],
      q05: derived.accountLink ? [derived.accountLink] : [],
      q08: derived.waveOpenOrders,
      q09: derived.suppliersWithoutNote,
      q10: derived.customerPage,
      q12: derived.pathSample,
      q13: derived.recommendations,
      q14: derived.delayImpact,
      q15: derived.segments,
      q16: derived.componentRank,
      q17: derived.revenueAtRisk,
    };

    const session = driver.session({ database: target.database });
    try {
      for (const question of SEED_QUESTIONS) {
        expect(doc, question.id).toContain(question.cypher);
        expect(doc, question.id).toContain(JSON.stringify(question.answer));
        if (fromDataset[question.id]) expect(question.answer, question.id).toEqual(fromDataset[question.id]);
        if (fromCatalog[question.id]) expect(question.answer, question.id).toEqual(fromCatalog[question.id]);
        expect(await query(session, question.cypher), question.id).toEqual(question.answer);
      }
    } finally {
      await session.close();
    }
  });

  it("runs the open-order value query through the read-only Cypher path", async () => {
    const question = SEED_QUESTIONS.find((item) => item.id === "q17");
    if (!question) {
      throw new Error("Missing commerce question q17");
    }
    const expected = commerceAnswers(accountLink()).revenueAtRisk;
    const adapter = Neo4jAdapter.fromConfig(config);
    try {
      const result = await adapter.query({
        resource: "cypher",
        statement: question.cypher,
        limit: 100,
      });
      expect(result.truncated).toBe(false);
      expect(result.rows).toEqual(expected);
    } finally {
      await adapter.close();
    }
  });

  it("replaces an owned domain and the commerce graph without duplicate nodes", async () => {
    const app = dataset.domains.find((domain) => domain.key === "app")!;
    await writer.replace(app, options);
    const session = driver.session({ database: target.database });
    try {
      expect(await countLabel(session, "app_accounts")).toBe(table("app", "accounts").rows.length);
      expect(await countLabel(session, "app_users")).toBe(table("app", "users").rows.length);
      expect(await countLabel(session, "commerce_customer")).toBe(9);
      expect(await countLabel(session, "commerce_order")).toBe(19);
      const members = await query(session, "MATCH ()-[r:MEMBER_OF]->() RETURN count(r) AS n");
      expect(members[0]?.n).toBe(table("app", "users").rows.length);
      const link = await query(session, "MATCH (:commerce_customer {name: 'Wave Studios'})-[:SAME_ACCOUNT]->(a:app_accounts) RETURN a.account_id AS account_id");
      expect(link).toEqual([{ account_id: accountLink()?.account_id }]);
    } finally {
      await session.close();
    }
  });

  it("refuses a label that it did not create and leaves that node in place", async () => {
    await writer.remove("marketing");
    const session = driver.session({ database: target.database });
    const marketing = dataset.domains.find((domain) => domain.key === "marketing")!;
    try {
      await session.run("CREATE (:marketing_campaigns {campaign_id: 'keep', name: 'Budget'})");
      expect(await writer.inspect(marketing)).toEqual({ state: "foreign", conflicts: ["marketing_campaigns"] });
      await expect(writer.replace(marketing, options)).rejects.toBeInstanceOf(ForeignNamespaceError);
      await expect(writer.remove("marketing")).rejects.toBeInstanceOf(ForeignNamespaceError);
      const kept = await query(session, "MATCH (n:marketing_campaigns) RETURN n.campaign_id AS campaign_id, n.name AS name");
      expect(kept).toEqual([{ campaign_id: "keep", name: "Budget" }]);
    } finally {
      await session.run("MATCH (n:marketing_campaigns) DETACH DELETE n");
      await session.close();
    }
  });

  it("refuses a seed label that the manifest does not list", async () => {
    const crm = dataset.domains.find((domain) => domain.key === "crm")!;
    const session = driver.session({ database: target.database });
    try {
      const before = await countLabel(session, "crm_opportunities");
      await session.run(
        `MATCH (m:\`${MANIFEST}\` {domain: 'crm'})
         SET m.tables = [label IN m.tables WHERE label <> 'crm_opportunities']`,
      );
      expect(await writer.inspect(crm)).toEqual({ state: "foreign", conflicts: ["crm_opportunities"] });
      await expect(writer.replace(crm, options)).rejects.toBeInstanceOf(ForeignNamespaceError);
      expect(await countLabel(session, "crm_opportunities")).toBe(before);
      await session.run(
        `MATCH (m:\`${MANIFEST}\` {domain: 'crm'})
         SET m.tables = m.tables + 'crm_opportunities'`,
      );
    } finally {
      await session.close();
    }
  });

  it("removes only labels that it owns and leaves the fixture nodes", async () => {
    const session = driver.session({ database: target.database });
    try {
      await session.run("CREATE (:crm_notes {id: 7})");
      for (const domain of dataset.domains) {
        if (domain.key === "marketing") expect(await writer.remove(domain.key)).toBe(false);
        else expect(await writer.remove(domain.key)).toBe(true);
      }
      expect(await writer.remove("app")).toBe(false);
      expect(await countLabel(session, "crm_notes")).toBe(1);
      expect(await countLabel(session, "commerce_customer")).toBe(0);
      expect(await countLabel(session, "app_accounts")).toBe(0);
      for (const [label, count] of Object.entries(fixtureBefore)) {
        expect(await countLabel(session, label), label).toBe(count);
      }
      await session.run("MATCH (n:crm_notes) DETACH DELETE n");
    } finally {
      await session.close();
    }
  });
});
