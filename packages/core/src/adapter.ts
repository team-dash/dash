/**
 * Adapter kinds Dash knows about. `postgres`, `mysql`, `mariadb`, `db2`, `hana`,
 * `snowflake`, `mongodb`, `bigquery`, `databricks`, `redshift`, `stripe`,
 * `opensearch`, `documentdb`, `cockroachdb`, `couchbase`, `neo4j`, `cassandra`,
 * `oracle`, `clickhouse`, `dynamodb`, and `elasticsearch` ship.
 */
export const DATA_SOURCE_KINDS = [
  "postgres",
  "mysql",
  "mariadb",
  "db2",
  "hana",
  "mongodb",
  "bigquery",
  "snowflake",
  "databricks",
  "redshift",
  "stripe",
  "opensearch",
  "documentdb",
  "cockroachdb",
  "couchbase",
  "neo4j",
  "cassandra",
  "oracle",
  "clickhouse",
  "dynamodb",
  "elasticsearch",
] as const;

export type DataSourceKind = (typeof DATA_SOURCE_KINDS)[number];

export function isDataSourceKind(value: string): value is DataSourceKind {
  return (DATA_SOURCE_KINDS as readonly string[]).includes(value);
}

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export interface AdapterColumn {
  name: string;
  type: string;
  nullable: boolean;
}

export interface AdapterResource {
  name: string;
  /** Schema, dataset, or database qualifier when the adapter has one. */
  namespace?: string;
  kind: "table" | "view" | "collection";
  columns: AdapterColumn[];
}

export interface AdapterSchema {
  kind: DataSourceKind;
  resources: AdapterResource[];
  /** True when the engine has more resources than `resources` includes. */
  truncated?: boolean;
}

export const FILTER_OPERATORS = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "like",
  "ilike",
] as const;

export type FilterOperator = (typeof FILTER_OPERATORS)[number];

export interface AdapterFilter {
  column: string;
  op: FilterOperator;
  value: unknown;
}

export interface AdapterOrderBy {
  column: string;
  direction: "asc" | "desc";
}

export interface AdapterQuery {
  /**
   * Table, view, or collection name.
   * SQL adapters accept `schema.table`. Databricks also accepts `catalog.schema.table`.
   * Neo4j accepts `node.Label` or `relationship.Type`.
   * Neo4j ignores this field when `statement` is set. Use `cypher` in that case.
   */
  resource: string;
  columns?: string[];
  filters?: AdapterFilter[];
  orderBy?: AdapterOrderBy[];
  limit?: number;
  offset?: number;
  /**
   * Read-only Cypher for a Neo4j source.
   * The Neo4j adapter runs this Cypher text.
   * A widget stores it and runs it again.
   */
  statement?: string;
  /**
   * Parameter values for `statement`.
   * Each value is a string, a number, a boolean, null, or a list of those values.
   */
  parameters?: Record<string, unknown>;
}

export interface AdapterQueryResult {
  columns: AdapterColumn[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
}

export interface DataAdapter {
  readonly kind: DataSourceKind;
  testConnection(): Promise<ConnectionTestResult>;
  introspectSchema(): Promise<AdapterSchema>;
  query(query: AdapterQuery): Promise<AdapterQueryResult>;
  close(): Promise<void>;
  /** Optional. SQL adapters implement this first. */
  countRows?(resource: string): Promise<number>;
  /** Optional. Returns the maximum value of `column` as text, or null. */
  maxWatermark?(resource: string, column: string): Promise<string | null>;
  /** Optional. Returns a content checksum for the resource. */
  checksum?(resource: string): Promise<string>;
}

export type AdapterFactory<TConfig> = (config: TConfig) => DataAdapter;
