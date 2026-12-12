export type QuestionScope = "any-store" | "neo4j-only";

export interface SeedQuestion {
  id: string;
  tier: 1 | 2 | 3 | 4;
  scope: QuestionScope;
  title: string;
  cypher: string;
  answer: Record<string, unknown>[];
}

/**
 * Questions for the small Fernway seed at as-of 2026-11-01.
 * `any-store` questions use Fernway tables. Another engine can answer them with the same columns.
 * `neo4j-only` questions use the commerce graph. Only Neo4j stores that graph.
 */
export const SEED_QUESTIONS: readonly SeedQuestion[] = [
  {
    id: "q01",
    tier: 1,
    scope: "any-store",
    title: "How many plans does Fernway sell?",
    cypher: "MATCH (p:app_plans) RETURN count(p) AS plans",
    answer: [{ plans: 5 }],
  },
  {
    id: "q02",
    tier: 1,
    scope: "any-store",
    title: "How many customer accounts exist?",
    cypher: "MATCH (a:app_accounts) RETURN count(a) AS accounts",
    answer: [{ accounts: 495 }],
  },
  {
    id: "q03",
    tier: 1,
    scope: "neo4j-only",
    title: "How many suppliers, components, and products are in the commerce catalog?",
    cypher: `MATCH (s:commerce_supplier)
WITH count(s) AS suppliers
MATCH (c:commerce_component)
WITH suppliers, count(c) AS components
MATCH (p:commerce_product)
RETURN suppliers, components, count(p) AS products`,
    answer: [{ suppliers: 3, components: 5, products: 5 }],
  },
  {
    id: "q04",
    tier: 1,
    scope: "neo4j-only",
    title: "Which commerce customer is named Wave Studios?",
    cypher: `MATCH (c:commerce_customer {name: 'Wave Studios'})
RETURN c.customer_id AS customer_id, c.name AS name`,
    answer: [{ customer_id: "cust_wave", name: "Wave Studios" }],
  },
  {
    id: "q05",
    tier: 1,
    scope: "neo4j-only",
    title: "Which Fernway account is linked to Wave Studios?",
    cypher: `MATCH (c:commerce_customer {name: 'Wave Studios'})-[:SAME_ACCOUNT]->(a:app_accounts)
RETURN a.account_id AS account_id, a.name AS account_name`,
    answer: [{ account_id: "acc_000288", account_name: "den Adel - van den Pol" }],
  },
  {
    id: "q06",
    tier: 2,
    scope: "any-store",
    title: "Which three active Enterprise accounts have the highest MRR?",
    cypher: `MATCH (a:app_accounts)
WHERE a.segment = 'Enterprise' AND a.status = 'active'
RETURN a.account_id AS account_id, a.name AS name
ORDER BY a.mrr_usd DESC, a.account_id ASC
LIMIT 3`,
    answer: [
      { account_id: "acc_000288", name: "den Adel - van den Pol" },
      { account_id: "acc_000069", name: "Kuhlman Foundation" },
      { account_id: "acc_000204", name: "Clearview Community Fund" },
    ],
  },
  {
    id: "q07",
    tier: 2,
    scope: "any-store",
    title: "Which invoice is first after the default page of 1000?",
    cypher: `MATCH (i:billing_invoices)
RETURN i.invoice_id AS invoice_id
ORDER BY i.invoice_id ASC
SKIP 1000
LIMIT 1`,
    answer: [{ invoice_id: "in_1nGeJ3hZFeuCwK" }],
  },
  {
    id: "q08",
    tier: 2,
    scope: "neo4j-only",
    title: "Which open orders belong to Wave Studios?",
    cypher: `MATCH (c:commerce_customer {name: 'Wave Studios'})-[:PLACED_ORDER]->(o:commerce_order)
WHERE o.status = 'open'
RETURN o.order_id AS order_id, o.status AS status, o.order_total_usd AS order_total_usd
ORDER BY o.order_id ASC`,
    answer: [{ order_id: "ord_1001", status: "open", order_total_usd: 12000 }],
  },
  {
    id: "q09",
    tier: 2,
    scope: "neo4j-only",
    title: "Which suppliers have no delay note?",
    cypher: `MATCH (s:commerce_supplier)
WHERE s.delay_note IS NULL
RETURN s.name AS name
ORDER BY s.name ASC`,
    answer: [{ name: "Lumen Connect" }, { name: "Pebble Identity" }],
  },
  {
    id: "q10",
    tier: 2,
    scope: "neo4j-only",
    title: "What are the customer names on page 2 when the page size is 3?",
    cypher: `MATCH (c:commerce_customer)
RETURN c.name AS name
ORDER BY c.name ASC
SKIP 3
LIMIT 3`,
    answer: [{ name: "Harbor Health" }, { name: "Keel Finance" }, { name: "Moss & Co" }],
  },
  {
    id: "q11",
    tier: 3,
    scope: "any-store",
    title: "Which plan is the account of Anne Verbeek on?",
    cypher: `MATCH (u:app_users {user_id: 'usr_000288000'})-[:MEMBER_OF]->(a:app_accounts)-[:ON_PLAN]->(p:app_plans)
RETURN u.full_name AS user_name, a.account_id AS account_id, a.name AS account_name, p.name AS plan_name`,
    answer: [{ user_name: "Anne Verbeek", account_id: "acc_000288", account_name: "den Adel - van den Pol", plan_name: "Business" }],
  },
  {
    id: "q12",
    tier: 3,
    scope: "neo4j-only",
    title: "What are the first five paths from Atlas Integrations to an open order?",
    cypher: `MATCH (s:commerce_supplier {name: 'Atlas Integrations'})-[:SUPPLIES]->(comp:commerce_component)-[:USED_IN]->(p:commerce_product)<-[:FOR_PRODUCT]-(:commerce_line)<-[:HAS_LINE]-(o:commerce_order {status: 'open'})<-[:PLACED_ORDER]-(c:commerce_customer)
RETURN comp.name AS component, p.name AS product, o.order_id AS order_id, c.name AS customer
ORDER BY o.order_id ASC, comp.name ASC, p.name ASC
LIMIT 5`,
    answer: [
      { component: "Audit Log Pack", product: "Enterprise Rollout", order_id: "ord_1003", customer: "Harbor Health" },
      { component: "Salesforce Connector", product: "CRM Connect", order_id: "ord_1003", customer: "Harbor Health" },
      { component: "Salesforce Connector", product: "Enterprise Rollout", order_id: "ord_1003", customer: "Harbor Health" },
      { component: "Salesforce Connector", product: "CRM Connect", order_id: "ord_1006", customer: "Northwind Logistics" },
      { component: "Salesforce Connector", product: "CRM Connect", order_id: "ord_1008", customer: "Cinder Media" },
    ],
  },
  {
    id: "q13",
    tier: 4,
    scope: "neo4j-only",
    title: "What should we recommend to Wave Studios?",
    cypher: `MATCH (wave:commerce_customer {name: 'Wave Studios'})-[:PLACED_ORDER]->(:commerce_order)-[:HAS_LINE]->(:commerce_line)-[:FOR_PRODUCT]->(mine:commerce_product)
WITH wave, collect(DISTINCT mine) AS mineProducts
MATCH (other:commerce_customer)-[:PLACED_ORDER]->(:commerce_order)-[:HAS_LINE]->(:commerce_line)-[:FOR_PRODUCT]->(shared:commerce_product)
WHERE other <> wave AND shared IN mineProducts
WITH mineProducts, collect(DISTINCT other) AS similar
UNWIND similar AS other
MATCH (other)-[:PLACED_ORDER]->(:commerce_order)-[:HAS_LINE]->(:commerce_line)-[:FOR_PRODUCT]->(rec:commerce_product)
WHERE NOT rec IN mineProducts
WITH rec.name AS product, count(DISTINCT other) AS buyers
RETURN product, buyers
ORDER BY buyers DESC, product ASC`,
    answer: [
      { product: "CRM Connect", buyers: 4 },
      { product: "Enterprise Rollout", buyers: 3 },
    ],
  },
  {
    id: "q14",
    tier: 4,
    scope: "neo4j-only",
    title: "Which customers and open orders does the Atlas Integrations delay hit?",
    cypher: `MATCH (s:commerce_supplier {delayed: true})-[:SUPPLIES]->(:commerce_component)-[:USED_IN]->(p:commerce_product)<-[:FOR_PRODUCT]-(:commerce_line)<-[:HAS_LINE]-(o:commerce_order {status: 'open'})<-[:PLACED_ORDER]-(c:commerce_customer)
RETURN DISTINCT s.name AS supplier, c.name AS customer, o.order_id AS order_id
ORDER BY customer ASC, order_id ASC`,
    answer: [
      { supplier: "Atlas Integrations", customer: "Brightline Retail", order_id: "ord_1010" },
      { supplier: "Atlas Integrations", customer: "Cinder Media", order_id: "ord_1008" },
      { supplier: "Atlas Integrations", customer: "Fieldnote Schools", order_id: "ord_1016" },
      { supplier: "Atlas Integrations", customer: "Harbor Health", order_id: "ord_1003" },
      { supplier: "Atlas Integrations", customer: "Keel Finance", order_id: "ord_1018" },
      { supplier: "Atlas Integrations", customer: "Moss & Co", order_id: "ord_1012" },
      { supplier: "Atlas Integrations", customer: "Northwind Logistics", order_id: "ord_1006" },
    ],
  },
  {
    id: "q15",
    tier: 4,
    scope: "neo4j-only",
    title: "Which customers share a purchase basket?",
    cypher: `MATCH (c:commerce_customer)-[:PLACED_ORDER]->(:commerce_order)-[:HAS_LINE]->(:commerce_line)-[:FOR_PRODUCT]->(p:commerce_product)
WITH c.name AS customer, collect(DISTINCT p.name) AS raw
UNWIND raw AS product
WITH customer, product
ORDER BY product ASC
WITH customer, collect(product) AS products
WITH products, collect(customer) AS buyers
WHERE size(buyers) >= 2
UNWIND buyers AS customer
WITH products, customer
ORDER BY customer ASC
WITH products, collect(customer) AS customers
RETURN products, customers
ORDER BY products[0] ASC, customers[0] ASC`,
    answer: [
      { products: ["CRM Connect", "Launch Package"], customers: ["Cinder Media", "Fieldnote Schools", "Northwind Logistics"] },
      { products: ["Enterprise Rollout", "Growth Package"], customers: ["Brightline Retail", "Moss & Co"] },
      { products: ["Growth Package", "Launch Package"], customers: ["Pine Audit Group", "Wave Studios"] },
    ],
  },
  {
    id: "q16",
    tier: 4,
    scope: "neo4j-only",
    title: "How many products and open orders rely on each component?",
    cypher: `MATCH (comp:commerce_component)
OPTIONAL MATCH (comp)-[:USED_IN]->(p:commerce_product)
OPTIONAL MATCH (p)<-[:FOR_PRODUCT]-(:commerce_line)<-[:HAS_LINE]-(o:commerce_order {status: 'open'})
WITH comp.name AS component, count(DISTINCT p) AS products, count(DISTINCT o) AS open_orders
RETURN component, products, open_orders
ORDER BY open_orders DESC, component ASC`,
    answer: [
      { component: "Salesforce Connector", products: 2, open_orders: 7 },
      { component: "SSO Module", products: 3, open_orders: 6 },
      { component: "Slack Connector", products: 3, open_orders: 6 },
      { component: "Audit Log Pack", products: 2, open_orders: 4 },
      { component: "Forms Runtime", products: 2, open_orders: 2 },
    ],
  },
  {
    id: "q17",
    tier: 4,
    scope: "neo4j-only",
    title: "What revenue is at risk for each supplier and component?",
    cypher: `MATCH (s:commerce_supplier)-[:SUPPLIES]->(comp:commerce_component)-[:USED_IN]->(p:commerce_product)
MATCH (o:commerce_order {status: 'open'})-[:HAS_LINE]->(line:commerce_line)-[:FOR_PRODUCT]->(p)
WITH s.name AS supplier, comp.name AS component, count(DISTINCT o) AS affected_orders, sum(line.amount_usd) AS revenue_at_risk
RETURN supplier, component, affected_orders, revenue_at_risk
ORDER BY supplier ASC, component ASC`,
    answer: [
      { supplier: "Atlas Integrations", component: "Audit Log Pack", affected_orders: 4, revenue_at_risk: 86000 },
      { supplier: "Atlas Integrations", component: "Salesforce Connector", affected_orders: 7, revenue_at_risk: 112000 },
      { supplier: "Lumen Connect", component: "Forms Runtime", affected_orders: 2, revenue_at_risk: 24000 },
      { supplier: "Lumen Connect", component: "Slack Connector", affected_orders: 6, revenue_at_risk: 56000 },
      { supplier: "Pebble Identity", component: "SSO Module", affected_orders: 6, revenue_at_risk: 110000 },
    ],
  },
];
