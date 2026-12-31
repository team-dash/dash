import type { OrganizationLimits } from "@dash/core";
import { MongoServerError, type Collection } from "mongodb";
import { nowIso, platformCollection } from "../db.ts";
import type { OrganizationRef } from "./context.ts";
import { isOrganizationId } from "./names.ts";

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
  privateRanges?: string[];
  limits?: Partial<OrganizationLimits>;
  /** Set while the status is `deleting`. Dash removes the data after this time. */
  deleteAfter?: string;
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
  const { _id: id, name, settingsDatabase, dataDatabase, privateRanges, limits } = row;
  return { id, name, settingsDatabase, dataDatabase, privateRanges, limits };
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

/** Each organization that has databases, also a suspended one. */
export async function listOrganizations(): Promise<OrganizationRef[]> {
  const rows = await (await organizations()).find({ status: { $nin: ["provisioning", "deleted"] } }).toArray();
  return rows.map(organizationRef);
}

export function cleanName(name: string): string {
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

/** Complete a creation. An organization that an operator suspended does not become active here. */
export async function activateOrganization(id: string): Promise<void> {
  await (await organizations()).updateOne(
    { _id: id, status: "provisioning" },
    { $set: { status: "active", updatedAt: nowIso() } },
  );
}

/** Change the name. Its members see it on the next page. */
export async function renameOrganization(id: string, input: string): Promise<void> {
  const name = cleanName(input);
  try {
    await (await organizations()).updateOne(
      { _id: id },
      { $set: { name, nameKey: name.toLowerCase(), updatedAt: nowIso() } },
    );
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000) throw new OrganizationNameTakenError();
    throw error;
  }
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
