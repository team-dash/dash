import {
  hashOwnerInviteToken,
  managedInstanceEnabled,
  ownerInviteHashesEqual,
} from "@dash/cloud";
import type { Collection } from "mongodb";
import { membershipsOfAccount, platformCollection, users } from "../db.ts";
import {
  accounts,
  addMember,
  createAccount,
  type AccountDoc,
} from "../tenancy/accounts.ts";
import { runInOrganization, type OrganizationRef } from "../tenancy/context.ts";
import { provisionOrganization } from "../tenancy/provisioning.ts";
import { insertOrganization, organizations } from "../tenancy/registry.ts";

/** A second claim can start after this time. The first one then stopped or is complete. */
const CLAIM_MS = 60_000;

type OwnerInviteDoc = {
  _id: "owner_invite";
  tokenHash: string;
  expiresAt: string;
  /** The time of the last claim. */
  usedAt: string | null;
};

function managedInstanceOn(): boolean {
  return managedInstanceEnabled(process.env.DASH_CLOUD_MANAGED);
}

function invites(): Promise<Collection<OwnerInviteDoc>> {
  return platformCollection<OwnerInviteDoc>("cloud_instance");
}

/** Store the invite hash. The token itself is not stored. */
export async function storeOwnerInvite(tokenHash: string, expiresAt: string): Promise<void> {
  await (
    await invites()
  ).updateOne(
    { _id: "owner_invite" },
    { $set: { tokenHash, expiresAt, usedAt: null } },
    { upsert: true },
  );
}

/** Load the invite hash from the environment when a managed instance starts. */
export async function installOwnerInviteFromEnv(): Promise<void> {
  if (!managedInstanceOn()) return;
  const tokenHash = process.env.DASH_OWNER_INVITE_HASH?.trim().toLowerCase();
  const expiresAt = process.env.DASH_OWNER_INVITE_EXPIRES_AT?.trim();
  if (!tokenHash || !expiresAt) return;
  const current = await (await invites()).findOne({ _id: "owner_invite" });
  if (current?.usedAt) return;
  if (current?.tokenHash === tokenHash) return;
  await storeOwnerInvite(tokenHash, expiresAt);
}

export class OwnerInviteError extends Error {
  readonly code: "registration_closed" | "invite_invalid" | "invite_expired" | "invite_used" | "owner_exists";
  constructor(code: OwnerInviteError["code"], message: string) {
    super(message);
    this.name = "OwnerInviteError";
    this.code = code;
  }
}

const ownerExists = () => new OwnerInviteError("owner_exists", "This instance already has an owner.");

/**
 * True when a person with a confirmed email owns this instance. A System Admin
 * runs the server, and is an owner only as a member of the organization.
 */
async function hasOwner(): Promise<boolean> {
  const confirmed = { emailVerifiedAt: { $ne: null } };
  const collection = await accounts();
  if (await collection.findOne({ ...confirmed, systemAdmin: { $exists: false } })) return true;
  for (const { _id } of await collection.find({ ...confirmed, systemAdmin: true }).toArray()) {
    if ((await membershipsOfAccount(_id)).length > 0) return true;
  }
  return false;
}

/** True until the owner of a managed instance confirms the email. The first person then needs the owner invite. */
export async function ownerInviteWaits(): Promise<boolean> {
  return managedInstanceOn() && !(await hasOwner());
}

/**
 * Remove an owner who did not confirm the email, for example after a wrong
 * address, and the records of a claim that stopped.
 */
async function removeUnconfirmedOwner(organization: OrganizationRef): Promise<void> {
  await (await accounts()).deleteMany({ emailVerifiedAt: null });
  // A person can confirm the email at the same time. That person stays the owner.
  if (await hasOwner()) throw ownerExists();
  await runInOrganization(organization, async () => {
    await (await users()).deleteMany({});
  });
}

/**
 * Create the first organization and its admin from the owner invite. The invite
 * does not prove the email, so the person confirms it before the first sign-in.
 * The invite stops when a person confirms. Until then, it works again after one minute.
 */
export async function claimOwnerInvite(input: {
  token: string;
  email: string;
  name: string;
  password: string;
}): Promise<AccountDoc> {
  if (!managedInstanceOn()) {
    throw new OwnerInviteError("registration_closed", "Registration is closed");
  }
  await installOwnerInviteFromEnv();
  if (!(await ownerInviteWaits())) {
    throw ownerExists();
  }
  const presented = await hashOwnerInviteToken(input.token);
  const current = await (await invites()).findOne({ _id: "owner_invite" });
  if (!current || !ownerInviteHashesEqual(current.tokenHash, presented)) {
    throw new OwnerInviteError("invite_invalid", "The owner invite is not valid.");
  }
  if (Date.parse(current.expiresAt) <= Date.now()) {
    throw new OwnerInviteError("invite_expired", "The owner invite is expired.");
  }
  const claimed = await (
    await invites()
  ).updateOne(
    {
      _id: "owner_invite",
      tokenHash: current.tokenHash,
      $or: [{ usedAt: null }, { usedAt: { $lt: new Date(Date.now() - CLAIM_MS).toISOString() } }],
    },
    { $set: { usedAt: new Date().toISOString() } },
  );
  if (claimed.matchedCount !== 1) {
    throw new OwnerInviteError("invite_used", "The owner invite is in use. Confirm your email, or try again in one minute.");
  }
  const row = (await (await organizations()).findOne({ status: { $in: ["provisioning", "active"] } })) ?? (await insertOrganization("Dash"));
  const organization = await provisionOrganization(row);
  await removeUnconfirmedOwner(organization);
  const account = await createAccount({
    email: input.email.trim().toLowerCase(),
    name: input.name.trim(),
    password: input.password,
    emailVerified: false,
  });
  await addMember(organization, account, "admin");
  return account;
}
