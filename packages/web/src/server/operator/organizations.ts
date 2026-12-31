import type { OperatorOrganization, OrganizationLimits } from "@dash/core";
import { closeOrganizationAdapters } from "../adapters/registry.ts";
import { dropOrganizationData, nowIso, users } from "../db.ts";
import { OPERATOR, invitePerson } from "../services/members.ts";
import { accounts, forgetOrganization } from "../tenancy/accounts.ts";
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
import { audited } from "./audit.ts";

/** A deletion can stop until this time. Dash then removes the data. */
const DELETE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/** The change is not possible now, or the input is not correct. */
export class OperatorChangeError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
    this.name = "OperatorChangeError";
  }
}

export async function findOrganization(id: string): Promise<OrganizationDoc | undefined> {
  return (await (await organizations()).findOne({ _id: id, status: { $ne: "deleted" } })) ?? undefined;
}

/** True when a person can manage this organization. The operator sees only this answer, and not the members. */
async function hasAdmin(row: OrganizationDoc): Promise<boolean> {
  const ids = await runInOrganization(organizationRef(row), async () =>
    (await users()).distinct("_id", { role: "admin", accountState: { $ne: "pending" } }),
  );
  return (await (await accounts()).findOne({ _id: { $in: ids }, disabledAt: null })) !== null;
}

async function view(row: OrganizationDoc): Promise<OperatorOrganization> {
  // One organization with a broken database must not hide the others.
  const admin = await (row.status === "active" ? hasAdmin(row) : Promise.resolve(true)).catch((error: unknown) => {
    console.error(`Dash cannot open the organization ${row._id}.`, error);
    return undefined;
  });
  return {
    id: row._id,
    name: row.name,
    status: row.status,
    createdAt: row.createdAt,
    main: row.main === true,
    needsAdmin: admin === false,
    unavailable: admin === undefined,
    privateRanges: row.privateRanges ?? [],
    limits: { ...DEFAULT_LIMITS, ...row.limits },
    deleteAfter: row.deleteAfter ?? null,
  };
}

export async function listForOperator(): Promise<OperatorOrganization[]> {
  const rows = await (await organizations()).find({ status: { $ne: "deleted" } }).sort({ nameKey: 1 }).toArray();
  return Promise.all(rows.map(view));
}

/** Send the invitation of an admin to their email. The operator never gets the link. */
export async function inviteAdmin(row: OrganizationDoc, email: string): Promise<void> {
  if (row.status !== "active") throw new OperatorChangeError("The organization is not active.");
  // An admin invites the other people. An operator helps only when nobody can.
  if (await hasAdmin(row)) throw new OperatorChangeError("This organization has an admin, who can invite people.");
  await runInOrganization(organizationRef(row), () => invitePerson({ email, role: "admin", invitedBy: OPERATOR }));
}

export async function suspend(row: OrganizationDoc): Promise<void> {
  if (!(await setOrganizationSuspended(row._id, true))) throw new OperatorChangeError("The organization is not active.");
  await closeOrganizationAdapters(row._id);
}

export async function resume(row: OrganizationDoc): Promise<void> {
  if (!(await setOrganizationSuspended(row._id, false))) {
    throw new OperatorChangeError("The organization is not suspended.");
  }
}

/** Complete a creation that stopped. */
export async function complete(row: OrganizationDoc): Promise<void> {
  if (row.status !== "provisioning") throw new OperatorChangeError("The organization is complete.");
  await provisionOrganization(row);
}

/** Stop the organization now. Dash removes its data after 30 days. */
export async function startDeletion(row: OrganizationDoc, name: string): Promise<void> {
  if (row.main) {
    throw new OperatorChangeError("Dash cannot delete this organization. Its database holds the record of this server.");
  }
  if (cleanName(name) !== row.name) throw new OperatorChangeError("The name does not match.", 400);
  const deleteAfter = new Date(Date.now() + DELETE_AFTER_MS).toISOString();
  const result = await (await organizations()).updateOne(
    { _id: row._id, status: { $in: ["provisioning", "active", "suspended"] } },
    { $set: { status: "deleting", deleteAfter, updatedAt: nowIso() } },
  );
  if (result.matchedCount !== 1) throw new OperatorChangeError("The organization changed. Refresh the page.");
  await closeOrganizationAdapters(row._id);
}

/** Stop a deletion. The organization stays suspended until an operator resumes it. */
export async function stopDeletion(row: OrganizationDoc): Promise<void> {
  // After this time, `removeDeletedOrganizations` can already remove the data.
  const result = await (await organizations()).updateOne(
    { _id: row._id, status: "deleting", deleteAfter: { $gt: nowIso() } },
    { $set: { status: "suspended", updatedAt: nowIso() }, $unset: { deleteAfter: "" } },
  );
  if (result.matchedCount !== 1) throw new OperatorChangeError("It is too late to stop this deletion.");
}

export async function changePrivateRanges(row: OrganizationDoc, ranges: string[]): Promise<void> {
  const wrong = ranges.filter((range) => !isPrivateRange(range));
  if (wrong.length > 0) {
    throw new OperatorChangeError(`Not a private range that Dash can open: ${wrong.join(", ")}`, 400);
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
    .find({ status: "deleting", deleteAfter: { $lte: now.toISOString() }, main: { $ne: true } })
    .toArray();
  const errors: unknown[] = [];
  for (const row of due) {
    const entry = { operator: "system", action: "remove_organization_data", target: row.name } as const;
    await audited({ ...entry, organizationId: row._id }, async () => {
      await dropOrganizationData(organizationRef(row));
      await forgetOrganization(row._id);
      await (await organizations()).updateOne(
        { _id: row._id, status: "deleting" },
        // A new organization can use the name again. The ids of the databases stay reserved.
        { $set: { status: "deleted", nameKey: `deleted:${row._id}`, updatedAt: nowIso() } },
      );
    }).catch((error: unknown) => errors.push(error));
  }
  if (errors.length > 0) throw new AggregateError(errors, `Dash could not remove ${errors.length} organizations`);
  return due.length;
}
