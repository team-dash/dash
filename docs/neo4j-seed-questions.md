# Neo4j seed questions

Use these questions to test Dash against the Neo4j demo seed.

The Fernway rows use size `small` and as-of date `2026-11-01`. The commerce graph is the same for every size.

A question marked `any-store` uses Fernway tables. Postgres and MongoDB store the same columns. A question marked `neo4j-only` uses the commerce graph. Only Neo4j stores that graph.

The default page size in `@dash/core` is 1000. Question `q07` reads the first invoice after that page. The small seed has 1261 invoices.

Run these statements with `query_data`. Set `statement` to the Cypher text. Set `parameters` when the statement has parameters. The adapter rejects a write. A live chart stores the same statement and runs it again. See the Neo4j adapter README.

Start the clusters with `pnpm test:services:start`. Open **Settings → Sample company data** and seed the sources. Add a Neo4j source at `bolt://neo4j:dash@127.0.0.1:17687/neo4j`. Set the user with `DASH_TEST_NEO4J_USER` and the password with `DASH_TEST_NEO4J_PASSWORD`. The default user is `neo4j`. The default password is `dash`.

## q01. How many plans does Fernway sell?

- Tier: 1
- Scope: any-store

```cypher
MATCH (p:app_plans) RETURN count(p) AS plans
```

```json
[{"plans":5}]
```

## q02. How many customer accounts exist?

- Tier: 1
- Scope: any-store

```cypher
MATCH (a:app_accounts) RETURN count(a) AS accounts
```

```json
[{"accounts":495}]
```

## q03. How many suppliers, components, and products are in the commerce catalog?

- Tier: 1
- Scope: neo4j-only

```cypher
MATCH (s:commerce_supplier)
WITH count(s) AS suppliers
MATCH (c:commerce_component)
WITH suppliers, count(c) AS components
MATCH (p:commerce_product)
RETURN suppliers, components, count(p) AS products
```

```json
[{"suppliers":3,"components":5,"products":5}]
```

## q04. Which commerce customer is named Wave Studios?

- Tier: 1
- Scope: neo4j-only

```cypher
MATCH (c:commerce_customer {name: 'Wave Studios'})
RETURN c.customer_id AS customer_id, c.name AS name
```

```json
[{"customer_id":"cust_wave","name":"Wave Studios"}]
```

## q05. Which Fernway account is linked to Wave Studios?

- Tier: 1
- Scope: neo4j-only

```cypher
MATCH (c:commerce_customer {name: 'Wave Studios'})-[:SAME_ACCOUNT]->(a:app_accounts)
RETURN a.account_id AS account_id, a.name AS account_name
```

```json
[{"account_id":"acc_000288","account_name":"den Adel - van den Pol"}]
```

## q06. Which three active Enterprise accounts have the highest MRR?

- Tier: 2
- Scope: any-store

```cypher
MATCH (a:app_accounts)
WHERE a.segment = 'Enterprise' AND a.status = 'active'
RETURN a.account_id AS account_id, a.name AS name
ORDER BY a.mrr_usd DESC, a.account_id ASC
LIMIT 3
```

```json
[{"account_id":"acc_000288","name":"den Adel - van den Pol"},{"account_id":"acc_000069","name":"Kuhlman Foundation"},{"account_id":"acc_000204","name":"Clearview Community Fund"}]
```

## q07. Which invoice is first after the default page of 1000?

- Tier: 2
- Scope: any-store

```cypher
MATCH (i:billing_invoices)
RETURN i.invoice_id AS invoice_id
ORDER BY i.invoice_id ASC
SKIP 1000
LIMIT 1
```

```json
[{"invoice_id":"in_1nGeJ3hZFeuCwK"}]
```

## q08. Which open orders belong to Wave Studios?

- Tier: 2
- Scope: neo4j-only

```cypher
MATCH (c:commerce_customer {name: 'Wave Studios'})-[:PLACED_ORDER]->(o:commerce_order)
WHERE o.status = 'open'
RETURN o.order_id AS order_id, o.status AS status, o.order_total_usd AS order_total_usd
ORDER BY o.order_id ASC
```

```json
[{"order_id":"ord_1001","status":"open","order_total_usd":12000}]
```

## q09. Which suppliers have no delay note?

- Tier: 2
- Scope: neo4j-only

```cypher
MATCH (s:commerce_supplier)
WHERE s.delay_note IS NULL
RETURN s.name AS name
ORDER BY s.name ASC
```

```json
[{"name":"Lumen Connect"},{"name":"Pebble Identity"}]
```

## q10. What are the customer names on page 2 when the page size is 3?

- Tier: 2
- Scope: neo4j-only

```cypher
MATCH (c:commerce_customer)
RETURN c.name AS name
ORDER BY c.name ASC
SKIP 3
LIMIT 3
```

```json
[{"name":"Harbor Health"},{"name":"Keel Finance"},{"name":"Moss & Co"}]
```

## q11. Which plan is the account of Anne Verbeek on?

- Tier: 3
- Scope: any-store

```cypher
MATCH (u:app_users {user_id: 'usr_000288000'})-[:MEMBER_OF]->(a:app_accounts)-[:ON_PLAN]->(p:app_plans)
RETURN u.full_name AS user_name, a.account_id AS account_id, a.name AS account_name, p.name AS plan_name
```

```json
[{"user_name":"Anne Verbeek","account_id":"acc_000288","account_name":"den Adel - van den Pol","plan_name":"Business"}]
```

## q12. What are the first five paths from Atlas Integrations to an open order?

- Tier: 3
- Scope: neo4j-only

```cypher
MATCH (s:commerce_supplier {name: 'Atlas Integrations'})-[:SUPPLIES]->(comp:commerce_component)-[:USED_IN]->(p:commerce_product)<-[:FOR_PRODUCT]-(:commerce_line)<-[:HAS_LINE]-(o:commerce_order {status: 'open'})<-[:PLACED_ORDER]-(c:commerce_customer)
RETURN comp.name AS component, p.name AS product, o.order_id AS order_id, c.name AS customer
ORDER BY o.order_id ASC, comp.name ASC, p.name ASC
LIMIT 5
```

```json
[{"component":"Audit Log Pack","product":"Enterprise Rollout","order_id":"ord_1003","customer":"Harbor Health"},{"component":"Salesforce Connector","product":"CRM Connect","order_id":"ord_1003","customer":"Harbor Health"},{"component":"Salesforce Connector","product":"Enterprise Rollout","order_id":"ord_1003","customer":"Harbor Health"},{"component":"Salesforce Connector","product":"CRM Connect","order_id":"ord_1006","customer":"Northwind Logistics"},{"component":"Salesforce Connector","product":"CRM Connect","order_id":"ord_1008","customer":"Cinder Media"}]
```

## q13. What should we recommend to Wave Studios?

- Tier: 4
- Scope: neo4j-only

```cypher
MATCH (wave:commerce_customer {name: 'Wave Studios'})-[:PLACED_ORDER]->(:commerce_order)-[:HAS_LINE]->(:commerce_line)-[:FOR_PRODUCT]->(mine:commerce_product)
WITH wave, collect(DISTINCT mine) AS mineProducts
MATCH (other:commerce_customer)-[:PLACED_ORDER]->(:commerce_order)-[:HAS_LINE]->(:commerce_line)-[:FOR_PRODUCT]->(shared:commerce_product)
WHERE other <> wave AND shared IN mineProducts
WITH mineProducts, collect(DISTINCT other) AS similar
UNWIND similar AS other
MATCH (other)-[:PLACED_ORDER]->(:commerce_order)-[:HAS_LINE]->(:commerce_line)-[:FOR_PRODUCT]->(rec:commerce_product)
WHERE NOT rec IN mineProducts
WITH rec.name AS product, count(DISTINCT other) AS buyers
RETURN product, buyers
ORDER BY buyers DESC, product ASC
```

```json
[{"product":"CRM Connect","buyers":4},{"product":"Enterprise Rollout","buyers":3}]
```

## q14. Which customers and open orders does the Atlas Integrations delay hit?

- Tier: 4
- Scope: neo4j-only

```cypher
MATCH (s:commerce_supplier {delayed: true})-[:SUPPLIES]->(:commerce_component)-[:USED_IN]->(p:commerce_product)<-[:FOR_PRODUCT]-(:commerce_line)<-[:HAS_LINE]-(o:commerce_order {status: 'open'})<-[:PLACED_ORDER]-(c:commerce_customer)
RETURN DISTINCT s.name AS supplier, c.name AS customer, o.order_id AS order_id
ORDER BY customer ASC, order_id ASC
```

```json
[{"supplier":"Atlas Integrations","customer":"Brightline Retail","order_id":"ord_1010"},{"supplier":"Atlas Integrations","customer":"Cinder Media","order_id":"ord_1008"},{"supplier":"Atlas Integrations","customer":"Fieldnote Schools","order_id":"ord_1016"},{"supplier":"Atlas Integrations","customer":"Harbor Health","order_id":"ord_1003"},{"supplier":"Atlas Integrations","customer":"Keel Finance","order_id":"ord_1018"},{"supplier":"Atlas Integrations","customer":"Moss & Co","order_id":"ord_1012"},{"supplier":"Atlas Integrations","customer":"Northwind Logistics","order_id":"ord_1006"}]
```

## q15. Which customers share a purchase basket?

- Tier: 4
- Scope: neo4j-only

```cypher
MATCH (c:commerce_customer)-[:PLACED_ORDER]->(:commerce_order)-[:HAS_LINE]->(:commerce_line)-[:FOR_PRODUCT]->(p:commerce_product)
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
ORDER BY products[0] ASC, customers[0] ASC
```

```json
[{"products":["CRM Connect","Launch Package"],"customers":["Cinder Media","Fieldnote Schools","Northwind Logistics"]},{"products":["Enterprise Rollout","Growth Package"],"customers":["Brightline Retail","Moss & Co"]},{"products":["Growth Package","Launch Package"],"customers":["Pine Audit Group","Wave Studios"]}]
```

## q16. How many products and open orders rely on each component?

- Tier: 4
- Scope: neo4j-only

```cypher
MATCH (comp:commerce_component)
OPTIONAL MATCH (comp)-[:USED_IN]->(p:commerce_product)
OPTIONAL MATCH (p)<-[:FOR_PRODUCT]-(:commerce_line)<-[:HAS_LINE]-(o:commerce_order {status: 'open'})
WITH comp.name AS component, count(DISTINCT p) AS products, count(DISTINCT o) AS open_orders
RETURN component, products, open_orders
ORDER BY open_orders DESC, component ASC
```

```json
[{"component":"Salesforce Connector","products":2,"open_orders":7},{"component":"SSO Module","products":3,"open_orders":6},{"component":"Slack Connector","products":3,"open_orders":6},{"component":"Audit Log Pack","products":2,"open_orders":4},{"component":"Forms Runtime","products":2,"open_orders":2}]
```

## q17. What revenue is at risk for each supplier and component?

- Tier: 4
- Scope: neo4j-only

```cypher
MATCH (s:commerce_supplier)-[:SUPPLIES]->(comp:commerce_component)-[:USED_IN]->(p:commerce_product)
MATCH (o:commerce_order {status: 'open'})-[:HAS_LINE]->(line:commerce_line)-[:FOR_PRODUCT]->(p)
WITH s.name AS supplier, comp.name AS component, count(DISTINCT o) AS affected_orders, sum(line.amount_usd) AS revenue_at_risk
RETURN supplier, component, affected_orders, revenue_at_risk
ORDER BY supplier ASC, component ASC
```

```json
[{"supplier":"Atlas Integrations","component":"Audit Log Pack","affected_orders":4,"revenue_at_risk":86000},{"supplier":"Atlas Integrations","component":"Salesforce Connector","affected_orders":7,"revenue_at_risk":112000},{"supplier":"Lumen Connect","component":"Forms Runtime","affected_orders":2,"revenue_at_risk":24000},{"supplier":"Lumen Connect","component":"Slack Connector","affected_orders":6,"revenue_at_risk":56000},{"supplier":"Pebble Identity","component":"SSO Module","affected_orders":6,"revenue_at_risk":110000}]
```
