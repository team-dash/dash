import type {
  CouchbaseConnectionConfig,
  Neo4jConnectionConfig,
  OracleConnectionConfig,
} from "@dash/core";

export interface Neo4jFormInput {
  useConnectionString: boolean;
  connectionString: string;
  host: string;
  port: string;
  database: string;
  user: string;
  password: string;
  encryption: boolean;
}

export interface OracleFormInput {
  useConnectionString: boolean;
  connectionString: string;
  host: string;
  port: string;
  database: string;
  user: string;
  password: string;
  ssl: boolean;
}

export interface CouchbaseFormInput {
  useConnectionString: boolean;
  connectionString: string;
  host: string;
  port: string;
  bucket: string;
  scope: string;
  user: string;
  password: string;
  tls: boolean;
}

function filled(value: string): string | undefined {
  const text = value.trim();
  return text.length > 0 ? text : undefined;
}

/**
 * Build a Neo4j config. A URI often has no user and no password.
 * The separate fields fill those values. A user in the URI stays in use.
 */
export function neo4jConnectionConfig(form: Neo4jFormInput): Neo4jConnectionConfig {
  if (form.useConnectionString) {
    const user = filled(form.user);
    return {
      kind: "neo4j",
      connectionString: form.connectionString.trim(),
      ...(user ? { user } : {}),
      ...(form.password ? { password: form.password } : {}),
    };
  }
  return {
    kind: "neo4j",
    host: form.host,
    port: Number(form.port),
    database: form.database,
    user: form.user,
    password: form.password,
    encryption: form.encryption,
  };
}

/**
 * Build an Oracle config. A descriptor often has no user and no password.
 * Filled fields replace the same values from the connection string.
 */
export function oracleConnectionConfig(form: OracleFormInput): OracleConnectionConfig {
  if (form.useConnectionString) {
    const user = filled(form.user);
    return {
      kind: "oracle",
      connectionString: form.connectionString.trim(),
      ssl: form.ssl,
      ...(user ? { user } : {}),
      ...(form.password ? { password: form.password } : {}),
    };
  }
  return {
    kind: "oracle",
    host: form.host,
    port: Number(form.port),
    database: form.database,
    user: form.user,
    password: form.password,
    ssl: form.ssl,
  };
}

/**
 * Build a Couchbase config. A host URI often has no user, password, or bucket.
 * An empty field keeps the value from the URI.
 */
export function couchbaseConnectionConfig(form: CouchbaseFormInput): CouchbaseConnectionConfig {
  const tls = form.tls ? { tls: true as const } : {};
  if (form.useConnectionString) {
    const user = filled(form.user);
    const bucket = filled(form.bucket);
    return {
      kind: "couchbase",
      connectionString: form.connectionString.trim(),
      ...tls,
      ...(user ? { user } : {}),
      ...(form.password ? { password: form.password } : {}),
      ...(bucket ? { bucket } : {}),
    };
  }
  return {
    kind: "couchbase",
    host: form.host.trim(),
    port: Number(form.port),
    bucket: form.bucket.trim(),
    scope: form.scope.trim() || undefined,
    user: form.user,
    password: form.password,
    ...tls,
  };
}
