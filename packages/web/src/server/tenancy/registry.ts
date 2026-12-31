import type { OrganizationLimits } from "@dash/core";
import { MongoServerError, type Collection } from "mongodb";
import { nowIso, platformCollection } from "../db.ts";
import type { OrganizationRef } from "./context.ts";
import { isOrganizationId, newOrganizationId } from "./organization-id.ts";

export type OrganizationStatus = "provisioning" | "active" | "suspended" | "deleting" | "deleted";

export interface OrganizationDoc {
  _id: string;
  name: string;
  /** The name in lower case. Two organizations cannot have names that differ only in case. */
  nameKey: string;
  status: OrganizationStatus;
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
  return platformCollection<OrganizationDoc>("organizations");
}

export function organizationRef(row: OrganizationDoc): OrganizationRef {
  const { _id: id, name, privateRanges, limits } = row;
  return { id, name, privateRanges, limits };
}

/** Read the registry each time, so that a suspension applies to the next request. */
export async function findActiveOrganization(id: string): Promise<OrganizationRef | undefined> {
  if (!isOrganizationId(id)) return undefined;
  const row = await (await organizations()).findOne({ _id: id, status: "active" });
  return row ? organizationRef(row) : undefined;
}

export async function listActiveOrganizations(): Promise<OrganizationRef[]> {
  const rows = await (await organizations()).find({ status: "active" }).sort({ createdAt: 1, _id: 1 }).toArray();
  return rows.map(organizationRef);
}

/** The one organization of a server that has no other. A suspended one also counts, so its absence never selects a different one. */
export async function onlyOrganization(): Promise<OrganizationRef | undefined> {
  const [row, ...others] = await (await organizations()).find({ status: { $ne: "deleted" } }).limit(2).toArray();
  return row?.status === "active" && others.length === 0 ? organizationRef(row) : undefined;
}

/** The organizations with these ids that hold data, also a suspended one. */
export async function findOrganizations(ids: string[]): Promise<{ organization: OrganizationRef; active: boolean }[]> {
  const rows = await (await organizations())
    .find({ _id: { $in: ids }, status: { $nin: ["provisioning", "deleted"] } })
    .toArray();
  return rows.map((row) => ({ organization: organizationRef(row), active: row.status === "active" }));
}

export function cleanName(name: string): string {
  const clean = name.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (clean.length < 1 || clean.length > 80) throw new Error("An organization name needs 1 to 80 characters");
  return clean;
}

export async function insertOrganization(input: string): Promise<OrganizationDoc> {
  const name = cleanName(input);
  const now = nowIso();
  const row: OrganizationDoc = {
    _id: newOrganizationId(),
    name,
    nameKey: name.toLowerCase(),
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

/** Complete a creation. An organization that a System Admin suspended does not become active here. */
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
