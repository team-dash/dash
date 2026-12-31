import { multiTenancyEnabled } from "../env.ts";
import { tenancyReady } from "./adoption.ts";
import { currentOrganization, runInOrganization } from "./context.ts";
import { findActiveOrganization, listActiveOrganizations } from "./registry.ts";

/** The organizations that one job works on at the same time in one process. */
const PARALLEL_ORGANIZATIONS = 4;

/** Do one part of the work. The result is true when more work waits. */
type OrganizationWork = () => Promise<boolean>;

/**
 * Build the timer function of a background job. With one organization, it does
 * the work once. In multi-tenant mode it goes through the active organizations.
 * An organization with more work goes to the end of the line, and it is never
 * in the line twice.
 */
export function organizationJob(name: string, work: OrganizationWork, parallel = PARALLEL_ORGANIZATIONS) {
  const line: string[] = [];
  const known = new Set<string>();
  let workers = 0;

  async function runOne(id: string): Promise<void> {
    let more = false;
    try {
      // The status can change while the organization waits in the line.
      const organization = await findActiveOrganization(id);
      if (organization) more = await runInOrganization(organization, work);
    } catch (error) {
      console.error(`The ${name} failed for organization ${id}.`, error);
    }
    if (more) line.push(id);
    else known.delete(id);
  }

  async function worker(): Promise<void> {
    workers += 1;
    try {
      for (let id = line.shift(); id !== undefined; id = line.shift()) await runOne(id);
    } finally {
      workers -= 1;
    }
  }

  return async function tick(): Promise<void> {
    if (!multiTenancyEnabled()) {
      await work();
      return;
    }
    await tenancyReady();
    for (const { id } of await listActiveOrganizations()) {
      if (known.has(id)) continue;
      known.add(id);
      line.push(id);
    }
    await Promise.all(Array.from({ length: Math.min(parallel - workers, line.length) }, worker));
  };
}

/** False when the organization of this work is no longer active. A job checks this before it writes a result. */
export async function organizationStillActive(): Promise<boolean> {
  const organization = currentOrganization();
  return !organization || (await findActiveOrganization(organization.id)) !== undefined;
}
