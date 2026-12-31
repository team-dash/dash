import type { ConnectionConfig } from "@dash/core";
import { resolveMongoTarget } from "@dash/adapter-mongodb";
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

function mongoDatabase(config: ConnectionConfig): string | undefined {
  if (config.kind !== "mongodb") return undefined;
  try {
    return resolveMongoTarget(config).database;
  } catch {
    return undefined;
  }
}

/** Refuse a connection that can leave the area of an organization. Multi-tenant mode only. */
export function assertConnectionAllowed(config: ConnectionConfig): void {
  if (!multiTenancyEnabled()) return;
  const native = NATIVE_KINDS.get(config.kind);
  if (native) {
    throw new ConnectionNotAllowedError(`${native} is not available on a server with more than one organization`);
  }
  const database = mongoDatabase(config);
  if (database && isDashDatabaseName(database)) {
    throw new ConnectionNotAllowedError("This database name belongs to Dash. Use a different database.");
  }
  // A process with no guard opens no connection for an organization.
  if (!egressGuardInstalled()) throw new Error("The connection guard did not start");
}
