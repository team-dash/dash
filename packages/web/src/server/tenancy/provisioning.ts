import { refreshExecutionControl } from "../db.ts";
import { runInOrganization, type OrganizationRef } from "./context.ts";
import { ensureDataKey } from "./data-key.ts";
import { activateOrganization, insertOrganization, organizationRef, type OrganizationDoc } from "./registry.ts";

/**
 * Create the first records and then mark the organization active. A stopped
 * creation stays `provisioning`, and a second call with that row completes it.
 */
export async function provisionOrganization(row: OrganizationDoc): Promise<OrganizationRef> {
  const organization = organizationRef(row);
  await runInOrganization(organization, async () => {
    await ensureDataKey();
    // Each organization has its own switch. `DASH_REFRESH_EXECUTION` can still turn all refreshes off.
    await (await refreshExecutionControl()).updateOne(
      { _id: "refresh_execution" },
      { $setOnInsert: { enabled: true } },
      { upsert: true },
    );
  });
  await activateOrganization(organization.id);
  return organization;
}

export async function createOrganization(name: string): Promise<OrganizationRef> {
  return provisionOrganization(await insertOrganization(name));
}
