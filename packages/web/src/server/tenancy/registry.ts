import { MongoServerError, type Collection } from "mongodb";
import { claimOrganizationDatabases, getDb, nowIso, platformCollection } from "../db.ts";
import { ensureDataKey } from "./data-key.ts";
import { runInOrganization, type OrganizationRef } from "./context.ts";
import { isOrganizationId, newOrganizationId, organizationDatabaseNames } from "./names.ts";

export type OrganizationStatus = "provisioning" | "active" | "suspended" | "deleting" | "deleted";

export interface OrganizationDoc {
  _id: string;
  name: string;
  /** The name in lower case. Two organizations cannot have names that differ only in case. */
  nameKey: string;
  settingsDatabase: string;
  dataDatabase: string;
  /** Both database names. One unique index covers them for all organizations. */
  databases: string[];
  status: OrganizationStatus;
  /** Set on the organization that owns credentials with no organization id. */
  main?: true;
  createdAt: string;
  updatedAt: string;
}

export class OrganizationNameTakenError extends Error {
  constructor() {
    super("A different organization has this name");
    this.name = "OrganizationNameTakenError";
  }
}

export function organizations(): Promise<Collection<OrganizationDoc>> {
  return platformCollection<OrganizationDoc>("control", "organizations");
}

export function organizationRef(row: OrganizationDoc): OrganizationRef {
  return { id: row._id, name: row.name, settingsDatabase: row.settingsDatabase, dataDatabase: row.dataDatabase };
}

/** Read the registry each time, so that a suspension applies to the next request. */
export async function findActiveOrganization(id: string): Promise<OrganizationRef | undefined> {
  if (!isOrganizationId(id)) return undefined;
  const row = await (await organizations()).findOne({ _id: id, status: "active" });
  return row ? organizationRef(row) : undefined;
}

/** The organization that owns each credential with no organization id. */
export async function findMainOrganization(): Promise<OrganizationRef | undefined> {
  const row = await (await organizations()).findOne({ main: true, status: "active" });
  return row ? organizationRef(row) : undefined;
}

export async function listActiveOrganizations(): Promise<OrganizationRef[]> {
  const rows = await (await organizations()).find({ status: "active" }).sort({ createdAt: 1, _id: 1 }).toArray();
  return rows.map(organizationRef);
}

function cleanName(name: string): string {
  const clean = name.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (clean.length < 1 || clean.length > 80) throw new Error("An organization name needs 1 to 80 characters");
  return clean;
}

export async function insertOrganization(
  input: Pick<OrganizationDoc, "_id" | "name" | "settingsDatabase" | "dataDatabase"> & { main?: true },
): Promise<OrganizationDoc> {
  const name = cleanName(input.name);
  const now = nowIso();
  const row: OrganizationDoc = {
    ...input,
    name,
    nameKey: name.toLowerCase(),
    databases: [...new Set([input.settingsDatabase, input.dataDatabase])],
    status: "provisioning",
    createdAt: now,
    updatedAt: now,
  };
  try {
    await (await organizations()).insertOne(row);
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000 && error.keyPattern?.nameKey) {
      throw new OrganizationNameTakenError();
    }
    throw error;
  }
  return row;
}

/**
 * Create both databases and then mark the organization active. A stopped
 * creation stays `provisioning`, and a second call with that row completes it.
 */
export async function provisionOrganization(row: OrganizationDoc): Promise<OrganizationRef> {
  const ref = organizationRef(row);
  await claimOrganizationDatabases(ref);
  await runInOrganization(ref, async () => {
    await getDb();
    await ensureDataKey(false);
  });
  await (await organizations()).updateOne(
    { _id: row._id, status: "provisioning" },
    { $set: { status: "active", updatedAt: nowIso() } },
  );
  return ref;
}

export async function createOrganization(name: string): Promise<OrganizationRef> {
  const id = newOrganizationId();
  return provisionOrganization(await insertOrganization({ _id: id, name, ...organizationDatabaseNames(id) }));
}

/** Suspend an active organization, or make a suspended organization active again. */
export async function setOrganizationSuspended(id: string, suspended: boolean): Promise<boolean> {
  const [from, to] = suspended ? (["active", "suspended"] as const) : (["suspended", "active"] as const);
  const result = await (await organizations()).updateOne(
    { _id: id, status: from },
    { $set: { status: to, updatedAt: nowIso() } },
  );
  return result.matchedCount === 1;
}
