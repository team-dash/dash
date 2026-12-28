import type { CloudInstance } from "./types.ts";
import type { InstanceRegistry } from "./registry.ts";

/**
 * Load an instance for a signed-in organization.
 * The organization id comes from the session.
 * A caller-supplied instance id is a lookup key only after that check.
 */
export async function instanceForOrganization(
  registry: InstanceRegistry,
  organizationId: string,
  instanceId: string,
): Promise<CloudInstance | undefined> {
  const row = await registry.get(instanceId);
  if (!row || row.organizationId !== organizationId) return undefined;
  return row;
}

/** Active hostname lookup for routing. The result is the stored instance id. */
export async function activeInstanceIdForHostname(
  registry: InstanceRegistry,
  hostname: string,
): Promise<string | undefined> {
  const reserved = await registry.hostnameReservation(hostname);
  if (!reserved || reserved.releasedAt) return undefined;
  const row = await registry.getByHostname(hostname);
  if (!row || row.observedStatus !== "active" || row.hostnameReleasedAt) return undefined;
  if (row.hostname !== hostname || row.instanceId !== reserved.instanceId) return undefined;
  return row.instanceId;
}
