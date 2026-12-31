import type {
  InvitationPreview,
  PublicInvitation,
  PublicUser,
  UserRole,
} from "@dash/core";
import { MongoServerError } from "mongodb";
import { EmailTakenError, createUser, findActiveMember, findUserByEmail, toPublicUser } from "../auth.ts";
import { generateInvitationToken, hashSecret, randomId } from "../crypto.ts";
import {
  agentCredentials,
  apiTokens,
  apiUsers,
  datasets,
  invitations,
  nowIso,
  users,
  workspaces,
  type InvitationDoc,
} from "../db.ts";
import { multiTenancyEnabled } from "../env.ts";
import { addMember, createAccount, findAccountByEmail, forgetMembership } from "../tenancy/accounts.ts";
import { requireOrganization } from "../tenancy/context.ts";
import { assertEmailDomainAllowed } from "./account-policy.ts";
import { getSettings } from "./settings.ts";
import { releasePersonalWorkspace } from "./workspaces.ts";

export const INVITATION_TTL_MS = 1000 * 60 * 60 * 24 * 7;

export class LastAdminError extends Error {
  constructor() {
    super("The organization needs at least one admin");
    this.name = "LastAdminError";
  }
}

/** The person must sign in to their account before they can join one more organization. */
export class AccountSignInRequiredError extends Error {
  constructor() {
    super("Log in to your account, and then open this link again.");
    this.name = "AccountSignInRequiredError";
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isDuplicateKey(error: unknown): boolean {
  return error instanceof MongoServerError && error.code === 11000;
}

function isExpired(row: Pick<InvitationDoc, "expiresAt">, now = Date.now()): boolean {
  return new Date(row.expiresAt).getTime() <= now;
}

/**
 * Active accounts, oldest first. The founding admin leads the list. A person
 * whose removal stopped stays in the list, so that an admin can remove them again.
 */
export async function listMembers(): Promise<PublicUser[]> {
  const rows = await (await users())
    .find({ $or: [{ accountState: { $ne: "pending" } }, { removing: { $exists: true } }] })
    .sort({ createdAt: 1, _id: 1 })
    .toArray();
  return rows.map(toPublicUser);
}

/**
 * Change a member's role. Demoting the last admin is refused. The check runs
 * after the write: if no admin remains, the change is reverted, so two admins
 * demoting each other at once cannot leave the organization without one.
 */
export async function setMemberRole(
  userId: string,
  role: UserRole,
): Promise<PublicUser | undefined> {
  const collection = await users();
  const before = await collection.findOneAndUpdate(
    { _id: userId, accountState: { $ne: "pending" } },
    { $set: { role } },
    { returnDocument: "before" },
  );
  if (!before) {
    return undefined;
  }
  if (before.role === "admin" && role !== "admin") {
    const admins = await collection.countDocuments({
      role: "admin",
      accountState: { $ne: "pending" },
    });
    if (admins === 0) {
      await collection.updateOne({ _id: userId, role }, { $set: { role: "admin" } });
      throw new LastAdminError();
    }
    if (multiTenancyEnabled()) await revokeInvitationsFrom(userId);
  }
  return toPublicUser({ ...before, role });
}

async function revokeInvitationsFrom(userId: string): Promise<void> {
  await (await invitations()).updateMany(
    { invitedBy: userId, status: "pending" },
    { $set: { status: "revoked", revokedAt: nowIso() } },
  );
}

/**
 * Remove a member from the current organization. The account stays, and the
 * other organizations of that person do not change.
 *
 * The first write stops all access, because each request reads the member
 * state. The last-admin check then confirms the removal or restores the member.
 * The steps after the confirmation can run again if the server stops.
 */
export async function removeMember(userId: string, adminId: string): Promise<boolean> {
  const collection = await users();
  await collection.updateOne(
    { _id: userId, removing: { $exists: false }, accountState: { $ne: "pending" } },
    { $set: { accountState: "pending", removing: "started" } },
  );
  const member = await collection.findOne({ _id: userId, removing: { $exists: true } });
  if (!member) return false;
  if (member.removing === "started") {
    const started = { _id: userId, removing: "started" as const };
    const admins = { role: "admin" as const, accountState: { $ne: "pending" as const } };
    if (member.role === "admin" && (await collection.countDocuments(admins)) === 0) {
      await collection.updateOne(started, { $set: { accountState: "active" }, $unset: { removing: "" } });
      throw new LastAdminError();
    }
    await collection.updateOne(started, { $set: { removing: "confirmed" } });
    // A second call for the same person can restore the member before this one confirms.
    if (await collection.findOne({ _id: userId, removing: { $exists: false } })) throw new LastAdminError();
  }
  const now = nowIso();
  const open = { userId, revokedAt: null };
  await Promise.all([
    (await apiTokens()).updateMany(open, { $set: { revokedAt: now } }),
    (await agentCredentials()).updateMany(open, { $set: { revokedAt: now } }),
    (await apiUsers()).updateMany({ ownerId: userId, deletedAt: null }, { $set: { deletedAt: now, updatedAt: now } }),
  ]);
  await revokeInvitationsFrom(userId);
  await releasePersonalWorkspace(userId, member.name);
  await (await workspaces()).updateMany({ "members.userId": userId }, { $pull: { members: { userId } } });
  // A dataset refresh runs with the access of its owner. The admin takes that part.
  await (await datasets()).updateMany({ createdBy: userId }, { $set: { createdBy: adminId } });
  await forgetMembership(userId, requireOrganization().id);
  await collection.deleteOne({ _id: userId, removing: "confirmed" });
  return true;
}

async function inviterNames(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) {
    return new Map();
  }
  const rows = await (await users())
    .find({ _id: { $in: unique } }, { projection: { name: 1 } })
    .toArray();
  return new Map(rows.map((row) => [row._id, row.name]));
}

function toPublicInvitation(
  row: InvitationDoc,
  names: Map<string, string>,
  now = Date.now(),
): PublicInvitation {
  const name = names.get(row.invitedBy);
  return {
    id: row._id,
    email: row.email,
    role: row.role,
    invitedBy: name === undefined ? null : { id: row.invitedBy, name },
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    status: isExpired(row, now) ? "expired" : "pending",
  };
}

/**
 * Issue a single-use invitation link for `email`. An open invitation for the
 * same address is replaced: its old link stops working and the new role and
 * expiry apply. The token is returned once; only its hash is stored.
 */
export async function createInvitation(input: {
  email: string;
  role: UserRole;
  invitedBy: string;
}): Promise<{ token: string; invitation: PublicInvitation }> {
  const email = normalizeEmail(input.email);
  if (await findUserByEmail(email)) {
    throw new EmailTakenError();
  }
  await assertEmailDomainAllowed(email);
  const collection = await invitations();
  const token = generateInvitationToken();
  const createdAt = nowIso();
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS).toISOString();
  const upsert = () =>
    collection.findOneAndUpdate(
      { email, status: "pending" },
      {
        $set: {
          role: input.role,
          tokenHash: hashSecret(token),
          invitedBy: input.invitedBy,
          createdAt,
          expiresAt,
        },
        $setOnInsert: {
          _id: randomId(),
          acceptedAt: null,
          acceptedBy: null,
          revokedAt: null,
        },
      },
      { upsert: true, returnDocument: "after" },
    );
  let row: InvitationDoc | null;
  try {
    row = await upsert();
  } catch (error) {
    // Two concurrent invites for a new address both try to insert. The loser
    // retries as an update of the winner's row.
    if (!isDuplicateKey(error)) {
      throw error;
    }
    row = await upsert();
  }
  if (!row) {
    throw new Error("Invitation was not saved");
  }
  const names = await inviterNames([row.invitedBy]);
  return { token, invitation: toPublicInvitation(row, names) };
}

/** Open invitations, newest first. Expired ones stay listed so an admin can reissue them. */
export async function listInvitations(): Promise<PublicInvitation[]> {
  const rows = await (await invitations())
    .find({ status: "pending" })
    .sort({ createdAt: -1, _id: 1 })
    .toArray();
  const names = await inviterNames(rows.map((row) => row.invitedBy));
  const now = Date.now();
  return rows.map((row) => toPublicInvitation(row, names, now));
}

export async function revokeInvitation(id: string): Promise<boolean> {
  const result = await (
    await invitations()
  ).updateOne({ _id: id, status: "pending" }, { $set: { status: "revoked", revokedAt: nowIso() } });
  return result.matchedCount === 1;
}

async function findOpenInvitation(token: string): Promise<InvitationDoc | undefined> {
  const row = await (await invitations()).findOne({
    tokenHash: hashSecret(token),
    status: "pending",
  });
  if (!row || isExpired(row) || !(await inviterIsAdmin(row))) {
    return undefined;
  }
  return row;
}

/** An invitation is valid only while its sender is an admin. A single organization does not have this rule. */
async function inviterIsAdmin(row: InvitationDoc): Promise<boolean> {
  return !multiTenancyEnabled() || (await findActiveMember(row.invitedBy))?.role === "admin";
}

export async function previewInvitation(token: string): Promise<InvitationPreview | undefined> {
  const row = await findOpenInvitation(token);
  if (!row) {
    return undefined;
  }
  const [names, settings] = await Promise.all([inviterNames([row.invitedBy]), getSettings()]);
  return {
    email: row.email,
    role: row.role,
    organizationName: settings.name,
    invitedByName: names.get(row.invitedBy) ?? null,
    expiresAt: row.expiresAt,
  };
}

/**
 * Create the person that an invitation names. In multi-tenant mode, a person
 * with an account must be signed in to it. The same email alone joins nobody.
 */
async function createInvitedUser(
  invitation: InvitationDoc,
  input: { name: string; password: string } | { accountId: string },
): Promise<PublicUser> {
  const { email, role } = invitation;
  if (!multiTenancyEnabled()) {
    if (!("password" in input)) throw new AccountSignInRequiredError();
    return createUser({ email, name: input.name.trim(), password: input.password, role });
  }
  let account = await findAccountByEmail(email);
  if (account) {
    if (!("accountId" in input) || input.accountId !== account._id || account.disabledAt) {
      throw new AccountSignInRequiredError();
    }
  } else {
    if (!("password" in input)) throw new AccountSignInRequiredError();
    account = await createAccount({ email, name: input.name.trim(), password: input.password });
  }
  try {
    await addMember(requireOrganization(), account, role);
  } catch (error) {
    if (isDuplicateKey(error)) throw new EmailTakenError();
    throw error;
  }
  const member = await findActiveMember(account._id);
  if (!member) throw new Error("The member was not created");
  return member;
}

/**
 * Create the invited account. The invitation is claimed atomically first, so
 * a link opened twice creates at most one user. If the account cannot be
 * created (for example the email registered in the meantime), the claim is
 * released and the error is rethrown.
 */
export async function acceptInvitation(
  input: { token: string } & ({ name: string; password: string } | { accountId: string }),
): Promise<PublicUser | undefined> {
  const collection = await invitations();
  const acceptedAt = nowIso();
  const claimed = await collection.findOneAndUpdate(
    { tokenHash: hashSecret(input.token), status: "pending", expiresAt: { $gt: acceptedAt } },
    { $set: { status: "accepted", acceptedAt } },
    { returnDocument: "after" },
  );
  if (!claimed) {
    return undefined;
  }
  if (!(await inviterIsAdmin(claimed))) {
    await collection.updateOne({ _id: claimed._id }, { $set: { status: "revoked", acceptedAt: null, revokedAt: nowIso() } });
    return undefined;
  }
  let user: PublicUser;
  try {
    await assertEmailDomainAllowed(claimed.email);
    user = await createInvitedUser(claimed, input);
  } catch (error) {
    await collection
      .updateOne(
        { _id: claimed._id, status: "accepted", acceptedBy: null },
        { $set: { status: "pending", acceptedAt: null } },
      )
      .catch(() => undefined);
    throw error;
  }
  await collection.updateOne({ _id: claimed._id }, { $set: { acceptedBy: user.id } });
  return user;
}
