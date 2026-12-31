import { type ConnectionConfig, type DataAdapter } from "@dash/core";
import { BigQueryAdapter } from "@dash/adapter-bigquery";
import { CassandraAdapter } from "@dash/adapter-cassandra";
import { ClickHouseAdapter } from "@dash/adapter-clickhouse";
import { CockroachAdapter } from "@dash/adapter-cockroachdb";
import { CouchbaseAdapter } from "@dash/adapter-couchbase";
import { DatabricksAdapter } from "@dash/adapter-databricks";
import { Db2Adapter } from "@dash/adapter-db2";
import { DocumentDbAdapter } from "@dash/adapter-documentdb";
import { DynamoDbAdapter } from "@dash/adapter-dynamodb";
import { ElasticsearchAdapter } from "@dash/adapter-elasticsearch";
import { HanaAdapter } from "@dash/adapter-hana";
import { MariadbAdapter } from "@dash/adapter-mariadb";
import { MongoAdapter } from "@dash/adapter-mongodb";
import { Neo4jAdapter } from "@dash/adapter-neo4j";
import { MysqlAdapter } from "@dash/adapter-mysql";
import { PostgresAdapter } from "@dash/adapter-postgres";
import { RedshiftAdapter } from "@dash/adapter-redshift";
import { OpenSearchAdapter } from "@dash/adapter-opensearch";
import { OracleAdapter } from "@dash/adapter-oracle";
import { StripeAdapter } from "@dash/adapter-stripe";
import { SnowflakeAdapter } from "@dash/adapter-snowflake";
import { assertConnectionAllowed } from "../tenancy/connections.ts";
import { currentOrganization, organizationKey } from "../tenancy/context.ts";
import { withQuerySlot } from "../tenancy/quotas.ts";
import { ServerClosingError, isServerClosing, onServerClose } from "../shutdown.ts";

/** Limits for a server with many organizations. The oldest adapter closes when there are more. */
const MAX_ORGANIZATION_ADAPTERS = 50;
const MAX_ADAPTERS = 500;
const IDLE_MS = 30 * 60_000;
/** A query can still use an adapter that left the cache. */
const CLOSE_DELAY_MS = 5 * 60_000;

interface CachedAdapter {
  organization: string;
  fingerprint: string;
  adapter: DataAdapter;
  usedAt: number;
}

interface AdapterState {
  /** The first entry is the one that nobody used for the longest time. */
  cache: Map<string, CachedAdapter>;
  /** Adapters that left the cache and close soon. */
  retired: Map<DataAdapter, ReturnType<typeof setTimeout>>;
}

const STATE = Symbol.for("dash.adapters");

/** The cache is on `globalThis`, so that a request can also close the adapters of the background jobs. */
function state(): AdapterState {
  const store = globalThis as typeof globalThis & { [STATE]?: AdapterState };
  store[STATE] ??= { cache: new Map(), retired: new Map() };
  return store[STATE];
}

function retire(key: string): void {
  const { cache, retired } = state();
  const entry = cache.get(key);
  if (!entry) return;
  cache.delete(key);
  const timer = setTimeout(() => {
    retired.delete(entry.adapter);
    void entry.adapter.close().catch(() => undefined);
  }, CLOSE_DELAY_MS);
  timer.unref();
  retired.set(entry.adapter, timer);
}

/** Close idle adapters, and the oldest ones when an organization or the server has too many. */
function trim(organization: string): void {
  const { cache } = state();
  const entries = [...cache];
  const idle = entries.filter(([, entry]) => entry.usedAt < Date.now() - IDLE_MS);
  const own = entries.filter(([, entry]) => entry.organization === organization);
  const extra = [
    ...own.slice(0, Math.max(0, own.length - MAX_ORGANIZATION_ADAPTERS)),
    ...entries.slice(0, Math.max(0, entries.length - MAX_ADAPTERS)),
  ];
  for (const [key] of [...idle, ...extra]) retire(key);
}

/** Close all connections of one organization now, for example after a suspension. */
export async function closeOrganizationAdapters(organization: string): Promise<void> {
  const { cache } = state();
  const own = [...cache].filter(([, entry]) => entry.organization === organization);
  for (const [key] of own) cache.delete(key);
  await Promise.allSettled(own.map(([, entry]) => entry.adapter.close()));
}

const LIMITED = new Set<PropertyKey>(["query", "introspectSchema", "testConnection", "countRows", "maxWatermark", "checksum"]);

/** Count each call to a data source as one query of the organization. */
function withLimit(adapter: DataAdapter): DataAdapter {
  return new Proxy(adapter, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown;
      if (typeof value !== "function") return value;
      const call = value.bind(target) as (...args: unknown[]) => Promise<unknown>;
      return LIMITED.has(property) ? (...args: unknown[]) => withQuerySlot(() => call(...args)) : call;
    },
  });
}

/** The cache key includes the organization and the workspace. A different one cannot reuse the connection. */
export function adapterCacheKey(workspaceId: string, dataSourceId: string): string {
  return `${organizationKey()}${workspaceId.length}:${workspaceId}\0${dataSourceId.length}:${dataSourceId}`;
}

function createAdapter(config: ConnectionConfig): DataAdapter {
  if (isServerClosing()) {
    throw new ServerClosingError();
  }
  assertConnectionAllowed(config);
  switch (config.kind) {
    case "snowflake":
      return SnowflakeAdapter.fromConfig(config);
    case "postgres":
      return PostgresAdapter.fromConfig(config);
    case "cockroachdb":
      return CockroachAdapter.fromConfig(config);
    case "mysql":
      return MysqlAdapter.fromConfig(config);
    case "db2":
      return Db2Adapter.fromConfig(config);
    case "mariadb":
      return MariadbAdapter.fromConfig(config);
    case "hana":
      return HanaAdapter.fromConfig(config);
    case "redshift":
      return RedshiftAdapter.fromConfig(config);
    case "stripe":
      return StripeAdapter.fromConfig(config);
    case "oracle":
      return OracleAdapter.fromConfig(config);
    case "mongodb":
      return MongoAdapter.fromConfig(config);
    case "documentdb":
      return DocumentDbAdapter.fromConfig(config);
    case "bigquery":
      return BigQueryAdapter.fromConfig(config);
    case "cassandra":
      return CassandraAdapter.fromConfig(config);
    case "databricks":
      return DatabricksAdapter.fromConfig(config);
    case "opensearch":
      return OpenSearchAdapter.fromConfig(config);
    case "couchbase":
      return CouchbaseAdapter.fromConfig(config);
    case "neo4j":
      return Neo4jAdapter.fromConfig(config);
    case "clickhouse":
      return ClickHouseAdapter.fromConfig(config);
    case "dynamodb":
      return DynamoDbAdapter.fromConfig(config);
    case "elasticsearch":
      return ElasticsearchAdapter.fromConfig(config);
  }
}

export function getAdapter(
  workspaceId: string,
  dataSourceId: string,
  config: ConnectionConfig,
): DataAdapter {
  const { cache } = state();
  const organization = currentOrganization();
  const key = adapterCacheKey(workspaceId, dataSourceId);
  const existing = cache.get(key);
  // An open connection stays open after an operator closes a private range. A new adapter does not have it.
  const mark = JSON.stringify([config, organization?.privateRanges ?? []]);
  if (existing && existing.fingerprint === mark) {
    existing.usedAt = Date.now();
    // The last entry is the newest one.
    cache.delete(key);
    cache.set(key, existing);
    return existing.adapter;
  }
  void existing?.adapter.close().catch(() => undefined);
  const created = createAdapter(config);
  const adapter = organization ? withLimit(created) : created;
  cache.delete(key);
  cache.set(key, { organization: organization?.id ?? "", fingerprint: mark, adapter, usedAt: Date.now() });
  if (organization) trim(organization.id);
  return adapter;
}

/**
 * Close each cached adapter and empty the cache. Adapter pools keep sockets
 * open, and an open socket stops Node from exiting after the HTTP server stops.
 */
export async function closeAdapters(): Promise<void> {
  const { cache, retired } = state();
  const open = [...cache.values()].map(({ adapter }) => adapter);
  for (const [adapter, timer] of retired) {
    clearTimeout(timer);
    open.push(adapter);
  }
  cache.clear();
  retired.clear();
  const results = await Promise.allSettled(open.map((adapter) => adapter.close()));
  const reasons = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (reasons.length > 0) {
    throw new AggregateError(reasons, "Failed to close data source adapters");
  }
}

onServerClose(closeAdapters);

export async function testAdapter(
  config: ConnectionConfig,
): Promise<DataAdapter> {
  return createAdapter(config);
}
