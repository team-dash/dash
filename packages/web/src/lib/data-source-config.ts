import type {
  CouchbaseConnectionConfig,
  MysqlConnectionConfig,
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
  walletPem: string;
  walletPassword: string;
}

const ORACLE_CLOUD_SUFFIXES = [".oraclecloud.com", ".oraclegovcloud.com", ".oraclegovcloud.uk"];

export function oracleCloudHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/\.$/, "");
  return ORACLE_CLOUD_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}

function walletFromForm(form: OracleFormInput): {
  walletPem?: string;
  walletPassword?: string;
} {
  const walletPem = filled(form.walletPem);
  return {
    ...(walletPem ? { walletPem } : {}),
    ...(form.walletPassword ? { walletPassword: form.walletPassword } : {}),
  };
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
 * Choose the host, the port, and TLS after a host edit.
 * A wallet keeps TLS and port 1522.
 */
export function oracleHostPatch(
  form: Pick<OracleFormInput, "port" | "ssl" | "walletPem">,
  host: string,
): Pick<OracleFormInput, "host" | "port" | "ssl"> {
  const tls = oracleCloudHost(host) || form.walletPem.trim().length > 0;
  let port = form.port;
  if (tls) {
    if (port === "1521" || port === "") {
      port = "1522";
    }
  } else if (port === "1522") {
    port = "1521";
  }
  return {
    host,
    port,
    ssl: tls ? true : form.ssl,
  };
}

/**
 * Apply a wallet PEM. A non-empty wallet turns TLS on.
 * In field mode, port 1521 becomes 1522.
 */
export function oracleWalletPatch(
  form: Pick<OracleFormInput, "useConnectionString" | "port">,
  walletPem: string,
): Partial<OracleFormInput> {
  const patch: Partial<OracleFormInput> = { walletPem };
  if (walletPem.trim().length === 0) {
    return patch;
  }
  patch.ssl = true;
  if (!form.useConnectionString && (form.port === "1521" || form.port === "")) {
    patch.port = "1522";
  }
  return patch;
}

/**
 * Build an Oracle config. A descriptor often has no user and no password.
 * Filled fields replace the same values from the connection string.
 * A wallet turns TLS on.
 */
export function oracleConnectionConfig(form: OracleFormInput): OracleConnectionConfig {
  const wallet = walletFromForm(form);
  const ssl = wallet.walletPem ? true : form.ssl;
  if (form.useConnectionString) {
    const user = filled(form.user);
    return {
      kind: "oracle",
      connectionString: form.connectionString.trim(),
      ssl,
      ...(user ? { user } : {}),
      ...(form.password ? { password: form.password } : {}),
      ...wallet,
    };
  }
  return {
    kind: "oracle",
    host: form.host,
    port: Number(form.port),
    database: form.database,
    user: form.user,
    password: form.password,
    ssl,
    ...wallet,
  };
}

export interface MysqlFormInput {
  useConnectionString: boolean;
  connectionString: string;
  host: string;
  port: string;
  database: string;
  user: string;
  password: string;
  ssl: boolean;
  mysqlSslCa: string;
  sslAcceptSelfSigned: boolean;
}

/**
 * Build a MySQL config.
 * When SSL is on, include the CA and the self-signed flag.
 * When SSL is off, omit both.
 */
export function mysqlConnectionConfig(form: MysqlFormInput): MysqlConnectionConfig {
  if (!form.ssl) {
    if (form.useConnectionString) {
      return {
        kind: "mysql",
        connectionString: form.connectionString.trim(),
        ssl: false,
      };
    }
    return {
      kind: "mysql",
      host: form.host,
      port: Number(form.port),
      database: form.database,
      user: form.user,
      password: form.password,
      ssl: false,
    };
  }
  const sslCa = filled(form.mysqlSslCa);
  const tls = {
    ssl: true as const,
    sslAcceptSelfSigned: form.sslAcceptSelfSigned,
    ...(sslCa ? { sslCa } : {}),
  };
  if (form.useConnectionString) {
    return {
      kind: "mysql",
      connectionString: form.connectionString.trim(),
      ...tls,
    };
  }
  return {
    kind: "mysql",
    host: form.host,
    port: Number(form.port),
    database: form.database,
    user: form.user,
    password: form.password,
    ...tls,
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
