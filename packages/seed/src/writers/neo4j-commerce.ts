import neo4j, { type Session } from "neo4j-driver";
import { SEED_NAME, SEED_VERSION } from "../company.ts";
import { deleteBatchFinished, deleteSeededNodesCypher, insertNodesCypher, markerEquals, unwindBatches } from "./neo4j-cypher.ts";
import { ForeignNamespaceError, MANIFEST, OWNER_NOTE } from "./types.ts";

/**
 * Fernway sells workflow software. This catalog is the partner side of an
 * implementation. A partner supplies a component. A package uses components.
 * A customer orders packages. Only the Neo4j writer stores this graph.
 */

const LABEL_NAME = /^[a-z][a-z0-9_]*$/;
const REL_TYPE = /^[A-Z][A-Z0-9_]*$/;

export const COMMERCE_LABELS = [
  "commerce_supplier",
  "commerce_component",
  "commerce_product",
  "commerce_customer",
  "commerce_order",
  "commerce_line",
] as const;

export const COMMERCE_DOMAIN = "commerce";

const WAVE_ID = "cust_wave";

interface SupplierSpec {
  id: string;
  name: string;
  delayed: boolean;
  delayNote?: string;
  components: readonly string[];
}

interface ComponentSpec {
  id: string;
  name: string;
}

interface ProductSpec {
  id: string;
  name: string;
  price: number;
  components: readonly string[];
}

interface CustomerSpec {
  id: string;
  name: string;
}

interface OrderSpec {
  id: string;
  customer: string;
  status: "open" | "fulfilled";
  products: readonly string[];
}

export interface AccountLinkRow {
  account_id: string;
  name: string;
  segment: string;
  status: string;
  mrr_usd: number;
}

const SUPPLIERS: readonly SupplierSpec[] = [
  { id: "sup_atlas", name: "Atlas Integrations", delayed: true, delayNote: "Connector backlog", components: ["comp_sf", "comp_audit"] },
  { id: "sup_lumen", name: "Lumen Connect", delayed: false, components: ["comp_slack", "comp_forms"] },
  { id: "sup_pebble", name: "Pebble Identity", delayed: false, components: ["comp_sso"] },
];

const COMPONENTS: readonly ComponentSpec[] = [
  { id: "comp_sso", name: "SSO Module" },
  { id: "comp_sf", name: "Salesforce Connector" },
  { id: "comp_slack", name: "Slack Connector" },
  { id: "comp_audit", name: "Audit Log Pack" },
  { id: "comp_forms", name: "Forms Runtime" },
];

const PRODUCTS: readonly ProductSpec[] = [
  { id: "prod_launch", name: "Launch Package", price: 4000, components: ["comp_forms", "comp_slack"] },
  { id: "prod_growth", name: "Growth Package", price: 12000, components: ["comp_forms", "comp_slack", "comp_sso"] },
  { id: "prod_enterprise", name: "Enterprise Rollout", price: 20000, components: ["comp_sso", "comp_sf", "comp_audit"] },
  { id: "prod_crm", name: "CRM Connect", price: 8000, components: ["comp_sf", "comp_slack"] },
  { id: "prod_trust", name: "Trust Pack", price: 6000, components: ["comp_sso", "comp_audit"] },
];

const CUSTOMERS: readonly CustomerSpec[] = [
  { id: "cust_wave", name: "Wave Studios" },
  { id: "cust_harbor", name: "Harbor Health" },
  { id: "cust_north", name: "Northwind Logistics" },
  { id: "cust_cinder", name: "Cinder Media" },
  { id: "cust_bright", name: "Brightline Retail" },
  { id: "cust_moss", name: "Moss & Co" },
  { id: "cust_pine", name: "Pine Audit Group" },
  { id: "cust_field", name: "Fieldnote Schools" },
  { id: "cust_keel", name: "Keel Finance" },
];

const ORDERS: readonly OrderSpec[] = [
  { id: "ord_1001", customer: "cust_wave", status: "open", products: ["prod_growth"] },
  { id: "ord_1002", customer: "cust_wave", status: "fulfilled", products: ["prod_launch"] },
  { id: "ord_1003", customer: "cust_harbor", status: "open", products: ["prod_crm", "prod_enterprise"] },
  { id: "ord_1004", customer: "cust_harbor", status: "fulfilled", products: ["prod_launch"] },
  { id: "ord_1005", customer: "cust_harbor", status: "fulfilled", products: ["prod_growth"] },
  { id: "ord_1006", customer: "cust_north", status: "open", products: ["prod_crm"] },
  { id: "ord_1007", customer: "cust_north", status: "fulfilled", products: ["prod_launch"] },
  { id: "ord_1008", customer: "cust_cinder", status: "open", products: ["prod_crm"] },
  { id: "ord_1009", customer: "cust_cinder", status: "fulfilled", products: ["prod_launch"] },
  { id: "ord_1010", customer: "cust_bright", status: "open", products: ["prod_enterprise"] },
  { id: "ord_1011", customer: "cust_bright", status: "fulfilled", products: ["prod_growth"] },
  { id: "ord_1012", customer: "cust_moss", status: "open", products: ["prod_enterprise"] },
  { id: "ord_1013", customer: "cust_moss", status: "fulfilled", products: ["prod_growth"] },
  { id: "ord_1014", customer: "cust_pine", status: "open", products: ["prod_growth"] },
  { id: "ord_1015", customer: "cust_pine", status: "fulfilled", products: ["prod_launch"] },
  { id: "ord_1016", customer: "cust_field", status: "open", products: ["prod_crm"] },
  { id: "ord_1017", customer: "cust_field", status: "fulfilled", products: ["prod_launch"] },
  { id: "ord_1018", customer: "cust_keel", status: "open", products: ["prod_enterprise", "prod_trust"] },
  { id: "ord_1019", customer: "cust_keel", status: "fulfilled", products: ["prod_crm"] },
];

function quote(name: string): string {
  if (!LABEL_NAME.test(name) && !REL_TYPE.test(name)) throw new Error(`Unsafe identifier: ${name}`);
  return `\`${name}\``;
}

function toCount(value: unknown): number {
  if (neo4j.isInt(value)) return value.toNumber();
  return Number(value);
}

function textOrder(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function productById(id: string): ProductSpec {
  const product = PRODUCTS.find((item) => item.id === id);
  if (!product) throw new Error(`Unknown product ${id}`);
  return product;
}

function customerById(id: string): CustomerSpec {
  const customer = CUSTOMERS.find((item) => item.id === id);
  if (!customer) throw new Error(`Unknown customer ${id}`);
  return customer;
}

function componentById(id: string): ComponentSpec {
  const component = COMPONENTS.find((item) => item.id === id);
  if (!component) throw new Error(`Unknown component ${id}`);
  return component;
}

function supplierOf(componentId: string): SupplierSpec {
  const supplier = SUPPLIERS.find((item) => item.components.includes(componentId));
  if (!supplier) throw new Error(`No supplier for ${componentId}`);
  return supplier;
}

/** The active Enterprise account with the highest MRR. Ties use the lowest id. */
export function linkedFernwayAccount(rows: readonly AccountLinkRow[]): AccountLinkRow | null {
  const ranked = rows.filter((row) => row.segment === "Enterprise" && row.status === "active");
  ranked.sort((left, right) => right.mrr_usd - left.mrr_usd || textOrder(left.account_id, right.account_id));
  return ranked[0] ?? null;
}

function basket(customerId: string): string[] {
  const names = new Set<string>();
  for (const order of ORDERS) {
    if (order.customer !== customerId) continue;
    for (const productId of order.products) names.add(productById(productId).name);
  }
  return [...names].sort(textOrder);
}

function lineCount(): number {
  return ORDERS.reduce((sum, order) => sum + order.products.length, 0);
}

export interface CommerceAnswers {
  counts: { suppliers: number; components: number; products: number; customers: number; orders: number; lines: number };
  wave: { customer_id: string; name: string };
  suppliersWithoutNote: { name: string }[];
  waveOpenOrders: { order_id: string; status: string; order_total_usd: number }[];
  customerPage: { name: string }[];
  accountLink: { account_id: string; account_name: string } | null;
  pathSample: { component: string; product: string; order_id: string; customer: string }[];
  recommendations: { product: string; buyers: number }[];
  delayImpact: { supplier: string; customer: string; order_id: string }[];
  segments: { products: string[]; customers: string[] }[];
  componentRank: { component: string; products: number; open_orders: number }[];
  revenueAtRisk: { supplier: string; component: string; affected_orders: number; revenue_at_risk: number }[];
}

/** Answers for the commerce questions. The values come from the catalog above. */
export function commerceAnswers(link: AccountLinkRow | null = null): CommerceAnswers {
  const purchases = new Map<string, Set<string>>(CUSTOMERS.map((customer) => [customer.id, new Set(basket(customer.id))]));
  const waveSet = purchases.get(WAVE_ID)!;
  const scores = new Map<string, number>();
  for (const customer of CUSTOMERS) {
    if (customer.id === WAVE_ID) continue;
    const theirs = purchases.get(customer.id)!;
    const overlap = [...theirs].some((name) => waveSet.has(name));
    if (!overlap) continue;
    for (const name of theirs) {
      if (waveSet.has(name)) continue;
      scores.set(name, (scores.get(name) ?? 0) + 1);
    }
  }
  const recommendations = [...scores.entries()]
    .map(([product, buyers]) => ({ product, buyers }))
    .sort((left, right) => right.buyers - left.buyers || textOrder(left.product, right.product));

  const groups = new Map<string, string[]>();
  for (const customer of CUSTOMERS) {
    const products = basket(customer.id);
    const key = JSON.stringify(products);
    const list = groups.get(key) ?? [];
    list.push(customer.name);
    groups.set(key, list);
  }
  const segments = [...groups.entries()]
    .map(([key, customers]) => ({ products: JSON.parse(key) as string[], customers: customers.sort(textOrder) }))
    .filter((group) => group.customers.length >= 2)
    .sort((left, right) => textOrder(left.products[0] ?? "", right.products[0] ?? "") || textOrder(left.customers[0] ?? "", right.customers[0] ?? ""));

  const openOrders = ORDERS.filter((order) => order.status === "open");
  const impactKeys = new Set<string>();
  const delayImpact: CommerceAnswers["delayImpact"] = [];
  for (const supplier of SUPPLIERS.filter((item) => item.delayed)) {
    for (const order of openOrders) {
      const hit = order.products.some((productId) => productById(productId).components.some((componentId) => supplier.components.includes(componentId)));
      if (!hit) continue;
      const customer = customerById(order.customer).name;
      const key = `${supplier.name}|${customer}|${order.id}`;
      if (impactKeys.has(key)) continue;
      impactKeys.add(key);
      delayImpact.push({ supplier: supplier.name, customer, order_id: order.id });
    }
  }
  delayImpact.sort((left, right) => textOrder(left.customer, right.customer) || textOrder(left.order_id, right.order_id));

  const pathSample: CommerceAnswers["pathSample"] = [];
  for (const order of openOrders) {
    const customer = customerById(order.customer).name;
    for (const productId of order.products) {
      const product = productById(productId);
      for (const componentId of product.components) {
        const supplier = supplierOf(componentId);
        if (!supplier.delayed) continue;
        pathSample.push({ component: componentById(componentId).name, product: product.name, order_id: order.id, customer });
      }
    }
  }
  pathSample.sort((left, right) => textOrder(left.order_id, right.order_id) || textOrder(left.component, right.component) || textOrder(left.product, right.product));

  const componentRank = COMPONENTS.map((component) => {
    const products = PRODUCTS.filter((product) => product.components.includes(component.id));
    const orders = new Set<string>();
    for (const order of openOrders) {
      if (order.products.some((productId) => productById(productId).components.includes(component.id))) orders.add(order.id);
    }
    return { component: component.name, products: products.length, open_orders: orders.size };
  }).sort((left, right) => right.open_orders - left.open_orders || textOrder(left.component, right.component));

  const revenueAtRisk: CommerceAnswers["revenueAtRisk"] = [];
  for (const supplier of SUPPLIERS) {
    for (const componentId of supplier.components) {
      const orders = new Set<string>();
      let revenue = 0;
      for (const order of openOrders) {
        for (const productId of order.products) {
          const product = productById(productId);
          if (!product.components.includes(componentId)) continue;
          orders.add(order.id);
          revenue += product.price;
        }
      }
      revenueAtRisk.push({
        supplier: supplier.name,
        component: componentById(componentId).name,
        affected_orders: orders.size,
        revenue_at_risk: revenue,
      });
    }
  }
  revenueAtRisk.sort((left, right) => textOrder(left.supplier, right.supplier) || textOrder(left.component, right.component));

  const waveOpenOrders = ORDERS.filter((order) => order.customer === WAVE_ID && order.status === "open").map((order) => ({
    order_id: order.id,
    status: order.status,
    order_total_usd: order.products.reduce((sum, productId) => sum + productById(productId).price, 0),
  }));

  return {
    counts: {
      suppliers: SUPPLIERS.length,
      components: COMPONENTS.length,
      products: PRODUCTS.length,
      customers: CUSTOMERS.length,
      orders: ORDERS.length,
      lines: lineCount(),
    },
    wave: { customer_id: WAVE_ID, name: "Wave Studios" },
    suppliersWithoutNote: SUPPLIERS.filter((supplier) => supplier.delayNote === undefined).map((supplier) => ({ name: supplier.name })).sort((left, right) => textOrder(left.name, right.name)),
    waveOpenOrders,
    customerPage: [...CUSTOMERS].map((customer) => customer.name).sort(textOrder).slice(3, 6).map((name) => ({ name })),
    accountLink: link ? { account_id: link.account_id, account_name: link.name } : null,
    pathSample: pathSample.slice(0, 5),
    recommendations,
    delayImpact,
    segments,
    componentRank,
    revenueAtRisk,
  };
}

async function labelsPresent(session: Session): Promise<Set<string>> {
  const result = await session.run("CALL db.labels() YIELD label RETURN label");
  return new Set(result.records.map((record) => String(record.get("label"))));
}

async function deleteLabel(session: Session, label: string): Promise<void> {
  await session.run(`DROP CONSTRAINT ${quote(`seed_pk_${label}`)} IF EXISTS`);
  for (let guard = 0; guard < 10000; guard += 1) {
    const result = await session.run(deleteSeededNodesCypher(label), { seed: SEED_NAME });
    if (deleteBatchFinished(toCount(result.records[0]?.get("n")))) return;
  }
  throw new Error(`Delete did not finish for ${label}`);
}

async function constraint(session: Session, label: string, key: string): Promise<void> {
  await session.run(`CREATE CONSTRAINT ${quote(`seed_pk_${label}`)} IF NOT EXISTS FOR (n:${quote(label)}) REQUIRE n.${quote(key)} IS UNIQUE`);
}

async function createNodes(session: Session, label: string, rows: Record<string, unknown>[]): Promise<void> {
  for (const batch of unwindBatches(rows)) {
    await session.run(insertNodesCypher(label), { rows: batch, seed: SEED_NAME });
  }
}

/** Refuse a commerce label that this seed does not own. Then replace the graph. */
export async function writeCommerceGraph(session: Session): Promise<void> {
  const present = await labelsPresent(session);
  const found = COMMERCE_LABELS.filter((label) => present.has(label));
  const manifest = await session.run(`MATCH (m:${quote(MANIFEST)} {domain: $domain}) RETURN m.seed AS seed`, { domain: COMMERCE_DOMAIN });
  const seed = manifest.records[0]?.get("seed");
  if (seed !== undefined && seed !== null && seed !== SEED_NAME) {
    throw new ForeignNamespaceError("Commerce graph", [`${MANIFEST}.${COMMERCE_DOMAIN}`]);
  }
  if ((seed === undefined || seed === null) && found.length > 0) throw new ForeignNamespaceError("Commerce graph", [...found]);

  for (const label of COMMERCE_LABELS) await deleteLabel(session, label);

  await constraint(session, "commerce_supplier", "supplier_id");
  await constraint(session, "commerce_component", "component_id");
  await constraint(session, "commerce_product", "product_id");
  await constraint(session, "commerce_customer", "customer_id");
  await constraint(session, "commerce_order", "order_id");
  await constraint(session, "commerce_line", "line_id");

  await createNodes(session, "commerce_supplier", SUPPLIERS.map((supplier) => {
    const row: Record<string, unknown> = { supplier_id: supplier.id, name: supplier.name, delayed: supplier.delayed };
    if (supplier.delayNote) row.delay_note = supplier.delayNote;
    return row;
  }));
  await createNodes(session, "commerce_component", COMPONENTS.map((component) => ({ component_id: component.id, name: component.name })));
  await createNodes(
    session,
    "commerce_product",
    PRODUCTS.map((product) => ({ product_id: product.id, name: product.name, list_price_usd: neo4j.int(product.price) })),
  );

  const accounts = await session.run(
    `MATCH (a:app_accounts) WHERE ${markerEquals("a")} RETURN a.account_id AS account_id, a.name AS name, a.segment AS segment, a.status AS status, a.mrr_usd AS mrr_usd`,
    { seed: SEED_NAME },
  );
  const link = linkedFernwayAccount(accounts.records.map((record) => ({
    account_id: String(record.get("account_id")),
    name: String(record.get("name")),
    segment: String(record.get("segment")),
    status: String(record.get("status")),
    mrr_usd: typeof record.get("mrr_usd") === "number" ? record.get("mrr_usd") as number : toCount(record.get("mrr_usd")),
  })));

  await createNodes(session, "commerce_customer", CUSTOMERS.map((customer) => {
    const row: Record<string, unknown> = { customer_id: customer.id, name: customer.name };
    if (customer.id === WAVE_ID && link) row.account_id = link.account_id;
    return row;
  }));

  await createNodes(session, "commerce_order", ORDERS.map((order) => ({
    order_id: order.id,
    customer_id: order.customer,
    status: order.status,
    order_total_usd: neo4j.int(order.products.reduce((sum, productId) => sum + productById(productId).price, 0)),
  })));

  const lines: Record<string, unknown>[] = [];
  let lineNumber = 0;
  for (const order of ORDERS) {
    for (const productId of order.products) {
      lineNumber += 1;
      const product = productById(productId);
      lines.push({
        line_id: `line_${String(lineNumber).padStart(4, "0")}`,
        order_id: order.id,
        product_id: product.id,
        quantity: neo4j.int(1),
        amount_usd: neo4j.int(product.price),
      });
    }
  }
  await createNodes(session, "commerce_line", lines);

  await session.run(
    `UNWIND $pairs AS pair
     MATCH (s:commerce_supplier {supplier_id: pair.supplier})
     WHERE ${markerEquals("s")}
     MATCH (c:commerce_component {component_id: pair.component})
     WHERE ${markerEquals("c")}
     CREATE (s)-[:SUPPLIES]->(c)`,
    {
      pairs: SUPPLIERS.flatMap((supplier) => supplier.components.map((component) => ({ supplier: supplier.id, component }))),
      seed: SEED_NAME,
    },
  );
  await session.run(
    `UNWIND $pairs AS pair
     MATCH (c:commerce_component {component_id: pair.component})
     WHERE ${markerEquals("c")}
     MATCH (p:commerce_product {product_id: pair.product})
     WHERE ${markerEquals("p")}
     CREATE (c)-[:USED_IN]->(p)`,
    {
      pairs: PRODUCTS.flatMap((product) => product.components.map((component) => ({ component, product: product.id }))),
      seed: SEED_NAME,
    },
  );
  await session.run(
    `UNWIND $rows AS row
     MATCH (c:commerce_customer {customer_id: row.customer})
     WHERE ${markerEquals("c")}
     MATCH (o:commerce_order {order_id: row.order})
     WHERE ${markerEquals("o")}
     CREATE (c)-[:PLACED_ORDER]->(o)`,
    { rows: ORDERS.map((order) => ({ customer: order.customer, order: order.id })), seed: SEED_NAME },
  );
  await session.run(
    `UNWIND $rows AS row
     MATCH (o:commerce_order {order_id: row.order})
     WHERE ${markerEquals("o")}
     MATCH (line:commerce_line {line_id: row.line})
     WHERE ${markerEquals("line")}
     CREATE (o)-[:HAS_LINE]->(line)`,
    { rows: lines.map((line) => ({ order: line.order_id, line: line.line_id })), seed: SEED_NAME },
  );
  await session.run(
    `UNWIND $rows AS row
     MATCH (line:commerce_line {line_id: row.line})
     WHERE ${markerEquals("line")}
     MATCH (p:commerce_product {product_id: row.product})
     WHERE ${markerEquals("p")}
     CREATE (line)-[:FOR_PRODUCT]->(p)`,
    { rows: lines.map((line) => ({ line: line.line_id, product: line.product_id })), seed: SEED_NAME },
  );
  if (link) {
    await session.run(
      `MATCH (c:commerce_customer {customer_id: $customer})
       WHERE ${markerEquals("c")}
       MATCH (a:app_accounts {account_id: $account})
       WHERE ${markerEquals("a")}
       CREATE (c)-[:SAME_ACCOUNT]->(a)`,
      { customer: WAVE_ID, account: link.account_id, seed: SEED_NAME },
    );
  }

  await session.run(
    `MERGE (m:${quote(MANIFEST)} {domain: $domain})
     SET m.seed = $seed, m.version = $version, m.tables = $tables, m.note = $note, m.status = 'complete'`,
    {
      domain: COMMERCE_DOMAIN,
      seed: SEED_NAME,
      version: neo4j.int(SEED_VERSION),
      tables: [...COMMERCE_LABELS],
      note: OWNER_NOTE,
    },
  );
}

/** Drop the commerce graph. Call this only when the seed owns it. */
export async function deleteCommerceGraph(session: Session): Promise<void> {
  for (const label of COMMERCE_LABELS) await deleteLabel(session, label);
  await session.run(`MATCH (m:${quote(MANIFEST)} {domain: $domain}) DETACH DELETE m`, { domain: COMMERCE_DOMAIN });
}
