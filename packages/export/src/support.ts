import { DATA_SOURCE_KINDS, type DataSourceKind } from "@dash/core";

export interface ExportSupport {
  kind: DataSourceKind;
  supported: boolean;
  /** `table` for a SQL engine. `collection` for a document engine. */
  object: "table" | "collection";
  /** Empty when export is supported. */
  reason: string;
}

const UNSUPPORTED: Record<string, string> = {
  snowflake: "Snowflake export is not available.",
  databricks: "Databricks export is not available.",
  stripe: "Stripe is read-only. Dash cannot export a dataset to Stripe.",
  db2: "Db2 export is not available.",
  hana: "SAP HANA export is not available.",
  opensearch: "OpenSearch export is not available.",
  couchbase: "Couchbase export is not available.",
  neo4j: "Neo4j export is not available.",
  cassandra: "Cassandra export is not available.",
  oracle: "Oracle export is not available.",
  clickhouse: "ClickHouse export is not available.",
  dynamodb: "DynamoDB export is not available.",
  elasticsearch: "Elasticsearch export is not available.",
};

const COLLECTIONS = new Set<DataSourceKind>(["mongodb", "documentdb"]);

/** Every adapter kind has one row. Unsupported kinds name the reason. */
export function exportSupport(kind: DataSourceKind): ExportSupport {
  const reason = UNSUPPORTED[kind] ?? "";
  return {
    kind,
    supported: reason.length === 0,
    object: COLLECTIONS.has(kind) ? "collection" : "table",
    reason,
  };
}

export function exportSupportMatrix(): ExportSupport[] {
  return DATA_SOURCE_KINDS.map((kind) => exportSupport(kind));
}
