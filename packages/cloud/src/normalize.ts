import { DEFAULT_APP_VERSION } from "./limits.ts";
import type { CloudInstance, ComputeSize, InstanceStatus } from "./types.ts";

const STATUSES = new Set<InstanceStatus>([
  "provisioning",
  "active",
  "failed",
  "stopped",
  "deleting",
  "deleted",
]);

const SIZES = new Set<ComputeSize>(["basic", "standard-1"]);

function asStatus(value: unknown, fallback: InstanceStatus): InstanceStatus {
  return typeof value === "string" && STATUSES.has(value as InstanceStatus)
    ? (value as InstanceStatus)
    : fallback;
}

function asSize(value: unknown): ComputeSize {
  return typeof value === "string" && SIZES.has(value as ComputeSize)
    ? (value as ComputeSize)
    : "basic";
}

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Fill Phase 2 fields on a stored instance.
 * A Phase 1 document has no app version, last-active time, or delete fields.
 */
export function normalizeCloudInstance(row: CloudInstance | Record<string, unknown>): CloudInstance {
  const source = row as Record<string, unknown>;
  const observed = asStatus(source.observedStatus, "failed");
  return {
    instanceId: asString(source.instanceId, ""),
    organizationId: asString(source.organizationId, ""),
    displayName: asString(source.displayName, ""),
    slug: asString(source.slug, ""),
    hostname: asString(source.hostname, ""),
    hostnameReleasedAt: asNullableString(source.hostnameReleasedAt),
    provider: source.provider === "memory" ? "memory" : "cloudflare-containers",
    size: asSize(source.size),
    image: asString(source.image, "dash-web"),
    appVersion: asString(source.appVersion, DEFAULT_APP_VERSION),
    previousSize:
      source.previousSize === "basic" || source.previousSize === "standard-1"
        ? source.previousSize
        : null,
    previousImage: asNullableString(source.previousImage),
    previousAppVersion: asNullableString(source.previousAppVersion),
    databaseName: asString(source.databaseName, ""),
    secretRef: asString(source.secretRef, ""),
    desiredStatus: asStatus(source.desiredStatus, observed),
    observedStatus: observed,
    plan:
      source.plan === "pro" || source.plan === "business" || source.plan === "free"
        ? source.plan
        : "free",
    upgradePolicy: "manual",
    ownerInviteHash: asNullableString(source.ownerInviteHash),
    ownerInviteExpiresAt: asNullableString(source.ownerInviteExpiresAt),
    ownerInviteUsedAt: asNullableString(source.ownerInviteUsedAt),
    lastActiveAt: asNullableString(source.lastActiveAt),
    deletedAt: asNullableString(source.deletedAt),
    deleteAfter: asNullableString(source.deleteAfter),
    deleteClaimedAt: asNullableString(source.deleteClaimedAt),
    createdAt: asString(source.createdAt, ""),
    updatedAt: asString(source.updatedAt, ""),
  };
}
