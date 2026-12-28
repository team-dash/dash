import {
  hashOwnerInviteToken,
  managedInstanceEnabled,
  ownerInviteHashesEqual,
} from "@dash/cloud";
import type { PublicUser } from "@dash/core";
import {
  EmailTakenError,
  countUsers,
  createUser,
  finishBootstrapAdmin,
  grantInitialAdmin,
  releasePendingAccount,
} from "../auth.ts";
import { getDb } from "../db.ts";
import { RegistrationDeniedError } from "./account-policy.ts";

type OwnerInviteDoc = {
  _id: "current";
  tokenHash: string;
  expiresAt: string;
  usedAt: string | null;
};

export function managedInstanceOn(): boolean {
  return managedInstanceEnabled(process.env.DASH_CLOUD_MANAGED);
}

async function invites() {
  return (await getDb()).collection<OwnerInviteDoc>("owner_invites");
}

/** Store the invite hash. The token itself is not stored. */
export async function storeOwnerInvite(tokenHash: string, expiresAt: string): Promise<void> {
  await (
    await invites()
  ).updateOne(
    { _id: "current" },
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
  const current = await (await invites()).findOne({ _id: "current" });
  if (current?.usedAt) return;
  if (current?.tokenHash === tokenHash) return;
  await storeOwnerInvite(tokenHash, expiresAt);
}

export class OwnerInviteError extends Error {
  readonly code: "invite_invalid" | "invite_expired" | "invite_used" | "owner_exists";
  constructor(code: OwnerInviteError["code"], message: string) {
    super(message);
    this.name = "OwnerInviteError";
    this.code = code;
  }
}

/**
 * Create the first owner from a single-use invite.
 * Public registration cannot create this owner.
 */
export async function claimOwnerInvite(input: {
  token: string;
  email: string;
  name: string;
  password: string;
}): Promise<PublicUser> {
  if (!managedInstanceOn()) {
    throw new RegistrationDeniedError({
      code: "registration_closed",
      message: "Registration is closed",
    });
  }
  await installOwnerInviteFromEnv();
  if ((await countUsers()) !== 0) {
    throw new OwnerInviteError("owner_exists", "This instance already has an owner.");
  }
  const presented = await hashOwnerInviteToken(input.token);
  const current = await (await invites()).findOne({ _id: "current" });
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
    { _id: "current", tokenHash: current.tokenHash, usedAt: null },
    { $set: { usedAt: new Date().toISOString() } },
    { returnDocument: "after" },
  );
  if (!claimed) {
    throw new OwnerInviteError("invite_used", "The owner invite is already used.");
  }
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  let userId: string;
  try {
    userId = (
      await createUser({
        email,
        name,
        password: input.password,
        role: "member",
        accountState: "pending",
      })
    ).id;
  } catch (error) {
    await (
      await invites()
    ).updateOne({ _id: "current", tokenHash: current.tokenHash }, { $set: { usedAt: null } });
    if (error instanceof EmailTakenError) {
      throw new OwnerInviteError("invite_invalid", "The owner invite is not valid.");
    }
    throw error;
  }
  try {
    if (!(await grantInitialAdmin(userId))) {
      throw new Error("The owner account was not activated");
    }
    const admin = await finishBootstrapAdmin(userId);
    if (!admin) throw new Error("The owner account was not activated");
    return admin;
  } catch (error) {
    await releasePendingAccount(userId);
    await (
      await invites()
    ).updateOne({ _id: "current", tokenHash: current.tokenHash }, { $set: { usedAt: null } });
    throw error;
  }
}
