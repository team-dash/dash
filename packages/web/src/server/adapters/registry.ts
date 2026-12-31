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
import { organizationKey } from "../tenancy/context.ts";
import { ServerClosingError, isServerClosing, onServerClose } from "../shutdown.ts";

const cache = new Map<string, { fingerprint: string; adapter: DataAdapter }>();

/** The cache key includes the organization and the workspace. A different one cannot reuse the connection. */
export function adapterCacheKey(workspaceId: string, dataSourceId: string): string {
  return `${organizationKey()}${workspaceId.length}:${workspaceId}\0${dataSourceId.length}:${dataSourceId}`;
}

function fingerprint(config: ConnectionConfig): string {
  return JSON.stringify(config);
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
  const key = adapterCacheKey(workspaceId, dataSourceId);
  const existing = cache.get(key);
  const mark = fingerprint(config);
  if (existing && existing.fingerprint === mark) {
    return existing.adapter;
  }
  void existing?.adapter.close().catch(() => undefined);
  const adapter = createAdapter(config);
  cache.set(key, { fingerprint: mark, adapter });
  return adapter;
}

/**
 * Close each cached adapter and empty the cache. Adapter pools keep sockets
 * open, and an open socket stops Node from exiting after the HTTP server stops.
 */
export async function closeAdapters(): Promise<void> {
  const open = [...cache.values()];
  cache.clear();
  const results = await Promise.allSettled(open.map(({ adapter }) => adapter.close()));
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
