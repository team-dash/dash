import type { DataSourceKind } from "./adapter.ts";

export interface DataSourceRecord {
  id: string;
  name: string;
  kind: DataSourceKind;
  description: string;
  /** Public, non-secret connection hints for the UI. */
  summary: Record<string, string | number | boolean | null>;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export interface PostgresConnectionConfig {
  kind: "postgres";
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  ssl?: boolean;
}

/** Maximum length of a MySQL CA PEM, in characters. */
export const MYSQL_CA_MAX = 64 * 1024;

export interface MysqlConnectionConfig {
  kind: "mysql";
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  ssl?: boolean;
  /**
   * PEM certificates for a private CA.
   * Omit this field to use the default trust store.
   */
  sslCa?: string;
  /**
   * Skip the server certificate check.
   * This option is less secure. The default is false.
   */
  sslAcceptSelfSigned?: boolean;
}

export interface MariadbConnectionConfig {
  kind: "mariadb";
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  ssl?: boolean;
}

export interface Db2ConnectionConfig {
  kind: "db2";
  connectionString?: string;
  host?: string;
  port?: number;
  /** Database name. Db2 stores at most 8 characters. */
  database?: string;
  user?: string;
  password?: string;
  /** Default schema for an unqualified table or view. */
  schema?: string;
  ssl?: boolean;
}

export interface HanaConnectionConfig {
  kind: "hana";
  connectionString?: string;
  host?: string;
  port?: number;
  /** Tenant database. Omit this on a single-database system. */
  database?: string;
  user?: string;
  password?: string;
  /** Session schema. Unqualified names use this schema. */
  schema?: string;
  /** Encrypt the session. Defaults to true. */
  encrypt?: boolean;
  /** Check the server certificate when the session is encrypted. */
  sslValidateCertificate?: boolean;
}

export interface SnowflakeConnectionConfig {
  kind: "snowflake";
  connectionString?: string;
  account?: string;
  user?: string;
  password?: string;
  warehouse?: string;
  database?: string;
  schema?: string;
  role?: string;
  authenticator?: string;
}

export interface MongoConnectionConfig {
  kind: "mongodb";
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  /** Authentication database. Defaults to `admin` when a user is set without a connection string. */
  authSource?: string;
  tls?: boolean;
}

export type DocumentDbReadPreference =
  | "primary"
  | "primaryPreferred"
  | "secondary"
  | "secondaryPreferred"
  | "nearest";

export interface DocumentDbConnectionConfig {
  kind: "documentdb";
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  /** Authentication database. The default is `admin` when a user is set. */
  authSource?: string;
  /** Replica set name. Amazon DocumentDB clusters use `rs0`. */
  replicaSet?: string;
  /** Read preference. Amazon DocumentDB samples use `secondaryPreferred`. */
  readPreference?: DocumentDbReadPreference;
  /**
   * PEM CA bundle. Omit this field to use the Amazon RDS global bundle.
   * The text replaces that bundle. It cannot contain a private key.
   */
  caBundle?: string;
}

export interface DatabricksConnectionConfig {
  kind: "databricks";
  connectionString?: string;
  /** Workspace host, such as `adb-123.azuredatabricks.net` or `127.0.0.1`. */
  host?: string;
  /** SQL warehouse HTTP path, `/sql/1.0/warehouses/{id}`. */
  httpPath?: string;
  /** Personal access token. Sent only to the workspace host. */
  token?: string;
  /** Unity Catalog catalog. Unqualified resources use this with `schema`. */
  catalog?: string;
  schema?: string;
  /**
   * API origin. Cloud warehouses use `https://{host}`.
   * The local emulator is `http://127.0.0.1:14439`.
   * The origin host must match `host`.
   */
  apiEndpoint?: string;
}

export interface RedshiftConnectionConfig {
  kind: "redshift";
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  /** Encrypt the session and verify the server certificate. */
  ssl?: boolean;
}

export interface CockroachConnectionConfig {
  kind: "cockroachdb";
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  /**
   * Encrypt the session and verify the server certificate.
   * CockroachDB Cloud requires TLS. Set this to false for a node without TLS.
   */
  ssl?: boolean;
  /**
   * PEM certificate for a private CA.
   * Omit this for a public CA.
   */
  sslCa?: string;
  /**
   * Serverless cluster name.
   * Dash sends this name only as the `--cluster` startup option.
   */
  cluster?: string;
}

export interface StripeConnectionConfig {
  kind: "stripe";
  connectionString?: string;
  /** Secret or restricted key. Sent only to the Stripe API origin. */
  apiKey?: string;
  /**
   * API origin. Cloud accounts use `https://api.stripe.com`.
   * The local fixture is `http://127.0.0.1:12119`.
   * `http` is accepted only for a loopback host.
   */
  apiEndpoint?: string;
}

export interface OpenSearchConnectionConfig {
  kind: "opensearch";
  /**
   * Node origin, such as `https://search-domain.us-east-1.es.amazonaws.com`
   * or `http://127.0.0.1:9209`. `http` is accepted only for a loopback host.
   * Put the user and password in `username` and `password`, not in this URL.
   */
  node?: string;
  /**
   * `https://[user[:password]@]host[:port][?region=&service=]`.
   * `opensearch://` means `https://`. `http` is accepted only for a loopback host.
   * The only query keys are `region` and `service` (`es` or `aoss`).
   */
  connectionString?: string;
  /** Basic auth user. Do not set this when `region` is set. */
  username?: string;
  password?: string;
  /** When set, each request is signed with AWS SigV4. Do not also set basic auth. */
  region?: string;
  /** `es` for Amazon OpenSearch Service. `aoss` for OpenSearch Serverless. Default `es`. */
  service?: "es" | "aoss";
  /** Static AWS credentials. Omit both keys to use the default credential chain. */
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
}

export interface CouchbaseConnectionConfig {
  kind: "couchbase";
  connectionString?: string;
  /** Bootstrap host. The SDK finds the other ports from this host. */
  host?: string;
  /** KV port. Plaintext uses 11210. TLS uses 11207. */
  port?: number;
  user?: string;
  password?: string;
  /** Bucket for a collection name that has no bucket. */
  bucket?: string;
  /** Scope for a collection name that has no scope. The default is `_default`. */
  scope?: string;
  /** Use TLS. The scheme is `couchbases://`. */
  tls?: boolean;
  /**
   * Address set. `external` uses the alternate addresses.
   * The local test cluster publishes those addresses.
   */
  network?: "default" | "external";
}

export interface Neo4jConnectionConfig {
  kind: "neo4j";
  connectionString?: string;
  /** Bolt host. The adapter builds `bolt://` or `bolt+s://` from this host. */
  host?: string;
  port?: number;
  /** Database name. The default is `neo4j`. */
  database?: string;
  user?: string;
  password?: string;
  /**
   * Encrypt the session and check the server certificate.
   * `bolt+s://` and `neo4j+s://` already encrypt.
   * The local fixture uses `bolt://` with no encryption.
   */
  encryption?: boolean;
}

export interface CassandraConnectionConfig {
  kind: "cassandra";
  connectionString?: string;
  /** Contact point. The driver discovers the other nodes from this host. */
  host?: string;
  port?: number;
  /** Default keyspace. An unqualified table uses this keyspace. */
  keyspace?: string;
  /**
   * Local data center. The driver requires one.
   * The local cluster uses `datacenter1`.
   */
  localDataCenter?: string;
  user?: string;
  password?: string;
  /** Encrypt the session and verify the server certificate. */
  ssl?: boolean;
}

/** Maximum length of an Oracle wallet PEM. The text is ewallet.pem. */
export const ORACLE_WALLET_PEM_MAX = 256 * 1024;

/** Maximum length of an Oracle wallet password. */
export const ORACLE_WALLET_PASSWORD_MAX = 1024;

export interface OracleConnectionConfig {
  kind: "oracle";
  connectionString?: string;
  host?: string;
  port?: number;
  /** Easy Connect service name. A SID is accepted only inside a connection string. */
  database?: string;
  user?: string;
  password?: string;
  /** Use TLS. Oracle Cloud hosts require it. A wallet also requires it. */
  ssl?: boolean;
  /**
   * PEM text from ewallet.pem.
   * Dash stores this text with the other secrets.
   */
  walletPem?: string;
  /**
   * Password for the wallet.
   * Dash stores this text with the other secrets.
   */
  walletPassword?: string;
}

export interface BigQueryConnectionConfig {
  kind: "bigquery";
  projectId: string;
  /** Default dataset. Unqualified resources are `dataset.table`. */
  dataset?: string;
  /** BigQuery location, such as `US` or `us-central1`. */
  location?: string;
  /**
   * Service account key fields. Omit to use Application Default Credentials.
   * The private key stays inside the encrypted data-source config.
   */
  credentials?: {
    client_email: string;
    private_key: string;
  };
  /**
   * API origin. The local emulator is `http://127.0.0.1:9059`.
   * Non-Google hosts are called without an access token.
   */
  apiEndpoint?: string;
}

export interface DynamoDbConnectionConfig {
  kind: "dynamodb";
  /** `dynamodb://accessKeyId:secretAccessKey@region` with an optional `endpoint` query. */
  connectionString?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  /** Temporary credentials only. Never accepted in the connection URI. */
  sessionToken?: string;
  /**
   * API origin. Empty means `https://dynamodb.{region}.amazonaws.com`.
   * `http` is allowed only for a loopback host, such as DynamoDB Local.
   */
  endpoint?: string;
}

export interface ClickHouseConnectionConfig {
  kind: "clickhouse";
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  /** Encrypt the HTTP interface. ClickHouse Cloud requires HTTPS. */
  ssl?: boolean;
}

export type ConnectionConfig =
  | PostgresConnectionConfig
  | MysqlConnectionConfig
  | MariadbConnectionConfig
  | Db2ConnectionConfig
  | HanaConnectionConfig
  | SnowflakeConnectionConfig
  | MongoConnectionConfig
  | DocumentDbConnectionConfig
  | BigQueryConnectionConfig
  | DatabricksConnectionConfig
  | RedshiftConnectionConfig
  | StripeConnectionConfig
  | OpenSearchConnectionConfig
  | CockroachConnectionConfig
  | CouchbaseConnectionConfig
  | Neo4jConnectionConfig
  | CassandraConnectionConfig
  | OracleConnectionConfig
  | ClickHouseConnectionConfig
  | DynamoDbConnectionConfig
  | ElasticsearchConnectionConfig;

export interface ElasticsearchConnectionConfig {
  kind: "elasticsearch";
  connectionString?: string;
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  /** Encoded API key, or `id:secret`. Sent only to the Elasticsearch origin. */
  apiKey?: string;
  /** Elastic Cloud id, `name:base64`. It selects the HTTPS node. */
  cloudId?: string;
  /** Use TLS. `false` is accepted only for a loopback host. */
  tls?: boolean;
}
