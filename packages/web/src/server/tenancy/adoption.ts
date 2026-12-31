import { setTimeout as delay } from "node:timers/promises";
import { MongoServerError, type Db } from "mongodb";
import {
  baseDatabase,
  claimOrganizationDatabases,
  getDb,
  organizationSettings,
  oauthClients,
  readOrganizationIdentity,
  sessions,
  users,
  type OAuthClientDoc,
  type SessionDoc,
  type UserDoc,
} from "../db.ts";
import { getEnv, multiTenancyEnabled } from "../env.ts";
import { ensureSeeded } from "../seed.ts";
import { revokeTokens } from "../account-email.ts";
import { accounts, rememberMembership } from "./accounts.ts";
import { runInOrganization, type OrganizationRef } from "./context.ts";
import { ensureDataKey } from "./data-key.ts";
import { claimMove, readInstallMode, writeInstallMode } from "./install-mode.ts";
import { newOrganizationId } from "./names.ts";
import {
  OrganizationNameTakenError,
  activateOrganization,
  findMainOrganization,
  insertOrganization,
  organizationRef,
  organizations,
} from "./registry.ts";

function isDuplicateKey(error: unknown): boolean {
  return error instanceof MongoServerError && error.code === 11000;
}

const ACTIVE = { accountState: { $ne: "pending" as const } };

/** Register the existing database as the organization `main`. Two servers can do this together. */
async function registerMain(): Promise<OrganizationRef> {
  const base = await baseDatabase();
  const settings = await base.collection<{ _id: string; name?: string }>("settings").findOne({ _id: "organization" });
  const { databaseName, dataDatabase } = getEnv();
  const name = settings?.name?.trim() || "Main";
  for (const candidate of [name, `${name} (main)`]) {
    const existing = await (await organizations()).findOne({ main: true });
    if (existing) return organizationRef(existing);
    try {
      return organizationRef(
        await insertOrganization({
          // The databases keep their id when the registry is new.
          _id: (await readOrganizationIdentity(base)) ?? newOrganizationId(),
          name: candidate,
          settingsDatabase: databaseName,
          dataDatabase: dataDatabase?.name ?? databaseName,
          main: true,
        }),
      );
    } catch (error) {
      if (!(error instanceof OrganizationNameTakenError) && !isDuplicateKey(error)) throw error;
    }
  }
  const other = await (await organizations()).findOne({ main: true });
  if (!other) throw new Error("Dash cannot register the existing organization");
  return organizationRef(other);
}

/**
 * Copy the sign-in details of each member to the accounts database. The
 * original stays. The value in the existing database wins, because that
 * database had the last password change.
 */
async function copyAccounts(organization: OrganizationRef): Promise<void> {
  for await (const user of (await users()).find(ACTIVE)) {
    // A member with no password joined in multi-tenant mode. The account is already correct.
    if (user.passwordHash) {
      try {
        await (await accounts()).updateOne(
          { _id: user._id },
          {
            $set: {
              email: user.email,
              name: user.name,
              passwordHash: user.passwordHash,
              ...(user.emailVerifiedAt ? { emailVerifiedAt: user.emailVerifiedAt } : {}),
            },
            $setOnInsert: { createdAt: user.createdAt, disabledAt: null },
          },
          { upsert: true },
        );
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
        // The same email does not prove the same person. Dash does not join the two.
        console.error(`Member ${user._id} cannot sign in. A different account has the same email.`);
        continue;
      }
    }
    await rememberMembership(user._id, organization.id);
  }
}

async function copyMissing(from: OAuthClientDoc[], insert: (row: OAuthClientDoc) => Promise<unknown>): Promise<void> {
  for (const row of from) {
    await insert(row).catch((error: unknown) => {
      if (!isDuplicateKey(error)) throw error;
    });
  }
}

/**
 * Move an install with members, one server at a time. A second server that
 * copies late would put an old password back.
 */
async function adoptExistingInstall(): Promise<void> {
  const base = await baseDatabase();
  while ((await readInstallMode(base)) !== "multi") {
    if (!(await base.collection<UserDoc>("users").findOne(ACTIVE))) return;
    const claim = await claimMove(base);
    if (!claim) {
      await delay(250);
      continue;
    }
    try {
      await moveToMain(base);
    } finally {
      await claim.release();
    }
  }
}

/**
 * Make the existing database the organization `main`. Each step only adds a
 * copy and can run again. The record of the mode is the last step.
 */
async function moveToMain(base: Db): Promise<void> {
  const main = await registerMain();
  await claimOrganizationDatabases(main);
  await runInOrganization(main, async () => {
    await getDb();
    // This step removes the old demo admin with the published password before the copy.
    await ensureSeeded();
    await ensureDataKey(true);
    await copyAccounts(main);
    const clients = await base.collection<OAuthClientDoc>("oauth_clients").find().toArray();
    await copyMissing(clients, async (row) => (await oauthClients()).insertOne(row));
  });
  await activateOrganization(main.id);
  await writeInstallMode(base, "multi");
  console.log(`The existing organization moved to multi-tenant mode. Its id is ${main.id}.`);
}

let ready: Promise<void> | undefined;

/** Wait until an existing install is ready for multi-tenant mode. The first call does the work. */
export function tenancyReady(): Promise<void> {
  if (!multiTenancyEnabled()) return Promise.resolve();
  ready ??= adoptExistingInstall().catch((error: unknown) => {
    ready = undefined;
    throw error;
  });
  return ready;
}

export function resetAdoptionForTests(): void {
  ready = undefined;
}

/**
 * Return to one organization. Copy the sign-in details back to `main`. The
 * other organizations stay in their databases, and nobody can open them.
 */
export async function returnToSingleOrganization(): Promise<OrganizationRef> {
  await tenancyReady();
  const main = await findMainOrganization();
  if (!main) {
    throw new Error("This install has no organization from single mode. Use a different database name in MONGODB_URI.");
  }
  const base = await baseDatabase();
  await runInOrganization(main, async () => {
    const members = await (await users()).find(ACTIVE).toArray();
    for (const member of members) {
      const account = await (await accounts()).findOne({ _id: member._id });
      if (!account) continue;
      const { email, name, passwordHash, disabledAt, emailVerifiedAt = null } = account;
      // An empty hash accepts no password.
      const set = { email, name, passwordHash: disabledAt ? "" : passwordHash, emailVerifiedAt, disabledAt };
      await (await users()).updateOne({ _id: member._id }, { $set: set });
      if (disabledAt) await revokeTokens(member._id);
    }
    const clients = await (await oauthClients()).find().toArray();
    await copyMissing(clients, (row) => base.collection<OAuthClientDoc>("oauth_clients").insertOne(row));
    await (await organizationSettings()).updateOne({ _id: "organization" }, { $set: { name: main.name } });
  });
  // An old session can be from before a password change. Each person signs in again.
  await base.collection<SessionDoc>("sessions").deleteMany({});
  await (await sessions()).deleteMany({});
  await writeInstallMode(base, "single");
  return main;
}
