import { baseDatabase, claimOrganizationDatabases, getDb, refreshExecutionControl } from "../db.ts";
import { tenancyReady } from "./adoption.ts";
import { runInOrganization, type OrganizationRef } from "./context.ts";
import { ensureDataKey } from "./data-key.ts";
import { writeInstallMode } from "./install-mode.ts";
import { newOrganizationId, organizationDatabaseNames } from "./names.ts";
import { activateOrganization, insertOrganization, organizationRef, type OrganizationDoc } from "./registry.ts";

/**
 * Create both databases and then mark the organization active. A stopped
 * creation stays `provisioning`, and a second call with that row completes it.
 */
export async function provisionOrganization(row: OrganizationDoc): Promise<OrganizationRef> {
  const organization = organizationRef(row);
  await claimOrganizationDatabases(organization);
  await runInOrganization(organization, async () => {
    await getDb();
    await ensureDataKey(false);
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
  // An existing install must become `main` before a second organization starts.
  await tenancyReady();
  await writeInstallMode(await baseDatabase(), "multi");
  const id = newOrganizationId();
  return provisionOrganization(await insertOrganization({ _id: id, name, ...organizationDatabaseNames(id) }));
}
