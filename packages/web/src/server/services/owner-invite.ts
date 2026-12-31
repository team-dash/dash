import {
  hashOwnerInviteToken,
  managedInstanceEnabled,
  ownerInviteHashesEqual,
} from "@dash/cloud";
import type { Collection } from "mongodb";
import { platformCollection } from "../db.ts";
import {
  AccountEmailTakenError,
  accounts,
  addMember,
  createAccount,
  type AccountDoc,
} from "../tenancy/accounts.ts";
import { provisionOrganization } from "../tenancy/provisioning.ts";
import { insertOrganization, organizations } from "../tenancy/registry.ts";

type OwnerInviteDoc = {
  _id: "owner_invite";
  tokenHash: string;
  expiresAt: string;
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

/** True when a managed instance has no account, so that the first person needs the owner invite. */
export async function ownerInviteWaits(): Promise<boolean> {
  return managedInstanceOn() && (await (await accounts()).findOne({}, { projection: { _id: 1 } })) === null;
}

/**
 * Create the first organization and its admin from a single-use invite. The
 * invite does not prove the email, so the person confirms it before the first sign-in.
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
    throw new OwnerInviteError("owner_exists", "This instance already has an owner.");
  }
  const presented = await hashOwnerInviteToken(input.token);
  const current = await (await invites()).findOne({ _id: "owner_invite" });
  if (!current || !ownerInviteHashesEqual(current.tokenHash, presented)) {
    throw new OwnerInviteError("invite_invalid", "The owner invite is not valid.");
  }
  if (current.usedAt) {
    throw new OwnerInviteError("invite_used", "The owner invite is already used.");
  }
  if (Date.parse(current.expiresAt) <= Date.now()) {
    throw new OwnerInviteError("invite_expired", "The owner invite is expired.");
  }
  const claimed = await (
    await invites()
  ).findOneAndUpdate(
    { _id: "owner_invite", tokenHash: current.tokenHash, usedAt: null },
    { $set: { usedAt: new Date().toISOString() } },
    { returnDocument: "after" },
  );
  if (!claimed) {
    throw new OwnerInviteError("invite_used", "The owner invite is already used.");
  }
  let account: AccountDoc | undefined;
  try {
    account = await createAccount({
      email: input.email.trim().toLowerCase(),
      name: input.name.trim(),
      password: input.password,
      emailVerified: false,
    });
    // An earlier call can stop after it made the organization.
    const row = (await (await organizations()).findOne({})) ?? (await insertOrganization("Dash"));
    await addMember(await provisionOrganization(row), account, "admin");
    return account;
  } catch (error) {
    // The person can use the invite again.
    if (account) await (await accounts()).deleteOne({ _id: account._id });
    await (
      await invites()
    ).updateOne({ _id: "owner_invite", tokenHash: current.tokenHash }, { $set: { usedAt: null } });
    if (error instanceof AccountEmailTakenError) {
      throw new OwnerInviteError("invite_invalid", "The owner invite is not valid.");
    }
    throw error;
  }
}
