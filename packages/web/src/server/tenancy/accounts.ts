import { MongoServerError, type Collection } from "mongodb";
import type { AccountOrganizations, UserRole } from "@dash/core";
import { hashPassword, randomId, verifyPassword } from "../crypto.ts";
import { membershipsOfAccount, nowIso, platformCollection, users } from "../db.ts";
import { restorePersonalWorkspace } from "../services/workspaces.ts";
import { runInOrganization, type OrganizationRef } from "./context.ts";
import { findOrganizations } from "./registry.ts";

/** One person. The account proves the identity, and each organization decides about membership. */
export interface AccountDoc {
  _id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: string;
  disabledAt: string | null;
  /** Null until the person opens a link that Dash sent to this email. */
  emailVerifiedAt: string | null;
  /** Set for a person who manages all organizations. The role gives no access to the data of an organization. */
  systemAdmin?: true;
}

export class AccountEmailTakenError extends Error {
  constructor() {
    super("An account has this email");
    this.name = "AccountEmailTakenError";
  }
}

export function accounts(): Promise<Collection<AccountDoc>> {
  return platformCollection<AccountDoc>("accounts");
}

export async function findActiveAccount(id: string): Promise<AccountDoc | undefined> {
  return (await (await accounts()).findOne({ _id: id, disabledAt: null })) ?? undefined;
}

export async function findAccountByEmail(email: string): Promise<AccountDoc | undefined> {
  return (await (await accounts()).findOne({ email })) ?? undefined;
}

/** Create an account. An emailed link proves the address. Without that proof, the person confirms it before the first sign-in. */
export async function createAccount(input: {
  email: string;
  name: string;
  password: string;
  emailVerified: boolean;
}): Promise<AccountDoc> {
  const row: AccountDoc = {
    _id: randomId(),
    email: input.email,
    name: input.name,
    passwordHash: await hashPassword(input.password),
    createdAt: nowIso(),
    disabledAt: null,
    emailVerifiedAt: input.emailVerified ? nowIso() : null,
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
  await runInOrganization(organization, async () => {
    const collection = await users();
    const row = {
      _id: account._id,
      accountId: account._id,
      email: account.email,
      name: account.name,
      role,
      createdAt: nowIso(),
    };
    try {
      await collection.insertOne(row);
    } catch (error) {
      // An earlier call added this person and then stopped. Complete the other steps.
      const added = { _id: account._id, removing: { $exists: false } };
      if (!(error instanceof MongoServerError && error.code === 11000) || !(await collection.findOne(added))) throw error;
    }
    await restorePersonalWorkspace(account._id);
  });
}

/**
 * Run a function in each organization of one account. A suspended organization
 * is also in the list. An error in one organization does not stop the others.
 */
export async function inEachOrganization(accountId: string, fn: () => Promise<void>): Promise<void> {
  const memberships = await membershipsOfAccount(accountId);
  const errors: unknown[] = [];
  for (const { organization } of await findOrganizations(memberships.map((row) => row.organizationId))) {
    await runInOrganization(organization, fn).catch((cause: unknown) => errors.push(cause));
  }
  if (errors.length > 0) throw new AggregateError(errors, "The change did not work in each organization");
}

/** The organizations of one account in the order of their names. `stopped` has the names of those that are not active. */
export async function accountOrganizations(accountId: string): Promise<Omit<AccountOrganizations, "account">> {
  const roles = new Map(
    (await membershipsOfAccount(accountId)).filter((row) => row.active).map((row) => [row.organizationId, row.role]),
  );
  const rows = (await findOrganizations([...roles.keys()])).sort((left, right) =>
    left.organization.name.localeCompare(right.organization.name),
  );
  return {
    organizations: rows
      .filter(({ active }) => active)
      .map(({ organization: { id, name } }) => ({ id, name, role: roles.get(id)! })),
    stopped: rows.filter(({ active }) => !active).map(({ organization }) => organization.name),
  };
}
