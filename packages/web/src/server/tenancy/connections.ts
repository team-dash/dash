import type { ConnectionConfig } from "@dash/core";
import { isGoogleApiHost, bigQueryEndpoint } from "@dash/adapter-bigquery";
import { resolveDocumentDbTarget } from "@dash/adapter-documentdb";
import { resolveMongoTarget } from "@dash/adapter-mongodb";
import { openSearchSession } from "@dash/adapter-opensearch";
import { multiTenancyEnabled } from "../env.ts";
import { egressGuardInstalled } from "./egress.ts";
import { isDashDatabaseName } from "./names.ts";

/** These drivers open connections in native code, where the connection guard cannot see them. */
const NATIVE_KINDS = new Map([
  ["hana", "SAP HANA"],
  ["couchbase", "Couchbase"],
  ["db2", "Db2"],
]);

export class ConnectionNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectionNotAllowedError";
  }
}

/** The options that a MongoDB connection string can have. Other options can read a file or a token of the server. */
const MONGO_OPTIONS = new Set(
  (
    "appname authmechanism authsource compressors connecttimeoutms directconnection heartbeatfrequencyms journal " +
    "loadbalanced localthresholdms maxconnecting maxidletimems maxpoolsize maxstalenessseconds minpoolsize " +
    "readconcernlevel readpreference readpreferencetags replicaset retryreads retrywrites " +
    "serverselectiontimeoutms sockettimeoutms srvmaxhosts srvservicename ssl tls w waitqueuetimeoutms wtimeoutms " +
    "zlibcompressionlevel"
  ).split(" "),
);
const MONGO_PASSWORD_MECHANISMS = new Set(["default", "scram-sha-1", "scram-sha-256"]);
/** The PostgreSQL driver reads the file that one of these options names. */
const POSTGRES_FILE_OPTIONS = new Set(["sslcert", "sslkey", "sslrootcert"]);

/** The options of a connection string, with names in lowercase. A URL parser ignores the removed characters. */
function uriOptions(connectionString = ""): [string, string][] {
  const text = connectionString.replace(/[\t\n\r]/g, "");
  const start = text.indexOf("?");
  if (start === -1) return [];
  return [...new URLSearchParams(text.slice(start + 1))].map(([name, value]) => [name.toLowerCase(), value]);
}

/** Return undefined for a configuration that the adapter also refuses. */
function read<T>(value: () => T): T | undefined {
  try {
    return value();
  } catch {
    return undefined;
  }
}

/** A driver must not use an identity or a file of the server for an organization. */
function serverIdentityProblem(config: ConnectionConfig): string | undefined {
  if (config.kind === "mongodb") {
    for (const [name, value] of uriOptions(config.connectionString)) {
      if (!MONGO_OPTIONS.has(name)) return `The MongoDB option ${name.slice(0, 40)} is not available on this server.`;
      if (name === "authmechanism" && !MONGO_PASSWORD_MECHANISMS.has(value.toLowerCase())) {
        return "Use a user name and a password for MongoDB. Other authentication is not available on this server.";
      }
    }
  }
  if (config.kind === "postgres" && uriOptions(config.connectionString).some(([name]) => POSTGRES_FILE_OPTIONS.has(name))) {
    return "A PostgreSQL connection string cannot name a certificate file on this server.";
  }
  if (config.kind === "bigquery" && !(config.credentials?.client_email && config.credentials.private_key)) {
    const endpoint = read(() => bigQueryEndpoint(config.apiEndpoint));
    if (!endpoint || isGoogleApiHost(endpoint)) return "BigQuery needs a service account key on this server.";
  }
  if (config.kind === "opensearch") {
    const session = read(() => openSearchSession(config));
    if (session?.auth === "sigv4" && !(session.accessKeyId && session.secretAccessKey)) {
      return "OpenSearch with a region needs an access key and a secret key on this server.";
    }
  }
  return undefined;
}

function mongoDatabase(config: ConnectionConfig): string | undefined {
  if (config.kind === "mongodb") return read(() => resolveMongoTarget(config).database);
  if (config.kind === "documentdb") return read(() => resolveDocumentDbTarget(config).database);
  return undefined;
}

/** The reason that a server with more than one organization refuses these settings, or undefined. */
export function connectionProblem(config: ConnectionConfig): string | undefined {
  const native = NATIVE_KINDS.get(config.kind);
  if (native) return `${native} is not available on a server with more than one organization`;
  const problem = serverIdentityProblem(config);
  if (problem) return problem;
  const database = mongoDatabase(config);
  if (database && isDashDatabaseName(database)) {
    return "This database name belongs to Dash. Use a different database.";
  }
  return undefined;
}

/** Refuse a connection that can leave the area of an organization. Multi-tenant mode only. */
export function assertConnectionAllowed(config: ConnectionConfig): void {
  if (!multiTenancyEnabled()) return;
  const problem = connectionProblem(config);
  if (problem) throw new ConnectionNotAllowedError(problem);
  // A process with no guard opens no connection for an organization.
  if (!egressGuardInstalled()) throw new Error("The connection guard did not start");
}
