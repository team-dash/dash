import type { OrganizationLimits, SystemOrganization } from "@dash/core";
import { closeOrganizationAdapters } from "../adapters/registry.ts";
import { adminsByOrganization, membershipsOfAccount, nowIso, removeOrganizationData, users } from "../db.ts";
import { LastAdminError, SYSTEM, invitePerson, removeMember } from "../services/members.ts";
import { accounts, addMember, type AccountDoc } from "../tenancy/accounts.ts";
import { runInOrganization } from "../tenancy/context.ts";
import { isPrivateRange } from "../tenancy/private-ranges.ts";
import { provisionOrganization } from "../tenancy/provisioning.ts";
import { DEFAULT_LIMITS } from "../tenancy/quotas.ts";
import {
  cleanName,
  organizationRef,
  organizations,
  setOrganizationSuspended,
  type OrganizationDoc,
} from "../tenancy/registry.ts";
import { AUTOMATIC, audited } from "./audit.ts";

/** A deletion can stop until this time. Dash then removes the data. */
const DELETE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/** The change is not possible now, or the input is not correct. */
export class SystemChangeError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
    this.name = "SystemChangeError";
  }
}

export async function findOrganization(id: string): Promise<OrganizationDoc | undefined> {
  return (await (await organizations()).findOne({ _id: id, status: { $ne: "deleted" } })) ?? undefined;
}

/**
 * The organizations that a person can manage. A System Admin sees only this
 * answer, and not the members.
 */
async function managedOrganizations(organizationId?: string): Promise<Set<string>> {
  const admins = await adminsByOrganization(organizationId);
  const ids = [...new Set([...admins.values()].flat())];
  const active = new Set(await (await accounts()).distinct("_id", { _id: { $in: ids }, disabledAt: null }));
  return new Set([...admins].filter(([, people]) => people.some((id) => active.has(id))).map(([id]) => id));
}

export async function listForSystem(admin: AccountDoc): Promise<SystemOrganization[]> {
  const [rows, memberships, managed] = await Promise.all([
    (await organizations()).find({ status: { $ne: "deleted" } }).sort({ nameKey: 1 }).toArray(),
    membershipsOfAccount(admin._id),
    managedOrganizations(),
  ]);
  const joined = new Set(memberships.map((row) => row.organizationId));
  return rows.map((row) => ({
    id: row._id,
    name: row.name,
    status: row.status,
    createdAt: row.createdAt,
    needsAdmin: row.status === "active" && !managed.has(row._id),
    member: joined.has(row._id),
    privateRanges: row.privateRanges ?? [],
    limits: { ...DEFAULT_LIMITS, ...row.limits },
    deleteAfter: row.deleteAfter ?? null,
  }));
}

/** Send the invitation of an admin to their email. The System Admin never gets the link. */
export async function inviteAdmin(row: OrganizationDoc, email: string): Promise<void> {
  if (row.status !== "active") throw new SystemChangeError("The organization is not active.");
  // An admin invites the other people. A System Admin helps only when nobody can.
  if ((await managedOrganizations(row._id)).has(row._id)) throw new SystemChangeError("This organization has an admin, who can invite people.");
  await runInOrganization(organizationRef(row), () => invitePerson({ email, role: "admin", invitedBy: SYSTEM }));
}

/**
 * Make a System Admin an admin of the organization. The role alone gives no
 * access to its data. The members see the person in the member list, and the
 * admins see the time in `readAccess`.
 */
export async function join(row: OrganizationDoc, account: AccountDoc): Promise<void> {
  if (row.status !== "active") throw new SystemChangeError("The organization is not active.");
  const memberships = await membershipsOfAccount(account._id);
  if (memberships.some((item) => item.organizationId === row._id)) {
    throw new SystemChangeError("You are a member of this organization.");
  }
  await addMember(organizationRef(row), account, "admin");
}

/** End the membership of a System Admin. A different admin gets the datasets, and must exist. */
export async function leave(row: OrganizationDoc, account: AccountDoc): Promise<void> {
  if (row.status !== "active") throw new SystemChangeError("The organization is not active.");
  const left = await runInOrganization(organizationRef(row), async () => {
    const other = { _id: { $ne: account._id }, role: "admin" as const, removing: { $exists: false } };
    const next = await (await users()).findOne(other);
    if (!next) throw new SystemChangeError(new LastAdminError().message);
    return removeMember(account._id, next._id);
  }).catch((error: unknown) => {
    throw error instanceof LastAdminError ? new SystemChangeError(error.message) : error;
  });
  if (!left) throw new SystemChangeError("You are not a member of this organization.");
}

export async function suspend(row: OrganizationDoc): Promise<void> {
  if (!(await setOrganizationSuspended(row._id, true))) throw new SystemChangeError("The organization is not active.");
  await closeOrganizationAdapters(row._id);
}

export async function resume(row: OrganizationDoc): Promise<void> {
  if (!(await setOrganizationSuspended(row._id, false))) {
    throw new SystemChangeError("The organization is not suspended.");
  }
}

/** Complete a creation that stopped. */
export async function complete(row: OrganizationDoc): Promise<void> {
  if (row.status !== "provisioning") throw new SystemChangeError("The organization is complete.");
  await provisionOrganization(row);
}

/** Stop the organization now. Dash removes its data after 30 days. */
export async function startDeletion(row: OrganizationDoc, name: string): Promise<void> {
  if (cleanName(name) !== row.name) throw new SystemChangeError("The name does not match.", 400);
  const deleteAfter = new Date(Date.now() + DELETE_AFTER_MS).toISOString();
  const result = await (await organizations()).updateOne(
    { _id: row._id, status: { $in: ["provisioning", "active", "suspended"] } },
    { $set: { status: "deleting", deleteAfter, updatedAt: nowIso() } },
  );
  if (result.matchedCount !== 1) throw new SystemChangeError("The organization changed. Refresh the page.");
  await closeOrganizationAdapters(row._id);
}

/** Stop a deletion. The organization stays suspended until a System Admin resumes it. */
export async function stopDeletion(row: OrganizationDoc): Promise<void> {
  // After this time, `removeDeletedOrganizations` can already remove the data.
  const result = await (await organizations()).updateOne(
    { _id: row._id, status: "deleting", deleteAfter: { $gt: nowIso() } },
    { $set: { status: "suspended", updatedAt: nowIso() }, $unset: { deleteAfter: "" } },
  );
  if (result.matchedCount !== 1) throw new SystemChangeError("It is too late to stop this deletion.");
}

export async function changePrivateRanges(row: OrganizationDoc, ranges: string[]): Promise<void> {
  const wrong = ranges.filter((range) => !isPrivateRange(range));
  if (wrong.length > 0) {
    throw new SystemChangeError(`Not a private range that Dash can open: ${wrong.join(", ")}`, 400);
  }
  await (await organizations()).updateOne(
    { _id: row._id },
    { $set: { privateRanges: [...new Set(ranges)], updatedAt: nowIso() } },
  );
}

export async function changeLimits(row: OrganizationDoc, limits: OrganizationLimits): Promise<void> {
  await (await organizations()).updateOne({ _id: row._id }, { $set: { limits, updatedAt: nowIso() } });
}

/**
 * Remove the data of each organization whose 30 days are over. Each step can
 * run again, so a stopped removal continues at the next call. An error in one
 * organization does not stop the others.
 */
export async function removeDeletedOrganizations(now = new Date()): Promise<number> {
  const due = await (await organizations())
    .find({ status: "deleting", deleteAfter: { $lte: now.toISOString() } })
    .toArray();
  const errors: unknown[] = [];
  for (const row of due) {
    const entry = { by: AUTOMATIC, action: "remove_organization_data", target: row.name } as const;
    await audited({ ...entry, organizationId: row._id }, async () => {
      await removeOrganizationData(row._id);
      await (await organizations()).updateOne(
        { _id: row._id, status: "deleting" },
        // A new organization can use the name again. The id stays reserved.
        { $set: { status: "deleted", nameKey: `deleted:${row._id}`, updatedAt: nowIso() } },
      );
    }).catch((error: unknown) => errors.push(error));
  }
  if (errors.length > 0) throw new AggregateError(errors, `Dash could not remove ${errors.length} organizations`);
  return due.length;
}
