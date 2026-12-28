import {
  activeInstanceIdForHostname,
  CloudflareContainersProvider,
  type CloudInstance,
  type ComputeProvider,
  cloudBaseDomain,
  cloudInstancesEnabled,
  instanceForOrganization,
  instanceSlugFromHost,
  type ProvisionResult,
  provisionInstance,
  RecordedContainerRuntime,
} from "@dash/cloud";
import { MongoClient } from "mongodb";
import { MongoInstanceRegistry } from "./cloud-registry";
import { cloudMongoUri } from "./env";

export function cloudSwitchValue(): string | undefined {
  return process.env.DASH_CLOUD_INSTANCES;
}

export function cloudBaseDomainValue(): string | undefined {
  return cloudBaseDomain(process.env.DASH_CLOUD_BASE_DOMAIN);
}

function cloudflareProvider(): ComputeProvider {
  // The site process cannot open a Durable Object.
  // The Cloudflare provider records the name on the deployed application.
  // The Worker wakes that name on the next request when the switch is on.
  return new CloudflareContainersProvider(new RecordedContainerRuntime());
}

/** Write the invite hash into the instance database. The token is not stored. */
export async function installOwnerInviteOnInstance(instance: CloudInstance): Promise<void> {
  if (!instance.ownerInviteHash || !instance.ownerInviteExpiresAt || !instance.databaseName) {
    throw new Error("The owner invite is not ready.");
  }
  const client = new MongoClient(cloudMongoUri(), { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    await client
      .db(instance.databaseName)
      .collection<{ _id: string; tokenHash: string; expiresAt: string; usedAt: string | null }>(
        "owner_invites",
      )
      .updateOne(
        { _id: "current" },
        {
          $set: {
            tokenHash: instance.ownerInviteHash,
            expiresAt: instance.ownerInviteExpiresAt,
            usedAt: null,
          },
        },
        { upsert: true },
      );
  } finally {
    await client.close();
  }
}

export async function provisionForOrganization(
  input: {
    organizationId: string;
    displayName: string;
    slug?: string;
  },
  provider: ComputeProvider = cloudflareProvider(),
): Promise<ProvisionResult> {
  const registry = new MongoInstanceRegistry();
  return provisionInstance(
    {
      switchValue: cloudSwitchValue(),
      organizationId: input.organizationId,
      displayName: input.displayName,
      slug: input.slug,
      baseDomain: process.env.DASH_CLOUD_BASE_DOMAIN,
    },
    {
      registry,
      runs: registry,
      provider,
      installOwnerInvite: installOwnerInviteOnInstance,
    },
  );
}

export async function instanceForSession(
  organizationId: string,
  instanceId: string,
): Promise<CloudInstance | undefined> {
  if (!cloudInstancesEnabled(cloudSwitchValue())) return undefined;
  return instanceForOrganization(new MongoInstanceRegistry(), organizationId, instanceId);
}

export async function listInstancesForSession(organizationId: string): Promise<CloudInstance[]> {
  if (!cloudInstancesEnabled(cloudSwitchValue())) return [];
  return new MongoInstanceRegistry().listByOrganization(organizationId);
}

export async function resolveActiveHostname(hostname: string): Promise<string | undefined> {
  if (!cloudInstancesEnabled(cloudSwitchValue())) return undefined;
  const baseDomain = cloudBaseDomainValue();
  if (!baseDomain || !instanceSlugFromHost(hostname, baseDomain)) return undefined;
  return activeInstanceIdForHostname(new MongoInstanceRegistry(), hostname);
}

/** Public fields for an organization owner. The invite hash stays private. */
export function publicInstance(instance: CloudInstance) {
  return {
    instanceId: instance.instanceId,
    displayName: instance.displayName,
    slug: instance.slug,
    hostname: instance.hostname,
    observedStatus: instance.observedStatus,
    plan: instance.plan,
    size: instance.size,
  };
}
