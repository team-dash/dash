import { DATA_SOURCE_KINDS, type DataSourceKind } from "@dash/core";

export interface ExportSupport {
  kind: DataSourceKind;
  supported: boolean;
  /** `table` for SQL. `collection` for a document engine. `index` for search. `node` for Neo4j. */
  object: "table" | "collection" | "index" | "node";
  /** Empty when export is supported. */
  reason: string;
}

/**
 * Kinds that have a writer. A kind outside this set is not supported.
 * `export.test.ts` checks that each kind here has a writer branch.
 */
const SUPPORTED = new Set<DataSourceKind>([
  "postgres",
  "cockroachdb",
  "redshift",
  "mysql",
  "mariadb",
  "bigquery",
  "snowflake",
  "mongodb",
  "documentdb",
  "neo4j",
  "oracle",
  "elasticsearch",
  "opensearch",
  "couchbase",
]);

const REASONS: Record<string, string> = {
  databricks: "Databricks export is not available.",
  stripe: "Stripe is read-only. Dash cannot export a dataset to Stripe.",
  db2: "Db2 export is not available.",
  hana: "SAP HANA export is not available.",
  cassandra: "Cassandra export is not available.",
  clickhouse: "ClickHouse export is not available.",
  dynamodb: "DynamoDB export is not available.",
};

const COLLECTIONS = new Set<DataSourceKind>(["mongodb", "documentdb", "couchbase"]);
const INDEXES = new Set<DataSourceKind>(["elasticsearch", "opensearch"]);

/** Every adapter kind has one row. A kind with no writer is not supported. */
export function exportSupport(kind: DataSourceKind): ExportSupport {
  const known = (DATA_SOURCE_KINDS as readonly string[]).includes(kind);
  const supported = known && SUPPORTED.has(kind);
  return {
    kind,
    supported,
    object: objectFor(kind),
    reason: supported ? "" : (REASONS[kind] ?? "Export is not available for this provider."),
  };
}

function objectFor(kind: DataSourceKind): ExportSupport["object"] {
  if (kind === "neo4j") {
    return "node";
  }
  if (INDEXES.has(kind)) {
    return "index";
  }
  if (COLLECTIONS.has(kind)) {
    return "collection";
  }
  return "table";
}

export function exportSupportMatrix(): ExportSupport[] {
  return DATA_SOURCE_KINDS.map((kind) => exportSupport(kind));
}
