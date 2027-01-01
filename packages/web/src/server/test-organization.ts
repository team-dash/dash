import { aroundAll, aroundEach } from "vitest";
import type { PublicUser } from "@dash/core";
import { toPublicUser } from "./auth.ts";
import { nowIso, refreshExecutionControl, users } from "./db.ts";
import { addMember, createAccount } from "./tenancy/accounts.ts";
import { requireOrganization, runInOrganization, type OrganizationRef } from "./tenancy/context.ts";
import { installEgressGuard } from "./tenancy/egress.ts";
import { provisionOrganization } from "./tenancy/provisioning.ts";
import { organizations } from "./tenancy/registry.ts";
import { useFreshAppDatabase } from "./test-db.ts";

export const TEST_ORGANIZATION: OrganizationRef = { id: "0123456789abcdef", name: "Test" };

/** Run each test and each hook of a file in the test organization. */
export function inTestOrganization(): void {
  // A process with no guard opens no connection for an organization.
  installEgressGuard();
  aroundAll((run) => runInOrganization(TEST_ORGANIZATION, run));
  aroundEach((run) => runInOrganization(TEST_ORGANIZATION, run));
}

/** An empty database with one active organization. A test that needs refreshes turns them on. */
export async function useFreshOrganization(): Promise<void> {
  await useFreshAppDatabase();
  const now = nowIso();
  const { id: _id, name } = TEST_ORGANIZATION;
  const row = { _id, name, nameKey: name.toLowerCase(), status: "provisioning" as const, createdAt: now, updatedAt: now };
  await (await organizations()).insertOne(row);
  const organization = await provisionOrganization(row);
  await runInOrganization(organization, async () => {
    await (await refreshExecutionControl()).updateOne({ _id: "refresh_execution" }, { $set: { enabled: false } });
  });
}

/** Create a person with an account, and add the person to the current organization. */
export async function createUser(input: {
  email: string;
  name: string;
  password: string;
  role: PublicUser["role"];
}): Promise<PublicUser> {
  const account = await createAccount({ ...input, emailVerified: true });
  await addMember(requireOrganization(), account, input.role);
  return toPublicUser((await (await users()).findOne({ _id: account._id }))!);
}
