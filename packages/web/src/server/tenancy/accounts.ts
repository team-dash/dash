import { MongoServerError, type Collection } from "mongodb";
import type { AccountOrganization, UserRole } from "@dash/core";
import { hashPassword, randomId, verifyPassword } from "../crypto.ts";
import { nowIso, platformCollection, users } from "../db.ts";
import { restorePersonalWorkspace } from "../services/workspaces.ts";
import { runInOrganization, type OrganizationRef } from "./context.ts";
import { listActiveOrganizations, listOrganizations } from "./registry.ts";

/** One person. The account proves the identity, and each organization decides about membership. */
export interface AccountDoc {
  _id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: string;
  disabledAt: string | null;
  /** Absent for a member of an install that moved to multi-tenant mode. That person confirms the address first. */
  emailVerifiedAt?: string | null;
}

/**
 * A list of organizations to look in. It gives no access.
 * The `users` collection of the organization is the authority.
 */
interface MembershipHintDoc {
  _id: string;
  accountId: string;
  organizationId: string;
}

export class AccountEmailTakenError extends Error {
  constructor() {
    super("An account has this email");
    this.name = "AccountEmailTakenError";
  }
}

export function accounts(): Promise<Collection<AccountDoc>> {
  return platformCollection<AccountDoc>("accounts", "accounts");
}

function membershipHints(): Promise<Collection<MembershipHintDoc>> {
  return platformCollection<MembershipHintDoc>("accounts", "memberships");
}

export async function findActiveAccount(id: string): Promise<AccountDoc | undefined> {
  return (await (await accounts()).findOne({ _id: id, disabledAt: null })) ?? undefined;
}

export async function findAccountByEmail(email: string): Promise<AccountDoc | undefined> {
  return (await (await accounts()).findOne({ email })) ?? undefined;
}

/** Create the account of a person who opened an emailed link. The link proves the address. */
export async function createAccount(input: { email: string; name: string; password: string }): Promise<AccountDoc> {
  const row: AccountDoc = {
    _id: randomId(),
    email: input.email,
    name: input.name,
    passwordHash: await hashPassword(input.password),
    createdAt: nowIso(),
    disabledAt: null,
    emailVerifiedAt: nowIso(),
  };
  try {
    await (await accounts()).insertOne(row);
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000) throw new AccountEmailTakenError();
    throw error;
  }
  return row;
}

/** A hash that no password has. The check of an unknown email then takes as long as a check of a known one. */
export const NO_PASSWORD = `scrypt$16384$8$1$${"A".repeat(22)}$${"A".repeat(43)}`;

export async function authenticateAccount(email: string, password: string): Promise<AccountDoc | undefined> {
  const account = await findAccountByEmail(email);
  const correct = await verifyPassword(password, account?.passwordHash ?? NO_PASSWORD);
  return account && correct && !account.disabledAt ? account : undefined;
}

/** Add the account to the current organization. The member has the same id as the account. */
export async function addMember(organization: OrganizationRef, account: AccountDoc, role: UserRole): Promise<void> {
  // The hint gives no access. It comes first, so that a stopped call does not hide the organization.
  await rememberMembership(account._id, organization.id);
  await runInOrganization(organization, async () => {
    const collection = await users();
    const row = {
      _id: account._id,
      email: account.email,
      name: account.name,
      role,
      // The account holds the password. A member row never does.
      passwordHash: "",
      createdAt: nowIso(),
    };
    try {
      await collection.insertOne(row);
    } catch (error) {
      // An earlier call added this person and then stopped. Complete the other steps.
      const added = { _id: account._id, accountState: { $ne: "pending" as const } };
      if (!(error instanceof MongoServerError && error.code === 11000) || !(await collection.findOne(added))) throw error;
    }
    await restorePersonalWorkspace(account._id);
  });
}

export async function rememberMembership(accountId: string, organizationId: string): Promise<void> {
  await (await membershipHints()).updateOne(
    { _id: `${accountId}:${organizationId}` },
    { $setOnInsert: { accountId, organizationId } },
    { upsert: true },
  );
}

export async function forgetMembership(accountId: string, organizationId: string): Promise<void> {
  await (await membershipHints()).deleteOne({ _id: `${accountId}:${organizationId}` });
}

/** Remove an organization from the lists of all accounts. */
export async function forgetOrganization(organizationId: string): Promise<void> {
  await (await membershipHints()).deleteMany({ organizationId });
}

/**
 * Run a function in each organization of one account. A suspended organization
 * is also in the list. An error in one organization does not stop the others.
 */
export async function inEachOrganization(accountId: string, fn: () => Promise<void>): Promise<void> {
  const hinted = new Set(await (await membershipHints()).distinct("organizationId", { accountId }));
  const errors: unknown[] = [];
  for (const organization of await listOrganizations()) {
    if (!hinted.has(organization.id)) continue;
    await runInOrganization(organization, fn).catch((cause: unknown) => errors.push(cause));
  }
  if (errors.length > 0) throw new AggregateError(errors, "The change did not work in each organization");
}

/** The active organizations of one account. Each one confirms the membership in its own database. */
export async function accountOrganizations(accountId: string): Promise<AccountOrganization[]> {
  const hinted = new Set(await (await membershipHints()).distinct("organizationId", { accountId }));
  const candidates = (await listActiveOrganizations()).filter((organization) => hinted.has(organization.id));
  const found = await Promise.all(
    candidates.map(async (organization): Promise<AccountOrganization | undefined> => {
      const member = await runInOrganization(organization, async () =>
        (await users()).findOne({ _id: accountId, accountState: { $ne: "pending" } }),
      );
      return member ? { id: organization.id, name: organization.name, role: member.role } : undefined;
    }),
  );
  return found.filter((item) => item !== undefined).sort((left, right) => left.name.localeCompare(right.name));
}
