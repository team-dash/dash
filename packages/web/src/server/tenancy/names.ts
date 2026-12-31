import { randomBytes } from "node:crypto";
import { getEnv } from "../env.ts";

const ORGANIZATION_ID = /^[0-9a-f]{16}$/;

/** The length limit of a MongoDB database name in bytes. */
const DATABASE_NAME_LIMIT = 63;

export function isOrganizationId(value: string): boolean {
  return ORGANIZATION_ID.test(value);
}

/** A short id keeps a database name in the 38-byte limit of the smaller Atlas clusters. */
export function newOrganizationId(): string {
  return randomBytes(8).toString("hex");
}

export type PlatformDatabase = "control" | "accounts";

/** The registry database and the accounts database. The base name is the name in `MONGODB_URI`. */
export function platformDatabaseName(kind: PlatformDatabase): string {
  return `${getEnv().databaseName}_${kind}`;
}

/** The two databases of a new organization. A request never supplies a database name. */
export function organizationDatabaseNames(id: string): { settingsDatabase: string; dataDatabase: string } {
  if (!isOrganizationId(id)) throw new Error("The organization id is not valid");
  const base = getEnv().databaseName;
  const names = { settingsDatabase: `${base}_o_${id}`, dataDatabase: `${base}_d_${id}` };
  if (Buffer.byteLength(names.settingsDatabase) > DATABASE_NAME_LIMIT) {
    throw new Error("The database name in MONGODB_URI is too long for multi-tenancy. Use 44 bytes or less.");
  }
  return names;
}

/** True when a database name belongs to this Dash install. */
export function isDashDatabaseName(name: string): boolean {
  const env = getEnv();
  if (name === env.databaseName || name === env.dataDatabase?.name) return true;
  const prefix = `${env.databaseName}_`;
  if (!name.startsWith(prefix)) return false;
  return /^(?:control|accounts|[od]_[0-9a-f]{16})$/.test(name.slice(prefix.length));
}
