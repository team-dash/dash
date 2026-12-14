import type { ConnectionConfig } from "@dash/core";
import { bigQueryEndpoint } from "@dash/adapter-bigquery";
import { resolveMongoTarget } from "@dash/adapter-mongodb";
import { resolveNeo4jTarget } from "@dash/adapter-neo4j";
import { mysqlPoolConfig } from "@dash/adapter-mysql";
import { oracleSession } from "@dash/adapter-oracle";
import { postgresPoolConfig } from "@dash/adapter-postgres";
import { toConnectionOptions } from "@dash/adapter-snowflake";

function hostPart(uri: string): string {
  const scheme = uri.indexOf("://");
  const rest = scheme >= 0 ? uri.slice(scheme + 3) : uri;
  const authority = rest.split(/[/?#]/)[0] ?? "";
  const at = authority.lastIndexOf("@");
  return (at >= 0 ? authority.slice(at + 1) : authority).toLowerCase();
}

/**
 * Where a data source writes: engine, host, and database or project. It
 * holds no user name, password, token, or key. Removal compares it with the
 * value saved at seed time, so it never acts on a source that someone
 * pointed somewhere else.
 */
export function seedTarget(config: ConnectionConfig): string | null {
  switch (config.kind) {
    case "postgres": {
      const pool = postgresPoolConfig(config);
      if (pool.connectionString) {
        const url = new URL(pool.connectionString);
        return `postgres://${url.hostname.toLowerCase()}:${url.port || "5432"}${decodeURIComponent(url.pathname)}`;
      }
      return `postgres://${String(pool.host ?? "").toLowerCase()}:${pool.port ?? 5432}/${pool.database ?? ""}`;
    }
    case "mongodb": {
      const target = resolveMongoTarget(config);
      const hosts = hostPart(target.uri).split(",").sort().join(",");
      return `${target.uri.startsWith("mongodb+srv:") ? "mongodb+srv" : "mongodb"}://${hosts}/${target.database}`;
    }
    case "bigquery":
      return `bigquery://${bigQueryEndpoint(config.apiEndpoint).host}/${config.projectId}`;
    case "neo4j": {
      const neo = resolveNeo4jTarget(config);
      return `${neo.uri}/${neo.database}`;
    }
    case "oracle": {
      const session = oracleSession(config);
      return `oracle://${session.host}:${session.port}/${session.service ?? session.sid ?? ""}`;
    }
    case "mysql": {
      const pool = mysqlPoolConfig(config);
      return `mysql://${String(pool.host ?? "").toLowerCase()}:${pool.port ?? 3306}/${pool.database ?? ""}`;
    }
    case "snowflake": {
      try {
        const session = toConnectionOptions(config);
        return `snowflake://${session.account.toLowerCase()}/${(session.database ?? "").trim().toUpperCase()}`;
      } catch {
        return null;
      }
    }
    default:
      return null;
  }
}
