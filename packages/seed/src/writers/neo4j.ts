import type { Neo4jConnectionConfig } from "@dash/core";
import { createNeo4jDriver, resolveNeo4jTarget } from "@dash/adapter-neo4j";
import neo4j, { type Driver, type Session } from "neo4j-driver";
import { countSeededNodesCypher, deleteBatchFinished, deleteSeededNodesCypher, insertNodesCypher, markerEquals, unwindBatches } from "./neo4j-cypher.ts";
import { SEED_NAME, SEED_VERSION } from "../company.ts";
import type { SeedColumn, SeedDomain, SeedDomainKey, SeedRow, SeedTable } from "../table.ts";
import { deleteCommerceGraph, writeCommerceGraph } from "./neo4j-commerce.ts";
import {
  ForeignNamespaceError,
  MANIFEST,
  OWNER_NOTE,
  RowCountError,
  manifestRow,
  throwIfAborted,
  type InspectResult,
  type SeedWriter,
  type TableResult,
  type WriteOptions,
} from "./types.ts";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

interface LinkSpec {
  from: string;
  fromKey: string;
  fk: string;
  to: string;
  toKey: string;
  type: string;
  props: readonly string[];
}

const TABLE_DOMAIN: Record<string, SeedDomainKey> = {
  plans: "app",
  accounts: "app",
  users: "app",
  subscriptions: "app",
  subscription_events: "app",
  customers: "billing",
  invoices: "billing",
  charges: "billing",
  refunds: "billing",
  disputes: "billing",
  sales_reps: "crm",
  opportunities: "crm",
  opportunity_stage_history: "crm",
  leads: "crm",
  campaigns: "marketing",
  events: "product",
  agents: "support",
  tickets: "support",
  nps_responses: "support",
};

const LINKS: readonly LinkSpec[] = [
  { from: "users", fromKey: "user_id", fk: "account_id", to: "accounts", toKey: "account_id", type: "MEMBER_OF", props: ["role"] },
  { from: "accounts", fromKey: "account_id", fk: "plan_id", to: "plans", toKey: "plan_id", type: "ON_PLAN", props: [] },
  { from: "subscriptions", fromKey: "subscription_id", fk: "account_id", to: "accounts", toKey: "account_id", type: "SUBSCRIBES", props: ["status"] },
  { from: "subscriptions", fromKey: "subscription_id", fk: "plan_id", to: "plans", toKey: "plan_id", type: "USES_PLAN", props: [] },
  { from: "subscription_events", fromKey: "event_id", fk: "subscription_id", to: "subscriptions", toKey: "subscription_id", type: "CHANGES", props: ["event_type"] },
  { from: "customers", fromKey: "customer_id", fk: "account_id", to: "accounts", toKey: "account_id", type: "BILLS", props: [] },
  { from: "invoices", fromKey: "invoice_id", fk: "customer_id", to: "customers", toKey: "customer_id", type: "INVOICED", props: ["status"] },
  { from: "charges", fromKey: "charge_id", fk: "invoice_id", to: "invoices", toKey: "invoice_id", type: "PAYS", props: ["status"] },
  { from: "refunds", fromKey: "refund_id", fk: "charge_id", to: "charges", toKey: "charge_id", type: "REFUNDS", props: [] },
  { from: "disputes", fromKey: "dispute_id", fk: "charge_id", to: "charges", toKey: "charge_id", type: "DISPUTES", props: [] },
  { from: "opportunities", fromKey: "opportunity_id", fk: "account_id", to: "accounts", toKey: "account_id", type: "PURSUES", props: [] },
  { from: "opportunities", fromKey: "opportunity_id", fk: "owner_rep_id", to: "sales_reps", toKey: "rep_id", type: "OWNED_BY", props: [] },
  { from: "opportunity_stage_history", fromKey: "history_id", fk: "opportunity_id", to: "opportunities", toKey: "opportunity_id", type: "MOVES_TO", props: ["stage"] },
  { from: "sales_reps", fromKey: "rep_id", fk: "manager_id", to: "sales_reps", toKey: "rep_id", type: "REPORTS_TO", props: [] },
  { from: "leads", fromKey: "lead_id", fk: "owner_rep_id", to: "sales_reps", toKey: "rep_id", type: "HANDLED_BY", props: [] },
  { from: "leads", fromKey: "lead_id", fk: "converted_account_id", to: "accounts", toKey: "account_id", type: "CONVERTED_TO", props: [] },
  { from: "leads", fromKey: "lead_id", fk: "campaign_id", to: "campaigns", toKey: "campaign_id", type: "FROM_CAMPAIGN", props: [] },
  { from: "events", fromKey: "event_id", fk: "account_id", to: "accounts", toKey: "account_id", type: "LOGGED", props: [] },
  { from: "events", fromKey: "event_id", fk: "user_id", to: "users", toKey: "user_id", type: "ACTED", props: [] },
  { from: "tickets", fromKey: "ticket_id", fk: "account_id", to: "accounts", toKey: "account_id", type: "OPENED", props: [] },
  { from: "tickets", fromKey: "ticket_id", fk: "assignee_agent_id", to: "agents", toKey: "agent_id", type: "ASSIGNED_TO", props: [] },
  { from: "nps_responses", fromKey: "response_id", fk: "account_id", to: "accounts", toKey: "account_id", type: "RATED", props: [] },
];

export function nodeLabel(domain: SeedDomainKey, table: string): string {
  return quoteName(`${domain}_${table}`);
}

function quoteName(name: string): string {
  if (!NAME.test(name)) throw new Error(`Unsafe identifier: ${name}`);
  return name;
}

function quote(name: string): string {
  return `\`${quoteName(name)}\``;
}

function toCount(value: unknown): number {
  if (neo4j.isInt(value)) return value.toNumber();
  return Number(value);
}

function labelFor(table: string): string {
  const domain = TABLE_DOMAIN[table];
  if (!domain) throw new Error(`No domain for ${table}`);
  return nodeLabel(domain, table);
}

function propertyValue(column: SeedColumn, raw: unknown): unknown | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (column.type === "integer" && typeof raw === "number") return neo4j.int(Math.trunc(raw));
  if (column.type === "json") return JSON.stringify(raw);
  if (column.type === "timestamp" && raw instanceof Date) return raw.toISOString();
  if (column.type === "date" && raw instanceof Date) return raw.toISOString().slice(0, 10);
  return raw;
}

function nodeProperties(table: SeedTable, row: SeedRow): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const column of table.columns) {
    const value = propertyValue(column, row[column.name]);
    if (value !== undefined) props[column.name] = value;
  }
  return props;
}

interface ManifestNode {
  seed: string;
  tables: string[];
}

async function readManifest(session: Session, domain: string): Promise<ManifestNode | null> {
  const result = await session.run(`MATCH (m:${quote(MANIFEST)} {domain: $domain}) RETURN m.seed AS seed, m.tables AS tables`, { domain });
  const record = result.records[0];
  if (!record) return null;
  const tables = record.get("tables");
  return { seed: String(record.get("seed")), tables: Array.isArray(tables) ? tables.map(String) : [] };
}

async function allLabels(session: Session): Promise<string[]> {
  const result = await session.run("CALL db.labels() YIELD label RETURN label");
  return result.records.map((record) => String(record.get("label")));
}

async function labelsPresent(session: Session, wanted: readonly string[]): Promise<string[]> {
  const have = new Set(await allLabels(session));
  return wanted.filter((label) => have.has(label));
}

async function deleteLabel(session: Session, label: string): Promise<void> {
  await session.run(`DROP CONSTRAINT ${quote(`seed_pk_${label}`)} IF EXISTS`);
  for (let guard = 0; guard < 10000; guard += 1) {
    const result = await session.run(deleteSeededNodesCypher(label), { seed: SEED_NAME });
    if (deleteBatchFinished(toCount(result.records[0]?.get("n")))) return;
  }
  throw new Error(`Delete did not finish for ${label}`);
}

async function insertRows(
  session: Session,
  label: string,
  table: SeedTable,
  signal: AbortSignal | undefined,
  onBatch?: (rows: number) => void,
): Promise<void> {
  const rows = table.rows.map((row) => nodeProperties(table, row));
  for (const batch of unwindBatches(rows)) {
    throwIfAborted(signal);
    await session.run(insertNodesCypher(label), { rows: batch, seed: SEED_NAME });
    onBatch?.(batch.length);
  }
}

async function countLabel(session: Session, label: string): Promise<number> {
  const result = await session.run(countSeededNodesCypher(label), { seed: SEED_NAME });
  return toCount(result.records[0]?.get("n"));
}

function linkRows(table: SeedTable, link: LinkSpec): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const row of table.rows) {
    const fromId = row[link.fromKey];
    const toId = row[link.fk];
    if (fromId === null || fromId === undefined || toId === null || toId === undefined || toId === "") continue;
    const props: Record<string, unknown> = {};
    for (const key of link.props) {
      const value = row[key];
      if (value !== null && value !== undefined) props[key] = value;
    }
    rows.push({ fromId, toId, props });
  }
  return rows;
}

async function createOutgoing(session: Session, table: SeedTable, link: LinkSpec): Promise<void> {
  const rows = linkRows(table, link);
  const from = quote(labelFor(link.from));
  const to = quote(labelFor(link.to));
  const type = quote(link.type);
  const fromKey = quote(link.fromKey);
  const toKey = quote(link.toKey);
  for (let start = 0; start < rows.length; start += 500) {
    const batch = rows.slice(start, start + 500);
    if (link.props.length === 0) {
      await session.run(
        `UNWIND $rows AS row
         MATCH (a:${from} {${fromKey}: row.fromId})
         WHERE ${markerEquals("a")}
         MATCH (b:${to} {${toKey}: row.toId})
         WHERE ${markerEquals("b")}
         CREATE (a)-[:${type}]->(b)`,
        { rows: batch, seed: SEED_NAME },
      );
      continue;
    }
    await session.run(
      `UNWIND $rows AS row
       MATCH (a:${from} {${fromKey}: row.fromId})
       WHERE ${markerEquals("a")}
       MATCH (b:${to} {${toKey}: row.toId})
       WHERE ${markerEquals("b")}
       CREATE (a)-[r:${type}]->(b)
       SET r = row.props`,
      { rows: batch, seed: SEED_NAME },
    );
  }
}

async function repairIncoming(session: Session, link: LinkSpec): Promise<void> {
  const from = quote(labelFor(link.from));
  const to = quote(labelFor(link.to));
  const type = quote(link.type);
  const fk = quote(link.fk);
  const toKey = quote(link.toKey);
  const set = link.props.length === 0 ? "" : `SET ${link.props.map((key) => `r.${quote(key)} = a.${quote(key)}`).join(", ")}`;
  for (let guard = 0; guard < 10000; guard += 1) {
    const result = await session.run(
      `MATCH (a:${from})
       WHERE ${markerEquals("a")} AND a.${fk} IS NOT NULL AND NOT (a)-[:${type}]->(:${to})
       MATCH (b:${to} {${toKey}: a.${fk}})
       WHERE ${markerEquals("b")}
       WITH a, b LIMIT 500
       CREATE (a)-[r:${type}]->(b)
       ${set}
       RETURN count(r) AS n`,
      { seed: SEED_NAME },
    );
    if (toCount(result.records[0]?.get("n")) === 0) return;
  }
  throw new Error(`Relationship repair did not finish for ${link.type}`);
}

/**
 * Writes Fernway tables as nodes and relationships.
 * The label of a table is `domain_table`. Dash reads it as `node.domain_table`.
 * Each node has `_dash_seed`. A second run deletes only those nodes.
 * Only this writer stores the commerce graph.
 */
export class Neo4jSeedWriter implements SeedWriter {
  readonly kind = "neo4j" as const;
  readonly #driver: Driver;
  readonly #database: string;

  constructor(config: Neo4jConnectionConfig) {
    const target = resolveNeo4jTarget(config);
    this.#database = target.database;
    this.#driver = createNeo4jDriver(target);
  }

  namespace(domain: SeedDomainKey): string {
    return `${domain}_*`;
  }

  async #session<T>(fn: (session: Session) => Promise<T>): Promise<T> {
    const session = this.#driver.session({ database: this.#database, defaultAccessMode: neo4j.session.WRITE });
    try {
      return await fn(session);
    } finally {
      await session.close();
    }
  }

  async inspect(domain: Pick<SeedDomain, "key" | "tables">): Promise<InspectResult> {
    return this.#session(async (session) => {
      const wanted = domain.tables.map((table) => nodeLabel(domain.key, table.name));
      const manifest = await readManifest(session, domain.key);
      const existing = await labelsPresent(session, wanted);
      if (!manifest) {
        return existing.length > 0 ? { state: "foreign", conflicts: existing } : { state: "absent", conflicts: [] };
      }
      if (manifest.seed !== SEED_NAME) return { state: "foreign", conflicts: [`${MANIFEST}.${domain.key}`] };
      const owned = new Set(manifest.tables);
      const conflicts = existing.filter((label) => !owned.has(label));
      return conflicts.length > 0 ? { state: "foreign", conflicts } : { state: "owned", conflicts: [] };
    });
  }

  async replace(domain: SeedDomain, options: WriteOptions): Promise<TableResult[]> {
    const results = await this.#session(async (session) => {
      const labels = domain.tables.map((table) => nodeLabel(domain.key, table.name));
      const state = await this.inspect(domain);
      if (state.state === "foreign") throw new ForeignNamespaceError(`Neo4j labels for ${domain.key}`, state.conflicts);
      const previous = (await readManifest(session, domain.key))?.tables ?? [];
      const claimed = [...new Set([...previous, ...labels])];
      await session.run(
        `MERGE (m:${quote(MANIFEST)} {domain: $domain})
         SET m.seed = $seed, m.tables = $tables, m.status = 'writing', m.note = $note`,
        { domain: domain.key, seed: SEED_NAME, tables: claimed, note: OWNER_NOTE },
      );
      for (const label of labels) await deleteLabel(session, label);
      const written: TableResult[] = [];
      for (const table of domain.tables) {
        throwIfAborted(options.signal);
        const label = nodeLabel(domain.key, table.name);
        if (table.primaryKey?.length === 1) {
          const key = table.primaryKey[0]!;
          await session.run(
            `CREATE CONSTRAINT ${quote(`seed_pk_${label}`)} IF NOT EXISTS FOR (n:${quote(label)}) REQUIRE n.${quote(key)} IS UNIQUE`,
          );
        }
        await insertRows(session, label, table, options.signal, options.onBatch);
        const actual = await countLabel(session, label);
        if (actual !== table.rows.length) throw new RowCountError(label, table.rows.length, actual);
        written.push({ table: table.name, rows: actual });
        options.onTable?.(table.name, actual);
      }
      for (const link of LINKS) {
        if (TABLE_DOMAIN[link.from] !== domain.key) continue;
        const table = domain.tables.find((item) => item.name === link.from);
        if (!table) continue;
        await createOutgoing(session, table, link);
      }
      for (const link of LINKS) {
        if (TABLE_DOMAIN[link.to] !== domain.key || TABLE_DOMAIN[link.from] === domain.key) continue;
        await repairIncoming(session, link);
      }
      for (const stale of previous.filter((label) => !labels.includes(label))) await deleteLabel(session, stale);
      const manifest = manifestRow(domain, options, SEED_VERSION, SEED_NAME);
      await session.run(
        `MATCH (m:${quote(MANIFEST)} {domain: $domain})
         SET m.seed = $seed, m.version = $version, m.tables = $tables, m.size = $size, m.as_of = $asOf, m.written_at = $writtenAt, m.note = $note, m.status = 'complete'`,
        {
          domain: domain.key,
          seed: manifest.seed,
          version: neo4j.int(manifest.version),
          tables: labels,
          size: manifest.size,
          asOf: manifest.as_of,
          writtenAt: manifest.written_at.toISOString(),
          note: OWNER_NOTE,
        },
      );
      await writeCommerceGraph(session);
      return written;
    });
    return results;
  }

  async remove(domain: SeedDomainKey): Promise<boolean> {
    return this.#session(async (session) => {
      const manifest = await readManifest(session, domain);
      const prefixed = (await allLabels(session)).filter((label) => label.startsWith(`${domain}_`)).sort();
      if (!manifest) {
        if (prefixed.length > 0) throw new ForeignNamespaceError(`Neo4j labels for ${domain}`, prefixed);
        return false;
      }
      if (manifest.seed !== SEED_NAME) throw new ForeignNamespaceError(`Neo4j labels for ${domain}`, [`${MANIFEST}.${domain}`]);
      for (const label of manifest.tables) await deleteLabel(session, label);
      await session.run(`MATCH (m:${quote(MANIFEST)} {domain: $domain}) DETACH DELETE m`, { domain });
      const left = await session.run(
        `MATCH (m:${quote(MANIFEST)}) WHERE m.domain <> $commerce AND m.seed = $seed RETURN count(m) AS n`,
        { commerce: "commerce", seed: SEED_NAME },
      );
      if (toCount(left.records[0]?.get("n")) === 0) await deleteCommerceGraph(session);
      return true;
    });
  }

  async close(): Promise<void> {
    await this.#driver.close();
  }
}
