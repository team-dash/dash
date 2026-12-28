import { instanceForOrganization } from "./access.ts";
import { CloudOpError } from "./errors.ts";
import { isInstanceDatabaseName } from "./ids.ts";
import { deleteGraceMs } from "./limits.ts";
import type { ComputeProvider } from "./provider.ts";
import type { InstanceRegistry } from "./registry.ts";
import { cloudInstancesEnabled } from "./switch.ts";
import type { CloudInstance, ComputeSize } from "./types.ts";

const DELETE_CLAIM_STALE_MS = 60_000;

export type LifecycleDeps = {
  registry: InstanceRegistry;
  provider: ComputeProvider;
  switchValue: string | undefined;
  now?: () => Date;
  graceMs?: number;
  dropDatabase?: (databaseName: string) => Promise<void>;
};

function stamp(now: Date): string {
  return now.toISOString();
}

function requireSwitch(switchValue: string | undefined): void {
  if (!cloudInstancesEnabled(switchValue)) {
    throw new CloudOpError("not_found", "Not found.");
  }
}

async function loadOwned(
  deps: LifecycleDeps,
  organizationId: string,
  instanceId: string,
): Promise<CloudInstance> {
  requireSwitch(deps.switchValue);
  const row = await instanceForOrganization(deps.registry, organizationId, instanceId);
  if (!row || row.observedStatus === "deleted" || row.hostnameReleasedAt) {
    throw new CloudOpError("not_found", "Not found.");
  }
  return row;
}

function assertState(row: CloudInstance, allowed: CloudInstance["observedStatus"][]): void {
  if (!allowed.includes(row.observedStatus)) {
    throw new CloudOpError("invalid_state", "The instance cannot do this operation in its current state.");
  }
}

/** Stop or suspend an active instance. Routing then hides the hostname. */
export async function stopInstance(
  deps: LifecycleDeps,
  organizationId: string,
  instanceId: string,
): Promise<CloudInstance> {
  const current = await loadOwned(deps, organizationId, instanceId);
  assertState(current, ["active", "failed"]);
  await deps.provider.stop(instanceId);
  const now = deps.now ?? (() => new Date());
  current.desiredStatus = "stopped";
  current.observedStatus = "stopped";
  current.updatedAt = stamp(now());
  await deps.registry.update(current);
  return current;
}

/** Start a stopped instance and mark it active after a health check. */
export async function resumeInstance(
  deps: LifecycleDeps,
  organizationId: string,
  instanceId: string,
): Promise<CloudInstance> {
  const current = await loadOwned(deps, organizationId, instanceId);
  assertState(current, ["stopped", "failed"]);
  await deps.provider.start(instanceId, { size: current.size, image: current.image });
  const health = await deps.provider.health(instanceId);
  if (!health.ok) {
    await deps.provider.stop(instanceId).catch(() => undefined);
    throw new CloudOpError("unhealthy", "The instance is not healthy.");
  }
  const now = deps.now ?? (() => new Date());
  current.desiredStatus = "active";
  current.observedStatus = "active";
  current.updatedAt = stamp(now());
  await deps.registry.update(current);
  return current;
}

/**
 * Soft-delete an instance.
 * The caller must type the hostname.
 * The hostname stays reserved through the grace period.
 */
export async function requestDeleteInstance(
  deps: LifecycleDeps,
  organizationId: string,
  instanceId: string,
  confirmText: string,
): Promise<CloudInstance> {
  const current = await loadOwned(deps, organizationId, instanceId);
  if (confirmText.trim() !== current.hostname) {
    throw new CloudOpError("confirm_mismatch", "Type the instance hostname to delete it.");
  }
  assertState(current, ["active", "stopped", "failed"]);
  await deps.provider.stop(instanceId).catch(() => undefined);
  const now = deps.now ?? (() => new Date());
  const at = now();
  const grace = deps.graceMs ?? deleteGraceMs(undefined);
  current.desiredStatus = "deleting";
  current.observedStatus = "deleting";
  current.deletedAt = stamp(at);
  current.deleteAfter = stamp(new Date(at.getTime() + grace));
  current.updatedAt = stamp(at);
  await deps.registry.update(current);
  return current;
}

/** Cancel a delete during the grace period. The instance stays stopped. */
export async function cancelDeleteInstance(
  deps: LifecycleDeps,
  organizationId: string,
  instanceId: string,
): Promise<CloudInstance> {
  const current = await loadOwned(deps, organizationId, instanceId);
  assertState(current, ["deleting"]);
  const now = deps.now ?? (() => new Date());
  if (current.deleteAfter && now().getTime() >= Date.parse(current.deleteAfter)) {
    throw new CloudOpError("invalid_state", "The instance cannot do this operation in its current state.");
  }
  if (current.deleteClaimedAt) {
    throw new CloudOpError("invalid_state", "The instance cannot do this operation in its current state.");
  }
  current.desiredStatus = "stopped";
  current.observedStatus = "stopped";
  current.deletedAt = null;
  current.deleteAfter = null;
  current.deleteClaimedAt = null;
  current.updatedAt = stamp(now());
  await deps.registry.update(current);
  return current;
}

/**
 * Finish a delete after the grace period.
 * The hostname stays unavailable.
 */
export async function finalizeDeleteInstance(
  deps: LifecycleDeps,
  organizationId: string,
  instanceId: string,
): Promise<CloudInstance> {
  requireSwitch(deps.switchValue);
  const current = await instanceForOrganization(deps.registry, organizationId, instanceId);
  if (!current) throw new CloudOpError("not_found", "Not found.");
  if (current.observedStatus === "deleted" || current.hostnameReleasedAt) return current;
  if (current.observedStatus !== "deleting" || !current.deleteAfter) {
    throw new CloudOpError("invalid_state", "The instance cannot do this operation in its current state.");
  }
  const now = deps.now ?? (() => new Date());
  const at = now();
  if (at.getTime() < Date.parse(current.deleteAfter)) {
    throw new CloudOpError("grace_period", "The delete grace period is still open.");
  }
  const claimedAt = stamp(at);
  const staleBefore = stamp(new Date(at.getTime() - DELETE_CLAIM_STALE_MS));
  const claimed = await deps.registry.tryClaimDeleteFinalize(
    instanceId,
    organizationId,
    claimedAt,
    staleBefore,
  );
  if (!claimed) {
    const again = await deps.registry.get(instanceId);
    if (again && (again.observedStatus === "deleted" || again.hostnameReleasedAt)) return again;
    throw new CloudOpError("invalid_state", "The instance cannot do this operation in its current state.");
  }
  try {
    if (claimed.databaseName) {
      if (!isInstanceDatabaseName(claimed.databaseName)) {
        throw new CloudOpError("operation_failed", "The operation failed.");
      }
      if (deps.dropDatabase) await deps.dropDatabase(claimed.databaseName);
    }
    const releasedAt = stamp(now());
    await deps.registry.releaseHostname(claimed.hostname, releasedAt);
    await deps.registry.releaseSlot(organizationId);
  } catch (error) {
    await deps.registry.clearDeleteClaim(instanceId, organizationId).catch(() => undefined);
    throw error;
  }
  const updated = await deps.registry.get(instanceId);
  if (!updated) throw new CloudOpError("not_found", "Not found.");
  return updated;
}

/** Finish each delete whose grace period has ended. */
export async function finalizeExpiredDeletes(
  deps: LifecycleDeps,
  organizationId: string,
): Promise<string[]> {
  if (!cloudInstancesEnabled(deps.switchValue)) return [];
  const now = deps.now ?? (() => new Date());
  const rows = await deps.registry.listByOrganization(organizationId);
  const finalized: string[] = [];
  for (const row of rows) {
    if (row.observedStatus !== "deleting" || !row.deleteAfter) continue;
    if (now().getTime() < Date.parse(row.deleteAfter)) continue;
    try {
      const deleted = await finalizeDeleteInstance(deps, organizationId, row.instanceId);
      if (deleted.observedStatus === "deleted" || deleted.hostnameReleasedAt) {
        finalized.push(deleted.instanceId);
      }
    } catch (error) {
      if (error instanceof CloudOpError && error.code === "invalid_state") continue;
      throw error;
    }
  }
  return finalized;
}

function parseSize(value: string | undefined, fallback: ComputeSize): ComputeSize {
  if (value === undefined) return fallback;
  if (value === "basic" || value === "standard-1") return value;
  throw new CloudOpError("invalid_request", "The instance size is not valid.");
}

/** Record a new version and size, then apply them through the provider. */
export async function upgradeInstance(
  deps: LifecycleDeps,
  organizationId: string,
  instanceId: string,
  input: { appVersion?: string; image?: string; size?: string },
): Promise<CloudInstance> {
  const current = await loadOwned(deps, organizationId, instanceId);
  assertState(current, ["active", "stopped"]);
  const nextVersion = (input.appVersion ?? current.appVersion).trim();
  const nextImage = (input.image ?? current.image).trim();
  const nextSize = parseSize(input.size, current.size);
  if (!nextVersion) throw new CloudOpError("invalid_request", "The app version is required.");
  if (!nextImage) throw new CloudOpError("invalid_request", "The image is required.");
  if (
    nextVersion === current.appVersion &&
    nextImage === current.image &&
    nextSize === current.size
  ) {
    throw new CloudOpError("invalid_request", "The upgrade does not change the instance.");
  }
  const wasActive = current.observedStatus === "active";
  current.previousAppVersion = current.appVersion;
  current.previousImage = current.image;
  current.previousSize = current.size;
  current.appVersion = nextVersion;
  current.image = nextImage;
  current.size = nextSize;
  if (wasActive) {
    await deps.provider.applySpec(instanceId, { size: nextSize, image: nextImage });
    const health = await deps.provider.health(instanceId);
    if (!health.ok) {
      await deps.provider
        .applySpec(instanceId, { size: current.previousSize ?? current.size, image: current.previousImage ?? current.image })
        .catch(() => undefined);
      throw new CloudOpError("unhealthy", "The instance is not healthy.");
    }
  }
  const now = deps.now ?? (() => new Date());
  current.updatedAt = stamp(now());
  await deps.registry.update(current);
  return current;
}

/** Restore the previous version and size through the provider. */
export async function rollbackInstance(
  deps: LifecycleDeps,
  organizationId: string,
  instanceId: string,
): Promise<CloudInstance> {
  const current = await loadOwned(deps, organizationId, instanceId);
  assertState(current, ["active", "stopped"]);
  if (!current.previousAppVersion || !current.previousImage || !current.previousSize) {
    throw new CloudOpError("invalid_state", "The instance has no earlier version to restore.");
  }
  const wasActive = current.observedStatus === "active";
  const nextVersion = current.previousAppVersion;
  const nextImage = current.previousImage;
  const nextSize = current.previousSize;
  current.previousAppVersion = current.appVersion;
  current.previousImage = current.image;
  current.previousSize = current.size;
  current.appVersion = nextVersion;
  current.image = nextImage;
  current.size = nextSize;
  if (wasActive) {
    await deps.provider.applySpec(instanceId, { size: nextSize, image: nextImage });
    const health = await deps.provider.health(instanceId);
    if (!health.ok) {
      await deps.provider
        .applySpec(instanceId, {
          size: current.previousSize ?? current.size,
          image: current.previousImage ?? current.image,
        })
        .catch(() => undefined);
      throw new CloudOpError("unhealthy", "The instance is not healthy.");
    }
  }
  const now = deps.now ?? (() => new Date());
  current.updatedAt = stamp(now());
  await deps.registry.update(current);
  return current;
}

/** Record that a request reached an active instance. */
export async function touchInstanceActive(
  registry: InstanceRegistry,
  instanceId: string,
  now: () => Date = () => new Date(),
): Promise<void> {
  const current = await registry.get(instanceId);
  if (!current || current.observedStatus !== "active" || current.hostnameReleasedAt) return;
  current.lastActiveAt = stamp(now());
  current.updatedAt = current.lastActiveAt;
  await registry.update(current);
}
